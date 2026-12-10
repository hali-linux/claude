/**
 * 클라우드 공급자 커넥터 공통 타입.
 *
 * Cloudforet은 공급자별 "플러그인"(inventory collector, cost datasource)을 별도 컨테이너로 띄우지만,
 * 이 콘솔은 같은 역할을 하는 커넥터를 하나의 프로세스(worker) 안에서 실행한다.
 * 모든 공급자는 CloudConnector 인터페이스를 구현하고, 결과를 NormalizedResource / CostRow 로 정규화한다.
 */
export type ProviderKey = "AWS" | "AZURE" | "GCP";

export type ResourceCategoryKey = "COMPUTE" | "STORAGE" | "DATABASE" | "NETWORK" | "SERVERLESS" | "CONTAINER" | "OTHER";

export interface NormalizedResource {
  resourceType: string;
  category: ResourceCategoryKey;
  /** 공급자 내 고유 ID. 계정 안에서 유일해야 한다. */
  resourceId: string;
  name: string;
  region: string;
  zone?: string | null;
  state?: string | null;
  /** VM/DB 인스턴스 타입 또는 사양 요약 (예: t3.micro, gp3 · 100 GiB) */
  instanceType?: string | null;
  privateIp?: string | null;
  publicIp?: string | null;
  launchedAt?: Date | null;
  tags: Record<string, string>;
  data: unknown;
}

/** 수집 범위. region이 null이면 "모든 리전"(전역 조회)을 뜻한다. */
export interface CollectScope {
  resourceType: string;
  region: string | null;
}

export interface CollectError {
  scope: string;
  message: string;
}

export interface InventoryResult {
  resources: NormalizedResource[];
  /** 성공적으로 조회한 범위. 이 범위 안에서 이번에 보이지 않은 리소스만 "삭제됨"으로 표시한다. */
  succeeded: CollectScope[];
  errors: CollectError[];
}

export interface CostRow {
  /** YYYY-MM-DD */
  date: string;
  service: string;
  region: string;
  currency: string;
  amount: number;
}

export interface DateRange {
  /** YYYY-MM-DD (포함) */
  start: string;
  /** YYYY-MM-DD (미포함) */
  end: string;
}

export interface VerifyResult {
  /** 공급자가 알려준 실제 계정/구독/프로젝트 ID */
  externalId: string;
  displayName?: string;
  details?: Record<string, string>;
}

export type ResourceAction = "start" | "stop" | "reboot";

export interface ActionTarget {
  resourceType: string;
  resourceId: string;
  name: string;
  region: string;
  zone: string | null;
  data: unknown;
}

export interface CollectOptions {
  /** AWS 수집 리전 (비어 있으면 활성 리전 자동 탐색) */
  regions: string[];
  log?: (msg: string) => void;
}

export interface CloudConnector {
  readonly provider: ProviderKey;
  verify(): Promise<VerifyResult>;
  collectInventory(opts: CollectOptions): Promise<InventoryResult>;
  collectCosts(range: DateRange): Promise<CostRow[]>;
  runAction(target: ActionTarget, action: ResourceAction): Promise<void>;
}

/* ─────────────── 공급자별 자격증명/설정 ─────────────── */

/** AWS: 액세스 키(또는 서버의 IAM Role) + 선택적으로 AssumeRole */
export interface AwsSecret {
  accessKeyId?: string;
  secretAccessKey?: string;
}
export interface AwsConfig {
  /** 교차 계정 접근용 IAM Role ARN (권장) */
  roleArn?: string;
  /** AssumeRole ExternalId */
  roleExternalId?: string;
  /** STS/Cost Explorer/리전 탐색에 쓰는 기본 리전 */
  homeRegion?: string;
}

/** Azure: 서비스 주체(App Registration) client secret */
export interface AzureSecret {
  clientSecret: string;
}
export interface AzureConfig {
  tenantId: string;
  clientId: string;
}

/** GCP: 서비스 계정 키(JSON) */
export interface GcpServiceAccountKey {
  type?: string;
  project_id?: string;
  private_key_id?: string;
  private_key: string;
  client_email: string;
  token_uri?: string;
}
export interface GcpSecret {
  serviceAccountKey: GcpServiceAccountKey;
}
export interface GcpConfig {
  clientEmail?: string;
  /** BigQuery 결제 내보내기 테이블: project.dataset.gcp_billing_export_v1_XXXXXX */
  billingTable?: string;
  /** BigQuery 쿼리를 실행할 프로젝트 (기본: 계정 프로젝트) */
  billingQueryProjectId?: string;
}

export interface AccountDescriptor {
  provider: ProviderKey;
  externalId: string;
  regions: string[];
  config: unknown;
}
