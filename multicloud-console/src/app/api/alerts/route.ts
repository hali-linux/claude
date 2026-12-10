import { z } from "zod";
import { api, authorize, json, parseQuery } from "@/lib/http";
import { prisma } from "@/lib/db";

const query = z.object({
  status: z.enum(["OPEN", "ACKNOWLEDGED", "RESOLVED", "ACTIVE"]).optional().catch(undefined),
  take: z.coerce.number().int().min(1).max(500).optional().catch(undefined),
});

export const GET = api(async (req) => {
  await authorize(req, "read");
  const q = parseQuery(req, query);
  const status = q.status ?? "ACTIVE";
  const alerts = await prisma.alert.findMany({
    where: status === "ACTIVE" ? { status: { in: ["OPEN", "ACKNOWLEDGED"] } } : { status },
    orderBy: { createdAt: "desc" },
    take: q.take ?? 200,
    include: { account: { select: { id: true, name: true, provider: true } } },
  });
  return json({ alerts });
});
