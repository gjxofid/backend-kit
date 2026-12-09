import type { CachedResult } from "./cache";

export interface ProxyJsonOptions {
  /** CDN(Vercel Edge 등)이 보관할 시간(초). 0이면 CDN 캐시 안 함 */
  sMaxAge?: number;
  /** 만료 후 이 시간(초) 동안은 옛 값을 먼저 주고 뒤에서 갱신 */
  staleWhileRevalidate?: number;
  headers?: Record<string, string>;
}

/**
 * 캐시 결과를 JSON 응답으로. 본문은 { data, fetchedAt, stale } 형태로 통일한다.
 * - X-Cache 헤더: HIT / MISS / STALE (디버깅용)
 * - STALE(외부 API 실패로 직전 값을 준 경우)은 CDN에 저장하지 않는다.
 */
export function proxyJson<T>(result: CachedResult<T>, options: ProxyJsonOptions = {}): Response {
  const { sMaxAge = 0, staleWhileRevalidate = 0 } = options;
  const cacheControl =
    result.cache === "STALE" || sMaxAge <= 0
      ? "no-store"
      : `public, max-age=0, s-maxage=${sMaxAge}${staleWhileRevalidate ? `, stale-while-revalidate=${staleWhileRevalidate}` : ""}`;
  return Response.json(
    { data: result.data, fetchedAt: new Date(result.fetchedAt).toISOString(), stale: result.cache === "STALE" },
    { headers: { "Cache-Control": cacheControl, "X-Cache": result.cache, ...options.headers } },
  );
}
