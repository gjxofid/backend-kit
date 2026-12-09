import { z } from "zod";
import {
  clientIp,
  createCachedLoader,
  createRateLimit,
  createUpstreamQuota,
  fetchUpstreamJson,
  memoryStore,
  proxyJson,
} from "@/kit/api-proxy";
import { defineRoute } from "@/kit/validation";

// 외부 API 프록시 예시: npm 레지스트리에서 패키지 최신 버전 조회.
// 키가 필요한 API라면 URL에 env의 키를 붙이면 되고, 키는 브라우저로 나가지 않는다.
const store = memoryStore();
const cache = createCachedLoader({ store, ttlMs: 60_000, staleOnErrorMs: 10 * 60_000 });
const quota = createUpstreamQuota("npm", { store, limit: 1000 });
const perUser = createRateLimit("packages", { store, limit: 30, windowMs: 60_000 });

const upstreamSchema = z.object({ name: z.string(), version: z.string(), description: z.string().optional() });

export const GET = defineRoute(
  { params: z.object({ name: z.string().regex(/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/, "패키지 이름 형식이 아닙니다") }) },
  async ({ req, params }) => {
    const limit = await perUser.check(clientIp(req));
    const result = await cache.get(`npm:${params.name}`, async () => {
      await quota.take();
      return fetchUpstreamJson(`https://registry.npmjs.org/${params.name.replace("/", "%2F")}/latest`, {
        parse: upstreamSchema.parse,
      });
    });
    return proxyJson(result, { sMaxAge: 60, staleWhileRevalidate: 300, headers: limit.headers });
  },
);
