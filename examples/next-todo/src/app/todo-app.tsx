"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { authClient } from "@/kit/auth/client";
import { toListSearchParams, type PageResponse } from "@/kit/list-query/client";
import { ApiError, apiFetch } from "@/kit/validation/client";

type Todo = { id: string; title: string; done: boolean; createdAt: string };
type Filter = "all" | "open" | "done";

export function TodoApp({ userName }: { userName: string }) {
  const router = useRouter();
  const [items, setItems] = useState<Todo[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [fieldError, setFieldError] = useState("");
  const [pkg, setPkg] = useState<string>("");

  const qs = toListSearchParams({ q, done: filter === "all" ? undefined : filter === "done", limit: 5 });

  const load = useCallback(
    async (after: string | null) => {
      const url = `/api/todos?${qs}${after ? `&cursor=${encodeURIComponent(after)}` : ""}`;
      const page = await apiFetch<PageResponse<Todo>>(url);
      setItems((prev) => (after ? [...prev, ...page.items] : page.items));
      setCursor(page.nextCursor);
    },
    [qs],
  );

  useEffect(() => {
    load(null).catch(() => {});
  }, [load]);

  useEffect(() => {
    apiFetch<{ data: { version: string }; stale: boolean }>("/api/packages/zod")
      .then((r) => setPkg(`zod 최신 버전 ${r.data.version}${r.stale ? " (지난 값)" : ""}`))
      .catch(() => setPkg("외부 API 조회 실패"));
  }, []);

  async function add(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const title = String(new FormData(form).get("title"));
    setFieldError("");
    try {
      await apiFetch("/api/todos", { method: "POST", json: { title } });
      form.reset();
      await load(null);
    } catch (err) {
      if (err instanceof ApiError) setFieldError(err.firstFieldErrors().title ?? err.message);
    }
  }

  async function toggle(t: Todo) {
    const updated = await apiFetch<Todo>(`/api/todos/${t.id}`, { method: "PATCH", json: { done: !t.done } });
    setItems((prev) => prev.map((x) => (x.id === t.id ? updated : x)));
  }

  async function remove(t: Todo) {
    await apiFetch(`/api/todos/${t.id}`, { method: "DELETE" });
    setItems((prev) => prev.filter((x) => x.id !== t.id));
  }

  return (
    <>
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <strong>{userName}님</strong>
          <button onClick={async () => { await authClient.signOut(); router.refresh(); }}>로그아웃</button>
        </div>
        <form className="row" style={{ marginTop: 14 }} onSubmit={add} noValidate>
          <input name="title" type="text" placeholder="할 일 입력" aria-label="할 일" />
          <button className="primary">추가</button>
        </form>
        {fieldError && <p className="error" role="alert">{fieldError}</p>}
      </div>

      <div className="card">
        <div className="row">
          <input type="search" placeholder="검색" aria-label="검색" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="tabs" style={{ marginTop: 10 }} role="group" aria-label="필터">
          {(["all", "open", "done"] as const).map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {{ all: "전체", open: "남은 일", done: "완료" }[f]}
            </button>
          ))}
        </div>
        <ul className="todos">
          {items.map((t) => (
            <li key={t.id} className={t.done ? "done" : ""}>
              <input type="checkbox" checked={t.done} onChange={() => toggle(t)} aria-label={`${t.title} 완료`} />
              <span>{t.title}</span>
              <button onClick={() => remove(t)} aria-label={`${t.title} 삭제`}>삭제</button>
            </li>
          ))}
          {items.length === 0 && <li className="muted">할 일이 없습니다.</li>}
        </ul>
        {cursor && <button style={{ marginTop: 8 }} onClick={() => load(cursor)}>더 보기</button>}
      </div>
      <p className="muted">api-proxy 예시: {pkg || "불러오는 중…"}</p>
    </>
  );
}
