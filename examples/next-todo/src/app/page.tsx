import { headers } from "next/headers";
import { getUser } from "@/kit/auth";
import { auth } from "@/server/auth";
import { AuthForm } from "./auth-form";
import { TodoApp } from "./todo-app";

// 서버 컴포넌트에서 세션 확인 → 첫 화면부터 로그인 상태에 맞게 그린다(깜빡임 없음).
export default async function Home() {
  const user = await getUser(auth, await headers());
  return (
    <main>
      <h1>할 일</h1>
      <p className="sub">
        backend-kit의 <code>auth</code> · <code>db</code> · <code>list-query</code> · <code>validation</code> · <code>api-proxy</code>를 연결한 예제
      </p>
      {user ? <TodoApp userName={user.name} /> : <AuthForm />}
    </main>
  );
}
