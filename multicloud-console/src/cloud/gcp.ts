import { createSign } from "node:crypto";
import type {
  ActionTarget,
  CloudConnector,
  CollectError,
  CollectScope,
  CostRow,
  DateRange,
  GcpConfig,
  GcpSecret,
  GcpServiceAccountKey,
  InventoryResult,
  NormalizedResource,
  ResourceAction,
  VerifyResult,
} from "./types";
import { CloudError, cloudFetch, errorText, lastSegment, prepareData, tagsFromObject, toDate } from "./util";

/**
 * GCP 커넥터 (Google Cloud REST API + 서비스 계정 JWT)
 *
 * 필요한 권한(프로젝트 IAM):
 *  - roles/viewer (인벤토리)
 *  - roles/bigquery.jobUser + 결제 내보내기 데이터셋의 roles/bigquery.dataViewer (비용)
 *  - roles/compute.instanceAdmin.v1 (VM 시작/중지, 선택)
 * 사용 API: Compute Engine, Cloud Storage, Cloud SQL Admin, Cloud Functions, Kubernetes Engine, BigQuery
 *
 * GCP는 비용 조회 API가 없으므로 Cloudforet의 google-cloud-cost 플러그인과 같이
 * "Cloud Billing → BigQuery 내보내기" 테이블을 조회한다.
 */
const TOKEN_URI = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const COMPUTE = "https://compute.googleapis.com/compute/v1";
const PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
/** project.dataset.table — 테이블 이름은 쿼리 파라미터로 넣을 수 없으므로 형식을 엄격히 검사(SQL 인젝션 방지) */
export const BILLING_TABLE_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]\.[A-Za-z0-9_]{1,1024}\.[A-Za-z0-9_]{1,1024}$/;

const ALLOWED_HOSTS = new Set([
  "compute.googleapis.com",
  "storage.googleapis.com",
  "sqladmin.googleapis.com",
  "cloudfunctions.googleapis.com",
  "container.googleapis.com",
  "cloudresourcemanager.googleapis.com",
  "bigquery.googleapis.com",
]);

export const GCP_VM_STATE: Record<string, string> = {
  PROVISIONING: "pending",
  STAGING: "pending",
  RUNNING: "running",
  STOPPING: "stopping",
  SUSPENDING: "stopping",
  SUSPENDED: "suspended",
  REPAIRING: "pending",
  TERMINATED: "stopped", // GCP의 TERMINATED는 "중지됨"(삭제 아님)
};

function base64url(input: string | Buffer) {
  return Buffer.from(input).toString("base64url");
}

/** 서비스 계정 키 검증. token_uri가 Google 이외 주소면 거부한다(키 JSON 조작을 통한 SSRF 방지). */
export function validateServiceAccountKey(key: unknown): GcpServiceAccountKey {
  if (!key || typeof key !== "object") throw new CloudError("GCP", "서비스 계정 키(JSON) 형식이 올바르지 않습니다.");
  const k = key as Record<string, unknown>;
  if (k.type !== undefined && k.type !== "service_account") throw new CloudError("GCP", "type이 service_account인 키만 사용할 수 있습니다.");
  if (typeof k.client_email !== "string" || !k.client_email.includes("@")) throw new CloudError("GCP", "client_email이 없습니다.");
  if (typeof k.private_key !== "string" || !k.private_key.includes("PRIVATE KEY")) throw new CloudError("GCP", "private_key가 없습니다.");
  if (k.token_uri !== undefined && k.token_uri !== TOKEN_URI) throw new CloudError("GCP", "token_uri는 https://oauth2.googleapis.com/token 이어야 합니다.");
  return k as unknown as GcpServiceAccountKey;
}

