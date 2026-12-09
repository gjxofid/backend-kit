import { z } from "zod";

/**
 * 목록 API의 쿼리 문자열 규칙 (모든 프로젝트 공통):
 *
 *   GET /api/products?q=키보드&sort=-price&limit=20&cursor=...&category=switch&inStock=true
 *
 * - q       : 검색어 (앞뒤 공백 제거, 최대 100자)
 * - sort    : 정렬 필드. 앞에 "-"를 붙이면 내림차순. 허용 목록에 없는 필드는 422
 * - limit   : 한 번에 가져올 개수 (1 ~ maxLimit)
 * - cursor  : 다음 페이지 위치 (응답의 nextCursor를 그대로 넘긴다)
 * - 그 밖의 키 : 프로젝트별 필터 (filters 스키마로 정의)
 *
 * 페이지 번호(page=3) 대신 커서를 쓰는 이유: 목록 중간에 새 글이 들어와도 중복·누락이 없고,
 * 뒤 페이지로 갈수록 느려지는 OFFSET 문제가 없다. 무한 스크롤과 "더 보기"에 맞다.
 * 페이지 번호 UI가 꼭 필요하면 mode: "offset"을 쓴다.
 */

export type SortDirection = "asc" | "desc";

export interface ParsedSort<F extends string> {
  field: F;
  direction: SortDirection;
}

export interface ListQueryConfig<F extends string, Filters extends z.ZodRawShape> {
  sortable: readonly [F, ...F[]];
  defaultSort: `${"-" | ""}${NoInfer<F>}`;
  filters?: Filters;
  defaultLimit?: number;
  maxLimit?: number;
}

/** 쿼리 문자열의 불리언은 "true"/"false" 문자열이다. z.coerce.boolean()은 "false"도 true로 바꾸므로 이것을 쓴다. */
export const queryBoolean = () =>
  z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");

/** ?tag=a&tag=b 와 ?tag=a 를 모두 배열로 받는다. */
export const queryArray = <T extends z.ZodType>(item: T) =>
  z.preprocess((v) => (v === undefined ? undefined : Array.isArray(v) ? v : [v]), z.array(item));

export function listQuerySchema<F extends string, Filters extends z.ZodRawShape = Record<never, never>>(config: ListQueryConfig<F, Filters>) {
  const defaultLimit = config.defaultLimit ?? 20;
  const maxLimit = config.maxLimit ?? 100;
  const allowed = new Set<string>(config.sortable);

  const sort = z
    .string()
    .default(config.defaultSort)
    .transform((value, ctx): ParsedSort<F> => {
      const direction: SortDirection = value.startsWith("-") ? "desc" : "asc";
      const field = value.replace(/^-/, "");
      if (!allowed.has(field)) {
        ctx.addIssue({ code: "custom", message: `정렬할 수 없는 항목입니다. 가능: ${config.sortable.join(", ")}` });
        return z.NEVER;
      }
      return { field: field as F, direction };
    });

  return z.object({
    q: z
      .string()
      .trim()
      .max(100, "검색어가 너무 깁니다.")
      .optional()
      .transform((v) => (v ? v : undefined)),
    sort,
    limit: z.coerce.number().int().min(1).max(maxLimit, `최대 ${maxLimit}개까지 가져올 수 있습니다.`).default(defaultLimit),
    cursor: z.string().max(500).optional(),
    page: z.coerce.number().int().min(1).max(10_000).optional(),
    ...(config.filters ?? ({} as Filters)),
  });
}

export type ListQuery<S extends z.ZodType> = z.output<S>;
