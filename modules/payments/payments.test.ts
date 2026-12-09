import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { authSchema, user } from "../auth/schema";
import { createTestDb } from "../db/testing";
import { defineRoute } from "../validation";
import {
  cancelOrder,
  confirmInput,
  confirmPayment,
  createOrder,
  createTossClient,
  expireStaleOrders,
  orderItems,
  orders,
  paymentsSchema,
  syncPayment,
  tossWebhookHandler,
  type TossPayment,
} from "./index";

/**
 * 가짜 토스페이먼츠 서버: 브라우저 결제창에서 "인증된 결제"를 만들고(authorize),
 * 승인·조회·취소 API를 토스 규칙대로 흉내 낸다 (금액 불일치 거부, 멱등 키, 이미 처리된 결제).
 */
function fakeToss() {
  const payments = new Map<string, TossPayment & { authorizedAmount: number }>();
  const idem = new Map<string, { status: number; body: unknown }>();
  const calls: { path: string; idem: string | null }[] = [];
  let mode: "ok" | "network" | "500" | "reject" = "ok";

  const authorize = (orderId: string, amount: number) => {
    const paymentKey = `pk_${orderId.slice(-8)}_${payments.size}`;
    payments.set(paymentKey, { paymentKey, orderId, status: "IN_PROGRESS", totalAmount: amount, authorizedAmount: amount, method: "카드", approvedAt: null });
    return paymentKey;
  };

  const fetch = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const h = new Headers(init.headers);
    expect(h.get("authorization")).toBe(`Basic ${Buffer.from("test_sk_kit:").toString("base64")}`);
    const key = h.get("idempotency-key");
    calls.push({ path: u.pathname, idem: key });
    if (mode === "network") throw new TypeError("fetch failed");
    if (mode === "500") return Response.json({ code: "FAILED_INTERNAL_SYSTEM_PROCESSING", message: "내부 오류" }, { status: 500 });
    if (key && idem.has(key)) return Response.json(idem.get(key)!.body, { status: idem.get(key)!.status });
    const reply = (status: number, body: unknown) => {
      if (key) idem.set(key, { status, body });
      return Response.json(body, { status });
    };
    const body = init.body ? JSON.parse(String(init.body)) : {};

    if (u.pathname === "/v1/payments/confirm") {
      if (mode === "reject") return reply(400, { code: "REJECT_CARD_PAYMENT", message: "한도초과 혹은 잔액부족으로 결제에 실패했습니다." });
      const p = payments.get(body.paymentKey);
      if (!p || p.orderId !== body.orderId) return reply(404, { code: "NOT_FOUND_PAYMENT", message: "존재하지 않는 결제 정보 입니다." });
      if (p.status === "DONE") return reply(400, { code: "ALREADY_PROCESSED_PAYMENT", message: "이미 처리된 결제 입니다." });
      if (body.amount !== p.authorizedAmount) return reply(400, { code: "INVALID_REQUEST", message: "금액 불일치" });
      Object.assign(p, { status: "DONE", approvedAt: "2026-12-09T17:00:00+09:00" });
      return reply(200, { ...p });
    }
    const m = /^\/v1\/payments\/([^/]+)(\/cancel)?$/.exec(u.pathname);
    const p = m && payments.get(decodeURIComponent(m[1]!));
    if (!p) return reply(404, { code: "NOT_FOUND_PAYMENT", message: "존재하지 않는 결제 정보 입니다." });
    if (m![2]) {
      p.status = "CANCELED";
      return reply(200, { ...p });
    }
    return reply(200, { ...p });
  }) as typeof globalThis.fetch;

  return {
    fetch,
    authorize,
    payments,
    calls,
    setMode: (m: typeof mode) => (mode = m),
  };
}

const CATALOG = new Map([
  ["kb-75", { name: "75% 기계식 키보드", price: 159_000 }],
  ["keycap", { name: "PBT 키캡 세트", price: 49_000 }],
]);
const catalog = async () => CATALOG;

const schema = { ...authSchema, ...paymentsSchema };
let t: Awaited<ReturnType<typeof createTestDb<typeof schema>>>;
let toss: ReturnType<typeof fakeToss>;
let client: ReturnType<typeof createTossClient>;

beforeAll(async () => {
  t = await createTestDb(schema);
  for (const id of ["buyer", "other"]) await t.db.insert(user).values({ id, name: id, email: `${id}@t.com`, updatedAt: new Date() });
});
afterAll(() => t.close());

