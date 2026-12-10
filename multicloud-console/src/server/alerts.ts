import "server-only";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import type { AlertSeverity } from "@/generated/prisma/enums";

/**
 * 알림 (Cloudforet alert-manager + notification의 축소판)
 *  - dedupeKey가 같은 알림이 OPEN/ACKNOWLEDGED 상태로 있으면 새로 만들지 않는다(알림 폭주 방지).
 *  - ALERT_WEBHOOK_URL이 설정되어 있으면 Slack 또는 일반 JSON 형식으로 전송한다.
 */
export interface NewAlert {
  severity: AlertSeverity;
  source: "budget" | "collector" | "account";
  title: string;
  message: string;
  accountId?: string | null;
  budgetId?: string | null;
  dedupeKey?: string;
}

export async function raiseAlert(input: NewAlert) {
  if (input.dedupeKey) {
    const existing = await prisma.alert.findFirst({
      where: { dedupeKey: input.dedupeKey, status: { in: ["OPEN", "ACKNOWLEDGED"] } },
    });
    if (existing) {
      // 같은 원인의 알림이 이미 열려 있으면 메시지만 최신으로 갱신
      await prisma.alert.update({ where: { id: existing.id }, data: { message: input.message.slice(0, 2000) } });
      return { alert: existing, created: false };
    }
  }
  const alert = await prisma.alert.create({
    data: {
      severity: input.severity,
      source: input.source,
      title: input.title.slice(0, 200),
      message: input.message.slice(0, 2000),
      accountId: input.accountId ?? null,
      budgetId: input.budgetId ?? null,
      dedupeKey: input.dedupeKey ?? null,
    },
  });
  await sendWebhook(alert.severity, alert.title, alert.message).catch((err) => logger.warn("알림 Webhook 전송 실패", { err }));
  return { alert, created: true };
}

/** 원인이 해소되면 열린 알림을 자동으로 해결 처리한다 (예: 수집이 다시 성공) */
export async function autoResolve(dedupeKey: string) {
  await prisma.alert.updateMany({
    where: { dedupeKey, status: { in: ["OPEN", "ACKNOWLEDGED"] } },
    data: { status: "RESOLVED", resolvedAt: new Date() },
  });
}

const SEVERITY_EMOJI: Record<AlertSeverity, string> = { INFO: "ℹ️", WARNING: "⚠️", CRITICAL: "🚨" };

export async function sendWebhook(severity: AlertSeverity, title: string, message: string) {
  const { ALERT_WEBHOOK_URL: url, ALERT_WEBHOOK_FORMAT: format, APP_URL } = env();
  if (!url) return;
  const body =
    format === "slack"
      ? { text: `${SEVERITY_EMOJI[severity]} *[멀티클라우드 콘솔] ${title}*\n${message}\n<${APP_URL}/alerts|알림 확인하기>` }
      : { source: "multicloud-console", severity, title, message, url: `${APP_URL}/alerts`, time: new Date().toISOString() };
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Webhook HTTP ${res.status}`);
}
