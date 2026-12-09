import { index, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "../db/columns";

/**
 * 폼 접수 기록. 메일이 실패해도 문의가 사라지지 않게 먼저 저장한다.
 * IP는 원문 대신 해시로 저장한다(개인정보 최소 수집). 같은 IP의 반복 제출을 찾는 데는 해시로 충분하다.
 */
export const formSubmissions = pgTable(
  "form_submissions",
  {
    id: idColumn(),
    form: text("form").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    email: text("email"),
    status: text("status", { enum: ["new", "spam", "mail_failed", "handled"] }).notNull().default("new"),
    ipHash: text("ip_hash"),
    ...timestamps(),
  },
  (t) => [index("form_sub_form_created_idx").on(t.form, t.createdAt)],
);

export const formsSchema = { formSubmissions };