function fresh() {
  toss = fakeToss();
  client = createTossClient({ secretKey: "test_sk_kit", fetch: toss.fetch });
}

describe("토스 클라이언트 설정", () => {
  it("키 형식 확인, 라이브 키는 명시해야만 허용", () => {
    expect(() => createTossClient({ secretKey: "sk_abc" })).toThrow("형식");
    expect(() => createTossClient({ secretKey: "live_sk_abc" })).toThrow("라이브 키");
    expect(createTossClient({ secretKey: "live_sk_abc", allowLive: true }).isTest).toBe(false);
    expect(createTossClient({ secretKey: "test_gsk_abc" }).isTest).toBe(true);
  });
});

describe("주문 만들기", () => {
  it("금액은 서버 가격으로 계산, 같은 상품은 합침, 주문명 'A 외 N건'", async () => {
    const o = await createOrder(t.db, { userId: "buyer", items: [{ sku: "kb-75", quantity: 1 }, { sku: "keycap", quantity: 1 }, { sku: "keycap", quantity: 1 }], catalog });
    expect(o.amount).toBe(159_000 + 2 * 49_000);
    expect(o.orderName).toBe("75% 기계식 키보드 외 1건");
    expect(o.orderNumber).toMatch(/^ord_\d{8}_[A-Za-z0-9_-]{12}$/);
    const [row] = await t.db.select().from(orders).where(eq(orders.orderNumber, o.orderNumber));
    expect(await t.db.select().from(orderItems).where(eq(orderItems.orderId, row!.id))).toHaveLength(2);
  });

  it("배송비 같은 추가 금액은 합계에 넣고 주문명에는 세지 않는다, 0원이면 항목도 만들지 않는다", async () => {
    const o = await createOrder(t.db, { userId: "buyer", items: [{ sku: "keycap", quantity: 1 }], catalog, extras: [{ sku: "shipping", name: "배송비", amount: 3000 }] });
    expect(o).toMatchObject({ amount: 52_000, orderName: "PBT 키캡 세트" });
    const [row] = await t.db.select().from(orders).where(eq(orders.orderNumber, o.orderNumber));
    expect((await t.db.select().from(orderItems).where(eq(orderItems.orderId, row!.id))).map((i) => i.sku).sort()).toEqual(["keycap", "shipping"]);

    const free = await createOrder(t.db, { userId: "buyer", items: [{ sku: "kb-75", quantity: 1 }], catalog, extras: [{ sku: "shipping", name: "배송비", amount: 0 }] });
    const [row2] = await t.db.select().from(orders).where(eq(orders.orderNumber, free.orderNumber));
    expect(await t.db.select().from(orderItems).where(eq(orderItems.orderId, row2!.id))).toHaveLength(1);
    await expect(createOrder(t.db, { userId: "buyer", items: [{ sku: "kb-75", quantity: 1 }], catalog, extras: [{ sku: "x", name: "할인", amount: -1000 }] })).rejects.toThrow("extras 금액");
  });

  it("없는 상품·수량 오류·빈 장바구니는 거부", async () => {
    await expect(createOrder(t.db, { userId: "buyer", items: [{ sku: "free-money", quantity: 1 }], catalog })).rejects.toMatchObject({ status: 400 });
    await expect(createOrder(t.db, { userId: "buyer", items: [{ sku: "kb-75", quantity: 0 }], catalog })).rejects.toThrow();
    await expect(createOrder(t.db, { userId: "buyer", items: [{ sku: "kb-75", quantity: -5 }], catalog })).rejects.toThrow();
    await expect(createOrder(t.db, { userId: "buyer", items: [], catalog })).rejects.toThrow();
  });
});

