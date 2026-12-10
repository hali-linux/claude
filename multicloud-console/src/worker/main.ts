/**
 * 수집 worker 프로세스 (systemd: mcc-worker.service)
 *
 *   npm run worker
 *
 * 하는 일
 *  - 30초마다 생존 신호(WorkerHeartbeat) 기록 → 콘솔 화면에서 worker 상태 확인
 *  - 1분마다 스케줄러 실행 → 예약 시각이 된 계정의 인벤토리/비용 수집 작업 생성
 *  - 대기 중인 작업을 WORKER_CONCURRENCY 개까지 동시에 실행
 *  - 1시간마다 보관 기간이 지난 데이터 정리, 멈춘 작업 복구
 * SIGTERM을 받으면 새 작업을 받지 않고 실행 중인 작업이 끝날 때까지 기다린다.
 */
import "dotenv/config";
import os from "node:os";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { claimJob, purgeOldData, recoverStaleJobs, releaseWorkerJobs, runJob, scheduleDueJobs } from "@/server/jobs";
import pkg from "../../package.json" with { type: "json" };

const workerId = `${os.hostname()}:${process.pid}`;
const startedAt = new Date();
const running = new Set<Promise<void>>();
let stopping = false;

const timers: NodeJS.Timeout[] = [];

async function heartbeat() {
  await prisma.workerHeartbeat.upsert({
    where: { id: workerId },
    create: { id: workerId, version: pkg.version, startedAt, lastBeatAt: new Date(), runningJobs: running.size },
    update: { lastBeatAt: new Date(), runningJobs: running.size },
  });
  // 오래된 다른 worker 기록 정리 (1일 이상 신호 없음)
  await prisma.workerHeartbeat.deleteMany({ where: { lastBeatAt: { lt: new Date(Date.now() - 24 * 3600_000) } } });
}

async function schedule() {
  const created = await scheduleDueJobs();
  if (created) logger.info("수집 작업 예약", { created });
}

async function maintenance() {
  const stale = await recoverStaleJobs();
  const purged = await purgeOldData();
  logger.info("정기 정리 완료", { staleJobs: stale, ...purged });
}

async function pump() {
  const { WORKER_CONCURRENCY } = env();
  while (!stopping && running.size < WORKER_CONCURRENCY) {
    const job = await claimJob(workerId);
    if (!job) break;
    const p = runJob(job, (msg, meta) => logger.info(msg, { jobId: job.id, ...meta }))
      .catch((err) => logger.error("작업 실행 중 예기치 않은 오류", { jobId: job.id, err }))
      .finally(() => running.delete(p));
    running.add(p);
  }
}

function every(ms: number, name: string, fn: () => Promise<unknown>, runNow = true) {
  let busy = false;
  const tick = async () => {
    if (busy || stopping) return;
    busy = true;
    try {
      await fn();
    } catch (err) {
      logger.error(`${name} 실패`, { err });
    } finally {
      busy = false;
    }
  };
  if (runNow) void tick();
  timers.push(setInterval(tick, ms));
}

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info("worker 종료 요청", { signal, running: running.size });
  for (const t of timers) clearInterval(t);
  // 실행 중인 작업은 최대 10분까지 기다린다 (systemd TimeoutStopSec와 맞춤)
  await Promise.race([Promise.allSettled([...running]), new Promise((r) => setTimeout(r, 10 * 60_000))]);
  await releaseWorkerJobs(workerId).catch(() => {});
  await prisma.workerHeartbeat.delete({ where: { id: workerId } }).catch(() => {});
  await prisma.$disconnect().catch(() => {});
  logger.info("worker 종료");
  process.exit(0);
}

async function main() {
  const e = env(); // 환경변수 오류는 여기서 즉시 드러난다
  logger.info("worker 시작", { workerId, version: pkg.version, concurrency: e.WORKER_CONCURRENCY });
  await releaseWorkerJobs(workerId);

  every(30_000, "heartbeat", heartbeat);
  every(60_000, "scheduler", schedule);
  every(e.WORKER_POLL_INTERVAL_SEC * 1000, "job pump", pump);
  every(3600_000, "maintenance", maintenance);

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  logger.error("worker 시작 실패", { err });
  process.exit(1);
});
