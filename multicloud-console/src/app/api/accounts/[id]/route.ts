import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { prisma } from "@/lib/db";
import { notFound } from "@/lib/errors";
import { audit } from "@/server/audit";
import { accountInputSchema, deleteAccount, publicAccount, updateAccount, verifyAccount } from "@/server/accounts";

type Ctx = { params: Promise<{ id: string }> };

export const GET = api<Ctx>(async (req, { params }) => {
  await authorize(req, "read");
  const { id } = await params;
  const account = await prisma.cloudAccount.findUnique({ where: { id }, include: { project: { select: { id: true, name: true } } } });
  if (!account) throw notFound("클라우드 계정을 찾을 수 없습니다.");
  return json({ account: publicAccount(account) });
});

/** 계정 수정. 자격증명 필드를 비워두면 기존 자격증명을 유지한다. */
export const PUT = api<Ctx>(async (req, { params }) => {
  const user = await authorize(req, "account:manage");
  const { id } = await params;
  const input = await parseJson(req, accountInputSchema);
  const { account, credentialsChanged } = await updateAccount(id, input);
  await audit(user, credentialsChanged ? "account.credentials_update" : "account.update", { type: "account", id }, { name: account.name }, requestMeta(req));
  if (credentialsChanged) {
    const verified = await verifyAccount(id);
    return json({ account: publicAccount(verified.account), verify: verified.ok ? { ok: true } : { ok: false, message: verified.message } });
  }
  return json({ account: publicAccount(account) });
});

/** 계정 삭제: 수집된 리소스·비용·작업 이력도 함께 삭제된다. */
export const DELETE = api<Ctx>(async (req, { params }) => {
  const user = await authorize(req, "account:manage");
  const { id } = await params;
  const account = await deleteAccount(id);
  await audit(user, "account.delete", { type: "account", id }, { name: account.name, provider: account.provider, externalId: account.externalId }, requestMeta(req));
  return json({ ok: true });
});
