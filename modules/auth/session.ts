import { errors } from "../validation/errors";
import type { Auth } from "./server";

/**
 * API 라우트에서 로그인 사용자 확인.
 *
 *   export const POST = defineRoute({ body: todoInput }, async ({ req, body }) => {
 *     const user = await requireUser(auth, req);
 *     return todoRepo.create({ ...body, userId: user.id });
 *   });
 *
 * 서버 컴포넌트에서는 req 대신 next/headers의 headers()를 넘긴다:
 *   const user = await getUser(auth, await headers());
 */
type HeaderSource = Request | Headers;
const toHeaders = (src: HeaderSource) => (src instanceof Request ? src.headers : src);

export async function getSession(auth: Auth, src: HeaderSource) {
  return auth.api.getSession({ headers: toHeaders(src) });
}

export type SessionUser = NonNullable<Awaited<ReturnType<typeof getSession>>>["user"];

export async function getUser(auth: Auth, src: HeaderSource): Promise<SessionUser | null> {
  return (await getSession(auth, src))?.user ?? null;
}

/** 로그인 안 했으면 401(UNAUTHORIZED)을 던진다. */
export async function requireUser(auth: Auth, src: HeaderSource): Promise<SessionUser> {
  const user = await getUser(auth, src);
  if (!user) throw errors.unauthorized();
  return user;
}
