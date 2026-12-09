/**
 * 토스페이먼츠 서버 API (결제 승인·조회·취소).
 * 인증: Basic base64("시크릿키:")  — 시크릿 키 뒤에 콜론, 비밀번호 없음.
 * 시크릿 키는 서버 환경변수에만. 클라이언트 키(test_ck_/live_ck_)만 브라우저에 노출해도 된다.
 */
export interface TossPayment {
  paymentKey: string;
  orderId: string;
  status: "READY" | "IN_PROGRESS" | "WAITING_FOR_DEPOSIT" | "DONE" | "CANCELED" | "PARTIAL_CANCELED" | "ABORTED" | "EXPIRED";
  totalAmount: number;
  method?: string | null;
  approvedAt?: string | null;
}

export class TossError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TossError";
  }
  /** 네트워크 장애·토스 서버 오류: 결과를 모르는 상태 → 실패로 확정하면 안 된다 */
  get isUnknownOutcome() {
    return this.code === "NETWORK" || this.status >= 500;
  }
}

export function createTossClient(options: { secretKey: string; fetch?: typeof fetch; allowLive?: boolean; baseUrl?: string }) {
  if (!/^(test|live)_(g)?sk_/.test(options.secretKey)) throw new Error("토스페이먼츠 시크릿 키 형식이 아닙니다 (test_sk_ 또는 live_sk_).");
  if (options.secretKey.startsWith("live_") && !options.allowLive) {
    throw new Error("라이브 키가 들어왔습니다. 실제 돈이 결제됩니다. 의도한 것이면 allowLive: true를 명시하세요.");
  }
  const f = options.fetch ?? fetch;
  const base = options.baseUrl ?? "https://api.tosspayments.com";
  const auth = `Basic ${Buffer.from(`${options.secretKey}:`).toString("base64")}`;

  async function call<T>(method: "GET" | "POST", path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    let res: Response;
    try {
      res = await f(`${base}${path}`, {
        method,
        headers: {
          authorization: auth,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new TossError(0, "NETWORK", `토스페이먼츠 연결 실패: ${(e as Error).message}`);
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new TossError(res.status, String(data.code ?? "UNKNOWN"), String(data.message ?? `HTTP ${res.status}`));
    return data as T;
  }

  return {
    isTest: options.secretKey.startsWith("test_"),
    confirm: (input: { paymentKey: string; orderId: string; amount: number }, idempotencyKey: string) =>
      call<TossPayment>("POST", "/v1/payments/confirm", input, idempotencyKey),
    getPayment: (paymentKey: string) => call<TossPayment>("GET", `/v1/payments/${encodeURIComponent(paymentKey)}`),
    cancel: (paymentKey: string, cancelReason: string, idempotencyKey: string) =>
      call<TossPayment>("POST", `/v1/payments/${encodeURIComponent(paymentKey)}/cancel`, { cancelReason }, idempotencyKey),
  };
}

export type TossClient = ReturnType<typeof createTossClient>;
