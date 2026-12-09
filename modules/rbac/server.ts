import { and, count, eq, ne } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { Auth } from "../auth/server";
import { requireUser, type SessionUser } from "../auth/session";
import { errors } from "../validation/errors";
import { user } from "../auth/schema";
import type { Policy } from "./policy";
import { auditLog } from "./schema";

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyDb = PgDatabase<any, any, any>;
type HeaderSource = Request | Headers;

/** 로그인 안 했으면 401, 권한이 없으면 403. 통과하면 사용자를 돌려준다. */
export async function requirePermission<P extends string>(
  auth: Auth,
  src: HeaderSource,
  policy: Policy<string, P>,
  permission: P,
): Promise<SessionUser> {
  const me = await requireUser(auth, src);
  policy.assert((me as { role?: string }).role, permission);
  return me;
}

export async function requireRole(auth: Auth, src: HeaderSource, roles: readonly string[]): Promise<SessionUser> {
  const me = await requireUser(auth, src);
  if (!roles.includes((me as { role?: string }).role ?? "")) throw errors.forbidden();
  return me;
}

export async function writeAudit(
  db: AnyDb,
  entry: { actorId: string | null; action: string; targetType: string; targetId: string; meta?: Record<string, unknown> },
) {
  await db.insert(auditLog).values(entry);
}

/**
 * 역할 변경. 안전장치:
 * - 정의되지 않은 역할은 거부 (422)
 * - 마지막 남은 관리자를 강등하면 아무도 관리할 수 없게 되므로 거부 (409)
 * - 변경 기록을 audit_log에 남긴다
 * 권한 확인(누가 바꿀 수 있는지)은 호출하는 쪽에서 requirePermission으로 먼저 한다.
 */
export async function setUserRole(
  db: AnyDb,
  options: { policy: Policy; targetUserId: string; role: string; actorId: string; adminRole?: string },
) {
  const adminRole = options.adminRole ?? "admin";
  if (!options.policy.isRole(options.role)) {
    throw errors.badRequest(`알 수 없는 역할입니다: ${options.role}`);
  }
  return db.transaction(async (tx) => {
    const [target] = await tx.select({ id: user.id, role: user.role }).from(user).where(eq(user.id, options.targetUserId)).for("update");
    if (!target) throw errors.notFound("사용자를 찾을 수 없습니다.");
    if (target.role === options.role) return target;

    if (target.role === adminRole && options.role !== adminRole) {
      const [{ n } = { n: 0 }] = await tx
        .select({ n: count() })
        .from(user)
        .where(and(eq(user.role, adminRole), ne(user.id, target.id)));
      if (Number(n) === 0) throw errors.conflict("마지막 관리자의 권한은 내릴 수 없습니다.");
    }

    const [updated] = await tx.update(user).set({ role: options.role }).where(eq(user.id, target.id)).returning({ id: user.id, role: user.role });
    await tx.insert(auditLog).values({
      actorId: options.actorId,
      action: "user.role.change",
      targetType: "user",
      targetId: target.id,
      meta: { from: target.role, to: options.role },
    });
    return updated!;
  });
}

/** 첫 관리자 만들기용 (시드 스크립트에서 이메일로 지정). API로 노출하지 않는다. */
export async function promoteByEmail(db: AnyDb, email: string, role = "admin") {
  const [row] = await db.update(user).set({ role }).where(eq(user.email, email.toLowerCase())).returning({ id: user.id });
  if (!row) throw new Error(`promoteByEmail: ${email} 사용자가 없습니다. 먼저 가입하세요.`);
  return row;
}