export function signJwt(key: GcpServiceAccountKey, now = Math.floor(Date.now() / 1000)) {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: key.private_key_id }));
  const claims = base64url(JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: TOKEN_URI, iat: now, exp: now + 3600 }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${base64url(signer.sign(key.private_key))}`;
}

export class GcpConnector implements CloudConnector {
  readonly provider = "GCP" as const;
  private readonly key: GcpServiceAccountKey;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly projectId: string,
    secret: GcpSecret,
    private readonly config: GcpConfig,
  ) {
    if (!PROJECT_RE.test(projectId)) throw new CloudError("GCP", "프로젝트 ID 형식이 올바르지 않습니다.");
    this.key = validateServiceAccountKey(secret.serviceAccountKey);
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt - Date.now() > 5 * 60_000) return this.token.value;
    let assertion: string;
    try {
      assertion = signJwt(this.key);
    } catch {
      throw new CloudError("GCP", "서비스 계정 private_key로 서명할 수 없습니다. 키 파일을 다시 확인하세요.");
    }
    try {
      const res = await cloudFetch<{ access_token: string; expires_in: number }>("GCP", TOKEN_URI, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
        retries: 2,
      });
      this.token = { value: res.access_token, expiresAt: Date.now() + Number(res.expires_in ?? 3600) * 1000 };
      return res.access_token;
    } catch (err) {
      throw new CloudError("GCP", `GCP 인증 실패 - ${errorText(err)}`);
    }
  }

  private async api<T>(url: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    if (!ALLOWED_HOSTS.has(new URL(url).host)) throw new CloudError("GCP", "예상하지 못한 API 주소입니다.");
    const token = await this.accessToken();
    try {
      return await cloudFetch<T>("GCP", url, {
        method: init.method,
        headers: { Authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        retries: 4,
      });
    } catch (err) {
      if (err instanceof CloudError && (err.code === "SERVICE_DISABLED" || /has not been used|is disabled/i.test(err.message))) {
        throw new CloudError("GCP", `${new URL(url).host} API가 프로젝트에서 사용 설정되어 있지 않습니다.`, err.status, "SERVICE_DISABLED");
      }
      throw err;
    }
  }

  /** pageToken 기반 목록 조회 */
  private async paged<T>(url: string, pick: (page: Record<string, unknown>) => T[]): Promise<T[]> {
    const out: T[] = [];
    let token: string | undefined;
    let pages = 0;
    do {
      const u = new URL(url);
      if (token) u.searchParams.set("pageToken", token);
      const page = await this.api<Record<string, unknown>>(u.toString());
      out.push(...pick(page));
      token = page.nextPageToken as string | undefined;
      pages++;
    } while (token && pages < 200);
    return out;
  }

  /** compute aggregatedList: { items: { "zones/xxx": { instances: [...] } } } */
  private async aggregated<T>(kind: string): Promise<T[]> {
    return this.paged<T>(`${COMPUTE}/projects/${this.projectId}/aggregated/${kind}?maxResults=500&returnPartialSuccess=true`, (page) => {
      const items = (page.items ?? {}) as Record<string, Record<string, unknown>>;
      return Object.values(items).flatMap((scoped) => (scoped[kind] as T[] | undefined) ?? []);
    });
  }

  async verify(): Promise<VerifyResult> {
    await this.accessToken();
    try {
      const proj = await this.api<{ projectId: string; name?: string; lifecycleState?: string; projectNumber?: string }>(
        `https://cloudresourcemanager.googleapis.com/v1/projects/${this.projectId}`,
      );
      return {
        externalId: proj.projectId,
        displayName: proj.name ?? proj.projectId,
        details: { state: proj.lifecycleState ?? "", projectNumber: proj.projectNumber ?? "", serviceAccount: this.key.client_email },
      };
    } catch (err) {
      // Resource Manager API가 꺼져 있어도 인증 자체는 성공했으므로 Compute API로 한 번 더 확인
      if (err instanceof CloudError && err.code === "SERVICE_DISABLED") {
        await this.api(`${COMPUTE}/projects/${this.projectId}`);
        return { externalId: this.projectId, displayName: this.projectId, details: { serviceAccount: this.key.client_email } };
      }
      throw err;
    }
  }

  async collectInventory(): Promise<InventoryResult> {
    const resources: NormalizedResource[] = [];
    const succeeded: CollectScope[] = [];
    const errors: CollectError[] = [];
    const p = this.projectId;

    const run = async (resourceType: string, fn: () => Promise<NormalizedResource[]>) => {
      try {
        resources.push(...(await fn()));
        succeeded.push({ resourceType, region: null });
      } catch (err) {
        errors.push({ scope: `${resourceType}@global`, message: errorText(err) });
      }
    };

    await Promise.all([
      run("gcp.compute.instance", async () => (await this.aggregated<GcpInstance>("instances")).map((i) => normalizeGcpInstance(i, p))),
      run("gcp.compute.disk", async () => (await this.aggregated<GcpDisk>("disks")).map((d) => normalizeGcpDisk(d, p))),
      run("gcp.compute.network", async () =>
        (await this.paged<GcpBasic>(`${COMPUTE}/projects/${p}/global/networks?maxResults=500`, (pg) => (pg.items as GcpBasic[]) ?? [])).map(
          (n) => normalizeGcpNetwork(n, p),
        ),
      ),
      run("gcp.compute.firewall", async () =>
        (await this.paged<GcpFirewall>(`${COMPUTE}/projects/${p}/global/firewalls?maxResults=500`, (pg) => (pg.items as GcpFirewall[]) ?? [])).map(
          (f) => normalizeGcpFirewall(f, p),
        ),
      ),
      run("gcp.storage.bucket", async () =>
        (
          await this.paged<GcpBucket>(`https://storage.googleapis.com/storage/v1/b?project=${p}&maxResults=1000`, (pg) => (pg.items as GcpBucket[]) ?? [])
        ).map(normalizeGcpBucket),
      ),
      run("gcp.sql.instance", async () =>
        (await this.paged<GcpSql>(`https://sqladmin.googleapis.com/v1/projects/${p}/instances`, (pg) => (pg.items as GcpSql[]) ?? [])).map(
          (s) => normalizeGcpSql(s, p),
        ),
      ),
      run("gcp.functions.function", async () =>
        (
          await this.paged<GcpFunction>(
            `https://cloudfunctions.googleapis.com/v2/projects/${p}/locations/-/functions?pageSize=500`,
            (pg) => (pg.functions as GcpFunction[]) ?? [],
          )
        ).map(normalizeGcpFunction),
      ),
      run("gcp.gke.cluster", async () => {
        const res = await this.api<{ clusters?: GcpCluster[] }>(`https://container.googleapis.com/v1/projects/${p}/locations/-/clusters`);
        return (res.clusters ?? []).map((c) => normalizeGcpCluster(c, p));
      }),
    ]);
    return { resources, succeeded, errors };
  }

  async collectCosts(range: DateRange): Promise<CostRow[]> {
    const table = this.config.billingTable?.trim();
    if (!table) throw new CloudError("GCP", "BigQuery 결제 내보내기 테이블(billingTable)이 설정되지 않아 비용을 수집할 수 없습니다.", undefined, "NO_BILLING_TABLE");
    if (!BILLING_TABLE_RE.test(table)) throw new CloudError("GCP", "billingTable 형식은 project.dataset.table 이어야 합니다.");
    const queryProject = this.config.billingQueryProjectId?.trim() || this.projectId;
    if (!PROJECT_RE.test(queryProject)) throw new CloudError("GCP", "billingQueryProjectId 형식이 올바르지 않습니다.");

    const query = buildBillingQuery(table);
    const params = [
      { name: "start", parameterType: { type: "DATE" }, parameterValue: { value: range.start } },
      { name: "end", parameterType: { type: "DATE" }, parameterValue: { value: range.end } },
      { name: "project", parameterType: { type: "STRING" }, parameterValue: { value: this.projectId } },
    ];
    const base = `https://bigquery.googleapis.com/bigquery/v2/projects/${queryProject}/queries`;
    let res = await this.api<BqQueryResponse>(base, {
      method: "POST",
      body: { query, useLegacySql: false, parameterMode: "NAMED", queryParameters: params, timeoutMs: 60_000, maxResults: 10_000 },
    });
    const rows: CostRow[] = [];
    let guard = 0;
    // 작업이 끝날 때까지 기다리고, 결과 페이지를 모두 읽는다
    while (guard++ < 200) {
      if (res.jobComplete) rows.push(...parseBigQueryCostRows(res));
      const needMore = !res.jobComplete || !!res.pageToken;
      if (!needMore) break;
      const jobId = res.jobReference?.jobId;
      if (!jobId) break;
      const u = new URL(`${base}/${encodeURIComponent(jobId)}`);
      if (res.jobReference?.location) u.searchParams.set("location", res.jobReference.location);
      if (res.jobComplete && res.pageToken) u.searchParams.set("pageToken", res.pageToken);
      u.searchParams.set("timeoutMs", "60000");
      u.searchParams.set("maxResults", "10000");
      res = await this.api<BqQueryResponse>(u.toString());
    }
    return rows;
  }

  async runAction(target: ActionTarget, action: ResourceAction): Promise<void> {
    if (target.resourceType !== "gcp.compute.instance") throw new CloudError("GCP", "이 리소스는 시작/중지를 지원하지 않습니다.");
    const zone = target.zone;
    if (!zone || !/^[a-z0-9-]+$/.test(zone) || !/^[a-z0-9-]+$/.test(target.name)) {
      throw new CloudError("GCP", "인스턴스 위치 정보를 확인할 수 없습니다.");
    }
    const op = action === "start" ? "start" : action === "stop" ? "stop" : "reset";
    await this.api(`${COMPUTE}/projects/${this.projectId}/zones/${zone}/instances/${target.name}/${op}`, { method: "POST", body: {} });
  }
}

