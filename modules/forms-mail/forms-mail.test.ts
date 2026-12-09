import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createRateLimit, memoryStore } from "../api-proxy";
import { createTestDb } from "../db/testing";
import {
  createFormToken,
  defineFormRoute,
  escapeHtml,
  formsSchema,
  formSubmissions,
  memoryProvider,
  renderEmail,
  resendProvider,
  resetPasswordSender,
  verifyFormToken,
  verifyTurnstile,
} from "./index";

const SECRET = "form-secret-form-secret-form-secret-1234";
const contactSchema = z.object({
  name: z.string().trim().min(1, "이름을 입력하세요").max(50),
  email: z.email("이메일 형식이 아닙니다"),
  message: z.string().trim().min(10, "10자 이상 입력하세요").max(2000),
});

describe("템플릿", () => {
  it("사용자 입력의 HTML은 escape, javascript: 링크는 버튼에서 제외", () => {
    const { html, text } = renderEmail({
      heading: "새 문의",
      fields: [["메시지", `<img src=x onerror=alert(1)>\n둘째 줄`]],
      button: { label: "열기", url: "javascript:alert(1)" },
    });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("javascript:");
    expect(text).toContain("메시지: <img src=x onerror=alert(1)>\n둘째 줄");
    expect(escapeHtml(`"'&`)).toBe("&quot;&#39;&amp;");
  });
});

describe("메일 제공자", () => {
  it("Resend 요청 형식: Bearer, reply_to, Idempotency-Key", async () => {
    const f = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ id: "re_123" }));
    const m = resendProvider({ apiKey: "re_test", from: "타건소 <noreply@example.com>", fetch: f as unknown as typeof fetch });
    expect(await m.send({ to: "a@b.com", subject: "제목", text: "본문", replyTo: "c@d.com", idempotencyKey: "k1" })).toEqual({ id: "re_123" });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    const h = new Headers(init.headers);
    expect(h.get("authorization")).toBe("Bearer re_test");
    expect(h.get("idempotency-key")).toBe("k1");
    expect(JSON.parse(String(init.body))).toEqual({ from: "타건소 <noreply@example.com>", to: ["a@b.com"], subject: "제목", text: "본문", reply_to: "c@d.com" });
  });

  it("실패 응답은 에러, 헤더 주입·잘못된 주소는 보내기 전에 거부", async () => {
    const m = resendProvider({ apiKey: "k", from: "x@y.com", fetch: (async () => Response.json({ message: "domain not verified" }, { status: 403 })) as typeof fetch });
    await expect(m.send({ to: "a@b.com", subject: "s", text: "t" })).rejects.toThrow("403: domain not verified");
    const mem = memoryProvider({ log: false });
    await expect(mem.send({ to: "a@b.com", subject: "s\r\nBcc: victim@x.com", text: "t" })).rejects.toThrow("줄바꿈");
    await expect(mem.send({ to: "not-an-email", subject: "s", text: "t" })).rejects.toThrow("잘못된 메일 주소");
  });

  it("memoryProvider는 같은 멱등 키를 한 번만 보낸다", async () => {
    const mem = memoryProvider({ log: false });
    await mem.send({ to: "a@b.com", subject: "s", text: "t", idempotencyKey: "same" });
    await mem.send({ to: "a@b.com", subject: "s", text: "t", idempotencyKey: "same" });
    expect(mem.outbox).toHaveLength(1);
  });

  it("비밀번호 재설정 메일", async () => {
    const mem = memoryProvider({ log: false });
    await resetPasswordSender(mem, { appName: "타건소" })({ email: "u@x.com", name: "허", url: "https://shop.example.com/reset?token=abc" });
    expect(mem.outbox[0]!.subject).toBe("[타건소] 비밀번호 재설정 안내");
    expect(mem.outbox[0]!.html).toContain("https://shop.example.com/reset?token=abc");
  });
});

describe("스팸 방지", () => {
  const t0 = 1_800_000_000_000;
  it("작성 시간 토큰: 너무 빠름·만료·위조·다른 폼", () => {
    const token = createFormToken(SECRET, "contact", t0);
    const v = (now: number, form = "contact", tok = token) => verifyFormToken(tok, { secret: SECRET, form, now });
    expect(v(t0 + 5000)).toEqual({ ok: true });
    expect(v(t0 + 1000)).toEqual({ ok: false, reason: "too_fast" });
    expect(v(t0 + 3 * 3600_000)).toEqual({ ok: false, reason: "expired" });
    expect(v(t0 + 5000, "signup")).toEqual({ ok: false, reason: "invalid" });
    expect(v(t0 + 5000, "contact", token.replace(/.$/, "x"))).toEqual({ ok: false, reason: "invalid" });
    expect(v(t0 + 5000, "contact", `contact.${t0 - 10_000}.${token.split(".")[2]}`)).toEqual({ ok: false, reason: "invalid" });
  });

  it("Turnstile: 성공·실패·장애", async () => {
    const ok = (async () => Response.json({ success: true })) as typeof fetch;
    const no = (async () => Response.json({ success: false })) as typeof fetch;
    const down = (async () => { throw new Error("down"); }) as typeof fetch;
    expect(await verifyTurnstile("t", { secret: "s", fetch: ok })).toBe(true);
    expect(await verifyTurnstile("t", { secret: "s", fetch: no })).toBe(false);
    expect(await verifyTurnstile("t", { secret: "s", fetch: down })).toBe(false);
    expect(await verifyTurnstile(undefined, { secret: "s", fetch: ok })).toBe(false);
  });
});

