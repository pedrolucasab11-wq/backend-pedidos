import { Prisma } from "@prisma/client";
import prisma from "./prisma";
import { applyCascadeDiscount } from "./discount";

export const round2 = (value: number) => Math.round(value * 100) / 100;

type ItemLike = { quantity: number; unitPrice: number; discount?: string | null };

/** Total do pedido: soma de quantidade x preço unitário com descontos em cascata. */
export function calcOrderTotal(items: ItemLike[]): number {
  return round2(items.reduce((sum, i) => sum + i.quantity * applyCascadeDiscount(i.unitPrice, i.discount), 0));
}

/** Só boleto/a prazo geram parcelas a receber; PIX, cartão e dinheiro são tratados como à vista. */
export function isInstallmentPayment(paymentMethod: string) {
  const normalized = paymentMethod.trim().toLowerCase();
  return normalized.includes("boleto") || normalized.includes("prazo");
}

/** "30/60/90" -> [30, 60, 90]. Ignora o que não for número positivo. */
export function parseTermDays(paymentTerms?: string | null): number[] {
  if (!paymentTerms) return [];
  return paymentTerms
    .split(/[\/,;\s]+/)
    .map((t) => Number(t.replace(",", ".")))
    .filter((n) => Number.isFinite(n) && n >= 0)
    .map((n) => Math.round(n));
}

function addDays(date: Date, days: number) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

/** Divide o total em parcelas iguais (a última absorve a diferença de centavos). */
export function buildInstallments(
  order: { createdAt: Date; paymentMethod: string; paymentTerms?: string | null },
  total: number
) {
  if (!isInstallmentPayment(order.paymentMethod) || total <= 0) return [];

  const days = parseTermDays(order.paymentTerms);
  const dueDays = days.length > 0 ? days : [0];
  const base = round2(total / dueDays.length);

  return dueDays.map((d, index) => ({
    number: index + 1,
    dueDate: addDays(order.createdAt, d),
    amount: index === dueDays.length - 1 ? round2(total - base * (dueDays.length - 1)) : base,
  }));
}

/**
 * Recria/atualiza as parcelas de um pedido conforme forma de pagamento, prazo e
 * itens atuais. Se o número de parcelas não mudou, mantém as já marcadas como pagas.
 */
export async function syncInstallments(tx: Prisma.TransactionClient, orderId: number) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    include: { items: true, installments: { orderBy: { number: "asc" } } },
  });
  if (!order) return;

  const desired = buildInstallments(order, calcOrderTotal(order.items));
  const existing = order.installments;

  if (existing.length === desired.length) {
    for (let i = 0; i < desired.length; i++) {
      await tx.orderInstallment.update({
        where: { id: existing[i].id },
        data: { dueDate: desired[i].dueDate, amount: desired[i].amount },
      });
    }
    return;
  }

  await tx.orderInstallment.deleteMany({ where: { orderId } });
  if (desired.length > 0) {
    await tx.orderInstallment.createMany({ data: desired.map((d) => ({ ...d, orderId })) });
  }
}

/** Gera parcelas dos pedidos antigos (criados antes deste recurso) que ainda não têm nenhuma. */
export async function ensureInstallmentsForSeller(sellerId: number) {
  const orders = await prisma.order.findMany({
    where: {
      sellerId,
      deletedAt: null,
      installments: { none: {} },
      OR: [{ paymentMethod: { contains: "boleto" } }, { paymentMethod: { contains: "prazo" } }],
    },
    select: { id: true },
  });
  for (const { id } of orders) {
    await prisma.$transaction((tx) => syncInstallments(tx, id));
  }
}
