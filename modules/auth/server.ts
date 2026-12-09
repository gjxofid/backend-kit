import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { authSchema } from "./schema";

/**
 * 로그인 서버 설정. 직접 비밀번호 해시·세션을 구현하지 않고 Better Auth를 감싼다.
 * (비밀번호는 scrypt 해시, 세션은 httpOnly 쿠키, CSRF는 Origin 검사로 막는다)
 *
 * 환경변수:
 *   BETTER_AUTH_SECRET   32자 이상 무작위 문자열 (openssl rand -base64 32)
 *   BETTER_AUTH_URL      배포 주소 (예: https://my-app.vercel.app). 로컬은 http://localhost:3000
 *   소셜 로그인을 켤 때만: GOOGLE_CLIENT_ID/SECRET, GITHUB_..., KAKAO_..., NAVER_...
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type SocialProvider = "google" | "github" | "kakao" | "naver";

export interface CreateAuthOptions {
  db: PgDatabase<any, any, any>;
  secret: string;
  baseURL: string;
  /** 다른 주소(예: Vercel 미리보기 배포)에서도 로그인 요청을 허용할 때 */
  trustedOrigins?: string[];
  /** 켜고 싶은 소셜 로그인 → { clientId, clientSecret } */
  social?: Partial<Record<SocialProvider, { clientId: string; clientSecret: string }>>;
  /** 비밀번호 재설정 메일 보내기. 없으면 재설정 기능이 꺼진다(메일 모듈과 연결) */
  sendResetPassword?: (data: { email: string; name: string; url: string }) => Promise<void>;
  /** 로그인 시도 제한 (Better Auth 내장). 기본: 켜짐(운영), 테스트에서는 끌 수 있다 */
  rateLimit?: boolean;
  /** 세션 유지 기간(초). 기본 7일 */
  sessionExpiresIn?: number;
}

export function createAuth(options: CreateAuthOptions) {
  if (options.secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET은 32자 이상이어야 합니다. `openssl rand -base64 32`로 만드세요.");
  }

  return betterAuth({
    secret: options.secret,
    baseURL: options.baseURL,
    trustedOrigins: options.trustedOrigins,
    database: drizzleAdapter(options.db, { provider: "pg", schema: authSchema }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
      ...(options.sendResetPassword
        ? {
            sendResetPassword: async ({ user, url }) =>
              options.sendResetPassword!({ email: user.email, name: user.name, url }),
            revokeSessionsOnPasswordReset: true,
          }
        : {}),
    },
    socialProviders: options.social,
    user: {
      additionalFields: {
        // input: false → 가입·프로필 수정 요청에 role을 넣어도 무시된다. 역할 변경은 rbac 모듈의 setUserRole로만.
        role: { type: "string", required: false, defaultValue: "user", input: false },
      },
    },
    session: {
      expiresIn: options.sessionExpiresIn ?? 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24, // 하루에 한 번만 만료 시간을 연장 (DB 쓰기 줄이기)
    },
    advanced: {
      // Better Auth는 NODE_ENV=test일 때 Origin(CSRF) 검사를 기본으로 끈다.
      // E2E 테스트를 test 모드로 돌려도 실제와 같게 동작하도록 항상 켜 둔다.
      disableOriginCheck: false,
    },
    rateLimit: {
      enabled: options.rateLimit ?? true,
      // 서버리스에서 memory는 인스턴스마다 따로 센다. 정확히 막으려면 "database"나 secondaryStorage(Redis)로.
      storage: "memory",
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
