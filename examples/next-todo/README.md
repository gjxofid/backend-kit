# 예제: 할 일 앱 (모듈 5개 전부 연결)

| 기능 | 모듈 | 파일 |
| --- | --- | --- |
| 가입·로그인·로그아웃, 서버 컴포넌트 세션 | auth | `src/server/auth.ts`, `src/app/api/auth/[...all]/route.ts`, `src/app/page.tsx` |
| 내 할 일 만들기·수정·삭제 (남의 것은 404) | db | `src/server/todos.ts`, `src/app/api/todos/[id]/route.ts` |
| 검색·완료 필터·최신순·더 보기 | list-query | `src/app/api/todos/route.ts`, `src/app/todo-app.tsx` |
| 입력 검증·에러 표시·환경변수 검증 | validation | `src/server/env.ts`, `src/app/todo-app.tsx` |
| 외부 API 프록시(npm 레지스트리) | api-proxy | `src/app/api/packages/[name]/route.ts` |

## 실행
```bash
cp .env.example .env.local      # DATABASE_URL, BETTER_AUTH_SECRET 채우기
npm install
npm run db:migrate              # drizzle/ 의 SQL 적용
npm run dev                     # predev에서 ../../modules → src/kit 복사
```
스모크 테스트(앱 실행 중): `BASE=http://localhost:3000 npm run smoke`

`src/kit`은 복사본이라 저장소에 올리지 않습니다(.gitignore). 실제 프로젝트에서는 복사본을 커밋합니다.
