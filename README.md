# backend-kit

PROJECT_BRIEF.md로 만드는 프론트엔드 프로젝트에 **복사해서 붙이는 백엔드 모듈 모음**입니다.
주제·기능을 어떻게 고르든 필요한 백엔드 조각만 가져다 연결할 수 있도록, 모듈마다 독립된 폴더·문서·테스트를 갖습니다.

- Claude(또는 사람)가 처음 읽을 문서: **[MODULES.md](./MODULES.md)** (선택 → 모듈 대응표, 작업 절차)
- 전부 연결한 실제 예제: [examples/next-todo](./examples/next-todo) (Next.js 16 + Postgres)

## 모듈
| 모듈 | 한 줄 설명 |
| --- | --- |
| [validation](./modules/validation) | 입력 검증, 통일된 에러 응답, 라우트 래퍼, 환경변수 검증 |
| [api-proxy](./modules/api-proxy) | 외부 API 키 숨김, 캐시·실패 시 직전 값, 재시도, 호출 한도 |
| [db](./modules/db) | Postgres(Drizzle) 연결, 공통 컬럼, DB 에러 변환, 소유자 범위 CRUD |
| [list-query](./modules/list-query) | 검색·필터·정렬·커서 페이지네이션, URL 상태·무한 스크롤 |
| [auth](./modules/auth) | Better Auth 기반 이메일·소셜 로그인, 세션, 보호 라우트 |
| [rbac](./modules/rbac) | 역할·권한표, 관리자 API 보호, 역할 변경 감사 기록 |
| [upload](./modules/upload) | 이미지 업로드 (R2·S3 임시 주소, 파일 내용으로 형식 확인) |
| [forms-mail](./modules/forms-mail) | 문의 폼, 메일 발송, 봇 차단 |
| [stats](./modules/stats) | 대시보드 집계 (한국 시간 기준 시계열·KPI·상위 N) |
| [community](./modules/community) | 게시글·댓글·좋아요 |
| [content](./modules/content) | 마크다운 블로그·문서 |
| [payments](./modules/payments) | 토스페이먼츠 결제 (테스트 모드) |

## 쓰는 법
```bash
node backend-kit/scripts/copy-modules.mjs src/kit auth list-query
# → 의존 모듈(validation, db)까지 src/kit에 복사하고, 설치할 패키지와 환경변수를 알려줌
```

## 설계 원칙
1. **복사해서 쓴다.** 패키지로 묶지 않아 프로젝트마다 고칠 수 있고, 무엇이 들어갔는지 코드로 보인다.
2. **보안이 걸린 부분은 검증된 라이브러리를 감싼다.** 비밀번호·세션은 Better Auth, SQL은 Drizzle(파라미터 바인딩).
3. **핵심 코드는 표준 `Request`/`Response`만 쓴다.** Next.js 없이 테스트하고, 다른 서버로도 옮길 수 있다.
4. **실패를 기본으로 설계한다.** 외부 API 장애, 한도 초과, 위조된 입력·쿠키·커서, 남의 데이터 접근을 모두 테스트한다.

## 검증
```bash
npm install
npm run check        # 타입 검사 + 테스트 (인메모리 Postgres라 DB 설치 불필요)
```
- 모듈 테스트: 정상 흐름과 실패 흐름(검증 실패, 위조 커서·쿠키·서명, 다른 사용자 데이터, CSRF, 무차별 대입, 외부 API 장애·지연·한도, 결제 금액 위조, 가짜 이미지, 동시 요청)
- 예제 앱: 실제 Postgres 16에 마이그레이션 → Next.js 프로덕션 빌드 → HTTP 스모크 테스트 22항목
