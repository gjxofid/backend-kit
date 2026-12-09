import { randomBytes } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { z } from "zod";
import { AppError, errors } from "../validation/errors";
import { orderItems, orders, type OrderStatus } from "./schema";
import { TossError, type TossClient, type TossPayment } from "./toss";

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyDb = PgDatabase<any, any, any>;
type Order = typeof orders.$inferSelect;

/**
 * 결제 흐름 (토스페이먼츠 결제위젯/결제창 공통):
 *   1. POST /api/orders           createOrder: 상품 가격으로 서버가 금액 계산 → orderNumber, amount 응답
 *   2. 브라우저에서 결제창 열기     requestPayment({ orderId: orderNumber, amount, successUrl, failUrl })
 *   3. successUrl?paymentKey&orderId&amount   confirmPayment: 금액 대조 후 토스에 승인 요청 → PAID
 *   4. 웹훅 (선택이지만 권장)        handleTossWebhook: 3단계가 끊긴 경우(브라우저 닫힘 등)를 복구
 *
 * 핵심 규칙
 * - 금액은 브라우저가 보낸 값을 믿지 않는다. 주문 금액과 다르면 승인하지 않는다.
 * - 웹훅 본문도 믿지 않는다. paymentKey로 토스에 다시 조회한 결과로만 상태를 바꾼다.
 * - 결과를 모르는 실패(네트워크·토스 5xx)는 FAILED로 확정하지 않는다(실제로는 결제됐을 수 있음).
 * - 같은 요청이 두 번 와도(새로고침·중복 클릭) 결과가 같도록 멱등 키를 쓴다.
 */

export const orderItemsInput = z
  .array(z.object({ sku: z.string().min(1).max(100), quantity: z.number().int().min(1, "수량은 1개 이상").max(99, "한 번에 99개까지") }))
  .min(1, "상품을 담아 주세요")
  .max(50);

export const confirmInput = z.object({
  paymentKey: z.string().min(1).max(200),
  orderId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
  amount: z.coerce.number().int().positive(),
});

export interface CatalogItem {
  name: string;
  /** 원 단위 정수 */
  price: number;
}

function newOrderNumber(now = new Date()) {
  const ymd = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
  return `ord_${ymd}_${randomBytes(9).toString("base64url")}`;
}

export async function createOrder(
  db: AnyDb,
  input: {
    userId: string;
    items: z.input<typeof orderItemsInput>;
    catalog: (skus: string[]) => Promise<Map<string, CatalogItem>>;
    /**
     * 상품이 아닌 금액 (배송비 등). 서버가 계산한 값만 넣는다. 주문명("A 외 N건")에는 세지 않는다.
     * 할인은 음수로 넣지 말고 상품 가격 계산(catalog)에 반영한다.
     */
    extras?: { sku: string; name: string; amount: number }[];
  },
) {
  const items = orderItemsInput.parse(input.items);
  const merged = new Map<string, number>();
  for (const i of items) merged.set(i.sku, (merged.get(i.sku) ?? 0) + i.quantity);

  const catalog = await input.catalog([...merged.keys()]);
  const lines = [...merged].map(([sku, quantity]) => {
    const p = catalog.get(sku);
    if (!p) throw errors.badRequest(`판매하지 않는 상품입니다: ${sku}`);
    if (!Number.isInteger(p.price) || p.price <= 0) throw new Error(`catalog 가격 오류: ${sku}`);
    return { sku, quantity, name: p.name, unitPrice: p.price };
  });
  for (const e of input.extras ?? []) {
    if (!Number.isInteger(e.amount) || e.amount < 0) throw new Error(`extras 금액 오류: ${e.sku}`);
    if (merged.has(e.sku)) throw new Error(`extras sku가 상품과 겹칩니다: ${e.sku}`);
  }
  const extras = (input.extras ?? []).filter((e) => e.amount > 0);
  const amount = lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0) + extras.reduce((s, e) => s + e.amount, 0);
  if (amount > 100_000_000) throw errors.badRequest("결제 금액이 너무 큽니다.");
  const orderName = lines.length === 1 ? lines[0]!.name : `${lines[0]!.name} 외 ${lines.length - 1}건`;

  return db.transaction(async (tx) => {
    const [order] = await tx.insert(orders).values({ orderNumber: newOrderNumber(), userId: input.userId, amount, orderName: orderName.slice(0, 100) }).returning();
    await tx.insert(orderItems).values([
      ...lines.map((l) => ({ ...l, orderId: order!.id })),
      ...extras.map((e) => ({ sku: e.sku, name: e.name, unitPrice: e.amount, quantity: 1, orderId: order!.id })),
    ]);
    return { orderNumber: order!.orderNumber, amount, orderName: order!.orderName };
  });
}

