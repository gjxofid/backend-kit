import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineRoute } from "../validation";
import {
  clientIp,
  createCachedLoader,
  createRateLimit,
  createUpstreamQuota,
  fetchUpstream,
  fetchUpstreamJson,
  kstDayWindow,
  memoryStore,
  proxyJson,
  redactUrl,
  upstashStore,
} from "./index";

function clock(start = Date.UTC(2026, 11, 9, 6, 0, 0)) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

const noSleep = async () => {};

describe("memoryStore", () => {
  it("만료와 최대 개수(LRU)를 지킨다", async () => {
    const c = clock();
    const s = memoryStore({ maxEntries: 2, now: c.now });
    await s.set("a", { value: 1, storedAt: 0 }, 1000);
    await s.set("b", { value: 2, storedAt: 0 }, 1000);
    await s.get("a"); // a를 최근 사용으로
    await s.set("c", { value: 3, storedAt: 0 }, 1000); // b가 밀려남
    expect(await s.get("b")).toBeUndefined();
    expect((await s.get("a"))?.value).toBe(1);
    c.advance(1001);
    expect(await s.get("a")).toBeUndefined();
  });

  it("incr는 만료 후 다시 1부터", async () => {
    const c = clock();
    const s = memoryStore({ now: c.now });
    expect(await s.incr("k", 1000)).toBe(1);
    expect(await s.incr("k", 1000)).toBe(2);
    c.advance(1001);
    expect(await s.incr("k", 1000)).toBe(1);
  });
});

