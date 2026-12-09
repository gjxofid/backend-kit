# auth

로그인은 직접 구현하지 않고 [Better Auth](https://www.better-auth.com)를 감싼다. 비밀번호 해시(scrypt), httpOnly 세션 쿠키, CSRF(Origin) 검사, 로그인 시도 제한은 라이브러리가 처리하고, 이 모듈은 설정과 연결 코드를 표준화한다.

## 파일
| 파일 | 위치 | 내용 |
| --- | --- | --- |
| `schema.ts` | 서버 | user/session/account/verification 테이블 (Drizzle) |
| `server.ts` | 서버 | `createAuth({ db, secret, baseURL, social? })` |
| `session.ts` | 서버 | `getUser`, `requireUser`(없으면 401) |
| `next.ts` | 서버 | `authRouteHandlers`, `redirectIfSignedOut`(proxy.ts용), `safeNextPath` |
| `client.ts` | 프론트 | `authClient`(useSession, signIn, signUp, signOut), 한국어 에러 메시지 |

## 붙이는 법 (예제: `examples/next-todo`)
1. `src/server/schema.ts`에서 `export * from "@/kit/auth/schema"` 후 마이그레이션
2. `src/server/auth.ts`: `export const auth = createAuth({ db, secret: env.BETTER_AUTH_SECRET, baseURL: env.BETTER_AUTH_URL })`
3. `app/api/auth/[...all]/route.ts`: `export const { GET, POST } = authRouteHandlers(auth)`
4. API에서 `const me = await requireUser(auth, req)`, 서버 컴포넌트에서 `getUser(auth, await headers())`
5. 프론트에서 `authClient.signIn.email(...)`, 에러는 `authErrorMessage(error)`

소셜 로그인: `createAuth({ ..., social: { kakao: { clientId, clientSecret } } })`. 각 서비스 개발자 콘솔에 콜백 주소 `https://<도메인>/api/auth/callback/<kakao|naver|google|github>` 등록 필요.

## 주의
- `user.role`(기본 "user")은 키트가 추가한 컬럼이다. 가입 요청에 `role`을 넣어도 무시된다. 바꾸는 방법은 rbac 모듈의 `setUserRole`뿐.
- `user.id`는 text다. 내 테이블의 `userId`도 `text(...).references(() => user.id)`.
- `BETTER_AUTH_SECRET`은 32자 이상(`openssl rand -base64 32`). 짧으면 시작할 때 에러.
- Better Auth는 `NODE_ENV=test`에서 Origin 검사를 기본으로 끄는데, 이 모듈은 항상 켠다(E2E가 실제와 같게).
- 로그인 시도 제한은 메모리 저장이라 서버리스에서는 인스턴스별이다. 운영 수준이 필요하면 Better Auth의 `secondaryStorage`(Redis) 설정.
- `proxy.ts`의 쿠키 확인은 화면 이동용이다. 데이터 보호는 API의 `requireUser`로.
- 이메일 인증·비밀번호 재설정 메일은 메일 모듈(계획 중)과 연결해야 켜진다. 지금은 꺼져 있다.
- Better Auth 버전을 올리면 테이블이 바뀔 수 있다 → `npx @better-auth/cli generate`로 비교.
