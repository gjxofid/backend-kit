import { and, desc, gte, lt, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgDatabase, PgTable } from "drizzle-orm/pg-core";
import { bucketsOf, previousRange, type Range, type Unit } from "./range";

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyDb = PgDatabase<any, any, any>;

/**
 * 대시보드용 집계 쿼리.
 * dateColumn은 timestamptz(키트의 timestamps())여야 한국 시간 경계가 정확하다.
 * value 예: sql`sum(${orders.amount})`, sql`count(*)`, sql`count(distinct ${orders.userId})`
 */
export interface SeriesOptions {
  table: PgTable;
  dateColumn: PgColumn;
  value: SQL;
  range: Range;
  unit: Unit;
  where?: (SQL | undefined)[];
}

const TZ = "Asia/Seoul";
const UNITS: Record<Unit, string> = { day: "day", week: "week", month: "month" };

function inRange(dateColumn: PgColumn, range: Range, where: (SQL | undefined)[] = []) {
  return and(gte(dateColumn, range.from), lt(dateColumn, range.to), ...where.filter(Boolean));
}

export interface SeriesPoint {
  bucket: string;
  value: number;
}

/** 기간별 합계. 데이터가 없는 날·주·달도 0으로 채워 돌려준다(차트가 끊기지 않게). */
export async function timeSeries(db: AnyDb, o: SeriesOptions): Promise<SeriesPoint[]> {
  // unit·시간대는 허용 목록에서 고른 고정 문자열만 SQL에 넣는다.
  const bucket = sql<string>`to_char(date_trunc(${sql.raw(`'${UNITS[o.unit]}'`)}, ${o.dateColumn} at time zone ${sql.raw(`'${TZ}'`)}), 'YYYY-MM-DD')`;
  const rows = await db
    .select({ bucket, v: o.value })
    .from(o.table as any)
    .where(inRange(o.dateColumn, o.range, o.where))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  const map = new Map(rows.map((r) => [r.bucket as string, Number(r.v ?? 0)]));
  return bucketsOf(o.range, o.unit).map((b) => ({ bucket: b, value: map.get(b) ?? 0 }));
}

export interface Kpi {
  current: number;
  previous: number;
  change: number;
  /** 직전 기간 대비 비율(0.12 = +12%). 직전이 0이면 null(무한대 증가율 표시 방지) */
  changeRate: number | null;
}

/** 이번 기간 값과 바로 앞 같은 길이 기간 값 비교 */
export async function kpi(db: AnyDb, o: Omit<SeriesOptions, "unit">): Promise<Kpi> {
  const one = async (range: Range) => {
    const [row] = await db.select({ v: o.value }).from(o.table as any).where(inRange(o.dateColumn, range, o.where));
    return Number(row?.v ?? 0);
  };
  const [current, previous] = await Promise.all([one(o.range), one(previousRange(o.range))]);
  return { current, previous, change: current - previous, changeRate: previous === 0 ? null : (current - previous) / previous };
}

/** 상위 N개 (예: 많이 팔린 상품, 매출 상위 카테고리) */
export async function topN(
  db: AnyDb,
  o: Omit<SeriesOptions, "unit"> & { groupBy: PgColumn; limit?: number },
): Promise<{ key: string; value: number }[]> {
  const rows = await db
    .select({ key: o.groupBy, v: o.value })
    .from(o.table as any)
    .where(inRange(o.dateColumn, o.range, o.where))
    .groupBy(o.groupBy)
    .orderBy(desc(o.value), o.groupBy)
    .limit(Math.min(o.limit ?? 5, 100));
  return rows.map((r) => ({ key: String(r.key), value: Number(r.v ?? 0) }));
}
