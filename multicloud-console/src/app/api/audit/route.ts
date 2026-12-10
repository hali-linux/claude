import { z } from "zod";
import { api, authorize, json, parseQuery } from "@/lib/http";
import { prisma } from "@/lib/db";

const query = z.object({
  action: z.string().max(80).optional(),
  user: z.string().max(255).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
});

export const GET = api(async (req) => {
  await authorize(req, "audit:read");
  const q = parseQuery(req, query);
  const page = q.page ?? 1;
  const where = {
    ...(q.action ? { action: q.action } : {}),
    ...(q.user ? { userEmail: { contains: q.user, mode: "insensitive" as const } } : {}),
  };
  const [logs, total] = await Promise.all([
    prisma.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * 100, take: 100 }),
    prisma.auditLog.count({ where }),
  ]);
  return json({ logs, total, page });
});
