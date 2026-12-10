/**
 * 데모 데이터 생성/삭제 (클라우드 자격증명 없이 화면을 둘러보기 위한 용도)
 *
 *   npm run demo:seed     # 데모 프로젝트·계정·리소스·비용·예산·알림 생성
 *   npm run demo:clear    # 데모 데이터만 삭제 (실제 계정은 건드리지 않음)
 *
 * 데모 계정은 config.demo=true 로 표시되고 자동 수집이 꺼져 있다.
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { today as todayInTz } from "@/server/costs";
import { Prisma } from "@/generated/prisma/client";
import type { Provider, ResourceCategory } from "@/generated/prisma/enums";

const DEMO_PROJECTS = ["[데모] 커머스 서비스", "[데모] 데이터 플랫폼", "[데모] 사내 시스템"];

// 결정적 의사난수 (실행할 때마다 같은 데이터)
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T,>(arr: readonly T[]) => arr[Math.floor(rand() * arr.length)]!;
const int = (min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;

async function clear() {
  const accounts = await prisma.cloudAccount.findMany({ where: { config: { path: ["demo"], equals: true } }, select: { id: true } });
  await prisma.alert.deleteMany({ where: { OR: [{ accountId: { in: accounts.map((a) => a.id) } }, { dedupeKey: { startsWith: "demo:" } }] } });
  await prisma.cloudAccount.deleteMany({ where: { id: { in: accounts.map((a) => a.id) } } });
  await prisma.budget.deleteMany({ where: { name: { startsWith: "[데모]" } } });
  await prisma.project.deleteMany({ where: { name: { in: DEMO_PROJECTS } } });
  console.log(`✔ 데모 계정 ${accounts.length}개와 관련 데이터를 삭제했습니다.`);
}

interface DemoAccount {
  name: string;
  provider: Provider;
  externalId: string;
  project: number;
  regions: string[];
  scale: number;
}

const ACCOUNTS: DemoAccount[] = [
  { name: "커머스-운영 (AWS)", provider: "AWS", externalId: "123456789012", project: 0, regions: ["ap-northeast-2", "us-east-1"], scale: 1.6 },
  { name: "데이터-분석 (AWS)", provider: "AWS", externalId: "210987654321", project: 1, regions: ["ap-northeast-2"], scale: 1.0 },
  { name: "커머스-DR (Azure)", provider: "AZURE", externalId: "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b", project: 0, regions: ["koreacentral", "japaneast"], scale: 0.7 },
  { name: "사내-그룹웨어 (Azure)", provider: "AZURE", externalId: "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d", project: 2, regions: ["koreacentral"], scale: 0.5 },
  { name: "ML-학습 (GCP)", provider: "GCP", externalId: "demo-ml-training", project: 1, regions: ["asia-northeast3", "us-central1"], scale: 1.2 },
  { name: "사내-포털 (GCP)", provider: "GCP", externalId: "demo-intra-portal", project: 2, regions: ["asia-northeast3"], scale: 0.4 },
];

const TYPES: Record<Provider, { type: string; category: ResourceCategory; specs: string[]; states: string[]; count: number; prefix: string }[]> = {
  AWS: [
    { type: "aws.ec2.instance", category: "COMPUTE", specs: ["t3.medium", "m6i.large", "c6i.xlarge", "r6g.large"], states: ["running", "running", "running", "stopped"], count: 14, prefix: "web" },
    { type: "aws.ec2.volume", category: "STORAGE", specs: ["gp3 · 100 GiB", "gp3 · 500 GiB", "io2 · 200 GiB"], states: ["in-use", "in-use", "available"], count: 16, prefix: "vol" },
    { type: "aws.s3.bucket", category: "STORAGE", specs: [""], states: ["available"], count: 6, prefix: "bucket" },
    { type: "aws.ec2.vpc", category: "NETWORK", specs: ["10.0.0.0/16", "10.10.0.0/16"], states: ["available"], count: 2, prefix: "vpc" },
    { type: "aws.ec2.security-group", category: "NETWORK", specs: ["인바운드 3개 규칙", "인바운드 5개 규칙"], states: ["restricted", "restricted", "open"], count: 6, prefix: "sg" },
    { type: "aws.rds.instance", category: "DATABASE", specs: ["db.r6g.large · mysql 8.0", "db.t4g.medium · postgres 16"], states: ["available"], count: 3, prefix: "db" },
    { type: "aws.lambda.function", category: "SERVERLESS", specs: ["nodejs22.x · 512 MB", "python3.13 · 256 MB"], states: ["active"], count: 8, prefix: "fn" },
    { type: "aws.eks.cluster", category: "CONTAINER", specs: ["Kubernetes 1.33"], states: ["active"], count: 1, prefix: "eks" },
  ],
  AZURE: [
    { type: "azure.compute.vm", category: "COMPUTE", specs: ["Standard_D2s_v5", "Standard_B2ms", "Standard_E4s_v5"], states: ["running", "running", "deallocated"], count: 8, prefix: "vm" },
    { type: "azure.compute.disk", category: "STORAGE", specs: ["Premium_LRS · 128 GiB", "StandardSSD_LRS · 64 GiB"], states: ["attached", "attached", "unattached"], count: 9, prefix: "disk" },
    { type: "azure.storage.account", category: "STORAGE", specs: ["StorageV2 · Standard_LRS"], states: ["succeeded"], count: 3, prefix: "st" },
    { type: "azure.network.vnet", category: "NETWORK", specs: ["10.20.0.0/16"], states: ["succeeded"], count: 2, prefix: "vnet" },
    { type: "azure.network.nsg", category: "NETWORK", specs: ["보안 규칙 4개"], states: ["restricted", "open"], count: 3, prefix: "nsg" },
    { type: "azure.postgresql.flexible-server", category: "DATABASE", specs: ["Standard_D2ds_v5 · PostgreSQL 16"], states: ["ready"], count: 1, prefix: "psql" },
    { type: "azure.web.function-app", category: "SERVERLESS", specs: ["functionapp,linux"], states: ["running"], count: 3, prefix: "func" },
    { type: "azure.aks.cluster", category: "CONTAINER", specs: ["Kubernetes 1.32 · 노드 3개"], states: ["running"], count: 1, prefix: "aks" },
  ],
  GCP: [
    { type: "gcp.compute.instance", category: "COMPUTE", specs: ["e2-standard-4", "n2-highmem-8", "g2-standard-8"], states: ["running", "running", "stopped"], count: 10, prefix: "gce" },
    { type: "gcp.compute.disk", category: "STORAGE", specs: ["pd-balanced · 200 GiB", "pd-ssd · 500 GiB"], states: ["in-use", "in-use", "available"], count: 10, prefix: "pd" },
    { type: "gcp.storage.bucket", category: "STORAGE", specs: ["STANDARD", "NEARLINE"], states: ["available"], count: 5, prefix: "gcs" },
    { type: "gcp.compute.network", category: "NETWORK", specs: ["커스텀 서브넷 모드"], states: ["available"], count: 1, prefix: "net" },
    { type: "gcp.compute.firewall", category: "NETWORK", specs: ["INGRESS · 10.0.0.0/8", "INGRESS · 0.0.0.0/0"], states: ["restricted", "open"], count: 4, prefix: "fw" },
    { type: "gcp.sql.instance", category: "DATABASE", specs: ["db-custom-2-7680 · POSTGRES_16"], states: ["available"], count: 2, prefix: "sql" },
    { type: "gcp.functions.function", category: "SERVERLESS", specs: ["python312 · 512Mi"], states: ["active"], count: 4, prefix: "cf" },
    { type: "gcp.gke.cluster", category: "CONTAINER", specs: ["Kubernetes 1.33 · 노드 4개"], states: ["running"], count: 1, prefix: "gke" },
  ],
};

const SERVICES: Record<Provider, [string, number][]> = {
  AWS: [
    ["Amazon Elastic Compute Cloud - Compute", 120],
    ["Amazon Relational Database Service", 60],
    ["Amazon Simple Storage Service", 18],
    ["EC2 - Other", 22],
    ["Amazon Elastic Kubernetes Service", 7],
    ["AWS Lambda", 4],
    ["Amazon CloudFront", 9],
    ["Amazon Virtual Private Cloud", 6],
  ],
  AZURE: [
    ["Virtual Machines", 75],
    ["Storage", 12],
    ["Azure Database for PostgreSQL", 28],
    ["Azure Kubernetes Service", 10],
    ["Bandwidth", 5],
    ["Functions", 2],
  ],
  GCP: [
    ["Compute Engine", 95],
    ["Cloud Storage", 14],
    ["Cloud SQL", 30],
    ["Kubernetes Engine", 9],
    ["Vertex AI", 40],
    ["Networking", 6],
  ],
};

async function seedAll() {
  await clear();
  const projects = [];
  for (const name of DEMO_PROJECTS) {
    projects.push(await prisma.project.create({ data: { name, description: "데모 데이터 (npm run demo:clear 로 삭제)" } }));
  }
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  for (const a of ACCOUNTS) {
    const id = randomUUID();
    const account = await prisma.cloudAccount.create({
      data: {
        id,
        name: a.name,
        provider: a.provider,
        externalId: a.externalId,
        projectId: projects[a.project]!.id,
        regions: a.provider === "AWS" ? a.regions : [],
        encryptedSecret: encryptSecret({ demo: true }, `cloud-account:${id}`),
        secretHint: "데모 계정 (자격증명 없음)",
        config: { demo: true },
        status: a.name.includes("그룹웨어") ? "ERROR" : "ACTIVE",
        statusMessage: a.name.includes("그룹웨어") ? "데모: 클라이언트 시크릿이 만료되었습니다 (AADSTS7000222)" : "데모 계정",
        lastVerifiedAt: now,
        collectInventory: false,
        collectCost: false,
        inventoryIntervalMin: 0,
        lastInventoryAt: new Date(now.getTime() - int(5, 50) * 60_000),
        lastCostAt: new Date(now.getTime() - int(1, 6) * 3600_000),
      },
    });

    // 리소스
    const resources: Prisma.ResourceCreateManyInput[] = [];
    for (const t of TYPES[a.provider]) {
      const count = Math.max(1, Math.round(t.count * a.scale));
      for (let i = 1; i <= count; i++) {
        const region = t.type.endsWith(".bucket") || t.type.includes("network") || t.type.includes("firewall") ? (a.provider === "GCP" ? "global" : a.regions[0]!) : pick(a.regions);
        const zone = t.category === "COMPUTE" ? `${region}${a.provider === "AZURE" ? "" : pick(["a", "b", "c"])}` : null;
        const name = `${a.externalId.slice(0, 4).replace(/\W/g, "")}-${t.prefix}-${String(i).padStart(2, "0")}`;
        const env = pick(["prod", "prod", "stage", "dev"]);
        const isVm = t.category === "COMPUTE";
        resources.push({
          accountId: account.id,
          provider: a.provider,
          category: t.category,
          resourceType: t.type,
          resourceId: `demo://${a.provider.toLowerCase()}/${a.externalId}/${t.type}/${name}`,
          name,
          region,
          zone: a.provider === "AZURE" && isVm ? pick(["1", "2", "3"]) : zone,
          state: pick(t.states),
          instanceType: t.specs[0] ? pick(t.specs) : null,
          privateIp: isVm || t.category === "DATABASE" ? `10.${int(0, 30)}.${int(0, 255)}.${int(2, 254)}` : null,
          publicIp: isVm && rand() > 0.6 ? `3.${int(30, 120)}.${int(0, 255)}.${int(1, 254)}` : null,
          launchedAt: new Date(now.getTime() - int(3, 700) * 86_400_000),
          tags: { env, owner: pick(["platform", "data", "commerce", "it"]), "cost-center": pick(["CC-100", "CC-200", "CC-300"]) },
          data: { demo: true, note: "데모 데이터입니다. 실제 계정을 연결하면 공급자 API 원본 응답이 여기에 표시됩니다." },
          firstSeenAt: new Date(now.getTime() - int(1, 90) * 86_400_000),
          lastSeenAt: account.lastInventoryAt!,
        });
      }
    }
    // 최근 삭제된 리소스 몇 개
    resources.push({
      accountId: account.id,
      provider: a.provider,
      category: "COMPUTE",
      resourceType: TYPES[a.provider][0]!.type,
      resourceId: `demo://${a.externalId}/deleted-1`,
      name: "old-batch-worker",
      region: a.regions[0]!,
      state: "terminated",
      tags: { env: "dev" },
      data: { demo: true },
      lastSeenAt: new Date(now.getTime() - 3 * 86_400_000),
      deletedAt: new Date(now.getTime() - 2 * 86_400_000),
    });
    await prisma.resource.createMany({ data: resources });

    // 비용 (최근 120일): 서비스별 기본 단가 × 계정 규모 × 요일/추세 변동
    const costs: Prisma.CostRecordCreateManyInput[] = [];
    const currency = a.provider === "AZURE" && a.name.includes("그룹웨어") ? "KRW" : "USD";
    const krw = 0.00069;
    for (let d = 120; d >= 1; d--) {
      const date = new Date(today.getTime() - d * 86_400_000);
      const weekday = date.getUTCDay();
      const trend = 1 + (120 - d) * 0.0025; // 완만한 증가 추세
      const weekly = weekday === 0 || weekday === 6 ? 0.82 : 1;
      for (const [service, base] of SERVICES[a.provider]) {
        let usd = base * a.scale * trend * weekly * (0.85 + rand() * 0.3);
        if (service === "Vertex AI" && d < 12) usd *= 2.4; // 최근 급증 (예산 알림 데모)
        const amount = currency === "KRW" ? usd / krw : usd;
        costs.push({
          accountId: account.id,
          provider: a.provider,
          date,
          service,
          region: pick(a.regions),
          currency,
          amount: new Prisma.Decimal(amount.toFixed(6)),
          amountBase: new Prisma.Decimal(usd.toFixed(6)),
        });
      }
    }
    // 같은 (날짜, 서비스, 리전) 중복 제거
    const seen = new Set<string>();
    await prisma.costRecord.createMany({
      data: costs.filter((c) => {
        const k = `${(c.date as Date).toISOString()}|${c.service}|${c.region}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }),
    });

    // 작업 이력
    for (let i = 0; i < 4; i++) {
      const created = new Date(now.getTime() - (i * 60 + int(1, 30)) * 60_000);
      const failed = a.name.includes("그룹웨어") && i === 0;
      await prisma.collectionJob.create({
        data: {
          accountId: account.id,
          type: i % 2 === 0 ? "INVENTORY" : "COST",
          trigger: i === 3 ? "MANUAL" : "SCHEDULE",
          status: failed ? "FAILED" : i === 1 && a.provider === "AWS" ? "PARTIAL" : "SUCCEEDED",
          createdAt: created,
          startedAt: created,
          finishedAt: new Date(created.getTime() + int(8, 90) * 1000),
          message: failed ? "Azure 인증 실패 - AADSTS7000222: The provided client secret keys are expired." : i % 2 === 0 ? `리소스 ${resources.length}개 (신규 0, 삭제 0)` : "비용 수집 완료 (데모)",
          errors: i === 1 && a.provider === "AWS" ? [{ scope: "aws.eks.cluster@us-east-1", message: "AccessDeniedException: eks:ListClusters 권한 없음" }] : [],
        },
      });
    }
  }

  // 예산: 오늘이 몇 일이든 화면이 알림 내용과 맞도록 이번 달 누적 비용을 기준으로 금액을 정한다
  // (전사 ≈ 55% 정상, 커머스 ≈ 85% 주의, ML ≈ 112% 초과)
  const all = await prisma.cloudAccount.findMany({ where: { config: { path: ["demo"], equals: true } } });
  const ml = all.find((a) => a.externalId === "demo-ml-training")!;
  const monthStart = new Date(`${todayInTz().slice(0, 7)}-01T00:00:00Z`);
  const mtd = async (where: Prisma.CostRecordWhereInput) =>
    Number((await prisma.costRecord.aggregate({ where: { ...where, date: { gte: monthStart } }, _sum: { amountBase: true } }))._sum.amountBase ?? 0);
  const budgetFor = (spent: number, ratio: number) => new Prisma.Decimal(Math.max(100, Math.round(spent / ratio / 100) * 100));
  const demoIds = all.map((a) => a.id);
  await prisma.budget.createMany({
    data: [
      { name: "[데모] 전사 월 예산", amount: budgetFor(await mtd({ accountId: { in: demoIds } }), 0.55), thresholds: [80, 100] },
      {
        name: "[데모] 커머스 서비스",
        projectId: projects[0]!.id,
        amount: budgetFor(await mtd({ account: { projectId: projects[0]!.id } }), 0.85),
        thresholds: [70, 80, 100],
      },
      { name: "[데모] ML 학습", accountId: ml.id, amount: budgetFor(await mtd({ accountId: ml.id }), 1.12), thresholds: [80, 100] },
    ],
  });

  // 알림
  const gw = all.find((a) => a.name.includes("그룹웨어"))!;
  await prisma.alert.createMany({
    data: [
      {
        severity: "CRITICAL",
        source: "budget",
        accountId: ml.id,
        title: "예산 100% 도달: [데모] ML 학습",
        message: "계정 \"ML-학습 (GCP)\" 이번 달 비용이 예산을 초과했습니다. Vertex AI 사용량이 최근 12일간 2.4배 증가했습니다.",
        dedupeKey: "demo:budget-ml",
      },
      {
        severity: "WARNING",
        source: "collector",
        accountId: gw.id,
        title: "인벤토리 수집 실패: 사내-그룹웨어 (Azure)",
        message: "[AZURE] Azure 인증 실패 - AADSTS7000222: The provided client secret keys are expired.",
        dedupeKey: "demo:collector-gw",
      },
      {
        severity: "WARNING",
        source: "budget",
        title: "예산 80% 도달: [데모] 커머스 서비스",
        message: "프로젝트 \"[데모] 커머스 서비스\" 이번 달 비용이 예산의 80%를 넘었습니다.",
        status: "ACKNOWLEDGED",
        acknowledgedBy: "ops@example.com",
        acknowledgedAt: new Date(now.getTime() - 3600_000),
        dedupeKey: "demo:budget-commerce",
      },
    ],
  });

  const rc = await prisma.resource.count({ where: { account: { config: { path: ["demo"], equals: true } } } });
  console.log(`✔ 데모 데이터 생성: 프로젝트 ${projects.length}개, 계정 ${ACCOUNTS.length}개, 리소스 ${rc}개, 비용 120일, 예산 3개, 알림 3개`);
}

(process.argv.includes("--clear") ? clear() : seedAll())
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
