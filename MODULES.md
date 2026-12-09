# MODULES.md — Claude가 먼저 읽는 파일

이 저장소는 PROJECT_BRIEF.md로 만드는 프론트 프로젝트에 **붙여 쓰는 백엔드 모듈 모음**이다.
패키지로 설치하지 않고, 필요한 모듈 폴더를 프로젝트에 **복사**해서 쓴다. (shadcn/ui 방식)
복사하면 그 프로젝트의 코드가 되므로 자유롭게 고칠 수 있고, 키트 버전에 묶이지 않는다.

## 0. Claude 작업 절차

1. PROJECT_BRIEF.md의 선택(주제, 페이지, 기능, 4-5 데이터와 백엔드)을 읽고 아래 **2. 선택 → 모듈 표**로 필요한 모듈을 고른다.
2. 고른 모듈과 이유를 계획 요약에 포함해 사용자 확인을 받는다. 필요 없는 모듈은 넣지 않는다.
3. 복사한다 (의존 모듈 자동 포함, 테스트 파일 제외, 설치할 패키지·환경변수 출력):
   ```bash
   git clone --depth 1 https://github.com/<계정>/backend-kit /tmp/backend-kit
   node /tmp/backend-kit/scripts/copy-modules.mjs src/kit auth list-query
   ```
4. 각 모듈의 `README.md`를 읽고 "붙이는 법"대로 연결한다. `examples/next-todo`가 전부 연결된 실제 예제다.
5. 키트 코드를 고쳐야 하면 프로젝트 안의 복사본을 고치고, 다른 프로젝트에도 쓸 만한 수정이면 사용자에게 키트 저장소 반영을 제안한다.
6. 복사된 `src/kit/KIT_VERSION.json`은 지우지 않는다(어느 버전을 복사했는지 기록).

## 1. 모듈 목록

| 모듈 | 하는 일 | 의존 | 서버/클라이언트 |
| --- | --- | --- | --- |
| `validation` | Zod 입력 검증, 통일된 에러 응답, 라우트 래퍼 `defineRoute`, 환경변수 검증, 프론트 `apiFetch` | 없음 | 서버 + `client.ts` |
| `api-proxy` | 외부 API 키 숨김, 캐시(실패 시 직전 값), 재시도·타임아웃, 외부 한도·사용자별 요청 제한 | validation | 서버 |
| `db` | Postgres(Drizzle) 연결, 공통 컬럼, DB 에러 → 409/400/404, 소유자 범위 CRUD | validation | 서버 |
| `list-query` | 검색·필터·정렬·커서/페이지 번호 페이지네이션, URL 상태·무한 스크롤 도우미 | validation, db | 서버 + `client.ts`, `schema.ts` |
| `auth` | Better Auth 기반 이메일·소셜(구글·깃허브·카카오·네이버) 로그인, 세션, 보호 라우트 | validation, db | 서버 + `client.ts` |

**계획 중 (2순위)**: `forms-mail`(문의 폼·메일·스팸 방지), `upload`(이미지 업로드), `rbac`(관리자 권한), `stats`(집계 API), `payments`(결제 테스트 모드·웹훅), `community`(게시글·댓글·좋아요), `content`(블로그 MDX)

## 2. PROJECT_BRIEF 선택 → 모듈

### 4-5. 데이터와 백엔드
| 선택 | 모듈 |
| --- | --- |
| 없음 (정적 콘텐츠) | 없음 |
| 브라우저 저장 (localStorage) | 없음. 나중에 서버로 옮길 계획이면 저장 코드를 어댑터로 분리해 둔다 |
| 공개 API (키 불필요) | 보통 없음. 호출 한도가 빡빡하거나 CORS가 막히면 `api-proxy` |
| API 키가 필요한 외부 API | `api-proxy` (+ `validation`) |
| BaaS (Supabase / Firebase) | 키트 대신 BaaS를 쓴다. 단 Supabase는 Postgres이므로 `db`·`list-query`를 그대로 쓸 수 있다 |
| 직접 만든 백엔드 | `validation` + `db` + 필요한 기능별 모듈 |

### 3. 페이지·기능
| 페이지·기능 | 모듈 |
| --- | --- |
| 로그인·회원가입, 마이페이지 | `auth` (+ `db`) |
| 목록 + 상세, 검색, 필터·정렬, 페이지네이션·무한 스크롤 | `list-query` (+ `db`) |
| 사용자가 데이터를 만들고 고치는 웹 앱 | `db` (+ 여러 기기에서 보려면 `auth`) |
| 입력 폼 + 유효성 검사 | `validation` (스키마 하나를 프론트 폼과 서버가 같이 씀) |
| 문의·신청 폼 | `validation` (+ 계획 중 `forms-mail`) |

### 1. 주제별 기본 조합 (참고용, 실제 선택이 우선)
| 주제 | 기본 조합 |
| --- | --- |
| 기업 홈페이지, 랜딩, 이벤트 | 대개 없음. 폼이 있으면 `validation` |
| 개인 포트폴리오, 블로그 | 대개 없음 |
| 쇼핑몰·커머스 | `auth` `list-query` `db` `validation` (+ 계획 중 `payments` `upload`) |
| 대시보드·데이터 시각화 | `auth` `list-query` `db` (+ 계획 중 `rbac` `stats`) |
| 웹 앱(도구형) | `db` `validation`, 로그인이 필요하면 `auth`, 외부 API면 `api-proxy` |
| 커뮤니티·SNS | `auth` `list-query` `db` (+ 계획 중 `community` `upload`) |
| 게임 전적·정보 조회 | `api-proxy` |

## 3. 공통 규칙

- **스택 전제**: Next.js App Router(Route Handler, Server Component), TypeScript, Postgres. 모듈의 핵심 코드는 표준 `Request`/`Response`만 써서 다른 서버에도 옮길 수 있다.
- **비밀 값**: `.env.local`과 배포 환경변수에만. 서버 파일에는 `import "server-only"`. 클라이언트에서 import 가능한 파일은 각 모듈의 `client.ts`(와 `list-query/schema.ts`)뿐이다.
- **에러 응답 형식**은 모든 API가 같다: `{ "error": { "code", "message", "fields"? } }`. 프론트는 `ApiError`로 받는다.
- **데이터 보호는 서버에서**: 화면 숨김·`proxy.ts` 리다이렉트는 편의일 뿐, 사용자별 데이터는 반드시 `requireUser` + `ownerColumn`/`where userId`로 막는다.
- **서버리스 주의**: 메모리 캐시·카운터는 인스턴스마다 따로 동작한다. 한도를 정확히 지켜야 하면 Upstash Redis 저장소를 쓴다. DB는 풀러(pooler) 주소를 쓴다.

## 4. 검증 상태

- 단위·통합 테스트: `npm test` (PGlite 인메모리 Postgres, 설치 없이 실행)
- 실제 Postgres 16 + Next.js 16 예제 빌드 + HTTP 스모크 테스트 22항목: `examples/next-todo`
