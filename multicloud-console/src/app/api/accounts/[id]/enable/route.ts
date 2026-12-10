import { z } from "zod";
import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { audit } from "@/server/audit";
import { publicAccount, setAccountEnabled } from "@/server/accounts";

type Ctx = { params: Promise<{ id: string }> };
const schema = z.object({ enabled: z.boolean() });

/** 계정 활성/비활성 (비활성 계정은 수집·제어하지 않는다) */
export const POST = api<Ctx>(async (req, { params }) => {
  const user = await authorize(req, "account:manage");
  const { id } = await params;
  const { enabled } = await parseJson(req, schema);
  const account = await setAccountEnabled(id, enabled);
  await audit(user, "account.update", { type: "account", id }, { enabled }, requestMeta(req));
  return json({ account: publicAccount(account) });
});
