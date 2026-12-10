import { AppShell } from "@/components/app-shell";
import { requirePageUser } from "@/lib/page-context";
import { ROLE_LABEL } from "@/lib/access";
import { prisma } from "@/lib/db";
import { isWorkerOnline } from "@/server/dashboard";

/** 로그인 사용자 영역 공통 레이아웃: 사이드바 + 헤더 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // 비밀번호 변경 강제 상태에서도 /settings 는 열려야 하므로 여기서는 강제 이동하지 않는다(각 페이지에서 검사).
  const user = await requirePageUser("read", { allowPasswordChange: true });
  const [openAlerts, workerOnline] = await Promise.all([prisma.alert.count({ where: { status: "OPEN" } }), isWorkerOnline()]);
  return (
    <AppShell
      user={{ name: user.name, email: user.email, roleLabel: ROLE_LABEL[user.role] }}
      isAdmin={user.role === "ADMIN"}
      openAlerts={openAlerts}
      workerOnline={workerOnline}
    >
      {children}
    </AppShell>
  );
}
