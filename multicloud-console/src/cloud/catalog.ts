import type { ProviderKey, ResourceCategoryKey } from "./types";

/**
 * 화면 표시용 카탈로그 (Cloudforet의 Cloud Service Type에 해당).
 * 서버/클라이언트 양쪽에서 쓰이므로 server-only를 import하지 않는다.
 */
/**
 * 공급자 색상: 데이터 시각화 범주 팔레트의 1~3번 슬롯(전체 쌍 색각이상 대비 검증 통과).
 * 색은 항상 공급자(엔티티)를 따라가며 순위나 필터에 따라 바뀌지 않는다.
 * 텍스트에는 쓰지 않고, 옆에 붙는 점/막대에만 쓴다.
 */
export const PROVIDERS: { key: ProviderKey; label: string; short: string; color: string }[] = [
  { key: "AWS", label: "Amazon Web Services", short: "AWS", color: "#f47230" },
  { key: "AZURE", label: "Microsoft Azure", short: "Azure", color: "#257de0" },
  { key: "GCP", label: "Google Cloud", short: "GCP", color: "#00b894" },
];

export const PROVIDER_COLOR: Record<ProviderKey, string> = { AWS: "#f47230", AZURE: "#257de0", GCP: "#00b894" };

/** 범주형 팔레트 (고정 순서, 순환 금지). 8번째 이후는 "기타"(회색)로 묶는다. */
export const SERIES_COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2"];
export const OTHER_COLOR = "#a3a3a3";

export const PROVIDER_LABEL: Record<ProviderKey, string> = { AWS: "AWS", AZURE: "Azure", GCP: "GCP" };

export const CATEGORY_LABEL: Record<ResourceCategoryKey, string> = {
  COMPUTE: "컴퓨트",
  STORAGE: "스토리지",
  DATABASE: "데이터베이스",
  NETWORK: "네트워크",
  SERVERLESS: "서버리스",
  CONTAINER: "컨테이너",
  OTHER: "기타",
};

export const CATEGORIES = Object.keys(CATEGORY_LABEL) as ResourceCategoryKey[];

export const RESOURCE_TYPES: Record<string, { label: string; provider: ProviderKey; category: ResourceCategoryKey; actions?: boolean }> = {
  "aws.ec2.instance": { label: "EC2 인스턴스", provider: "AWS", category: "COMPUTE", actions: true },
  "aws.ec2.volume": { label: "EBS 볼륨", provider: "AWS", category: "STORAGE" },
  "aws.s3.bucket": { label: "S3 버킷", provider: "AWS", category: "STORAGE" },
  "aws.ec2.vpc": { label: "VPC", provider: "AWS", category: "NETWORK" },
  "aws.ec2.security-group": { label: "보안 그룹", provider: "AWS", category: "NETWORK" },
  "aws.rds.instance": { label: "RDS 인스턴스", provider: "AWS", category: "DATABASE" },
  "aws.lambda.function": { label: "Lambda 함수", provider: "AWS", category: "SERVERLESS" },
  "aws.eks.cluster": { label: "EKS 클러스터", provider: "AWS", category: "CONTAINER" },

  "azure.compute.vm": { label: "가상 머신", provider: "AZURE", category: "COMPUTE", actions: true },
  "azure.compute.disk": { label: "관리 디스크", provider: "AZURE", category: "STORAGE" },
  "azure.storage.account": { label: "스토리지 계정", provider: "AZURE", category: "STORAGE" },
  "azure.network.vnet": { label: "가상 네트워크", provider: "AZURE", category: "NETWORK" },
  "azure.network.nsg": { label: "네트워크 보안 그룹", provider: "AZURE", category: "NETWORK" },
  "azure.network.public-ip": { label: "공용 IP", provider: "AZURE", category: "NETWORK" },
  "azure.sql.server": { label: "SQL 서버", provider: "AZURE", category: "DATABASE" },
  "azure.postgresql.flexible-server": { label: "PostgreSQL 유연한 서버", provider: "AZURE", category: "DATABASE" },
  "azure.mysql.flexible-server": { label: "MySQL 유연한 서버", provider: "AZURE", category: "DATABASE" },
  "azure.web.app": { label: "App Service", provider: "AZURE", category: "SERVERLESS" },
  "azure.web.function-app": { label: "Function App", provider: "AZURE", category: "SERVERLESS" },
  "azure.aks.cluster": { label: "AKS 클러스터", provider: "AZURE", category: "CONTAINER" },

  "gcp.compute.instance": { label: "Compute Engine VM", provider: "GCP", category: "COMPUTE", actions: true },
  "gcp.compute.disk": { label: "Persistent Disk", provider: "GCP", category: "STORAGE" },
  "gcp.storage.bucket": { label: "Cloud Storage 버킷", provider: "GCP", category: "STORAGE" },
  "gcp.compute.network": { label: "VPC 네트워크", provider: "GCP", category: "NETWORK" },
  "gcp.compute.firewall": { label: "방화벽 규칙", provider: "GCP", category: "NETWORK" },
  "gcp.sql.instance": { label: "Cloud SQL", provider: "GCP", category: "DATABASE" },
  "gcp.functions.function": { label: "Cloud Functions", provider: "GCP", category: "SERVERLESS" },
  "gcp.gke.cluster": { label: "GKE 클러스터", provider: "GCP", category: "CONTAINER" },
};

