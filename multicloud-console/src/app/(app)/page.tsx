import Link from "next/link";
import { requirePageUser } from "@/lib/page-context";
import { dashboardData } from "@/server/dashboard";
import { CATEGORY_LABEL, PROVIDER_COLOR, PROVIDER_LABEL } from "@/cloud/catalog";
import { fmtDateTime, fmtMoney, fmtMoneyCompact, fmtNumber, fmtRelative } from "@/lib/format";
import { Card, Delta, EmptyState, PageHeader, StatTile, Table } from "@/components/ui";
import { JobStatusBadge, ProviderBadge, SeverityBadge } from "@/components/badges";
import { RankBars, StackedBarChart, type Series } from "@/components/charts";
import type { ProviderKey } from "@/cloud/types";

export const metadata = { title: "대시보드" };

const PROVIDER_KEYS: ProviderKey[] = ["AWS", "AZURE", "GCP"];

export default async function DashboardPage() {
  await requirePageUser();
  const d = await dashboardData();
  const cur = d.currency;
  const totalAccounts = d.accountSummary.reduce((s, a) => s + a.total, 0);

  if (totalAccounts === 0) {
    return (
      <>
        <PageHeader title="대시보드" />
        <div className="card">
          <EmptyState
            title="아직 연결된 클라우드 계정이 없습니다"
            description="AWS·Azure·GCP 계정을 등록하면 리소스와 비용을 자동으로 수집합니다. 화면을 먼저 둘러보려면 서버에서 'sudo mcc-cli demo-seed'로 데모 데이터를 넣을 수 있습니다."
            action={
              <Link href="/accounts/new" className="btn-primary">
                클라우드 계정 등록
              </Link>
            }
          />
        </div>
      </>
    );
  }

  // 일별 비용(최근 30일) → 차트 데이터
  const series: Series[] = PROVIDER_KEYS.map((p) => ({ key: p, label: PROVIDER_LABEL[p], color: PROVIDER_COLOR[p] }));
  const values = d.cost.days.map((day) => {
    const row: Record<string, number> = {};
    for (const p of d.cost.daily.filter((x) => x.period === day)) row[p.group] = p.amount;
    return row;
  });
  const runningVm = d.vm.reduce((s, v) => s + v.running, 0);
  const totalVm = d.vm.reduce((s, v) => s + v.total, 0);
  const openAlerts = d.alerts.critical + d.alerts.warning + d.alerts.info;

  return (
    <>
      <PageHeader
        title="대시보드"
        description={`${d.ref} 기준 · 비용은 ${cur}로 환산한 값입니다`}
        actions={
          <Link href="/costs" className="btn-secondary">
            비용 분석
          </Link>
        }
      />

      {/* 핵심 지표 */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="card p-5 sm:col-span-2 xl:col-span-1">
          <div className="text-sm text-ink-2">이번 달 비용</div>
          <div className="mt-1.5 text-[34px] leading-tight font-semibold tracking-tight text-ink">{fmtMoney(d.cost.mtd, cur)}</div>
          <div className="mt-1 text-xs text-ink-2">
            <Delta current={d.cost.mtd} previous={d.cost.lastMonthToDate} label="지난달 같은 기간" />
          </div>
        </div>
        <StatTile label="월말 예상 비용" value={fmtMoney(d.cost.forecast, cur)} sub={`지난달 ${fmtMoney(d.cost.lastMonth, cur)}`} href="/budgets" />
        <StatTile
          label="리소스"
          value={fmtNumber(d.totalResources)}
          sub={`실행 중인 VM ${fmtNumber(runningVm)} / ${fmtNumber(totalVm)}`}
          href="/inventory"
        />
        <StatTile
          label="처리 대기 알림"
          value={fmtNumber(openAlerts)}
          sub={openAlerts ? `심각 ${d.alerts.critical} · 경고 ${d.alerts.warning}` : "모두 처리됨"}
          href="/alerts"
        />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card title="최근 30일 일별 비용 (공급자별)" className="xl:col-span-2">
          <StackedBarChart
            periods={d.cost.days}
            series={series}
            values={values}
            currency={cur}
            periodLabel="날짜"
            ariaLabel="최근 30일 공급자별 일별 비용 누적 막대 차트"
          />
        </Card>
        <Card title="이번 달 서비스별 비용 상위 8개">
          {d.cost.topServices.length ? (
            <RankBars items={d.cost.topServices.map((s) => ({ label: s.group, amount: s.amount }))} currency={cur} />
          ) : (
            <EmptyState title="이번 달 비용 데이터가 없습니다" description="비용 수집이 완료되면 표시됩니다." />
          )}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card title="공급자별 현황" bodyClassName="p-0">
          <Table>
            <thead className="border-b border-black/5">
              <tr>
                <th className="th">공급자</th>
                <th className="th text-right">계정</th>
                <th className="th text-right" title="실행 중 / 전체 VM">실행 VM</th>
                <th className="th text-right">이번 달</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/5">
              {PROVIDER_KEYS.map((p) => {
                const a = d.accountSummary.find((x) => x.provider === p)!;
                const vm = d.vm.find((x) => x.provider === p)!;
                const cost = d.cost.byProvider.find((x) => x.group === p)?.amount ?? 0;
                return (
                  <tr key={p}>
                    <td className="td">
                      <ProviderBadge provider={p} />
                    </td>
                    <td className="td text-right tabular">
                      {a.total}
                      {a.error > 0 && <span className="block text-xs text-red-700">오류 {a.error}</span>}
                    </td>
                    <td className="td text-right tabular">
                      {vm.running} / {vm.total}
                    </td>
                    <td className="td text-right tabular">{fmtMoneyCompact(cost, cur)}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>

        <Card title="유형별 리소스 수" bodyClassName="p-0">
          <Table>
            <thead className="border-b border-black/5">
              <tr>
                <th className="th">유형</th>
                {PROVIDER_KEYS.map((p) => (
                  <th key={p} className="th text-right">
                    {PROVIDER_LABEL[p]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-black/5">
              {d.resourceMatrix.map((row) => (
                <tr key={row.category}>
                  <td className="td">
                    <Link href={`/inventory?category=${row.category}`} className="hover:text-brand-600 hover:underline">
                      {CATEGORY_LABEL[row.category]}
                    </Link>
                  </td>
                  {PROVIDER_KEYS.map((p) => (
                    <td key={p} className="td text-right tabular">
                      {row.counts[p] ? (
                        <Link href={`/inventory?category=${row.category}&provider=${p}`} className="hover:text-brand-600 hover:underline">
                          {fmtNumber(row.counts[p])}
                        </Link>
                      ) : (
                        <span className="text-slate-300">0</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>

        <Card
          title="처리 대기 알림"
          actions={
            <Link href="/alerts" className="text-xs text-brand-600 hover:underline">
              전체 보기
            </Link>
          }
          bodyClassName="p-0"
        >
          {d.alerts.recent.length ? (
            <ul className="divide-y divide-black/5">
              {d.alerts.recent.map((a) => (
                <li key={a.id} className="px-5 py-3">
                  <div className="flex items-center gap-2">
                    <SeverityBadge severity={a.severity} />
                    <span className="text-xs text-ink-2">{fmtRelative(a.createdAt)}</span>
                  </div>
                  <div className="mt-1 text-sm font-medium text-ink">{a.title}</div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="처리할 알림이 없습니다" />
          )}
        </Card>
      </div>

      <Card
        title="최근 수집 작업"
        className="mt-4"
        actions={
          <Link href="/jobs" className="text-xs text-brand-600 hover:underline">
            전체 보기
          </Link>
        }
        bodyClassName="p-0"
      >
        <Table>
          <thead className="border-b border-black/5">
            <tr>
              <th className="th">계정</th>
              <th className="th">종류</th>
              <th className="th">상태</th>
              <th className="th">결과</th>
              <th className="th">시작</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/5">
            {d.recentJobs.map((j) => (
              <tr key={j.id}>
                <td className="td">
                  <span className="inline-flex items-center gap-2">
                    <ProviderBadge provider={j.account.provider} className="w-16" />
                    <Link href={`/accounts/${j.account.id}`} className="hover:text-brand-600 hover:underline">
                      {j.account.name}
                    </Link>
                  </span>
                </td>
                <td className="td">{j.type === "INVENTORY" ? "인벤토리" : "비용"}</td>
                <td className="td">
                  <JobStatusBadge status={j.status} />
                </td>
                <td className="td text-ink-2">
                  {/* td 자체의 max-width 는 auto 레이아웃 표에서 무시되므로 안쪽 요소에서 자른다 */}
                  <span className="block max-w-xs truncate" title={j.message ?? ""}>
                    {j.message ?? "-"}
                  </span>
                </td>
                <td className="td whitespace-nowrap text-ink-2 tabular">{fmtDateTime(j.startedAt ?? j.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
    </>
  );
}
