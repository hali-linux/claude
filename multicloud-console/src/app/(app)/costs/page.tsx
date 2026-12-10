import Form from "next/form";
import { requirePageUser } from "@/lib/page-context";
import { prisma } from "@/lib/db";
import { cleanParams, withParams } from "@/lib/query-string";
import { costQuerySchema } from "@/lib/cost-query";
import { costView } from "@/server/cost-view";
import { baseCurrency } from "@/server/costs";
import { OTHER_COLOR, PROVIDER_COLOR, PROVIDER_LABEL, PROVIDERS, SERIES_COLORS } from "@/cloud/catalog";
import { fmtMoney } from "@/lib/format";
import { Card, EmptyState, PageHeader, Table } from "@/components/ui";
import { StackedBarChart, type Series } from "@/components/charts";
import { AutoSubmitSelect } from "@/components/filters";
import { IconDownload } from "@/components/icons";
import { addDays } from "@/cloud/util";
import type { ProviderKey } from "@/cloud/types";

export const metadata = { title: "비용 분석" };

const GROUP_LABEL = { provider: "공급자", account: "클라우드 계정", project: "프로젝트", service: "서비스", region: "리전" } as const;
const MAX_SERIES = 7; // 7개 + 기타 (범주 색은 8개를 넘기지 않는다)

