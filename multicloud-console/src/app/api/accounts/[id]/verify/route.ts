import { api, authorize, json, requestMeta } from "@/lib/http";
import { rateLimit, RULES } from "@/lib/rate-limit";
import { audit } from "@/server/audit";
import { publicAccount, verifyAccount } from "@/server/accounts";

type Ctx = { params: Promise<{ id: string }> };

/** 연결 테스트 */
export const POST = api<Ctx>(async (req, { params }) => {
  const user = await authorize(req, "collect");
  rateLimit(`verify:${user.id}`, RULES.verify);
  const { id } = await params;
  const res = await verifyAccount(id);
  await audit(user, "account.verify", { type: "account", id }, { ok: res.ok }, requestMeta(req));
  return json({ ok: res.ok, message: res.ok ? res.account.statusMessage : res.message, account: publicAccount(res.account) });
});
