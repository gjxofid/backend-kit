import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * 봇 막기 3종 (가벼운 것부터):
 * 1) 허니팟: 사람 눈에 안 보이는 입력칸. 봇은 채운다 → 채워져 있으면 봇.
 * 2) 작성 시간 토큰: 폼을 그릴 때 발급한 토큰. 3초 안에 제출하면 봇, 2시간 지나면 만료.
 * 3) Cloudflare Turnstile (선택): 무료 캡차. 스팸이 실제로 들어오기 시작하면 켠다.
 */
export const HONEYPOT_FIELD = "website";

export function createFormToken(secret: string, form: string, now = Date.now()): string {
  const payload = `${form}.${now}`;
  return `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
}

export type TokenCheck = { ok: true } | { ok: false; reason: "invalid" | "too_fast" | "expired" };

export function verifyFormToken(
  token: string | undefined,
  options: { secret: string; form: string; minMs?: number; maxMs?: number; now?: number },
): TokenCheck {
  const parts = (token ?? "").split(".");
  if (parts.length !== 3) return { ok: false, reason: "invalid" };
  const [form, issued, sig] = parts as [string, string, string];
  const expected = createHmac("sha256", options.secret).update(`${form}.${issued}`).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (form !== options.form || a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "invalid" };
  const age = (options.now ?? Date.now()) - Number(issued);
  if (!Number.isFinite(age) || age < 0) return { ok: false, reason: "invalid" };
  if (age < (options.minMs ?? 3000)) return { ok: false, reason: "too_fast" };
  if (age > (options.maxMs ?? 2 * 3600_000)) return { ok: false, reason: "expired" };
  return { ok: true };
}

export async function verifyTurnstile(
  token: string | undefined,
  options: { secret: string; ip?: string; fetch?: typeof fetch },
): Promise<boolean> {
  if (!token) return false;
  const body = new URLSearchParams({ secret: options.secret, response: token });
  if (options.ip && options.ip !== "unknown") body.set("remoteip", options.ip);
  try {
    const res = await (options.fetch ?? fetch)("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
    });
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch {
    return false; // 검증 서비스 장애 시 통과시키지 않는다
  }
}
