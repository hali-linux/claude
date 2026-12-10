import { z } from "zod";
import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { prisma } from "@/lib/db";
import { badRequest, notFound } from "@/lib/errors";
import { rateLimit, RULES } from "@/lib/rate-limit";
import { audit } from "@/server/audit";
import { enqueueJob } from "@/server/jobs";
import { isDemoAccount } from "@/server/accounts";

type Ctx = { params: Promise<{ id: string }> };
const schema = z.object({ type: z.enum(["INVENTORY", "COST", "ALL"]).default("ALL") });

/** 지금 수집: 작업을 큐에 넣고, worker가 처리한다 */
export const POST = api<Ctx>(async (req, { params }) => {
  const user = await authorize(req, "collect");
  rateLimit(`collect:${user.id}`, RULES.collect);
  const { id } = await params;
  const { type } = await parseJson(req, schema);
  const account = await prisma.cloudAccount.findUnique({ where: { id }, select: { id: true, status: true, name: true, config: true } });
  if (!account) throw notFound("클라우드 계정을 찾을 수 없습니다.");
  if (account.status === "DISABLED") throw badRequest("비활성화된 계정입니다. 먼저 활성화해주세요.");
  if (isDemoAccount(account)) throw badRequest("데모 계정은 수집하지 않습니다.");
  const types = type === "ALL" ? (["INVENTORY", "COST"] as const) : ([type] as const);
  const jobs = [];
  for (const t of types) jobs.push(await enqueueJob(id, t, "MANUAL", user.id));
  await audit(user, "account.collect", { type: "account", id }, { types }, requestMeta(req));
  return json({ jobs: jobs.map((j) => ({ id: j.job.id, created: j.created })) }, { status: 202 });
});
