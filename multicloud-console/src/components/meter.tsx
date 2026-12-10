import { IconAlert, IconCheck, IconX } from "./icons";

/**
 * 예산 미터: 채움 색이 심각도를 나타내고, 빈 트랙은 같은 색 계열의 밝은 단계.
 * 상태는 색만이 아니라 아이콘 + 라벨로도 표시한다.
 */
export function budgetLevel(percent: number) {
  if (percent >= 100) return { fill: "#dc3c3d", track: "#fde2e2", label: "초과", icon: <IconX className="size-3.5" /> };
  if (percent >= 80) return { fill: "#fbb315", track: "#fef0cd", label: "주의", icon: <IconAlert className="size-3.5" /> };
  return { fill: "#2370cd", track: "#cce3fd", label: "정상", icon: <IconCheck className="size-3.5" /> };
}

export function Meter({ percent, forecastPercent, label }: { percent: number; forecastPercent?: number; label: string }) {
  const lvl = budgetLevel(percent);
  const clamped = Math.min(100, Math.max(0, percent));
  const fc = forecastPercent !== undefined ? Math.min(100, Math.max(0, forecastPercent)) : undefined;
  return (
    <div>
      <div
        className="relative h-2.5 w-full overflow-hidden rounded-full"
        style={{ backgroundColor: lvl.track }}
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped)}
        aria-label={label}
      >
        <div className="h-full rounded-full" style={{ width: `${clamped}%`, backgroundColor: lvl.fill }} />
        {fc !== undefined && fc > clamped && (
          // 월말 예상치 위치 표시 (얇은 세로선)
          <div className="absolute inset-y-0 w-0.5 bg-ink/50" style={{ left: `calc(${fc}% - 1px)` }} title="월말 예상" />
        )}
      </div>
      <div className="mt-1.5 flex items-center gap-1 text-xs text-ink-2">
        <span className="inline-flex items-center gap-1 font-medium text-ink">
          {lvl.icon}
          {lvl.label}
        </span>
        · {percent.toFixed(1)}% 사용
        {forecastPercent !== undefined && <> · 월말 예상 {forecastPercent.toFixed(0)}%</>}
      </div>
    </div>
  );
}
