import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { badRequest, notFound } from "@/lib/errors";
import { Prisma } from "@/generated/prisma/client";
import { raiseAlert } from "./alerts";
import { baseCurrency, costTotal, forecastMonth, monthRange, today } from "./costs";
import type { Budget } from "@/generated/prisma/client";

/**
 * 월 예산 (Cloudforet cost-analysis의 Budget).
 * 범위: 전체 / 프로젝트 / 클라우드 계정. 임계치(%)를 넘으면 한 달에 한 번씩 알림을 만든다.
 */
export const budgetInputSchema = z
  .object({
    name: z.string().trim().min(1, "예산 이름을 입력해주세요.").max(80),
    scope: z.enum(["ALL", "PROJECT", "ACCOUNT"]),
    projectId: z.string().nullish(),
    accountId: z.string().nullish(),
    amount: z.coerce.number().positive("예산 금액은 0보다 커야 합니다.").max(1e12),
    thresholds: z.array(z.coerce.number().int().min(1).max(1000)).min(1).max(10).default([80, 100]),
  })
  .superRefine((v, ctx) => {
    if (v.scope === "PROJECT" && !v.projectId) ctx.addIssue({ code: "custom", message: "프로젝트를 선택해주세요.", path: ["projectId"] });
    if (v.scope === "ACCOUNT" && !v.accountId) ctx.addIssue({ code: "custom", message: "클라우드 계정을 선택해주세요.", path: ["accountId"] });
  });
export type BudgetInput = z.infer<typeof budgetInputSchema>;

async function normalize(input: BudgetInput) {
  const projectId = input.scope === "PROJECT" ? input.projectId! : null;
  const accountId = input.scope === "ACCOUNT" ? input.accountId! : null;
  if (projectId && !(await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } }))) throw badRequest("프로젝트를 찾을 수 없습니다.");
  if (accountId && !(await prisma.cloudAccount.findUnique({ where: { id: accountId }, select: { id: true } }))) {
    throw badRequest("클라우드 계정을 찾을 수 없습니다.");
  }
  return {
    name: input.name,
    projectId,
    accountId,
    amount: new Prisma.Decimal(input.amount.toFixed(2)),
    thresholds: [...new Set(input.thresholds)].sort((a, b) => a - b),
  };
}

export async function createBudget(input: BudgetInput) {
  return prisma.budget.create({ data: await normalize(input) });
}

export async function updateBudget(id: string, input: BudgetInput) {
  if (!(await prisma.budget.findUnique({ where: { id }, select: { id: true } }))) throw notFound("예산을 찾을 수 없습니다.");
  return prisma.budget.update({ where: { id }, data: { ...(await normalize(input)), notified: {} } });
}

export async function deleteBudget(id: string) {
  if (!(await prisma.budget.findUnique({ where: { id }, select: { id: true } }))) throw notFound("예산을 찾을 수 없습니다.");
  await prisma.budget.delete({ where: { id } });
}

export interface BudgetStatus {
  budget: Budget & { project: { name: string } | null; account: { name: string } | null };
  spent: number;
  forecast: number;
  percent: number;
  forecastPercent: number;
}

/** 이번 달 예산 사용 현황 */
export async function budgetStatuses(): Promise<BudgetStatus[]> {
  const ref = today();
  const month = monthRange(ref);
  const budgets = await prisma.budget.findMany({
    include: { project: { select: { name: true } }, account: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });
  return Promise.all(
    budgets.map(async (b) => {
      const spent = await costTotal({ ...month, projectId: b.projectId ?? undefined, accountId: b.accountId ?? undefined });
      const forecast = forecastMonth(spent, ref);
      const amount = Number(b.amount);
      return {
        budget: b,
        spent,
        forecast,
        percent: amount > 0 ? (spent / amount) * 100 : 0,
        forecastPercent: amount > 0 ? (forecast / amount) * 100 : 0,
      };
    }),
  );
}

/** 임계치를 넘은 예산에 대해 알림을 만든다 (worker가 비용 수집 후 호출) */
export async function evaluateBudgets() {
  const monthKey = today().slice(0, 7);
  const statuses = await budgetStatuses();
  let raised = 0;
  for (const s of statuses) {
    const notified = (s.budget.notified as Record<string, number[]>) ?? {};
    const already = new Set(notified[monthKey] ?? []);
    const crossed = s.budget.thresholds.filter((t) => s.percent >= t && !already.has(t));
    if (crossed.length === 0) continue;
    const top = Math.max(...crossed);
    const scope = s.budget.project ? `프로젝트 "${s.budget.project.name}"` : s.budget.account ? `계정 "${s.budget.account.name}"` : "전체";
    const cur = baseCurrency();
    await raiseAlert({
      severity: top >= 100 ? "CRITICAL" : "WARNING",
      source: "budget",
      budgetId: s.budget.id,
      accountId: s.budget.accountId,
      title: `예산 ${top}% 도달: ${s.budget.name}`,
      message: `${scope} 이번 달 비용이 ${fmt(s.spent)} ${cur}로 예산 ${fmt(Number(s.budget.amount))} ${cur}의 ${s.percent.toFixed(1)}%입니다. (월말 예상 ${fmt(s.forecast)} ${cur})`,
      dedupeKey: `budget:${s.budget.id}:${monthKey}:${top}`,
    });
    raised++;
    await prisma.budget.update({
      where: { id: s.budget.id },
      // 지난달 기록은 정리하고 이번 달 것만 남긴다
      data: { notified: { [monthKey]: [...already, ...crossed].sort((a, b) => a - b) } },
    });
  }
  return raised;
}

function fmt(n: number) {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
