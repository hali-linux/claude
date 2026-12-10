import { NextResponse } from "next/server";
import { api, requestMeta } from "@/lib/http";
import { clearSessionCookie, readSessionToken, revokeSessionToken, validateSessionToken } from "@/lib/session";
import { audit } from "@/server/audit";

export const POST = api(async (req) => {
  const token = readSessionToken(req);
  const session = await validateSessionToken(token);
  await revokeSessionToken(token);
  if (session) await audit(session.user, "auth.logout", { type: "user", id: session.user.id }, {}, requestMeta(req));
  const res = NextResponse.json({ ok: true });
  clearSessionCookie(res);
  return res;
});
