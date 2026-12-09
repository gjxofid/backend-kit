import { z } from "zod";
import { requireUser } from "@/kit/auth";
import { defineRoute } from "@/kit/validation";
import { auth } from "@/server/auth";
import { todoPatch, todoRepo } from "@/server/todos";

const params = z.object({ id: z.uuid("잘못된 ID입니다") });

export const PATCH = defineRoute({ params, body: todoPatch }, async ({ req, params, body }) => {
  const me = await requireUser(auth, req);
  return todoRepo.update(params.id, body, { ownerId: me.id });
});

export const DELETE = defineRoute({ params }, async ({ req, params }) => {
  const me = await requireUser(auth, req);
  await todoRepo.remove(params.id, { ownerId: me.id });
});
