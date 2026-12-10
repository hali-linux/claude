import { api, authorize, json } from "@/lib/http";
import { prisma } from "@/lib/db";
import { notFound } from "@/lib/errors";

type Ctx = { params: Promise<{ id: string }> };

export const GET = api<Ctx>(async (req, { params }) => {
  await authorize(req, "read");
  const { id } = await params;
  const job = await prisma.collectionJob.findUnique({
    where: { id },
    include: { account: { select: { id: true, name: true, provider: true } }, requestedBy: { select: { name: true, email: true } } },
  });
  if (!job) throw notFound("작업을 찾을 수 없습니다.");
  return json({ job });
});
