import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageUser } from "@/lib/page-context";
import { can } from "@/lib/access";
import { prisma } from "@/lib/db";
import { resourceTypeLabel, supportsActions } from "@/cloud/catalog";
import { fmtDateTime } from "@/lib/format";
import { Card, PageHeader } from "@/components/ui";
import { AccountStatusBadge, ProviderBadge, StateBadge } from "@/components/badges";
import { ResourceActions } from "./resource-actions";

export const metadata = { title: "리소스 상세" };

export default async function ResourcePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const r = await prisma.resource.findUnique({
    where: { id },
    include: { account: { select: { id: true, name: true, provider: true, externalId: true, status: true, config: true, project: { select: { id: true, name: true } } } } },
  });
  if (!r) notFound();
  const tags = Object.entries((r.tags ?? {}) as Record<string, string>);
  const isDemo = (r.account.config as { demo?: boolean } | null)?.demo === true;
  const actionable = supportsActions(r.resourceType) && can(user, "resource:action") && !r.deletedAt && r.account.status !== "DISABLED" && !isDemo;

  const fields: [string, React.ReactNode][] = [
    ["유형", resourceTypeLabel(r.resourceType)],
    ["상태", r.deletedAt ? <StateBadge state="terminated" /> : <StateBadge state={r.state} />],
    ["공급자", <ProviderBadge key="p" provider={r.provider} />],
    [
      "클라우드 계정",
      <span key="a" className="inline-flex items-center gap-2">
        <Link href={`/accounts/${r.account.id}`} className="text-brand-600 hover:underline">
          {r.account.name}
        </Link>
        <span className="text-xs text-ink-2">{r.account.externalId}</span>
        <AccountStatusBadge status={r.account.status} />
      </span>,
    ],
    ["프로젝트", r.account.project?.name ?? "-"],
    ["리전 / 영역", [r.region || "-", r.zone].filter(Boolean).join(" / ")],
    ["사양", r.instanceType ?? "-"],
    ["사설 IP", r.privateIp ? <span className="font-mono">{r.privateIp}</span> : "-"],
    ["공인 IP", r.publicIp ? <span className="font-mono">{r.publicIp}</span> : "-"],
    ["생성일", fmtDateTime(r.launchedAt)],
    ["처음 발견", fmtDateTime(r.firstSeenAt)],
    ["마지막 확인", fmtDateTime(r.lastSeenAt)],
    ...(r.deletedAt ? ([["삭제 감지", fmtDateTime(r.deletedAt)]] as [string, React.ReactNode][]) : []),
  ];

  return (
    <>
      <div className="mb-2 text-sm">
        <Link href="/inventory" className="text-ink-2 hover:text-brand-600">
          ← 인벤토리
        </Link>
      </div>
      <PageHeader
        title={r.name}
        description={<span className="font-mono text-xs break-all">{r.resourceId}</span>}
        actions={actionable ? <ResourceActions id={r.id} name={r.name} provider={r.provider} state={r.state} /> : undefined}
      />
      {r.deletedAt && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          최근 수집에서 이 리소스가 발견되지 않아 삭제된 것으로 표시했습니다. 보관 기간이 지나면 목록에서 정리됩니다.
        </div>
      )}
      {isDemo && supportsActions(r.resourceType) && (
        <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-ink-2">데모 리소스는 시작/중지할 수 없습니다.</div>
      )}
      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="기본 정보" className="xl:col-span-2" bodyClassName="p-0">
          <dl className="divide-y divide-black/5">
            {fields.map(([k, v]) => (
              <div key={k} className="grid grid-cols-3 gap-4 px-5 py-2.5 text-sm">
                <dt className="text-ink-2">{k}</dt>
                <dd className="col-span-2 text-ink">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card title={`태그 (${tags.length})`} bodyClassName="p-0">
          {tags.length ? (
            <ul className="divide-y divide-black/5">
              {tags.map(([k, v]) => (
                <li key={k} className="flex gap-3 px-5 py-2 text-sm">
                  <Link href={`/inventory?tag=${encodeURIComponent(`${k}=${v}`)}`} className="w-2/5 shrink-0 truncate font-medium text-ink hover:text-brand-600" title={k}>
                    {k}
                  </Link>
                  <span className="truncate text-ink-2" title={v}>
                    {v || "(빈 값)"}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-5 py-6 text-sm text-ink-2">태그가 없습니다.</p>
          )}
        </Card>
      </div>
      <Card title="원본 데이터 (공급자 API 응답)" className="mt-4">
        <p className="mb-3 text-xs text-ink-2">환경변수·인증서·비밀번호처럼 비밀이 담길 수 있는 필드는 수집 시 제거됩니다.</p>
        <pre className="max-h-[32rem] overflow-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">{JSON.stringify(r.data, null, 2)}</pre>
      </Card>
    </>
  );
}
