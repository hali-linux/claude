import { notFound, redirect } from "next/navigation";
import { requirePageUser } from "@/lib/page-context";
import { prisma } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { AccountForm } from "../../account-form";
import type { ProviderKey } from "@/cloud/types";

export const metadata = { title: "클라우드 계정 수정" };

/** 비밀이 아닌 설정값만 폼에 채운다 (자격증명은 절대 내려보내지 않음) */
const EDITABLE_CONFIG = ["roleArn", "roleExternalId", "homeRegion", "tenantId", "clientId", "billingTable", "billingQueryProjectId"];

export default async function EditAccountPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePageUser("account:manage");
  const { id } = await params;
  const [account, projects] = await Promise.all([
    prisma.cloudAccount.findUnique({ where: { id } }),
    prisma.project.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  if (!account) notFound();
  const cfg = (account.config ?? {}) as Record<string, unknown>;
  if (cfg.demo === true) redirect(`/accounts/${id}`);
  const config: Record<string, string> = {};
  for (const k of EDITABLE_CONFIG) if (typeof cfg[k] === "string") config[k] = cfg[k] as string;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={`${account.name} 수정`} description="자격증명 칸을 비워두면 기존 자격증명을 그대로 사용합니다." />
      <AccountForm
        projects={projects}
        initial={{
          id: account.id,
          provider: account.provider as ProviderKey,
          name: account.name,
          externalId: account.externalId,
          projectId: account.projectId,
          regions: account.regions,
          collectInventory: account.collectInventory,
          collectCost: account.collectCost,
          inventoryIntervalMin: account.inventoryIntervalMin,
          config,
          secretHint: account.secretHint,
        }}
      />
    </div>
  );
}
