import { requirePageUser } from "@/lib/page-context";
import { ROLE_LABEL } from "@/lib/access";
import { env, fxRates } from "@/lib/env";
import { workerStatus } from "@/server/dashboard";
import { fmtDateTime, fmtRelative } from "@/lib/format";
import { Card, PageHeader } from "@/components/ui";
import { Pill } from "@/components/badges";
import { PasswordForm } from "./password-form";
import pkg from "../../../../package.json" with { type: "json" };

export const metadata = { title: "설정" };

export default async function SettingsPage() {
  const user = await requirePageUser("read", { allowPasswordChange: true });

  if (user.mustChangePassword) {
    return (
      <div className="mx-auto max-w-md">
        <PageHeader title="비밀번호 변경" description="처음 로그인했거나 관리자가 비밀번호를 초기화했습니다. 계속하려면 새 비밀번호를 정해주세요." />
        <div className="card p-6">
          <PasswordForm forced />
        </div>
      </div>
    );
  }

  const e = env();
  const worker = await workerStatus();
  const fx = Object.entries(fxRates());

  const sys: [string, React.ReactNode][] = [
    ["버전", `v${pkg.version}`],
    [
      "수집 worker",
      <span key="w" className="inline-flex items-center gap-2">
        {worker.online ? <Pill tone="ok">실행 중</Pill> : <Pill tone="bad">응답 없음</Pill>}
        <span className="text-xs text-ink-2">대기 작업 {worker.queued}개</span>
      </span>,
    ],
    ...worker.instances.map(
      (h) =>
        [
          `· ${h.id}`,
          <span key={h.id} className="text-xs text-ink-2" title={fmtDateTime(h.lastBeatAt)}>
            v{h.version} · 마지막 신호 {fmtRelative(h.lastBeatAt)} · 실행 중 작업 {h.runningJobs}
          </span>,
        ] as [string, React.ReactNode],
    ),
    ["기준 통화", e.COST_BASE_CURRENCY],
    ["환율 (1단위 → 기준 통화)", fx.length ? fx.map(([k, v]) => `${k} ${v}`).join(", ") : "설정 없음 (기준 통화와 다른 비용은 환산하지 않음)"],
    ["비용 수집", `최근 ${e.COST_LOOKBACK_DAYS}일 최초 적재, 이후 ${e.COST_COLLECT_INTERVAL_HOURS}시간마다 최근 ${e.COST_REFRESH_DAYS}일 갱신`],
    ["보관 기간", `삭제된 리소스 ${e.RESOURCE_RETENTION_DAYS}일 · 작업 이력 ${e.JOB_RETENTION_DAYS}일 · 감사 로그 ${e.AUDIT_RETENTION_DAYS}일`],
    ["알림 웹훅", e.ALERT_WEBHOOK_URL ? `설정됨 (${e.ALERT_WEBHOOK_FORMAT})` : "설정 안 함"],
    ["시간대", process.env.TZ || "Asia/Seoul"],
  ];

  return (
    <>
      <PageHeader title="설정" />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="내 계정">
          <dl className="mb-6 grid grid-cols-3 gap-y-2 text-sm">
            <dt className="text-ink-2">이름</dt>
            <dd className="col-span-2 text-ink">{user.name}</dd>
            <dt className="text-ink-2">이메일</dt>
            <dd className="col-span-2 text-ink">{user.email}</dd>
            <dt className="text-ink-2">역할</dt>
            <dd className="col-span-2 text-ink">{ROLE_LABEL[user.role]}</dd>
          </dl>
          <h3 className="mb-3 text-sm font-semibold text-ink">비밀번호 변경</h3>
          <PasswordForm />
        </Card>
        <Card title="시스템 정보" bodyClassName="p-0">
          <dl className="divide-y divide-black/5">
            {sys.map(([k, v]) => (
              <div key={k} className="grid grid-cols-3 gap-4 px-5 py-2.5 text-sm">
                <dt className="text-ink-2">{k}</dt>
                <dd className="col-span-2 break-words text-ink">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="border-t border-grid px-5 py-3 text-xs text-ink-2">설정 값은 서버의 /etc/mcc/mcc.env 파일에서 바꾸고 서비스를 재시작하면 반영됩니다.</p>
        </Card>
      </div>
    </>
  );
}
