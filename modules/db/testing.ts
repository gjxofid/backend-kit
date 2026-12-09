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
