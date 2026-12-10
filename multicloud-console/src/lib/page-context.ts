import "server-only";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser, type AuthUser } from "./session";
import { can, type Permission } from "./access";

/**
 * Server Component(페이지)용 인증/권한 검사.
 *  - 로그인하지 않았으면 로그인 페이지로
 *  - 초기 비밀번호 변경이 필요하면 비밀번호 변경 페이지로
 *  - 권한이 없으면 404 (메뉴 자체가 보이지 않으므로 존재 여부도 숨김)
 */
export async function requirePageUser(perm: Permission = "read", opts: { allowPasswordChange?: boolean } = {}): Promise<AuthUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.mustChangePassword && !opts.allowPasswordChange) redirect("/settings?forced=1");
  if (!can(user, perm)) notFound();
  return user;
}
