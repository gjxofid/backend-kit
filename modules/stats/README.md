# stats

관리자 대시보드의 숫자와 차트. 모든 기간 계산은 **한국 시간** 기준이다(UTC로 묶으면 밤 0~9시 주문이 전날로 잡힌다).

## 함수
| 함수 | 결과 |
| --- | --- |
| `statsQuerySchema()` | `?range=30d` 또는 `?from=2026-11-01&to=2026-11-30`(to 포함) → `{ range, unit }`. 최대 기간 제한 |
| `timeSeries(db, {...})` | `[{ bucket: "2026-12-01", value }]` 일·주(월요일 시작)·월. **빈 칸은 0으로 채움** |
| `kpi(db, {...})` | `{ current, previous, change, changeRate }` 바로 앞 같은 길이 기간과 비교. 직전이 0이면 비율 `null` |
| `topN(db, {...})` | 많이 팔린 상품 등. 같은 값이면 이름순 |

`range.ts`(기간 계산)는 프론트에서도 쓸 수 있다.

## 예
```ts
const base = { table: orders, dateColumn: orders.createdAt, range: query.range, where: [eq(orders.status, "PAID")] };
const revenue = await kpi(db, { ...base, value: sql`coalesce(sum(${orders.amount}), 0)` });
const daily = await timeSeries(db, { ...base, value: sql`sum(${orders.amount})`, unit: query.unit });
```

## 주의
- 날짜 컬럼은 `timestamptz`(키트의 `timestamps()`)여야 한다. Better Auth의 `user.createdAt`은 시간대 없는 timestamp라 경계가 어긋날 수 있다.
- 데이터가 수십만 건을 넘으면 집계가 느려진다 → 날짜 컬럼 인덱스, 그다음은 일별 요약 테이블을 cron으로 미리 계산.
