import "server-only";
import { z } from "zod";

/**
 * 환경변수 검증.
 * 잘못된 설정으로 서버가 조용히 불안전하게 동작하는 것을 막기 위해
 * 최초 접근 시 zod로 검증하고, 실패하면 즉시 예외를 던진다.
 * (웹 서버와 수집 worker가 같은 모듈을 사용한다)
 */
const bool = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1");

const base64Key = z
  .string()
  .refine((v) => Buffer.from(v, "base64").length === 32, "32바이트 키를 base64로 인코딩한 값이어야 합니다. (openssl rand -base64 32)");

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    DATABASE_URL: z.string().min(1, "DATABASE_URL이 필요합니다."),
    AUTH_SECRET: z.string().min(32, "AUTH_SECRET은 최소 32자 이상의 무작위 문자열이어야 합니다."),
    ENCRYPTION_KEY: base64Key,
    ENCRYPTION_KEY_PREVIOUS: z
      .string()
      .optional()
      .transform((v) => (v ? v : undefined))
      .pipe(base64Key.optional()),
    APP_URL: z.url().default("http://localhost:3000"),
    TRUST_PROXY: bool,
    SESSION_MAX_AGE_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(12),

    COST_BASE_CURRENCY: z
      .string()
      .regex(/^[A-Z]{3}$/, "COST_BASE_CURRENCY는 USD 같은 3자리 통화 코드여야 합니다.")
      .default("USD"),
    FX_RATES: z.string().default(""),
    COST_LOOKBACK_DAYS: z.coerce.number().int().min(7).max(365).default(90),
    COST_REFRESH_DAYS: z.coerce.number().int().min(1).max(60).default(7),
    COST_COLLECT_INTERVAL_HOURS: z.coerce.number().int().min(1).max(168).default(12),

    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
    WORKER_POLL_INTERVAL_SEC: z.coerce.number().int().min(1).max(300).default(5),
    CLOUD_HTTP_TIMEOUT_SEC: z.coerce.number().int().min(5).max(300).default(30),
    RESOURCE_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
    JOB_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
    AUDIT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(365),

    ALERT_WEBHOOK_URL: z
      .string()
      .optional()
      .transform((v) => (v ? v : undefined))
      .pipe(z.url().optional()),
    ALERT_WEBHOOK_FORMAT: z.enum(["slack", "json"]).default("slack"),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && env.AUTH_SECRET.includes("change-me")) {
      ctx.addIssue({ code: "custom", message: "운영환경에서는 기본 AUTH_SECRET을 사용할 수 없습니다.", path: ["AUTH_SECRET"] });
    }
  });

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    // 값 자체는 출력하지 않고 어떤 키가 잘못되었는지만 보여준다(비밀값 노출 방지).
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`환경변수 설정 오류\n${issues}`);
  }
  cached = parsed.data;
  return cached;
}

/** 테스트에서 환경변수를 바꾼 뒤 다시 읽을 때 사용 */
export function resetEnvCache() {
  cached = null;
}

/** "KRW=0.00069,EUR=1.08" → { KRW: 0.00069, EUR: 1.08, [base]: 1 } */
export function fxRates(): Record<string, number> {
  const e = env();
  const rates: Record<string, number> = { [e.COST_BASE_CURRENCY]: 1 };
  // "KRW=0.00069,EUR=1.08" (콜론 구분 "KRW:0.00069" 도 허용)
  for (const part of e.FX_RATES.split(",")) {
    const [code, value] = part.split(/[=:]/).map((s) => s?.trim().toUpperCase());
    const n = Number(value);
    if (code && /^[A-Z]{3}$/.test(code) && Number.isFinite(n) && n > 0) rates[code] = n;
  }
  return rates;
}
