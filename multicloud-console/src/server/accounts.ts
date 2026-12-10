import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { badRequest, conflict, notFound, upstreamError } from "@/lib/errors";
import { createConnector } from "@/cloud";
import { BILLING_TABLE_RE, validateServiceAccountKey } from "@/cloud/gcp";
import { CloudError, errorText } from "@/cloud/util";
import type { AccountDescriptor, AwsConfig, AwsSecret, AzureConfig, AzureSecret, CloudConnector, GcpConfig, GcpSecret } from "@/cloud/types";
import type { CloudAccount, Prisma } from "@/generated/prisma/client";

/**
 * 클라우드 계정(Cloudforet Service Account) 관리.
 * 자격증명은 공급자별로 검증한 뒤 AES-256-GCM으로 암호화해 저장하며, API 응답으로 절대 돌려주지 않는다.
 */

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AWS_REGION = /^[a-z]{2}(-gov|-iso[a-z]?)?-[a-z]+-\d$/;
const optionalStr = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

const common = {
  name: z.string().trim().min(1, "계정 이름을 입력해주세요.").max(80),
  projectId: z.string().nullish(),
  collectInventory: z.boolean().default(true),
  collectCost: z.boolean().default(true),
  inventoryIntervalMin: z.coerce.number().int().min(0).max(24 * 60).default(60),
};

const awsCreate = z.object({
  provider: z.literal("AWS"),
  ...common,
  externalId: z.string().trim().regex(/^\d{12}$/, "AWS 계정 ID는 12자리 숫자입니다."),
  regions: z.array(z.string().regex(AWS_REGION, "리전 코드가 올바르지 않습니다.")).max(40).default([]),
  credentials: z.object({
    accessKeyId: optionalStr(128).refine((v) => !v || /^(AKIA|ASIA)[A-Z0-9]{12,}$/.test(v), "Access Key ID 형식이 올바르지 않습니다."),
    secretAccessKey: optionalStr(256),
  }),
  config: z
    .object({
      roleArn: optionalStr(2048).refine((v) => !v || /^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]+$/.test(v), "Role ARN 형식이 올바르지 않습니다."),
      roleExternalId: optionalStr(1224),
      homeRegion: optionalStr(32).refine((v) => !v || AWS_REGION.test(v), "기본 리전 코드가 올바르지 않습니다."),
    })
    .prefault({}),
});

const azureCreate = z.object({
  provider: z.literal("AZURE"),
  ...common,
  externalId: z.string().trim().regex(GUID, "구독 ID 형식이 올바르지 않습니다 (GUID)."),
  regions: z.array(z.string()).max(0).default([]),
  credentials: z.object({ clientSecret: optionalStr(1024) }),
  config: z.object({
    tenantId: z.string().trim().min(3, "테넌트 ID를 입력해주세요.").max(255),
    clientId: z.string().trim().regex(GUID, "클라이언트(앱) ID 형식이 올바르지 않습니다 (GUID)."),
  }),
});

const gcpCreate = z.object({
  provider: z.literal("GCP"),
  ...common,
  externalId: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, "GCP 프로젝트 ID 형식이 올바르지 않습니다."),
  regions: z.array(z.string()).max(0).default([]),
  credentials: z.object({ serviceAccountKey: optionalStr(20_000) }),
  config: z
    .object({
      billingTable: optionalStr(300).refine((v) => !v || BILLING_TABLE_RE.test(v), "결제 테이블은 project.dataset.table 형식이어야 합니다."),
      billingQueryProjectId: optionalStr(64),
    })
    .prefault({}),
});

export const accountInputSchema = z.discriminatedUnion("provider", [awsCreate, azureCreate, gcpCreate]);
export type AccountInput = z.infer<typeof accountInputSchema>;

