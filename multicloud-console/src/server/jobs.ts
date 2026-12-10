import "server-only";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { addDays, errorText } from "@/cloud/util";
import { autoResolve, raiseAlert } from "./alerts";
import { connectorFor, isDemoAccount } from "./accounts";
import { evaluateBudgets } from "./budgets";
import { syncCosts, today } from "./costs";
import { syncInventory } from "./inventory";
import type { CollectionJob, Prisma } from "@/generated/prisma/client";
import type { JobTrigger, JobType } from "@/generated/prisma/enums";

/**
 * 수집 작업 큐 (Cloudforet inventory collector + scheduler).
 *  - 웹/스케줄러가 CollectionJob(QUEUED)을 만들고, worker가 PostgreSQL 행 잠금
 *    (FOR UPDATE SKIP LOCKED)으로 하나씩 가져가 실행한다 → 별도 메시지 큐(Redis 등) 없이도 안전한 분산 처리.
 *  - 같은 계정·같은 종류의 작업이 이미 대기/실행 중이면 새로 만들지 않는다.
 */

export async function enqueueJob(accountId: string, type: JobType, trigger: JobTrigger, requestedById?: string | null) {
  const active = await prisma.collectionJob.findFirst({
    where: { accountId, type, status: { in: ["QUEUED", "RUNNING"] } },
    select: { id: true, status: true },
  });
  if (active) return { job: active, created: false };
  const job = await prisma.collectionJob.create({ data: { accountId, type, trigger, requestedById: requestedById ?? null } });
  return { job, created: true };
}

