import type { CacheStore } from "./stores";

export type CacheStatus = "HIT" | "MISS" | "STALE";

export interface CachedResult<T> {
  data: T;
  cache: CacheStatus;
  /** 데이터를 실제로 받아 온 시각 (ms). 화면에서 "n초 전 기준" 표시나 카운트다운 보정에 쓴다. */
  fetchedAt: number;
}

export interface CachedLoaderOptions {
  store: CacheStore;
  /** 이 시간 안이면 외부 API를 부르지 않고 캐시를 준다 */
  ttlMs: number;
  /** 외부 API가 실패했을 때, 이 시간 안의 직전 값이면 대신 준다. 0이면 사용 안 함 */
  staleOnErrorMs?: number;
  now?: () => number;
  /** 캐시 저장소 장애 시 호출(기본: console.warn). 저장소가 죽어도 API는 계속 동작한다. */
  onStoreError?: (err: unknown) => void;
}

/**
 * 키 단위 캐시 + 실패 시 직전 값 + 동시 요청 합치기.
 *
 *   const cached = createCachedLoader({ store, ttlMs: 20_000, staleOnErrorMs: 120_000 });
 *   const { data, cache } = await cached.get(`subway:${station}`, () => fetchArrivals(station));
 *
 * 동시 요청 합치기: 캐시가 비었을 때 같은 키로 요청 10개가 한꺼번에 와도 외부 API는 1번만 부른다.
 * (한 인스턴스 안에서만. 인스턴스가 여러 개면 각자 1번씩)
 */
export function createCachedLoader(options: CachedLoaderOptions) {
  const now = options.now ?? Date.now;
  const staleMs = options.staleOnErrorMs ?? 0;
  const onStoreError = options.onStoreError ?? ((e) => console.warn("[api-proxy] cache store error", e));
  const inflight = new Map<string, Promise<CachedResult<unknown>>>();

  async function safeGet<T>(key: string) {
    try {
      return await options.store.get<T>(key);
    } catch (e) {
      onStoreError(e);
      return undefined;
    }
  }

  async function load<T>(key: string, loader: () => Promise<T>): Promise<CachedResult<T>> {
    const entry = await safeGet<T>(key);
    if (entry && now() - entry.storedAt < options.ttlMs) {
      return { data: entry.value, cache: "HIT", fetchedAt: entry.storedAt };
    }
    try {
      const value = await loader();
      const storedAt = now();
      try {
        await options.store.set(key, { value, storedAt }, options.ttlMs + staleMs);
      } catch (e) {
        onStoreError(e);
      }
      return { data: value, cache: "MISS", fetchedAt: storedAt };
    } catch (err) {
      if (entry && staleMs > 0 && now() - entry.storedAt < options.ttlMs + staleMs) {
        return { data: entry.value, cache: "STALE", fetchedAt: entry.storedAt };
      }
      throw err;
    }
  }

  return {
    get<T>(key: string, loader: () => Promise<T>): Promise<CachedResult<T>> {
      const running = inflight.get(key);
      if (running) return running as Promise<CachedResult<T>>;
      const p = load(key, loader).finally(() => inflight.delete(key));
      inflight.set(key, p);
      return p;
    },
  };
}