/* ─────────────────────────── BigQuery ─────────────────────────── */

export function buildBillingQuery(table: string) {
  // 할인(credits)을 반영한 순비용. usage_start_time 기준 일별 집계.
  return `
SELECT
  FORMAT_DATE('%Y-%m-%d', DATE(usage_start_time)) AS usage_date,
  service.description AS service,
  IFNULL(location.region, IFNULL(location.location, '')) AS region,
  currency,
  SUM(cost) + SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)) AS amount
FROM \`${table}\`
WHERE usage_start_time >= TIMESTAMP(@start)
  AND usage_start_time < TIMESTAMP(@end)
  AND project.id = @project
GROUP BY usage_date, service, region, currency
HAVING ABS(amount) > 0.000001`;
}

interface BqQueryResponse {
  jobComplete?: boolean;
  jobReference?: { jobId?: string; location?: string };
  pageToken?: string;
  rows?: { f: { v: unknown }[] }[];
}

export function parseBigQueryCostRows(res: Pick<BqQueryResponse, "rows">): CostRow[] {
  return (res.rows ?? [])
    .map((r) => {
      const [date, service, region, currency, amount] = r.f.map((c) => c.v);
      return {
        date: String(date),
        service: String(service ?? "") || "기타",
        region: String(region ?? ""),
        currency: String(currency ?? "USD") || "USD",
        amount: Number(amount ?? 0),
      };
    })
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.amount !== 0);
}

