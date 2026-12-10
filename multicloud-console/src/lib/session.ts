import "server-only";
import type { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "./db";
import { env } from "./env";
import { hashToken, randomToken } from "./crypto";
import { forbidden, unauthorized } from "./errors";
import type { UserRole } from "@/generated/prisma/enums";

/**
 * DB 세션 기반 인증.
 *  - 로그아웃/비밀번호 변경/계정 비활성화 시 즉시 세션을 무효화할 수 있다(JWT는 만료 전까지 폐기 불가).
 *  - 클라우드 자격증명을 다루는 콘솔이므로 기본 세션 시간은 12시간으로 짧게 둔다(사용 중이면 연장).
 * 쿠키: HttpOnly + SameSite=Lax + (HTTPS면) Secure, __Host- 접두사
 */
export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  mustChangePassword: boolean;
}

const RENEW_THRESHOLD_MS = 10 * 60 * 1000; // 10분에 한 번만 만료 시각 연장(DB 쓰기 최소화)

export function isSecureCookie() {
  return env().APP_URL.startsWith("https://");
}

export function sessionCookieName() {
  return isSecureCookie() ? "__Host-mcc_session" : "mcc_session";
}

function maxAgeMs() {
  return env().SESSION_MAX_AGE_HOURS * 60 * 60 * 1000;
}

export async function createSession(userId: string, meta: { userAgent?: string | null; ip?: string | null } = {}) {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + maxAgeMs());
  await prisma.session.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      expiresAt,
      userAgent: meta.userAgent?.slice(0, 255),
      ip: meta.ip?.slice(0, 64),
    },
  });
  return { token, expiresAt };
}

export function setSessionCookie(res: NextResponse, token: string, expiresAt: Date) {
  res.cookies.set(sessionCookieName(), token, {
    httpOnly: true,
    secure: isSecureCookie(),
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export function clearSessionCookie(res: NextResponse) {
  res.cookies.set(sessionCookieName(), "", { httpOnly: true, secure: isSecureCookie(), sameSite: "lax", path: "/", maxAge: 0 });
}

export async function validateSessionToken(token: string | undefined | null): Promise<{ user: AuthUser; sessionId: string } | null> {
  if (!token || token.length > 128) return null;
  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { select: { id: true, name: true, email: true, role: true, isActive: true, mustChangePassword: true } } },
  });
  if (!session) return null;
  const now = Date.now();
  if (session.expiresAt.getTime() <= now || !session.user.isActive) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => {});
    return null;
  }
  // 슬라이딩 만료: 사용 중인 세션은 자동 연장
  if (now - session.lastUsedAt.getTime() > RENEW_THRESHOLD_MS) {
    await prisma.session
      .update({ where: { id: session.id }, data: { lastUsedAt: new Date(now), expiresAt: new Date(now + maxAgeMs()) } })
      .catch(() => {});
  }
  const { isActive: _ignored, ...user } = session.user;
  return { user, sessionId: session.id };
}

export function readSessionToken(req: NextRequest): string | undefined {
  return req.cookies.get(sessionCookieName())?.value;
}

/** Route Handler용: 로그인 필수. 비밀번호 변경이 강제된 사용자는 비밀번호 변경 API만 쓸 수 있다. */
export async function requireUser(req: NextRequest, opts: { allowPasswordChangePending?: boolean } = {}): Promise<AuthUser> {
  const user = (await validateSessionToken(readSessionToken(req)))?.user;
  if (!user) throw unauthorized();
  if (user.mustChangePassword && !opts.allowPasswordChangePending) {
    throw forbidden("초기 비밀번호를 먼저 변경해주세요.");
  }
  return user;
}

/** Server Component용: 현재 로그인 사용자 */
export async function getCurrentUser(): Promise<AuthUser | null> {
  const store = await cookies();
  return (await validateSessionToken(store.get(sessionCookieName())?.value))?.user ?? null;
}

export async function revokeSessionToken(token: string | undefined) {
  if (!token) return;
  await prisma.session.deleteMany({ where: { tokenHash: hashToken(token) } });
}

export async function revokeUserSessions(userId: string, keepToken?: string) {
  await prisma.session.deleteMany({
    where: { userId, ...(keepToken ? { NOT: { tokenHash: hashToken(keepToken) } } : {}) },
  });
}
