"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient, authErrorMessage } from "@/kit/auth/client";

export function AuthForm() {
  const router = useRouter();
  const [mode, setMode] = useState<"signIn" | "signUp">("signIn");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email"));
    const password = String(f.get("password"));
    setPending(true);
    setError("");
    const { error } =
      mode === "signUp"
        ? await authClient.signUp.email({ email, password, name: String(f.get("name") || email.split("@")[0]) })
        : await authClient.signIn.email({ email, password });
    setPending(false);
    if (error) return setError(authErrorMessage(error));
    router.refresh();
  }

  return (
    <form className="card" onSubmit={onSubmit}>
      <div className="tabs" role="group" aria-label="로그인 방식">
        <button type="button" aria-pressed={mode === "signIn"} onClick={() => setMode("signIn")}>로그인</button>
        <button type="button" aria-pressed={mode === "signUp"} onClick={() => setMode("signUp")}>회원가입</button>
      </div>
      {mode === "signUp" && (
        <>
          <label htmlFor="name">이름</label>
          <input id="name" name="name" type="text" autoComplete="name" />
        </>
      )}
      <label htmlFor="email">이메일</label>
      <input id="email" name="email" type="email" required autoComplete="email" />
      <label htmlFor="password">비밀번호 (8자 이상)</label>
      <input id="password" name="password" type="password" required minLength={8} autoComplete={mode === "signUp" ? "new-password" : "current-password"} />
      {error && <p className="error" role="alert">{error}</p>}
      <div style={{ marginTop: 14 }}>
        <button className="primary" disabled={pending}>{mode === "signUp" ? "가입하기" : "로그인"}</button>
      </div>
    </form>
  );
}
