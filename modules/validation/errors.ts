import { z } from "zod";

/**
 * 모든 API가 같은 모양으로 에러를 돌려주기 위한 형식.
 *
 * {
 *   "error": {
 *     "code": "VALIDATION_FAILED",
 *     "message": "입력값을 확인해 주세요.",
 *     "fields": { "email": ["이메일 형식이 아닙니다."] }   // 폼 에러일 때만
 *   }
 * }
 */
export type ErrorCode =
  | "BAD_REQUEST"
  | "VALIDATION_FAILED"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "RATE_LIMITED"
  | "UPSTREAM_FAILED"
  | "INTERNAL";

export type FieldErrors = Record<string, string[]>;

export interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    fields?: FieldErrors;
  };
}

const STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 422,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  RATE_LIMITED: 429,
  UPSTREAM_FAILED: 502,
  INTERNAL: 500,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly fields: FieldErrors | undefined;
  readonly headers: Record<string, string> | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    options: { fields?: FieldErrors; headers?: Record<string, string>; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "AppError";
    this.code = code;
    this.status = STATUS[code];
    this.fields = options.fields;
    this.headers = options.headers;
  }

  toBody(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.fields ? { fields: this.fields } : {}),
      },
    };
  }

  toResponse(): Response {
    return Response.json(this.toBody(), { status: this.status, headers: this.headers });
  }
}

export const errors = {
  badRequest: (message = "잘못된 요청입니다.") => new AppError("BAD_REQUEST", message),
  unauthorized: (message = "로그인이 필요합니다.") => new AppError("UNAUTHORIZED", message),
  forbidden: (message = "권한이 없습니다.") => new AppError("FORBIDDEN", message),
  notFound: (message = "찾을 수 없습니다.") => new AppError("NOT_FOUND", message),
  conflict: (message = "이미 존재합니다.") => new AppError("CONFLICT", message),
  rateLimited: (retryAfterSec?: number, message = "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.") =>
    new AppError("RATE_LIMITED", message, {
      headers: retryAfterSec ? { "Retry-After": String(Math.ceil(retryAfterSec)) } : undefined,
    }),
  upstream: (message = "외부 서비스 응답에 실패했습니다.", cause?: unknown) =>
    new AppError("UPSTREAM_FAILED", message, { cause }),
  internal: (message = "서버 오류가 발생했습니다.", cause?: unknown) =>
    new AppError("INTERNAL", message, { cause }),
};

/** Zod 에러를 { "address.city": ["..."] } 형태로 바꾼다. 최상위 에러는 "_" 키에 담는다. */
export function zodToFieldErrors(error: z.ZodError): FieldErrors {
  const fields: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? issue.path.map(String).join(".") : "_";
    (fields[key] ??= []).push(issue.message);
  }
  return fields;
}

export function validationError(error: z.ZodError, message = "입력값을 확인해 주세요."): AppError {
  return new AppError("VALIDATION_FAILED", message, { fields: zodToFieldErrors(error) });
}

/**
 * 프레임워크가 흐름 제어용으로 던지는 신호인지 (Next.js의 redirect()·notFound()·프리렌더 중단 등).
 * 이것을 잡아서 500으로 바꾸면 리다이렉트가 깨지고, 빌드 로그에 가짜 에러가 찍힌다 → 그대로 다시 던진다.
 */
export function isFrameworkSignal(err: unknown): boolean {
  const digest = (err as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && (digest.startsWith("NEXT_") || digest === "DYNAMIC_SERVER_USAGE");
}

/** 알 수 없는 예외를 응답으로 바꾼다. 내부 메시지는 응답에 넣지 않는다(정보 노출 방지). */
export function toErrorResponse(err: unknown, log: (e: unknown) => void = console.error): Response {
  if (isFrameworkSignal(err)) throw err;
  if (err instanceof AppError) return err.toResponse();
  log(err);
  return errors.internal().toResponse();
}
