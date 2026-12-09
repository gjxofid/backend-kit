# content

블로그·문서처럼 **저장소에 마크다운 파일로 두는 글**. DB가 필요 없다.

```
content/posts/hello.md
---
title: 첫 글
date: 2026-12-01
tags: [일상]
description: 소개 글
draft: false
---
## 소개
본문...
```

```ts
const posts = await loadCollection({ dir: path.join(process.cwd(), "content/posts") });
posts.all();              // 최신순 (배포 환경에서는 초안·예약 글 제외)
posts.bySlug("hello");    // { title, date, tags, body, toc, readingMinutes, ... }
posts.tags(); posts.byTag("일상"); posts.search("키보드"); posts.adjacent("hello");
toRss({ siteUrl, title, description, items: posts.all() });
```

## 규칙
- 파일 이름이 주소(slug)가 된다. 소문자·숫자·하이픈만. 한글 주소를 쓰려면 앞머리에 `slug:`를 영문으로.
- `_`로 시작하는 파일은 무시(템플릿용).
- 앞머리 오류(제목 없음, 날짜 오타, 주소 중복)는 **모든 파일의 문제를 모아 빌드를 실패**시킨다.
- 앞머리 필드 추가: `loadCollection({ schema: baseFrontmatter.extend({ cover: z.string() }) })`

## 본문을 화면에 그리기 (프로젝트에서 선택)
- `.md`만: `react-markdown` (HTML 태그를 기본으로 막아 안전)
- 컴포넌트를 섞는 `.mdx`: `next-mdx-remote` 또는 `@next/mdx`
- 목차 링크가 맞으려면 제목에 붙는 id가 `createSlugger()` 규칙과 같아야 한다(렌더러의 heading 컴포넌트에서 같은 함수 사용).
