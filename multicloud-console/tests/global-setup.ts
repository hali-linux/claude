import { execFileSync } from "node:child_process";
import path from "node:path";
import pg from "pg";
import { TEST_DATABASE_URL, TEST_ENV } from "./test-env";

/**
 * 통합 테스트 준비: 테스트 DB의 public 스키마를 비우고 마이그레이션을 적용한다.
 * 단위 테스트만 실행할 때(npm run test:unit)는 DB 없이도 동작하도록 MCC_TEST_NO_DB=1 이면 건너뛴다.
 */
export default async function setup() {
  if (process.env.MCC_TEST_NO_DB === "1") return;
  const url = new URL(TEST_DATABASE_URL);
  if (!/test/i.test(url.pathname)) {
    throw new Error(`안전을 위해 테스트 DB 이름에는 'test'가 들어가야 합니다: ${url.pathname}`);
  }
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  try {
    await client.connect();
  } catch (err) {
    throw new Error(
      `테스트 DB(${url.host}${url.pathname})에 연결할 수 없습니다: ${(err as Error).message}\n` +
        "PostgreSQL을 실행하고 DB를 만들거나(createdb mcc_test), TEST_DATABASE_URL 을 지정하세요. 단위 테스트만: npm run test:unit",
    );
  }
  await client.query("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
  await client.end();
  const root = path.resolve(import.meta.dirname, "..");
  execFileSync(path.join(root, "node_modules/.bin/prisma"), ["migrate", "deploy"], {
    cwd: root,
    env: { ...process.env, ...TEST_ENV },
    stdio: "pipe",
  });
}
