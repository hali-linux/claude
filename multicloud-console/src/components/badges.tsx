import { PROVIDER_COLOR, PROVIDER_LABEL, stateLabel, stateTone } from "@/cloud/catalog";
import type { ProviderKey } from "@/cloud/types";
import { IconAlert, IconCheck, IconInfo, IconX } from "./icons";

/** 공급자 표시: 색 점 + 텍스트 (텍스트는 항상 본문 잉크색, 색은 점에만) */
export function ProviderBadge({ provider, className = "" }: { provider: ProviderKey; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-sm text-ink ${className}`}>
      <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ backgroundColor: PROVIDER_COLOR[provider] }} aria-hidden="true" />
      {PROVIDER_LABEL[provider]}
    </span>
  );
}

const TONE_CLASS = {
  ok: "bg-emerald-50 text-emerald-800 ring-emerald-600/20",
  warn: "bg-amber-50 text-amber-800 ring-amber-600/20",
  bad: "bg-red-50 text-red-800 ring-red-600/20",
  idle: "bg-slate-100 text-slate-700 ring-slate-500/20",
  none: "bg-slate-50 text-slate-500 ring-slate-400/20",
} as const;

export function Pill({ tone, children, icon }: { tone: keyof typeof TONE_CLASS; children: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset ${TONE_CLASS[tone]}`}>
      {icon}
      {children}
    </span>
  );
}

export function StateBadge({ state }: { state: string | null | undefined }) {
  return <Pill tone={stateTone(state)}>{stateLabel(state)}</Pill>;
}

const ACCOUNT_STATUS: Record<string, { label: string; tone: keyof typeof TONE_CLASS }> = {
  ACTIVE: { label: "정상", tone: "ok" },
  PENDING: { label: "확인 대기", tone: "idle" },
  ERROR: { label: "오류", tone: "bad" },
  DISABLED: { label: "비활성", tone: "none" },
};

export function AccountStatusBadge({ status }: { status: string }) {
  const s = ACCOUNT_STATUS[status] ?? { label: status, tone: "idle" as const };
  const icon = s.tone === "ok" ? <IconCheck className="size-3" /> : s.tone === "bad" ? <IconAlert className="size-3" /> : null;
  return (
    <Pill tone={s.tone} icon={icon}>
      {s.label}
    </Pill>
  );
}

const JOB_STATUS: Record<string, { label: string; tone: keyof typeof TONE_CLASS }> = {
  QUEUED: { label: "대기", tone: "idle" },
  RUNNING: { label: "실행 중", tone: "warn" },
  SUCCEEDED: { label: "성공", tone: "ok" },
  PARTIAL: { label: "일부 실패", tone: "warn" },
  FAILED: { label: "실패", tone: "bad" },
  CANCELED: { label: "취소", tone: "none" },
};

export function JobStatusBadge({ status }: { status: string }) {
  const s = JOB_STATUS[status] ?? { label: status, tone: "idle" as const };
  return <Pill tone={s.tone}>{s.label}</Pill>;
}

const SEVERITY: Record<string, { label: string; tone: keyof typeof TONE_CLASS; icon: React.ReactNode }> = {
  CRITICAL: { label: "심각", tone: "bad", icon: <IconX className="size-3" /> },
  WARNING: { label: "경고", tone: "warn", icon: <IconAlert className="size-3" /> },
  INFO: { label: "정보", tone: "idle", icon: <IconInfo className="size-3" /> },
};

/** 심각도: 색만으로 구분하지 않도록 아이콘 + 라벨을 함께 표시 */
export function SeverityBadge({ severity }: { severity: string }) {
  const s = SEVERITY[severity] ?? SEVERITY.INFO!;
  return (
    <Pill tone={s.tone} icon={s.icon}>
      {s.label}
    </Pill>
  );
}

const ALERT_STATUS: Record<string, { label: string; tone: keyof typeof TONE_CLASS }> = {
  OPEN: { label: "열림", tone: "bad" },
  ACKNOWLEDGED: { label: "확인함", tone: "warn" },
  RESOLVED: { label: "해결됨", tone: "ok" },
};

export function AlertStatusBadge({ status }: { status: string }) {
  const s = ALERT_STATUS[status] ?? { label: status, tone: "idle" as const };
  return <Pill tone={s.tone}>{s.label}</Pill>;
}
