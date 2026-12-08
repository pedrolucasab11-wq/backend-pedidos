import { Router } from "express";
import prisma from "../lib/prisma";
import { authenticateToken } from "../middlewares/authMiddleware";
import { calcOrderTotal, round2 } from "../lib/installments";

const router = Router();

router.use(authenticateToken);

// Criar cliente (vinculado ao vendedor autenticado)
router.post("/", async (req: any, res: any) => {
  const { companyName, cnpj, stateInscr, email, address, phone, observation } = req.body;
  const sellerId = req.user.sellerId;

  if (!companyName?.trim() || !cnpj?.trim() || !email?.trim() || !phone?.trim() || !address?.trim()) {
    return res.status(400).json({
      message: "Nome da empresa, CNPJ, e-mail, telefone e endereço são obrigatórios.",
    });
  }

  try {
    const client = await prisma.client.create({
      data: { companyName, cnpj, stateInscr, email, address, phone, observation: observation?.trim() || null, sellerId },
    });
    res.status(201).json(client);
  } catch (error: any) {
    if (error.code === "P2002") {
      return res.status(409).json({ message: "Já existe um cliente cadastrado com este CNPJ." });
    }
    console.error("Erro ao criar cliente:", error);
    res.status(500).json({ message: "Erro ao criar cliente. Tente novamente em alguns instantes." });
  }
});

// Atualiza os dados de um cliente já cadastrado (ex: cliente mudou de e-mail,
// telefone ou endereço). Mesmos campos obrigatórios do cadastro.
router.put("/:id", async (req: any, res: any) => {
  const { id } = req.params;
  const sellerId = req.user.sellerId;
  const { companyName, cnpj, stateInscr, email, address, phone, observation } = req.body;

  if (!Number.isInteger(Number(id))) {
    return res.status(400).json({ message: "Identificador de cliente inválido." });
  }
  if (!companyName?.trim() || !cnpj?.trim() || !email?.trim() || !phone?.trim() || !address?.trim()) {
    return res.status(400).json({
      message: "Nome da empresa, CNPJ, e-mail, telefone e endereço são obrigatórios.",
    });
  }

  try {
    const existing = await prisma.client.findFirst({ where: { id: Number(id), sellerId } });
    if (!existing) {
      return res.status(404).json({ message: "Cliente não encontrado." });
    }

    const client = await prisma.client.update({
      where: { id: Number(id) },
      data: { companyName, cnpj, stateInscr, email, address, phone, observation: observation?.trim() || null },
    });
    res.json(client);
  } catch (error: any) {
    if (error.code === "P2002") {
      return res.status(409).json({ message: "Já existe outro cliente cadastrado com este CNPJ." });
    }
    console.error("Erro ao atualizar cliente:", error);
    res.status(500).json({ message: "Erro ao atualizar cliente. Tente novamente em alguns instantes." });
  }
});

// Listar clientes do vendedor autenticado
router.get("/", async (req: any, res: any) => {
  const sellerId = req.user.sellerId;

  try {
    const clients = await prisma.client.findMany({
      where: { sellerId },
      orderBy: { companyName: "asc" },
    });
    res.json(clients);
  } catch (error) {
    console.error("Erro ao listar clientes:", error);
    res.status(500).json({ message: "Erro ao listar clientes. Tente novamente em alguns instantes." });
  }
});

// Estatísticas de compra de todos os clientes do vendedor (pedidos ativos):
// quantidade, total comprado e data da última compra. Alimenta o ticket médio
// e o aviso de "cliente sem comprar há X dias".
router.get("/stats", async (req: any, res: any) => {
  const sellerId = req.user.sellerId;

  try {
    const orders = await prisma.order.findMany({
      where: { sellerId, deletedAt: null },
      select: {
        clientId: true,
        createdAt: true,
        items: { select: { quantity: true, unitPrice: true, discount: true } },
      },
    });

    const stats = new Map<number, { ordersCount: number; totalSpent: number; lastOrderAt: Date }>();
    for (const order of orders) {
      const current = stats.get(order.clientId) ?? { ordersCount: 0, totalSpent: 0, lastOrderAt: order.createdAt };
      current.ordersCount += 1;
      current.totalSpent += calcOrderTotal(order.items);
      if (order.createdAt > current.lastOrderAt) current.lastOrderAt = order.createdAt;
      stats.set(order.clientId, current);
    }

    res.json(
      Array.from(stats.entries()).map(([clientId, s]) => ({
        clientId,
        ordersCount: s.ordersCount,
        totalSpent: round2(s.totalSpent),
        averageTicket: round2(s.totalSpent / s.ordersCount),
        lastOrderAt: s.lastOrderAt,
      }))
    );
  } catch (error) {
    console.error("Erro ao calcular estatísticas dos clientes:", error);
    res.status(500).json({ message: "Erro ao carregar estatísticas. Tente novamente em alguns instantes." });
  }
});

