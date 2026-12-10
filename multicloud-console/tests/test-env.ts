/**
 * 테스트 공통 환경값.
 * 통합 테스트는 실제 PostgreSQL 테스트 DB를 사용한다 (기본: postgresql://mcc:mcc@localhost:5432/mcc_test).
 * 다른 DB를 쓰려면 TEST_DATABASE_URL 을 지정한다. 테스트 DB의 public 스키마는 매번 초기화되니 운영 DB를 지정하지 말 것.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://mcc:mcc@localhost:5432/mcc_test";

export const TEST_ENV: Record<string, string> = {
  NODE_ENV: "test",
  DATABASE_URL: TEST_DATABASE_URL,
  AUTH_SECRET: "test-auth-secret-0123456789abcdef0123456789abcdef",
  // 테스트 전용 고정 키 (32바이트)
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  ENCRYPTION_KEY_PREVIOUS: "",
  APP_URL: "http://localhost:3000",
  TRUST_PROXY: "false",
  TZ: "Asia/Seoul",
  COST_BASE_CURRENCY: "USD",
  // 표준 형식(=)과 콜론 형식이 모두 동작하는지 함께 확인
  FX_RATES: "KRW=0.0007,eur:1.1",
  ALERT_WEBHOOK_URL: "",
};
