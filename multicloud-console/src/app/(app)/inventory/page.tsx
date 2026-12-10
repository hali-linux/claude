import Form from "next/form";
import Link from "next/link";
import { requirePageUser } from "@/lib/page-context";
import { prisma } from "@/lib/db";
import { cleanParams, withParams } from "@/lib/query-string";
import { listResources, resourceFacets, resourceQuerySchema } from "@/server/resources";
import { CATEGORIES, CATEGORY_LABEL, PROVIDERS, resourceTypeLabel, stateLabel } from "@/cloud/catalog";
import { fmtNumber, fmtRelative } from "@/lib/format";
import { EmptyState, PageHeader, Pagination, Table } from "@/components/ui";
import { ProviderBadge, StateBadge } from "@/components/badges";
import { AutoSubmitCheckbox, AutoSubmitSelect } from "@/components/filters";
import { IconDownload } from "@/components/icons";

export const metadata = { title: "인벤토리" };

export default async function InventoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageUser();
  const raw = cleanParams(await searchParams);
  const q = resourceQuerySchema.parse(raw);
  const [result, facets, accounts, projects] = await Promise.all([
    listResources(q),
    resourceFacets(),
    prisma.cloudAccount.findMany({ select: { id: true, name: true, provider: true }, orderBy: { name: "asc" } }),
    prisma.project.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const types = facets.types.filter((t) => (!q.provider || t.value.startsWith(q.provider.toLowerCase())));
  const filtered = Object.keys(raw).some((k) => !["page", "sort", "size"].includes(k));

  return (
    <>
      <PageHeader
        title="인벤토리"
        description="모든 클라우드 계정에서 수집한 리소스를 한 곳에서 검색합니다."
        actions={
          <a href={withParams("/api/resources/export", raw, { page: undefined })} className="btn-secondary">
            <IconDownload className="size-4" />
            CSV 내보내기
          </a>
        }
      />

      {/* 필터: 차트/표 위 한 줄 */}
      <Form action="/inventory" className="card mb-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8">
        <div className="sm:col-span-2 lg:col-span-2 xl:col-span-2">
          <label htmlFor="q" className="sr-only">
            검색
          </label>
          <input id="q" name="q" defaultValue={q.q} placeholder="이름, ID, IP, 사양 검색" className="input" />
        </div>
        <AutoSubmitSelect name="provider" defaultValue={q.provider ?? ""} className="input" aria-label="공급자">
          <option value="">모든 공급자</option>
          {PROVIDERS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.short}
            </option>
          ))}
        </AutoSubmitSelect>
        <AutoSubmitSelect name="category" defaultValue={q.category ?? ""} className="input" aria-label="분류">
          <option value="">모든 분류</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABEL[c]}
            </option>
          ))}
        </AutoSubmitSelect>
        <AutoSubmitSelect name="type" defaultValue={q.type ?? ""} className="input" aria-label="리소스 유형">
          <option value="">모든 유형</option>
          {types.map((t) => (
            <option key={t.value} value={t.value}>
              {resourceTypeLabel(t.value)} ({t.count})
            </option>
          ))}
        </AutoSubmitSelect>
        <AutoSubmitSelect name="accountId" defaultValue={q.accountId ?? ""} className="input" aria-label="계정">
          <option value="">모든 계정</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </AutoSubmitSelect>
        <AutoSubmitSelect name="projectId" defaultValue={q.projectId ?? ""} className="input" aria-label="프로젝트">
          <option value="">모든 프로젝트</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </AutoSubmitSelect>
        <AutoSubmitSelect name="region" defaultValue={q.region ?? ""} className="input" aria-label="리전">
          <option value="">모든 리전</option>
          {facets.regions.map((r) => (
            <option key={r.value} value={r.value}>
              {r.value} ({r.count})
            </option>
          ))}
        </AutoSubmitSelect>
        <AutoSubmitSelect name="state" defaultValue={q.state ?? ""} className="input" aria-label="상태">
          <option value="">모든 상태</option>
          {facets.states.map((s) => (
            <option key={s.value} value={s.value}>
              {stateLabel(s.value)} ({s.count})
            </option>
          ))}
        </AutoSubmitSelect>
        <input name="tag" defaultValue={q.tag} placeholder="태그 (env=prod)" className="input" aria-label="태그" />
        <AutoSubmitSelect name="sort" defaultValue={q.sort ?? ""} className="input" aria-label="정렬">
          <option value="">유형순</option>
          <option value="name">이름순</option>
          <option value="region">리전순</option>
          <option value="state">상태순</option>
          <option value="launched">최근 생성순</option>
          <option value="lastSeen">최근 확인순</option>
        </AutoSubmitSelect>
        <label className="flex items-center gap-2 text-sm text-ink-2">
          <AutoSubmitCheckbox name="deleted" value="1" defaultChecked={q.deleted === "1"} className="size-4" />
          삭제된 리소스
        </label>
        <div className="flex gap-2">
          <button type="submit" className="btn-primary flex-1">
            검색
          </button>
          {filtered && (
            <Link href="/inventory" className="btn-ghost">
              초기화
            </Link>
          )}
        </div>
      </Form>

      <div className="card">
        <div className="flex items-center justify-between border-b border-black/5 px-5 py-3 text-sm text-ink-2">
          <span>
            총 <strong className="font-semibold text-ink tabular">{fmtNumber(result.total)}</strong>개
          </span>
          <span className="tabular">
            {result.page} / {result.pages} 페이지
          </span>
        </div>
        {result.items.length === 0 ? (
          <EmptyState
            title={filtered ? "조건에 맞는 리소스가 없습니다" : "수집된 리소스가 없습니다"}
            description={filtered ? "검색 조건을 바꿔보세요." : "클라우드 계정을 등록하고 수집이 끝나면 여기에 표시됩니다."}
          />
        ) : (
          <Table>
            <thead className="border-b border-black/5 bg-slate-50/60">
              <tr>
                <th className="th">이름</th>
                <th className="th">유형</th>
                <th className="th">공급자 · 계정</th>
                <th className="th">리전</th>
                <th className="th">상태</th>
                <th className="th">사양</th>
                <th className="th">IP</th>
                <th className="th">마지막 확인</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/5">
              {result.items.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/70">
                  <td className="td max-w-xs">
                    <Link href={`/inventory/${r.id}`} className="block truncate font-medium text-ink hover:text-brand-600 hover:underline" title={r.name}>
                      {r.name}
                    </Link>
                    {r.account.project && <div className="truncate text-xs text-ink-2">{r.account.project.name}</div>}
                  </td>
                  <td className="td whitespace-nowrap">{resourceTypeLabel(r.resourceType)}</td>
                  <td className="td">
                    <div className="flex flex-col">
                      <ProviderBadge provider={r.provider} />
                      <span className="truncate text-xs text-ink-2">{r.account.name}</span>
                    </div>
                  </td>
                  <td className="td whitespace-nowrap">
                    {r.region || "-"}
                    {r.zone && <div className="text-xs text-ink-2">{r.zone}</div>}
                  </td>
                  <td className="td">{r.deletedAt ? <StateBadge state="terminated" /> : <StateBadge state={r.state} />}</td>
                  <td className="td">
                    <span className="block max-w-[14rem] truncate" title={r.instanceType ?? ""}>
                      {r.instanceType ?? "-"}
                    </span>
                  </td>
                  <td className="td font-mono text-xs whitespace-nowrap">
                    {r.privateIp ?? ""}
                    {r.publicIp && <div className="text-ink-2">{r.publicIp}</div>}
                    {!r.privateIp && !r.publicIp && "-"}
                  </td>
                  <td className="td text-xs whitespace-nowrap text-ink-2">{fmtRelative(r.deletedAt ?? r.lastSeenAt)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <Pagination page={result.page} pages={result.pages} hrefFor={(p) => withParams("/inventory", raw, { page: p })} />
      </div>
    </>
  );
}
