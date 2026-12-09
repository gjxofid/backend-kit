/** 메일 본문. 사용자가 입력한 값은 반드시 escapeHtml을 거친다(메일 클라이언트에서 HTML이 실행·위조되지 않게). */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export interface EmailContent {
  heading: string;
  /** 문단. 줄바꿈은 그대로 유지된다 */
  paragraphs?: string[];
  /** 표 형식 (문의 내용 등): [라벨, 값] */
  fields?: [string, string][];
  button?: { label: string; url: string };
  footer?: string;
}

export function renderEmail(c: EmailContent): { html: string; text: string } {
  const p = (s: string) => `<p style="margin:0 0 12px;line-height:1.6;white-space:pre-wrap">${escapeHtml(s)}</p>`;
  const safeUrl = c.button && /^https?:\/\//.test(c.button.url) ? c.button.url : undefined;
  const html = `<!doctype html><html lang="ko"><body style="margin:0;background:#f6f6f6;font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;color:#111">
<div style="max-width:560px;margin:24px auto;background:#fff;border-radius:12px;padding:28px">
<h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(c.heading)}</h1>
${(c.paragraphs ?? []).map(p).join("\n")}
${
  c.fields?.length
    ? `<table style="width:100%;border-collapse:collapse;margin:8px 0 16px">${c.fields
        .map(([k, v]) => `<tr><th style="text-align:left;vertical-align:top;padding:8px;border-top:1px solid #eee;width:28%;color:#666;font-weight:500">${escapeHtml(k)}</th><td style="padding:8px;border-top:1px solid #eee;white-space:pre-wrap">${escapeHtml(v)}</td></tr>`)
        .join("")}</table>`
    : ""
}
${safeUrl && c.button ? `<p><a href="${escapeHtml(safeUrl)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px">${escapeHtml(c.button.label)}</a></p>` : ""}
${c.footer ? `<p style="margin-top:24px;color:#888;font-size:12px">${escapeHtml(c.footer)}</p>` : ""}
</div></body></html>`;

  const text = [
    c.heading,
    "",
    ...(c.paragraphs ?? []).flatMap((s) => [s, ""]),
    ...(c.fields ?? []).map(([k, v]) => `${k}: ${v}`),
    ...(safeUrl && c.button ? ["", `${c.button.label}: ${safeUrl}`] : []),
    ...(c.footer ? ["", c.footer] : []),
  ].join("\n");
  return { html, text };
}
