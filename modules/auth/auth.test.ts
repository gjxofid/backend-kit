import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { boolean, pgTable, text } from "drizzle-orm/pg-core";
import { z } from "zod";
import { createCrud, idColumn, timestamps } from "../db";
import { createTestDb } from "../db/testing";
import { defineRoute } from "../validation";
import { authSchema, createAuth, requireUser, user, type Auth } from "./index";
import { redirectIfSignedOut, safeNextPath } from "./next";
import { authErrorMessage } from "./client";

// 앱 테이블: 사용자별 할 일 (user.id가 text라서 userId도 text)
const todos = pgTable("todos", {
  id: idColumn(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  done: boolean("done").notNull().default(false),
  ...timestamps(),
});
const schema = { ...authSchema, todos };

const BASE = "http://localhost:3000";
let t: Awaited<ReturnType<typeof createTestDb<typeof schema>>>;
let auth: Auth;

beforeAll(async () => {
  t = await createTestDb(schema);
  auth = createAuth({ db: t.db, secret: "test-secret-test-secret-test-secret-123", baseURL: BASE, rateLimit: false });
});
afterAll(() => t.close());

/** 브라우저처럼 /api/auth/* 호출. 쿠키는 따로 들고 다닌다. */
async function call(path: string, body?: unknown, cookie?: string) {
  const res = await auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin: BASE,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const setCookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return { res, json: await res.json().catch(() => null), cookie: setCookie };
}

async function signUp(email: string, password = "correct-horse-1") {
  const r = await call("/sign-up/email", { email, password, name: email.split("@")[0] });
  expect(r.res.status).toBe(200);
  return r.cookie;
}

describe("가입·로그인·세션", () => {
  it("가입하면 바로 로그인되고, 쿠키는 httpOnly", async () => {
    const r = await call("/sign-up/email", { email: "kim@test.com", password: "correct-horse-1", name: "김" });
    expect(r.res.status).toBe(200);
    const raw = r.res.headers.getSetCookie().join("\n");
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Lax/i);

    const s = await call("/get-session", undefined, r.cookie);
    expect(s.json.user.email).toBe("kim@test.com");
  });

  it("비밀번호는 평문으로 저장되지 않는다", async () => {
    const rows = await t.db.select().from(authSchema.account);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.password).not.toContain("correct-horse-1");
      expect(row.password!.length).toBeGreaterThan(40);
    }
  });

  it("같은 이메일 중복 가입, 짧은 비밀번호는 거부", async () => {
    const dup = await call("/sign-up/email", { email: "kim@test.com", password: "another-pass-1", name: "x" });
    expect(dup.res.status).toBe(422);
    expect(authErrorMessage({ code: dup.json.code })).toBe("이미 가입된 이메일입니다.");

    const short = await call("/sign-up/email", { email: "s@test.com", password: "1234", name: "x" });
    expect(short.res.status).toBe(400);
    expect(authErrorMessage({ code: short.json.code })).toBe("비밀번호는 8자 이상이어야 합니다.");
  });

  it("틀린 비밀번호와 없는 이메일은 같은 메시지 (가입 여부 노출 방지)", async () => {
    const wrong = await call("/sign-in/email", { email: "kim@test.com", password: "wrong-password" });
    const none = await call("/sign-in/email", { email: "nobody@test.com", password: "wrong-password" });
    expect(wrong.res.status).toBe(401);
    expect(none.res.status).toBe(401);
    expect(wrong.json.code).toBe(none.json.code);
  });

  it("로그인 → 로그아웃 후 같은 쿠키로는 세션 없음", async () => {
    const login = await call("/sign-in/email", { email: "kim@test.com", password: "correct-horse-1" });
    expect(login.res.status).toBe(200);
    expect((await call("/get-session", undefined, login.cookie)).json.user.email).toBe("kim@test.com");
    await call("/sign-out", {}, login.cookie);
    expect((await call("/get-session", undefined, login.cookie)).json).toBeNull();
  });

  it("다른 사이트(Origin)에서 온 로그인 요청은 막는다 (CSRF)", async () => {
    const res = await auth.handler(
      new Request(`${BASE}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json", cookie: "x=1" },
        body: JSON.stringify({ email: "kim@test.com", password: "correct-horse-1" }),
      }),
    );
    expect(res.status).toBe(403);
  });

  it("로그인 시도를 반복하면 429 (무차별 대입 방지)", async () => {
    const limited = createAuth({ db: t.db, secret: "test-secret-test-secret-test-secret-123", baseURL: BASE });
    let status = 0;
    for (let i = 0; i < 20 && status !== 429; i++) {
      const res = await limited.handler(
        new Request(`${BASE}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { origin: BASE, "content-type": "application/json", "x-forwarded-for": "9.9.9.9" },
          body: JSON.stringify({ email: "kim@test.com", password: `wrong-${i}` }),
        }),
      );
      status = res.status;
    }
    expect(status).toBe(429);
  });

  it("비밀키가 짧으면 시작 단계에서 막는다", () => {
    expect(() => createAuth({ db: t.db, secret: "short", baseURL: BASE })).toThrow("32자 이상");
  });
});

