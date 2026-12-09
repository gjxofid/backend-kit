import { and, eq, type SQL } from "drizzle-orm";
import type { PgColumn, PgDatabase, PgTable } from "drizzle-orm/pg-core";
import { dbTry, orNotFound } from "./errors";

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyDb = PgDatabase<any, any, any>;
type TableWithId = PgTable & { id: PgColumn };

export interface CrudOptions<T extends TableWithId> {
  /**
   * 소유자 컬럼(예: todos.userId). 지정하면 모든 조회·수정·삭제에 "내 것만" 조건이 붙는다.
   * 다른 사람의 글을 ID만 바꿔 수정하는 공격(IDOR)을 막는 핵심 장치.
   */
  ownerColumn?: PgColumn;
  /** 404 메시지. 예: "할 일을 찾을 수 없습니다." */
  notFoundMessage?: string;
}

/**
 * 테이블 하나에 대한 기본 CRUD. 목록 조회는 list-query 모듈을 쓴다.
 *
 *   const todoRepo = createCrud(db, todos, { ownerColumn: todos.userId });
 *   await todoRepo.update(id, { done: true }, { ownerId: session.user.id });
 *
 * ownerColumn을 지정했는데 ownerId를 안 넘기면 실수로 보고 에러를 낸다.
 */
export function createCrud<T extends TableWithId>(db: AnyDb, table: T, options: CrudOptions<T> = {}) {
  type Row = T["$inferSelect"];
  type Insert = T["$inferInsert"];
  type Patch = Partial<Omit<Insert, "id" | "createdAt" | "updatedAt">>;
  type Scope = { ownerId?: string };

  const where = (id: string, scope: Scope): SQL => {
    if (!options.ownerColumn) return eq(table.id, id);
    if (scope.ownerId === undefined) throw new Error("createCrud: ownerColumn을 지정한 테이블은 ownerId가 필요합니다.");
    return and(eq(table.id, id), eq(options.ownerColumn as PgColumn, scope.ownerId as never))!;
  };
  const t = table as any;

  return {
    async get(id: string, scope: Scope = {}): Promise<Row> {
      const rows = await dbTry(() => db.select().from(t).where(where(id, scope)).limit(1));
      return orNotFound(rows[0] as Row | undefined, options.notFoundMessage);
    },

    async create(values: Insert): Promise<Row> {
      const rows = await dbTry(() => db.insert(t).values(values as any).returning());
      return (rows as Row[])[0]!;
    },

    async update(id: string, patch: Patch, scope: Scope = {}): Promise<Row> {
      // 소유자를 다른 사람으로 바꾸는 것도 막는다.
      const safe = { ...(patch as Record<string, unknown>) };
      for (const [key, col] of Object.entries(table)) if (col === options.ownerColumn) delete safe[key];
      if (Object.keys(safe).length === 0) return this.get(id, scope);
      const rows = await dbTry(() => db.update(t).set(safe).where(where(id, scope)).returning());
      return orNotFound((rows as Row[])[0], options.notFoundMessage);
    },

    async remove(id: string, scope: Scope = {}): Promise<void> {
      const rows = await dbTry(() => db.delete(t).where(where(id, scope)).returning({ id: table.id }));
      orNotFound((rows as unknown[])[0], options.notFoundMessage);
    },
  };
}
