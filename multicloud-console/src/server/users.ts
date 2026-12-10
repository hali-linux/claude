import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { randomToken } from "@/lib/crypto";
import { badRequest, conflict, notFound } from "@/lib/errors";
import { dummyVerify, hashPassword, verifyPassword } from "@/lib/password";
import { revokeUserSessions } from "@/lib/session";
import type { UserRole } from "@/generated/prisma/enums";

/** 사용자 관리 (Cloudforet identity의 User). 가입 화면은 없고 관리자가 계정을 만들어 준다. */

export const passwordSchema = z
  .string()
  .min(10, "비밀번호는 10자 이상이어야 합니다.")
  .max(72, "비밀번호는 72자 이하여야 합니다.")
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), "비밀번호에는 영문과 숫자가 모두 포함되어야 합니다.");

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email("이메일 형식이 올바르지 않습니다.").max(255));

export const userCreateSchema = z.object({
  name: z.string().trim().min(1, "이름을 입력해주세요.").max(50),
  email: emailSchema,
  role: z.enum(["ADMIN", "OPERATOR", "VIEWER"]),
  password: passwordSchema.optional(),
});

export const userUpdateSchema = z.object({
  name: z.string().trim().min(1).max(50).optional(),
  role: z.enum(["ADMIN", "OPERATOR", "VIEWER"]).optional(),
  isActive: z.boolean().optional(),
});

export const publicUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  isActive: true,
  mustChangePassword: true,
  lastLoginAt: true,
  createdAt: true,
} as const;

/** 임시 비밀번호 (영문+숫자 보장) */
export function generatePassword() {
  return `${randomToken(9).replace(/[-_]/g, "x")}7a`;
}

export async function createUser(input: z.infer<typeof userCreateSchema>, opts: { mustChangePassword?: boolean } = {}) {
  if (await prisma.user.findUnique({ where: { email: input.email }, select: { id: true } })) throw conflict("이미 등록된 이메일입니다.");
  const temporary = !input.password;
  const password = input.password ?? generatePassword();
  const user = await prisma.user.create({
    data: {
      name: input.name,
      email: input.email,
      role: input.role,
      passwordHash: await hashPassword(password),
      mustChangePassword: opts.mustChangePassword ?? true,
    },
    select: publicUserSelect,
  });
  return { user, temporaryPassword: temporary ? password : null };
}

/** 마지막 활성 관리자를 강등/비활성화/삭제하지 못하게 막는다 (콘솔 잠김 방지) */
async function assertNotLastAdmin(userId: string) {
  const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, isActive: true } });
  if (target?.role !== "ADMIN" || !target.isActive) return;
  const admins = await prisma.user.count({ where: { role: "ADMIN", isActive: true } });
  if (admins <= 1) throw badRequest("마지막 관리자는 강등·비활성화·삭제할 수 없습니다.");
}

export async function updateUser(actorId: string, id: string, input: z.infer<typeof userUpdateSchema>) {
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true } });
  if (!user) throw notFound("사용자를 찾을 수 없습니다.");
  if (id === actorId && (input.role && input.role !== user.role || input.isActive === false)) {
    throw badRequest("자기 자신의 역할이나 활성 상태는 변경할 수 없습니다.");
  }
  if ((input.role && input.role !== "ADMIN") || input.isActive === false) await assertNotLastAdmin(id);
  const updated = await prisma.user.update({ where: { id }, data: input, select: publicUserSelect });
  if (input.isActive === false || (input.role && input.role !== user.role)) await revokeUserSessions(id);
  return updated;
}

export async function resetPassword(id: string) {
  if (!(await prisma.user.findUnique({ where: { id }, select: { id: true } }))) throw notFound("사용자를 찾을 수 없습니다.");
  const password = generatePassword();
  await prisma.user.update({ where: { id }, data: { passwordHash: await hashPassword(password), mustChangePassword: true } });
  await revokeUserSessions(id);
  return password;
}

export async function deleteUser(actorId: string, id: string) {
  if (id === actorId) throw badRequest("자기 자신은 삭제할 수 없습니다.");
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, email: true } });
  if (!user) throw notFound("사용자를 찾을 수 없습니다.");
  await assertNotLastAdmin(id);
  await prisma.user.delete({ where: { id } });
  return user;
}

export async function authenticate(email: string, password: string) {
  const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!user) {
    await dummyVerify(password); // 응답 시간으로 계정 존재 여부를 추측하지 못하게
    return null;
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok || !user.isActive) return null;
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return user;
}

export async function changePassword(userId: string, current: string, next: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound();
  if (!(await verifyPassword(current, user.passwordHash))) throw badRequest("현재 비밀번호가 올바르지 않습니다.");
  if (current === next) throw badRequest("새 비밀번호는 현재 비밀번호와 달라야 합니다.");
  await prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(next), mustChangePassword: false } });
}

export type { UserRole };
