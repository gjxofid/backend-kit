# db

Postgres + Drizzle ORM. Neon, Supabase, 로컬 Postgres 등 모두 `DATABASE_URL` 하나로.

## 파일
| 파일 | 내용 |
| --- | --- |
| `client.ts` | `getDb({ url, schema })` 연결 재사용, 서버리스용 설정(prepare: false, 연결 수 제한) |
| `columns.ts` | `idColumn()`(UUID), `timestamps()`(밀리초 정밀도, updatedAt 자동 갱신) |
| `errors.ts` | `mapDbError`/`dbTry`: 중복 → 409, 없는 참조·잘못된 값 → 400 (테이블·제약 이름은 응답에 안 나옴), `orNotFound` |
| `crud.ts` | `createCrud(db, table, { ownerColumn })` get/create/update/remove |
| `testing.ts` | 테스트용 인메모리 Postgres(PGlite). 프로젝트로 복사되지 않음 |

## 붙이는 법
```ts
// src/server/schema.ts
export const posts = pgTable("posts", {
  id: idColumn(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  ...timestamps(),
});

// src/server/db.ts
import "server-only";
export const db = getDb({ url: env.DATABASE_URL, schema });

// 사용
const postRepo = createCrud(db, posts, { ownerColumn: posts.userId });
await postRepo.update(id, patch, { ownerId: me.id }); // 남의 글이면 404
```

마이그레이션 (`drizzle.config.ts`는 예제 참고):
```bash
npx drizzle-kit generate   # 스키마 변경 → SQL 파일 생성 (저장소에 커밋)
npx drizzle-kit migrate    # DB에 적용
```

## 주의
- `ownerColumn`을 지정하면 `ownerId`를 빼먹었을 때 에러를 낸다(실수로 전체 데이터가 열리는 것 방지). 수정으로 소유자를 바꾸는 것도 막는다.
- 남의 데이터는 403이 아니라 404: 그 ID가 존재하는지도 알려주지 않는다.
- Vercel에서는 **풀러 주소** 필수(Supabase 6543 포트, Neon `-pooler`). 안 그러면 연결 수가 금방 찬다.
- 정렬·커서에 쓰는 시각 컬럼은 `timestamps()`처럼 밀리초 정밀도여야 한다(이유는 `list-query` 참고).