/** 토스 결제 상태 → 주문 상태 */
function statusFromToss(p: TossPayment): OrderStatus | null {
  switch (p.status) {
    case "DONE": return "PAID";
    case "CANCELED":
    case "PARTIAL_CANCELED": return "CANCELED";
    case "ABORTED": return "FAILED";
    case "EXPIRED": return "EXPIRED";
    default: return null; // READY, IN_PROGRESS, WAITING_FOR_DEPOSIT: 아직 결과 없음
  }
}

/** 토스에서 확인한 결제 정보를 주문에 반영. 허용된 상태 변화만 일어난다. */
async function applyPayment(db: AnyDb, order: Order, p: TossPayment): Promise<Order> {
  if (p.orderId !== order.orderNumber) throw new Error("결제와 주문이 다릅니다");
  const next = statusFromToss(p);
  if (!next || next === order.status) return order;

  if (next === "PAID" && p.totalAmount !== order.amount) {
    // 금액 위조로 결제된 경우: 승인 단계에서 막지만, 웹훅 경로에서도 한 번 더 막는다.
    console.error(`[payments] 금액 불일치 ${order.orderNumber}: 주문 ${order.amount}, 결제 ${p.totalAmount}`);
    return order;
  }
  const allowed: Record<OrderStatus, OrderStatus[]> = {
    PENDING: ["PAID", "FAILED", "EXPIRED", "CANCELED"],
    PAID: ["CANCELED"],
    FAILED: [],
    EXPIRED: [],
    CANCELED: [],
  };
  if (!allowed[order.status].includes(next)) return order;

  const [updated] = await db
    .update(orders)
    .set({
      status: next,
      paymentKey: p.paymentKey,
      method: p.method ?? order.method,
      ...(next === "PAID" ? { paidAt: p.approvedAt ? new Date(p.approvedAt) : new Date() } : {}),
      ...(next === "CANCELED" ? { canceledAt: new Date() } : {}),
    })
    // 상태 조건부 갱신: 승인 요청과 웹훅이 동시에 와도 한쪽만 반영된다
    .where(and(eq(orders.id, order.id), eq(orders.status, order.status)))
    .returning();
  if (updated) return updated;
  const [fresh] = await db.select().from(orders).where(eq(orders.id, order.id));
  return fresh!;
}

export async function confirmPayment(
  db: AnyDb,
  toss: TossClient,
  input: z.input<typeof confirmInput> & { userId: string },
): Promise<Order> {
  const { paymentKey, orderId, amount } = confirmInput.parse(input);
  const [order] = await db.select().from(orders).where(eq(orders.orderNumber, orderId));
  if (!order || order.userId !== input.userId) throw errors.notFound("주문을 찾을 수 없습니다.");

  if (order.status === "PAID") {
    if (order.paymentKey === paymentKey) return order; // 새로고침·중복 요청
    throw errors.conflict("이미 결제가 끝난 주문입니다.");
  }
  if (order.status !== "PENDING") throw errors.conflict("결제할 수 없는 주문 상태입니다.");
  if (amount !== order.amount) {
    throw new AppError("BAD_REQUEST", "결제 금액이 주문 금액과 다릅니다. 다시 주문해 주세요.");
  }

  try {
    const payment = await toss.confirm({ paymentKey, orderId, amount: order.amount }, `confirm-${orderId}`);
    const result = await applyPayment(db, order, payment);
    if (result.status !== "PAID") throw errors.upstream("결제 승인 결과를 확인하지 못했습니다.");
    return result;
  } catch (err) {
    if (!(err instanceof TossError)) throw err;
    if (err.code === "ALREADY_PROCESSED_PAYMENT") {
      const result = await applyPayment(db, order, await toss.getPayment(paymentKey));
      if (result.status === "PAID") return result;
    }
    if (err.isUnknownOutcome) {
      // 실제로 결제됐을 수 있으므로 PENDING 유지. 웹훅이나 재조회로 확정된다.
      throw errors.upstream("결제 확인이 지연되고 있습니다. 잠시 후 주문 내역을 확인해 주세요.", err);
    }
    await db
      .update(orders)
      .set({ status: "FAILED", failReason: `${err.code}: ${err.message}`.slice(0, 300) })
      .where(and(eq(orders.id, order.id), eq(orders.status, "PENDING")));
    // 토스 메시지는 사용자용 한국어 문구라 그대로 보여준다(카드 한도 초과 등)
    throw new AppError("BAD_REQUEST", err.message);
  }
}

