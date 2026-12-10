import { z } from "zod";
import { api, authorize, json, parseJson, requestMeta } from "@/lib/http";
import { prisma } from "@/lib/db";
import { notFound } from "@/lib/errors";
import { audit } from "@/server/audit";

type Ctx = { params: Promise<{ id: string }> };
const schema = z.object({ status: z.enum(["ACKNOWLEDGED", "RESOLVED"]) });

/** 알림 확인(담당자 지정) / 해결 */
export const PATCH = api<Ctx>(async (req, { params }) => {
  const user = await authorize(req, "alert:manage");
  const { id } = await params;
  const { status } = await parseJson(req, schema);
  const alert = await prisma.alert.findUnique({ where: { id }, select: { id: true, status: true } });
  if (!alert) throw notFound("알림을 찾을 수 없습니다.");
  const updated = await prisma.alert.update({
    where: { id },
    data:
      status === "ACKNOWLEDGED"
        ? { status, acknowledgedBy: user.email, acknowledgedAt: new Date() }
        : { status, resolvedAt: new Date(), acknowledgedBy: alert.status === "OPEN" ? user.email : undefined },
  });
  await audit(user, status === "ACKNOWLEDGED" ? "alert.acknowledge" : "alert.resolve", { type: "alert", id }, {}, requestMeta(req));
  return json({ alert: updated });
});
