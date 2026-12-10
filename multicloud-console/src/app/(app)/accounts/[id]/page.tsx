import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageUser } from "@/lib/page-context";
import { can } from "@/lib/access";
import { prisma } from "@/lib/db";
import { baseCurrency, costTotal, monthRange, today } from "@/server/costs";
import { CATEGORY_LABEL, resourceTypeLabel } from "@/cloud/catalog";
import { fmtDateTime, fmtDuration, fmtMoney, fmtNumber, fmtRelative } from "@/lib/format";
import { Card, EmptyState, PageHeader, StatTile, Table } from "@/components/ui";
import { AccountStatusBadge, JobStatusBadge, ProviderBadge } from "@/components/badges";
import { AccountActions } from "./account-actions";
import type { ProviderKey, ResourceCategoryKey } from "@/cloud/types";

export const metadata = { title: "클라우드 계정" };

const JOB_TYPE_LABEL: Record<string, string> = { INVENTORY: "인벤토리", COST: "비용" };
const TRIGGER_LABEL: Record<string, string> = { MANUAL: "수동", SCHEDULE: "예약", SYSTEM: "시스템" };

export default async function AccountPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const account = await prisma.cloudAccount.findUnique({
    where: { id },
    include: { project: { select: { id: true, name: true } } },
  });
  if (!account) notFound();
  const ref = today();
  const [jobs, byType, mtd, lastMonth] = await Promise.all([
    prisma.collectionJob.findMany({
      where: { accountId: id },
      orderBy: { createdAt: "desc" },
      take: 15,
      include: { requestedBy: { select: { email: true } } },
    }),
    prisma.resource.groupBy({ by: ["resourceType", "category"], where: { accountId: id, deletedAt: null }, _count: { _all: true } }),
    costTotal({ ...monthRange(ref), accountId: id }),
    costTotal({ ...monthRange(ref, -1), accountId: id }),
  ]);
  const cur = baseCurrency();
  const cfg = (account.config ?? {}) as Record<string, unknown>;
  const demo = cfg.demo === true;
  const totalResources = byType.reduce((s, r) => s + r._count._all, 0);
  const provider = account.provider as ProviderKey;

  const info: [string, React.ReactNode][] = [
    ["공급자", <ProviderBadge key="p" provider={provider} />],
    [provider === "AWS" ? "AWS 계정 ID" : provider === "AZURE" ? "구독 ID" : "프로젝트 ID", <span key="e" className="font-mono">{account.externalId}</span>],
    ["프로젝트", account.project ? <Link key="pr" href={`/inventory?projectId=${account.project.id}`} className="text-brand-600 hover:underline">{account.project.name}</Link> : "-"],
    ["자격증명", account.secretHint ?? "-"],
    ...(provider === "AWS"
      ? ([
          ["Role ARN", cfg.roleArn ? <span key="r" className="font-mono text-xs break-all">{String(cfg.roleArn)}</span> : "-"],
          ["수집 리전", account.regions.length ? account.regions.join(", ") : "사용 설정된 모든 리전"],
        ] as [string, React.ReactNode][])
      : []),
    ...(provider === "AZURE"
      ? ([
          ["테넌트 ID", <span key="t" className="font-mono text-xs">{String(cfg.tenantId ?? "-")}</span>],
          ["클라이언트 ID", <span key="c" className="font-mono text-xs">{String(cfg.clientId ?? "-")}</span>],
        ] as [string, React.ReactNode][])
      : []),
    ...(provider === "GCP"
      ? ([
          ["서비스 계정", String(cfg.clientEmail ?? "-")],
          ["결제 내보내기 테이블", cfg.billingTable ? <span key="b" className="font-mono text-xs break-all">{String(cfg.billingTable)}</span> : "설정 안 함 (비용 미수집)"],
        ] as [string, React.ReactNode][])
      : []),
    [
      "인벤토리 수집",
      account.collectInventory
        ? `${account.inventoryIntervalMin}분마다 · 마지막 ${fmtRelative(account.lastInventoryAt)}${account.nextInventoryAt ? ` · 다음 ${fmtDateTime(account.nextInventoryAt)}` : ""}`
        : "끔",
    ],
    ["비용 수집", account.collectCost ? `마지막 ${fmtRelative(account.lastCostAt)}${account.nextCostAt ? ` · 다음 ${fmtDateTime(account.nextCostAt)}` : ""}` : "끔"],
    ["마지막 연결 테스트", fmtDateTime(account.lastVerifiedAt)],
    ["등록일", fmtDateTime(account.createdAt)],
  ];

  return (
    <>
      <div className="mb-2 text-sm">
        <Link href="/accounts" className="text-ink-2 hover:text-brand-600">
          ← 클라우드 계정
        </Link>
      </div>
      <PageHeader
        title={account.name}
        description={
          <span className="inline-flex items-center gap-2">
            <AccountStatusBadge status={account.status} />
            {demo && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">데모</span>}
            {account.statusMessage && <span className="text-xs">{account.statusMessage}</span>}
          </span>
        }
        actions={
          <AccountActions
            id={account.id}
            name={account.name}
            disabled={account.status === "DISABLED"}
            demo={demo}
            canCollect={can(user, "collect")}
            canManage={can(user, "account:manage")}
          />
        }
      />
      {account.status === "ERROR" && account.statusMessage && (
        <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <div className="font-medium">연결 또는 수집 오류</div>
          <div className="mt-1 break-words">{account.statusMessage}</div>
        </div>
      )}
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <StatTile label="리소스" value={fmtNumber(totalResources)} href={`/inventory?accountId=${account.id}`} sub="삭제된 리소스 제외" />
        <StatTile label="이번 달 비용" value={fmtMoney(mtd, cur)} href={`/costs?accountId=${account.id}`} sub={`${ref.slice(0, 7)} 누적`} />
        <StatTile label="지난달 비용" value={fmtMoney(lastMonth, cur)} />
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="계정 정보" className="xl:col-span-2" bodyClassName="p-0">
          <dl className="divide-y divide-black/5">
            {info.map(([k, v]) => (
              <div key={k} className="grid grid-cols-3 gap-4 px-5 py-2.5 text-sm">
                <dt className="text-ink-2">{k}</dt>
                <dd className="col-span-2 text-ink">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card title="리소스 유형" bodyClassName="p-0">
          {byType.length === 0 ? (
            <EmptyState title="수집된 리소스가 없습니다" />
          ) : (
            <ul className="divide-y divide-black/5 text-sm">
              {byType
                .sort((a, b) => b._count._all - a._count._all)
                .map((r) => (
                  <li key={r.resourceType}>
                    <Link
                      href={`/inventory?accountId=${account.id}&type=${encodeURIComponent(r.resourceType)}`}
                      className="flex items-center justify-between gap-3 px-5 py-2.5 hover:bg-slate-50"
                    >
                      <span>
                        {resourceTypeLabel(r.resourceType)}
                        <span className="ml-1.5 text-xs text-ink-2">{CATEGORY_LABEL[r.category as ResourceCategoryKey]}</span>
                      </span>
                      <span className="tabular text-ink">{fmtNumber(r._count._all)}</span>
                    </Link>
                  </li>
                ))}
            </ul>
          )}
        </Card>
      </div>
      <Card title="최근 수집 작업" className="mt-4" bodyClassName="p-0" actions={<Link href={`/jobs?accountId=${account.id}`} className="text-sm text-brand-600 hover:underline">전체 보기</Link>}>
        {jobs.length === 0 ? (
          <EmptyState title="수집 작업 이력이 없습니다" />
        ) : (
          <Table>
            <thead>
              <tr>
                <th className="th">유형</th>
                <th className="th">상태</th>
                <th className="th">요청</th>
                <th className="th">시작</th>
                <th className="th">소요</th>
                <th className="th">결과</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <td className="td">{JOB_TYPE_LABEL[j.type] ?? j.type}</td>
                  <td className="td">
                    <JobStatusBadge status={j.status} />
                  </td>
                  <td className="td text-xs text-ink-2">
                    {TRIGGER_LABEL[j.trigger] ?? j.trigger}
                    {j.requestedBy && <div>{j.requestedBy.email}</div>}
                  </td>
                  <td className="td text-xs">{fmtDateTime(j.startedAt ?? j.createdAt)}</td>
                  <td className="td text-xs tabular">{fmtDuration(j.startedAt, j.finishedAt)}</td>
                  <td className="td max-w-md text-xs text-ink-2">
                    <span className="line-clamp-2" title={j.message ?? undefined}>
                      {j.message ?? "-"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
