import type {
  ActionTarget,
  AzureConfig,
  AzureSecret,
  CloudConnector,
  CollectError,
  CollectScope,
  CostRow,
  DateRange,
  InventoryResult,
  NormalizedResource,
  ResourceAction,
  ResourceCategoryKey,
  VerifyResult,
} from "./types";
import { CloudError, addDays, cloudFetch, errorText, lastSegment, lower, prepareData, tagsFromObject, toDate } from "./util";

/**
 * Azure 커넥터 (Azure Resource Manager REST API + OAuth2 client credentials)
 *
 * SDK 대신 REST를 직접 호출해 설치 용량을 줄이고, 호출 내용을 투명하게 유지한다.
 * 필요한 권한(구독 범위 역할 할당):
 *  - Reader (인벤토리)
 *  - Cost Management Reader (비용)
 *  - Virtual Machine Contributor (VM 시작/중지, 선택)
 */
const LOGIN = "https://login.microsoftonline.com";
const ARM = "https://management.azure.com";

const TENANT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|^[a-z0-9][a-z0-9.-]{1,250}\.[a-z]{2,}$/i;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ArmList<T> {
  value?: T[];
  nextLink?: string;
}

interface ArmResource {
  id: string;
  name: string;
  type?: string;
  kind?: string;
  location?: string;
  zones?: string[];
  tags?: Record<string, string>;
  sku?: { name?: string; tier?: string };
  properties?: Record<string, unknown>;
}

/** 수집 대상 리소스 정의 (경로, API 버전, 정규화 방식) */
interface ArmCollector {
  resourceType: string;
  category: ResourceCategoryKey;
  provider: string;
  apiVersion: string;
  spec?: (r: ArmResource) => string | null;
  state?: (r: ArmResource) => string | null;
  createdAt?: (r: ArmResource) => unknown;
  /** 하나의 ARM 목록이 여러 리소스 타입으로 나뉠 때 (예: Web App / Function App) */
  typeOf?: (r: ArmResource) => { resourceType: string; category: ResourceCategoryKey };
}

const p = (r: ArmResource, key: string) => r.properties?.[key];

