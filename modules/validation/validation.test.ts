import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AppError, createEnv, defineRoute, EnvError, errors, searchParamsToObject, zodToFieldErrors } from "./index";
import { ApiError, apiFetch, toApiError } from "./client";

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("defineRoute", () => {
  const todoSchema = z.object({ title: z.string().min(1, "제목을 입력하세요"), done: z.boolean().default(false) });
  const route = defineRoute({ body: todoSchema }, ({ body }) => ({ created: body }));

  it("검증을 통과하면 기본값까지 채운 값을 핸들러에 넘긴다", async () => {
    const res = await route(post("http://x/api/todos", { title: "우유" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ created: { title: "우유", done: false } });
  });

  it("검증 실패는 422와 필드별 메시지를 돌려준다", async () => {
    const res = await route(post("http://x/api/todos", { title: "" }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION_FAILED");
    expect(body.error.fields.title).toEqual(["제목을 입력하세요"]);
  });

  it("깨진 JSON은 400", async () => {
    const res = await route(post("http://x/api/todos", "{not json"));
    expect(res.status).toBe(400);
  });

  it("JSON이 아닌 Content-Type은 415", async () => {
    const res = await route(new Request("http://x", { method: "POST", body: "a=1", headers: { "content-type": "application/x-www-form-urlencoded" } }));
    expect(res.status).toBe(415);
  });

  it("content-length를 속여도 실제 크기로 413을 낸다", async () => {
    const small = defineRoute({ body: z.any(), maxBodyBytes: 10 }, () => "ok");
    const res = await small(post("http://x", { long: "가나다라마바사아자차" }, { "content-length": "5" }));
    expect(res.status).toBe(413);
  });

  it("query는 문자열이므로 coerce로 숫자 변환, 반복 키는 배열", async () => {
    const r = defineRoute(
      { query: z.object({ page: z.coerce.number().int().min(1), tag: z.array(z.string()).optional() }) },
      ({ query }) => query,
    );
    const res = await r(new Request("http://x/api?page=2&tag=a&tag=b"));
    expect(await res.json()).toEqual({ page: 2, tag: ["a", "b"] });
  });

  it("Next.js 방식의 Promise params를 검증한다", async () => {
    const r = defineRoute({ params: z.object({ id: z.uuid("잘못된 ID") }) }, ({ params }) => params);
    const bad = await r(new Request("http://x"), { params: Promise.resolve({ id: "123" }) });
    expect(bad.status).toBe(422);
    const id = crypto.randomUUID();
    const ok = await r(new Request("http://x"), { params: Promise.resolve({ id }) });
    expect(await ok.json()).toEqual({ id });
  });

  it("AppError는 그 상태코드로, 헤더도 함께", async () => {
    const r = defineRoute({}, () => {
      throw errors.rateLimited(30);
    });
    const res = await r(new Request("http://x"));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
  });

  it("알 수 없는 예외는 내부 메시지를 숨기고 500", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = defineRoute({}, () => {
      throw new Error("DB password=secret");
    });
    const res = await r(new Request("http://x"));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("Next.js 흐름 제어 신호(redirect·프리렌더 중단)는 500으로 바꾸지 않고 다시 던진다", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const digest of ["NEXT_PRERENDER_INTERRUPTED", "NEXT_REDIRECT;replace;/login;307;", "NEXT_HTTP_ERROR_FALLBACK;404", "DYNAMIC_SERVER_USAGE"]) {
      const signal = Object.assign(new Error("signal"), { digest });
      const r = defineRoute({}, () => {
        throw signal;
      });
      await expect(r(new Request("http://x"))).rejects.toBe(signal);
    }
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("undefined를 돌려주면 204, Response는 그대로", async () => {
    expect((await defineRoute({}, () => undefined)(new Request("http://x"))).status).toBe(204);
    const passthrough = await defineRoute({}, () => new Response("hi", { status: 201 }))(new Request("http://x"));
    expect(passthrough.status).toBe(201);
  });
});

describe("helpers", () => {
  it("중첩 경로와 최상위 에러를 필드 키로 바꾼다", () => {
    const schema = z
      .object({ address: z.object({ city: z.string() }), pw: z.string(), pw2: z.string() })
      .refine((v) => v.pw === v.pw2, { message: "비밀번호가 다릅니다" });
    const r1 = schema.safeParse({ address: {}, pw: "a", pw2: "a" });
    expect(Object.keys(zodToFieldErrors(r1.error!))).toEqual(["address.city"]);
    const r2 = schema.safeParse({ address: { city: "서울" }, pw: "a", pw2: "b" });
    expect(zodToFieldErrors(r2.error!)).toEqual({ _: ["비밀번호가 다릅니다"] });
  });

  it("searchParamsToObject", () => {
    expect(searchParamsToObject(new URLSearchParams("a=1&b=2&b=3&c="))).toEqual({ a: "1", b: ["2", "3"], c: "" });
  });
});

describe("createEnv", () => {
  const schema = z.object({ DATABASE_URL: z.url(), API_KEY: z.string().min(1), PORT: z.coerce.number().default(3000) });

  it("통과하면 변환된 값을 돌려준다", () => {
    expect(createEnv(schema, { DATABASE_URL: "postgres://u:p@h/db", API_KEY: "k" })).toEqual({
      DATABASE_URL: "postgres://u:p@h/db",
      API_KEY: "k",
      PORT: 3000,
    });
  });

  it("빈 문자열은 없는 값으로 보고, 에러에 값은 넣지 않는다", () => {
    try {
      createEnv(schema, { DATABASE_URL: "not-a-url-secret", API_KEY: "" });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(EnvError);
      const err = e as EnvError;
      expect(err.problems.some((p) => p.startsWith("API_KEY: 값이 없습니다"))).toBe(true);
      expect(err.problems.some((p) => p.startsWith("DATABASE_URL:"))).toBe(true);
      expect(err.message).not.toContain("not-a-url-secret");
    }
  });
});

describe("client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("서버 에러 응답을 ApiError로 복원한다", async () => {
    const server = new AppError("VALIDATION_FAILED", "확인", { fields: { email: ["형식", "길이"] } }).toResponse();
    const err = await toApiError(server);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(422);
    expect(err.firstFieldErrors()).toEqual({ email: "형식" });
  });

  it("apiFetch: JSON을 보내고, 실패는 ApiError, 네트워크 오류는 NETWORK", async () => {
    const route = defineRoute({ body: z.object({ n: z.number() }) }, ({ body }) => ({ doubled: body.n * 2 }));
    vi.stubGlobal("fetch", (input: string, init: RequestInit) => route(new Request(new URL(input, "http://x"), init)));
    await expect(apiFetch("/api", { method: "POST", json: { n: 2 } })).resolves.toEqual({ doubled: 4 });
    await expect(apiFetch("/api", { method: "POST", json: { n: "2" } })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("fail")));
    await expect(apiFetch("/api")).rejects.toMatchObject({ code: "NETWORK", status: 0 });
  });
});
