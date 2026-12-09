import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "../db";
import { createTestDb } from "../db/testing";
import { defineRoute } from "../validation";
import { bucketsOf, kpi, kstDate, kstMidnight, presetRange, previousRange, statsQuerySchema, timeSeries, topN } from "./index";

const orders = pgTable("orders", {
  id: idColumn(),
  product: text("product").notNull(),
  amount: integer("amount").notNull(),
  status: text("status").notNull(),
  ...timestamps(),
});

// KST 시각을 UTC Date로
const kst = (s: string) => new Date(Date.parse(`${s}+09:00`));

let t: Awaited<ReturnType<typeof createTestDb<{ orders: typeof orders }>>>;
beforeAll(async () => {
  t = await createTestDb({ orders });
  const rows: [string, string, number, string][] = [
    ["2026-12-01T00:00:00", "A", 1000, "paid"], // 12/1 자정 정각 → 12/1
    ["2026-11-30T23:59:59", "A", 500, "paid"], // 11/30 (UTC로는 11/30 14:59)
    ["2026-12-01T08:59:00", "B", 2000, "paid"], // UTC로는 11/30 23:59 → KST로는 12/1
    ["2026-12-03T12:00:00", "B", 3000, "paid"],
    ["2026-12-03T13:00:00", "C", 700, "canceled"],
    ["2026-12-07T10:00:00", "C", 4000, "paid"], // 월요일
    ["2026-11-25T10:00:00", "A", 1500, "paid"],
  ];
  for (const [at, product, amount, status] of rows) {
    await t.db.insert(orders).values({ product, amount, status, createdAt: kst(at) });
  }
});
afterAll(() => t.close());

describe("기간 계산 (KST)", () => {
  it("한국 자정 경계", () => {
    expect(kstDate(kst("2026-12-01T08:59:00"))).toBe("2026-12-01");
    expect(kstDate(kst("2026-11-30T23:59:59"))).toBe("2026-11-30");
    expect(kstMidnight("2026-12-01").toISOString()).toBe("2026-11-30T15:00:00.000Z");
  });

  it("프리셋: 오늘 포함 7일, 이번 달, 지난달, 연말·연초", () => {
    const now = kst("2026-12-09T16:00:00");
    const r7 = presetRange("7d", now);
    expect([kstDate(r7.from), kstDate(r7.to)]).toEqual(["2026-12-03", "2026-12-10"]);
    const lm = presetRange("lastMonth", now);
    expect([kstDate(lm.from), kstDate(lm.to)]).toEqual(["2026-11-01", "2026-12-01"]);
    const jan = presetRange("lastMonth", kst("2027-01-05T00:30:00"));
    expect([kstDate(jan.from), kstDate(jan.to)]).toEqual(["2026-12-01", "2027-01-01"]);
    const prev = previousRange(r7);
    expect([kstDate(prev.from), kstDate(prev.to)]).toEqual(["2026-11-26", "2026-12-03"]);
  });

  it("칸 나누기: 주는 월요일 시작, 달은 1일", () => {
    const r = { from: kstMidnight("2026-11-25"), to: kstMidnight("2026-12-10") };
    expect(bucketsOf(r, "week")).toEqual(["2026-11-23", "2026-11-30", "2026-12-07"]);
    expect(bucketsOf(r, "month")).toEqual(["2026-11-01", "2026-12-01"]);
    expect(bucketsOf(r, "day")).toHaveLength(15);
  });

  it("statsQuerySchema: 프리셋·직접 지정·잘못된 기간", () => {
    const s = statsQuerySchema({ now: () => kst("2026-12-09T16:00:00"), maxDays: 90 });
    expect(s.parse({}).unit).toBe("day");
    const custom = s.parse({ from: "2026-12-01", to: "2026-12-07" });
    expect([kstDate(custom.range.from), kstDate(custom.range.to)]).toEqual(["2026-12-01", "2026-12-08"]); // to 날짜 포함
    expect(s.safeParse({ from: "2026-12-01" }).success).toBe(false);
    expect(s.safeParse({ from: "2026-12-07", to: "2026-12-01" }).success).toBe(false);
    expect(s.safeParse({ from: "2026-01-01", to: "2026-12-01" }).success).toBe(false); // 90일 초과
    expect(s.safeParse({ from: "2026-13-01", to: "2026-12-01" }).success).toBe(false);
    expect(s.parse({ range: "thisYear" }).unit).toBe("month");
  });
});