/* ─────────────────────────── 정규화 ─────────────────────────── */

interface GcpBasic {
  id?: string;
  name: string;
  selfLink?: string;
  creationTimestamp?: string;
  labels?: Record<string, string>;
  [k: string]: unknown;
}
interface GcpInstance extends GcpBasic {
  zone: string;
  status?: string;
  machineType?: string;
  networkInterfaces?: { networkIP?: string; accessConfigs?: { natIP?: string }[] }[];
  metadata?: { items?: { key: string; value?: string }[] };
}
interface GcpDisk extends GcpBasic {
  zone?: string;
  region?: string;
  status?: string;
  sizeGb?: string;
  type?: string;
  users?: string[];
}
interface GcpFirewall extends GcpBasic {
  direction?: string;
  sourceRanges?: string[];
  disabled?: boolean;
}
interface GcpBucket {
  id: string;
  name: string;
  location?: string;
  storageClass?: string;
  timeCreated?: string;
  labels?: Record<string, string>;
}
interface GcpSql {
  name: string;
  region?: string;
  gceZone?: string;
  state?: string;
  databaseVersion?: string;
  settings?: { tier?: string; userLabels?: Record<string, string> };
  ipAddresses?: { type?: string; ipAddress?: string }[];
  createTime?: string;
}
interface GcpFunction {
  name: string;
  state?: string;
  buildConfig?: { runtime?: string };
  serviceConfig?: { availableMemory?: string };
  updateTime?: string;
  labels?: Record<string, string>;
}
interface GcpCluster {
  name: string;
  location?: string;
  status?: string;
  currentMasterVersion?: string;
  currentNodeCount?: number;
  createTime?: string;
  resourceLabels?: Record<string, string>;
  selfLink?: string;
}

