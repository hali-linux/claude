import "server-only";
import { prisma } from "@/lib/db";
import type { CollectScope, InventoryResult, NormalizedResource } from "@/cloud/types";
import type { CloudAccount, Prisma } from "@/generated/prisma/client";

/**
 * 수집 결과를 DB에 반영한다 (Cloudforet inventory의 CloudService 동기화).
 *  1) 받은 리소스는 (accountId, resourceId) 기준으로 upsert → firstSeenAt 유지, lastSeenAt 갱신, 삭제 표시 해제
 *  2) "성공한 범위" 안에서 이번 수집에 보이지 않은 리소스는 deletedAt을 기록 (Soft Delete)
 *     → 일부 리전/서비스 API가 실패해도 그 범위의 리소스가 잘못 삭제 처리되지 않는다.
 */
export interface SyncStats {
  total: number;
  created: number;
  updated: number;
  deleted: number;
  byType: Record<string, number>;
}

const CHUNK = 200;

export async function syncInventory(account: Pick<CloudAccount, "id" | "provider">, result: InventoryResult, startedAt: Date): Promise<SyncStats> {
  const stats: SyncStats = { total: 0, created: 0, updated: 0, deleted: 0, byType: {} };
  // 같은 ID가 두 번 들어오면 마지막 것만 사용
  const unique = new Map<string, NormalizedResource>();
  for (const r of result.resources) unique.set(r.resourceId, r);
  const resources = [...unique.values()];
  stats.total = resources.length;
  for (const r of resources) stats.byType[r.resourceType] = (stats.byType[r.resourceType] ?? 0) + 1;

  const existing = new Set(
    (await prisma.resource.findMany({ where: { accountId: account.id }, select: { resourceId: true } })).map((r) => r.resourceId),
  );
  const now = new Date();

  for (let i = 0; i < resources.length; i += CHUNK) {
    const chunk = resources.slice(i, i + CHUNK);
    await prisma.$transaction(
      chunk.map((r) => {
        const fields = {
          provider: account.provider,
          category: r.category,
          resourceType: r.resourceType,
          name: r.name.slice(0, 512),
          region: (r.region ?? "").slice(0, 64),
          zone: r.zone?.slice(0, 64) ?? null,
          state: r.state?.slice(0, 40) ?? null,
          instanceType: r.instanceType?.slice(0, 80) ?? null,
          privateIp: r.privateIp?.slice(0, 64) ?? null,
          publicIp: r.publicIp?.slice(0, 64) ?? null,
          launchedAt: r.launchedAt ?? null,
          tags: r.tags as Prisma.InputJsonValue,
          data: (r.data ?? {}) as Prisma.InputJsonValue,
          lastSeenAt: now,
          deletedAt: null,
        };
        return prisma.resource.upsert({
          where: { accountId_resourceId: { accountId: account.id, resourceId: r.resourceId } },
          create: { accountId: account.id, resourceId: r.resourceId, firstSeenAt: now, ...fields },
          update: fields,
        });
      }),
    );
    for (const r of chunk) {
      if (existing.has(r.resourceId)) stats.updated++;
      else stats.created++;
    }
  }

  stats.deleted = await markMissingAsDeleted(account.id, result.succeeded, startedAt);
  return stats;
}

async function markMissingAsDeleted(accountId: string, scopes: CollectScope[], startedAt: Date) {
  if (scopes.length === 0) return 0;
  // 리소스 타입별로 "전역 성공" 또는 "성공한 리전 목록"으로 묶는다
  const global = new Set<string>();
  const regional = new Map<string, Set<string>>();
  for (const s of scopes) {
    if (s.region === null) global.add(s.resourceType);
    else {
      if (!regional.has(s.resourceType)) regional.set(s.resourceType, new Set());
      regional.get(s.resourceType)!.add(s.region);
    }
  }
  const or: Prisma.ResourceWhereInput[] = [];
  if (global.size) or.push({ resourceType: { in: [...global] } });
  for (const [type, regions] of regional) {
    if (global.has(type)) continue;
    or.push({ resourceType: type, region: { in: [...regions] } });
  }
  const res = await prisma.resource.updateMany({
    where: { accountId, deletedAt: null, lastSeenAt: { lt: startedAt }, OR: or },
    data: { deletedAt: new Date() },
  });
  return res.count;
}