describe("결제 승인", () => {
  async function newOrder() {
    fresh();
    const o = await createOrder(t.db, { userId: "buyer", items: [{ sku: "kb-75", quantity: 1 }], catalog });
    return { ...o, paymentKey: toss.authorize(o.orderNumber, o.amount) };
  }

  it("정상 승인 → PAID, 새로고침(같은 요청 재전송)은 토스를 다시 부르지 않고 같은 결과", async () => {
    const o = await newOrder();
    const paid = await confirmPayment(t.db, client, { paymentKey: o.paymentKey, orderId: o.orderNumber, amount: o.amount, userId: "buyer" });
    expect(paid).toMatchObject({ status: "PAID", paymentKey: o.paymentKey, method: "카드" });
    expect(paid.paidAt?.toISOString()).toBe("2026-12-09T08:00:00.000Z");
    expect(toss.calls.at(-1)).toEqual({ path: "/v1/payments/confirm", idem: `confirm-${o.orderNumber}` });

    const n = toss.calls.length;
    const again = await confirmPayment(t.db, client, { paymentKey: o.paymentKey, orderId: o.orderNumber, amount: o.amount, userId: "buyer" });
    expect(again.status).toBe("PAID");
    expect(toss.calls.length).toBe(n);
  });

  it("브라우저에서 금액을 1원으로 바꾸면 토스에 요청하지 않고 거부", async () => {
    const o = await newOrder();
    await expect(confirmPayment(t.db, client, { paymentKey: o.paymentKey, orderId: o.orderNumber, amount: 1, userId: "buyer" })).rejects.toMatchObject({ status: 400 });
    expect(toss.calls).toHaveLength(0);
    const [row] = await t.db.select().from(orders).where(eq(orders.orderNumber, o.orderNumber));
    expect(row!.status).toBe("PENDING");
  });

  it("남의 주문은 404, 다른 결제키로 이미 결제된 주문은 409", async () => {
    const o = await newOrder();
    await expect(confirmPayment(t.db, client, { paymentKey: o.paymentKey, orderId: o.orderNumber, amount: o.amount, userId: "other" })).rejects.toMatchObject({ status: 404 });
    await confirmPayment(t.db, client, { paymentKey: o.paymentKey, orderId: o.orderNumber, amount: o.amount, userId: "buyer" });
    await expect(confirmPayment(t.db, client, { paymentKey: "pk_other", orderId: o.orderNumber, amount: o.amount, userId: "buyer" })).rejects.toMatchObject({ status: 409 });
  });

  it("카드 거절은 FAILED + 토스 안내 문구", async () => {
    const o = await newOrder();
    toss.setMode("reject");
    await expect(confirmPayment(t.db, client, { paymentKey: o.paymentKey, orderId: o.orderNumber, amount: o.amount, userId: "buyer" })).rejects.toMatchObject({ status: 400, message: "한도초과 혹은 잔액부족으로 결제에 실패했습니다." });
    const [row] = await t.db.select().from(orders).where(eq(orders.orderNumber, o.orderNumber));
    expect(row).toMatchObject({ status: "FAILED", failReason: expect.stringContaining("REJECT_CARD_PAYMENT") });
  });

  it("네트워크 장애·토스 500은 결과를 모르므로 PENDING 유지(502) → 웹훅으로 복구", async () => {
    for (const mode of ["network", "500"] as const) {
      const o = await newOrder();
      // 토스 쪽에서는 실제로 승인이 끝났다고 가정
      Object.assign(toss.payments.get(o.paymentKey)!, { status: "DONE", approvedAt: "2026-12-09T17:00:00+09:00" });
      toss.setMode(mode);
      await expect(confirmPayment(t.db, client, { paymentKey: o.paymentKey, orderId: o.orderNumber, amount: o.amount, userId: "buyer" })).rejects.toMatchObject({ status: 502 });
      const [pending] = await t.db.select().from(orders).where(eq(orders.orderNumber, o.orderNumber));
      expect(pending!.status).toBe("PENDING");

      toss.setMode("ok");
      const webhook = tossWebhookHandler(t.db, client);
      const res = await webhook(new Request("http://x/api/payments/webhook", { method: "POST", body: JSON.stringify({ eventType: "PAYMENT_STATUS_CHANGED", data: { paymentKey: o.paymentKey, status: "DONE" } }) }));
      expect(res.status).toBe(200);
      const [paid] = await t.db.select().from(orders).where(eq(orders.orderNumber, o.orderNumber));
      expect(paid!.status).toBe("PAID");
    }
  });

  it("승인 응답이 유실돼 다시 요청하면(ALREADY_PROCESSED) 조회해서 PAID로 맞춘다", async () => {
    const o = await newOrder();
    Object.assign(toss.payments.get(o.paymentKey)!, { status: "DONE" });
    // 멱등 키 저장이 없는 상황(다른 키로 재시도)을 흉내
    const paid = await confirmPayment(t.db, client, { paymentKey: o.paymentKey, orderId: o.orderNumber, amount: o.amount, userId: "buyer" });
    expect(paid.status).toBe("PAID");
  });
});

