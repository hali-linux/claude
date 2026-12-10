import Link from "next/link";
import { requirePageUser } from "@/lib/page-context";
import { can } from "@/lib/access";
import { listProjects } from "@/server/projects";
import { baseCurrency } from "@/server/costs";
import { fmtMoney, fmtNumber } from "@/lib/format";
import { EmptyState, PageHeader } from "@/components/ui";
import { ProviderBadge } from "@/components/badges";
import { ProjectEditor, ProjectRowActions } from "./project-editor";
import type { ProviderKey } from "@/cloud/types";

export const metadata = { title: "프로젝트" };

export default async function ProjectsPage() {
  const user = await requirePageUser();
  const manage = can(user, "project:manage");
  const projects = await listProjects();
  const cur = baseCurrency();

  return (
    <>
      <PageHeader
        title="프로젝트"
        description="클라우드 계정을 서비스·조직 단위로 묶어 리소스와 비용을 함께 봅니다."
        actions={manage ? <ProjectEditor /> : undefined}
      />
      {projects.length === 0 ? (
        <div className="card">
          <EmptyState title="프로젝트가 없습니다" description="프로젝트를 만든 뒤 클라우드 계정 수정 화면에서 프로젝트를 지정하세요." />
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {projects.map((p) => (
            <div key={p.id} className="card flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate font-semibold text-ink">{p.name}</div>
                  {p.description && <p className="mt-0.5 line-clamp-2 text-sm text-ink-2">{p.description}</p>}
                </div>
                {manage && <ProjectRowActions project={{ id: p.id, name: p.name, description: p.description }} />}
              </div>
              <dl className="mt-4 grid grid-cols-3 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-ink-2">계정</dt>
                  <dd className="font-medium text-ink tabular">{fmtNumber(p.accounts.length)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-2">리소스</dt>
                  <dd>
                    <Link href={`/inventory?projectId=${p.id}`} className="font-medium text-brand-700 tabular hover:underline">
                      {fmtNumber(p.resourceCount)}
                    </Link>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-2">이번 달 비용</dt>
                  <dd>
                    <Link href={`/costs?projectId=${p.id}`} className="font-medium text-brand-700 tabular hover:underline">
                      {fmtMoney(p.monthCost, cur)}
                    </Link>
                  </dd>
                </div>
              </dl>
              {p.accounts.length > 0 && (
                <ul className="mt-4 flex flex-wrap gap-1.5 border-t border-grid pt-3">
                  {p.accounts.map((a) => (
                    <li key={a.id}>
                      <Link href={`/accounts/${a.id}`} className="inline-flex items-center gap-1.5 rounded-md bg-slate-50 px-2 py-1 text-xs text-ink hover:bg-slate-100">
                        <ProviderBadge provider={a.provider as ProviderKey} />
                        {a.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
