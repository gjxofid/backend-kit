import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

/**
 * 테스트·로컬 체험용 인메모리 Postgres (PGlite: 브라우저/Node에서 도는 진짜 Postgres).
 * 설치된 DB 없이 스키마를 만들고 테스트를 돌릴 수 있다. 실제 배포에는 쓰지 않는다.
 *
 *   const { db, close } = await createTestDb(schema);
 */
export async function createTestDb<TSchema extends Record<string, unknown>>(schema: TSchema) {
  const { generateDrizzleJson, generateMigration } = await import("drizzle-kit/api");
  const client = new PGlite();
  const statements = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  for (const statement of statements) await client.exec(statement);
  const db = drizzle(client, { schema });
  return { db, client, close: () => client.close() };
}

/**
 * 진짜 Postgres 서버로 테스트 (동시성 검증용). 버려도 되는 테스트 DB 주소만 넘긴다 — public 스키마를 비운다.
 * PGlite는 쿼리를 하나씩만 처리해서 "동시에 20번" 같은 경쟁 상황을 재현하지 못한다.
 */
export async function createPgTestDb<TSchema extends Record<string, unknown>>(url: string, schema: TSchema) {
  if (!/localhost|127\.0\.0\.1/.test(url)) throw new Error("createPgTestDb는 로컬 DB에서만 씁니다 (스키마를 지움)");
  const { generateDrizzleJson, generateMigration } = await import("drizzle-kit/api");
  const postgres = (await import("postgres")).default;
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const client = postgres(url, { max: 10, onnotice: () => {} });
  await client.unsafe("drop schema if exists public cascade; create schema public;");
  for (const s of await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema))) await client.unsafe(s);
  return { db: drizzle(client, { schema }), close: () => client.end() };
}
