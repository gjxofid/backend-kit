import { AppError, errors } from "../validation/errors";
import type { CounterStore } from "./stores";

/**
 * 고정 창(fixed window) 카운터 두 가지 용도:
 * 1) upstreamQuota: 외부 API 일일 한도 지키기 (예: 서울 지하철 API 하루 1,000건)
 * 2) rateLimit: 우리 API를 한 사용자가 과도하게 부르는 것 막기 (IP 기준)
 *
 * 고정 창은 창 경계에서 잠깐 2배까지 허용될 수 있다. 포트폴리오·소규모 서비스에서는 충분하고,
 * 더 엄격해야 하면 슬라이딩 창 방식으로 바꾼다.
 */

export interface LimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  remaining: number;
  /** 창이 끝나기까지 남은 초 */
  resetInSec: number;
}

const DAY_MS = 86_400_000;
const KST_OFFSET_MS = 9 * 3_600_000;

/** 한국 시간 자정에 초기화되는 하루 창. 공공 API 한도는 대개 자정 기준이다. (확인 필요: API마다 다를 수 있음) */
export function kstDayWindow(now: number) {
  const start = Math.floor((now + KST_OFFSET_MS) / DAY_MS) * DAY_MS - KST_OFFSET_MS;
  return { id: new Date(start + KST_OFFSET_MS).toISOString().slice(0, 10), endsAt: start + DAY_MS };
}

export function fixedWindow(windowMs: number) {
  return (now: number) => {
    const start = Math.floor(now / windowMs) * windowMs;
    return { id: String(start), endsAt: start + windowMs };
  };
}

export interface CounterOptions {
  store: CounterStore;
  limit: number;
  window: (now: number) => { id: string; endsAt: number };
  now?: () => number;
}

export function createCounter(name: string, options: CounterOptions) {
  const now = options.now ?? Date.now;
  return {
    async hit(subject = "global"): Promise<LimitResult> {
      const t = now();
      const w = options.window(t);
      const ttl = Math.max(1000, w.endsAt - t + 1000);
      const count = await options.store.incr(`${name}:${subject}:${w.id}`, ttl);
      return {
        allowed: count <= options.limit,
        count,
        limit: options.limit,
        remaining: Math.max(0, options.limit - count),
        resetInSec: Math.ceil((w.endsAt - t) / 1000),
      };
    },
  };
}

/** 외부 API 한도. 한도를 넘으면 호출하지 않고 RATE_LIMITED를 던진다(캐시의 직전 값이 있으면 그걸 쓰게 된다). */
export function createUpstreamQuota(name: string, options: Omit<CounterOptions, "window"> & { window?: CounterOptions["window"] }) {
  const counter = createCounter(`quota:${name}`, { window: kstDayWindow, ...options });
  return {
    /** 호출 직전에 부른다. */
    async take(): Promise<LimitResult> {
      const r = await counter.hit();
      if (!r.allowed) throw errors.rateLimited(r.resetInSec, "외부 서비스 호출 한도에 도달했습니다.");
      return r;
    },
  };
}

/** 사용자별 요청 제한. 응답 헤더(RateLimit-*)를 함께 돌려준다. */
export function createRateLimit(name: string, options: Omit<CounterOptions, "window"> & { windowMs: number }) {
  const counter = createCounter(`rl:${name}`, { ...options, window: fixedWindow(options.windowMs) });
  return {
    async check(subject: string) {
      const r = await counter.hit(subject);
      const headers = {
        "RateLimit-Limit": String(r.limit),
        "RateLimit-Remaining": String(r.remaining),
        "RateLimit-Reset": String(r.resetInSec),
      };
      if (!r.allowed) {
        throw new AppError("RATE_LIMITED", "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.", {
          headers: { ...headers, "Retry-After": String(Math.max(1, r.resetInSec)) },
        });
      }
      return { ...r, headers };
    },
  };
}

/**
 * 요청한 사용자의 IP. Vercel은 x-forwarded-for 첫 값을 실제 IP로 채워 준다.
 * 직접 운영하는 서버에서는 이 헤더를 사용자가 위조할 수 있으므로, 신뢰하는 프록시 뒤에서만 쓴다.
 */
export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]!.trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}
