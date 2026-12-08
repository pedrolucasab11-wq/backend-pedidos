import { Router } from "express";
import prisma from "../lib/prisma";
import { authenticateToken } from "../middlewares/authMiddleware";
import { ensureInstallmentsForSeller } from "../lib/installments";

const router = Router();

router.use(authenticateToken);

// Contas a receber: todas as parcelas (boleto/a prazo) dos pedidos ativos do
// vendedor, da mais próxima a vencer para a mais distante. O front filtra por
// situação (em aberto, vencidas, pagas).
router.get("/", async (req: any, res: any) => {
  const sellerId = req.user.sellerId;

  try {
    // Pedidos criados antes deste recurso ainda não têm parcelas: gera na primeira consulta.
    await ensureInstallmentsForSeller(sellerId);

    const installments = await prisma.orderInstallment.findMany({
      where: { order: { sellerId, deletedAt: null } },
      include: {
        order: {
          select: {
            id: true,
            orderNumber: true,
            createdAt: true,
            paymentMethod: true,
            client: { select: { id: true, companyName: true, phone: true } },
            factory: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: [{ dueDate: "asc" }, { id: "asc" }],
    });

    res.json(installments);
  } catch (error) {
    console.error("Erro ao listar contas a receber:", error);
    res.status(500).json({ message: "Erro ao carregar contas a receber. Tente novamente em alguns instantes." });
  }
});

// Marca uma parcela como paga (ou desfaz).
router.patch("/:id", async (req: any, res: any) => {
  const sellerId = req.user.sellerId;
  const id = Number(req.params.id);
  const { paid } = req.body;

  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: "Identificador de parcela inválido." });
  }
  if (typeof paid !== "boolean") {
    return res.status(400).json({ message: "O campo 'paid' deve ser verdadeiro ou falso." });
  }

  try {
    const existing = await prisma.orderInstallment.findFirst({
      where: { id, order: { sellerId, deletedAt: null } },
    });
    if (!existing) {
      return res.status(404).json({ message: "Parcela não encontrada." });
    }

    const installment = await prisma.orderInstallment.update({
      where: { id },
      data: { paidAt: paid ? new Date() : null },
    });
    res.json(installment);
  } catch (error) {
    console.error("Erro ao atualizar parcela:", error);
    res.status(500).json({ message: "Erro ao atualizar parcela. Tente novamente em alguns instantes." });
  }
});

export default router;
