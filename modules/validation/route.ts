import { z } from "zod";
import { AppError, errors, toErrorResponse, validationError } from "./errors";

/**
 * Next.js Route Handler(app/api/.../route.ts)를 감싸는 함수.
 * - body / query / params를 Zod 스키마로 검증하고 타입이 붙은 값으로 넘겨준다.
 * - 핸들러에서 던진 AppError는 통일된 에러 응답으로, 그 밖의 예외는 500으로 바꾼다.
 * - 핸들러가 객체를 돌려주면 JSON 200, undefined면 204, Response면 그대로 보낸다.
 *
 * Next.js에 의존하지 않고 표준 Request/Response만 쓰므로 테스트에서 바로 호출할 수 있다.
 */

type AnySchema = z.ZodType;
type Out<S> = S extends AnySchema ? z.output<S> : undefined;

export interface RouteSchemas {
  body?: AnySchema;
  query?: AnySchema;
  params?: AnySchema;
  /** JSON 본문 최대 크기(바이트). 기본 100KB */
  maxBodyBytes?: number;
}

export interface RouteInput<S extends RouteSchemas> {
  req: Request;
  body: Out<S["body"]>;
  query: Out<S["query"]>;
  params: Out<S["params"]>;
}

/** Next.js 15+는 params를 Promise로 넘긴다. 테스트 편의를 위해 일반 객체도 받는다. */
export interface RouteContext {
  params?: Promise<Record<string, string | string[] | undefined>> | Record<string, string | string[] | undefined>;
}

export type RouteHandler = (req: Request, ctx?: RouteContext) => Promise<Response>;

const DEFAULT_MAX_BODY = 100 * 1024;

/** ?tag=a&tag=b 처럼 반복된 키는 배열로 모은다. */
export function searchParamsToObject(params: URLSearchParams): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    out[key] = all.length > 1 ? all : (all[0] ?? "");
  }
  return out;
}

async function readJson(req: Request, maxBytes: number): Promise<unknown> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) {
    throw new AppError("UNSUPPORTED_MEDIA_TYPE", "Content-Type은 application/json이어야 합니다.");
  }
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new AppError("PAYLOAD_TOO_LARGE", "요청 본문이 너무 큽니다.");

  // content-length는 거짓일 수 있으므로 실제 길이도 확인한다.
  const text = await req.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new AppError("PAYLOAD_TOO_LARGE", "요청 본문이 너무 큽니다.");
  }
  if (!text) throw errors.badRequest("요청 본문이 비어 있습니다.");
  try {
    return JSON.parse(text);
  } catch {
    throw errors.badRequest("JSON 형식이 올바르지 않습니다.");
  }
}

async function parseWith(schema: AnySchema | undefined, value: unknown): Promise<unknown> {
  if (!schema) return undefined;
  const result = await schema.safeParseAsync(value);
  if (!result.success) throw validationError(result.error);
  return result.data;
}

export function defineRoute<S extends RouteSchemas>(
  schemas: S,
  handler: (input: RouteInput<S>) => unknown | Promise<unknown>,
): RouteHandler {
  return async (req, ctx) => {
    try {
      const url = new URL(req.url);
      const rawParams = ctx?.params ? await ctx.params : {};
      const input = {
        req,
        query: await parseWith(schemas.query, searchParamsToObject(url.searchParams)),
        params: await parseWith(schemas.params, rawParams),
        body: schemas.body
          ? await parseWith(schemas.body, await readJson(req, schemas.maxBodyBytes ?? DEFAULT_MAX_BODY))
          : undefined,
      } as RouteInput<S>;

      const result = await handler(input);
      if (result instanceof Response) return result;
      if (result === undefined) return new Response(null, { status: 204 });
      return Response.json(result);
    } catch (err) {
      return toErrorResponse(err);
    }
  };
}
