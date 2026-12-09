# forms-mail

문의·신청 폼 API, 메일 발송, 봇 차단. auth 모듈의 비밀번호 재설정 메일도 여기서 보낸다.

## 파일
| 파일 | 내용 |
| --- | --- |
| `mailer.ts` | `resendProvider`(실제 발송), `memoryProvider`(개발·테스트) |
| `template.ts` | `renderEmail({ heading, paragraphs, fields, button })` → html + text (입력값 escape) |
| `spam.ts` | 허니팟, 작성 시간 토큰(3초 미만 → 봇, 2시간 초과 → 만료), Cloudflare Turnstile |
| `form-route.ts` | `defineFormRoute(...)`: 요청 제한 → 토큰 → 허니팟 → Turnstile → 검증 → 저장 → 메일 |
| `auth-mail.ts` | `resetPasswordSender(mailer, { appName })` → `createAuth({ sendResetPassword })` |
| `client.ts` | 프론트: `submitForm`, 허니팟 칸 이름·숨김 스타일 |

## 붙이는 법
```ts
// 페이지(서버 컴포넌트): 토큰 발급
const token = createFormToken(env.FORM_SECRET, "contact");

// app/api/contact/route.ts
export const POST = defineFormRoute({
  form: "contact", schema: contactSchema, mailer, notifyTo: env.CONTACT_TO,
  notify: (d) => ({ subject: `[문의] ${d.name}`, replyTo: d.email, content: { heading: "새 문의", fields: [["이름", d.name], ["내용", d.message]] } }),
  tokenSecret: env.FORM_SECRET, db, rateLimit: createRateLimit("contact", { store, limit: 5, windowMs: 600_000 }),
});
```

## 동작 원칙
- 봇으로 판단되면 **성공한 척 200**을 주고 `spam`으로 저장한다(봇이 우회법을 학습하지 못하게).
- 접수를 먼저 저장하고 메일을 보낸다. 메일이 실패해도 문의는 남고 `mail_failed`로 표시된다. (DB 없이 쓰면 502)
- IP는 해시로만 저장한다(개인정보 최소 수집).
- 자동 회신(`autoReply`)은 기본으로 끔: 아무 주소나 입력할 수 있어 남에게 스팸을 보내는 통로가 될 수 있다.

## 주의
- Resend는 보내는 도메인 인증이 필요하다. 인증 전에는 `onboarding@resend.dev`에서 본인 메일로만 보낼 수 있다(확인 필요).
- 무료 사용량·요금은 자주 바뀌므로 가입할 때 확인.
