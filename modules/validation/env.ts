import { z } from "zod";

/**
 * 서버 환경변수를 시작할 때 한 번 검증한다.
 * 빠진 키가 있으면 "어떤 키가 왜" 틀렸는지만 알려 주고, 값 자체는 에러에 넣지 않는다(키 노출 방지).
 *
 * 사용 예 (src/server/env.ts):
 *   import "server-only";
 *   export const env = createEnv(z.object({
 *     DATABASE_URL: z.url(),
 *     SEOUL_SUBWAY_API_KEY: z.string().min(1),
 *   }));
 *
 * 주의: 이 파일을 클라이언트 컴포넌트에서 import하면 비밀 키가 번들에 들어갈 수 있다.
 * Next.js 프로젝트에서는 반드시 "server-only" 패키지를 함께 import한다.
 */
export class EnvError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`환경변수 설정이 잘못되었습니다:\n${problems.map((p) => `  - ${p}`).join("\n")}\n.env.local 또는 배포 환경변수를 확인하세요.`);
    this.name = "EnvError";
    this.problems = problems;
  }
}

export function createEnv<S extends z.ZodType>(
  schema: S,
  source: Record<string, string | undefined> = process.env,
): z.output<S> {
  // 빈 문자열은 "설정 안 됨"으로 본다. (.env에 KEY= 만 써 둔 경우)
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v !== ""));
  const result = schema.safeParse(cleaned);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const key = issue.path.map(String).join(".") || "(전체)";
    const missing = issue.code === "invalid_type" && !(String(issue.path[0]) in cleaned);
    return missing ? `${key}: 값이 없습니다` : `${key}: ${issue.message}`;
  });
  throw new EnvError(problems);
}
