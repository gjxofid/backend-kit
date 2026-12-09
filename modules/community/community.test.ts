import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { authSchema, user } from "../auth/schema";
import { createTestDb } from "../db/testing";
import { communitySchema, createCommunity, DELETED_COMMENT, postListQuery, posts, type Actor } from "./index";

const schema = { ...authSchema, ...communitySchema };
let t: Awaited<ReturnType<typeof createTestDb<typeof schema>>>;
let c: ReturnType<typeof createCommunity>;
const alice: Actor = { id: "u_alice" };
const bob: Actor = { id: "u_bob" };
const mod: Actor = { id: "u_mod", canModerate: true };

beforeAll(async () => {
  t = await createTestDb(schema);
  for (const [id, name] of [["u_alice", "앨리스"], ["u_bob", "밥"], ["u_mod", "운영자"]]) {
    await t.db.insert(user).values({ id: id!, name: name!, email: `${id}@t.com`, updatedAt: new Date() });
  }
  c = createCommunity(t.db);
});
afterAll(() => t.close());

describe("게시글", () => {
  it("작성·조회(작성자 이름 포함)·수정은 본인과 운영자만", async () => {
    const p = await c.createPost(alice, { title: "  첫 글  ", body: "안녕하세요" });
    expect(p.title).toBe("첫 글");
    expect(await c.getPost(p.id)).toMatchObject({ authorName: "앨리스", likedByMe: false });

    await expect(c.updatePost(p.id, bob, { title: "해킹" })).rejects.toMatchObject({ status: 403 });
    expect((await c.updatePost(p.id, alice, { title: "수정" })).title).toBe("수정");
    expect((await c.updatePost(p.id, mod, { body: "운영자 수정" })).body).toBe("운영자 수정");
    await expect(c.createPost(alice, { title: "", body: "x" })).rejects.toThrow();
  });

  it("삭제하면 조회·목록·댓글·좋아요 모두 404", async () => {
    const p = await c.createPost(bob, { title: "지울 글", body: "..." });
    await expect(c.deletePost(p.id, alice)).rejects.toMatchObject({ status: 403 });
    await c.deletePost(p.id, bob);
    await expect(c.getPost(p.id)).rejects.toMatchObject({ status: 404 });
    await expect(c.addComment(p.id, alice, { body: "댓글" })).rejects.toMatchObject({ status: 404 });
    await expect(c.toggleLike(p.id, alice.id)).rejects.toMatchObject({ status: 404 });
    const list = await c.listPosts(postListQuery.parse({ limit: "100" }));
    expect(list.items.find((i) => i.id === p.id)).toBeUndefined();
    await expect(c.getPost("not-a-uuid")).rejects.toMatchObject({ status: 400 });
  });

  it("목록: 미리보기·검색·작성자 필터·좋아요순", async () => {
    await c.createPost(alice, { title: "기계식 키보드 추천", body: "가".repeat(200) });
    const hot = await c.createPost(bob, { title: "윤활 후기", body: "스위치 윤활 했어요" });
    await c.toggleLike(hot.id, alice.id);
    await c.toggleLike(hot.id, mod.id);

    const search = await c.listPosts(postListQuery.parse({ q: "키보드" }));
    expect(search.items.map((i) => i.title)).toEqual(["기계식 키보드 추천"]);
    expect(search.items[0]!.excerpt).toHaveLength(121);
    expect(search.items[0]).not.toHaveProperty("body");

    const byBob = await c.listPosts(postListQuery.parse({ authorId: "u_bob" }));
    expect(byBob.items.every((i) => i.authorName === "밥")).toBe(true);

    const top = await c.listPosts(postListQuery.parse({ sort: "-likeCount", limit: "1" }));
    expect(top.items[0]).toMatchObject({ title: "윤활 후기", likeCount: 2 });
    expect(top.nextCursor).not.toBeNull();
  });
});

