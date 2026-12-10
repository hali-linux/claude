import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { prisma } from "@/lib/db";
import { rateLimit, RULES } from "@/lib/rate-limit";
import { audit } from "@/server/audit";
import { accountInputSchema, createAccount, publicAccount, verifyAccount } from "@/server/accounts";

/** 클라우드 계정 목록 (자격증명은 절대 포함하지 않음) */
export const GET = api(async (req) => {
  await authorize(req, "read");
  const accounts = await prisma.cloudAccount.findMany({
    orderBy: [{ provider: "asc" }, { name: "asc" }],
    include: { project: { select: { id: true, name: true } }, _count: { select: { resources: { where: { deletedAt: null } } } } },
  });
  return json({ accounts: accounts.map(publicAccount) });
});

/** 계정 등록 → 즉시 연결 테스트. 테스트에 실패해도 저장은 되며 상태가 ERROR로 표시된다. */
export const POST = api(async (req) => {
  const user = await authorize(req, "account:manage");
  rateLimit(`verify:${user.id}`, RULES.verify);
  const input = await parseJson(req, accountInputSchema);
  const account = await createAccount(input);
  await audit(user, "account.create", { type: "account", id: account.id }, { name: account.name, provider: account.provider, externalId: account.externalId }, requestMeta(req));
  const verified = await verifyAccount(account.id);
  return json(
    { account: publicAccount(verified.account), verify: verified.ok ? { ok: true } : { ok: false, message: verified.message } },
    { status: 201 },
  );
});
