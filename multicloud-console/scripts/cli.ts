/**
 * 운영용 CLI
 *
 *   npm run cli -- create-admin --email admin@example.com [--name 관리자] [--password '...'] [--if-no-users]
 *   npm run cli -- create-user  --email ops@example.com --role OPERATOR [--name 운영자]
 *   npm run cli -- reset-password --email admin@example.com
 *   npm run cli -- rotate-key            # ENCRYPTION_KEY 교체 후 모든 자격증명 재암호화
 *   npm run cli -- collect [--account <id|이름>] [--type INVENTORY|COST|ALL]
 *   npm run cli -- status
 *   npm run cli -- purge
 *
 * Rocky Linux 설치본에서는 `sudo mcc-cli <명령>` 래퍼를 사용한다(환경파일을 자동으로 읽음).
 */
import "dotenv/config";
import { prisma } from "@/lib/db";
import { encryptSecret, isEncryptedWithCurrentKey } from "@/lib/crypto";
import { readSecret } from "@/server/accounts";
import { createUser, resetPassword, userCreateSchema } from "@/server/users";
import { enqueueJob, purgeOldData } from "@/server/jobs";
import { workerStatus } from "@/server/dashboard";

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function createUserCmd(role: "ADMIN" | "OPERATOR" | "VIEWER") {
  const email = arg("email");
  if (!email) throw new Error("--email 이 필요합니다.");
  // 설치 스크립트용: 사용자가 한 명이라도 있으면 아무것도 하지 않는다 (재설치 시 중복 생성 방지)
  if (flag("if-no-users") && (await prisma.user.count()) > 0) {
    console.log("이미 사용자가 있어 관리자 생성을 건너뜁니다.");
    return;
  }
  const input = userCreateSchema.parse({
    email,
    name: arg("name") ?? (role === "ADMIN" ? "관리자" : email.split("@")[0]),
    role: (arg("role") as typeof role | undefined) ?? role,
    password: arg("password"),
  });
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    console.log(`이미 존재하는 사용자입니다: ${input.email} (${existing.role})`);
    return;
  }
  const { user, temporaryPassword } = await createUser(input, { mustChangePassword: !input.password });
  console.log(`✔ 사용자 생성: ${user.email} (${user.role})`);
  if (temporaryPassword) {
    console.log(`  임시 비밀번호: ${temporaryPassword}`);
    console.log("  → 첫 로그인 후 비밀번호를 변경해야 합니다.");
  }
}

async function main() {
  const cmd = process.argv[2];
  switch (cmd) {
    case "create-admin":
      await createUserCmd("ADMIN");
      break;
    case "create-user":
      await createUserCmd("VIEWER");
      break;
    case "reset-password": {
      const email = arg("email")?.toLowerCase();
      const user = email ? await prisma.user.findUnique({ where: { email } }) : null;
      if (!user) throw new Error("사용자를 찾을 수 없습니다. --email 을 확인하세요.");
      const pw = await resetPassword(user.id);
      await prisma.user.update({ where: { id: user.id }, data: { isActive: true } });
      console.log(`✔ ${user.email} 임시 비밀번호: ${pw}`);
      break;
    }
    case "rotate-key": {
      const accounts = await prisma.cloudAccount.findMany();
      let rotated = 0;
      for (const a of accounts) {
        if (isEncryptedWithCurrentKey(a.encryptedSecret)) continue;
        const secret = readSecret(a); // ENCRYPTION_KEY_PREVIOUS로 복호화
        await prisma.cloudAccount.update({ where: { id: a.id }, data: { encryptedSecret: encryptSecret(secret, `cloud-account:${a.id}`) } });
        rotated++;
      }
      console.log(`✔ ${rotated}/${accounts.length}개 계정 자격증명을 현재 키로 재암호화했습니다.`);
      if (rotated) console.log("  이제 ENCRYPTION_KEY_PREVIOUS 값을 지워도 됩니다.");
      break;
    }
    case "collect": {
      const target = arg("account");
      const type = (arg("type") ?? "ALL").toUpperCase();
      const accounts = await prisma.cloudAccount.findMany({
        where: { status: { not: "DISABLED" }, ...(target ? { OR: [{ id: target }, { name: target }] } : {}) },
      });
      if (!accounts.length) throw new Error("대상 계정이 없습니다.");
      for (const a of accounts) {
        if ((a.config as { demo?: unknown } | null)?.demo === true) {
          console.log(`· 건너뜀 (데모 계정): ${a.name}`);
          continue;
        }
        for (const t of type === "ALL" ? (["INVENTORY", "COST"] as const) : [type as "INVENTORY" | "COST"]) {
          const { created } = await enqueueJob(a.id, t, "MANUAL");
          console.log(`${created ? "✔ 예약" : "· 이미 대기 중"}: ${a.name} ${t}`);
        }
      }
      break;
    }
    case "status": {
      const s = await workerStatus();
      const accounts = await prisma.cloudAccount.groupBy({ by: ["provider", "status"], _count: true });
      const resources = await prisma.resource.count({ where: { deletedAt: null } });
      console.log(`worker: ${s.online ? "실행 중" : "중지됨/응답 없음"} (대기 작업 ${s.queued}개)`);
      for (const h of s.instances) console.log(`  - ${h.id} v${h.version} 마지막 신호 ${h.lastBeatAt.toISOString()} 실행 중 ${h.runningJobs}`);
      console.log(`클라우드 계정: ${accounts.map((a) => `${a.provider}/${a.status}=${a._count}`).join(", ") || "없음"}`);
      console.log(`리소스: ${resources}개`);
      break;
    }
    case "purge":
      console.log(await purgeOldData());
      break;
    default:
      console.log(`사용법: npm run cli -- <create-admin|create-user|reset-password|rotate-key|collect|status|purge> [옵션]`);
      process.exitCode = cmd ? 1 : 0;
  }
}

main()
  .catch((err) => {
    console.error(`✖ ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
