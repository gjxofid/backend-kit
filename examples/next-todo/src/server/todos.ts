import "server-only";
import { z } from "zod";
import { createCrud } from "@/kit/db";
import { listQuerySchema, queryBoolean } from "@/kit/list-query/schema";
import { db } from "./db";
import { todos } from "./schema";

export const todoRepo = createCrud(db, todos, { ownerColumn: todos.userId, notFoundMessage: "할 일을 찾을 수 없습니다." });

export const todoInput = z.object({ title: z.string().trim().min(1, "할 일을 입력하세요").max(200) });
export const todoPatch = z.object({ title: todoInput.shape.title.optional(), done: z.boolean().optional() });
export const todoListQuery = listQuerySchema({
  sortable: ["createdAt", "title"],
  defaultSort: "-createdAt",
  filters: { done: queryBoolean().optional() },
});
