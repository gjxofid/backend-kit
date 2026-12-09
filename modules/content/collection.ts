import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { z } from "zod";
import { extractToc, readingMinutes, splitFrontmatter, type TocItem } from "./markdown";

/**
 * 블로그·문서 같은 글 모음을 마크다운(.md/.mdx) 파일에서 읽는다. DB 없이 저장소에 글을 둔다.
 *
 *   const posts = await loadCollection({ dir: "content/posts" });
 *   posts.all()            // 최신순, 초안 제외(배포 환경)
 *   posts.bySlug("hello")  // 글 하나
 *
 * 앞머리(frontmatter)는 Zod로 검사해, 날짜 오타나 빠진 제목이 있으면 빌드가 실패한다(배포 후에 깨진 글이 보이지 않게).
 * 본문을 HTML로 바꾸는 일은 프로젝트에서 고른다: @next/mdx, next-mdx-remote, 또는 react-markdown.
 */
export const baseFrontmatter = z.object({
  title: z.string().min(1, "제목이 없습니다"),
  date: z.union([z.date(), z.string().regex(/^\d{4}-\d{2}-\d{2}/, "날짜는 YYYY-MM-DD")]).transform((v) => new Date(v)),
  updated: z.union([z.date(), z.string()]).transform((v) => new Date(v)).optional(),
  description: z.string().max(300).optional(),
  tags: z.array(z.string().min(1)).default([]),
  draft: z.boolean().default(false),
  /** 파일 이름 대신 쓸 주소 */
  slug: z.string().regex(/^[a-z0-9-]+(\/[a-z0-9-]+)*$/, "slug는 소문자·숫자·하이픈").optional(),
});

export type Entry<F> = F & {
  slug: string;
  body: string;
  toc: TocItem[];
  readingMinutes: number;
  /** 원본 파일 경로 (편집 링크 등) */
  file: string;
};

export class ContentError extends Error {
  constructor(readonly problems: string[]) {
    super(`콘텐츠 오류 ${problems.length}건:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ContentError";
  }
}

export interface LoadOptions<S extends z.ZodObject> {
  dir: string;
  /** baseFrontmatter.extend({ cover: z.string() }) 처럼 필드를 더할 때 */
  schema?: S;
  /** 초안·예약 글 포함 여부. 기본: 개발 환경에서만 포함 */
  includeDrafts?: boolean;
  now?: Date;
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else if (/\.mdx?$/.test(e.name) && !e.name.startsWith("_")) out.push(p);
  }
  return out;
}

export async function loadCollection<S extends z.ZodObject = typeof baseFrontmatter>(options: LoadOptions<S>) {
  const schema = (options.schema ?? baseFrontmatter) as unknown as z.ZodType<z.output<typeof baseFrontmatter>>;
  const includeDrafts = options.includeDrafts ?? process.env.NODE_ENV !== "production";
  const now = options.now ?? new Date();
  type F = z.output<S> & z.output<typeof baseFrontmatter>;

  const problems: string[] = [];
  const entries: Entry<F>[] = [];
  const slugs = new Map<string, string>();

  for (const file of (await walk(options.dir)).sort()) {
    const rel = relative(options.dir, file).split(sep).join("/");
    let parsed: ReturnType<typeof splitFrontmatter>;
    try {
      parsed = splitFrontmatter(await readFile(file, "utf8"));
    } catch (e) {
      problems.push(`${rel}: 앞머리(YAML)를 읽을 수 없습니다 (${(e as Error).message.split("\n")[0]})`);
      continue;
    }
    const result = schema.safeParse(parsed.data);
    if (!result.success) {
      for (const i of result.error.issues) problems.push(`${rel}: ${i.path.join(".") || "(앞머리)"} - ${i.message}`);
      continue;
    }
    const data = result.data as F;
    if (Number.isNaN(data.date.getTime())) {
      problems.push(`${rel}: date - 날짜가 올바르지 않습니다`);
      continue;
    }
    const slug = data.slug ?? rel.replace(/\.mdx?$/, "").replace(/(^|\/)index$/, "");
    if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(slug)) {
      problems.push(`${rel}: 파일 이름을 주소로 쓸 수 없습니다. 소문자·숫자·하이픈으로 바꾸거나 앞머리에 slug를 지정하세요`);
      continue;
    }
    if (slugs.has(slug)) {
      problems.push(`${rel}: 주소 "${slug}"가 ${slugs.get(slug)}와 겹칩니다`);
      continue;
    }
    slugs.set(slug, rel);
    entries.push({ ...data, slug, body: parsed.body, toc: extractToc(parsed.body), readingMinutes: readingMinutes(parsed.body), file: rel });
  }
  if (problems.length) throw new ContentError(problems);

  const visible = entries
    .filter((e) => includeDrafts || (!e.draft && e.date <= now))
    .sort((a, b) => b.date.getTime() - a.date.getTime() || a.slug.localeCompare(b.slug));
  const index = new Map(visible.map((e, i) => [e.slug, i]));
  const norm = (s: string) => s.normalize("NFC").toLowerCase();

  return {
    all: () => visible,
    bySlug: (slug: string) => visible[index.get(slug) ?? -1],
    byTag: (tag: string) => visible.filter((e) => e.tags.some((t) => norm(t) === norm(tag))),
    /** 태그와 글 수, 많은 순 */
    tags: () => {
      const counts = new Map<string, number>();
      for (const e of visible) for (const t of e.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
      return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
    },
    /** 제목·설명·태그·본문 검색 (작은 블로그용. 글이 수백 개를 넘으면 검색 서비스를 검토) */
    search: (q: string) => {
      const needle = norm(q.trim());
      if (!needle) return [];
      return visible.filter((e) => [e.title, e.description ?? "", e.tags.join(" "), e.body].some((s) => norm(s).includes(needle)));
    },
    /** 이전 글(더 오래된)·다음 글(더 최신) */
    adjacent: (slug: string) => {
      const i = index.get(slug);
      if (i === undefined) return { newer: undefined, older: undefined };
      return { newer: visible[i - 1], older: visible[i + 1] };
    },
  };
}
