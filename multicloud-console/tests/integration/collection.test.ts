import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { setConnectorFactory } from "@/cloud";
import { accountInputSchema, createAccount, publicAccount, readSecret, updateAccount, verifyAccount } from "@/server/accounts";
import { claimJob, enqueueJob, runJob, scheduleDueJobs } from "@/server/jobs";
import { FakeConnector, resetDb, resource, useFakeConnector } from "../helpers";

// API 와 같이 입력 스키마를 거친 값을 사용한다
const awsRaw = {
  provider: "AWS" as const,
  name: "운영-AWS",
  externalId: "123456789012",
  regions: ["ap-northeast-2", "us-east-1"],
  credentials: { accessKeyId: "AKIAABCDEFGHIJKLMNOP", secretAccessKey: "secret-value-1234" },
  config: {},
  collectInventory: true,
  collectCost: true,
  inventoryIntervalMin: 60,
};
const awsInput = accountInputSchema.parse(awsRaw);

let fake: FakeConnector;

async function runNext(workerId = "test-worker") {
  const job = await claimJob(workerId);
  if (!job) throw new Error("대기 중인 작업이 없습니다");
  await runJob(job);
  return prisma.collectionJob.findUniqueOrThrow({ where: { id: job.id } });
}

beforeEach(async () => {
  await resetDb();
  fake = useFakeConnector();
});
afterAll(() => setConnectorFactory(null));

describe("클라우드 계정", () => {
  it("자격증명은 암호화되어 저장되고 API 응답에서 빠진다", async () => {
    const account = await createAccount(awsInput);
    expect(account.encryptedSecret).not.toContain("secret-value-1234");
    expect(readSecret(account)).toEqual({ accessKeyId: "AKIAABCDEFGHIJKLMNOP", secretAccessKey: "secret-value-1234" });
    expect(account.secretHint).toBe("AKIA****MNOP");
    expect(publicAccount(account)).not.toHaveProperty("encryptedSecret");
    // 등록 직후 첫 수집이 예약된다
    expect(account.nextInventoryAt).not.toBeNull();
  });

  it("중복 등록을 막는다", async () => {
    await createAccount(awsInput);
    await expect(createAccount(awsInput)).rejects.toThrow(/이미 등록/);
  });

  it("연결 테스트: 계정 ID 가 다르면 ERROR 로 표시한다", async () => {
    const account = await createAccount(awsInput);
    expect((await verifyAccount(account.id)).ok).toBe(true);
    expect((await prisma.cloudAccount.findUniqueOrThrow({ where: { id: account.id } })).status).toBe("ACTIVE");

    fake.verifyResult = { externalId: "999999999999" };
    const res = await verifyAccount(account.id);
    expect(res.ok).toBe(false);
    expect(res.account.status).toBe("ERROR");
    expect(res.account.statusMessage).toContain("999999999999");
  });

  it("수정 시 자격증명을 비워두면 기존 값을 유지한다", async () => {
    const account = await createAccount(awsInput);
    const { account: updated, credentialsChanged } = await updateAccount(
      account.id,
      accountInputSchema.parse({ ...awsRaw, name: "새 이름", credentials: { accessKeyId: "", secretAccessKey: "" } }),
    );
    expect(credentialsChanged).toBe(false);
    expect(updated.name).toBe("새 이름");
    expect(readSecret(updated)).toEqual({ accessKeyId: "AKIAABCDEFGHIJKLMNOP", secretAccessKey: "secret-value-1234" });
    await expect(updateAccount(account.id, accountInputSchema.parse({ ...awsRaw, externalId: "000000000000" }))).rejects.toThrow(/변경할 수 없습니다/);
  });
});

