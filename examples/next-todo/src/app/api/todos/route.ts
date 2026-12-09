import { eq } from "drizzle-orm";
import { requireUser } from "@/kit/auth";
import { paginate, searchCondition } from "@/kit/list-query";
import { defineRoute } from "@/kit/validation";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { todos } from "@/server/schema";
import { todoInput, todoListQuery, todoRepo } from "@/server/todos";

export const GET = defineRoute({ query: todoListQuery }, async ({ req, query }) => {
  const me = await requireUser(auth, req);
  return paginate(db, todos, {
    sortColumns: { createdAt: todos.createdAt, title: todos.title },
    idColumn: todos.id,
    sort: query.sort,
    limit: query.limit,
    cursor: query.cursor,
    where: [
      eq(todos.userId, me.id), // 내 것만
      searchCondition(query.q, [todos.title]),
      query.done !== undefined ? eq(todos.done, query.done) : undefined,
    ],
  });
});

export const POST = defineRoute({ body: todoInput }, async ({ req, body }) => {
  const me = await requireUser(auth, req);
  return todoRepo.create({ ...body, userId: me.id });
});
