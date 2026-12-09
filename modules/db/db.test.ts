import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { boolean, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createCrud, idColumn, mapDbError, timestamps } from "./index";
import { createTestDb } from "./testing";

const users = pgTable("users", { id: idColumn(), email: text("email").notNull().unique() });
const todos = pgTable("todos", {
  id: idColumn(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  done: boolean("done").notNull().default(false),
  ...timestamps(),
});
const schema = { users, todos };

let t: Awaited<ReturnType<typeof createTestDb<typeof schema>>>;
let alice: string;
let bob: string;

beforeAll(async () => {
  t = await createTestDb(schema);
  const rows = await t.db.insert(users).values([{ email: "a@x.com" }, { email: "b@x.com" }]).returning();
  alice = rows[0]!.id;
  bob = rows[1]!.id;
});
afterAll(() => t.close());

describe("createCrud", () => {
  const repo = () => createCrud(t.db, todos, { ownerColumn: todos.userId, notFoundMessage: "할 일을 찾을 수 없습니다." });

  it("만들고 읽고 고치고 지운다, updatedAt이 갱신된다", async () => {
    const r = repo();
    const created = await r.create({ userId: alice, title: "우유 사기" });
    expect(created).toMatchObject({ title: "우유 사기", done: false });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);

    await new Promise((res) => setTimeout(res, 10));
    const updated = await r.update(created.id, { done: true }, { ownerId: alice });
    expect(updated.done).toBe(true);
    expect(updated.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());

    await r.remove(created.id, { ownerId: alice });
    await expect(r.get(created.id, { ownerId: alice })).rejects.toMatchObject({ code: "NOT_FOUND", message: "할 일을 찾을 수 없습니다." });
  });

  it("다른 사람의 데이터는 읽기·수정·삭제 모두 404 (존재 여부도 숨김)", async () => {
    const r = repo();
    const mine = await r.create({ userId: alice, title: "비밀" });
    await expect(r.get(mine.id, { ownerId: bob })).rejects.toMatchObject({ status: 404 });
    await expect(r.update(mine.id, { title: "해킹" }, { ownerId: bob })).rejects.toMatchObject({ status: 404 });
    await expect(r.remove(mine.id, { ownerId: bob })).rejects.toMatchObject({ status: 404 });
    expect((await r.get(mine.id, { ownerId: alice })).title).toBe("비밀");
  });

  it("수정으로 소유자를 바꿀 수 없다", async () => {
    const r = repo();
    const mine = await r.create({ userId: alice, title: "내 것" });
    const after = await r.update(mine.id, { userId: bob, title: "바뀐 제목" } as never, { ownerId: alice });
    expect(after.userId).toBe(alice);
    expect(after.title).toBe("바뀐 제목");
  });

  it("ownerColumn이 있는데 ownerId를 빼먹으면 에러 (실수 방지)", async () => {
    await expect(repo().get("00000000-0000-0000-0000-000000000000")).rejects.toThrow("ownerId가 필요합니다");
  });

  it("빈 수정은 그대로 돌려준다", async () => {
    const r = repo();
    const mine = await r.create({ userId: alice, title: "그대로" });
    expect((await r.update(mine.id, {}, { ownerId: alice })).title).toBe("그대로");
  });
});

describe("DB 에러 변환", () => {
  it("중복은 409, 없는 참조는 400, 잘못된 UUID는 400", async () => {
    const userRepo = createCrud(t.db, users);
    await expect(userRepo.create({ email: "a@x.com" })).rejects.toMatchObject({ code: "CONFLICT" });

    const todoRepo = createCrud(t.db, todos);
    await expect(todoRepo.create({ userId: "11111111-1111-4111-8111-111111111111", title: "x" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(todoRepo.get("not-a-uuid")).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("응답 메시지에 테이블·제약조건 이름이 나오지 않는다", async () => {
    try {
      await createCrud(t.db, users).create({ email: "b@x.com" });
    } catch (e) {
      const body = JSON.stringify((e as { toBody: () => unknown }).toBody());
      expect(body).not.toMatch(/users|email_unique|duplicate/);
      return;
    }
    expect.unreachable();
  });

  it("관계없는 에러는 그대로 둔다", () => {
    const e = new Error("x");
    expect(mapDbError(e)).toBe(e);
  });
});
