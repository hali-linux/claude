import Form from "next/form";
import Link from "next/link";
import { z } from "zod";
import { requirePageUser } from "@/lib/page-context";
import { prisma } from "@/lib/db";
import { cleanParams, withParams } from "@/lib/query-string";
import { fmtDateTime, fmtDuration, fmtNumber } from "@/lib/format";
import { EmptyState, PageHeader, Pagination, Table } from "@/components/ui";
import { JobStatusBadge, ProviderBadge } from "@/components/badges";
import { AutoSubmitSelect } from "@/components/filters";
import type { ProviderKey } from "@/cloud/types";

export const metadata = { title: "수집 작업" };

const PAGE_SIZE = 50;
const STATUSES = { QUEUED: "대기", RUNNING: "실행 중", SUCCEEDED: "성공", PARTIAL: "부분 성공", FAILED: "실패", CANCELED: "취소" } as const;
const TYPES = { INVENTORY: "인벤토리", COST: "비용" } as const;
const TRIGGER_LABEL: Record<string, string> = { MANUAL: "수동", SCHEDULE: "예약" };

const querySchema = z.object({
  accountId: z.string().max(64).optional(),
  status: z.enum(Object.keys(STATUSES) as [keyof typeof STATUSES]).optional().catch(undefined),
  type: z.enum(["INVENTORY", "COST"]).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
});

/** 통계 JSON을 사람이 읽을 수 있는 한 줄로 */
function statsText(type: string, stats: unknown) {
  const s = (stats ?? {}) as Record<string, unknown>;
  const n = (k: string) => (typeof s[k] === "number" ? fmtNumber(s[k] as number) : null);
  if (type === "INVENTORY") {
    const parts = [n("total") && `전체 ${n("total")}`, n("created") && `신규 ${n("created")}`, n("updated") && `갱신 ${n("updated")}`, n("deleted") && `삭제 ${n("deleted")}`];
    return parts.filter(Boolean).join(" · ");
  }
  const range = (s.range ?? {}) as { start?: string; end?: string };
  const missing = Array.isArray(s.missingFx) && s.missingFx.length ? `환율 없음: ${s.missingFx.join(", ")}` : null;
  const parts = [n("costRows") && `비용 ${n("costRows")}행`, range.start && `${range.start} ~ ${range.end}`, missing];
  return parts.filter(Boolean).join(" · ");
}

export default async function JobsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageUser();
  const raw = cleanParams(await searchParams);
  const q = querySchema.parse(raw);
  const page = q.page ?? 1;
  const where = { accountId: q.accountId, status: q.status, type: q.type };
  const [jobs, total, accounts] = await Promise.all([
    prisma.collectionJob.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { account: { select: { id: true, name: true, provider: true } }, requestedBy: { select: { email: true } } },
    }),
    prisma.collectionJob.count({ where }),
    prisma.cloudAccount.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      <PageHeader title="수집 작업" description="인벤토리·비용 수집 작업의 실행 이력입니다. 실패한 범위(리전·리소스 유형)는 행을 펼쳐 확인하세요." />
      <Form action="/jobs" className="card mb-4 grid gap-3 p-4 sm:grid-cols-3">
        <AutoSubmitSelect name="accountId" defaultValue={q.accountId ?? ""} className="input" aria-label="클라우드 계정">
          <option value="">모든 계정</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </AutoSubmitSelect>
        <AutoSubmitSelect name="type" defaultValue={q.type ?? ""} className="input" aria-label="유형">
          <option value="">모든 유형</option>
          {Object.entries(TYPES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </AutoSubmitSelect>
        <AutoSubmitSelect name="status" defaultValue={q.status ?? ""} className="input" aria-label="상태">
          <option value="">모든 상태</option>
          {Object.entries(STATUSES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </AutoSubmitSelect>
        <noscript>
          <button type="submit" className="btn-secondary">
            적용
          </button>
        </noscript>
      </Form>
      <div className="card overflow-hidden">
        {jobs.length === 0 ? (
          <EmptyState title="수집 작업이 없습니다" />
        ) : (
          <Table>
            <thead>
              <tr>
                <th className="th">계정</th>
                <th className="th">유형</th>
                <th className="th">상태</th>
                <th className="th">요청</th>
                <th className="th">시작 / 소요</th>
                <th className="th">결과</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => {
                const errors = Array.isArray(j.errors) ? (j.errors as { scope?: string; message?: string }[]) : [];
                return (
                  <tr key={j.id} className="align-top">
                    <td className="td">
                      <Link href={`/accounts/${j.account.id}`} className="inline-flex items-center gap-2 hover:underline">
                        <ProviderBadge provider={j.account.provider as ProviderKey} />
                        <span className="font-medium text-ink">{j.account.name}</span>
                      </Link>
                    </td>
                    <td className="td">{TYPES[j.type as keyof typeof TYPES] ?? j.type}</td>
                    <td className="td">
                      <JobStatusBadge status={j.status} />
                      {j.attempts > 1 && <div className="mt-1 text-xs text-ink-2">{j.attempts}회 시도</div>}
                    </td>
                    <td className="td text-xs text-ink-2">
                      {TRIGGER_LABEL[j.trigger] ?? j.trigger}
                      {j.requestedBy && <div>{j.requestedBy.email}</div>}
                    </td>
                    <td className="td text-xs">
                      <div>{fmtDateTime(j.startedAt ?? j.createdAt)}</div>
                      <div className="text-ink-2 tabular">{fmtDuration(j.startedAt, j.finishedAt)}</div>
                    </td>
                    <td className="td max-w-lg text-xs">
                      {j.message && <div className="text-ink">{j.message}</div>}
                      <div className="text-ink-2">{statsText(j.type, j.stats)}</div>
                      {errors.length > 0 && (
                        <details className="mt-1">
                          <summary className="cursor-pointer text-red-700">오류 {errors.length}건 보기</summary>
                          <ul className="mt-1 space-y-1 rounded-md bg-red-50 p-2 text-red-800">
                            {errors.slice(0, 50).map((e, i) => (
                              <li key={i} className="break-words">
                                {e.scope && <span className="font-mono">[{e.scope}] </span>}
                                {e.message}
                              </li>
                            ))}
                            {errors.length > 50 && <li>… 외 {errors.length - 50}건</li>}
                          </ul>
                        </details>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </div>
      <Pagination page={page} pages={pages} hrefFor={(p) => withParams("/jobs", raw, { page: p })} />
    </>
  );
}