describe("실사용 시나리오: 로그인 사용자 전용 할 일 API", () => {
  const repo = () => createCrud(t.db, todos, { ownerColumn: todos.userId });
  const POST = defineRoute({ body: z.object({ title: z.string().min(1) }) }, async ({ req, body }) => {
    const me = await requireUser(auth, req);
    return repo().create({ title: body.title, userId: me.id });
  });
  const PATCH = defineRoute(
    { params: z.object({ id: z.uuid() }), body: z.object({ done: z.boolean() }) },
    async ({ req, params, body }) => {
      const me = await requireUser(auth, req);
      return repo().update(params.id, body, { ownerId: me.id });
    },
  );
  const req = (method: string, body: unknown, cookie?: string) =>
    new Request(`${BASE}/api/todos`, {
      method,
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });

  it("로그인 없이 401, 로그인하면 생성, 남의 할 일은 404", async () => {
    expect((await POST(req("POST", { title: "몰래" }))).status).toBe(401);

    const lee = await signUp("lee@test.com");
    const park = await signUp("park@test.com");

    const created = await (await POST(req("POST", { title: "이씨의 할 일" }, lee))).json();
    expect(created.title).toBe("이씨의 할 일");

    const ctx = { params: Promise.resolve({ id: created.id }) };
    expect((await PATCH(req("PATCH", { done: true }, park), ctx)).status).toBe(404);
    const ok = await PATCH(req("PATCH", { done: true }, lee), ctx);
    expect((await ok.json()).done).toBe(true);
  });

  it("위조한 세션 쿠키는 401", async () => {
    const forged = "better-auth.session_token=fake.token";
    expect((await POST(req("POST", { title: "x" }, forged))).status).toBe(401);
  });
});

describe("Next.js 연결 도우미", () => {
  it("쿠키 없으면 로그인 페이지로, 원래 주소를 next에 담는다", async () => {
    const r = redirectIfSignedOut(new Request(`${BASE}/mypage/orders?tab=2`));
    expect(r?.status).toBe(307);
    expect(r?.headers.get("location")).toBe(`${BASE}/login?next=%2Fmypage%2Forders%3Ftab%3D2`);
    const cookie = await signUp("choi@test.com");
    expect(redirectIfSignedOut(new Request(`${BASE}/mypage`, { headers: { cookie } }))).toBeUndefined();
  });

  it("safeNextPath는 외부 주소를 막는다", () => {
    expect(safeNextPath("/mypage?a=1")).toBe("/mypage?a=1");
    for (const bad of ["https://evil.com", "//evil.com", "/\\evil.com", "javascript:alert(1)", null]) {
      expect(safeNextPath(bad)).toBe("/");
    }
  });
});
