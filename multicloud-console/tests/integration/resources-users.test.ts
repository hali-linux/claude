import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { setConnectorFactory } from "@/cloud";
import { accountInputSchema, createAccount } from "@/server/accounts";
import { syncInventory } from "@/server/inventory";
import { listResources, resourceQuerySchema, runResourceAction } from "@/server/resources";
import { authenticate, changePassword, createUser, deleteUser, passwordSchema, resetPassword, updateUser, userCreateSchema } from "@/server/users";
import { FakeConnector, resetDb, resource, useFakeConnector } from "../helpers";

let fake: FakeConnector;

async function seedResources() {
  const account = await createAccount(
    accountInputSchema.parse({
      provider: "AWS",
      name: "a",
      externalId: "123456789012",
      regions: [],
      credentials: {},
      config: {},
      collectInventory: false,
      collectCost: false,
      inventoryIntervalMin: 60,
    }),
  );
  await syncInventory(
    account,
    {
      resources: [
        resource({ resourceId: "i-1", name: "web-prod", tags: { env: "prod", team: "shop" }, privateIp: "10.0.1.10" }),
        resource({ resourceId: "i-2", name: "web-dev", tags: { env: "dev" }, privateIp: "10.0.2.20" }),
        resource({ resourceId: "vol-1", name: "data", resourceType: "aws.ec2.volume", category: "STORAGE", tags: { team: "" } }),
      ],
      succeeded: [],
      errors: [],
    },
    new Date(),
  );
  return account;
}

const names = async (q: Record<string, string>) => (await listResources(resourceQuerySchema.parse(q))).items.map((r) => r.name).sort();

beforeEach(async () => {
  await resetDb();
  fake = useFakeConnector();
});
afterAll(() => setConnectorFactory(null));

describe("인벤토리 검색", () => {
  it("태그 key=value 와 key(존재 여부)로 거른다", async () => {
    await seedResources();
    expect(await names({ tag: "env=prod" })).toEqual(["web-prod"]);
    expect(await names({ tag: "team" })).toEqual(["data", "web-prod"]);
    expect(await names({ tag: "nothing" })).toEqual([]);
  });

  it("이름·IP 접두사·분류로 검색한다", async () => {
    await seedResources();
    expect(await names({ q: "WEB" })).toEqual(["web-dev", "web-prod"]);
    expect(await names({ q: "10.0.2." })).toEqual(["web-dev"]);
    expect(await names({ category: "STORAGE" })).toEqual(["data"]);
    // 잘못된 필터 값은 무시된다
    expect(await names({ provider: "ORACLE" })).toHaveLength(3);
  });
});

describe("VM 제어", () => {
  it("시작 요청을 커넥터로 보내고 상태를 전환 중으로 표시한다", async () => {
    await seedResources();
    const vm = await prisma.resource.findFirstOrThrow({ where: { resourceId: "i-2" } });
    const res = await runResourceAction(vm.id, "start");
    expect(res.state).toBe("pending");
    expect(fake.actions).toEqual([{ target: "i-2", action: "start" }]);
  });

  it("지원하지 않는 리소스나 데모 계정은 거부한다", async () => {
    const account = await seedResources();
    const vol = await prisma.resource.findFirstOrThrow({ where: { resourceId: "vol-1" } });
    await expect(runResourceAction(vol.id, "stop")).rejects.toThrow(/지원하지 않습니다/);
    await prisma.cloudAccount.update({ where: { id: account.id }, data: { config: { demo: true } } });
    const vm = await prisma.resource.findFirstOrThrow({ where: { resourceId: "i-1" } });
    await expect(runResourceAction(vm.id, "stop")).rejects.toThrow(/데모/);
    expect(fake.actions).toHaveLength(0);
  });
});

describe("사용자", () => {
  it("임시 비밀번호로 만든 사용자는 첫 로그인 후 비밀번호를 바꿔야 한다", async () => {
    // API 와 같이 스키마를 거친다 (이메일 소문자 정규화)
    const { user, temporaryPassword } = await createUser(userCreateSchema.parse({ name: "운영자", email: " Ops@Example.com ", role: "OPERATOR" }));
    expect(user.email).toBe("ops@example.com");
    expect(user.mustChangePassword).toBe(true);
    expect(temporaryPassword).toMatch(/^[A-Za-z0-9]{12,}$/);
    expect(await authenticate("ops@example.com", "wrong-password-1")).toBeNull();
    expect(await authenticate("OPS@example.com", temporaryPassword!)).not.toBeNull();

    await expect(changePassword(user.id, "wrong", "NewPassword123")).rejects.toThrow(/현재 비밀번호/);
    await changePassword(user.id, temporaryPassword!, "NewPassword123");
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.mustChangePassword).toBe(false);
    expect(after.passwordHash).not.toContain("NewPassword123");
  });

  it("비활성 사용자는 로그인할 수 없고, 비밀번호 초기화 시 세션이 모두 끊긴다", async () => {
    const { user: admin } = await createUser({ name: "관리자", email: "admin@example.com", role: "ADMIN", password: "AdminPass123" });
    const { user } = await createUser({ name: "조회자", email: "v@example.com", role: "VIEWER", password: "ViewerPass123" });
    await prisma.session.create({ data: { userId: user.id, tokenHash: "h1", expiresAt: new Date(Date.now() + 3600_000) } });
    await updateUser(admin.id, user.id, { isActive: false });
    expect(await authenticate("v@example.com", "ViewerPass123")).toBeNull();
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);

    await prisma.session.create({ data: { userId: user.id, tokenHash: "h2", expiresAt: new Date(Date.now() + 3600_000) } });
    const temp = await resetPassword(user.id);
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
    expect(temp).not.toBe("ViewerPass123");
  });

  it("마지막 관리자는 강등·비활성화·삭제할 수 없다 (콘솔 잠김 방지)", async () => {
    const { user: a1 } = await createUser({ name: "a1", email: "a1@example.com", role: "ADMIN", password: "AdminPass123" });
    const { user: other } = await createUser({ name: "o", email: "o@example.com", role: "OPERATOR", password: "OperPass1234" });
    await expect(updateUser(other.id, a1.id, { role: "VIEWER" })).rejects.toThrow(/마지막 관리자/);
    await expect(deleteUser(other.id, a1.id)).rejects.toThrow(/마지막 관리자/);
    await expect(updateUser(a1.id, a1.id, { role: "VIEWER" })).rejects.toThrow(/자기 자신/);

    const { user: a2 } = await createUser({ name: "a2", email: "a2@example.com", role: "ADMIN", password: "AdminPass123" });
    await updateUser(a2.id, a1.id, { role: "VIEWER" });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a1.id } })).role).toBe("VIEWER");
  });

  it("비밀번호 정책: 10자 이상, 영문+숫자 / 이메일 형식", () => {
    expect(passwordSchema.safeParse("short1").success).toBe(false);
    expect(passwordSchema.safeParse("onlyletters").success).toBe(false);
    expect(passwordSchema.safeParse("1234567890").success).toBe(false);
    expect(passwordSchema.safeParse("Letters1234").success).toBe(true);
    expect(userCreateSchema.safeParse({ name: "x", email: "not-an-email", role: "VIEWER" }).success).toBe(false);
  });
});