function regionFromZone(zone: string) {
  return zone.replace(/-[a-z]$/, "");
}

export function normalizeGcpInstance(i: GcpInstance, project: string): NormalizedResource {
  const zone = lastSegment(i.zone);
  const nic = i.networkInterfaces?.[0];
  // 메타데이터 값(startup-script 등)에는 비밀이 들어 있을 수 있으므로 키 이름만 남긴다
  const metadata = i.metadata ? { ...i.metadata, items: (i.metadata.items ?? []).map((m) => ({ key: m.key })) } : undefined;
  return {
    resourceType: "gcp.compute.instance",
    category: "COMPUTE",
    resourceId: `//compute.googleapis.com/projects/${project}/zones/${zone}/instances/${i.id ?? i.name}`,
    name: i.name,
    region: regionFromZone(zone),
    zone,
    state: GCP_VM_STATE[i.status ?? ""] ?? i.status?.toLowerCase() ?? null,
    instanceType: lastSegment(i.machineType) || null,
    privateIp: nic?.networkIP ?? null,
    publicIp: nic?.accessConfigs?.find((a) => a.natIP)?.natIP ?? null,
    launchedAt: toDate(i.creationTimestamp),
    tags: tagsFromObject(i.labels),
    data: prepareData({ ...i, metadata }),
  };
}

export function normalizeGcpDisk(d: GcpDisk, project: string): NormalizedResource {
  const zone = d.zone ? lastSegment(d.zone) : null;
  const region = zone ? regionFromZone(zone) : lastSegment(d.region);
  return {
    resourceType: "gcp.compute.disk",
    category: "STORAGE",
    resourceId: `//compute.googleapis.com/projects/${project}/${zone ? `zones/${zone}` : `regions/${region}`}/disks/${d.id ?? d.name}`,
    name: d.name,
    region,
    zone,
    state: (d.users?.length ? "in-use" : "available") as string,
    instanceType: [lastSegment(d.type), d.sizeGb ? `${d.sizeGb} GiB` : null].filter(Boolean).join(" · ") || null,
    launchedAt: toDate(d.creationTimestamp),
    tags: tagsFromObject(d.labels),
    data: prepareData(d),
  };
}

export function normalizeGcpNetwork(n: GcpBasic, project: string): NormalizedResource {
  return {
    resourceType: "gcp.compute.network",
    category: "NETWORK",
    resourceId: `//compute.googleapis.com/projects/${project}/global/networks/${n.id ?? n.name}`,
    name: n.name,
    region: "global",
    state: "available",
    instanceType: n.autoCreateSubnetworks ? "자동 서브넷 모드" : "커스텀 서브넷 모드",
    launchedAt: toDate(n.creationTimestamp),
    tags: {},
    data: prepareData(n),
  };
}

