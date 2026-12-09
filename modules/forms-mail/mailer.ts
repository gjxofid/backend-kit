/**
 * 메일 보내기. 제공자를 바꿔 끼울 수 있게 인터페이스로 둔다.
 * - resendProvider: 실제 발송 (Resend, 무료 사용량 있음. 보내는 도메인 인증 필요)
 * - memoryProvider: 개발·테스트용. 보내지 않고 outbox에 쌓고 콘솔에 요약만 찍는다.
 */
export interface MailMessage {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  /** 같은 키로 두 번 보내면 한 번만 발송 (재시도 중복 방지) */
  idempotencyKey?: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<{ id: string }>;
}

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
function assertSafe(message: MailMessage) {
  // 헤더 주입 방지: 제목·주소에 줄바꿈이 들어가면 거부
  for (const v of [message.subject, message.replyTo, ...[message.to].flat()]) {
    if (v !== undefined && /[\r\n]/.test(v)) throw new Error("메일 헤더에 줄바꿈을 넣을 수 없습니다.");
  }
  for (const addr of [message.replyTo, ...[message.to].flat()]) {
    if (addr !== undefined && !EMAIL_RE.test(addr)) throw new Error(`잘못된 메일 주소: ${addr}`);
  }
}

export function resendProvider(options: { apiKey: string; from: string; fetch?: typeof fetch }): Mailer {
  const f = options.fetch ?? fetch;
  return {
    async send(message) {
      assertSafe(message);
      const res = await f("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          "content-type": "application/json",
          ...(message.idempotencyKey ? { "idempotency-key": message.idempotencyKey } : {}),
        },
        body: JSON.stringify({
          from: options.from,
          to: [message.to].flat(),
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
          ...(message.replyTo ? { reply_to: message.replyTo } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok || !body.id) throw new Error(`메일 발송 실패 (${res.status}${body.message ? `: ${body.message}` : ""})`);
      return { id: body.id };
    },
  };
}

export function memoryProvider(options: { log?: boolean } = {}) {
  const outbox: (MailMessage & { id: string })[] = [];
  const sentKeys = new Map<string, string>();
  const mailer: Mailer & { outbox: typeof outbox } = {
    outbox,
    async send(message) {
      assertSafe(message);
      if (message.idempotencyKey && sentKeys.has(message.idempotencyKey)) return { id: sentKeys.get(message.idempotencyKey)! };
      const id = `mem_${outbox.length + 1}`;
      outbox.push({ ...message, id });
      if (message.idempotencyKey) sentKeys.set(message.idempotencyKey, id);
      if (options.log ?? true) console.info(`[mail] → ${[message.to].flat().join(", ")} | ${message.subject}`);
      return { id };
    },
  };
  return mailer;
}
