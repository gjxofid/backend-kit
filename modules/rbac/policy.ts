import { AppError, errors } from "../validation/errors";

/**
 * 역할(role)과 권한(permission)을 코드 한 곳에 표로 정의한다.
 *
 *   export const policy = definePolicy({
 *     roles: ["user", "staff", "admin"],
 *     permissions: {
 *       "orders:read":   ["staff", "admin"],
 *       "orders:refund": ["admin"],
 *       "users:role":    ["admin"],
 *     },
 *   });
 *   policy.can("staff", "orders:refund") // false
 *
 * 화면에서 버튼을 숨기는 데도 같은 표를 쓸 수 있다(policy.ts는 서버 전용 코드가 없음).
 * 단 버튼 숨김은 편의일 뿐이고, 실제 차단은 API의 requirePermission이 한다.
 */
export interface PolicyConfig<R extends string, P extends string> {
  roles: readonly [R, ...R[]];
  permissions: Record<P, readonly R[]>;
}

export function definePolicy<const R extends string, const P extends string>(config: PolicyConfig<R, P>) {
  const roleSet = new Set<string>(config.roles);
  for (const [perm, allowed] of Object.entries(config.permissions) as [string, readonly string[]][]) {
    for (const r of allowed) if (!roleSet.has(r)) throw new Error(`definePolicy: "${perm}"에 없는 역할 "${r}"`);
  }
  const isRole = (value: unknown): value is R => typeof value === "string" && roleSet.has(value);

  return {
    roles: config.roles,
    isRole,
    /** 알 수 없는 역할(DB에 잘못 들어간 값 등)은 권한 없음으로 본다. */
    can(role: string | null | undefined, permission: P): boolean {
      return isRole(role) && (config.permissions[permission] as readonly string[]).includes(role);
    },
    /** 이 역할이 가진 권한 목록 (프론트에 내려 메뉴를 그릴 때) */
    permissionsOf(role: string | null | undefined): P[] {
      if (!isRole(role)) return [];
      return (Object.keys(config.permissions) as P[]).filter((p) => (config.permissions[p] as readonly string[]).includes(role));
    },
    assert(role: string | null | undefined, permission: P): void {
      if (!this.can(role, permission)) throw errors.forbidden();
    },
  };
}

export type Policy<R extends string = string, P extends string = string> = ReturnType<typeof definePolicy<R, P>>;

export function isForbidden(err: unknown): boolean {
  return err instanceof AppError && err.code === "FORBIDDEN";
}
