/**
 * 프론트에서 목록 상태(검색어·정렬·필터)를 URL 쿼리로 바꾸는 도우미.
 * URL에 상태를 두면 새로고침·뒤로가기·링크 공유 때 같은 목록이 나온다.
 *
 *   const qs = toListSearchParams({ q, sort: "-price", category: ["switch", "keycap"], inStock: true });
 *   router.replace(`?${qs}`);  // 그리고 같은 문자열로 /api/products?${qs} 호출
 */
export type ListParamValue = string | number | boolean | null | undefined | readonly (string | number)[];

export function toListSearchParams(state: Record<string, ListParamValue>, defaults: Record<string, ListParamValue> = {}): string {
  const params = new URLSearchParams();
  for (const key of Object.keys(state).sort()) {
    const value = state[key];
    if (value === undefined || value === null || value === "") continue;
    if (defaults[key] !== undefined && String(defaults[key]) === String(value)) continue; // 기본값은 URL에서 생략
    if (Array.isArray(value)) for (const v of value) params.append(key, String(v));
    else params.set(key, String(value));
  }
  return params.toString();
}

export interface PageResponse<Row> {
  items: Row[];
  nextCursor: string | null;
  total?: number;
}

/**
 * TanStack Query의 useInfiniteQuery에 그대로 넘길 수 있는 형태.
 *
 *   useInfiniteQuery({
 *     queryKey: ["products", qs],
 *     ...infiniteListOptions<Product>(`/api/products?${qs}`),
 *   })
 */
export function infiniteListOptions<Row>(baseUrl: string, fetcher: (url: string) => Promise<PageResponse<Row>> = defaultFetcher) {
  return {
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }: { pageParam: string | null }) => {
      const url = new URL(baseUrl, "http://placeholder");
      if (pageParam) url.searchParams.set("cursor", pageParam);
      return fetcher(`${url.pathname}${url.search}`);
    },
    getNextPageParam: (last: PageResponse<Row>) => last.nextCursor,
  };
}

async function defaultFetcher<Row>(url: string): Promise<PageResponse<Row>> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`목록을 불러오지 못했습니다 (${res.status})`);
  return res.json();
}
