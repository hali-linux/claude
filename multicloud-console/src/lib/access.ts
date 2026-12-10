import { forbidden } from "./errors";
import type { UserRole } from "@/generated/prisma/enums";

/**
 * 역할 기반 권한(RBAC).
 *
 * | 권한                         | ADMIN | OPERATOR | VIEWER |
 * |------------------------------|:-----:|:--------:|:------:|
 * | 대시보드·인벤토리·비용 조회      |  ✅   |    ✅    |   ✅   |
 * | 수동 수집 실행 / 연결 테스트     |  ✅   |    ✅    |        |
 * | VM 시작·중지·재시작             |  ✅   |    ✅    |        |
 * | 알림 확인/해결                  |  ✅   |    ✅    |        |
 * | 클라우드 계정·자격증명 관리      |  ✅   |          |        |
 * | 프로젝트·예산 관리              |  ✅   |          |        |
 * | 사용자 관리·감사 로그           |  ✅   |          |        |
 */
export type Permission =
  | "read"
  | "collect"
  | "resource:action"
  | "alert:manage"
  | "account:manage"
  | "project:manage"
  | "budget:manage"
  | "user:manage"
  | "audit:read";

const MATRIX: Record<UserRole, ReadonlySet<Permission>> = {
  ADMIN: new Set<Permission>([
    "read",
    "collect",
    "resource:action",
    "alert:manage",
    "account:manage",
    "project:manage",
    "budget:manage",
    "user:manage",
    "audit:read",
  ]),
  OPERATOR: new Set<Permission>(["read", "collect", "resource:action", "alert:manage"]),
  VIEWER: new Set<Permission>(["read"]),
};

export function can(user: { role: UserRole } | null | undefined, perm: Permission): boolean {
  return !!user && MATRIX[user.role].has(perm);
}

export function assertCan(user: { role: UserRole }, perm: Permission) {
  if (!can(user, perm)) throw forbidden();
}

export const ROLE_LABEL: Record<UserRole, string> = {
  ADMIN: "관리자",
  OPERATOR: "운영자",
  VIEWER: "조회자",
};
