import { Router } from "express";
import prisma from "../lib/prisma";
import { authenticateToken } from "../middlewares/authMiddleware";
import { calcOrderTotal, round2 } from "../lib/installments";

const router = Router();

router.use(authenticateToken);

// Converte "AAAA-MM" em intervalo de datas; sem mês, não filtra.
function parseMonth(month: unknown): { gte: Date; lt: Date } | undefined | "invalid" {
  if (typeof month !== "string" || !month) return undefined;
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  const monthNumber = match ? Number(match[2]) : 0;
  if (!match || monthNumber < 1 || monthNumber > 12) return "invalid";
  const year = Number(match[1]);
  return { gte: new Date(year, monthNumber - 1, 1), lt: new Date(year, monthNumber, 1) };
}

// Comissão de um pedido: usa o percentual congelado no pedido (não o atual da fábrica).
const commissionOf = (total: number, percent: number | null) =>
  percent === null ? 0 : round2((total * percent) / 100);

// Resumo por fábrica: percentual atual cadastrado + vendas e comissões (pelos
// percentuais congelados em cada pedido) no período. ?month=AAAA-MM opcional.
router.get("/", async (req: any, res: any) => {
  const sellerId = req.user.sellerId;
  const range = parseMonth(req.query.month);
  if (range === "invalid") {
    return res.status(400).json({ message: "Mês inválido. Use o formato AAAA-MM." });
  }

  try {
    const [factories, commissions, orders] = await Promise.all([
      prisma.factory.findMany({
        where: { sellerId },
        select: { id: true, name: true, logo: true, active: true },
        orderBy: { name: "asc" },
      }),
      prisma.commission.findMany({ where: { sellerId } }),
      prisma.order.findMany({
        where: { sellerId, deletedAt: null, ...(range ? { createdAt: range } : {}) },
        select: {
          factoryId: true,
          commissionPercent: true,
          commissionPaidAt: true,
          items: { select: { quantity: true, unitPrice: true, discount: true } },
        },
      }),
    ]);

    const percentageByFactory = new Map(commissions.map((c) => [c.factoryId, c.percentage]));

    const stats = new Map<number, { sales: number; count: number; commission: number; received: number }>();
    for (const order of orders) {
      const total = calcOrderTotal(order.items);
      const commission = commissionOf(total, order.commissionPercent);
      const current = stats.get(order.factoryId) ?? { sales: 0, count: 0, commission: 0, received: 0 };
      current.sales += total;
      current.count += 1;
      current.commission += commission;
      if (order.commissionPaidAt) current.received += commission;
      stats.set(order.factoryId, current);
    }

    res.json(
      factories.map((factory) => {
        const s = stats.get(factory.id) ?? { sales: 0, count: 0, commission: 0, received: 0 };
        return {
          factoryId: factory.id,
          name: factory.name,
          logo: factory.logo,
          active: factory.active,
          percentage: percentageByFactory.get(factory.id) ?? null,
          ordersCount: s.count,
          salesTotal: round2(s.sales),
          commissionTotal: round2(s.commission),
          receivedTotal: round2(s.received),
          pendingTotal: round2(s.commission - s.received),
        };
      })
    );
  } catch (error) {
    console.error("Erro ao listar comissões:", error);
    res.status(500).json({ message: "Erro ao listar comissões. Tente novamente em alguns instantes." });
  }
});

// Comissão pedido a pedido (com status de recebida), para conferência e relatório.
// ?month=AAAA-MM opcional.
router.get("/orders", async (req: any, res: any) => {
  const sellerId = req.user.sellerId;
  const range = parseMonth(req.query.month);
  if (range === "invalid") {
    return res.status(400).json({ message: "Mês inválido. Use o formato AAAA-MM." });
  }

  try {
    const orders = await prisma.order.findMany({
      where: { sellerId, deletedAt: null, ...(range ? { createdAt: range } : {}) },
      select: {
        id: true,
        orderNumber: true,
        orderSeq: true,
        createdAt: true,
        commissionPercent: true,
        commissionPaidAt: true,
        factory: { select: { id: true, name: true } },
        client: { select: { companyName: true } },
        items: { select: { quantity: true, unitPrice: true, discount: true } },
      },
      orderBy: [{ orderSeq: "desc" }, { id: "desc" }],
    });

    res.json(
      orders.map((o) => {
        const total = calcOrderTotal(o.items);
        return {
          orderId: o.id,
          orderNumber: o.orderNumber,
          createdAt: o.createdAt,
          factoryId: o.factory.id,
          factoryName: o.factory.name,
          clientName: o.client.companyName,
          total,
          percentage: o.commissionPercent,
          commission: commissionOf(total, o.commissionPercent),
          paidAt: o.commissionPaidAt,
        };
      })
    );
  } catch (error) {
    console.error("Erro ao listar comissões por pedido:", error);
    res.status(500).json({ message: "Erro ao listar comissões. Tente novamente em alguns instantes." });
  }
});

// Cadastra ou atualiza o percentual de comissão de uma fábrica. O novo valor
// vale para pedidos futuros e para pedidos que ainda não tinham percentual;
// pedidos que já tinham percentual congelado não são alterados.
router.put("/:factoryId", async (req: any, res: any) => {
  const sellerId = req.user.sellerId;
  const factoryId = Number(req.params.factoryId);
  const raw = req.body.percentage;
  const percentage = typeof raw === "string" ? Number(raw.replace(",", ".")) : Number(raw);

  if (!Number.isInteger(factoryId) || factoryId <= 0) {
    return res.status(400).json({ message: "Identificador de fábrica inválido." });
  }
  if (raw === undefined || raw === null || raw === "" || !Number.isFinite(percentage)) {
    return res.status(400).json({ message: "Informe o percentual de comissão." });
  }
  if (percentage < 0 || percentage > 100) {
    return res.status(400).json({ message: "O percentual de comissão deve estar entre 0 e 100." });
  }

  try {
    const factory = await prisma.factory.findFirst({ where: { id: factoryId, sellerId } });
    if (!factory) {
      return res.status(404).json({ message: "Fábrica não encontrada." });
    }

    const rounded = round2(percentage);
    const [commission] = await prisma.$transaction([
      prisma.commission.upsert({
        where: { sellerId_factoryId: { sellerId, factoryId } },
        update: { percentage: rounded },
        create: { sellerId, factoryId, percentage: rounded },
      }),
      prisma.order.updateMany({
        where: { sellerId, factoryId, commissionPercent: null },
        data: { commissionPercent: rounded },
      }),
    ]);

    res.json(commission);
  } catch (error) {
    console.error("Erro ao salvar comissão:", error);
    res.status(500).json({ message: "Erro ao salvar comissão. Tente novamente em alguns instantes." });
  }
});

// Remove o percentual de comissão de uma fábrica (pedidos antigos mantêm o que já tinham).
router.delete("/:factoryId", async (req: any, res: any) => {
  const sellerId = req.user.sellerId;
  const factoryId = Number(req.params.factoryId);

  if (!Number.isInteger(factoryId) || factoryId <= 0) {
    return res.status(400).json({ message: "Identificador de fábrica inválido." });
  }

  try {
    await prisma.commission.deleteMany({ where: { sellerId, factoryId } });
    res.status(204).send();
  } catch (error) {
    console.error("Erro ao remover comissão:", error);
    res.status(500).json({ message: "Erro ao remover comissão. Tente novamente em alguns instantes." });
  }
});

export default router;
