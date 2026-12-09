import { boolean, index, pgTable, text } from "drizzle-orm/pg-core";
import { authSchema, user } from "../kit/auth/schema";
import { idColumn, timestamps } from "../kit/db/columns";

export * from "../kit/auth/schema";

export const todos = pgTable(
  "todos",
  {
    id: idColumn(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    done: boolean("done").notNull().default(false),
    ...timestamps(),
  },
  (t) => [index("todos_user_created_idx").on(t.userId, t.createdAt)],
);

export const schema = { ...authSchema, todos };
