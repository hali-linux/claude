import { api, authorize, json, requestMeta } from "@/lib/http";
import { audit } from "@/server/audit";
import { resetPassword } from "@/server/users";

type Ctx = { params: Promise<{ id: string }> };

/** 임시 비밀번호 발급 (기존 세션 모두 로그아웃, 첫 로그인 시 변경 강제) */
export const POST = api<Ctx>(async (req, { params }) => {
  const actor = await authorize(req, "user:manage");
  const { id } = await params;
  const temporaryPassword = await resetPassword(id);
  await audit(actor, "user.reset_password", { type: "user", id }, {}, requestMeta(req));
  return json({ temporaryPassword });
});