export function normalizeGcpFirewall(f: GcpFirewall, project: string): NormalizedResource {
  const open = f.direction !== "EGRESS" && !f.disabled && (f.sourceRanges ?? []).includes("0.0.0.0/0");
  return {
    resourceType: "gcp.compute.firewall",
    category: "NETWORK",
    resourceId: `//compute.googleapis.com/projects/${project}/global/firewalls/${f.id ?? f.name}`,
    name: f.name,
    region: "global",
    state: f.disabled ? "disabled" : open ? "open" : "restricted",
    instanceType: [f.direction, (f.sourceRanges ?? []).slice(0, 3).join(", ")].filter(Boolean).join(" · ") || null,
    launchedAt: toDate(f.creationTimestamp),
    tags: {},
    data: prepareData(f),
  };
}

export function normalizeGcpBucket(b: GcpBucket): NormalizedResource {
  return {
    resourceType: "gcp.storage.bucket",
    category: "STORAGE",
    resourceId: `//storage.googleapis.com/${b.name}`,
    name: b.name,
    region: (b.location ?? "").toLowerCase(),
    state: "available",
    instanceType: b.storageClass ?? null,
    launchedAt: toDate(b.timeCreated),
    tags: tagsFromObject(b.labels),
    data: prepareData(b),
  };
}

export function normalizeGcpSql(s: GcpSql, project: string): NormalizedResource {
  return {
    resourceType: "gcp.sql.instance",
    category: "DATABASE",
    resourceId: `//cloudsql.googleapis.com/projects/${project}/instances/${s.name}`,
    name: s.name,
    region: s.region ?? "",
    zone: s.gceZone ?? null,
    state: s.state === "RUNNABLE" ? "available" : (s.state?.toLowerCase() ?? null),
    instanceType: [s.settings?.tier, s.databaseVersion].filter(Boolean).join(" · ") || null,
    privateIp: s.ipAddresses?.find((a) => a.type === "PRIVATE")?.ipAddress ?? null,
    publicIp: s.ipAddresses?.find((a) => a.type === "PRIMARY")?.ipAddress ?? null,
    launchedAt: toDate(s.createTime),
    tags: tagsFromObject(s.settings?.userLabels),
    data: prepareData(s),
  };
}

export function normalizeGcpFunction(f: GcpFunction): NormalizedResource {
  const m = f.name.match(/locations\/([^/]+)\/functions\/([^/]+)$/);
  return {
    resourceType: "gcp.functions.function",
    category: "SERVERLESS",
    resourceId: `//cloudfunctions.googleapis.com/${f.name}`,
    name: m?.[2] ?? f.name,
    region: m?.[1] ?? "",
    state: f.state?.toLowerCase() ?? null,
    instanceType: [f.buildConfig?.runtime, f.serviceConfig?.availableMemory].filter(Boolean).join(" · ") || null,
    launchedAt: toDate(f.updateTime),
    tags: tagsFromObject(f.labels),
    data: prepareData(f),
  };
}

export function normalizeGcpCluster(c: GcpCluster, project: string): NormalizedResource {
  const location = c.location ?? "";
  const isZone = /-[a-z]$/.test(location);
  return {
    resourceType: "gcp.gke.cluster",
    category: "CONTAINER",
    resourceId: `//container.googleapis.com/projects/${project}/locations/${location}/clusters/${c.name}`,
    name: c.name,
    region: isZone ? regionFromZone(location) : location,
    zone: isZone ? location : null,
    state: c.status?.toLowerCase() ?? null,
    instanceType: [c.currentMasterVersion ? `Kubernetes ${c.currentMasterVersion}` : null, c.currentNodeCount != null ? `노드 ${c.currentNodeCount}개` : null]
      .filter(Boolean)
      .join(" · "),
    launchedAt: toDate(c.createTime),
    tags: tagsFromObject(c.resourceLabels),
    // masterAuth(클러스터 인증서/클라이언트 키)는 prepareData에서 제거된다
    data: prepareData(c),
  };
}