describe("defineFormRoute (DB 저장 포함)", () => {
  let t: Awaited<ReturnType<typeof createTestDb<typeof formsSchema>>>;
  let now = 1_800_000_000_000;
  beforeAll(async () => {
    t = await createTestDb(formsSchema);
  });
  afterAll(() => t.close());

  function setup(overrides: Partial<Parameters<typeof defineFormRoute<typeof contactSchema>>[0]> = {}) {
    const mailer = memoryProvider({ log: false });
    const route = defineFormRoute({
      form: "contact",
      schema: contactSchema,
      mailer,
      notifyTo: "owner@example.com",
      notify: (d) => ({ subject: `[문의] ${d.name}`, replyTo: d.email, content: { heading: "새 문의", fields: [["이름", d.name], ["메일", d.email], ["내용", d.message]] } }),
      tokenSecret: SECRET,
      db: t.db,
      now: () => now,
      ...overrides,
    });
    return { mailer, route };
  }
  const good = { name: "허태량", email: "me@test.com", message: "키보드 대량 구매 문의드립니다." };
  const send = (route: ReturnType<typeof setup>["route"], body: Record<string, unknown>, ip = "1.1.1.1") =>
    route(new Request("http://x/api/contact", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) }));
  const tokenAgo = (ms: number) => createFormToken(SECRET, "contact", now - ms);

  it("정상 제출: 저장하고 관리자에게 메일(답장 주소 = 문의자)", async () => {
    const { mailer, route } = setup();
    const res = await send(route, { token: tokenAgo(10_000), website: "", data: good });
    expect(res.status).toBe(200);
    expect(mailer.outbox[0]).toMatchObject({ to: "owner@example.com", subject: "[문의] 허태량", replyTo: "me@test.com" });
    const rows = await t.db.select().from(formSubmissions);
    expect(rows.at(-1)).toMatchObject({ form: "contact", email: "me@test.com", status: "new" });
    expect(rows.at(-1)!.ipHash).not.toContain("1.1.1.1");
  });

  it("입력 오류는 422와 필드 메시지 (메일·저장 없음)", async () => {
    const { mailer, route } = setup();
    const before = (await t.db.select().from(formSubmissions)).length;
    const res = await send(route, { token: tokenAgo(10_000), data: { ...good, email: "x", message: "짧음" } });
    expect(res.status).toBe(422);
    expect(Object.keys((await res.json()).error.fields).sort()).toEqual(["email", "message"]);
    expect(mailer.outbox).toHaveLength(0);
    expect((await t.db.select().from(formSubmissions)).length).toBe(before);
  });

  it("봇(허니팟·너무 빠름·토큰 없음)은 200으로 속이고 spam으로 저장, 메일 없음", async () => {
    const { mailer, route } = setup();
    for (const body of [
      { token: tokenAgo(10_000), website: "http://spam.example", data: good },
      { token: tokenAgo(500), data: good },
      { data: good },
    ]) {
      const res = await send(route, body);
      expect(res.status).toBe(200);
    }
    expect(mailer.outbox).toHaveLength(0);
    const spam = (await t.db.select().from(formSubmissions)).filter((r) => r.status === "spam");
    expect(spam.map((r) => (r.data as { reason: string }).reason).sort()).toEqual(["honeypot", "token:invalid", "token:too_fast"]);
  });

  it("만료된 토큰은 사람일 수 있으니 안내 메시지(400)", async () => {
    const { route } = setup();
    const res = await send(route, { token: tokenAgo(3 * 3600_000), data: good });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain("새로고침");
  });

  it("IP별 요청 제한 429", async () => {
    const rateLimit = createRateLimit("forms", { store: memoryStore(), limit: 2, windowMs: 600_000 });
    const { route } = setup({ rateLimit });
    expect((await send(route, { token: tokenAgo(10_000), data: good }, "9.9.9.9")).status).toBe(200);
    expect((await send(route, { token: tokenAgo(10_000), data: good }, "9.9.9.9")).status).toBe(200);
    expect((await send(route, { token: tokenAgo(10_000), data: good }, "9.9.9.9")).status).toBe(429);
    expect((await send(route, { token: tokenAgo(10_000), data: good }, "8.8.8.8")).status).toBe(200);
  });

  it("메일이 실패해도 접수는 남고(mail_failed) 사용자에게는 200", async () => {
    const failing = { send: async () => { throw new Error("SMTP down"); } };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { route } = setup({ mailer: failing });
    const res = await send(route, { token: tokenAgo(10_000), data: { ...good, name: "메일실패" } });
    expect(res.status).toBe(200);
    const row = (await t.db.select().from(formSubmissions)).find((r) => (r.data as { name?: string }).name === "메일실패");
    expect(row!.status).toBe("mail_failed");
    err.mockRestore();
  });

  it("DB 없이 쓰면 메일 실패는 502 (문의가 사라지지 않도록 사용자에게 알림)", async () => {
    const failing = { send: async () => { throw new Error("down"); } };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { route } = setup({ mailer: failing, db: undefined });
    expect((await send(route, { token: tokenAgo(10_000), data: good })).status).toBe(502);
    err.mockRestore();
  });

  it("잘못된 설정은 시작할 때 막는다", () => {
    expect(() => setup({ form: "Contact Us" })).toThrow("form 이름");
    expect(() => setup({ tokenSecret: "short" })).toThrow("32자");
  });
});
