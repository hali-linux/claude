import "server-only";
import { addDays } from "@/cloud/util";
import { costBreakdown, costSeries, monthRange, today, type CostFilter } from "./costs";
import type { CostQuery } from "@/lib/cost-query";

/** 화면/API 쿼리 → 실제 조회 기간과 필터 */
export function resolveCostQuery(q: CostQuery) {
  const ref = today();
  const preset = q.preset ?? (q.start ? "custom" : "this_month");
  let start: string;
  let endExclusive: string;
  switch (preset) {
    case "last_month": {
      const r = monthRange(ref, -1);
      start = r.start;
      endExclusive = r.end;
      break;
    }
    case "last_30":
      start = addDays(ref, -29);
      endExclusive = addDays(ref, 1);
      break;
    case "last_90":
      start = addDays(ref, -89);
      endExclusive = addDays(ref, 1);
      break;
    case "last_6m":
      start = monthRange(ref, -5).start;
      endExclusive = addDays(ref, 1);
      break;
    case "custom": {
      start = q.start ?? monthRange(ref).start;
      const endIncl = q.end && q.end >= start ? q.end : ref;
      endExclusive = addDays(endIncl, 1);
      // 너무 긴 기간은 1년으로 제한
      if (endExclusive > addDays(start, 366)) endExclusive = addDays(start, 366);
      break;
    }
    default: {
      const r = monthRange(ref);
      start = r.start;
      endExclusive = addDays(ref, 1) < r.end ? addDays(ref, 1) : r.end;
    }
  }
  const filter: CostFilter = { start, end: endExclusive, provider: q.provider, accountId: q.accountId, projectId: q.projectId };
  const days = Math.round((Date.parse(endExclusive) - Date.parse(start)) / 86_400_000);
  const granularity = q.granularity ?? (days > 62 ? "month" : "day");
  return { filter, preset, groupBy: q.groupBy ?? "provider", granularity, endInclusive: addDays(endExclusive, -1) } as const;
}

export async function costView(q: CostQuery) {
  const r = resolveCostQuery(q);
  const [series, breakdown] = await Promise.all([costSeries(r.filter, r.groupBy, r.granularity), costBreakdown(r.filter, r.groupBy)]);
  return { ...r, series, breakdown, total: breakdown.reduce((s, b) => s + b.amount, 0) };
}
