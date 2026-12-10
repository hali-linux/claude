import { NextResponse } from "next/server";
import { z } from "zod";
import { api, clientIp, parseJson, requestMeta } from "@/lib/http";
import { unauthorized } from "@/lib/errors";
import { rateLimit, resetRateLimit, RULES } from "@/lib/rate-limit";
import { createSession, setSessionCookie } from "@/lib/session";
import { audit } from "@/server/audit";
import { authenticate } from "@/server/users";

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(3).max(255),
  password: z.string().min(1).max(200),
});

export const POST = api(
  async (req) => {
    const { email, password } = await parseJson(req, loginSchema);
    // IP 단위 + 계정 단위 두 가지로 제한 → 무차별 대입(Brute force) 공격 방어
    const ip = clientIp(req);
    rateLimit(`login:ip:${ip}`, { limit: RULES.login.limit * 3, windowMs: RULES.login.windowMs });
    const accountKey = `login:acct:${email}`;
    rateLimit(accountKey, RULES.login);
    const user = await authenticate(email, password);
    if (!user) {
      await audit(null, "auth.login_failed", { type: "user", id: email }, {}, { ip });
      throw unauthorized("이메일 또는 비밀번호가 올바르지 않습니다.");
    }
    resetRateLimit(accountKey);
    const meta = requestMeta(req);
    const { token, expiresAt } = await createSession(user.id, meta);
    await audit(user, "auth.login", { type: "user", id: user.id }, {}, meta);
    const res = NextResponse.json({
      user: { id: user.id, name: user.name, email: user.email, role: user.role, mustChangePassword: user.mustChangePassword },
    });
    setSessionCookie(res, token, expiresAt);
    return res;
  },
  { fallbackMessage: "로그인에 실패했습니다. 잠시 후 다시 시도해주세요." },
);
