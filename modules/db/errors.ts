import { AppError, errors } from "../validation/errors";

/**
 * DB 에러를 사용자에게 보여줄 수 있는 AppError로 바꾼다.
 * 원래 에러(테이블명·제약조건명이 들어 있음)는 cause에만 남기고 응답에는 넣지 않는다.
 *
 * Postgres 에러 코드: https://www.postgresql.org/docs/current/errcodes-appendix.html
 */
const PG = {
  UNIQUE: "23505",
  FOREIGN_KEY: "23503",
  NOT_NULL: "23502",
  CHECK: "23514",
  INVALID_TEXT: "22P02",
} as const;

function findPgCode(err: unknown): string | undefined {
  // Drizzle는 드라이버 에러를 감싸서 던지므로 cause를 따라 내려간다.
  let cur: unknown = err;
  for (let i = 0; i < 5 && cur; i++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

export function mapDbError(err: unknown, messages: Partial<Record<keyof typeof PG, string>> = {}): unknown {
  if (err instanceof AppError) return err;
  switch (findPgCode(err)) {
    case PG.UNIQUE:
      return new AppError("CONFLICT", messages.UNIQUE ?? "이미 존재하는 값입니다.", { cause: err });
    case PG.FOREIGN_KEY:
      return new AppError("BAD_REQUEST", messages.FOREIGN_KEY ?? "연결된 데이터가 없거나 아직 사용 중입니다.", { cause: err });
    case PG.NOT_NULL:
    case PG.CHECK:
    case PG.INVALID_TEXT:
      return new AppError("BAD_REQUEST", messages.CHECK ?? "잘못된 값입니다.", { cause: err });
    default:
      return err;
  }
}

/** DB 작업을 감싸 에러를 바꿔 던진다. */
export async function dbTry<T>(fn: () => Promise<T>, messages?: Parameters<typeof mapDbError>[1]): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw mapDbError(err, messages);
  }
}

export function orNotFound<T>(row: T | undefined | null, message?: string): T {
  if (row === undefined || row === null) throw errors.notFound(message);
  return row;
}