const COLLECTORS: ArmCollector[] = [
  {
    resourceType: "azure.compute.disk",
    category: "STORAGE",
    provider: "Microsoft.Compute/disks",
    apiVersion: "2024-03-02",
    spec: (r) => [r.sku?.name, p(r, "diskSizeGB") != null ? `${p(r, "diskSizeGB")} GiB` : null].filter(Boolean).join(" · ") || null,
    state: (r) => lower(p(r, "diskState") as string),
    createdAt: (r) => p(r, "timeCreated"),
  },
  {
    resourceType: "azure.storage.account",
    category: "STORAGE",
    provider: "Microsoft.Storage/storageAccounts",
    apiVersion: "2023-05-01",
    spec: (r) => [r.kind, r.sku?.name].filter(Boolean).join(" · ") || null,
    state: (r) => lower(p(r, "provisioningState") as string),
    createdAt: (r) => p(r, "creationTime"),
  },
  {
    resourceType: "azure.network.vnet",
    category: "NETWORK",
    provider: "Microsoft.Network/virtualNetworks",
    apiVersion: "2024-05-01",
    spec: (r) => ((p(r, "addressSpace") as { addressPrefixes?: string[] } | undefined)?.addressPrefixes ?? []).join(", ") || null,
    state: (r) => lower(p(r, "provisioningState") as string),
  },
  {
    resourceType: "azure.network.nsg",
    category: "NETWORK",
    provider: "Microsoft.Network/networkSecurityGroups",
    apiVersion: "2024-05-01",
    spec: (r) => `보안 규칙 ${((p(r, "securityRules") as unknown[]) ?? []).length}개`,
    state: (r) => {
      const rules = (p(r, "securityRules") as { properties?: Record<string, unknown> }[]) ?? [];
      const open = rules.some(
        (x) =>
          x.properties?.direction === "Inbound" &&
          x.properties?.access === "Allow" &&
          ["*", "0.0.0.0/0", "Internet", "Any"].includes(String(x.properties?.sourceAddressPrefix)),
      );
      return open ? "open" : "restricted";
    },
  },
  {
    resourceType: "azure.network.public-ip",
    category: "NETWORK",
    provider: "Microsoft.Network/publicIPAddresses",
    apiVersion: "2024-05-01",
    spec: (r) => [r.sku?.name, p(r, "publicIPAllocationMethod")].filter(Boolean).join(" · ") || null,
    state: (r) => (p(r, "ipConfiguration") ? "associated" : "unassociated"),
  },
  {
    resourceType: "azure.sql.server",
    category: "DATABASE",
    provider: "Microsoft.Sql/servers",
    apiVersion: "2021-11-01",
    spec: (r) => (p(r, "version") ? `SQL Server ${p(r, "version")}` : "SQL Server"),
    state: (r) => lower(p(r, "state") as string),
  },
  {
    resourceType: "azure.postgresql.flexible-server",
    category: "DATABASE",
    provider: "Microsoft.DBforPostgreSQL/flexibleServers",
    apiVersion: "2022-12-01",
    spec: (r) => [r.sku?.name, p(r, "version") ? `PostgreSQL ${p(r, "version")}` : null].filter(Boolean).join(" · ") || null,
    state: (r) => lower(p(r, "state") as string),
  },
  {
    resourceType: "azure.mysql.flexible-server",
    category: "DATABASE",
    provider: "Microsoft.DBforMySQL/flexibleServers",
    apiVersion: "2023-12-30",
    spec: (r) => [r.sku?.name, p(r, "version") ? `MySQL ${p(r, "version")}` : null].filter(Boolean).join(" · ") || null,
    state: (r) => lower(p(r, "state") as string),
  },
  {
    resourceType: "azure.web.app",
    category: "SERVERLESS",
    provider: "Microsoft.Web/sites",
    apiVersion: "2023-12-01",
    spec: (r) => r.kind ?? null,
    state: (r) => lower(p(r, "state") as string),
    typeOf: (r) =>
      (r.kind ?? "").includes("functionapp")
        ? { resourceType: "azure.web.function-app", category: "SERVERLESS" }
        : { resourceType: "azure.web.app", category: "SERVERLESS" },
  },
  {
    resourceType: "azure.aks.cluster",
    category: "CONTAINER",
    provider: "Microsoft.ContainerService/managedClusters",
    apiVersion: "2024-09-01",
    spec: (r) => {
      const pools = (p(r, "agentPoolProfiles") as { count?: number }[]) ?? [];
      const nodes = pools.reduce((s, x) => s + (x.count ?? 0), 0);
      return [p(r, "kubernetesVersion") ? `Kubernetes ${p(r, "kubernetesVersion")}` : null, `노드 ${nodes}개`].filter(Boolean).join(" · ");
    },
    state: (r) => lower((p(r, "powerState") as { code?: string } | undefined)?.code),
  },
];

export const AZURE_POWER_STATE: Record<string, string> = {
  "PowerState/running": "running",
  "PowerState/starting": "pending",
  "PowerState/stopping": "stopping",
  "PowerState/deallocating": "stopping",
  "PowerState/stopped": "stopped",
  "PowerState/deallocated": "deallocated",
};