describe("좋아요", () => {
  it("토글하고, 동시에 20번 눌러도 수가 정확하다", async () => {
    const p = await c.createPost(alice, { title: "좋아요 테스트", body: "x" });
    expect(await c.toggleLike(p.id, bob.id)).toEqual({ liked: true, likeCount: 1 });
    expect((await c.getPost(p.id, bob.id)).likedByMe).toBe(true);
    expect(await c.toggleLike(p.id, bob.id)).toEqual({ liked: false, likeCount: 0 });

    await Promise.all(Array.from({ length: 20 }, () => c.toggleLike(p.id, mod.id)));
    const [row] = await t.db.select().from(posts).where(eq(posts.id, p.id));
    const likes = await t.db.select().from(communitySchema.postLikes).where(eq(communitySchema.postLikes.postId, p.id));
    expect(row!.likeCount).toBe(likes.length); // 저장된 수와 실제 좋아요 행 수가 같다
    expect(likes.length).toBe(0); // 짝수 번 → 취소 상태
  });
});

describe("댓글", () => {
  it("답글 1단계, 다른 글의 댓글에는 답글 불가, 개수 집계", async () => {
    const p = await c.createPost(alice, { title: "댓글 테스트", body: "x" });
    const other = await c.createPost(alice, { title: "다른 글", body: "x" });
    const c1 = await c.addComment(p.id, bob, { body: "첫 댓글" });
    const r1 = await c.addComment(p.id, alice, { body: "답글", parentId: c1.id });
    await expect(c.addComment(p.id, bob, { body: "답글의 답글", parentId: r1.id })).rejects.toMatchObject({ status: 400 });
    await expect(c.addComment(other.id, bob, { body: "엉뚱한 부모", parentId: c1.id })).rejects.toMatchObject({ status: 400 });
    await c.addComment(p.id, mod, { body: "둘째 댓글" });

    const tree = await c.listComments(p.id);
    expect(tree.map((n) => [n.body, n.replies.map((r) => r.body)])).toEqual([["첫 댓글", ["답글"]], ["둘째 댓글", []]]);
    expect((await c.getPost(p.id)).commentCount).toBe(3);
  });

  it("답글이 있는 댓글을 지우면 자리만 남고, 없으면 사라진다. 남의 댓글은 못 지움", async () => {
    const p = await c.createPost(alice, { title: "삭제 테스트", body: "x" });
    const parent = await c.addComment(p.id, bob, { body: "부모" });
    await c.addComment(p.id, alice, { body: "자식", parentId: parent.id });
    const lonely = await c.addComment(p.id, bob, { body: "혼자" });

    await expect(c.deleteComment(parent.id, alice)).rejects.toMatchObject({ status: 403 });
    await c.deleteComment(parent.id, bob);
    await c.deleteComment(lonely.id, mod);
    await expect(c.deleteComment(lonely.id, mod)).rejects.toMatchObject({ status: 404 });

    const tree = await c.listComments(p.id);
    expect(tree).toHaveLength(1);
    expect(tree[0]).toMatchObject({ deleted: true, body: DELETED_COMMENT, authorId: null });
    expect(tree[0]!.replies[0]!.body).toBe("자식");
    expect(JSON.stringify(tree)).not.toContain("부모");
    expect((await c.getPost(p.id)).commentCount).toBe(1);
  });
});

// KIT_PG_URL=postgres://postgres@127.0.0.1:5433/kit_test 처럼 로컬 Postgres가 있으면 실제 동시 요청으로 검증
const PG = process.env.KIT_PG_URL;
describe.skipIf(!PG)("실제 Postgres 동시성 (연결 10개)", () => {
  it("좋아요 50번 동시 토글, 댓글 30개 동시 작성 후에도 집계 수가 정확하다", async () => {
    const { createPgTestDb } = await import("../db/testing");
    const real = await createPgTestDb(PG!, schema);
    try {
      const users = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, name: `u${i}`, email: `p${i}@t.com`, updatedAt: new Date() }));
      await real.db.insert(user).values(users);
      const rc = createCommunity(real.db);
      const p = await rc.createPost({ id: "p0" }, { title: "동시성", body: "x" });

      // 10명이 각자 5번씩 동시에 토글 → 모두 홀수 번 → 전원 좋아요 상태
      await Promise.all(users.flatMap((u) => Array.from({ length: 5 }, () => rc.toggleLike(p.id, u.id))));
      const [row] = await real.db.select().from(posts).where(eq(posts.id, p.id));
      expect(row!.likeCount).toBe(10);

      await Promise.all(Array.from({ length: 30 }, (_, i) => rc.addComment(p.id, { id: users[i % 10]!.id }, { body: `댓글 ${i}` })));
      expect((await rc.getPost(p.id)).commentCount).toBe(30);
    } finally {
      await real.close();
    }
  });
});
