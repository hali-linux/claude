import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { createUser, publicUserSelect, userCreateSchema } from "@/server/users";

export const GET = api(async (req) => {
  await authorize(req, "user:manage");
  const users = await prisma.user.findMany({ orderBy: { createdAt: "asc" }, select: publicUserSelect });
  return json({ users });
});

/** 사용자 생성. 비밀번호를 비우면 임시 비밀번호를 만들어 한 번만 보여준다(첫 로그인 시 변경 강제). */
export const POST = api(async (req) => {
  const actor = await authorize(req, "user:manage");
  const input = await parseJson(req, userCreateSchema);
  const { user, temporaryPassword } = await createUser(input);
  await audit(actor, "user.create", { type: "user", id: user.id }, { email: user.email, role: user.role }, requestMeta(req));
  return json({ user, temporaryPassword }, { status: 201 });
});