/** 대기 중인 작업 하나를 원자적으로 가져온다 */
export async function claimJob(workerId: string): Promise<CollectionJob | null> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "CollectionJob" SET "status" = 'RUNNING', "startedAt" = NOW(), "lockedBy" = ${workerId}, "attempts" = "attempts" + 1
    WHERE "id" = (
      SELECT "id" FROM "CollectionJob" WHERE "status" = 'QUEUED' ORDER BY "createdAt" ASC LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    RETURNING "id"`;
  if (!rows[0]) return null;
  return prisma.collectionJob.findUnique({ where: { id: rows[0].id } });
}

/** worker가 비정상 종료되어 RUNNING으로 남은 오래된 작업을 실패 처리한다 */
export async function recoverStaleJobs(maxAgeMin = 120) {
  const res = await prisma.collectionJob.updateMany({
    where: { status: "RUNNING", startedAt: { lt: new Date(Date.now() - maxAgeMin * 60_000) } },
    data: { status: "FAILED", finishedAt: new Date(), message: "worker가 응답하지 않아 작업을 중단했습니다." },
  });
  return res.count;
}

/** 이 worker가 잡고 있던 작업 (재시작 시 정리) */
export async function releaseWorkerJobs(workerId: string) {
  await prisma.collectionJob.updateMany({
    where: { status: "RUNNING", lockedBy: workerId },
    data: { status: "FAILED", finishedAt: new Date(), message: "worker가 재시작되어 작업이 중단되었습니다." },
  });
}

export async function runJob(job: CollectionJob, log: (msg: string, meta?: Record<string, unknown>) => void = () => {}) {
  const account = await prisma.cloudAccount.findUnique({ where: { id: job.accountId } });
  if (!account) return;
  const startedAt = job.startedAt ?? new Date();
  const finish = (data: Prisma.CollectionJobUpdateInput) =>
    prisma.collectionJob.update({ where: { id: job.id }, data: { ...data, finishedAt: new Date() } });

  if (account.status === "DISABLED") {
    await finish({ status: "CANCELED", message: "비활성화된 계정입니다." });
    return;
  }
  if (isDemoAccount(account)) {
    await finish({ status: "CANCELED", message: "데모 계정은 수집하지 않습니다." });
    return;
  }

  try {
    const connector = connectorFor(account);
    if (job.type === "INVENTORY") {
      log("인벤토리 수집 시작", { account: account.name, provider: account.provider });
      const result = await connector.collectInventory({ regions: account.regions, log: (m) => log(m) });
      const stats = await syncInventory(account, result, startedAt);
      const status = result.errors.length === 0 ? "SUCCEEDED" : result.succeeded.length > 0 ? "PARTIAL" : "FAILED";
      await finish({
        status,
        stats: stats as unknown as Prisma.InputJsonValue,
        errors: result.errors.slice(0, 200) as unknown as Prisma.InputJsonValue,
        message:
          status === "FAILED"
            ? `모든 범위 수집 실패 (${result.errors[0]?.message ?? ""})`.slice(0, 2000)
            : `리소스 ${stats.total}개 (신규 ${stats.created}, 삭제 ${stats.deleted})${result.errors.length ? `, 일부 실패 ${result.errors.length}건` : ""}`,
      });
      await prisma.cloudAccount.update({
        where: { id: account.id },
        data: {
          lastInventoryAt: new Date(),
          ...(status !== "FAILED" ? { status: "ACTIVE", statusMessage: null } : { status: "ERROR", statusMessage: result.errors[0]?.message.slice(0, 1000) }),
        },
      });
      if (status === "FAILED") await raiseCollectorAlert(account, "INVENTORY", result.errors[0]?.message ?? "알 수 없는 오류");
      else await autoResolve(`collector:${account.id}:INVENTORY`);
      log("인벤토리 수집 완료", { account: account.name, status, ...stats, byType: undefined, errors: result.errors.length });
    } else {
      // 처음에는 COST_LOOKBACK_DAYS, 이후에는 정정분 반영을 위해 최근 COST_REFRESH_DAYS를 다시 가져온다
      const e = env();
      const end = addDays(today(), 1);
      const firstTime = !(await prisma.costRecord.findFirst({ where: { accountId: account.id }, select: { id: true } }));
      const start = addDays(end, -(firstTime ? e.COST_LOOKBACK_DAYS : Math.max(e.COST_REFRESH_DAYS, Number(today().slice(8, 10)))));
      const range = { start, end };
      log("비용 수집 시작", { account: account.name, ...range });
      const rows = await connector.collectCosts(range);
      const res = await syncCosts(account, rows, range);
      const warn = res.missingFx.length ? ` · 환율 미설정 통화(${res.missingFx.join(", ")})는 기준통화 합계에서 0으로 처리됨` : "";
      await finish({
        status: "SUCCEEDED",
        stats: { costRows: res.rows, range, missingFx: res.missingFx } as Prisma.InputJsonValue,
        message: `${range.start} ~ ${addDays(range.end, -1)} 비용 ${res.rows}건${warn}`.slice(0, 2000),
      });
      await prisma.cloudAccount.update({ where: { id: account.id }, data: { lastCostAt: new Date() } });
      await autoResolve(`collector:${account.id}:COST`);
      await evaluateBudgets();
      log("비용 수집 완료", { account: account.name, rows: res.rows });
    }
  } catch (err) {
    const message = errorText(err);
    log("수집 실패", { account: account.name, type: job.type, message });
    await finish({ status: "FAILED", message: message.slice(0, 2000) });
    // GCP 결제 테이블 미설정은 오류가 아니라 설정 안내이므로 알림을 만들지 않는다
    const isConfigHint = message.includes("billingTable");
    if (job.type === "INVENTORY") {
      await prisma.cloudAccount.update({ where: { id: account.id }, data: { status: "ERROR", statusMessage: message.slice(0, 1000) } });
    }
    if (!isConfigHint) await raiseCollectorAlert(account, job.type, message);
  }
}

async function raiseCollectorAlert(account: { id: string; name: string; provider: string }, type: JobType, message: string) {
  await raiseAlert({
    severity: "WARNING",
    source: "collector",
    accountId: account.id,
    title: `${type === "INVENTORY" ? "인벤토리" : "비용"} 수집 실패: ${account.name}`,
    message: `[${account.provider}] ${message}`,
    dedupeKey: `collector:${account.id}:${type}`,
  }).catch((err) => logger.error("알림 생성 실패", { err }));
}

/**
 * 스케줄러: 예약 시각이 지난 계정의 수집 작업을 만든다.
 * 다음 예약 시각을 먼저 갱신하고 작업을 만들기 때문에 worker가 여러 대여도 중복 예약되지 않는다.
 */
export async function scheduleDueJobs(now = new Date()) {
  const e = env();
  let created = 0;
  const due = await prisma.cloudAccount.findMany({
    where: {
      status: { not: "DISABLED" },
      OR: [
        { collectInventory: true, inventoryIntervalMin: { gt: 0 }, nextInventoryAt: { lte: now } },
        { collectInventory: true, inventoryIntervalMin: { gt: 0 }, nextInventoryAt: null },
        { collectCost: true, nextCostAt: { lte: now } },
        { collectCost: true, nextCostAt: null },
      ],
    },
  });
  for (const a of due) {
    if (a.collectInventory && a.inventoryIntervalMin > 0 && (!a.nextInventoryAt || a.nextInventoryAt <= now)) {
      const next = new Date(now.getTime() + a.inventoryIntervalMin * 60_000);
      const claimed = await prisma.cloudAccount.updateMany({
        where: { id: a.id, nextInventoryAt: a.nextInventoryAt },
        data: { nextInventoryAt: next },
      });
      if (claimed.count === 1 && (await enqueueJob(a.id, "INVENTORY", "SCHEDULE")).created) created++;
    }
    if (a.collectCost && (!a.nextCostAt || a.nextCostAt <= now)) {
      const next = new Date(now.getTime() + e.COST_COLLECT_INTERVAL_HOURS * 3600_000);
      const claimed = await prisma.cloudAccount.updateMany({ where: { id: a.id, nextCostAt: a.nextCostAt }, data: { nextCostAt: next } });
      if (claimed.count === 1 && (await enqueueJob(a.id, "COST", "SCHEDULE")).created) created++;
    }
  }
  return created;
}

/** 보관 기간이 지난 데이터 정리 */
export async function purgeOldData(now = new Date()) {
  const e = env();
  const day = 24 * 3600_000;
  const [resources, jobs, audits, sessions, alerts] = await Promise.all([
    prisma.resource.deleteMany({ where: { deletedAt: { lt: new Date(now.getTime() - e.RESOURCE_RETENTION_DAYS * day) } } }),
    prisma.collectionJob.deleteMany({
      where: { status: { notIn: ["QUEUED", "RUNNING"] }, createdAt: { lt: new Date(now.getTime() - e.JOB_RETENTION_DAYS * day) } },
    }),
    prisma.auditLog.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - e.AUDIT_RETENTION_DAYS * day) } } }),
    prisma.session.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.alert.deleteMany({ where: { status: "RESOLVED", resolvedAt: { lt: new Date(now.getTime() - e.JOB_RETENTION_DAYS * day) } } }),
  ]);
  return { resources: resources.count, jobs: jobs.count, audits: audits.count, expired: sessions.count, alerts: alerts.count };
}
