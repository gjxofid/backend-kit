import { index, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { user } from "../auth/schema";
import { idColumn, timestamps } from "../db/columns";

/**
 * 관리자 작업 기록. 누가 언제 무엇을 바꿨는지 남긴다 (역할 변경, 환불, 상품 삭제 등).
 * 관리자 화면의 "최근 활동"에 그대로 쓸 수 있다.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: idColumn(),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    ...timestamps(),
  },
  (t) => [index("audit_target_idx").on(t.targetType, t.targetId), index("audit_created_idx").on(t.createdAt)],
);

export const rbacSchema = { auditLog };
