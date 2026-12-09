# validation

입력 검증과 에러 응답을 모든 API에서 같은 방식으로 처리한다. 다른 모든 모듈이 이 모듈에 의존한다.

## 파일
| 파일 | 위치 | 내용 |
| --- | --- | --- |
| `errors.ts` | 서버 | `AppError`, `errors.notFound()` 등, Zod 에러 → 필드 에러 변환 |
| `route.ts` | 서버 | `defineRoute({ body, query, params }, handler)` |
| `env.ts` | 서버 | `createEnv(schema)` 시작 시 환경변수 검증 (값은 에러에 안 나옴) |
| `client.ts` | 프론트 | `apiFetch`, `ApiError` (`err.firstFieldErrors()`로 폼 에러 표시) |

## 붙이는 법
```ts
// src/server/env.ts
import "server-only";
import { z } from "zod";
import { createEnv } from "@/kit/validation";
export const env = createEnv(z.object({ DATABASE_URL: z.url() }));

// src/lib/schemas.ts  ← 프론트 폼과 서버가 같이 쓰는 스키마
export const contactInput = z.object({ email: z.email("이메일 형식이 아닙니다"), message: z.string().min(10) });

// app/api/contact/route.ts
export const POST = defineRoute({ body: contactInput }, async ({ body }) => {
  // body는 이미 검증·타입 지정됨. 실패하면 자동으로 422 + fields
  return { ok: true };
});

// 프론트
try { await apiFetch("/api/contact", { method: "POST", json: values }); }
catch (e) { if (e instanceof ApiError) setErrors(e.firstFieldErrors()); }
```

## 규칙
- 핸들러가 객체를 돌려주면 200 JSON, `undefined`면 204, `Response`면 그대로.
- 예상한 실패는 `throw errors.xxx()`(상태코드 그대로 응답), 예상 못 한 예외는 500 + 일반 메시지(내부 내용은 로그에만).
- 쿼리 문자열은 전부 문자열이다. 숫자는 `z.coerce.number()`, 불리언은 `list-query`의 `queryBoolean()`.
- 상태코드: 400 형식 오류 · 401 로그인 필요 · 403 권한 없음 · 404 없음(남의 데이터 포함) · 409 중복 · 413 너무 큼 · 415 JSON 아님 · 422 검증 실패 · 429 한도 · 502 외부 API 실패
