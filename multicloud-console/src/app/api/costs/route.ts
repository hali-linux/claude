import { api, authorize, json, parseQuery } from "@/lib/http";
import { costQuerySchema } from "@/lib/cost-query";
import { baseCurrency } from "@/server/costs";
import { costView } from "@/server/cost-view";

/** 비용 분석 (기준 통화로 환산된 금액) */
export const GET = api(async (req) => {
  await authorize(req, "read");
  const view = await costView(parseQuery(req, costQuerySchema));
  return json({ currency: baseCurrency(), ...view });
});
