import { api, authorize, parseQuery } from "@/lib/http";
import { prisma } from "@/lib/db";
import { csvResponse, toCsv } from "@/lib/csv";
import { resourceTypeLabel } from "@/cloud/catalog";
import { resourceQuerySchema, resourceWhere } from "@/server/resources";

/** 인벤토리 CSV 내보내기 (현재 검색 조건 그대로, 최대 50,000건) */
export const GET = api(async (req) => {
  await authorize(req, "read");
  const q = parseQuery(req, resourceQuerySchema);
  const items = await prisma.resource.findMany({
    where: resourceWhere(q),
    orderBy: [{ provider: "asc" }, { resourceType: "asc" }, { name: "asc" }],
    take: 50_000,
    include: { account: { select: { name: true, externalId: true, project: { select: { name: true } } } } },
  });
  const rows = items.map((r) => [
    r.provider,
    resourceTypeLabel(r.resourceType),
    r.name,
    r.resourceId,
    r.account.project?.name ?? "",
    r.account.name,
    r.account.externalId,
    r.region,
    r.zone ?? "",
    r.state ?? "",
    r.instanceType ?? "",
    r.privateIp ?? "",
    r.publicIp ?? "",
    r.launchedAt,
    r.lastSeenAt,
    Object.entries((r.tags ?? {}) as Record<string, string>).map(([k, v]) => `${k}=${v}`).join("; "),
  ]);
  const header = ["공급자", "유형", "이름", "리소스 ID", "프로젝트", "계정", "계정 ID", "리전", "영역", "상태", "사양", "사설 IP", "공인 IP", "생성일", "마지막 확인", "태그"];
  return csvResponse(`inventory-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(header, rows));
});
