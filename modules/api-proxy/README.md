# api-proxy

API 키가 필요한 외부 API를 브라우저 대신 서버가 호출한다. front_3(서울 지하철·버스)에서 겪은 문제(키 노출, 하루 호출 한도, 원천 API 장애)를 일반화했다.

## 기능
| 함수 | 하는 일 |
| --- | --- |
| `createCachedLoader` | 키 단위 TTL 캐시, 같은 키 동시 요청 1번으로 합치기, 외부 실패 시 보관 기간 안의 직전 값(STALE) |
| `fetchUpstream(Json)` | 제한 시간, 재시도(5xx·429·네트워크 오류만, 지수 백오프), 응답 스키마 검증, 로그에 키 가림 |
| `createUpstreamQuota` | 외부 API 일일 한도(한국 시간 자정 초기화) |
| `createRateLimit` + `clientIp` | 우리 API를 사용자(IP)별로 제한, `RateLimit-*` 헤더 |
| `proxyJson` | `{ data, fetchedAt, stale }` 응답 + CDN 캐시 헤더(`s-maxage`), STALE은 CDN에 안 남김 |
| `memoryStore` / `upstashStore` | 저장소. 서버리스에서 한도를 정확히 지키려면 Upstash Redis |

## 붙이는 법
`examples/next-todo/src/app/api/packages/[name]/route.ts`가 전체 예시다. 순서는 **사용자 제한 → 캐시 → (캐시가 없을 때만) 외부 한도 → 외부 호출**.

```ts
const store = process.env.UPSTASH_REDIS_REST_URL
  ? upstashStore({ url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN! })
  : memoryStore();
```

## 주의
- 메모리 저장소는 서버리스 인스턴스마다 따로 센다. 포트폴리오 트래픽에는 충분하지만 "하루 1,000건"을 정확히 지켜야 하면 Upstash.
- 공공 API 한도 초기화 시각은 API마다 다를 수 있다(확인 필요). `window` 옵션으로 바꿀 수 있다.
- Vercel 함수 지역: 서울 공공 API는 미국 지역에서 연결이 실패한 적이 있다 → `vercel.json`에 `"regions": ["icn1"]`.
- `fetchedAt`을 프론트로 넘겨 "n초 전 기준" 표시나 카운트다운 보정에 쓴다.
