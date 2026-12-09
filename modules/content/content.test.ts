import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { baseFrontmatter, ContentError, createSlugger, extractToc, loadCollection, readingMinutes, splitFrontmatter, toRss } from "./index";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kit-content-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const write = async (name: string, text: string) => {
  await mkdir(join(dir, name, ".."), { recursive: true });
  await writeFile(join(dir, name), text);
};
const NOW = new Date("2026-12-09T12:00:00Z");

describe("마크다운 도우미", () => {
  it("앞머리 분리: BOM·CRLF, 앞머리 없음", () => {
    expect(splitFrontmatter("﻿---\r\ntitle: 안녕\r\n---\r\n본문")).toEqual({ data: { title: "안녕" }, body: "본문" });
    expect(splitFrontmatter("# 그냥 글")).toEqual({ data: {}, body: "# 그냥 글" });
  });

  it("목차: 한글 id, 중복 제목, 코드 블록 안의 # 무시, 링크·강조 제거", () => {
    const toc = extractToc(["## 시작하기", "```bash", "## 이건 코드", "```", "### **설치** 방법", "## 시작하기", "## [링크](http://x) 제목"].join("\n"));
    expect(toc).toEqual([
      { depth: 2, text: "시작하기", id: "시작하기" },
      { depth: 3, text: "설치 방법", id: "설치-방법" },
      { depth: 2, text: "시작하기", id: "시작하기-1" },
      { depth: 2, text: "링크 제목", id: "링크-제목" },
    ]);
    expect(createSlugger()("Next.js 16 & React!")).toBe("nextjs-16-react");
  });

  it("읽는 시간: 한글 1500자 ≈ 3분, 최소 1분", () => {
    expect(readingMinutes("가".repeat(1500))).toBe(3);
    expect(readingMinutes("hi")).toBe(1);
    expect(readingMinutes("```\n" + "가".repeat(5000) + "\n```")).toBe(1); // 코드는 제외
  });
});

describe("loadCollection", () => {
  it("최신순, 초안·예약 글은 배포 환경에서 제외, 개발에서는 포함", async () => {
    await write("hello.md", "---\ntitle: 안녕\ndate: 2026-12-01\ntags: [일상]\n---\n## 소개\n본문");
    await write("2026/keyboard.mdx", "---\ntitle: 키보드 윤활\ndate: 2026-12-05\ntags: [키보드, 일상]\ndescription: 윤활 후기\n---\n본문");
    await write("draft.md", "---\ntitle: 초안\ndate: 2026-12-06\ndraft: true\n---\n");
    await write("future.md", "---\ntitle: 예약\ndate: 2027-01-01\n---\n");
    await write("_template.md", "---\ntitle: 무시됨\n---\n");

    const prod = await loadCollection({ dir, includeDrafts: false, now: NOW });
    expect(prod.all().map((e) => e.slug)).toEqual(["2026/keyboard", "hello"]);
    expect(prod.bySlug("hello")).toMatchObject({ title: "안녕", readingMinutes: 1, toc: [{ id: "소개" }] });
    expect(prod.bySlug("draft")).toBeUndefined();
    expect(prod.adjacent("hello")).toMatchObject({ newer: { slug: "2026/keyboard" }, older: undefined });
    expect(prod.tags()).toEqual([{ tag: "일상", count: 2 }, { tag: "키보드", count: 1 }]);
    expect(prod.byTag("키보드").map((e) => e.slug)).toEqual(["2026/keyboard"]);
    expect(prod.search("윤활").map((e) => e.slug)).toEqual(["2026/keyboard"]);
    expect(prod.search("  ")).toEqual([]);

    const dev = await loadCollection({ dir, includeDrafts: true, now: NOW });
    expect(dev.all().map((e) => e.slug)).toEqual(["future", "draft", "2026/keyboard", "hello"]);
  });

  it("앞머리 오류는 파일·필드별로 모아서 한 번에 알려준다", async () => {
    await write("no-title.md", "---\ndate: 2026-12-01\n---\n");
    await write("bad-date.md", "---\ntitle: x\ndate: 12월 1일\n---\n");
    await write("broken.md", "---\ntitle: [닫히지 않음\n---\n");
    await write("한글이름.md", "---\ntitle: x\ndate: 2026-12-01\n---\n");
    await write("a.md", "---\ntitle: a\ndate: 2026-12-01\nslug: same\n---\n");
    await write("b.md", "---\ntitle: b\ndate: 2026-12-01\nslug: same\n---\n");
    try {
      await loadCollection({ dir, now: NOW });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ContentError);
      const p = (e as ContentError).problems.join("\n");
      expect(p).toContain("no-title.md: title");
      expect(p).toContain("bad-date.md: date");
      expect(p).toContain("broken.md: 앞머리(YAML)");
      expect(p).toContain("한글이름.md: 파일 이름을 주소로");
      expect(p).toContain('b.md: 주소 "same"가 a.md와 겹칩니다');
      expect((e as ContentError).problems).toHaveLength(5);
    }
  });

  it("필드를 더한 스키마", async () => {
    await write("p.md", "---\ntitle: x\ndate: 2026-12-01\ncover: /img/p.webp\n---\n");
    const c = await loadCollection({ dir, schema: baseFrontmatter.extend({ cover: z.string().startsWith("/") }), now: NOW });
    expect(c.bySlug("p")!.cover).toBe("/img/p.webp");
    await write("q.md", "---\ntitle: y\ndate: 2026-12-01\n---\n");
    await expect(loadCollection({ dir, schema: baseFrontmatter.extend({ cover: z.string() }), now: NOW })).rejects.toThrow("q.md: cover");
  });
});

describe("RSS", () => {
  it("특수문자를 escape한다", () => {
    const xml = toRss({ siteUrl: "https://me.dev/", title: "A & B", description: "<블로그>", items: [{ slug: "x", title: `"따옴표" & <태그>`, date: new Date("2026-12-01T00:00:00Z") }] });
    expect(xml).toContain("<title>A &amp; B</title>");
    expect(xml).toContain("&quot;따옴표&quot; &amp; &lt;태그&gt;");
    expect(xml).toContain("<link>https://me.dev/blog/x</link>");
    expect(xml).toContain("Tue, 01 Dec 2026 00:00:00 GMT");
  });
});