export function resourceTypeLabel(type: string) {
  return RESOURCE_TYPES[type]?.label ?? type;
}

export function supportsActions(type: string) {
  return !!RESOURCE_TYPES[type]?.actions;
}

/** 상태 배지 색상 분류 */
export function stateTone(state: string | null | undefined): "ok" | "warn" | "bad" | "idle" | "none" {
  if (!state) return "none";
  const s = state.toLowerCase();
  if (["running", "available", "active", "in-use", "ready", "succeeded", "associated", "restricted", "attached", "runnable"].includes(s)) return "ok";
  if (["pending", "stopping", "starting", "updating", "creating", "provisioning", "modifying", "backing-up", "deploying"].includes(s)) return "warn";
  if (["open", "error", "failed", "terminated", "deleting", "unhealthy", "incompatible-parameters"].includes(s)) return "bad";
  return "idle";
}

export const STATE_LABEL: Record<string, string> = {
  running: "실행 중",
  stopped: "중지됨",
  deallocated: "할당 해제",
  pending: "시작 중",
  stopping: "중지 중",
  terminated: "종료됨",
  suspended: "일시 중단",
  available: "사용 가능",
  "in-use": "사용 중",
  active: "활성",
  open: "전체 공개 규칙",
  restricted: "제한됨",
  associated: "연결됨",
  unassociated: "미연결",
  attached: "연결됨",
  unattached: "미연결",
  ready: "준비",
  succeeded: "성공",
  disabled: "비활성",
};

export function stateLabel(state: string | null | undefined) {
  if (!state) return "-";
  return STATE_LABEL[state.toLowerCase()] ?? state;
}

/** AWS 리전 이름 (계정 등록 화면에서 선택) */
export const AWS_REGIONS: { code: string; name: string }[] = [
  { code: "ap-northeast-2", name: "서울" },
  { code: "ap-northeast-1", name: "도쿄" },
  { code: "ap-northeast-3", name: "오사카" },
  { code: "ap-southeast-1", name: "싱가포르" },
  { code: "ap-southeast-2", name: "시드니" },
  { code: "ap-south-1", name: "뭄바이" },
  { code: "ap-east-1", name: "홍콩" },
  { code: "us-east-1", name: "버지니아 북부" },
  { code: "us-east-2", name: "오하이오" },
  { code: "us-west-1", name: "캘리포니아 북부" },
  { code: "us-west-2", name: "오레곤" },
  { code: "ca-central-1", name: "캐나다 중부" },
  { code: "eu-central-1", name: "프랑크푸르트" },
  { code: "eu-west-1", name: "아일랜드" },
  { code: "eu-west-2", name: "런던" },
  { code: "eu-west-3", name: "파리" },
  { code: "eu-north-1", name: "스톡홀름" },
  { code: "sa-east-1", name: "상파울루" },
];
