import { api, authorize, parseQuery } from "@/lib/http";
import { costQuerySchema } from "@/lib/cost-query";
import { csvResponse, toCsv } from "@/lib/csv";
import { baseCurrency } from "@/server/costs";
import { costView } from "@/server/cost-view";

/** 비용 분석 CSV (기간 × 그룹) */
export const GET = api(async (req) => {
  await authorize(req, "read");
  const view = await costView(parseQuery(req, costQuerySchema));
  const cur = baseCurrency();
  const rows = view.series.map((p) => [p.period, p.group, p.amount.toFixed(4)]);
  return csvResponse(
    `cost-${view.filter.start}_${view.endInclusive}-${view.groupBy}.csv`,
    toCsv(["기간", view.groupBy, `금액(${cur})`], rows),
  );
});
