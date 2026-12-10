import Form from "next/form";
import { z } from "zod";
import { requirePageUser } from "@/lib/page-context";
import { prisma } from "@/lib/db";
import { cleanParams, withParams } from "@/lib/query-string";
import { AUDIT_ACTION_LABEL } from "@/server/audit";
import { fmtDateTime, fmtNumber } from "@/lib/format";
import { EmptyState, PageHeader, Pagination, Table } from "@/components/ui";
import { AutoSubmitSelect } from "@/components/filters";

export const metadata = { title: "감사 로그" };

const PAGE_SIZE = 100;
const querySchema = z.object({
  action: z.string().max(80).optional(),
  user: z.string().trim().max(255).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
});

function detailText(detail: unknown) {
  if (!detail || typeof detail !== "object") return "";
  return Object.entries(detail as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" · ");
}

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageUser("audit:read");
  const raw = cleanParams(await searchParams);
  const q = querySchema.parse(raw);
  const page = q.page ?? 1;
  const where = {
    ...(q.action ? { action: q.action } : {}),
    ...(q.user ? { userEmail: { contains: q.user, mode: "insensitive" as const } } : {}),
  };
  const [logs, total] = await Promise.all([
    prisma.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    prisma.auditLog.count({ where }),
  ]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      <PageHeader title="감사 로그" description={`로그인, 자격증명 변경, VM 제어 등 보안 관련 행위 기록 · 총 ${fmtNumber(total)}건`} />
      <Form action="/audit" className="card mb-4 grid gap-3 p-4 sm:grid-cols-3">
        <AutoSubmitSelect name="action" defaultValue={q.action ?? ""} className="input" aria-label="행위">
          <option value="">모든 행위</option>
          {Object.entries(AUDIT_ACTION_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </AutoSubmitSelect>
        <input name="user" defaultValue={q.user} placeholder="사용자 이메일 검색" className="input" aria-label="사용자" />
        <button type="submit" className="btn-secondary w-fit">
          검색
        </button>
      </Form>
      <div className="card overflow-hidden">
        {logs.length === 0 ? (
          <EmptyState title="기록이 없습니다" />
        ) : (
          <Table>
            <thead>
              <tr>
                <th className="th">시각</th>
                <th className="th">사용자</th>
                <th className="th">행위</th>
                <th className="th">대상</th>
                <th className="th">내용</th>
                <th className="th">IP</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id} className="align-top">
                  <td className="td text-xs whitespace-nowrap tabular">{fmtDateTime(l.createdAt)}</td>
                  <td className="td text-xs">{l.userEmail ?? <span className="text-ink-2">시스템</span>}</td>
                  <td className="td">
                    <span className={l.action.endsWith("_failed") ? "font-medium text-red-700" : "text-ink"}>{AUDIT_ACTION_LABEL[l.action] ?? l.action}</span>
                  </td>
                  <td className="td font-mono text-xs text-ink-2">
                    <span className="block max-w-[9rem] truncate" title={l.targetType ? `${l.targetType}:${l.targetId ?? ""}` : undefined}>
                      {l.targetType ? `${l.targetType}:${l.targetId ?? ""}` : "-"}
                    </span>
                  </td>
                  <td className="td text-xs text-ink-2">
                    <div className="max-w-[17rem] break-words whitespace-normal">{detailText(l.detail) || "-"}</div>
                  </td>
                  <td className="td font-mono text-xs text-ink-2">{l.ip ?? "-"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
      <Pagination page={page} pages={pages} hrefFor={(p) => withParams("/audit", raw, { page: p })} />
    </>
  );
}
