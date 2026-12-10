import { requirePageUser } from "@/lib/page-context";
import { prisma } from "@/lib/db";
import { ROLE_LABEL } from "@/lib/access";
import { publicUserSelect } from "@/server/users";
import { fmtDateTime, fmtRelative } from "@/lib/format";
import { PageHeader, Table } from "@/components/ui";
import { Pill } from "@/components/badges";
import { UserCreate, UserRowActions } from "./user-actions";

export const metadata = { title: "사용자" };

export default async function UsersPage() {
  const me = await requirePageUser("user:manage");
  const users = await prisma.user.findMany({ orderBy: { createdAt: "asc" }, select: publicUserSelect });

  return (
    <>
      <PageHeader
        title="사용자"
        description="관리자는 모든 기능, 운영자는 수집·VM 제어·알림 처리, 조회자는 조회만 할 수 있습니다."
        actions={<UserCreate />}
      />
      <div className="card overflow-hidden">
        <Table>
          <thead>
            <tr>
              <th className="th">이름 / 이메일</th>
              <th className="th">역할</th>
              <th className="th">상태</th>
              <th className="th">마지막 로그인</th>
              <th className="th">생성일</th>
              <th className="th text-right">관리</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td className="td">
                  <div className="font-medium text-ink">
                    {u.name}
                    {u.id === me.id && <span className="ml-1.5 text-xs text-ink-2">(나)</span>}
                  </div>
                  <div className="text-xs text-ink-2">{u.email}</div>
                </td>
                <td className="td">{ROLE_LABEL[u.role]}</td>
                <td className="td">
                  <div className="flex flex-wrap gap-1">
                    {u.isActive ? <Pill tone="ok">활성</Pill> : <Pill tone="idle">비활성</Pill>}
                    {u.mustChangePassword && <Pill tone="warn">비밀번호 변경 대기</Pill>}
                  </div>
                </td>
                <td className="td text-xs" title={fmtDateTime(u.lastLoginAt)}>
                  {u.lastLoginAt ? fmtRelative(u.lastLoginAt) : "없음"}
                </td>
                <td className="td text-xs">{fmtDateTime(u.createdAt)}</td>
                <td className="td text-right">
                  {u.id !== me.id && <UserRowActions user={{ id: u.id, name: u.name, email: u.email, role: u.role, isActive: u.isActive }} />}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </>
  );
}
