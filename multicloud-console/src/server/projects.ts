import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { conflict, notFound } from "@/lib/errors";
import { costBreakdown, monthRange, today } from "./costs";

/** 프로젝트: 클라우드 계정을 업무/서비스 단위로 묶는다 (Cloudforet Project). */
export const projectInputSchema = z.object({
  name: z.string().trim().min(1, "프로젝트 이름을 입력해주세요.").max(80),
  description: z
    .string()
    .trim()
    .max(500)
    .optional()
    .transform((v) => (v ? v : null)),
});

export async function listProjects() {
  const [projects, resourceCounts, costs] = await Promise.all([
    prisma.project.findMany({
      orderBy: { name: "asc" },
      include: { accounts: { select: { id: true, name: true, provider: true, status: true } } },
    }),
    prisma.$queryRaw<{ projectId: string; count: bigint }[]>`
      SELECT a."projectId" AS "projectId", COUNT(r."id") AS count
      FROM "Resource" r JOIN "CloudAccount" a ON a."id" = r."accountId"
      WHERE r."deletedAt" IS NULL AND a."projectId" IS NOT NULL
      GROUP BY a."projectId"`,
    costBreakdown(monthRange(today()), "project"),
  ]);
  const countBy = new Map(resourceCounts.map((r) => [r.projectId, Number(r.count)]));
  const costBy = new Map(costs.map((c) => [c.group, c.amount]));
  return projects.map((p) => ({
    ...p,
    resourceCount: countBy.get(p.id) ?? 0,
    monthCost: costBy.get(p.name) ?? 0,
  }));
}

export async function createProject(input: z.infer<typeof projectInputSchema>) {
  if (await prisma.project.findUnique({ where: { name: input.name }, select: { id: true } })) throw conflict("같은 이름의 프로젝트가 있습니다.");
  return prisma.project.create({ data: input });
}

export async function updateProject(id: string, input: z.infer<typeof projectInputSchema>) {
  if (!(await prisma.project.findUnique({ where: { id }, select: { id: true } }))) throw notFound("프로젝트를 찾을 수 없습니다.");
  const dup = await prisma.project.findUnique({ where: { name: input.name }, select: { id: true } });
  if (dup && dup.id !== id) throw conflict("같은 이름의 프로젝트가 있습니다.");
  return prisma.project.update({ where: { id }, data: input });
}

/** 프로젝트를 삭제해도 소속 계정은 남고 "프로젝트 없음"이 된다. 프로젝트 예산은 함께 삭제된다. */
export async function deleteProject(id: string) {
  const p = await prisma.project.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!p) throw notFound("프로젝트를 찾을 수 없습니다.");
  await prisma.project.delete({ where: { id } });
  return p;
}
