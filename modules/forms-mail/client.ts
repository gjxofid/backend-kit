/**
 * 프론트 폼에서 쓰는 것.
 * 1) 서버 컴포넌트에서 토큰을 만들어 폼에 넘긴다:  const token = createFormToken(env.FORM_SECRET, "contact")
 * 2) 폼에 허니팟 칸을 넣는다 (화면·스크린리더 모두에서 숨김):
 *      <input name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" aria-hidden="true" style={HONEYPOT_STYLE} />
 * 3) submitForm으로 보낸다.
 */
export const HONEYPOT_FIELD = "website";
export const HONEYPOT_STYLE = { position: "absolute", left: "-10000px", width: "1px", height: "1px", overflow: "hidden" } as const;

export async function submitForm(url: string, payload: { token: string; data: Record<string, unknown>; honeypot?: string; turnstileToken?: string }) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: payload.token, [HONEYPOT_FIELD]: payload.honeypot ?? "", turnstileToken: payload.turnstileToken, data: payload.data }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(body?.error?.message ?? "전송에 실패했습니다.") as Error & { fields?: Record<string, string[]> };
    err.fields = body?.error?.fields;
    throw err;
  }
  return body as { ok: true };
}