export class AzureConnector implements CloudConnector {
  readonly provider = "AZURE" as const;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly subscriptionId: string,
    private readonly secret: AzureSecret,
    private readonly config: AzureConfig,
  ) {
    // 테넌트 ID는 로그인 URL 경로에 들어가므로 형식을 엄격히 검사한다(경로 조작 방지)
    if (!TENANT_RE.test(config.tenantId ?? "")) throw new CloudError("AZURE", "테넌트 ID 형식이 올바르지 않습니다.");
    if (!GUID_RE.test(config.clientId ?? "")) throw new CloudError("AZURE", "클라이언트(앱) ID 형식이 올바르지 않습니다.");
    if (!GUID_RE.test(subscriptionId)) throw new CloudError("AZURE", "구독 ID 형식이 올바르지 않습니다.");
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt - Date.now() > 5 * 60_000) return this.token.value;
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.config.clientId,
      client_secret: this.secret.clientSecret,
      scope: `${ARM}/.default`,
    });
    try {
      const res = await cloudFetch<{ access_token: string; expires_in: number }>(
        "AZURE",
        `${LOGIN}/${encodeURIComponent(this.config.tenantId)}/oauth2/v2.0/token`,
        { method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" }, retries: 2 },
      );
      this.token = { value: res.access_token, expiresAt: Date.now() + Number(res.expires_in ?? 3600) * 1000 };
      return res.access_token;
    } catch (err) {
      throw new CloudError("AZURE", `Azure 인증 실패 - ${errorText(err)}`);
    }
  }

  private async arm<T>(pathOrUrl: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const url = pathOrUrl.startsWith("https://") ? pathOrUrl : `${ARM}${pathOrUrl}`;
    // nextLink는 항상 management.azure.com이어야 한다(다른 호스트로 토큰을 보내지 않음)
    if (new URL(url).origin !== ARM) throw new CloudError("AZURE", "예상하지 못한 API 주소입니다.");
    const token = await this.accessToken();
    return cloudFetch<T>("AZURE", url, {
      method: init.method,
      headers: { Authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      retries: 4,
    });
  }

  private async listAll<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    let url: string | undefined = path;
    let pages = 0;
    while (url && pages < 200) {
      const page: ArmList<T> = await this.arm<ArmList<T>>(url);
      out.push(...(page.value ?? []));
      url = page.nextLink;
      pages++;
    }
    return out;
  }

  private sub(path: string, apiVersion: string) {
    return `/subscriptions/${this.subscriptionId}/providers/${path}?api-version=${apiVersion}`;
  }

  async verify(): Promise<VerifyResult> {
    const sub = await this.arm<{ subscriptionId: string; displayName: string; state: string; tenantId?: string }>(
      `/subscriptions/${this.subscriptionId}?api-version=2022-12-01`,
    );
    return {
      externalId: sub.subscriptionId,
      displayName: sub.displayName,
      details: { state: sub.state, tenantId: sub.tenantId ?? this.config.tenantId },
    };
  }

  async collectInventory(): Promise<InventoryResult> {
    const resources: NormalizedResource[] = [];
    const succeeded: CollectScope[] = [];
    const errors: CollectError[] = [];

    const run = async (resourceTypes: string[], fn: () => Promise<NormalizedResource[]>) => {
      try {
        resources.push(...(await fn()));
        for (const t of resourceTypes) succeeded.push({ resourceType: t, region: null });
      } catch (err) {
        // 구독에 리소스 공급자가 등록되지 않았다면 해당 리소스가 없는 것이므로 성공으로 본다
        if (err instanceof CloudError && err.code === "MissingSubscriptionRegistration") {
          for (const t of resourceTypes) succeeded.push({ resourceType: t, region: null });
          return;
        }
        errors.push({ scope: `${resourceTypes[0]}@global`, message: errorText(err) });
      }
    };

    await Promise.all([
      run(["azure.compute.vm"], () => this.listVms()),
      ...COLLECTORS.map((c) =>
        run(c.typeOf ? [c.resourceType, "azure.web.function-app"] : [c.resourceType], async () => {
          const items = await this.listAll<ArmResource>(this.sub(c.provider, c.apiVersion));
          return items.map((r) => normalizeArmResource(r, c));
        }),
      ),
    ]);
    return { resources, succeeded, errors };
  }

  private async listVms(): Promise<NormalizedResource[]> {
    const [vms, statuses, nics, pips] = await Promise.all([
      this.listAll<ArmResource>(this.sub("Microsoft.Compute/virtualMachines", "2024-07-01")),
      // statusOnly=true: 구독 전체 VM의 전원 상태(instanceView)를 한 번에 조회
      this.listAll<ArmResource>(`${this.sub("Microsoft.Compute/virtualMachines", "2024-07-01")}&statusOnly=true`),
      this.listAll<ArmResource>(this.sub("Microsoft.Network/networkInterfaces", "2024-05-01")).catch(() => []),
      this.listAll<ArmResource>(this.sub("Microsoft.Network/publicIPAddresses", "2024-05-01")).catch(() => []),
    ]);
    const powerById = new Map<string, string>();
    for (const s of statuses) {
      const iv = s.properties?.instanceView as { statuses?: { code?: string }[] } | undefined;
      const code = iv?.statuses?.find((x) => x.code?.startsWith("PowerState/"))?.code;
      if (code) powerById.set(s.id.toLowerCase(), code);
    }
    const pipById = new Map(pips.map((x) => [x.id.toLowerCase(), p(x, "ipAddress") as string | undefined]));
    const nicById = new Map(nics.map((x) => [x.id.toLowerCase(), x]));
    return vms.map((vm) => normalizeAzureVm(vm, powerById.get(vm.id.toLowerCase()), nicById, pipById));
  }

  async collectCosts(range: DateRange): Promise<CostRow[]> {
    const body = {
      type: "ActualCost",
      timeframe: "Custom",
      timePeriod: { from: `${range.start}T00:00:00Z`, to: `${addDays(range.end, -1)}T23:59:59Z` },
      dataset: {
        granularity: "Daily",
        aggregation: { totalCost: { name: "Cost", function: "Sum" } },
        grouping: [
          { type: "Dimension", name: "ServiceName" },
          { type: "Dimension", name: "ResourceLocation" },
        ],
      },
    };
    const rows: CostRow[] = [];
    let url: string | undefined =
      `/subscriptions/${this.subscriptionId}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`;
    let pages = 0;
    while (url && pages < 100) {
      const res: AzureCostResponse = await this.arm<AzureCostResponse>(url, { method: "POST", body });
      rows.push(...parseAzureCostResponse(res));
      url = res.properties?.nextLink || undefined;
      pages++;
    }
    return rows;
  }

  async runAction(target: ActionTarget, action: ResourceAction): Promise<void> {
    if (target.resourceType !== "azure.compute.vm") throw new CloudError("AZURE", "이 리소스는 시작/중지를 지원하지 않습니다.");
    const id = ((target.data as { id?: string } | null)?.id ?? target.resourceId).replace(/\/+$/, "");
    if (!id.toLowerCase().startsWith(`/subscriptions/${this.subscriptionId.toLowerCase()}/`)) {
      throw new CloudError("AZURE", "다른 구독의 리소스는 제어할 수 없습니다.");
    }
    // stop은 비용이 계속 청구되는 powerOff 대신 deallocate(할당 해제)로 처리한다
    const op = action === "start" ? "start" : action === "stop" ? "deallocate" : "restart";
    await this.arm(`${id}/${op}?api-version=2024-07-01`, { method: "POST", body: {} });
  }
}