describe("웹훅", () => {
  it("본문의 상태를 믿지 않는다: 'DONE'이라고 보내도 토스 조회 결과가 IN_PROGRESS면 그대로", async () => {
    fresh();
    const o = await createOrder(t.db, { userId: "buyer", items: [{ sku: "keycap", quantity: 1 }], catalog });
    const pk = toss.authorize(o.orderNumber, o.amount);
    const res = await tossWebhookHandler(t.db, client)(new Request("http://x", { method: "POST", body: JSON.stringify({ eventType: "PAYMENT_STATUS_CHANGED", data: { paymentKey: pk, status: "DONE", totalAmount: o.amount } }) }));
    expect(res.status).toBe(200);
    const [row] = await t.db.select().from(orders).where(eq(orders.orderNumber, o.orderNumber));
    expect(row!.status).toBe("PENDING");
  });

  it("모르는 결제·다른 이벤트는 200으로 무시, 깨진 본문은 400", async () => {
    fresh();
    const hook = tossWebhookHandler(t.db, client);
    const post = (body: string) => hook(new Request("http://x", { method: "POST", body }));
    expect((await post(JSON.stringify({ eventType: "PAYMENT_STATUS_CHANGED", data: { paymentKey: "pk_fake" } }))).status).toBe(200);
    expect((await post(JSON.stringify({ eventType: "DEPOSIT_CALLBACK" }))).status).toBe(200);
    expect((await post("{not json")).status).toBe(400);
  });

  it("다른 금액으로 결제된 건은 PAID로 바꾸지 않는다", async () => {
    fresh();
    const o = await createOrder(t.db, { userId: "buyer", items: [{ sku: "kb-75", quantity: 1 }], catalog });
    const pk = toss.authorize(o.orderNumber, 100);
    Object.assign(toss.payments.get(pk)!, { status: "DONE" });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const after = await syncPayment(t.db, client, pk);
    expect(after!.status).toBe("PENDING");
    expect(err).toHaveBeenCalledWith(expect.stringContaining("금액 불일치"));
    err.mockRestore();
  });
});

describe("취소·만료", () => {
  it("결제된 주문만 취소, 멱등 키 사용, 두 번 취소해도 안전", async () => {
    fresh();
    const o = await createOrder(t.db, { userId: "buyer", items: [{ sku: "kb-75", quantity: 1 }], catalog });
    await expect(cancelOrder(t.db, client, { orderNumber: o.orderNumber, reason: "고객 변심" })).rejects.toMatchObject({ status: 409 });
    const pk = toss.authorize(o.orderNumber, o.amount);
    await confirmPayment(t.db, client, { paymentKey: pk, orderId: o.orderNumber, amount: o.amount, userId: "buyer" });
    const canceled = await cancelOrder(t.db, client, { orderNumber: o.orderNumber, reason: "고객 변심" });
    expect(canceled.status).toBe("CANCELED");
    expect(toss.calls.at(-1)).toMatchObject({ idem: `cancel-${o.orderNumber}` });
    expect((await cancelOrder(t.db, client, { orderNumber: o.orderNumber, reason: "x" })).status).toBe("CANCELED");
  });

  it("오래된 미결제 주문은 EXPIRED, 이후 승인 시도는 409", async () => {
    fresh();
    const o = await createOrder(t.db, { userId: "buyer", items: [{ sku: "keycap", quantity: 1 }], catalog });
    await t.db.update(orders).set({ createdAt: new Date(Date.now() - 2 * 3600_000) }).where(eq(orders.orderNumber, o.orderNumber));
    expect(await expireStaleOrders(t.db, 60)).toBeGreaterThanOrEqual(1);
    const pk = toss.authorize(o.orderNumber, o.amount);
    await expect(confirmPayment(t.db, client, { paymentKey: pk, orderId: o.orderNumber, amount: o.amount, userId: "buyer" })).rejects.toMatchObject({ status: 409 });
    expect(toss.calls).toHaveLength(0);
  });
});

describe("성공 페이지 API 예시", () => {
  it("successUrl의 쿼리를 그대로 받아 검증", async () => {
    fresh();
    const o = await createOrder(t.db, { userId: "buyer", items: [{ sku: "kb-75", quantity: 2 }], catalog });
    const pk = toss.authorize(o.orderNumber, o.amount);
    const GET = defineRoute({ query: confirmInput }, ({ query }) => confirmPayment(t.db, client, { ...query, userId: "buyer" }));
    const ok = await GET(new Request(`http://x/api/payments/confirm?paymentKey=${pk}&orderId=${o.orderNumber}&amount=${o.amount}`));
    expect((await ok.json()).status).toBe("PAID");
    expect((await GET(new Request(`http://x/api/payments/confirm?paymentKey=x&orderId=../../etc&amount=1`))).status).toBe(422);
  });
});
