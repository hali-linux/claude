import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { rateLimit, RULES } from "@/lib/rate-limit";
import { audit } from "@/server/audit";
import { resourceActionSchema, runResourceAction } from "@/server/resources";

type Ctx = { params: Promise<{ id: string }> };

/** VM 시작/중지/재시작 (운영자 이상). 성공·실패 모두 감사 로그에 남긴다. */
export const POST = api<Ctx>(async (req, { params }) => {
  const user = await authorize(req, "resource:action");
  rateLimit(`action:${user.id}`, RULES.resourceAction);
  const { id } = await params;
  const { action } = await parseJson(req, resourceActionSchema);
  try {
    const { resource, state } = await runResourceAction(id, action);
    await audit(user, "resource.action", { type: "resource", id }, { action, name: resource.name, resourceId: resource.resourceId, ok: true }, requestMeta(req));
    return json({ ok: true, state });
  } catch (err) {
    await audit(user, "resource.action", { type: "resource", id }, { action, ok: false, error: err instanceof Error ? err.message.slice(0, 300) : "" }, requestMeta(req));
    throw err;
  }
});
