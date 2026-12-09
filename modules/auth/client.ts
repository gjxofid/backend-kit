"use client";
import { createAuthClient } from "better-auth/react";

/**
 * 프론트(클라이언트 컴포넌트)에서 쓰는 로그인 함수들.
 *
 *   const { data: session, isPending } = authClient.useSession();
 *   await authClient.signUp.email({ email, password, name });
 *   await authClient.signIn.email({ email, password });
 *   await authClient.signIn.social({ provider: "kakao", callbackURL: "/mypage" });
 *   await authClient.signOut();
 *
 * 같은 도메인에서 API를 제공하면 baseURL은 생략해도 된다.
 */
export const authClient = createAuthClient();

/** Better Auth 에러 코드 → 화면에 보여줄 한국어 메시지 */
export const AUTH_ERROR_MESSAGES: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "이메일 또는 비밀번호가 올바르지 않습니다.",
  USER_ALREADY_EXISTS: "이미 가입된 이메일입니다.",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "이미 가입된 이메일입니다.",
  PASSWORD_TOO_SHORT: "비밀번호는 8자 이상이어야 합니다.",
  PASSWORD_TOO_LONG: "비밀번호가 너무 깁니다.",
  INVALID_EMAIL: "이메일 형식이 올바르지 않습니다.",
  EMAIL_NOT_VERIFIED: "이메일 인증이 필요합니다.",
  TOO_MANY_REQUESTS: "시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.",
};

export function authErrorMessage(error: { code?: string; message?: string; status?: number } | null | undefined): string {
  if (!error) return "";
  if (error.status === 429) return AUTH_ERROR_MESSAGES.TOO_MANY_REQUESTS!;
  return (error.code && AUTH_ERROR_MESSAGES[error.code]) || "로그인 처리 중 문제가 발생했습니다.";
}
