import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { z } from "zod";
import { user } from "../auth/schema";
import { dbTry } from "../db/errors";
import { paginate, searchCondition } from "../list-query/paginate";
import { errors } from "../validation/errors";
import { commentInput, postInput, postListQuery, postPatch } from "./inputs";
import { comments, postLikes, posts } from "./schema";

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyDb = PgDatabase<any, any, any>;

export interface Actor {
  id: string;
  /** 관리자·운영자처럼 남의 글을 지울 수 있는지 (rbac 모듈의 policy.can 결과를 넘긴다) */
  canModerate?: boolean;
}

export const DELETED_COMMENT = "삭제된 댓글입니다.";

export function createCommunity(db: AnyDb) {
  async function livePost(id: string) {
    const [p] = await dbTry(() => db.select().from(posts).where(and(eq(posts.id, id), isNull(posts.deletedAt))).limit(1));
    if (!p) throw errors.notFound("게시글을 찾을 수 없습니다.");
    return p;
  }
  const assertCanEdit = (authorId: string, actor: Actor) => {
    if (authorId !== actor.id && !actor.canModerate) throw errors.forbidden("본인 글만 수정·삭제할 수 있습니다.");
  };

  /** 작성자 이름을 한 번의 쿼리로 붙인다 (목록 N+1 쿼리 방지) */
  async function withAuthors<T extends { authorId: string }>(rows: T[]) {
    const ids = [...new Set(rows.map((r) => r.authorId))];
    const names = ids.length ? await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids)) : [];
    const byId = new Map(names.map((n) => [n.id, n.name]));
    return rows.map((r) => ({ ...r, authorName: byId.get(r.authorId) ?? "알 수 없음" }));
  }

  return {
    withAuthors,

    async createPost(actor: Actor, input: z.input<typeof postInput>) {
      const data = postInput.parse(input);
      const [p] = await dbTry(() => db.insert(posts).values({ ...data, authorId: actor.id }).returning());
      return p!;
    },

    async getPost(id: string, viewerId?: string) {
      const p = await livePost(id);
      const liked = viewerId
        ? (await db.select({ u: postLikes.userId }).from(postLikes).where(and(eq(postLikes.postId, id), eq(postLikes.userId, viewerId))).limit(1)).length > 0
        : false;
      const [withName] = await withAuthors([p]);
      return { ...withName!, likedByMe: liked };
    },

    async listPosts(query: z.output<typeof postListQuery>) {
      const page = await paginate(db, posts, {
        sortColumns: { createdAt: posts.createdAt, likeCount: posts.likeCount, commentCount: posts.commentCount },
        idColumn: posts.id,
        sort: query.sort,
        limit: query.limit,
        cursor: query.cursor,
        where: [
          isNull(posts.deletedAt),
          query.authorId ? eq(posts.authorId, query.authorId) : undefined,
          searchCondition(query.q, [posts.title, posts.body]),
        ],
      });
      // 목록에는 본문 전체 대신 미리보기만
      const items = page.items.map(({ body, deletedAt: _d, ...rest }) => ({ ...rest, excerpt: body.length > 120 ? `${body.slice(0, 120)}…` : body }));
      return { ...page, items: await withAuthors(items) };
    },

    async updatePost(id: string, actor: Actor, patch: z.input<typeof postPatch>) {
      const data = postPatch.parse(patch);
      const p = await livePost(id);
      assertCanEdit(p.authorId, actor);
      if (Object.keys(data).length === 0) return p;
      const [u] = await db.update(posts).set(data).where(eq(posts.id, id)).returning();
      return u!;
    },

    async deletePost(id: string, actor: Actor) {
      const p = await livePost(id);
      assertCanEdit(p.authorId, actor);
      await db.update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, id));
    },

    async addComment(postId: string, actor: Actor, input: z.input<typeof commentInput>) {
      const data = commentInput.parse(input);
      return db.transaction(async (tx) => {
        const [p] = await tx.select({ id: posts.id }).from(posts).where(and(eq(posts.id, postId), isNull(posts.deletedAt))).for("update");
        if (!p) throw errors.notFound("게시글을 찾을 수 없습니다.");
        if (data.parentId) {
          const [parent] = await tx.select().from(comments).where(eq(comments.id, data.parentId));
          if (!parent || parent.postId !== postId || parent.deletedAt) throw errors.badRequest("답글을 달 댓글이 없습니다.");
          if (parent.parentId) throw errors.badRequest("답글에는 다시 답글을 달 수 없습니다.");
        }
        const [c] = await tx.insert(comments).values({ postId, authorId: actor.id, body: data.body, parentId: data.parentId ?? null }).returning();
        await tx.update(posts).set({ commentCount: sql`${posts.commentCount} + 1` }).where(eq(posts.id, postId));
        return c!;
      });
    },

    async deleteComment(id: string, actor: Actor) {
      return db.transaction(async (tx) => {
        const [c] = await dbTry(() => tx.select().from(comments).where(and(eq(comments.id, id), isNull(comments.deletedAt))).for("update"));
        if (!c) throw errors.notFound("댓글을 찾을 수 없습니다.");
        assertCanEdit(c.authorId, actor);
        await tx.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, id));
        await tx.update(posts).set({ commentCount: sql`greatest(${posts.commentCount} - 1, 0)` }).where(eq(posts.id, c.postId));
      });
    },

    /**
     * 댓글 트리. 지운 댓글은 내용을 숨기고, 살아 있는 답글이 있을 때만 "삭제된 댓글입니다."로 자리를 남긴다.
     */
    async listComments(postId: string) {
      await livePost(postId);
      const rows = await withAuthors(await db.select().from(comments).where(eq(comments.postId, postId)).orderBy(asc(comments.createdAt), asc(comments.id)));
      type Node = { id: string; authorId: string | null; authorName: string | null; body: string; deleted: boolean; createdAt: Date; replies: Node[] };
      const toNode = (r: (typeof rows)[number]): Node =>
        r.deletedAt
          ? { id: r.id, authorId: null, authorName: null, body: DELETED_COMMENT, deleted: true, createdAt: r.createdAt, replies: [] }
          : { id: r.id, authorId: r.authorId, authorName: r.authorName, body: r.body, deleted: false, createdAt: r.createdAt, replies: [] };
      const tops = rows.filter((r) => !r.parentId).map(toNode);
      const byId = new Map(tops.map((n) => [n.id, n]));
      for (const r of rows) if (r.parentId && !r.deletedAt) byId.get(r.parentId)?.replies.push(toNode(r));
      return tops.filter((n) => !n.deleted || n.replies.length > 0);
    },

    /** 좋아요 누르기/취소. 동시에 여러 번 눌러도 수가 어긋나지 않는다. */
    async toggleLike(postId: string, userId: string) {
      return db.transaction(async (tx) => {
        const [p] = await tx.select({ id: posts.id }).from(posts).where(and(eq(posts.id, postId), isNull(posts.deletedAt))).for("update");
        if (!p) throw errors.notFound("게시글을 찾을 수 없습니다.");
        const inserted = await tx.insert(postLikes).values({ postId, userId }).onConflictDoNothing().returning({ u: postLikes.userId });
        let liked = true;
        if (inserted.length === 0) {
          await tx.delete(postLikes).where(and(eq(postLikes.postId, postId), eq(postLikes.userId, userId)));
          liked = false;
        }
        const [u] = await tx
          .update(posts)
          .set({ likeCount: sql`greatest(${posts.likeCount} + ${liked ? 1 : -1}, 0)` })
          .where(eq(posts.id, postId))
          .returning({ likeCount: posts.likeCount });
        return { liked, likeCount: u!.likeCount };
      });
    },
  };
}