// Histórico de compras de um cliente (pedidos ativos, do mais recente ao mais antigo).
router.get("/:id/history", async (req: any, res: any) => {
  const sellerId = req.user.sellerId;
  const clientId = Number(req.params.id);

  if (!Number.isInteger(clientId) || clientId <= 0) {
    return res.status(400).json({ message: "Identificador de cliente inválido." });
  }

  try {
    const client = await prisma.client.findFirst({ where: { id: clientId, sellerId } });
    if (!client) {
      return res.status(404).json({ message: "Cliente não encontrado." });
    }

    const orders = await prisma.order.findMany({
      where: { sellerId, clientId, deletedAt: null },
      select: {
        id: true,
        orderNumber: true,
        createdAt: true,
        paymentMethod: true,
        factory: { select: { name: true } },
        items: { select: { quantity: true, unitPrice: true, discount: true } },
      },
      orderBy: [{ orderSeq: "desc" }, { id: "desc" }],
    });

    res.json(
      orders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        createdAt: o.createdAt,
        paymentMethod: o.paymentMethod,
        factoryName: o.factory.name,
        total: calcOrderTotal(o.items),
      }))
    );
  } catch (error) {
    console.error("Erro ao buscar histórico do cliente:", error);
    res.status(500).json({ message: "Erro ao carregar histórico. Tente novamente em alguns instantes." });
  }
});

// Exclui definitivamente um cliente. Só é permitido quando o cliente não tem
// nenhum pedido vinculado (histórico de vendas não pode ser perdido); nesse
// caso o vendedor deve apenas inativar o cliente em vez de excluí-lo.
router.delete("/:id", async (req: any, res: any) => {
  const { id } = req.params;
  const sellerId = req.user.sellerId;

  if (!Number.isInteger(Number(id))) {
    return res.status(400).json({ message: "Identificador de cliente inválido." });
  }

  try {
    const existing = await prisma.client.findFirst({ where: { id: Number(id), sellerId } });
    if (!existing) {
      return res.status(404).json({ message: "Cliente não encontrado." });
    }

    const ordersCount = await prisma.order.count({ where: { clientId: Number(id) } });
    if (ordersCount > 0) {
      return res.status(409).json({
        message:
          "Este cliente já possui pedidos registrados e não pode ser excluído. Inative o cliente em vez de excluí-lo.",
      });
    }

    await prisma.client.delete({ where: { id: Number(id) } });
    res.status(204).send();
  } catch (error) {
    console.error("Erro ao excluir cliente:", error);
    res.status(500).json({ message: "Erro ao excluir cliente. Tente novamente em alguns instantes." });
  }
});

// Ativar/inativar cliente
router.patch("/:id/status", async (req: any, res: any) => {
  const { id } = req.params;
  const { active } = req.body;
  const sellerId = req.user.sellerId;

  if (!Number.isInteger(Number(id))) {
    return res.status(400).json({ message: "Identificador de cliente inválido." });
  }
  if (typeof active !== "boolean") {
    return res.status(400).json({ message: "O campo 'active' deve ser verdadeiro ou falso." });
  }

  try {
    const existing = await prisma.client.findFirst({ where: { id: Number(id), sellerId } });
    if (!existing) {
      return res.status(404).json({ message: "Cliente não encontrado." });
    }

    const client = await prisma.client.update({
      where: { id: Number(id) },
      data: { active },
    });
    res.json(client);
  } catch (error) {
    console.error("Erro ao atualizar status do cliente:", error);
    res.status(500).json({ message: "Erro ao atualizar status do cliente. Tente novamente em alguns instantes." });
  }
});

export default router;
