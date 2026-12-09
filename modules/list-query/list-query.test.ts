import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, like, sql } from "drizzle-orm";
import { boolean, integer, pgTable, text } from "drizzle-orm/pg-core";
import { z } from "zod";
import { idColumn, timestamps } from "../db";
import { createTestDb } from "../db/testing";
import { defineRoute } from "../validation";
import { decodeCursor, encodeCursor, escapeLike, listQuerySchema, paginate, paginateOffset, queryArray, queryBoolean, searchCondition } from "./index";
import { infiniteListOptions, toListSearchParams } from "./client";

const products = pgTable("products", {
  id: idColumn(),
  name: text("name").notNull(),
  price: integer("price").notNull(),
  category: text("category").notNull(),
  inStock: boolean("in_stock").notNull(),
  ...timestamps(),
});

const querySchema = listQuerySchema({
  sortable: ["createdAt", "price", "name"],
  defaultSort: "-createdAt",
  maxLimit: 50,
  filters: {
    category: queryArray(z.enum(["switch", "keycap", "board"])).optional(),
    inStock: queryBoolean().optional(),
  },
});

let t: Awaited<ReturnType<typeof createTestDb<{ products: typeof products }>>>;
const CATS = ["switch", "keycap", "board"] as const;

beforeAll(async () => {
  t = await createTestDb({ products });
  // 한 행씩 따로 넣어 created_at이 조금씩 다르게. 가격은 일부러 겹치게(동점 처리 확인).
  for (let i = 0; i < 57; i++) {
    await t.db.insert(products).values({
      name: i === 3 ? "100%_특가 스위치" : `상품 ${String(i).padStart(2, "0")}`,
      price: (i % 7) * 1000,
      category: CATS[i % 3]!,
      inStock: i % 4 !== 0,
    });
  }
});
afterAll(() => t.close());

const sortColumns = { createdAt: products.createdAt, price: products.price, name: products.name };

async function walkAll(sort: z.output<typeof querySchema>["sort"], limit: number, where: Parameters<typeof paginate>[2]["where"] = []) {
  const seen: (typeof products.$inferSelect)[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 100; guard++) {
    const page = await paginate(t.db, products, { sortColumns, idColumn: products.id, sort, limit, cursor, where });
    seen.push(...page.items);
    if (!page.nextCursor) return seen;
    cursor = page.nextCursor;
  }
  throw new Error("끝나지 않음");
}

describe("listQuerySchema", () => {
  const parse = (qs: string) => querySchema.safeParse(Object.fromEntries(new URLSearchParams(qs)));

  it("기본값", () => {
    expect(parse("").data).toEqual({ q: undefined, sort: { field: "createdAt", direction: "desc" }, limit: 20, cursor: undefined, page: undefined });
  });

  it("허용하지 않은 정렬·너무 큰 limit은 거부", () => {
    expect(parse("sort=password").success).toBe(false);
    expect(parse("limit=51").success).toBe(false);
    expect(parse("sort=-price&limit=50").data?.sort).toEqual({ field: "price", direction: "desc" });
  });

  it("빈 검색어는 없는 것으로, 불리언은 'false'를 false로", () => {
    expect(parse("q=%20%20").data?.q).toBeUndefined();
    expect(parse("inStock=false").data?.inStock).toBe(false);
    expect(parse("inStock=yes").success).toBe(false);
  });

  it("필터 배열은 한 개여도 배열", () => {
    expect(querySchema.parse({ category: "switch" }).category).toEqual(["switch"]);
    expect(querySchema.parse({ category: ["switch", "board"] }).category).toEqual(["switch", "board"]);
  });
});