/** 입력에서 저장할 비밀/설정/표시용 힌트를 만든다. 수정 시 비밀을 비워두면 기존 값을 유지한다. */
function buildSecret(input: AccountInput, existing: unknown | null): { secret: unknown; hint: string | null; config: Record<string, unknown> } {
  switch (input.provider) {
    case "AWS": {
      const prev = (existing ?? {}) as AwsSecret;
      const c = input.credentials;
      let secret: AwsSecret;
      if (c.accessKeyId || c.secretAccessKey) {
        if (!c.accessKeyId || !c.secretAccessKey) throw badRequest("Access Key ID와 Secret Access Key를 함께 입력해주세요.");
        secret = { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey };
      } else {
        // 신규 등록에서 키를 비우면 서버의 IAM Role(Instance Profile)을 사용
        secret = existing ? prev : {};
      }
      const config: AwsConfig = { ...input.config };
      const hint = secret.accessKeyId ? `${secret.accessKeyId.slice(0, 4)}****${secret.accessKeyId.slice(-4)}` : "서버 IAM Role (Instance Profile)";
      return { secret, hint, config: config as Record<string, unknown> };
    }
    case "AZURE": {
      const prev = existing as AzureSecret | null;
      const clientSecret = input.credentials.clientSecret ?? prev?.clientSecret;
      if (!clientSecret) throw badRequest("클라이언트 시크릿을 입력해주세요.");
      const config: AzureConfig = { tenantId: input.config.tenantId, clientId: input.config.clientId };
      return { secret: { clientSecret } satisfies AzureSecret, hint: `시크릿 ****${clientSecret.slice(-4)}`, config: config as unknown as Record<string, unknown> };
    }
    case "GCP": {
      const prev = existing as GcpSecret | null;
      let key = prev?.serviceAccountKey;
      if (input.credentials.serviceAccountKey) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(input.credentials.serviceAccountKey);
        } catch {
          throw badRequest("서비스 계정 키는 JSON 형식이어야 합니다.");
        }
        try {
          key = validateServiceAccountKey(parsed);
        } catch (err) {
          throw badRequest(errorText(err));
        }
      }
      if (!key) throw badRequest("서비스 계정 키(JSON)를 입력해주세요.");
      // 필요한 필드만 저장 (불필요한 필드는 버린다)
      const slim = {
        type: "service_account",
        project_id: key.project_id,
        private_key_id: key.private_key_id,
        private_key: key.private_key,
        client_email: key.client_email,
      };
      const config: GcpConfig = { ...input.config, clientEmail: key.client_email };
      return { secret: { serviceAccountKey: slim } satisfies GcpSecret, hint: key.client_email, config: config as Record<string, unknown> };
    }
  }
}

const aad = (id: string) => `cloud-account:${id}`;

/** 데모 데이터(scripts/demo-seed.ts)로 만든 계정: 실제 클라우드 API를 호출하지 않는다 */
export function isDemoAccount(account: Pick<CloudAccount, "config">) {
  return (account.config as { demo?: unknown } | null)?.demo === true;
}

export function readSecret(account: Pick<CloudAccount, "id" | "encryptedSecret">): unknown {
  return decryptSecret(account.encryptedSecret, aad(account.id));
}

export function connectorFor(account: CloudAccount): CloudConnector {
  const descriptor: AccountDescriptor = {
    provider: account.provider,
    externalId: account.externalId,
    regions: account.regions,
    config: account.config,
  };
  return createConnector(descriptor, readSecret(account));
}

async function assertProject(projectId: string | null | undefined) {
  if (!projectId) return null;
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!p) throw badRequest("프로젝트를 찾을 수 없습니다.");
  return p.id;
}

export async function createAccount(input: AccountInput) {
  const dup = await prisma.cloudAccount.findUnique({
    where: { provider_externalId: { provider: input.provider, externalId: input.externalId } },
    select: { id: true },
  });
  if (dup) throw conflict("이미 등록된 클라우드 계정입니다.");
  const projectId = await assertProject(input.projectId);
  const id = randomUUID();
  const { secret, hint, config } = buildSecret(input, null);
  const now = new Date();
  return prisma.cloudAccount.create({
    data: {
      id,
      name: input.name,
      provider: input.provider,
      externalId: input.externalId,
      projectId,
      regions: input.regions,
      encryptedSecret: encryptSecret(secret, aad(id)),
      secretHint: hint,
      config: config as Prisma.InputJsonValue,
      collectInventory: input.collectInventory,
      collectCost: input.collectCost,
      inventoryIntervalMin: input.inventoryIntervalMin,
      // 등록 직후 바로 첫 수집이 돌도록 예약
      nextInventoryAt: input.collectInventory ? now : null,
      nextCostAt: input.collectCost ? now : null,
    },
  });
}

