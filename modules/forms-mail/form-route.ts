import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { z } from "zod";
import { clientIp, type createRateLimit } from "../api-proxy/limits";
import { AppError, errors } from "../validation/errors";
import { defineRoute, type RouteHandler } from "../validation/route";
import type { Mailer, MailMessage } from "./mailer";
import { formSubmissions } from "./schema";
import { HONEYPOT_FIELD, verifyFormToken, verifyTurnstile } from "./spam";
import { renderEmail } from "./template";

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyDb = PgDatabase<any, any, any>;

/**
 * 문의·신청 폼 API 하나를 만든다.
 *
 *   export const POST = defineFormRoute({
 *     form: "contact",
 *     schema: contactSchema,                 // 프론트 폼과 같은 Zod 스키마
 *     mailer, notifyTo: "me@example.com",
 *     notify: (d) => ({ subject: `[문의] ${d.name}`, replyTo: d.email, content: { heading: "새 문의", fields: [...] } }),
 *     tokenSecret: env.FORM_SECRET, db, rateLimit,
 *   });
 *
 * 요청 본문: { token, website(허니팟, 비워야 함), turnstileToken?, data: {...} }
 *
 * 처리 순서: 요청 제한 → 토큰(작성 시간) → 허니팟 → Turnstile → 입력 검증 → 저장 → 관리자에게 메일
 * 봇으로 판단되면 "성공한 척" 200을 준다(봇이 우회 방법을 학습하지 못하게). 저장은 spam 상태로.
 */
export interface FormRouteOptions<S extends z.ZodObject> {
  form: string;
  schema: S;
  mailer: Mailer;
  notifyTo: string;
  notify: (data: z.output<S>) => Omit<MailMessage, "to" | "text" | "html" | "idempotencyKey"> & {
    content: { heading: string; paragraphs?: string[]; fields?: [string, string][] };
  };
  tokenSecret: string;
  db?: AnyDb;
  rateLimit?: ReturnType<typeof createRateLimit>;
  turnstileSecret?: string;
  /** 자동 회신. 주의: 입력한 아무 주소로나 메일이 가므로, 남에게 스팸을 보내는 통로가 될 수 있다. 기본 끔 */
  autoReply?: (data: z.output<S>) => (Omit<MailMessage, "text" | "html" | "idempotencyKey"> & { content: { heading: string; paragraphs?: string[] } }) | null;
  minFillMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
}

export function defineFormRoute<S extends z.ZodObject>(options: FormRouteOptions<S>): RouteHandler {
  if (!/^[a-z0-9-]+$/.test(options.form)) throw new Error("defineFormRoute: form 이름은 소문자·숫자·하이픈만");
  if (options.tokenSecret.length < 32) throw new Error("defineFormRoute: tokenSecret은 32자 이상");

  const envelope = z.object({
    token: z.string().max(200).optional(),
    [HONEYPOT_FIELD]: z.string().max(500).optional(),
    turnstileToken: z.string().max(4000).optional(),
    data: z.unknown(),
  });

  return defineRoute({ body: envelope, maxBodyBytes: 32 * 1024 }, async ({ req, body }) => {
    const ip = clientIp(req);
    const ipHash = createHash("sha256").update(`${options.tokenSecret}:${ip}`).digest("hex").slice(0, 32);
    if (options.rateLimit) await options.rateLimit.check(`${options.form}:${ip}`);

    const saveSpam = async (reason: string) => {
      if (options.db) {
        await options.db.insert(formSubmissions).values({ form: options.form, data: { reason, raw: body.data as Record<string, unknown> }, status: "spam", ipHash });
      }
      return { ok: true };
    };

    const token = verifyFormToken(body.token, { secret: options.tokenSecret, form: options.form, minMs: options.minFillMs, now: options.now?.() });
    if (!token.ok) {
      if (token.reason === "expired") throw new AppError("BAD_REQUEST", "페이지를 너무 오래 열어 두었습니다. 새로고침 후 다시 보내 주세요.");
      return saveSpam(`token:${token.reason}`);
    }
    if (body[HONEYPOT_FIELD]) return saveSpam("honeypot");
    if (options.turnstileSecret && !(await verifyTurnstile(body.turnstileToken, { secret: options.turnstileSecret, ip, fetch: options.fetch }))) {
      throw errors.badRequest("자동 입력 방지 확인에 실패했습니다. 다시 시도해 주세요.");
    }

    const parsed = await options.schema.safeParseAsync(body.data);
    if (!parsed.success) {
      const fields: Record<string, string[]> = {};
      for (const i of parsed.error.issues) (fields[i.path.map(String).join(".") || "_"] ??= []).push(i.message);
      throw new AppError("VALIDATION_FAILED", "입력값을 확인해 주세요.", { fields });
    }
    const data = parsed.data;
    const email = typeof (data as { email?: unknown }).email === "string" ? (data as { email: string }).email : null;

    let submissionId: string = crypto.randomUUID();
    if (options.db) {
      const [row] = await options.db.insert(formSubmissions).values({ form: options.form, data: data as Record<string, unknown>, email, ipHash }).returning({ id: formSubmissions.id });
      submissionId = row!.id;
    }

    const n = options.notify(data);
    try {
      await options.mailer.send({ ...n, to: options.notifyTo, ...renderEmail(n.content), idempotencyKey: `form-${submissionId}` });
      const reply = options.autoReply?.(data);
      if (reply) await options.mailer.send({ ...reply, ...renderEmail(reply.content), idempotencyKey: `form-reply-${submissionId}` });
    } catch (err) {
      console.error(`[forms-mail] ${options.form} 메일 실패`, err);
      if (!options.db) throw errors.upstream("메일을 보내지 못했습니다. 잠시 후 다시 시도해 주세요.", err);
      // 저장은 됐으므로 사용자에게는 접수 완료로 알리고, 관리자 화면에서 mail_failed로 확인한다.
      await options.db.update(formSubmissions).set({ status: "mail_failed" }).where(eq(formSubmissions.id, submissionId));
    }
    return { ok: true };
  });
}
