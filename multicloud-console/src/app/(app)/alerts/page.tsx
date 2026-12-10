import Link from "next/link";
import { requirePageUser } from "@/lib/page-context";
import { can } from "@/lib/access";
import { prisma } from "@/lib/db";
import { fmtDateTime, fmtRelative } from "@/lib/format";
import { EmptyState, PageHeader } from "@/components/ui";
import { AlertStatusBadge, ProviderBadge, SeverityBadge } from "@/components/badges";
import { AlertActions } from "./alert-actions";
import type { ProviderKey } from "@/cloud/types";

export const metadata = { title: "알림" };

const TABS = [
  { key: "ACTIVE", label: "처리 필요" },
  { key: "OPEN", label: "신규" },
  { key: "ACKNOWLEDGED", label: "확인됨" },
  { key: "RESOLVED", label: "해결됨" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

const SOURCE_LABEL: Record<string, string> = { budget: "예산", collector: "수집", account: "계정" };

export default async function AlertsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const user = await requirePageUser();
  const sp = await searchParams;
  const tab: TabKey = TABS.some((t) => t.key === sp.status) ? (sp.status as TabKey) : "ACTIVE";
  const manage = can(user, "alert:manage");

  const where = tab === "ACTIVE" ? { status: { in: ["OPEN" as const, "ACKNOWLEDGED" as const] } } : { status: tab };
  const [alerts, counts] = await Promise.all([
    prisma.alert.findMany({
      where,
      orderBy: [{ createdAt: "desc" }],
      take: 200,
      include: { account: { select: { id: true, name: true, provider: true } } },
    }),
    prisma.alert.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const count = (s: string) => counts.find((c) => c.status === s)?._count._all ?? 0;
  const tabCount: Record<TabKey, number> = {
    ACTIVE: count("OPEN") + count("ACKNOWLEDGED"),
    OPEN: count("OPEN"),
    ACKNOWLEDGED: count("ACKNOWLEDGED"),
    RESOLVED: count("RESOLVED"),
  };

  return (
    <>
      <PageHeader title="알림" description="예산 초과, 수집 실패, 자격증명 오류 등 확인이 필요한 이벤트입니다." />
      <nav className="mb-4 flex gap-1 border-b border-grid" aria-label="알림 상태">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.key === "ACTIVE" ? "/alerts" : `/alerts?status=${t.key}`}
            aria-current={tab === t.key ? "page" : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
              tab === t.key ? "border-brand-600 text-brand-700" : "border-transparent text-ink-2 hover:text-ink"
            }`}
          >
            {t.label}
            <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-xs text-ink-2 tabular">{tabCount[t.key]}</span>
          </Link>
        ))}
      </nav>
      {alerts.length === 0 ? (
        <div className="card">
          <EmptyState title={tab === "RESOLVED" ? "해결된 알림이 없습니다" : "처리할 알림이 없습니다"} />
        </div>
      ) : (
        <ul className="space-y-3">
          {alerts.map((a) => (
            <li key={a.id} className="card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <SeverityBadge severity={a.severity} />
                    <AlertStatusBadge status={a.status} />
                    <span className="text-xs text-ink-2">{SOURCE_LABEL[a.source] ?? a.source}</span>
                  </div>
                  <div className="mt-2 font-medium text-ink">{a.title}</div>
                  <p className="mt-1 text-sm whitespace-pre-line text-ink-2">{a.message}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-2">
                    <time dateTime={a.createdAt.toISOString()} title={fmtDateTime(a.createdAt)}>
                      {fmtRelative(a.createdAt)}
                    </time>
                    {a.account && (
                      <Link href={`/accounts/${a.account.id}`} className="inline-flex items-center gap-1 hover:underline">
                        <ProviderBadge provider={a.account.provider as ProviderKey} />
                        {a.account.name}
                      </Link>
                    )}
                    {a.acknowledgedBy && <span>확인: {a.acknowledgedBy}</span>}
                    {a.resolvedAt && <span>해결: {fmtDateTime(a.resolvedAt)}</span>}
                  </div>
                </div>
                {manage && a.status !== "RESOLVED" && <AlertActions id={a.id} status={a.status} />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
