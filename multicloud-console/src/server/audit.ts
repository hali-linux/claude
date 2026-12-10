import "server-only";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import type { Prisma } from "@/generated/prisma/client";

/**
 * 감사 로그. 로그인, 자격증명 등록/변경, VM 제어처럼 보안상 의미 있는 행위를 기록한다.
 * 감사 로그 기록 실패가 본 작업을 막지 않도록 오류는 로그만 남긴다.
 * detail에는 절대 비밀값(자격증명, 비밀번호)을 넣지 않는다.
 */
export interface AuditActor {
  id: string;
  email: string;
}

export async function audit(
  actor: AuditActor | null,
  action: string,
  target: { type?: string; id?: string } = {},
  detail: Record<string, unknown> = {},
  meta: { ip?: string | null } = {},
) {
  try {
    await prisma.auditLog.create({
      data: {
        userId: actor?.id ?? null,
        userEmail: actor?.email ?? null,
        action,
        targetType: target.type ?? null,
        targetId: target.id ?? null,
        detail: detail as Prisma.InputJsonValue,
        ip: meta.ip ?? null,
      },
    });
  } catch (err) {
    logger.error("감사 로그 기록 실패", { action, err });
  }
}

export const AUDIT_ACTION_LABEL: Record<string, string> = {
  "auth.login": "로그인",
  "auth.login_failed": "로그인 실패",
  "auth.logout": "로그아웃",
  "auth.password_change": "비밀번호 변경",
  "user.create": "사용자 생성",
  "user.update": "사용자 수정",
  "user.reset_password": "비밀번호 초기화",
  "user.delete": "사용자 삭제",
  "project.create": "프로젝트 생성",
  "project.update": "프로젝트 수정",
  "project.delete": "프로젝트 삭제",
  "account.create": "클라우드 계정 등록",
  "account.update": "클라우드 계정 수정",
  "account.credentials_update": "자격증명 변경",
  "account.delete": "클라우드 계정 삭제",
  "account.verify": "연결 테스트",
  "account.collect": "수동 수집",
  "resource.action": "리소스 제어",
  "budget.create": "예산 생성",
  "budget.update": "예산 수정",
  "budget.delete": "예산 삭제",
  "alert.acknowledge": "알림 확인",
  "alert.resolve": "알림 해결",
};
