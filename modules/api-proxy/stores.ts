/**
 * 캐시·카운터 저장소.
 *
 * 왜 바꿔 끼울 수 있게 했나:
 * Vercel 같은 서버리스 환경은 요청마다 다른 인스턴스가 응답할 수 있고, 인스턴스는 수시로 사라진다.
 * 그래서 메모리 저장소는 "인스턴스마다 따로" 동작한다. (호출 한도를 정확히 지켜야 하면 Redis를 쓴다)
 * - 개발·트래픽 적은 포트폴리오: memory 로 충분
 * - 외부 API 일일 한도를 정확히 지켜야 함 / 여러 인스턴스가 같은 캐시를 써야 함: upstash
 */

export interface CacheEntry<T> {
  value: T;
  /** 저장한 시각 (ms) */
  storedAt: number;
}

export interface CacheStore {
  get<T>(key: string): Promise<CacheEntry<T> | undefined>;
  /** keepMs 동안 보관한다(신선 기간 + 실패 대비 보관 기간) */
  set<T>(key: string, entry: CacheEntry<T>, keepMs: number): Promise<void>;
}

export interface CounterStore {
  /** key를 1 올리고 올린 뒤 값을 돌려준다. 처음 만들 때만 ttlMs 만료를 건다. */
  incr(key: string, ttlMs: number): Promise<number>;
}

export function memoryStore(options: { maxEntries?: number; now?: () => number } = {}): CacheStore & CounterStore {
  const maxEntries = options.maxEntries ?? 500;
  const now = options.now ?? Date.now;
  const map = new Map<string, { data: unknown; expiresAt: number }>();

  const read = (key: string) => {
    const hit = map.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= now()) {
      map.delete(key);
      return undefined;
    }
    // 최근 사용한 항목을 뒤로 보내 오래 안 쓴 것부터 지운다(LRU)
    map.delete(key);
    map.set(key, hit);
    return hit;
  };

  const write = (key: string, data: unknown, ttlMs: number) => {
    map.delete(key);
    map.set(key, { data, expiresAt: now() + ttlMs });
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  return {
    async get<T>(key: string) {
      return read(key)?.data as CacheEntry<T> | undefined;
    },
    async set(key, entry, keepMs) {
      write(key, entry, keepMs);
    },
    async incr(key, ttlMs) {
      const hit = read(key);
      const next = ((hit?.data as number | undefined) ?? 0) + 1;
      if (hit) hit.data = next;
      else write(key, next, ttlMs);
      return next;
    },
  };
}

/**
 * Upstash Redis REST API 저장소 (추가 패키지 없이 fetch만 사용).
 * 환경변수: UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN
 */
export function upstashStore(options: {
  url: string;
  token: string;
  prefix?: string;
  fetch?: typeof fetch;
}): CacheStore & CounterStore {
  const f = options.fetch ?? fetch;
  const prefix = options.prefix ?? "kit:";
  const base = options.url.replace(/\/+$/, "");

  async function call<T>(path: string, body: unknown): Promise<T> {
    const res = await f(`${base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Upstash 요청 실패 (${res.status})`);
    return (await res.json()) as T;
  }

  return {
    async get<T>(key: string) {
      const { result } = await call<{ result: string | null }>("", ["GET", prefix + key]);
      return result ? (JSON.parse(result) as CacheEntry<T>) : undefined;
    },
    async set(key, entry, keepMs) {
      await call("", ["SET", prefix + key, JSON.stringify(entry), "PX", Math.max(1, Math.round(keepMs))]);
    },
    async incr(key, ttlMs) {
      // SET NX로 만료를 처음 한 번만 걸고 INCR. 어떤 Redis 버전에서도 동작한다.
      const out = await call<{ result: unknown }[]>("/pipeline", [
        ["SET", prefix + key, "0", "PX", Math.max(1, Math.round(ttlMs)), "NX"],
        ["INCR", prefix + key],
      ]);
      return Number(out[1]?.result);
    },
  };
}