describe("paginate (커서)", () => {
  for (const [label, sort] of [
    ["가격 오름차순(동점 많음)", { field: "price", direction: "asc" }],
    ["가격 내림차순", { field: "price", direction: "desc" }],
    ["최신순(타임스탬프)", { field: "createdAt", direction: "desc" }],
    ["이름순", { field: "name", direction: "asc" }],
  ] as const) {
    it(`${label}: 모든 페이지를 넘기면 중복·누락 없이 정렬된 전체와 같다`, async () => {
      for (const limit of [1, 7, 20, 57, 100]) {
        const walked = await walkAll(sort, limit);
        expect(new Set(walked.map((r) => r.id)).size).toBe(57);
        const key = (r: (typeof walked)[number]) => r[sort.field] as number | string | Date;
        for (let i = 1; i < walked.length; i++) {
          const a = key(walked[i - 1]!), b = key(walked[i]!);
          if (sort.direction === "asc") expect(a <= b).toBe(true);
          else expect(a >= b).toBe(true);
        }
      }
    });
  }

  it("필터와 검색이 커서와 함께 동작하고 total을 준다", async () => {
    const where = [inArray(products.category, ["switch"]), eq(products.inStock, true)];
    const walked = await walkAll({ field: "price", direction: "asc" }, 4, where);
    const expected = await t.db.select().from(products).where(inArray(products.category, ["switch"]));
    expect(walked.length).toBe(expected.filter((r) => r.inStock).length);
    expect(walked.every((r) => r.category === "switch" && r.inStock)).toBe(true);

    const first = await paginate(t.db, products, { sortColumns, idColumn: products.id, sort: { field: "price", direction: "asc" }, limit: 4, where, withTotal: true });
    expect(first.total).toBe(walked.length);
  });

  it("검색어의 % _ 는 글자 그대로 찾는다", async () => {
    expect(escapeLike("100%_a\\")).toBe("100\\%\\_a\\\\");
    const page = await paginate(t.db, products, {
      sortColumns, idColumn: products.id, sort: { field: "name", direction: "asc" }, limit: 50,
      where: [searchCondition("%_특가", [products.name])],
    });
    expect(page.items.map((r) => r.name)).toEqual(["100%_특가 스위치"]);
    const all = await paginate(t.db, products, {
      sortColumns, idColumn: products.id, sort: { field: "name", direction: "asc" }, limit: 100,
      where: [searchCondition("%", [products.name])],
    });
    expect(all.items.length).toBe(1); // "%"를 와일드카드로 해석했다면 57개
  });

  it("위조·손상된 커서는 422/400 (500이 아님)", async () => {
    const base = { sortColumns, idColumn: products.id, sort: { field: "price", direction: "asc" } as const, limit: 5 };
    await expect(paginate(t.db, products, { ...base, cursor: "!!!" })).rejects.toMatchObject({ status: 422 });
    await expect(paginate(t.db, products, { ...base, cursor: encodeCursor(1, "not-a-uuid") })).rejects.toMatchObject({ status: 400 });
    await expect(paginate(t.db, products, { ...base, cursor: encodeCursor("문자열", crypto.randomUUID()) })).rejects.toMatchObject({ status: 400 });
  });

  it("같은 밀리초 안의 시각(마이크로초 차이)도 빠짐없이 넘긴다", async () => {
    // DB가 마이크로초까지 저장하면 JS Date(밀리초)로 만든 커서와 비교가 어긋나 항목이 빠진다.
    // timestamps()가 precision 3을 쓰는 이유를 검증한다.
    for (const us of ["123456", "123300", "123100"]) {
      await t.db.insert(products).values({
        name: `us-${us}`, price: 1, category: "board", inStock: false,
        createdAt: sql`${`2020-01-01 00:00:00.${us}+00`}::timestamptz`,
      });
    }
    const walked = await walkAll({ field: "createdAt", direction: "desc" }, 1, [like(products.name, "us-%")]);
    expect(walked.map((r) => r.name).sort()).toEqual(["us-123100", "us-123300", "us-123456"]);
    await t.db.delete(products).where(like(products.name, "us-%"));
  });

  it("커서는 Date를 보존한다", () => {
    const d = new Date("2026-12-09T07:00:00.123Z");
    expect(decodeCursor(encodeCursor(d, "x"))).toEqual({ sortValue: d, id: "x" });
  });
});

describe("paginateOffset", () => {
  it("페이지 번호 방식", async () => {
    const r = await paginateOffset(t.db, products, { sortColumns, idColumn: products.id, sort: { field: "price", direction: "asc" }, limit: 10, page: 6 });
    expect(r).toMatchObject({ total: 57, page: 6, pageCount: 6 });
    expect(r.items.length).toBe(7);
  });
});

describe("실사용 시나리오: 목록 API + 프론트 무한 스크롤", () => {
  const GET = defineRoute({ query: querySchema }, async ({ query }) =>
    paginate(t.db, products, {
      sortColumns,
      idColumn: products.id,
      sort: query.sort,
      limit: query.limit,
      cursor: query.cursor,
      where: [
        searchCondition(query.q, [products.name]),
        query.category ? inArray(products.category, query.category) : undefined,
        query.inStock !== undefined ? eq(products.inStock, query.inStock) : undefined,
      ],
    }),
  );
  const fetcher = async (url: string) => (await GET(new Request(new URL(url, "http://x")))).json();

  it("URL 상태 → API → 다음 페이지까지", async () => {
    const qs = toListSearchParams({ q: "상품", sort: "-price", category: ["board", "keycap"], inStock: true, limit: 5 }, { sort: "-createdAt" });
    expect(qs).toBe("category=board&category=keycap&inStock=true&limit=5&q=%EC%83%81%ED%92%88&sort=-price");

    const opts = infiniteListOptions<typeof products.$inferSelect>(`/api/products?${qs}`, fetcher);
    let pageParam: string | null = opts.initialPageParam;
    const all: (typeof products.$inferSelect)[] = [];
    do {
      const page = await opts.queryFn({ pageParam });
      expect(page.items.length).toBeLessThanOrEqual(5);
      all.push(...page.items);
      pageParam = opts.getNextPageParam(page);
    } while (pageParam);
    expect(all.length).toBeGreaterThan(5);
    expect(all.every((r) => r.category !== "switch" && r.inStock)).toBe(true);
    expect(all.map((r) => r.price)).toEqual([...all.map((r) => r.price)].sort((a, b) => b - a));
  });

  it("잘못된 쿼리는 422와 필드 에러", async () => {
    const res = await GET(new Request("http://x/api/products?sort=secret&category=food"));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(Object.keys(body.error.fields).sort()).toEqual(["category.0", "sort"]);
  });

  it("toListSearchParams는 빈 값과 기본값을 생략한다", () => {
    expect(toListSearchParams({ q: "", sort: "-createdAt", page: undefined, tags: [] }, { sort: "-createdAt" })).toBe("");
  });
});
