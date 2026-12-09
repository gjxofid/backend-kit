import { sql } from "drizzle-orm";
import { timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * 테이블마다 반복되는 컬럼.
 *
 *   export const todos = pgTable("todos", {
 *     id: idColumn(),
 *     title: text("title").notNull(),
 *     ...timestamps(),
 *   });
 *
 * 시각은 밀리초(precision 3)까지만 저장한다. JS Date가 밀리초까지라서, 마이크로초까지 저장하면
 * 커서 페이지네이션에서 같은 값 비교가 어긋나 항목이 빠지거나 중복될 수 있다.
 *
 * id는 UUID v4(DB가 생성). 순번(1,2,3)보다 URL에서 다른 데이터 개수를 추측하기 어렵다.
 */
export const idColumn = () => uuid("id").primaryKey().defaultRandom();

export const timestamps = () => ({
  createdAt: timestamp("created_at", { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`now()`),
});