describe("createCachedLoader", () => {
  it("TTL 안에서는 HIT, 지나면 MISS", async () => {
    const c = clock();
    const loader = vi.fn(async () => "v");
    const cache = createCachedLoader({ store: memoryStore({ now: c.now }), ttlMs: 20_000, now: c.now });
    expect((await cache.get("k", loader)).cache).toBe("MISS");
    c.advance(19_999);
    expect((await cache.get("k", loader)).cache).toBe("HIT");
    c.advance(2);
    expect((await cache.get("k", loader)).cache).toBe("MISS");
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("동시 요청은 한 번만 부른다", async () => {
    let calls = 0;
    const cache = createCachedLoader({ store: memoryStore(), ttlMs: 1000 });
    const slow = () => new Promise<number>((r) => setTimeout(() => r(++calls), 20));
    const results = await Promise.all(Array.from({ length: 10 }, () => cache.get("k", slow)));
    expect(calls).toBe(1);
    expect(new Set(results.map((r) => r.data))).toEqual(new Set([1]));
  });

  it("실패하면 보관 기간 안의 직전 값을 STALE로, 지나면 에러", async () => {
    const c = clock();
    const store = memoryStore({ now: c.now });
    const cache = createCachedLoader({ store, ttlMs: 20_000, staleOnErrorMs: 120_000, now: c.now });
    await cache.get("k", async () => "old");
    c.advance(60_000);
    const r = await cache.get("k", async () => {
      throw new Error("down");
    });
    expect(r).toMatchObject({ data: "old", cache: "STALE" });
    c.advance(81_000);
    await expect(cache.get("k", async () => Promise.reject(new Error("down")))).rejects.toThrow("down");
  });

  it("캐시 저장소가 죽어도 API는 동작한다", async () => {
    const broken = { get: async () => Promise.reject(new Error("redis down")), set: async () => Promise.reject(new Error("redis down")) };
    const onStoreError = vi.fn();
    const cache = createCachedLoader({ store: broken, ttlMs: 1000, onStoreError });
    expect((await cache.get("k", async () => 42)).data).toBe(42);
    expect(onStoreError).toHaveBeenCalledTimes(2);
  });
});

describe("fetchUpstream", () => {
  it("5xx는 재시도, 성공하면 응답", async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response("", { status: 503 })).mockResolvedValueOnce(Response.json({ ok: 1 }));
    const res = await fetchUpstream("https://api.example.com/x", { fetch: f, sleep: noSleep });
    expect(await res.json()).toEqual({ ok: 1 });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("4xx는 재시도하지 않고, 에러에 키가 남지 않는다", async () => {
    const f = vi.fn().mockResolvedValue(new Response("", { status: 401 }));
    const err = await fetchUpstream("https://api.example.com/x?serviceKey=SECRET123", { fetch: f, retries: 3, sleep: noSleep }).catch((e) => e);
    expect(f).toHaveBeenCalledTimes(1);
    expect(err.code).toBe("UPSTREAM_FAILED");
    expect(String(err.cause.message)).not.toContain("SECRET123");
  });

  it("제한 시간을 넘기면 실패", async () => {
    const hang = (_: unknown, init: RequestInit) =>
      new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    const err = await fetchUpstream("https://api.example.com/x", { fetch: hang as typeof fetch, timeoutMs: 30, retries: 0 }).catch((e) => e);
    expect(err.code).toBe("UPSTREAM_FAILED");
    expect(String(err.cause.message)).toContain("30ms 초과");
  });

  it("fetchUpstreamJson: 스키마가 다르면 UPSTREAM_FAILED", async () => {
    const f = async () => Response.json({ items: "nope" });
    const schema = z.object({ items: z.array(z.string()) });
    await expect(fetchUpstreamJson("https://a.b/x", { fetch: f, parse: schema.parse })).rejects.toMatchObject({ code: "UPSTREAM_FAILED" });
  });

  it("redactUrl: 쿼리와 경로의 키를 가린다", () => {
    expect(redactUrl("http://swopenapi.seoul.go.kr/api/subway/4d6a5a4b6c6f736d38364a4f7a6e72/json/x?serviceKey=abc&q=1")).toBe(
      "http://swopenapi.seoul.go.kr/api/subway/***/json/x?serviceKey=***&q=1",
    );
  });
});

describe("limits", () => {
  it("한국 시간 자정 기준으로 하루를 나눈다", () => {
    // 2026-12-09 14:59 UTC = 12-09 23:59 KST, 15:00 UTC = 12-10 00:00 KST
    expect(kstDayWindow(Date.UTC(2026, 11, 9, 14, 59)).id).toBe("2026-12-09");
    expect(kstDayWindow(Date.UTC(2026, 11, 9, 15, 0)).id).toBe("2026-12-10");
  });

  it("외부 API 한도를 넘으면 429와 Retry-After", async () => {
    const c = clock();
    const quota = createUpstreamQuota("subway", { store: memoryStore({ now: c.now }), limit: 2, now: c.now });
    await quota.take();
    await quota.take();
    const err = await quota.take().catch((e) => e);
    expect(err.status).toBe(429);
    expect(Number(err.headers["Retry-After"])).toBeGreaterThan(0);
  });

  it("IP별 요청 제한은 IP마다 따로, 창이 지나면 초기화", async () => {
    const c = clock();
    const rl = createRateLimit("api", { store: memoryStore({ now: c.now }), limit: 1, windowMs: 60_000, now: c.now });
    expect((await rl.check("1.1.1.1")).headers["RateLimit-Remaining"]).toBe("0");
    await rl.check("2.2.2.2");
    const err = await rl.check("1.1.1.1").catch((e) => e);
    expect(err.status).toBe(429);
    expect(err.headers["RateLimit-Limit"]).toBe("1");
    c.advance(60_000);
    await expect(rl.check("1.1.1.1")).resolves.toBeTruthy();
  });

  it("clientIp", () => {
    expect(clientIp(new Request("http://x", { headers: { "x-forwarded-for": "3.3.3.3, 10.0.0.1" } }))).toBe("3.3.3.3");
    expect(clientIp(new Request("http://x"))).toBe("unknown");
  });
});

describe("upstashStore (가짜 Redis REST 서버)", () => {
  function fakeUpstash() {
    const db = new Map<string, string>();
    const exec = (cmd: (string | number)[]) => {
      const [op, key, ...rest] = cmd.map(String) as [string, string, ...string[]];
      if (op === "GET") return db.get(key) ?? null;
      if (op === "SET") {
        if (rest.includes("NX") && db.has(key)) return null;
        db.set(key, rest[0]!);
        return "OK";
      }
      if (op === "INCR") {
        const v = Number(db.get(key) ?? 0) + 1;
        db.set(key, String(v));
        return v;
      }
      throw new Error(op);
    };
    const f = vi.fn(async (url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer tok");
      const body = JSON.parse(String(init.body));
      return url.endsWith("/pipeline") ? Response.json(body.map((c: string[]) => ({ result: exec(c) }))) : Response.json({ result: exec(body) });
    });
    return { db, f };
  }

  it("get/set/incr가 Redis 명령으로 바뀐다", async () => {
    const { db, f } = fakeUpstash();
    const s = upstashStore({ url: "https://r.upstash.io/", token: "tok", fetch: f as typeof fetch });
    await s.set("a", { value: { x: 1 }, storedAt: 5 }, 1000);
    expect(await s.get("a")).toEqual({ value: { x: 1 }, storedAt: 5 });
    expect(await s.incr("n", 1000)).toBe(1);
    expect(await s.incr("n", 1000)).toBe(2);
    expect([...db.keys()]).toEqual(["kit:a", "kit:n"]);
  });
});

describe("실사용 시나리오: 키를 숨긴 프록시 라우트", () => {
  it("캐시·한도·실패 시 직전 값이 함께 동작한다", async () => {
    const c = clock();
    const store = memoryStore({ now: c.now });
    const cache = createCachedLoader({ store, ttlMs: 20_000, staleOnErrorMs: 120_000, now: c.now });
    const quota = createUpstreamQuota("subway", { store, limit: 2, now: c.now });
    let upstreamUp = true;
    const upstream = vi.fn(async (url: string) => {
      if (!upstreamUp) return new Response("", { status: 500 });
      return Response.json({ station: new URL(url).searchParams.get("q"), trains: [3, 7] });
    });

    // app/api/arrivals/route.ts 에 들어갈 코드와 같은 모양
    const GET = defineRoute({ query: z.object({ station: z.string().min(1).max(20) }) }, async ({ query }) => {
      const result = await cache.get(`arr:${query.station}`, async () => {
        await quota.take();
        return fetchUpstreamJson(`https://api.example.com/arr?key=SECRET&q=${encodeURIComponent(query.station)}`, {
          fetch: upstream as typeof fetch,
          sleep: noSleep,
        });
      });
      return proxyJson(result, { sMaxAge: 15 });
    });

    const call = () => GET(new Request("http://x/api/arrivals?station=강남"));

    const r1 = await call();
    expect(r1.headers.get("x-cache")).toBe("MISS");
    expect(r1.headers.get("cache-control")).toContain("s-maxage=15");
    expect((await r1.json()).data.station).toBe("강남");
    expect(JSON.stringify(await (await call()).json())).not.toContain("SECRET");

    c.advance(21_000);
    upstreamUp = false;
    const r3 = await call();
    expect(r3.headers.get("x-cache")).toBe("STALE");
    expect(r3.headers.get("cache-control")).toBe("no-store");
    expect((await r3.json()).stale).toBe(true);

    c.advance(200_000);
    upstreamUp = true;
    const r4 = await call(); // 한도(2회) 초과 → 직전 값도 만료 → 429
    expect(r4.status).toBe(429);
    expect(upstream).toHaveBeenCalledTimes(3); // 1회 성공 + 실패 1회(재시도 포함 2번)
  });
});
