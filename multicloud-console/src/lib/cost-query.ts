import { z } from "zod";

/** 비용 분석 화면/API 공통 쿼리 */
export const costQuerySchema = z.object({
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined), // 포함(화면 기준)
  preset: z.enum(["this_month", "last_month", "last_30", "last_90", "last_6m", "custom"]).optional().catch(undefined),
  groupBy: z.enum(["provider", "account", "project", "service", "region"]).optional().catch(undefined),
  granularity: z.enum(["day", "month"]).optional().catch(undefined),
  provider: z.enum(["AWS", "AZURE", "GCP"]).optional().catch(undefined),
  accountId: z.string().max(64).optional(),
  projectId: z.string().max(64).optional(),
});
export type CostQuery = z.infer<typeof costQuerySchema>;
