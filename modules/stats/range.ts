import { z } from "zod";

/**
 * 기간 계산은 전부 한국 시간(KST, UTC+9) 기준이다. 한국은 서머타임이 없어 +9시간 고정으로 계산해도 안전하다.
 * 기간은 [from, to) 반열린 구간: from 이상, to 미만. (자정 경계 중복·누락 방지)
 */
const KST = 9 * 3600_000;
const DAY = 86_400_000;

export type Unit = "day" | "week" | "month";
export interface Range {
  from: Date;
  to: Date;
}

/** KST 기준 날짜 문자열 YYYY-MM-DD */
export function kstDate(d: Date | number): string {
  return new Date(+d + KST).toISOString().slice(0, 10);
}

/** KST 날짜(YYYY-MM-DD)의 자정 시각 */
export function kstMidnight(date: string): Date {
  return new Date(Date.parse(`${date}T00:00:00Z`) - KST);
}

function addMonths(date: string, n: number): string {
  const [y, m] = date.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}

export const RANGE_PRESETS = ["today", "7d", "30d", "90d", "thisMonth", "lastMonth", "thisYear"] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];

/** 미리 정한 기간. "7d"는 오늘 포함 최근 7일. */
export function presetRange(preset: RangePreset, now: Date = new Date()): Range {
  const today = kstDate(now);
  const tomorrow = kstMidnight(today).getTime() + DAY;
  const days = (n: number) => ({ from: new Date(tomorrow - n * DAY), to: new Date(tomorrow) });
  const monthStart = `${today.slice(0, 7)}-01`;
  switch (preset) {
    case "today": return days(1);
    case "7d": return days(7);
    case "30d": return days(30);
    case "90d": return days(90);
    case "thisMonth": return { from: kstMidnight(monthStart), to: new Date(tomorrow) };
    case "lastMonth": return { from: kstMidnight(addMonths(monthStart, -1)), to: kstMidnight(monthStart) };
    case "thisYear": return { from: kstMidnight(`${today.slice(0, 4)}-01-01`), to: new Date(tomorrow) };
  }
}

/** 비교할 직전 기간: 같은 길이만큼 바로 앞. (이번 달 1~9일 ↔ 지난달 마지막 9일이 아니라 같은 일수) */
export function previousRange(range: Range): Range {
  const len = range.to.getTime() - range.from.getTime();
  return { from: new Date(range.from.getTime() - len), to: new Date(range.from) };
}

export function autoUnit(range: Range): Unit {
  const days = (range.to.getTime() - range.from.getTime()) / DAY;
  return days <= 62 ? "day" : days <= 200 ? "week" : "month";
}

/** 구간 안의 모든 칸 이름 (빈 날도 0으로 채우기 위해). week는 월요일 시작(ISO, Postgres date_trunc와 같음) */
export function bucketsOf(range: Range, unit: Unit): string[] {
  const out: string[] = [];
  let cur = kstDate(range.from);
  if (unit === "week") {
    const dow = (new Date(`${cur}T00:00:00Z`).getUTCDay() + 6) % 7; // 월=0
    cur = kstDate(kstMidnight(cur).getTime() - dow * DAY);
  }
  if (unit === "month") cur = `${cur.slice(0, 7)}-01`;
  const end = range.to.getTime();
  for (let guard = 0; kstMidnight(cur).getTime() < end && guard < 5000; guard++) {
    out.push(cur);
    cur = unit === "month" ? addMonths(cur, 1) : kstDate(kstMidnight(cur).getTime() + (unit === "week" ? 7 : 1) * DAY);
  }
  return out;
}

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD 형식이어야 합니다");

/**
 * 통계 API 쿼리: ?range=30d  또는  ?from=2026-11-01&to=2026-11-30 (to 포함)  [&unit=week]
 */
export function statsQuerySchema(options: { maxDays?: number; now?: () => Date } = {}) {
  const maxDays = options.maxDays ?? 366;
  return z
    .object({
      range: z.enum(RANGE_PRESETS).default("30d"),
      from: dateStr.optional(),
      to: dateStr.optional(),
      unit: z.enum(["day", "week", "month"]).optional(),
    })
    .transform((q, ctx) => {
      let range: Range;
      if (q.from || q.to) {
        if (!q.from || !q.to) {
          ctx.addIssue({ code: "custom", path: [q.from ? "to" : "from"], message: "from과 to를 함께 지정하세요" });
          return z.NEVER;
        }
        range = { from: kstMidnight(q.from), to: new Date(kstMidnight(q.to).getTime() + DAY) };
        if (Number.isNaN(range.from.getTime()) || Number.isNaN(range.to.getTime()) || range.from >= range.to) {
          ctx.addIssue({ code: "custom", path: ["to"], message: "기간이 올바르지 않습니다" });
          return z.NEVER;
        }
        if ((range.to.getTime() - range.from.getTime()) / DAY > maxDays) {
          ctx.addIssue({ code: "custom", path: ["to"], message: `최대 ${maxDays}일까지 조회할 수 있습니다` });
          return z.NEVER;
        }
      } else {
        range = presetRange(q.range, options.now?.());
      }
      return { range, unit: q.unit ?? autoUnit(range) };
    });
}
