# rbac

관리자 화면용 역할·권한. 역할은 `user.role` 컬럼(auth 모듈)에 저장되고, 가입·프로필 수정 요청으로는 바꿀 수 없다.

## 파일
| 파일 | 위치 | 내용 |
| --- | --- | --- |
| `policy.ts` | 서버·프론트 | `definePolicy({ roles, permissions })` 권한표, `can`, `permissionsOf` |
| `server.ts` | 서버 | `requirePermission`(401/403), `requireRole`, `setUserRole`, `promoteByEmail`, `writeAudit` |
| `schema.ts` | 서버 | `audit_log` 테이블 (누가 무엇을 바꿨는지) |

## 붙이는 법
```ts
// src/server/policy.ts — 권한표는 프로젝트마다 이 파일 하나만 고친다
export const policy = definePolicy({
  roles: ["user", "staff", "admin"],
  permissions: { "orders:read": ["staff", "admin"], "orders:refund": ["admin"], "users:role": ["admin"] },
});

// app/api/admin/orders/route.ts
export const GET = defineRoute({}, async ({ req }) => {
  await requirePermission(auth, req, policy, "orders:read");
  ...
});
```
첫 관리자: 가입 후 시드 스크립트에서 `promoteByEmail(db, "me@example.com")` (API로 노출하지 않는다).

## 주의
- 메뉴·버튼 숨김(`policy.can`)은 편의일 뿐, 실제 차단은 API의 `requirePermission`.
- 마지막 관리자는 강등할 수 없다(아무도 관리 못 하는 상태 방지). 모든 역할 변경은 `audit_log`에 남는다.
- 역할이 바뀌면 다음 요청부터 바로 반영된다(세션을 매번 DB에서 읽음). Better Auth 쿠키 캐시를 켜면 반영이 늦어진다.
