import { index, integer, pgTable, primaryKey, text, timestamp, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { user } from "../auth/schema";
import { idColumn, timestamps } from "../db/columns";

/**
 * 게시판 테이블. 좋아요·댓글 수는 매번 COUNT하지 않고 컬럼에 저장해 목록·정렬을 빠르게 한다.
 * 삭제는 deletedAt을 채우는 "소프트 삭제"(답글이 달린 댓글을 지워도 대화 흐름이 깨지지 않게).
 * 본문은 일반 텍스트로 저장하고 화면에서도 텍스트로만 출력한다(HTML 허용 안 함 → XSS 방지).
 */
export const posts = pgTable(
  "posts",
  {
    id: idColumn(),
    authorId: text("author_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull(),
    likeCount: integer("like_count").notNull().default(0),
    commentCount: integer("comment_count").notNull().default(0),
    deletedAt: timestamp("deleted_at", { withTimezone: true, precision: 3 }),
    ...timestamps(),
  },
  (t) => [index("posts_created_idx").on(t.createdAt), index("posts_author_idx").on(t.authorId)],
);

export const comments = pgTable(
  "comments",
  {
    id: idColumn(),
    postId: uuid("post_id").notNull().references(() => posts.id, { onDelete: "cascade" }),
    authorId: text("author_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    /** 답글이면 부모 댓글 id. 답글의 답글은 허용하지 않는다(1단계) */
    parentId: uuid("parent_id").references((): AnyPgColumn => comments.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true, precision: 3 }),
    ...timestamps(),
  },
  (t) => [index("comments_post_created_idx").on(t.postId, t.createdAt)],
);

export const postLikes = pgTable(
  "post_likes",
  {
    postId: uuid("post_id").notNull().references(() => posts.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  // (게시글, 사용자) 쌍이 기본키 → 같은 사람이 두 번 눌러도(동시 요청 포함) 한 번만 저장된다
  (t) => [primaryKey({ columns: [t.postId, t.userId] })],
);

export const communitySchema = { posts, comments, postLikes };
