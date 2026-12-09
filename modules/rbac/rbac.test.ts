import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { authSchema, createAuth, user, type Auth } from "../auth";
import { createTestDb } from "../db/testing";
import { defineRoute } from "../validation";
import { auditLog, definePolicy, promoteByEmail, rbacSchema, requirePermission, setUserRole } from "./index";

const policy = definePolicy({
  roles: ["user", "staff", "admin"],
  permissions: {
    "orders:read": ["staff", "admin"],
    "orders:refund": ["admin"],
    "users:role": ["admin"],
  },
});

const BASE = "http://localhost:3000";
const schema = { ...authSchema, ...rbacSchema };
let t: Awaited<ReturnType<typeof createTestDb<typeof schema>>>;
let auth: Auth;

async function signUp(email: string, extra: Record<string, unknown> = {}) {
  const res = await auth.handler(
    new Request(`${BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { origin: BASE, "content-type": "application/json" },
      body: JSON.stringify({ email, password: "password-123", name: email.split("@")[0], ...extra }),
    }),
  );
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const body = await res.json();
  return { cookie, id: body.user?.id as string, status: res.status, body };
}

beforeAll(async () => {
  t = await createTestDb(schema);
  auth = createAuth({ db: t.db, secret: "test-secret-test-secret-test-secret-123", baseURL: BASE, rateLimit: false });
});
afterAll(() => t.close());

describe("definePolicy", () => {
  it("권한표대로 판단하고, 모르는 역할은 거부", () => {
    expect(policy.can("staff", "orders:read")).toBe(true);
    expect(policy.can("staff", "orders:refund")).toBe(false);
    expect(policy.can("superuser", "orders:read")).toBe(false);
    expect(policy.can(undefined, "orders:read")).toBe(false);
    expect(policy.permissionsOf("staff")).toEqual(["orders:read"]);
  });

  it("표에 없는 역할을 쓰면 시작 단계에서 에러", () => {
    expect(() => definePolicy({ roles: ["user"], permissions: { x: ["admin" as "user"] } })).toThrow("없는 역할");
  });
});

describe("역할과 보호 라우트", () => {
  it("가입 요청에 role: admin을 넣어도 user로 저장된다", async () => {
    const r = await signUp("sneaky@test.com", { role: "admin" });
    // Better Auth는 input:false 필드를 조용히 버린다(가입은 성공, 역할은 기본값).
    expect(r.status).toBe(200);
    const [row] = await t.db.select().from(user).where(eq(user.email, "sneaky@test.com"));
    expect(row!.role).toBe("user");
  });

  it("세션의 user에 role이 들어 있다", async () => {
    const r = await signUp("plain@test.com");
    const session = await auth.api.getSession({ headers: new Headers({ cookie: r.cookie }) });
    expect((session!.user as { role?: string }).role).toBe("user");
  });

  it("401 → 403 → 200 순서로 막는다", async () => {
    const route = defineRoute({}, async ({ req }) => {
      const me = await requirePermission(auth, req, policy, "orders:read");
      return { ok: true, me: me.email };
    });
    const call = (cookie?: string) => route(new Request(`${BASE}/api/admin/orders`, { headers: cookie ? { cookie } : {} }));

    expect((await call()).status).toBe(401);
    const u = await signUp("customer@test.com");
    expect((await call(u.cookie)).status).toBe(403);

    const s = await signUp("staff@test.com");
    await promoteByEmail(t.db, "staff@test.com", "staff");
    // 역할은 세션을 새로 읽을 때 반영된다(쿠키 캐시를 쓰지 않으므로 바로 반영)
    expect((await call(s.cookie)).status).toBe(200);
  });
});

describe("setUserRole", () => {
  it("역할 변경과 감사 기록, 마지막 관리자 보호", async () => {
    const a = await signUp("admin1@test.com");
    await promoteByEmail(t.db, "admin1@test.com");
    const target = await signUp("target@test.com");

    const updated = await setUserRole(t.db, { policy, targetUserId: target.id, role: "staff", actorId: a.id });
    expect(updated.role).toBe("staff");
    const logs = await t.db.select().from(auditLog).where(eq(auditLog.targetId, target.id));
    expect(logs[0]).toMatchObject({ action: "user.role.change", actorId: a.id, meta: { from: "user", to: "staff" } });

    await expect(setUserRole(t.db, { policy, targetUserId: target.id, role: "god", actorId: a.id })).rejects.toMatchObject({ status: 400 });
    await expect(setUserRole(t.db, { policy, targetUserId: "nope", role: "user", actorId: a.id })).rejects.toMatchObject({ status: 404 });

    // admin1이 유일한 관리자 → 스스로 강등 불가
    await expect(setUserRole(t.db, { policy, targetUserId: a.id, role: "user", actorId: a.id })).rejects.toMatchObject({ status: 409 });
    // 관리자가 둘이면 가능
    await setUserRole(t.db, { policy, targetUserId: target.id, role: "admin", actorId: a.id });
    await expect(setUserRole(t.db, { policy, targetUserId: a.id, role: "user", actorId: target.id })).resolves.toMatchObject({ role: "user" });
  });

  it("역할 변경 API 예시: 관리자만, 입력 검증 포함", async () => {
    const boss = await signUp("boss@test.com");
    await promoteByEmail(t.db, "boss@test.com");
    const victim = await signUp("victim@test.com");

    const PATCH = defineRoute(
      { params: z.object({ id: z.string().min(1) }), body: z.object({ role: z.enum(policy.roles) }) },
      async ({ req, params, body }) => {
        const me = await requirePermission(auth, req, policy, "users:role");
        return setUserRole(t.db, { policy, targetUserId: params.id, role: body.role, actorId: me.id });
      },
    );
    const req = (cookie: string, role: string) =>
      new Request(`${BASE}/api/admin/users/${victim.id}`, { method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ role }) });
    const ctx = { params: Promise.resolve({ id: victim.id }) };

    expect((await PATCH(req(victim.cookie, "admin"), ctx)).status).toBe(403); // 자기 자신을 관리자로 못 올림
    expect((await PATCH(req(boss.cookie, "root"), ctx)).status).toBe(422);
    expect((await (await PATCH(req(boss.cookie, "staff"), ctx)).json()).role).toBe("staff");
  });
});
