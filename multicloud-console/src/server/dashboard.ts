import "server-only";
import { prisma } from "@/lib/db";
import { baseCurrency, costBreakdown, costSeries, costTotal, forecastMonth, monthRange, today } from "./costs";
import { addDays } from "@/cloud/util";
import type { Provider, ResourceCategory } from "@/generated/prisma/enums";

/**
 * 대시보드 집계 (Cloudforet console의 Home Dashboard).
 * 화면 하나에 필요한 데이터를 병렬로 조회한다.
 */
export async function dashboardData() {
  const ref = today();
  const month = monthRange(ref);
  const lastMonth = monthRange(ref, -1);
  const last30 = { start: addDays(ref, -29), end: addDays(ref, 1) };
  // 지난달 같은 기간(1일 ~ 어제와 같은 날짜) 비교용
  const sameDayLastMonth = { start: lastMonth.start, end: addDays(lastMonth.start, Number(ref.slice(8, 10)) - 1) };

  const [
    accounts,
    resourceGroups,
    computeStates,
    mtd,
    lastMonthTotal,
    lastMonthToDate,
    daily,
    topServices,
    byProvider,
    openAlerts,
    recentJobs,
    heartbeats,
    recentAlerts,
  ] = await Promise.all([
    prisma.cloudAccount.groupBy({ by: ["provider", "status"], _count: true }),
    prisma.resource.groupBy({ by: ["provider", "category"], where: { deletedAt: null }, _count: true }),
    prisma.resource.groupBy({ by: ["provider", "state"], where: { deletedAt: null, category: "COMPUTE" }, _count: true }),
    costTotal(month),
    costTotal(lastMonth),
    sameDayLastMonth.end > sameDayLastMonth.start ? costTotal(sameDayLastMonth) : Promise.resolve(0),
    costSeries(last30, "provider", "day"),
    costBreakdown(month, "service", 8),
    costBreakdown(month, "provider"),
    prisma.alert.groupBy({ by: ["severity"], where: { status: { in: ["OPEN", "ACKNOWLEDGED"] } }, _count: true }),
    prisma.collectionJob.findMany({
      orderBy: { createdAt: "desc" },
      take: 8,
      include: { account: { select: { id: true, name: true, provider: true } } },
    }),
    prisma.workerHeartbeat.findMany({ orderBy: { lastBeatAt: "desc" } }),
    prisma.alert.findMany({
      where: { status: { in: ["OPEN", "ACKNOWLEDGED"] } },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
  ]);

  const providers: Provider[] = ["AWS", "AZURE", "GCP"];
  const accountSummary = providers.map((p) => {
    const rows = accounts.filter((a) => a.provider === p);
    return {
      provider: p,
      total: rows.reduce((s, r) => s + r._count, 0),
      active: rows.filter((r) => r.status === "ACTIVE").reduce((s, r) => s + r._count, 0),
      error: rows.filter((r) => r.status === "ERROR").reduce((s, r) => s + r._count, 0),
    };
  });

  const categories = [...new Set(resourceGroups.map((r) => r.category))] as ResourceCategory[];
  const resourceMatrix = categories.map((c) => ({
    category: c,
    counts: Object.fromEntries(providers.map((p) => [p, resourceGroups.find((r) => r.category === c && r.provider === p)?._count ?? 0])) as Record<
      Provider,
      number
    >,
  }));
  const totalResources = resourceGroups.reduce((s, r) => s + r._count, 0);
  const vm = providers.map((p) => {
    const rows = computeStates.filter((r) => r.provider === p);
    return {
      provider: p,
      total: rows.reduce((s, r) => s + r._count, 0),
      running: rows.filter((r) => r.state === "running").reduce((s, r) => s + r._count, 0),
    };
  });

  const workerOnline = heartbeats.some((h) => Date.now() - h.lastBeatAt.getTime() < 2 * 60_000);

  return {
    ref,
    currency: baseCurrency(),
    accountSummary,
    resourceMatrix,
    totalResources,
    vm,
    cost: {
      mtd,
      forecast: forecastMonth(mtd, ref),
      lastMonth: lastMonthTotal,
      lastMonthToDate,
      daily,
      days: Array.from({ length: 30 }, (_, i) => addDays(last30.start, i)),
      topServices,
      byProvider,
    },
    alerts: {
      critical: openAlerts.find((a) => a.severity === "CRITICAL")?._count ?? 0,
      warning: openAlerts.find((a) => a.severity === "WARNING")?._count ?? 0,
      info: openAlerts.find((a) => a.severity === "INFO")?._count ?? 0,
      recent: recentAlerts,
    },
    recentJobs,
    worker: { online: workerOnline, instances: heartbeats },
  };
}

/** 최근 2분 안에 신호를 보낸 worker가 하나라도 있는지 (헤더 표시용, 가벼운 조회) */
export async function isWorkerOnline() {
  const beat = await prisma.workerHeartbeat.findFirst({ orderBy: { lastBeatAt: "desc" }, select: { lastBeatAt: true } });
  return !!beat && Date.now() - beat.lastBeatAt.getTime() < 2 * 60_000;
}

export async function workerStatus() {
  const heartbeats = await prisma.workerHeartbeat.findMany({ orderBy: { lastBeatAt: "desc" } });
  const queued = await prisma.collectionJob.count({ where: { status: "QUEUED" } });
  return { online: heartbeats.some((h) => Date.now() - h.lastBeatAt.getTime() < 2 * 60_000), instances: heartbeats, queued };
}
