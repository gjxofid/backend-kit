import { and, asc, count, desc, eq, gt, ilike, lt, or, type SQL } from "drizzle-orm";
import type { PgColumn, PgDatabase, PgTable } from "drizzle-orm/pg-core";
import { AppError } from "../validation/errors";
import { dbTry } from "../db/errors";
import type { ParsedSort } from "./schema";

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyDb = PgDatabase<any, any, any>;

/** LIKE 검색에서 사용자가 입력한 % _ \ 를 글자 그대로 찾도록 바꾼다. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** 여러 컬럼 중 하나라도 검색어를 포함하면 (대소문자 무시). q가 없으면 undefined */
export function searchCondition(q: string | undefined, columns: PgColumn[]): SQL | undefined {
  if (!q || columns.length === 0) return undefined;
  const pattern = `%${escapeLike(q)}%`;
  return or(...columns.map((c) => ilike(c, pattern)));
}

// ── 커서: [정렬값, id]를 base64url JSON으로. 위조돼도 값 비교에만 쓰이므로 안전하지만, 형식은 검증한다.
type CursorValue = string | number | boolean | null;

export function encodeCursor(sortValue: unknown, id: string): string {
  const v: CursorValue | { d: string } =
    sortValue instanceof Date ? { d: sortValue.toISOString() } : (sortValue as CursorValue);
  return Buffer.from(JSON.stringify([v, id])).toString("base64url");
}

export function decodeCursor(cursor: string): { sortValue: unknown; id: string } {
  const bad = () => new AppError("VALIDATION_FAILED", "잘못된 커서입니다.", { fields: { cursor: ["잘못된 커서입니다."] } });
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw bad();
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[1] !== "string") throw bad();
  const [raw, id] = parsed as [unknown, string];
  if (raw && typeof raw === "object") {
    const d = (raw as { d?: unknown }).d;
    const date = typeof d === "string" ? new Date(d) : undefined;
    if (!date || Number.isNaN(date.getTime())) throw bad();
    return { sortValue: date, id };
  }
  if (raw !== null && !["string", "number", "boolean"].includes(typeof raw)) throw bad();
  return { sortValue: raw, id };
}

export interface PaginateOptions<F extends string> {
  /** 정렬 가능한 필드 이름 → 컬럼. listQuerySchema의 sortable과 같은 키 */
  sortColumns: Record<F, PgColumn>;
  /** 동점일 때 순서를 확정하는 고유 컬럼 (보통 id) */
  idColumn: PgColumn;
  sort: ParsedSort<F>;
  limit: number;
  cursor?: string | undefined;
  where?: (SQL | undefined)[];
  /** 전체 개수도 함께 (COUNT 쿼리 1번 추가, 큰 테이블에서는 느릴 수 있음) */
  withTotal?: boolean;
}

export interface Page<Row> {
  items: Row[];
  nextCursor: string | null;
  total?: number;
}

/**
 * 커서 기반 페이지네이션 (keyset).
 * 정렬 컬럼에 NULL이 들어갈 수 있으면 정렬이 불안정해지므로, 정렬용 컬럼은 NOT NULL로 만든다.
 */
export async function paginate<T extends PgTable, F extends string>(
  db: AnyDb,
  table: T,
  options: PaginateOptions<F>,
): Promise<Page<T["$inferSelect"]>> {
  const col = options.sortColumns[options.sort.field];
  const id = options.idColumn;
  const isDesc = options.sort.direction === "desc";
  const order = isDesc ? desc : asc;
  const after = isDesc ? lt : gt;

  const filters = (options.where ?? []).filter((c): c is SQL => c !== undefined);
  const base = filters.length ? and(...filters) : undefined;

  let keyset: SQL | undefined;
  if (options.cursor) {
    const c = decodeCursor(options.cursor);
    keyset = or(after(col, c.sortValue), and(eq(col, c.sortValue), after(id, c.id)));
  }

  const whereAll = base && keyset ? and(base, keyset) : (base ?? keyset);
  const t = table as any;
  // 위조된 커서(타입이 안 맞는 값)는 DB 에러 → 400으로 바뀐다.
  const rows = (await dbTry(() =>
    db.select().from(t).where(whereAll).orderBy(order(col), order(id)).limit(options.limit + 1),
  )) as Record<string, unknown>[];

  const hasMore = rows.length > options.limit;
  const items = hasMore ? rows.slice(0, options.limit) : rows;
  const colKey = keyOf(table, col);
  const idKey = keyOf(table, id);
  const last = items[items.length - 1];
  const nextCursor = hasMore && last ? encodeCursor(last[colKey], String(last[idKey])) : null;

  const page: Page<T["$inferSelect"]> = { items: items as T["$inferSelect"][], nextCursor };
  if (options.withTotal) {
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(t).where(base);
    page.total = Number(n);
  }
  return page;
}

/** 페이지 번호 방식 (관리자 표처럼 "3페이지로 이동"이 필요할 때). 깊은 페이지는 느려질 수 있다. */
export async function paginateOffset<T extends PgTable, F extends string>(
  db: AnyDb,
  table: T,
  options: Omit<PaginateOptions<F>, "cursor" | "withTotal"> & { page: number },
): Promise<{ items: T["$inferSelect"][]; total: number; page: number; pageCount: number }> {
  const col = options.sortColumns[options.sort.field];
  const order = options.sort.direction === "desc" ? desc : asc;
  const filters = (options.where ?? []).filter((c): c is SQL => c !== undefined);
  const base = filters.length ? and(...filters) : undefined;
  const t = table as any;
  const [items, totals] = await Promise.all([
    db.select().from(t).where(base).orderBy(order(col), order(options.idColumn)).limit(options.limit).offset((options.page - 1) * options.limit),
    db.select({ n: count() }).from(t).where(base),
  ]);
  const total = Number(totals[0]?.n ?? 0);
  return { items: items as T["$inferSelect"][], total, page: options.page, pageCount: Math.max(1, Math.ceil(total / options.limit)) };
}

function keyOf(table: PgTable, column: PgColumn): string {
  for (const [key, value] of Object.entries(table)) if (value === column) return key;
  throw new Error(`paginate: 컬럼 ${column.name}이(가) 이 테이블에 없습니다.`);
}
