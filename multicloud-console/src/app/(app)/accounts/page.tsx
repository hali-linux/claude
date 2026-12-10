import Link from "next/link";
import { requirePageUser } from "@/lib/page-context";
import { can } from "@/lib/access";
import { prisma } from "@/lib/db";
import { fmtNumber, fmtRelative } from "@/lib/format";
import { EmptyState, PageHeader, Table } from "@/components/ui";
import { AccountStatusBadge, ProviderBadge } from "@/components/badges";
import { IconPlus } from "@/components/icons";
import { PROVIDER_LABEL } from "@/cloud/catalog";
import type { ProviderKey } from "@/cloud/types";

export const metadata = { title: "클라우드 계정" };

export default async function AccountsPage() {
  const user = await requirePageUser();
  const manage = can(user, "account:manage");
  const accounts = await prisma.cloudAccount.findMany({
    orderBy: [{ provider: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      provider: true,
      externalId: true,
      status: true,
      statusMessage: true,
      secretHint: true,
      config: true,
      lastInventoryAt: true,
      lastCostAt: true,
      collectInventory: true,
      collectCost: true,
      project: { select: { id: true, name: true } },
      _count: { select: { resources: { where: { deletedAt: null } } } },
    },
  });

  return (
    <>
      <PageHeader
        title="클라우드 계정"
        description="AWS 계정, Azure 구독, GCP 프로젝트를 등록하면 리소스와 비용을 주기적으로 수집합니다."
        actions={
          manage ? (
            <Link href="/accounts/new" className="btn-primary">
              <IconPlus className="size-4" />
              계정 등록
            </Link>
          ) : undefined
        }
      />
      {accounts.length === 0 ? (
        <div className="card">
          <EmptyState
            title="등록된 클라우드 계정이 없습니다"
            description={manage ? "읽기 전용 자격증명으로 첫 계정을 등록해보세요." : "관리자에게 계정 등록을 요청하세요."}
            action={
              manage ? (
                <Link href="/accounts/new" className="btn-primary">
                  계정 등록
                </Link>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="card overflow-hidden">
          <Table>
            <thead>
              <tr>
                <th className="th">이름</th>
                <th className="th">공급자 / 계정 ID</th>
                <th className="th">프로젝트</th>
                <th className="th">상태</th>
                <th className="th text-right">리소스</th>
                <th className="th">마지막 수집</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => {
                const demo = (a.config as { demo?: boolean } | null)?.demo === true;
                return (
                  <tr key={a.id} className="hover:bg-slate-50">
                    <td className="td">
                      <Link href={`/accounts/${a.id}`} className="font-medium text-brand-700 hover:underline">
                        {a.name}
                      </Link>
                      {demo && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-ink-2">데모</span>}
                      <div className="text-xs text-ink-2">{a.secretHint}</div>
                    </td>
                    <td className="td">
                      <div className="flex items-center gap-2">
                        <ProviderBadge provider={a.provider as ProviderKey} />
                      </div>
                      <div className="mt-0.5 font-mono text-xs text-ink-2" title={PROVIDER_LABEL[a.provider as ProviderKey]}>
                        {a.externalId}
                      </div>
                    </td>
                    <td className="td">{a.project ? a.project.name : <span className="text-ink-2">—</span>}</td>
                    <td className="td">
                      <AccountStatusBadge status={a.status} />
                      {a.statusMessage && a.status === "ERROR" && (
                        <div className="mt-1 max-w-xs truncate text-xs text-red-700" title={a.statusMessage}>
                          {a.statusMessage}
                        </div>
                      )}
                    </td>
                    <td className="td text-right tabular">{fmtNumber(a._count.resources)}</td>
                    <td className="td text-xs text-ink-2">
                      <div>인벤토리: {a.collectInventory ? (a.lastInventoryAt ? fmtRelative(a.lastInventoryAt) : "대기") : "끔"}</div>
                      <div>비용: {a.collectCost ? (a.lastCostAt ? fmtRelative(a.lastCostAt) : "대기") : "끔"}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </div>
      )}
    </>
  );
}
