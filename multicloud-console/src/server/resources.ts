import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { badRequest, notFound, upstreamError } from "@/lib/errors";
import { supportsActions } from "@/cloud/catalog";
import { CloudError, errorText } from "@/cloud/util";
import { connectorFor, isDemoAccount } from "./accounts";
import { Prisma } from "@/generated/prisma/client";
import type { ResourceAction } from "@/cloud/types";

/** 인벤토리 검색 조건 (URL 쿼리스트링과 1:1) */
export const resourceQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  provider: z.enum(["AWS", "AZURE", "GCP"]).optional().catch(undefined),
  category: z.enum(["COMPUTE", "STORAGE", "DATABASE", "NETWORK", "SERVERLESS", "CONTAINER", "OTHER"]).optional().catch(undefined),
  type: z.string().max(80).optional(),
  accountId: z.string().max(64).optional(),
  projectId: z.string().max(64).optional(),
  region: z.string().max(64).optional(),
  state: z.string().max(40).optional(),
  tag: z.string().max(200).optional(), // key 또는 key=value
  deleted: z.enum(["0", "1"]).optional().catch(undefined),
  sort: z.enum(["name", "type", "region", "state", "lastSeen", "launched"]).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
  size: z.coerce.number().int().min(10).max(200).optional().catch(undefined),
});
export type ResourceQuery = z.infer<typeof resourceQuerySchema>;

export function resourceWhere(q: ResourceQuery): Prisma.ResourceWhereInput {
  const and: Prisma.ResourceWhereInput[] = [];
  and.push(q.deleted === "1" ? { deletedAt: { not: null } } : { deletedAt: null });
  if (q.provider) and.push({ provider: q.provider });
  if (q.category) and.push({ category: q.category });
  if (q.type) and.push({ resourceType: q.type });
  if (q.accountId) and.push({ accountId: q.accountId });
  if (q.projectId) and.push({ account: { projectId: q.projectId } });
  if (q.region) and.push({ region: q.region });
  if (q.state) and.push({ state: q.state });
  if (q.tag) {
    const [key, ...rest] = q.tag.split("=");
    const value = rest.join("=");
    if (key) and.push(value ? { tags: { path: [key], equals: value } } : { tags: { path: [key], not: Prisma.AnyNull } });
  }
  if (q.q) {
    const s = q.q;
    and.push({
      OR: [
        { name: { contains: s, mode: "insensitive" } },
        { resourceId: { contains: s, mode: "insensitive" } },
        { privateIp: { startsWith: s } },
        { publicIp: { startsWith: s } },
        { instanceType: { contains: s, mode: "insensitive" } },
      ],
    });
  }
  return { AND: and };
}

const SORTS: Record<NonNullable<ResourceQuery["sort"]>, Prisma.ResourceOrderByWithRelationInput[]> = {
  name: [{ name: "asc" }],
  type: [{ resourceType: "asc" }, { name: "asc" }],
  region: [{ region: "asc" }, { name: "asc" }],
  state: [{ state: "asc" }, { name: "asc" }],
  lastSeen: [{ lastSeenAt: "desc" }],
  launched: [{ launchedAt: { sort: "desc", nulls: "last" } }],
};

export async function listResources(q: ResourceQuery) {
  const size = q.size ?? 50;
  const page = q.page ?? 1;
  const where = resourceWhere(q);
  const [items, total] = await Promise.all([
    prisma.resource.findMany({
      where,
      orderBy: SORTS[q.sort ?? "type"],
      skip: (page - 1) * size,
      take: size,
      select: {
        id: true,
        provider: true,
        category: true,
        resourceType: true,
        resourceId: true,
        name: true,
        region: true,
        zone: true,
        state: true,
        instanceType: true,
        privateIp: true,
        publicIp: true,
        launchedAt: true,
        lastSeenAt: true,
        deletedAt: true,
        tags: true,
        account: { select: { id: true, name: true, project: { select: { id: true, name: true } } } },
      },
    }),
    prisma.resource.count({ where }),
  ]);
  return { items, total, page, size, pages: Math.max(1, Math.ceil(total / size)) };
}

/** 필터 선택지(리전, 상태, 타입) */
export async function resourceFacets() {
  const [regions, states, types] = await Promise.all([
    prisma.resource.groupBy({ by: ["region"], where: { deletedAt: null }, _count: true, orderBy: { region: "asc" } }),
    prisma.resource.groupBy({ by: ["state"], where: { deletedAt: null }, _count: true, orderBy: { state: "asc" } }),
    prisma.resource.groupBy({ by: ["resourceType"], where: { deletedAt: null }, _count: true, orderBy: { resourceType: "asc" } }),
  ]);
  return {
    regions: regions.filter((r) => r.region).map((r) => ({ value: r.region, count: r._count })),
    states: states.filter((s) => s.state).map((s) => ({ value: s.state!, count: s._count })),
    types: types.map((t) => ({ value: t.resourceType, count: t._count })),
  };
}

export async function getResource(id: string) {
  const r = await prisma.resource.findUnique({
    where: { id },
    include: { account: { select: { id: true, name: true, provider: true, externalId: true, status: true, project: { select: { id: true, name: true } } } } },
  });
  if (!r) throw notFound("리소스를 찾을 수 없습니다.");
  return r;
}

export const resourceActionSchema = z.object({ action: z.enum(["start", "stop", "reboot"]) });

/** VM 시작/중지/재시작. 공급자 API를 즉시 호출하고, 상태는 다음 수집 때 반영된다(낙관적으로 전환 상태 표시). */
export async function runResourceAction(id: string, action: ResourceAction) {
  const r = await prisma.resource.findUnique({ where: { id }, include: { account: true } });
  if (!r || r.deletedAt) throw notFound("리소스를 찾을 수 없습니다.");
  if (!supportsActions(r.resourceType)) throw badRequest("이 리소스는 시작/중지를 지원하지 않습니다.");
  if (r.account.status === "DISABLED") throw badRequest("비활성화된 계정의 리소스입니다.");
  if (isDemoAccount(r.account)) throw badRequest("데모 리소스는 제어할 수 없습니다.");
  try {
    await connectorFor(r.account).runAction(
      { resourceType: r.resourceType, resourceId: r.resourceId, name: r.name, region: r.region, zone: r.zone, data: r.data },
      action,
    );
  } catch (err) {
    if (err instanceof CloudError) throw upstreamError(err.message);
    throw upstreamError(errorText(err));
  }
  const transitional = action === "start" ? "pending" : action === "stop" ? "stopping" : r.state;
  await prisma.resource.update({ where: { id }, data: { state: transitional } });
  return { resource: r, state: transitional };
}