describe("인벤토리 수집 파이프라인", () => {
  it("작업 큐: 같은 계정·종류의 작업은 중복 생성하지 않는다", async () => {
    const account = await createAccount(awsInput);
    expect((await enqueueJob(account.id, "INVENTORY", "MANUAL")).created).toBe(true);
    expect((await enqueueJob(account.id, "INVENTORY", "MANUAL")).created).toBe(false);
    expect((await enqueueJob(account.id, "COST", "MANUAL")).created).toBe(true);
  });

  it("작업 하나는 동시에 한 worker 만 가져간다 (SKIP LOCKED)", async () => {
    const account = await createAccount(awsInput);
    await enqueueJob(account.id, "INVENTORY", "MANUAL");
    const claimed = await Promise.all([claimJob("w1"), claimJob("w2"), claimJob("w3")]);
    expect(claimed.filter(Boolean)).toHaveLength(1);
  });

  it("성공한 범위에서 사라진 리소스만 삭제로 표시한다", async () => {
    const account = await createAccount(awsInput);
    fake.inventory = {
      resources: [
        resource({ resourceId: "i-seoul-1", region: "ap-northeast-2", tags: { env: "prod" } }),
        resource({ resourceId: "i-seoul-2", region: "ap-northeast-2" }),
        resource({ resourceId: "i-virginia-1", region: "us-east-1" }),
      ],
      succeeded: [
        { resourceType: "aws.ec2.instance", region: "ap-northeast-2" },
        { resourceType: "aws.ec2.instance", region: "us-east-1" },
      ],
      errors: [],
    };
    await enqueueJob(account.id, "INVENTORY", "MANUAL");
    const first = await runNext();
    expect(first.status).toBe("SUCCEEDED");
    expect(first.stats).toMatchObject({ total: 3, created: 3, deleted: 0 });

    // 2회차: 서울의 i-seoul-2 가 사라졌고, 버지니아 리전은 조회에 실패
    fake.inventory = {
      resources: [resource({ resourceId: "i-seoul-1", region: "ap-northeast-2", state: "stopped" })],
      succeeded: [{ resourceType: "aws.ec2.instance", region: "ap-northeast-2" }],
      errors: [{ scope: "aws.ec2.instance@us-east-1", message: "UnauthorizedOperation" }],
    };
    await enqueueJob(account.id, "INVENTORY", "MANUAL");
    const second = await runNext();
    expect(second.status).toBe("PARTIAL");
    expect(second.stats).toMatchObject({ total: 1, updated: 1, deleted: 1 });

    const rows = await prisma.resource.findMany({ where: { accountId: account.id }, orderBy: { resourceId: "asc" } });
    const byId = Object.fromEntries(rows.map((r) => [r.resourceId, r]));
    expect(byId["i-seoul-1"]!.deletedAt).toBeNull();
    expect(byId["i-seoul-1"]!.state).toBe("stopped");
    expect(byId["i-seoul-2"]!.deletedAt).not.toBeNull(); // 성공한 리전에서 사라짐 → 삭제
    expect(byId["i-virginia-1"]!.deletedAt).toBeNull(); // 실패한 리전 → 판단 보류
  });

  it("전체 실패 시 계정을 ERROR 로 바꾸고 알림을 만든다. 다음 성공 시 알림이 자동 해결된다", async () => {
    const account = await createAccount(awsInput);
    fake.inventory = { resources: [], succeeded: [], errors: [{ scope: "*", message: "AuthFailure: 자격증명 만료" }] };
    await enqueueJob(account.id, "INVENTORY", "MANUAL");
    expect((await runNext()).status).toBe("FAILED");
    expect((await prisma.cloudAccount.findUniqueOrThrow({ where: { id: account.id } })).status).toBe("ERROR");
    const alerts = await prisma.alert.findMany({ where: { accountId: account.id } });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.status).toBe("OPEN");

    fake.inventory = { resources: [], succeeded: [{ resourceType: "aws.ec2.instance", region: "ap-northeast-2" }], errors: [] };
    await enqueueJob(account.id, "INVENTORY", "MANUAL");
    expect((await runNext()).status).toBe("SUCCEEDED");
    expect((await prisma.cloudAccount.findUniqueOrThrow({ where: { id: account.id } })).status).toBe("ACTIVE");
    expect((await prisma.alert.findFirstOrThrow({ where: { accountId: account.id } })).status).toBe("RESOLVED");
  });

  it("비활성·데모 계정의 작업은 실행하지 않는다", async () => {
    const account = await createAccount(awsInput);
    await prisma.cloudAccount.update({ where: { id: account.id }, data: { config: { demo: true } } });
    await enqueueJob(account.id, "INVENTORY", "MANUAL");
    const job = await runNext();
    expect(job.status).toBe("CANCELED");
  });

  it("스케줄러는 예약 시각이 된 계정만, 한 번씩만 작업을 만든다", async () => {
    const account = await createAccount(awsInput);
    expect(await scheduleDueJobs()).toBe(2); // 인벤토리 + 비용
    expect(await scheduleDueJobs()).toBe(0);
    const a = await prisma.cloudAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect(a.nextInventoryAt!.getTime()).toBeGreaterThan(Date.now() + 59 * 60_000);
  });
});