export default async function CostsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageUser();
  const raw = cleanParams(await searchParams);
  const q = costQuerySchema.parse(raw);
  const [view, accounts, projects] = await Promise.all([
    costView(q),
    prisma.cloudAccount.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.project.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const cur = baseCurrency();

  // 계열: 공급자는 고정 색, 그 외는 합계 상위 7개 + 기타
  const top = view.breakdown.slice(0, MAX_SERIES).map((b) => b.group);
  const hasOther = view.breakdown.length > MAX_SERIES;
  const series: Series[] =
    view.groupBy === "provider"
      ? (["AWS", "AZURE", "GCP"] as ProviderKey[]).filter((p) => top.includes(p)).map((p) => ({ key: p, label: PROVIDER_LABEL[p], color: PROVIDER_COLOR[p] }))
      : [
          ...top.map((g, i) => ({ key: g, label: g, color: SERIES_COLORS[i]! })),
          ...(hasOther ? [{ key: "__other", label: `기타 ${view.breakdown.length - MAX_SERIES}개`, color: OTHER_COLOR }] : []),
        ];

  // 기간 목록 (데이터가 없는 날도 0으로 채움)
  const periods: string[] = [];
  if (view.granularity === "day") {
    for (let d = view.filter.start; d < view.filter.end; d = addDays(d, 1)) periods.push(d);
  } else {
    for (let d = view.filter.start.slice(0, 7); d <= view.endInclusive.slice(0, 7); ) {
      periods.push(d);
      const [y, m] = d.split("-").map(Number) as [number, number];
      d = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
    }
  }
  const index = new Map(periods.map((p, i) => [p, i]));
  const values: Record<string, number>[] = periods.map(() => ({}));
  const topSet = new Set(top);
  for (const pt of view.series) {
    const i = index.get(pt.period);
    if (i === undefined) continue;
    const key = topSet.has(pt.group) ? pt.group : "__other";
    values[i]![key] = (values[i]![key] ?? 0) + pt.amount;
  }

  const days = Math.round((Date.parse(view.filter.end) - Date.parse(view.filter.start)) / 86_400_000);
  const avgDaily = days > 0 ? view.total / days : 0;
  const preset = view.preset;

  return (
    <>
      <PageHeader
        title="비용 분석"
        description={`${view.filter.start} ~ ${view.endInclusive} · 모든 금액은 ${cur} 환산 기준`}
        actions={
          <a href={withParams("/api/costs/export", raw)} className="btn-secondary">
            <IconDownload className="size-4" />
            CSV 내보내기
          </a>
        }
      />

      {/* 필터: 기간 → 그룹 → 범위 순서로 한 줄 */}
      <Form action="/costs" className="card mb-4 flex flex-wrap items-end gap-3 p-4">
        <div>
          <label className="label" htmlFor="preset">
            기간
          </label>
          <AutoSubmitSelect id="preset" name="preset" defaultValue={preset} className="input w-40">
            <option value="this_month">이번 달</option>
            <option value="last_month">지난달</option>
            <option value="last_30">최근 30일</option>
            <option value="last_90">최근 90일</option>
            <option value="last_6m">최근 6개월</option>
            <option value="custom">직접 지정</option>
          </AutoSubmitSelect>
        </div>
        {preset === "custom" && (
          <>
            <div>
              <label className="label" htmlFor="start">
                시작일
              </label>
              <input id="start" type="date" name="start" defaultValue={view.filter.start} className="input w-40" />
            </div>
            <div>
              <label className="label" htmlFor="end">
                종료일
              </label>
              <input id="end" type="date" name="end" defaultValue={view.endInclusive} className="input w-40" />
            </div>
          </>
        )}
        <div>
          <label className="label" htmlFor="groupBy">
            그룹 기준
          </label>
          <AutoSubmitSelect id="groupBy" name="groupBy" defaultValue={view.groupBy} className="input w-36">
            {Object.entries(GROUP_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </AutoSubmitSelect>
        </div>
        <div>
          <label className="label" htmlFor="granularity">
            단위
          </label>
          <AutoSubmitSelect id="granularity" name="granularity" defaultValue={view.granularity} className="input w-28">
            <option value="day">일별</option>
            <option value="month">월별</option>
          </AutoSubmitSelect>
        </div>
        <div>
          <label className="label" htmlFor="provider">
            공급자
          </label>
          <AutoSubmitSelect id="provider" name="provider" defaultValue={q.provider ?? ""} className="input w-32">
            <option value="">전체</option>
            {PROVIDERS.map((p) => (
              <option key={p.key} value={p.key}>
                {p.short}
              </option>
            ))}
          </AutoSubmitSelect>
        </div>
        <div>
          <label className="label" htmlFor="projectId">
            프로젝트
          </label>
          <AutoSubmitSelect id="projectId" name="projectId" defaultValue={q.projectId ?? ""} className="input w-44">
            <option value="">전체</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </AutoSubmitSelect>
        </div>
        <div>
          <label className="label" htmlFor="accountId">
            계정
          </label>
          <AutoSubmitSelect id="accountId" name="accountId" defaultValue={q.accountId ?? ""} className="input w-48">
            <option value="">전체</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </AutoSubmitSelect>
        </div>
        <button type="submit" className="btn-primary">
          적용
        </button>
      </Form>

      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <div className="card p-5">
          <div className="text-sm text-ink-2">기간 합계</div>
          <div className="mt-1.5 text-[34px] leading-tight font-semibold tracking-tight text-ink">{fmtMoney(view.total, cur)}</div>
        </div>
        <div className="card p-5">
          <div className="text-sm text-ink-2">일평균</div>
          <div className="mt-1.5 text-2xl font-semibold tracking-tight text-ink">{fmtMoney(avgDaily, cur)}</div>
          <div className="mt-1 text-xs text-ink-2">{days}일 기준</div>
        </div>
        <div className="card p-5">
          <div className="text-sm text-ink-2">최대 비용 {GROUP_LABEL[view.groupBy]}</div>
          <div className="mt-1.5 truncate text-2xl font-semibold tracking-tight text-ink" title={view.breakdown[0]?.group}>
            {view.breakdown[0] ? (view.groupBy === "provider" ? PROVIDER_LABEL[view.breakdown[0].group as ProviderKey] : view.breakdown[0].group) : "-"}
          </div>
          {view.breakdown[0] && <div className="mt-1 text-xs text-ink-2">{fmtMoney(view.breakdown[0].amount, cur)}</div>}
        </div>
      </div>

      <Card title={`${view.granularity === "day" ? "일별" : "월별"} 비용 · ${GROUP_LABEL[view.groupBy]}별`}>
        {view.total === 0 ? (
          <EmptyState title="이 기간의 비용 데이터가 없습니다" description="비용 수집이 아직 끝나지 않았거나, 선택한 조건에 해당하는 비용이 없습니다." />
        ) : (
          <StackedBarChart
            periods={periods}
            series={series}
            values={values}
            currency={cur}
            height={300}
            periodLabel={view.granularity === "day" ? "날짜" : "월"}
            ariaLabel={`${GROUP_LABEL[view.groupBy]}별 ${view.granularity === "day" ? "일별" : "월별"} 비용 누적 막대 차트`}
          />
        )}
      </Card>

      <Card title={`${GROUP_LABEL[view.groupBy]}별 합계`} className="mt-4" bodyClassName="p-0">
        <Table>
          <thead className="border-b border-black/5 bg-slate-50/60">
            <tr>
              <th className="th w-10">#</th>
              <th className="th">{GROUP_LABEL[view.groupBy]}</th>
              <th className="th text-right">금액 ({cur})</th>
              <th className="th w-1/3">비중</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/5">
            {view.breakdown.map((b, i) => {
              const share = view.total > 0 ? (b.amount / view.total) * 100 : 0;
              const color =
                view.groupBy === "provider" ? PROVIDER_COLOR[b.group as ProviderKey] : i < MAX_SERIES ? SERIES_COLORS[i]! : OTHER_COLOR;
              return (
                <tr key={b.group}>
                  <td className="td text-ink-2 tabular">{i + 1}</td>
                  <td className="td">
                    <span className="inline-flex items-center gap-2">
                      <span className="inline-block size-2.5 rounded-[3px]" style={{ backgroundColor: color }} aria-hidden="true" />
                      {view.groupBy === "provider" ? PROVIDER_LABEL[b.group as ProviderKey] : b.group}
                    </span>
                  </td>
                  <td className="td text-right font-medium tabular">{fmtMoney(b.amount, cur)}</td>
                  <td className="td">
                    <div className="flex items-center gap-2">
                      <div className="h-2 flex-1">
                        <div className="h-2 rounded-r-[4px] bg-slate-400" style={{ width: `${Math.max(0.5, share)}%` }} />
                      </div>
                      <span className="w-12 text-right text-xs text-ink-2 tabular">{share.toFixed(1)}%</span>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Card>
    </>
  );
}
