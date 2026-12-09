import { parse as parseYaml } from "yaml";

/** "---\n(YAML)\n---\n본문" 형식을 나눈다. 앞머리가 없으면 data는 {} */
export function splitFrontmatter(source: string): { data: unknown; body: string } {
  const text = source.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!m) return { data: {}, body: text };
  return { data: parseYaml(m[1]!) ?? {}, body: text.slice(m[0].length) };
}

/**
 * 제목 → 링크용 id. GitHub 방식과 비슷하게: 소문자, 공백 → -, 문장부호 제거, 한글 유지.
 * 같은 제목이 또 나오면 -1, -2를 붙인다.
 */
export function createSlugger() {
  const seen = new Map<string, number>();
  return (text: string) => {
    const base =
      text
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .replace(/\s+/g, "-") || "section";
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}-${n}`;
  };
}

export interface TocItem {
  depth: 2 | 3;
  text: string;
  id: string;
}

/** 본문에서 마크다운 텍스트만 남긴다 (코드 블록 제외) */
function withoutCode(body: string): string {
  return body.replace(/^(```|~~~)[\s\S]*?^\1/gm, "");
}

/** ## 와 ### 제목으로 목차를 만든다. 코드 블록 안의 # 는 무시한다. */
export function extractToc(body: string): TocItem[] {
  const slug = createSlugger();
  const out: TocItem[] = [];
  for (const line of withoutCode(body).split("\n")) {
    const m = /^(#{2,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const text = m[2]!.replace(/[*_`]|\[([^\]]*)\]\([^)]*\)/g, (_, link) => link ?? "");
    out.push({ depth: m[1]!.length as 2 | 3, text, id: slug(text) });
  }
  return out;
}

/** 읽는 시간(분). 한글은 분당 약 500자, 영어는 분당 약 200단어로 어림한다. */
export function readingMinutes(body: string): number {
  const text = withoutCode(body).replace(/[#>*_`\-[\]()!]/g, " ");
  const hangul = (text.match(/[가-힣]/g) ?? []).length;
  const words = (text.replace(/[가-힣]/g, " ").match(/[A-Za-z0-9]+/g) ?? []).length;
  return Math.max(1, Math.round(hangul / 500 + words / 200));
}
