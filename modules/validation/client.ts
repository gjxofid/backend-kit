import type { ErrorBody, ErrorCode, FieldErrors } from "./errors";

/**
 * 프론트에서 쓰는 쪽. 서버 코드(errors.ts의 클래스)는 가져오지 않고 타입만 쓴다.
 *
 *   const res = await apiFetch("/api/todos", { method: "POST", json: values });
 *   // 실패하면 ApiError가 던져지고, err.fields를 폼 에러로 그대로 표시하면 된다.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | "NETWORK" | "UNKNOWN";
  readonly fields: FieldErrors;

  constructor(status: number, code: ApiError["code"], message: string, fields: FieldErrors = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
  }

  /** 폼 라이브러리에 넘기기 쉽게 필드별 첫 메시지만 */
  firstFieldErrors(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(this.fields).flatMap(([k, v]) => (v[0] ? [[k, v[0]] as const] : [])),
    );
  }
}

function isErrorBody(value: unknown): value is ErrorBody {
  if (typeof value !== "object" || value === null || !("error" in value)) return false;
  const e = (value as { error: unknown }).error;
  return typeof e === "object" && e !== null && "code" in e && "message" in e;
}

export async function toApiError(res: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  if (isErrorBody(body)) {
    return new ApiError(res.status, body.error.code, body.error.message, body.error.fields);
  }
  return new ApiError(res.status, "UNKNOWN", `요청에 실패했습니다 (${res.status}).`);
}

export interface ApiFetchInit extends Omit<RequestInit, "body"> {
  json?: unknown;
  body?: BodyInit | null;
}

export async function apiFetch<T = unknown>(input: string | URL, init: ApiFetchInit = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  const finalHeaders = new Headers(headers);
  if (json !== undefined) finalHeaders.set("content-type", "application/json");

  let res: Response;
  try {
    res = await fetch(input, {
      ...rest,
      headers: finalHeaders,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch {
    throw new ApiError(0, "NETWORK", "네트워크에 연결할 수 없습니다.", {});
  }
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
