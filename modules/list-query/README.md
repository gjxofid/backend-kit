# list-query

목록 API(검색·필터·정렬·페이지네이션)를 모든 프로젝트에서 같은 규칙으로.

```
GET /api/products?q=키보드&sort=-price&limit=20&cursor=...&category=switch&category=keycap&inStock=true
→ { "items": [...], "nextCursor": "..." | null, "total"?: 57 }
```

## 파일
| 파일 | 위치 | 내용 |
| --- | --- | --- |
| `schema.ts` | 서버·프론트 | `listQuerySchema({ sortable, defaultSort, filters })`, `queryBoolean`, `queryArray` |
| `paginate.ts` | 서버 | `paginate`(커서), `paginateOffset`(페이지 번호), `searchCondition`(LIKE 특수문자 처리) |
| `client.ts` | 프론트 | `toListSearchParams`(URL 상태, 기본값 생략), `infiniteListOptions`(TanStack Query `useInfiniteQuery`용) |

## 커서 vs 페이지 번호
- **커서(기본)**: 무한 스크롤, "더 보기", 피드. 새 글이 추가돼도 중복·누락 없음.
- **페이지 번호**(`paginateOffset`): 관리자 표처럼 "5페이지로 이동"이 필요할 때. 데이터가 아주 많으면 뒤 페이지가 느려진다.

## 붙이는 법
`examples/next-todo/src/app/api/todos/route.ts` 참고. 사용자별 목록은 `where`에 `eq(table.userId, me.id)`를 반드시 넣는다.

## 주의
- 정렬 가능한 필드는 `sortable` 목록에 있는 것만 허용한다(임의 컬럼 정렬 차단).
- 정렬 컬럼은 NOT NULL로 만든다.
- 시각 컬럼은 밀리초 정밀도(`timestamps()`). 마이크로초로 저장하면 같은 밀리초 안의 항목이 다음 페이지에서 빠진다(테스트로 재현·확인함).
- 위조된 커서는 422/400으로 응답한다(500이 아님).
- 검색은 `ILIKE '%검색어%'`라 데이터가 수만 건을 넘으면 느려진다. 그때는 Postgres 전문 검색이나 `pg_trgm` 인덱스를 검토한다.
