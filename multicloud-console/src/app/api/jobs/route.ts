import { z } from "zod";
import { api, authorize, json, parseQuery } from "@/lib/http";
import { prisma } from "@/lib/db";

const query = z.object({
  accountId: z.string().max(64).optional(),
  status: z.enum(["QUEUED", "RUNNING", "SUCCEEDED", "PARTIAL", "FAILED", "CANCELED"]).optional().catch(undefined),
  take: z.coerce.number().int().min(1).max(500).optional().catch(undefined),
});

export const GET = api(async (req) => {
  await authorize(req, "read");
  const q = parseQuery(req, query);
  const jobs = await prisma.collectionJob.findMany({
    where: { accountId: q.accountId, status: q.status },
    orderBy: { createdAt: "desc" },
    take: q.take ?? 100,
    include: { account: { select: { id: true, name: true, provider: true } }, requestedBy: { select: { name: true, email: true } } },
  });
  return json({ jobs });
});
