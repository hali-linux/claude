import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { audit } from "@/server/audit";
import { deleteUser, updateUser, userUpdateSchema } from "@/server/users";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = api<Ctx>(async (req, { params }) => {
  const actor = await authorize(req, "user:manage");
  const { id } = await params;
  const input = await parseJson(req, userUpdateSchema);
  const user = await updateUser(actor.id, id, input);
  await audit(actor, "user.update", { type: "user", id }, { email: user.email, ...input }, requestMeta(req));
  return json({ user });
});

export const DELETE = api<Ctx>(async (req, { params }) => {
  const actor = await authorize(req, "user:manage");
  const { id } = await params;
  const user = await deleteUser(actor.id, id);
  await audit(actor, "user.delete", { type: "user", id }, { email: user.email }, requestMeta(req));
  return json({ ok: true });
});
