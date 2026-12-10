import type { ProviderKey } from "./types";

/**
 * 커넥터 공통 유틸리티: 오류 타입, 재시도하는 fetch, 동시성 제한, 원본 데이터 정리.
 */

/** 클라우드 API 호출 실패. message는 관리자에게 보여줘도 되는 내용만 담는다(자격증명 X). */
export class CloudError extends Error {
  constructor(
    public readonly provider: ProviderKey,
    message: string,
    public readonly status?: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "CloudError";
  }
}

export function errorText(err: unknown): string {
  if (err instanceof CloudError) return err.message;
  if (err instanceof Error) {
    // AWS SDK 오류: name(예: UnauthorizedOperation) + message
    const name = err.name && err.name !== "Error" ? `${err.name}: ` : "";
    return truncate(`${name}${err.message}`, 800);
  }
  return truncate(String(err), 800);
}

export function truncate(s: string, max: number) {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function timeoutMs() {
  const sec = Number(process.env.CLOUD_HTTP_TIMEOUT_SEC ?? 30);
  return (Number.isFinite(sec) && sec > 0 ? sec : 30) * 1000;
}

export interface CloudFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | URLSearchParams;
  /** 재시도 횟수 (429/5xx/네트워크 오류) */
  retries?: number;
}

/** 공급자 오류 응답 본문에서 사람이 읽을 메시지를 꺼낸다 (Azure / GCP / OAuth 형식). */
export function extractErrorMessage(body: unknown): { message?: string; code?: string } {
  if (!body || typeof body !== "object") return {};
  const b = body as Record<string, unknown>;
  const err = b.error;
  if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    const details = Array.isArray(e.details) ? (e.details as Record<string, unknown>[]) : [];
    const reason = details.map((d) => d.reason).find((r) => typeof r === "string") as string | undefined;
    return {
      message: typeof e.message === "string" ? e.message : undefined,
      code: (typeof e.code === "string" ? e.code : undefined) ?? reason ?? (typeof e.status === "string" ? e.status : undefined),
    };
  }
  // OAuth 토큰 엔드포인트: { error: "invalid_client", error_description: "..." }
  if (typeof err === "string") {
    return { code: err, message: typeof b.error_description === "string" ? b.error_description : err };
  }
  if (typeof b.message === "string") return { message: b.message };
  return {};
}

function retryAfterMs(res: Response, attempt: number): number {
  const headerNames = [
    "retry-after",
    "x-ms-ratelimit-microsoft.costmanagement-entity-retry-after",
    "x-ms-ratelimit-microsoft.costmanagement-tenant-retry-after",
    "x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after",
  ];
  for (const h of headerNames) {
    const v = res.headers.get(h);
    if (v && Number.isFinite(Number(v))) return Math.min(Number(v) * 1000, 60_000);
  }
  return backoff(attempt);
}

function backoff(attempt: number) {
  return Math.min(1000 * 2 ** attempt, 20_000) + Math.floor(Math.random() * 300);
}

/**
 * JSON API 호출. 타임아웃, 429/5xx 재시도(지수 백오프 + Retry-After 존중), 오류 메시지 정리를 담당한다.
 */
export async function cloudFetch<T = unknown>(provider: ProviderKey, url: string, init: CloudFetchInit = {}): Promise<T> {
  const retries = init.retries ?? 3;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: init.method ?? "GET",
        headers: { Accept: "application/json", ...init.headers },
        body: init.body,
        signal: AbortSignal.timeout(timeoutMs()),
        redirect: "error",
      });
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await sleep(backoff(attempt));
        continue;
      }
      const reason = err instanceof Error && err.name === "TimeoutError" ? "응답 시간 초과" : "네트워크 오류";
      throw new CloudError(provider, `${reason}: ${new URL(url).host} 에 연결할 수 없습니다. (방화벽/프록시 설정을 확인하세요)`);
    }

    if (res.status === 429 || res.status >= 500) {
      if (attempt < retries) {
        await sleep(retryAfterMs(res, attempt));
        continue;
      }
    }

    const text = await res.text();
    let body: unknown = undefined;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    if (!res.ok) {
      const { message, code } = extractErrorMessage(body);
      throw new CloudError(
        provider,
        truncate(message ?? `HTTP ${res.status} ${res.statusText}`, 800),
        res.status,
        code,
      );
    }
    return body as T;
  }
  throw lastErr instanceof Error ? lastErr : new CloudError(provider, "요청에 실패했습니다.");
}

/** 동시성 제한 map. 순서를 유지한다. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!, i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/* ─────────────── 원본 데이터 정리 ───────────────
 * 리소스 원본(raw) 응답을 DB에 저장하기 전에 비밀이 담길 수 있는 필드를 제거한다.
 * 예) Lambda/Cloud Functions 환경변수, GKE masterAuth(클라이언트 키), VM customData/userData, GCP 메타데이터 값
 */
const STRIP_KEYS = new Set(
  [
    "environment",
    "environmentvariables",
    "secretenvironmentvariables",
    "buildenvironmentvariables",
    "masterauth",
    "password",
    "adminpassword",
    "masteruserpassword",
    "customdata",
    "userdata",
    "connectionstrings",
    "privatekey",
    "secret",
    "secrets",
    "accesskey",
    "accesskeys",
  ].map((s) => s.toLowerCase()),
);

/** 태그/라벨은 사용자가 붙인 이름(예: environment=prod)이므로 키 이름으로 지우지 않는다 */
const TAG_CONTAINERS = new Set(["tags", "taglist", "labels", "resourcelabels", "userlabels"]);

const MAX_DATA_BYTES = 64 * 1024;

export function sanitizeData(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[depth]";
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 500).map((v) => sanitizeData(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      if (k === "$metadata") continue; // AWS SDK 응답 메타데이터
      if (TAG_CONTAINERS.has(k.toLowerCase())) {
        out[k] = JSON.parse(JSON.stringify(v ?? null));
        continue;
      }
      if (STRIP_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
        continue;
      }
      out[k] = sanitizeData(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

/** 정리 + 크기 제한(64KB). 너무 크면 상위 키 일부만 남긴다. */
export function prepareData(value: unknown): unknown {
  const clean = sanitizeData(value);
  const json = JSON.stringify(clean ?? {});
  if (json.length <= MAX_DATA_BYTES) return clean;
  if (clean && typeof clean === "object" && !Array.isArray(clean)) {
    const out: Record<string, unknown> = { _truncated: true };
    let size = 0;
    for (const [k, v] of Object.entries(clean)) {
      const s = JSON.stringify(v ?? null);
      if (size + s.length > MAX_DATA_BYTES - 1024) continue;
      size += s.length;
      out[k] = v;
    }
    return out;
  }
  return { _truncated: true };
}

export function tagsFromList(list: { Key?: string; Value?: string }[] | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of list ?? []) if (t.Key) out[t.Key] = t.Value ?? "";
  return out;
}

export function tagsFromObject(obj: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) out[k] = v == null ? "" : String(v);
  }
  return out;
}

/** URL 경로의 마지막 조각 (GCP selfLink → 이름) */
export function lastSegment(s: string | undefined | null): string {
  if (!s) return "";
  const parts = s.split("/");
  return parts[parts.length - 1] ?? "";
}

export function toDate(v: unknown): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 'YYYY-MM-DD' 날짜에 일수를 더한다 */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function lower(s: string | undefined | null): string | null {
  return s ? s.toLowerCase() : null;
}
