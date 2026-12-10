import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { setConnectorFactory } from "@/cloud";
import { accountInputSchema, createAccount } from "@/server/accounts";
import { costBreakdown, costSeries, costTotal, forecastMonth, monthRange, syncCosts, today } from "@/server/costs";
import { budgetStatuses, createBudget, evaluateBudgets } from "@/server/budgets";
import { createProject } from "@/server/projects";
import { addDays } from "@/cloud/util";
import { resetDb, useFakeConnector } from "../helpers";

async function makeAccount(name: string, externalId: string, projectId?: string) {
  return createAccount(
    accountInputSchema.parse({
      provider: "AWS",
      name,
      externalId,
      projectId: projectId ?? null,
      regions: [],
      credentials: {},
      config: {},
      collectInventory: false,
      collectCost: false,
      inventoryIntervalMin: 60,
    }),
  );
}

beforeEach(async () => {
  await resetDb();
  useFakeConnector();
});
afterAll(() => setConnectorFactory(null));

describe("비용 동기화", () => {
  it("기준 통화로 환산하고, 환율이 없는 통화를 알려준다", async () => {
    const a = await makeAccount("a", "111111111111");
    const res = await syncCosts(
      a,
      [
        { date: "2026-11-01", service: "EC2", region: "ap-northeast-2", currency: "USD", amount: 10 },
        { date: "2026-11-01", service: "EC2", region: "ap-northeast-2", currency: "USD", amount: 5 }, // 같은 키 → 합산
        { date: "2026-11-02", service: "VM", region: "koreacentral", currency: "KRW", amount: 10000 },
        { date: "2026-11-02", service: "Etc", region: "", currency: "JPY", amount: 100 },
        { date: "2026-12-01", service: "범위 밖", region: "", currency: "USD", amount: 999 },
      ],
      { start: "2026-11-01", end: "2026-12-01" },
    );
    expect(res).toEqual({ rows: 3, missingFx: ["JPY"] });
    const rows = await prisma.costRecord.findMany({ orderBy: [{ date: "asc" }, { service: "asc" }] });
    expect(rows.map((r) => [r.service, Number(r.amount), Number(r.amountBase)])).toEqual([
      ["EC2", 15, 15],
      ["Etc", 100, 0],
      ["VM", 10000, 7],
    ]);
  });

  it("같은 기간을 다시 수집하면 이전 값을 대체한다 (정정분 반영)", async () => {
    const a = await makeAccount("a", "111111111111");
    const range = { start: "2026-11-01", end: "2026-11-03" };
    await syncCosts(a, [{ date: "2026-11-01", service: "EC2", region: "", currency: "USD", amount: 10 }], range);
    await syncCosts(a, [{ date: "2026-11-01", service: "EC2", region: "", currency: "USD", amount: 12 }], range);
    expect(await costTotal({ start: "2026-11-01", end: "2026-11-03" })).toBe(12);
  });

  it("공급자·프로젝트·서비스별로 집계한다", async () => {
    const p = await createProject({ name: "커머스", description: null });
    const a = await makeAccount("a", "111111111111", p.id);
    const b = await makeAccount("b", "222222222222");
    const range = { start: "2026-11-01", end: "2026-12-01" };
    await syncCosts(
      a,
      [
        { date: "2026-11-01", service: "EC2", region: "", currency: "USD", amount: 10 },
        { date: "2026-11-15", service: "S3", region: "", currency: "USD", amount: 2 },
      ],
      range,
    );
    await syncCosts(b, [{ date: "2026-11-01", service: "EC2", region: "", currency: "USD", amount: 3 }], range);

    expect(await costTotal(range)).toBe(15);
    expect(await costTotal({ ...range, projectId: p.id })).toBe(12);
    expect(await costBreakdown(range, "service")).toEqual([
      { group: "EC2", amount: 13 },
      { group: "S3", amount: 2 },
    ]);
    const byProject = await costBreakdown(range, "project");
    expect(byProject.find((x) => x.group === "커머스")?.amount).toBe(12);
    const series = await costSeries(range, "provider", "month");
    expect(series).toEqual([{ period: "2026-11", group: "AWS", amount: 15 }]);
  });

  it("월말 예상 = 어제까지 일평균 × 월 일수", () => {
    expect(forecastMonth(100, "2026-11-11")).toBeCloseTo((100 / 10) * 30);
    expect(forecastMonth(50, "2026-11-01")).toBe(50); // 1일에는 하루치 데이터도 없으므로 누적값 그대로
  });
});

describe("예산 알림", () => {
  it("임계치를 넘으면 한 번만 알림을 만들고, 더 높은 임계치는 따로 알린다", async () => {
    const a = await makeAccount("a", "111111111111");
    const ref = today();
    const month = monthRange(ref);
    await createBudget({ name: "전체", scope: "ALL", amount: 100, thresholds: [50, 100] });

    await syncCosts(a, [{ date: month.start, service: "EC2", region: "", currency: "USD", amount: 60 }], { start: month.start, end: addDays(ref, 1) });
    expect(await evaluateBudgets()).toBe(1);
    expect(await evaluateBudgets()).toBe(0); // 같은 달 같은 임계치는 다시 알리지 않음
    let alerts = await prisma.alert.findMany({ where: { source: "budget" } });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.severity).toBe("WARNING");

    await syncCosts(a, [{ date: month.start, service: "EC2", region: "", currency: "USD", amount: 130 }], { start: month.start, end: addDays(ref, 1) });
    expect(await evaluateBudgets()).toBe(1);
    alerts = await prisma.alert.findMany({ where: { source: "budget" }, orderBy: { createdAt: "asc" } });
    expect(alerts.map((x) => x.severity)).toEqual(["WARNING", "CRITICAL"]);

    const [status] = await budgetStatuses();
    expect(status!.spent).toBe(130);
    expect(status!.percent).toBeCloseTo(130);
  });

  it("프로젝트 범위 예산은 해당 프로젝트 계정의 비용만 센다", async () => {
    const p = await createProject({ name: "데이터", description: null });
    const inP = await makeAccount("in", "111111111111", p.id);
    const out = await makeAccount("out", "222222222222");
    const ref = today();
    const month = monthRange(ref);
    const range = { start: month.start, end: addDays(ref, 1) };
    await syncCosts(inP, [{ date: month.start, service: "EC2", region: "", currency: "USD", amount: 20 }], range);
    await syncCosts(out, [{ date: month.start, service: "EC2", region: "", currency: "USD", amount: 500 }], range);
    await createBudget({ name: "데이터 예산", scope: "PROJECT", projectId: p.id, amount: 100, thresholds: [80] });
    const [s] = await budgetStatuses();
    expect(s!.spent).toBe(20);
    expect(await evaluateBudgets()).toBe(0);
  });

  it("범위에 맞는 대상이 없으면 거부한다", async () => {
    await expect(createBudget({ name: "x", scope: "PROJECT", projectId: "nope", amount: 1, thresholds: [80] })).rejects.toThrow(/프로젝트/);
  });
});
