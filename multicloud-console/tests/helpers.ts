import { prisma } from "@/lib/db";
import { setConnectorFactory } from "@/cloud";
import type { CloudConnector, CostRow, InventoryResult, NormalizedResource, ResourceAction, VerifyResult } from "@/cloud/types";

/** 모든 테이블 비우기 (테스트 간 격리) */
export async function resetDb() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length) {
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  }
}

export function resource(over: Partial<NormalizedResource> & { resourceId: string }): NormalizedResource {
  return {
    resourceType: "aws.ec2.instance",
    category: "COMPUTE",
    name: over.resourceId,
    region: "ap-northeast-2",
    state: "running",
    tags: {},
    data: {},
    ...over,
  };
}

/** 실제 클라우드 대신 쓰는 가짜 커넥터. 테스트마다 동작을 바꿔 끼운다. */
export class FakeConnector implements CloudConnector {
  readonly provider = "AWS" as const;
  verifyResult: VerifyResult | Error = { externalId: "123456789012", displayName: "fake" };
  inventory: InventoryResult = { resources: [], succeeded: [], errors: [] };
  costs: CostRow[] = [];
  actions: { target: string; action: ResourceAction }[] = [];

  async verify() {
    if (this.verifyResult instanceof Error) throw this.verifyResult;
    return this.verifyResult;
  }
  async collectInventory() {
    return this.inventory;
  }
  async collectCosts() {
    return this.costs;
  }
  async runAction(target: { resourceId: string }, action: ResourceAction) {
    this.actions.push({ target: target.resourceId, action });
  }
}

export function useFakeConnector(): FakeConnector {
  const fake = new FakeConnector();
  setConnectorFactory(() => fake);
  return fake;
}
