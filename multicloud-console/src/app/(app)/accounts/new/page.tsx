import { requirePageUser } from "@/lib/page-context";
import { prisma } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { AccountForm } from "../account-form";
import type { ProviderKey } from "@/cloud/types";

export const metadata = { title: "클라우드 계정 등록" };

export default async function NewAccountPage({ searchParams }: { searchParams: Promise<{ provider?: string }> }) {
  await requirePageUser("account:manage");
  const sp = await searchParams;
  const provider: ProviderKey = sp.provider === "AZURE" || sp.provider === "GCP" ? sp.provider : "AWS";
  const projects = await prisma.project.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } });
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="클라우드 계정 등록" description="자격증명은 AES-256-GCM으로 암호화해 저장하며, 등록 즉시 연결 테스트를 실행합니다." />
      <AccountForm
        projects={projects}
        initial={{
          provider,
          name: "",
          externalId: "",
          projectId: null,
          regions: [],
          collectInventory: true,
          collectCost: true,
          inventoryIntervalMin: 60,
          config: {},
        }}
      />
    </div>
  );
}