/** 웹훅·관리자 "결제 상태 새로고침" 버튼: 토스에 다시 물어보고 반영 */
export async function syncPayment(db: AnyDb, toss: TossClient, paymentKey: string): Promise<Order | null> {
  let payment: TossPayment;
  try {
    payment = await toss.getPayment(paymentKey);
  } catch (err) {
    if (err instanceof TossError && err.status === 404) return null;
    throw err;
  }
  const [order] = await db.select().from(orders).where(eq(orders.orderNumber, payment.orderId));
  if (!order) return null;
  return applyPayment(db, order, payment);
}

/**
 * 토스 웹훅 (개발자센터에 https://<도메인>/api/payments/webhook 등록, 이벤트 PAYMENT_STATUS_CHANGED).
 * 본문의 status는 쓰지 않고 paymentKey로 재조회한다. 모르는 결제는 200으로 무시(재전송 폭탄 방지).
 */
export function tossWebhookHandler(db: AnyDb, toss: TossClient) {
  return async (req: Request): Promise<Response> => {
    let body: { eventType?: unknown; data?: { paymentKey?: unknown } };
    try {
      body = await req.json();
    } catch {
      return new Response(null, { status: 400 });
    }
    if (body.eventType !== "PAYMENT_STATUS_CHANGED") return new Response(null, { status: 200 });
    const key = body.data?.paymentKey;
    if (typeof key !== "string" || key.length > 200) return new Response(null, { status: 400 });
    try {
      await syncPayment(db, toss, key);
      return new Response(null, { status: 200 });
    } catch (err) {
      console.error("[payments] webhook", err);
      return new Response(null, { status: 500 }); // 토스가 나중에 다시 보낸다
    }
  };
}

/** 전액 취소 (관리자). 권한 확인은 호출하는 쪽에서 rbac로. */
export async function cancelOrder(db: AnyDb, toss: TossClient, input: { orderNumber: string; reason: string }) {
  const [order] = await db.select().from(orders).where(eq(orders.orderNumber, input.orderNumber));
  if (!order) throw errors.notFound("주문을 찾을 수 없습니다.");
  if (order.status === "CANCELED") return order;
  if (order.status !== "PAID" || !order.paymentKey) throw errors.conflict("결제 완료된 주문만 취소할 수 있습니다.");
  try {
    const payment = await toss.cancel(order.paymentKey, input.reason.slice(0, 200), `cancel-${order.orderNumber}`);
    return applyPayment(db, order, payment);
  } catch (err) {
    if (err instanceof TossError && !err.isUnknownOutcome) throw new AppError("BAD_REQUEST", err.message);
    throw errors.upstream("결제 취소 요청에 실패했습니다.", err);
  }
}

/** 결제 안 된 채 오래된 주문 정리 (Vercel Cron 등에서 주기적으로) */
export async function expireStaleOrders(db: AnyDb, olderThanMinutes = 60) {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60_000);
  const rows = await db
    .update(orders)
    .set({ status: "EXPIRED" })
    .where(and(eq(orders.status, "PENDING"), lt(orders.createdAt, cutoff)))
    .returning({ id: orders.id });
  return rows.length;
}
