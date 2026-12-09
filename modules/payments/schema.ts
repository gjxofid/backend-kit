import { index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { user } from "../auth/schema";
import { idColumn, timestamps } from "../db/columns";

export const ORDER_STATUS = ["PENDING", "PAID", "FAILED", "CANCELED", "EXPIRED"] as const;
export type OrderStatus = (typeof ORDER_STATUS)[number];

/**
 * 주문. 금액은 항상 서버가 상품 가격으로 계산해 저장하고, 결제 승인 때 이 값과 비교한다.
 * orderNumber는 토스페이먼츠에 넘기는 orderId (6~64자, 영문·숫자·-·_).
 */
export const orders = pgTable(
  "orders",
  {
    id: idColumn(),
    orderNumber: text("order_number").notNull().unique(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
    status: text("status", { enum: ORDER_STATUS }).notNull().default("PENDING"),
    amount: integer("amount").notNull(),
    orderName: text("order_name").notNull(),
    paymentKey: text("payment_key").unique(),
    method: text("method"),
    paidAt: timestamp("paid_at", { withTimezone: true, precision: 3 }),
    canceledAt: timestamp("canceled_at", { withTimezone: true, precision: 3 }),
    failReason: text("fail_reason"),
    ...timestamps(),
  },
  (t) => [index("orders_user_created_idx").on(t.userId, t.createdAt), index("orders_status_idx").on(t.status)],
);

export const orderItems = pgTable("order_items", {
  id: idColumn(),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  sku: text("sku").notNull(),
  name: text("name").notNull(),
  unitPrice: integer("unit_price").notNull(),
  quantity: integer("quantity").notNull(),
});

export const paymentsSchema = { orders, orderItems };
