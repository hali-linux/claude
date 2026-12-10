import { api, authorize, json } from "@/lib/http";
import { workerStatus } from "@/server/dashboard";
import pkg from "../../../../package.json" with { type: "json" };

/** 시스템 상태: 버전, 수집 worker 생존 여부, 대기 작업 수 */
export const GET = api(async (req) => {
  await authorize(req, "read");
  const worker = await workerStatus();
  return json({ version: pkg.version, worker });
});
