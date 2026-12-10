import { requirePageUser } from "@/lib/page-context";
import { can } from "@/lib/access";
import { prisma } from "@/lib/db";
import { budgetStatuses } from "@/server/budgets";
import { baseCurrency } from "@/server/costs";
import { fmtMoney } from "@/lib/format";
import { EmptyState, PageHeader } from "@/components/ui";
import { Meter } from "@/components/meter";
import { BudgetEditor, BudgetRowActions } from "./budget-editor";

export const metadata = { title: "예산" };

export default async function BudgetsPage() {
  const user = await requirePageUser();
  const manage = can(user, "budget:manage");
  const [statuses, projects, accounts] = await Promise.all([
    budgetStatuses(),
    prisma.project.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.cloudAccount.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const cur = baseCurrency();

  return (
    <>
      <PageHeader
        title="예산"
        description={`이번 달 비용을 월 예산과 비교합니다. 임계치를 넘으면 알림이 생성됩니다. (${cur} 기준)`}
        actions={manage ? <BudgetEditor projects={projects} accounts={accounts} currency={cur} /> : undefined}
      />
      {statuses.length === 0 ? (
        <div className="card">
          <EmptyState title="등록된 예산이 없습니다" description="전체, 프로젝트, 클라우드 계정 단위로 월 예산을 정하고 초과 알림을 받을 수 있습니다." />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {statuses.map((s) => {
            const b = s.budget;
            const scope = b.project ? `프로젝트 · ${b.project.name}` : b.account ? `계정 · ${b.account.name}` : "전체";
            return (
              <div key={b.id} className="card p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-ink">{b.name}</div>
                    <div className="mt-0.5 text-xs text-ink-2">{scope}</div>
                  </div>
                  {manage && (
                    <BudgetRowActions
                      budget={{
                        id: b.id,
                        name: b.name,
                        scope: b.projectId ? "PROJECT" : b.accountId ? "ACCOUNT" : "ALL",
                        projectId: b.projectId,
                        accountId: b.accountId,
                        amount: Number(b.amount),
                        thresholds: b.thresholds,
                      }}
                      projects={projects}
                      accounts={accounts}
                      currency={cur}
                    />
                  )}
                </div>
                <div className="mt-4 flex items-baseline justify-between gap-3">
                  <div>
                    <span className="text-2xl font-semibold text-ink">{fmtMoney(s.spent, cur)}</span>
                    <span className="ml-1 text-sm text-ink-2">/ {fmtMoney(Number(b.amount), cur)}</span>
                  </div>
                  <div className="text-right text-xs text-ink-2">
                    월말 예상
                    <div className="text-sm font-medium text-ink">{fmtMoney(s.forecast, cur)}</div>
                  </div>
                </div>
                <div className="mt-3">
                  <Meter percent={s.percent} forecastPercent={s.forecastPercent} label={`${b.name} 예산 사용률`} />
                </div>
                <div className="mt-3 text-xs text-ink-2">알림 임계치: {b.thresholds.map((t) => `${t}%`).join(", ")}</div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
