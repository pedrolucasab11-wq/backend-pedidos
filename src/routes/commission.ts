import { Router } from "express";
import prisma from "../lib/prisma";
import { authenticateToken } from "../middlewares/authMiddleware";
import { applyCascadeDiscount } from "../lib/discount";

const router = Router();

router.use(authenticateToken);

const round2 = (value: number) => Math.round(value * 100) / 100;

// Lista todas as fábricas do vendedor (ordem alfabética) com o percentual de
// comissão cadastrado e, a partir das vendas, quanto de comissão isso rende.
// Filtro opcional ?month=AAAA-MM restringe as vendas àquele mês; sem ele,
// considera todos os pedidos.
router.get("/", async (req: any, res: any) => {
  const sellerId = req.user.sellerId;
  const month = typeof req.query.month === "string" ? req.query.month : "";

  let createdAt: { gte: Date; lt: Date } | undefined;
  if (month) {
    const match = /^(\d{4})-(\d{2})$/.exec(month);
    const monthNumber = match ? Number(match[2]) : 0;
    if (!match || monthNumber < 1 || monthNumber > 12) {
      return res.status(400).json({ message: "Mês inválido. Use o formato AAAA-MM." });
    }
    const year = Number(match[1]);
    createdAt = { gte: new Date(year, monthNumber - 1, 1), lt: new Date(year, monthNumber, 1) };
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
        where: { sellerId, ...(createdAt ? { createdAt } : {}) },
        select: {
          factoryId: true,
          items: { select: { quantity: true, unitPrice: true, discount: true } },
        },
      }),
    ]);

    const percentageByFactory = new Map(commissions.map((c) => [c.factoryId, c.percentage]));

    const salesByFactory = new Map<number, { total: number; count: number }>();
    for (const order of orders) {
      const orderTotal = order.items.reduce(
        (sum, item) => sum + item.quantity * applyCascadeDiscount(item.unitPrice, item.discount),
        0
      );
      const current = salesByFactory.get(order.factoryId) ?? { total: 0, count: 0 };
      current.total += orderTotal;
      current.count += 1;
      salesByFactory.set(order.factoryId, current);
    }

    const rows = factories.map((factory) => {
      const percentage = percentageByFactory.get(factory.id) ?? null;
      const sales = salesByFactory.get(factory.id) ?? { total: 0, count: 0 };
      return {
        factoryId: factory.id,
        name: factory.name,
        logo: factory.logo,
        active: factory.active,
        percentage,
        ordersCount: sales.count,
        salesTotal: round2(sales.total),
        commissionTotal: percentage === null ? 0 : round2((sales.total * percentage) / 100),
      };
    });

    res.json(rows);
  } catch (error) {
    console.error("Erro ao listar comissões:", error);
    res.status(500).json({ message: "Erro ao listar comissões. Tente novamente em alguns instantes." });
  }
});

// Cadastra ou atualiza o percentual de comissão de uma fábrica.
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
    const commission = await prisma.commission.upsert({
      where: { sellerId_factoryId: { sellerId, factoryId } },
      update: { percentage: rounded },
      create: { sellerId, factoryId, percentage: rounded },
    });

    res.json(commission);
  } catch (error) {
    console.error("Erro ao salvar comissão:", error);
    res.status(500).json({ message: "Erro ao salvar comissão. Tente novamente em alguns instantes." });
  }
});

// Remove o percentual de comissão de uma fábrica (volta a "não definida").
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
