import {
  DescribeRegionsCommand,
  EC2Client,
  RebootInstancesCommand,
  StartInstancesCommand,
  StopInstancesCommand,
  paginateDescribeInstances,
  paginateDescribeSecurityGroups,
  paginateDescribeVolumes,
  paginateDescribeVpcs,
  type Instance,
  type SecurityGroup,
  type Volume,
  type Vpc,
} from "@aws-sdk/client-ec2";
import { S3Client, paginateListBuckets, type Bucket } from "@aws-sdk/client-s3";
import { RDSClient, paginateDescribeDBInstances, type DBInstance } from "@aws-sdk/client-rds";
import { LambdaClient, paginateListFunctions, type FunctionConfiguration } from "@aws-sdk/client-lambda";
import { DescribeClusterCommand, EKSClient, paginateListClusters, type Cluster } from "@aws-sdk/client-eks";
import { AssumeRoleCommand, GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { CostExplorerClient, GetCostAndUsageCommand, type GetCostAndUsageCommandOutput } from "@aws-sdk/client-cost-explorer";
import type { AwsCredentialIdentity, AwsCredentialIdentityProvider } from "@smithy/types";
import type {
  ActionTarget,
  AwsConfig,
  AwsSecret,
  CloudConnector,
  CollectError,
  CollectOptions,
  CollectScope,
  CostRow,
  DateRange,
  InventoryResult,
  NormalizedResource,
  ResourceAction,
  VerifyResult,
} from "./types";
import { CloudError, errorText, mapLimit, prepareData, tagsFromList, toDate } from "./util";

/**
 * AWS 커넥터 (AWS SDK for JavaScript v3)
 *
 * 필요한 IAM 권한(읽기 전용 + 선택 기능):
 *  - ReadOnlyAccess 관리형 정책 (또는 ec2:Describe*, s3:ListAllMyBuckets, rds:Describe*, lambda:List*, eks:ListClusters, eks:DescribeCluster)
 *  - 비용: ce:GetCostAndUsage
 *  - VM 제어(선택): ec2:StartInstances, ec2:StopInstances, ec2:RebootInstances
 */
const DEFAULT_HOME_REGION = "us-east-1";
const REGION_CONCURRENCY = 4;

export const AWS_VM_STATE: Record<string, string> = {
  pending: "pending",
  running: "running",
  "shutting-down": "stopping",
  stopping: "stopping",
  stopped: "stopped",
  terminated: "terminated",
};

export class AwsConnector implements CloudConnector {
  readonly provider = "AWS" as const;
  private readonly homeRegion: string;
  private credentialsProvider: AwsCredentialIdentityProvider | AwsCredentialIdentity | undefined;
  private accountIdCache: string | null = null;

  constructor(
    private readonly accountId: string,
    secret: AwsSecret,
    private readonly config: AwsConfig,
  ) {
    this.homeRegion = config.homeRegion || DEFAULT_HOME_REGION;
    const base =
      secret.accessKeyId && secret.secretAccessKey
        ? { accessKeyId: secret.accessKeyId, secretAccessKey: secret.secretAccessKey }
        : undefined; // 비어 있으면 SDK 기본 체인(서버의 IAM Instance Profile 등)을 사용
    this.credentialsProvider = config.roleArn ? this.assumeRoleProvider(base, config) : base;
  }

  /** AssumeRole 임시 자격증명을 만료 5분 전까지 캐시하는 Provider */
  private assumeRoleProvider(base: AwsCredentialIdentity | undefined, config: AwsConfig): AwsCredentialIdentityProvider {
    let cached: AwsCredentialIdentity | null = null;
    return async () => {
      if (cached?.expiration && cached.expiration.getTime() - Date.now() > 5 * 60_000) return cached;
      const sts = new STSClient({ region: this.homeRegion, credentials: base, ...this.clientOptions() });
      const out = await sts.send(
        new AssumeRoleCommand({
          RoleArn: config.roleArn,
          RoleSessionName: "multicloud-console",
          ExternalId: config.roleExternalId || undefined,
          DurationSeconds: 3600,
        }),
      );
      const c = out.Credentials;
      if (!c?.AccessKeyId || !c.SecretAccessKey) throw new CloudError("AWS", "AssumeRole 응답에 자격증명이 없습니다.");
      cached = { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken, expiration: c.Expiration };
      return cached;
    };
  }

  private clientOptions() {
    const sec = Number(process.env.CLOUD_HTTP_TIMEOUT_SEC ?? 30);
    return {
      maxAttempts: 4,
      requestHandler: { requestTimeout: sec * 1000, connectionTimeout: 10_000 },
    };
  }

  private opts(region: string) {
    return { region, credentials: this.credentialsProvider, ...this.clientOptions() };
  }

  async verify(): Promise<VerifyResult> {
    try {
      const sts = new STSClient(this.opts(this.homeRegion));
      const id = await sts.send(new GetCallerIdentityCommand({}));
      if (!id.Account) throw new CloudError("AWS", "계정 ID를 확인할 수 없습니다.");
      this.accountIdCache = id.Account;
      return { externalId: id.Account, displayName: `AWS ${id.Account}`, details: { arn: id.Arn ?? "" } };
    } catch (err) {
      throw new CloudError("AWS", `AWS 인증 실패 - ${errorText(err)}`);
    }
  }

  private async resolveAccountId() {
    if (this.accountIdCache) return this.accountIdCache;
    if (/^\d{12}$/.test(this.accountId)) return (this.accountIdCache = this.accountId);
    return (await this.verify()).externalId;
  }

  async listRegions(): Promise<string[]> {
    const ec2 = new EC2Client(this.opts(this.homeRegion));
    const out = await ec2.send(new DescribeRegionsCommand({ AllRegions: false }));
    return (out.Regions ?? []).map((r) => r.RegionName!).filter(Boolean).sort();
  }

  async collectInventory(opts: CollectOptions): Promise<InventoryResult> {
    const accountId = await this.resolveAccountId();
    const resources: NormalizedResource[] = [];
    const succeeded: CollectScope[] = [];
    const errors: CollectError[] = [];

    let regions = opts.regions;
    if (regions.length === 0) {
      try {
        regions = await this.listRegions();
      } catch (err) {
        throw new CloudError("AWS", `리전 목록 조회 실패 - ${errorText(err)}`);
      }
    }
    opts.log?.(`AWS 리전 ${regions.length}개 수집: ${regions.join(", ")}`);

    // 하나의 범위(리소스 타입 × 리전)를 수집하고 성공/실패를 기록한다
    const run = async (resourceType: string, region: string | null, fn: () => Promise<NormalizedResource[]>) => {
      try {
        const items = await fn();
        resources.push(...items);
        succeeded.push({ resourceType, region });
      } catch (err) {
        errors.push({ scope: `${resourceType}@${region ?? "global"}`, message: errorText(err) });
      }
    };

    await run("aws.s3.bucket", null, () => this.listBuckets());

    await mapLimit(regions, REGION_CONCURRENCY, async (region) => {
      await Promise.all([
        run("aws.ec2.instance", region, () => this.listInstances(region, accountId)),
        run("aws.ec2.volume", region, () => this.listVolumes(region, accountId)),
        run("aws.ec2.vpc", region, () => this.listVpcs(region, accountId)),
        run("aws.ec2.security-group", region, () => this.listSecurityGroups(region, accountId)),
        run("aws.rds.instance", region, () => this.listDbInstances(region)),
        run("aws.lambda.function", region, () => this.listFunctions(region)),
        run("aws.eks.cluster", region, () => this.listEksClusters(region)),
      ]);
    });

    return { resources, succeeded, errors };
  }

  private async listInstances(region: string, accountId: string) {
    const ec2 = new EC2Client(this.opts(region));
    const out: NormalizedResource[] = [];
    for await (const page of paginateDescribeInstances({ client: ec2, pageSize: 500 }, {})) {
      for (const r of page.Reservations ?? []) for (const i of r.Instances ?? []) out.push(normalizeEc2Instance(i, region, accountId));
    }
    return out;
  }

  private async listVolumes(region: string, accountId: string) {
    const ec2 = new EC2Client(this.opts(region));
    const out: NormalizedResource[] = [];
    for await (const page of paginateDescribeVolumes({ client: ec2, pageSize: 500 }, {})) {
      for (const v of page.Volumes ?? []) out.push(normalizeVolume(v, region, accountId));
    }
    return out;
  }

  private async listVpcs(region: string, accountId: string) {
    const ec2 = new EC2Client(this.opts(region));
    const out: NormalizedResource[] = [];
    for await (const page of paginateDescribeVpcs({ client: ec2, pageSize: 500 }, {})) {
      for (const v of page.Vpcs ?? []) out.push(normalizeVpc(v, region, accountId));
    }
    return out;
  }

  private async listSecurityGroups(region: string, accountId: string) {
    const ec2 = new EC2Client(this.opts(region));
    const out: NormalizedResource[] = [];
    for await (const page of paginateDescribeSecurityGroups({ client: ec2, pageSize: 500 }, {})) {
      for (const g of page.SecurityGroups ?? []) out.push(normalizeSecurityGroup(g, region, accountId));
    }
    return out;
  }

  private async listDbInstances(region: string) {
    const rds = new RDSClient(this.opts(region));
    const out: NormalizedResource[] = [];
    for await (const page of paginateDescribeDBInstances({ client: rds, pageSize: 100 }, {})) {
      for (const db of page.DBInstances ?? []) out.push(normalizeDbInstance(db, region));
    }
    return out;
  }

  private async listFunctions(region: string) {
    const lambda = new LambdaClient(this.opts(region));
    const out: NormalizedResource[] = [];
    for await (const page of paginateListFunctions({ client: lambda, pageSize: 50 }, {})) {
      for (const f of page.Functions ?? []) out.push(normalizeFunction(f, region));
    }
    return out;
  }

  private async listEksClusters(region: string) {
    const eks = new EKSClient(this.opts(region));
    const names: string[] = [];
    for await (const page of paginateListClusters({ client: eks, pageSize: 100 }, {})) names.push(...(page.clusters ?? []));
    const clusters = await mapLimit(names, 4, async (name) => (await eks.send(new DescribeClusterCommand({ name }))).cluster);
    return clusters.filter((c): c is Cluster => !!c).map((c) => normalizeEksCluster(c, region));
  }

  private async listBuckets() {
    const s3 = new S3Client(this.opts(this.homeRegion));
    const out: NormalizedResource[] = [];
    for await (const page of paginateListBuckets({ client: s3, pageSize: 1000 }, {})) {
      for (const b of page.Buckets ?? []) out.push(normalizeBucket(b));
    }
    return out;
  }

  async collectCosts(range: DateRange): Promise<CostRow[]> {
    const accountId = await this.resolveAccountId();
    // Cost Explorer는 전역 서비스(us-east-1 엔드포인트). 요청당 0.01 USD 과금되므로 페이지 수를 최소화한다.
    const ce = new CostExplorerClient(this.opts("us-east-1"));
    const rows: CostRow[] = [];
    let token: string | undefined;
    let pages = 0;
    do {
      let out: GetCostAndUsageCommandOutput;
      try {
        out = await ce.send(
          new GetCostAndUsageCommand({
            TimePeriod: { Start: range.start, End: range.end },
            Granularity: "DAILY",
            Metrics: ["UnblendedCost"],
            GroupBy: [
              { Type: "DIMENSION", Key: "SERVICE" },
              { Type: "DIMENSION", Key: "REGION" },
            ],
            // 조직(Organizations) 관리 계정이면 연결된 모든 계정 비용이 나오므로 이 계정 것만 필터링
            Filter: { Dimensions: { Key: "LINKED_ACCOUNT", Values: [accountId] } },
            NextPageToken: token,
          }),
        );
      } catch (err) {
        throw new CloudError("AWS", `Cost Explorer 조회 실패 - ${errorText(err)}`);
      }
      rows.push(...parseAwsCostResponse(out));
      token = out.NextPageToken;
      pages++;
    } while (token && pages < 50);
    return rows;
  }

  async runAction(target: ActionTarget, action: ResourceAction): Promise<void> {
    if (target.resourceType !== "aws.ec2.instance") throw new CloudError("AWS", "이 리소스는 시작/중지를 지원하지 않습니다.");
    const instanceId = (target.data as Instance | null)?.InstanceId ?? target.resourceId.split("/").pop();
    if (!instanceId?.startsWith("i-")) throw new CloudError("AWS", "인스턴스 ID를 확인할 수 없습니다.");
    const ec2 = new EC2Client(this.opts(target.region));
    try {
      if (action === "start") await ec2.send(new StartInstancesCommand({ InstanceIds: [instanceId] }));
      else if (action === "stop") await ec2.send(new StopInstancesCommand({ InstanceIds: [instanceId] }));
      else await ec2.send(new RebootInstancesCommand({ InstanceIds: [instanceId] }));
    } catch (err) {
      throw new CloudError("AWS", `EC2 ${action} 실패 - ${errorText(err)}`);
    }
  }
}

/* ─────────────────────────── 정규화 (테스트 가능하도록 export) ─────────────────────────── */

function nameTag(tags: Record<string, string>, fallback: string) {
  return tags.Name || tags.name || fallback;
}

export function normalizeEc2Instance(i: Instance, region: string, accountId: string): NormalizedResource {
  const tags = tagsFromList(i.Tags);
  const id = i.InstanceId ?? "unknown";
  return {
    resourceType: "aws.ec2.instance",
    category: "COMPUTE",
    resourceId: `arn:aws:ec2:${region}:${accountId}:instance/${id}`,
    name: nameTag(tags, id),
    region,
    zone: i.Placement?.AvailabilityZone ?? null,
    state: AWS_VM_STATE[i.State?.Name ?? ""] ?? i.State?.Name ?? null,
    instanceType: i.InstanceType ?? null,
    privateIp: i.PrivateIpAddress ?? null,
    publicIp: i.PublicIpAddress ?? null,
    launchedAt: toDate(i.LaunchTime),
    tags,
    data: prepareData(i),
  };
}

export function normalizeVolume(v: Volume, region: string, accountId: string): NormalizedResource {
  const tags = tagsFromList(v.Tags);
  const id = v.VolumeId ?? "unknown";
  return {
    resourceType: "aws.ec2.volume",
    category: "STORAGE",
    resourceId: `arn:aws:ec2:${region}:${accountId}:volume/${id}`,
    name: nameTag(tags, id),
    region,
    zone: v.AvailabilityZone ?? null,
    state: v.State ?? null,
    instanceType: [v.VolumeType, v.Size != null ? `${v.Size} GiB` : null].filter(Boolean).join(" · ") || null,
    launchedAt: toDate(v.CreateTime),
    tags,
    data: prepareData(v),
  };
}

export function normalizeVpc(v: Vpc, region: string, accountId: string): NormalizedResource {
  const tags = tagsFromList(v.Tags);
  const id = v.VpcId ?? "unknown";
  return {
    resourceType: "aws.ec2.vpc",
    category: "NETWORK",
    resourceId: `arn:aws:ec2:${region}:${accountId}:vpc/${id}`,
    name: nameTag(tags, id),
    region,
    state: v.State ?? null,
    instanceType: v.CidrBlock ?? null,
    tags,
    data: prepareData(v),
  };
}

export function normalizeSecurityGroup(g: SecurityGroup, region: string, accountId: string): NormalizedResource {
  const tags = tagsFromList(g.Tags);
  const id = g.GroupId ?? "unknown";
  const openToWorld = (g.IpPermissions ?? []).some((p) => (p.IpRanges ?? []).some((r) => r.CidrIp === "0.0.0.0/0"));
  return {
    resourceType: "aws.ec2.security-group",
    category: "NETWORK",
    resourceId: `arn:aws:ec2:${region}:${accountId}:security-group/${id}`,
    name: g.GroupName ?? id,
    region,
    state: openToWorld ? "open" : "restricted",
    instanceType: `인바운드 ${g.IpPermissions?.length ?? 0}개 규칙`,
    tags,
    data: prepareData(g),
  };
}

export function normalizeDbInstance(db: DBInstance, region: string): NormalizedResource {
  const tags = tagsFromList(db.TagList);
  return {
    resourceType: "aws.rds.instance",
    category: "DATABASE",
    resourceId: db.DBInstanceArn ?? `rds:${region}:${db.DBInstanceIdentifier}`,
    name: db.DBInstanceIdentifier ?? "unknown",
    region,
    zone: db.AvailabilityZone ?? null,
    state: db.DBInstanceStatus ?? null,
    instanceType: [db.DBInstanceClass, db.Engine && `${db.Engine} ${db.EngineVersion ?? ""}`.trim()].filter(Boolean).join(" · ") || null,
    launchedAt: toDate(db.InstanceCreateTime),
    tags,
    data: prepareData(db),
  };
}

export function normalizeFunction(f: FunctionConfiguration, region: string): NormalizedResource {
  return {
    resourceType: "aws.lambda.function",
    category: "SERVERLESS",
    resourceId: f.FunctionArn ?? `lambda:${region}:${f.FunctionName}`,
    name: f.FunctionName ?? "unknown",
    region,
    state: (f.State ?? "active").toLowerCase(),
    instanceType: [f.Runtime, f.MemorySize ? `${f.MemorySize} MB` : null].filter(Boolean).join(" · ") || null,
    launchedAt: toDate(f.LastModified),
    tags: {},
    // Environment(환경변수)는 prepareData에서 제거된다
    data: prepareData(f),
  };
}

export function normalizeEksCluster(c: Cluster, region: string): NormalizedResource {
  return {
    resourceType: "aws.eks.cluster",
    category: "CONTAINER",
    resourceId: c.arn ?? `eks:${region}:${c.name}`,
    name: c.name ?? "unknown",
    region,
    state: c.status?.toLowerCase() ?? null,
    instanceType: c.version ? `Kubernetes ${c.version}` : null,
    launchedAt: toDate(c.createdAt),
    tags: c.tags ?? {},
    data: prepareData({ ...c, certificateAuthority: undefined }),
  };
}

export function normalizeBucket(b: Bucket): NormalizedResource {
  return {
    resourceType: "aws.s3.bucket",
    category: "STORAGE",
    resourceId: `arn:aws:s3:::${b.Name}`,
    name: b.Name ?? "unknown",
    region: b.BucketRegion ?? "",
    state: "available",
    launchedAt: toDate(b.CreationDate),
    tags: {},
    data: prepareData(b),
  };
}

export function parseAwsCostResponse(out: Pick<GetCostAndUsageCommandOutput, "ResultsByTime">): CostRow[] {
  const rows: CostRow[] = [];
  for (const r of out.ResultsByTime ?? []) {
    const date = r.TimePeriod?.Start;
    if (!date) continue;
    for (const g of r.Groups ?? []) {
      const m = g.Metrics?.UnblendedCost;
      const amount = Number(m?.Amount ?? 0);
      if (!amount) continue;
      const [service, region] = g.Keys ?? [];
      rows.push({
        date,
        service: service || "기타",
        region: region && region !== "NoRegion" ? region : "",
        currency: m?.Unit || "USD",
        amount,
      });
    }
  }
  return rows;
}