/* ─────────────────────────── 정규화 ─────────────────────────── */

function rgOf(id: string) {
  const m = id.match(/\/resourceGroups\/([^/]+)/i);
  return m?.[1] ?? null;
}

export function normalizeArmResource(r: ArmResource, c: ArmCollector): NormalizedResource {
  const t = c.typeOf?.(r) ?? { resourceType: c.resourceType, category: c.category };
  const publicIp = t.resourceType === "azure.network.public-ip" ? ((p(r, "ipAddress") as string) ?? null) : null;
  return {
    resourceType: t.resourceType,
    category: t.category,
    // Azure 리소스 ID는 대소문자를 구분하지 않고 API마다 대소문자가 다르게 오므로 소문자로 통일
    resourceId: r.id.toLowerCase(),
    name: r.name,
    region: r.location ?? "",
    zone: r.zones?.[0] ?? null,
    state: c.state?.(r) ?? null,
    instanceType: c.spec?.(r) ?? null,
    publicIp,
    launchedAt: toDate(c.createdAt?.(r)),
    tags: { ...tagsFromObject(r.tags) },
    data: prepareData({ ...r, resourceGroup: rgOf(r.id) }),
  };
}

export function normalizeAzureVm(
  vm: ArmResource,
  powerCode: string | undefined,
  nicById: Map<string, ArmResource>,
  pipById: Map<string, string | undefined>,
): NormalizedResource {
  const props = vm.properties ?? {};
  const hw = props.hardwareProfile as { vmSize?: string } | undefined;
  const nicRefs = ((props.networkProfile as { networkInterfaces?: { id: string }[] } | undefined)?.networkInterfaces ?? []).map((n) =>
    n.id.toLowerCase(),
  );
  let privateIp: string | null = null;
  let publicIp: string | null = null;
  for (const nicId of nicRefs) {
    const nic = nicById.get(nicId);
    const configs = (nic?.properties?.ipConfigurations as { properties?: Record<string, unknown> }[]) ?? [];
    for (const cfg of configs) {
      privateIp ??= (cfg.properties?.privateIPAddress as string) ?? null;
      const pipId = (cfg.properties?.publicIPAddress as { id?: string } | undefined)?.id?.toLowerCase();
      if (pipId) publicIp ??= pipById.get(pipId) ?? null;
    }
  }
  const osType = (props.storageProfile as { osDisk?: { osType?: string } } | undefined)?.osDisk?.osType;
  return {
    resourceType: "azure.compute.vm",
    category: "COMPUTE",
    resourceId: vm.id.toLowerCase(),
    name: vm.name,
    region: vm.location ?? "",
    zone: vm.zones?.[0] ?? null,
    state: powerCode ? (AZURE_POWER_STATE[powerCode] ?? lastSegment(powerCode).toLowerCase()) : null,
    instanceType: hw?.vmSize ?? null,
    privateIp,
    publicIp,
    launchedAt: toDate(props.timeCreated),
    tags: tagsFromObject(vm.tags),
    data: prepareData({ ...vm, resourceGroup: rgOf(vm.id), osType, powerState: powerCode ?? null }),
  };
}

