import { getSessionCookie } from "better-auth/cookies";
import { toNextJsHandler } from "better-auth/next-js";
import type { Auth } from "./server";

/**
 * Next.js 연결 코드.
 *
 * 1) app/api/auth/[...all]/route.ts
 *      import { auth } from "@/server/auth";
 *      import { authRouteHandlers } from "@/server/kit/auth/next";
 *      export const { GET, POST } = authRouteHandlers(auth);
 *
 * 2) proxy.ts (Next.js 16에서 middleware.ts가 proxy.ts로 바뀜)
 *      import { redirectIfSignedOut } from "@/server/kit/auth/next";
 *      export function proxy(req: NextRequest) { return redirectIfSignedOut(req, "/login") ?? NextResponse.next(); }
 *      export const config = { matcher: ["/mypage/:path*"] };
 */
export function authRouteHandlers(auth: Auth) {
  return toNextJsHandler(auth);
}

/**
 * 세션 쿠키가 "있는지만" 보고 로그인 페이지로 보낸다 (DB 조회 없음 → 빠름).
 * 쿠키는 위조할 수 있으므로 이것은 화면 이동용일 뿐이다.
 * 실제 데이터 보호는 반드시 API/서버 컴포넌트에서 requireUser로 한다.
 */
export function redirectIfSignedOut(req: Request, loginPath = "/login"): Response | undefined {
  if (getSessionCookie(req)) return undefined;
  const url = new URL(loginPath, req.url);
  const from = new URL(req.url);
  url.searchParams.set("next", from.pathname + from.search);
  return Response.redirect(url, 307);
}

/** 로그인 후 돌아갈 주소. 외부 주소로 보내는 공격(오픈 리다이렉트)을 막기 위해 같은 사이트 경로만 허용한다. */
export function safeNextPath(next: string | null | undefined, fallback = "/"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  return next;
}
