import { escapeXml } from "./xml";

/** RSS 2.0 피드. app/feed.xml/route.ts에서 new Response(xml, { headers: { "content-type": "application/rss+xml; charset=utf-8" } }) */
export function toRss(options: {
  siteUrl: string;
  title: string;
  description: string;
  items: { slug: string; title: string; date: Date; description?: string }[];
  pathPrefix?: string;
}): string {
  const site = options.siteUrl.replace(/\/+$/, "");
  const prefix = options.pathPrefix ?? "/blog";
  const items = options.items
    .map((i) => {
      const url = `${site}${prefix}/${i.slug}`;
      return `<item><title>${escapeXml(i.title)}</title><link>${escapeXml(url)}</link><guid>${escapeXml(url)}</guid><pubDate>${i.date.toUTCString()}</pubDate>${i.description ? `<description>${escapeXml(i.description)}</description>` : ""}</item>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${escapeXml(options.title)}</title><link>${escapeXml(site)}</link><description>${escapeXml(options.description)}</description>${items}</channel></rss>`;
}
