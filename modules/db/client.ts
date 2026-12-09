import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";

/**
 * Postgres 연결. Neon, Supabase, 로컬 Postgres 등 모두 DATABASE_URL 하나로 연결한다.
 *
 * 서버리스(Vercel)에서 주의할 점:
 * - 함수 인스턴스가 많이 뜨면 DB 연결 수가 폭증한다 → 반드시 "풀러(pooler)" 주소를 쓴다.
 *   (Supabase: 6543 포트 transaction pooler / Neon: 주소에 -pooler 가 붙은 것)
 * - transaction pooler는 prepared statement를 지원하지 않으므로 prepare: false 가 기본값이다.
 * - 개발 서버는 파일을 고칠 때마다 모듈을 다시 불러오므로 globalThis에 연결을 하나만 보관한다.
 */

export interface CreateDbOptions<TSchema extends Record<string, unknown>> {
  url: string;
  schema: TSchema;
  /** 인스턴스당 최대 연결 수. 서버리스는 1~3이 적당. 기본 3 */
  max?: number;
  /** 쿼리 로그 (개발용) */
  logger?: boolean;
}

export function createDb<TSchema extends Record<string, unknown>>(options: CreateDbOptions<TSchema>) {
  const client = postgres(options.url, {
    max: options.max ?? 3,
    prepare: false,
    idle_timeout: 20,
    connect_timeout: 10,
  });
  const db = drizzlePostgres(client, { schema: options.schema, logger: options.logger ?? false });
  return { db, close: () => client.end({ timeout: 5 }) };
}

type DbHandle = ReturnType<typeof createDb>;
const globalForDb = globalThis as unknown as { __kitDb?: Map<string, DbHandle> };

/** 같은 URL이면 이미 만든 연결을 재사용한다. 앱 코드에서는 보통 이것만 쓴다. */
export function getDb<TSchema extends Record<string, unknown>>(options: CreateDbOptions<TSchema>) {
  globalForDb.__kitDb ??= new Map();
  let handle = globalForDb.__kitDb.get(options.url);
  if (!handle) {
    handle = createDb(options);
    globalForDb.__kitDb.set(options.url, handle);
  }
  return handle.db as ReturnType<typeof createDb<TSchema>>["db"];
}
