import { AppError, errors } from "../validation/errors";

export interface UpstreamFetchOptions extends RequestInit {
  /** 한 번 시도의 제한 시간. 기본 5초 */
  timeoutMs?: number;
  /** 실패 시 다시 시도할 횟수. 기본 1 (총 2번) */
  retries?: number;
  /** 재시도 사이 기본 대기(ms). 시도마다 2배 + 무작위 흔들림. 기본 300 */
  backoffMs?: number;
  /** 테스트용 */
  sleep?: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
}

/** 로그에 URL을 남길 때 키·토큰 같은 쿼리 값을 가린다. */
export function redactUrl(url: string | URL, secretParams = ["key", "apikey", "api_key", "servicekey", "token", "access_token"]): string {
  const u = new URL(url);
  for (const name of [...u.searchParams.keys()]) {
    if (secretParams.includes(name.toLowerCase())) u.searchParams.set(name, "***");
  }
  // 서울시 API처럼 키가 경로에 들어가는 경우도 있으므로, 긴 영숫자 경로 조각도 가린다.
  u.pathname = u.pathname
    .split("/")
    .map((seg) => (/^[A-Za-z0-9%]{24,}$/.test(seg) ? "***" : seg))
    .join("/");
  return u.toString();
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * 외부 API 호출: 제한 시간 + 재시도. 4xx(429 등 일부 제외)는 다시 시도해도 같으므로 바로 실패한다.
 * 실패하면 AppError(UPSTREAM_FAILED)를 던지고, 메시지에는 키를 넣지 않는다.
 */
export async function fetchUpstream(url: string | URL, options: UpstreamFetchOptions = {}): Promise<Response> {
  const { timeoutMs = 5000, retries = 1, backoffMs = 300, sleep, fetch: f = fetch, ...init } = options;
  const wait = sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const safeUrl = redactUrl(url);
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await wait(backoffMs * 2 ** (attempt - 1) * (0.75 + Math.random() * 0.5));
    try {
      const res = await f(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) return res;
      lastError = new Error(`${safeUrl} → HTTP ${res.status}`);
      if (!RETRYABLE_STATUS.has(res.status)) break;
    } catch (err) {
      lastError = err instanceof Error && err.name === "TimeoutError" ? new Error(`${safeUrl} → ${timeoutMs}ms 초과`) : err;
    }
  }
  throw errors.upstream(undefined, lastError);
}

/** fetchUpstream + JSON 파싱 + (선택) 스키마 검증. parse에는 zod 스키마의 .parse를 넘기면 된다. */
export async function fetchUpstreamJson<T = unknown>(
  url: string | URL,
  options: UpstreamFetchOptions & { parse?: (data: unknown) => T } = {},
): Promise<T> {
  const { parse, ...rest } = options;
  const res = await fetchUpstream(url, rest);
  let data: unknown;
  try {
    data = await res.json();
  } catch (cause) {
    throw errors.upstream("외부 서비스가 올바르지 않은 응답을 보냈습니다.", cause);
  }
  if (!parse) return data as T;
  try {
    return parse(data);
  } catch (cause) {
    if (cause instanceof AppError) throw cause;
    throw errors.upstream("외부 서비스 응답 형식이 예상과 다릅니다.", cause);
  }
}
