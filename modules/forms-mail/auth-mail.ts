import type { Mailer } from "./mailer";
import { renderEmail } from "./template";

/**
 * auth 모듈의 비밀번호 재설정 메일과 연결:
 *   createAuth({ ..., sendResetPassword: resetPasswordSender(mailer, { appName: "타건소" }) })
 */
export function resetPasswordSender(mailer: Mailer, options: { appName: string }) {
  return async ({ email, name, url }: { email: string; name: string; url: string }) => {
    const content = renderEmail({
      heading: `${options.appName} 비밀번호 재설정`,
      paragraphs: [`${name}님, 아래 버튼을 눌러 새 비밀번호를 설정하세요.`, "본인이 요청하지 않았다면 이 메일을 무시하세요. 링크는 1시간 뒤 만료됩니다."],
      button: { label: "비밀번호 재설정", url },
    });
    await mailer.send({ to: email, subject: `[${options.appName}] 비밀번호 재설정 안내`, ...content });
  };
}