describe("집계 쿼리", () => {
  const range = { from: kstMidnight("2026-11-30"), to: kstMidnight("2026-12-08") };
  const paid = [eq(orders.status, "paid")];

  it("일별 매출: KST 날짜로 묶고 빈 날은 0", async () => {
    const s = await timeSeries(t.db, { table: orders, dateColumn: orders.createdAt, value: sql`sum(${orders.amount})`, range, unit: "day", where: paid });
    expect(s).toEqual([
      { bucket: "2026-11-30", value: 500 },
      { bucket: "2026-12-01", value: 3000 },
      { bucket: "2026-12-02", value: 0 },
      { bucket: "2026-12-03", value: 3000 },
      { bucket: "2026-12-04", value: 0 },
      { bucket: "2026-12-05", value: 0 },
      { bucket: "2026-12-06", value: 0 },
      { bucket: "2026-12-07", value: 4000 },
    ]);
  });

  it("주별 건수", async () => {
    const s = await timeSeries(t.db, { table: orders, dateColumn: orders.createdAt, value: sql`count(*)`, range, unit: "week" });
    expect(s).toEqual([{ bucket: "2026-11-30", value: 5 }, { bucket: "2026-12-07", value: 1 }]);
  });

  it("KPI: 직전 같은 길이 기간과 비교, 직전 0이면 비율 null", async () => {
    const r = { from: kstMidnight("2026-12-01"), to: kstMidnight("2026-12-08") };
    const k = await kpi(t.db, { table: orders, dateColumn: orders.createdAt, value: sql`coalesce(sum(${orders.amount}), 0)`, range: r, where: paid });
    expect(k).toEqual({ current: 10000, previous: 2000, change: 8000, changeRate: 4 });
    const empty = await kpi(t.db, { table: orders, dateColumn: orders.createdAt, value: sql`count(*)`, range: { from: kstMidnight("2026-12-08"), to: kstMidnight("2026-12-09") } });
    expect(empty).toEqual({ current: 0, previous: 1, change: -1, changeRate: -1 });
    const fromZero = await kpi(t.db, { table: orders, dateColumn: orders.createdAt, value: sql`count(*)`, range: { from: kstMidnight("2026-12-07"), to: kstMidnight("2026-12-08") } });
    expect(fromZero.changeRate).toBeNull();
  });

  it("상위 N: 같은 값이면 이름순", async () => {
    const top = await topN(t.db, { table: orders, dateColumn: orders.createdAt, value: sql`sum(${orders.amount})`, groupBy: orders.product, range, where: paid, limit: 2 });
    expect(top).toEqual([{ key: "B", value: 5000 }, { key: "C", value: 4000 }]);
  });

  it("대시보드 API 예시", async () => {
    const GET = defineRoute({ query: statsQuerySchema({ now: () => kst("2026-12-09T16:00:00") }) }, async ({ query }) => {
      const base = { table: orders, dateColumn: orders.createdAt, range: query.range, where: paid };
      const [revenue, series] = await Promise.all([
        kpi(t.db, { ...base, value: sql`coalesce(sum(${orders.amount}), 0)` }),
        timeSeries(t.db, { ...base, value: sql`sum(${orders.amount})`, unit: query.unit }),
      ]);
      return { revenue, series };
    });
    const res = await GET(new Request("http://x/api/admin/stats?from=2026-12-01&to=2026-12-07"));
    const body = await res.json();
    expect(body.revenue.current).toBe(10000);
    expect(body.series).toHaveLength(7);
    expect((await GET(new Request("http://x/api/admin/stats?range=forever"))).status).toBe(422);
  });
});