export interface AzureCostResponse {
  properties?: {
    nextLink?: string | null;
    columns?: { name: string; type: string }[];
    rows?: unknown[][];
  };
}

/** Cost Management Query 응답(columns + rows)을 CostRow로 변환 */
export function parseAzureCostResponse(res: AzureCostResponse): CostRow[] {
  const cols = res.properties?.columns ?? [];
  const idx = (names: string[]) => cols.findIndex((c) => names.some((n) => n.toLowerCase() === c.name.toLowerCase()));
  let costIdx = idx(["Cost", "PreTaxCost", "totalCost", "CostUSD"]);
  const dateIdx = idx(["UsageDate", "Date"]);
  if (costIdx < 0) costIdx = cols.findIndex((c, i) => c.type === "Number" && i !== dateIdx);
  const svcIdx = idx(["ServiceName"]);
  const locIdx = idx(["ResourceLocation"]);
  const curIdx = idx(["Currency", "BillingCurrency"]);
  if (costIdx < 0 || dateIdx < 0) return [];

  const rows: CostRow[] = [];
  for (const row of res.properties?.rows ?? []) {
    const amount = Number(row[costIdx]);
    if (!amount) continue;
    const date = parseUsageDate(row[dateIdx]);
    if (!date) continue;
    const loc = String(row[locIdx] ?? "").toLowerCase();
    rows.push({
      date,
      service: String(row[svcIdx] ?? "") || "기타",
      region: loc === "unassigned" || loc === "global" ? "" : loc,
      currency: String(row[curIdx] ?? "USD") || "USD",
      amount,
    });
  }
  return rows;
}

/** 20261201(숫자) 또는 "2026-12-01T00:00:00" → "2026-12-01" */
export function parseUsageDate(v: unknown): string | null {
  if (typeof v === "number" || /^\d{8}$/.test(String(v))) {
    const s = String(v);
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  const m = String(v ?? "").match(/^(\d{4}-\d{2}-\d{2})/);
  return m?.[1] ?? null;
}
