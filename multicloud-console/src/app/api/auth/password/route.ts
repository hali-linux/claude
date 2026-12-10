import { z } from "zod";
import { api, json, parseJson, requestMeta } from "@/lib/http";
import { rateLimit, RULES } from "@/lib/rate-limit";
import { readSessionToken, requireUser, revokeUserSessions } from "@/lib/session";
import { audit } from "@/server/audit";
import { changePassword, passwordSchema } from "@/server/users";

const schema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordSchema });

/** 비밀번호 변경. 초기 비밀번호 변경이 강제된 사용자도 호출할 수 있다. 다른 기기의 세션은 모두 로그아웃된다. */
export const PUT = api(async (req) => {
  const user = await requireUser(req, { allowPasswordChangePending: true });
  rateLimit(`pw:${user.id}`, RULES.passwordChange);
  const { currentPassword, newPassword } = await parseJson(req, schema);
  await changePassword(user.id, currentPassword, newPassword);
  await revokeUserSessions(user.id, readSessionToken(req));
  await audit(user, "auth.password_change", { type: "user", id: user.id }, {}, requestMeta(req));
  return json({ ok: true });
});