export async function updateAccount(id: string, input: AccountInput) {
  const account = await prisma.cloudAccount.findUnique({ where: { id } });
  if (!account) throw notFound("클라우드 계정을 찾을 수 없습니다.");
  if (isDemoAccount(account)) throw badRequest("데모 계정은 수정할 수 없습니다. 'mcc-cli demo-clear'로 정리한 뒤 실제 계정을 등록해주세요.");
  if (account.provider !== input.provider || account.externalId !== input.externalId) {
    throw badRequest("공급자와 계정 ID는 변경할 수 없습니다. 새 계정으로 등록해주세요.");
  }
  const projectId = await assertProject(input.projectId);
  const { secret, hint, config } = buildSecret(input, readSecret(account));
  const credentialsChanged = Object.values(input.credentials).some(Boolean);
  const updated = await prisma.cloudAccount.update({
    where: { id },
    data: {
      name: input.name,
      projectId,
      regions: input.regions,
      encryptedSecret: encryptSecret(secret, aad(id)),
      secretHint: hint,
      config: config as Prisma.InputJsonValue,
      collectInventory: input.collectInventory,
      collectCost: input.collectCost,
      inventoryIntervalMin: input.inventoryIntervalMin,
      ...(credentialsChanged ? { status: "PENDING", statusMessage: null } : {}),
      ...(input.collectInventory && !account.nextInventoryAt ? { nextInventoryAt: new Date() } : {}),
      ...(input.collectCost && !account.nextCostAt ? { nextCostAt: new Date() } : {}),
    },
  });
  return { account: updated, credentialsChanged };
}

/** 연결 테스트: 공급자 API로 인증하고, 입력한 계정 ID와 실제 ID가 같은지 확인한다. */
export async function verifyAccount(id: string) {
  const account = await prisma.cloudAccount.findUnique({ where: { id } });
  if (!account) throw notFound("클라우드 계정을 찾을 수 없습니다.");
  if (isDemoAccount(account)) throw badRequest("데모 계정은 실제 클라우드에 연결하지 않습니다.");
  try {
    const result = await connectorFor(account).verify();
    const same =
      account.provider === "AZURE"
        ? result.externalId.toLowerCase() === account.externalId.toLowerCase()
        : result.externalId === account.externalId;
    if (!same) {
      throw new CloudError(account.provider, `자격증명은 유효하지만 계정 ID가 다릅니다. (입력: ${account.externalId}, 실제: ${result.externalId})`);
    }
    const updated = await prisma.cloudAccount.update({
      where: { id },
      data: {
        status: account.status === "DISABLED" ? "DISABLED" : "ACTIVE",
        statusMessage: result.displayName ? `연결됨: ${result.displayName}` : "연결됨",
        lastVerifiedAt: new Date(),
      },
    });
    return { ok: true as const, account: updated, result };
  } catch (err) {
    const message = errorText(err);
    const updated = await prisma.cloudAccount.update({
      where: { id },
      data: { status: account.status === "DISABLED" ? "DISABLED" : "ERROR", statusMessage: message.slice(0, 1000), lastVerifiedAt: new Date() },
    });
    return { ok: false as const, account: updated, message };
  }
}

export async function setAccountEnabled(id: string, enabled: boolean) {
  const account = await prisma.cloudAccount.findUnique({ where: { id } });
  if (!account) throw notFound("클라우드 계정을 찾을 수 없습니다.");
  return prisma.cloudAccount.update({
    where: { id },
    data: enabled
      ? { status: "PENDING", statusMessage: null, nextInventoryAt: new Date(), nextCostAt: new Date() }
      : { status: "DISABLED", statusMessage: "관리자가 비활성화함" },
  });
}

export async function deleteAccount(id: string) {
  const account = await prisma.cloudAccount.findUnique({ where: { id }, select: { id: true, name: true, provider: true, externalId: true } });
  if (!account) throw notFound("클라우드 계정을 찾을 수 없습니다.");
  await prisma.cloudAccount.delete({ where: { id } });
  return account;
}

/** API 응답용: 비밀 필드를 제외한 계정 정보 */
export function publicAccount(a: CloudAccount & { project?: { id: string; name: string } | null; _count?: { resources: number } }) {
  const { encryptedSecret: _secret, ...rest } = a;
  return rest;
}

export function wrapCloudError(err: unknown): never {
  if (err instanceof CloudError) throw upstreamError(err.message);
  throw err;
}
