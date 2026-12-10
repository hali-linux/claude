"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fmtMoney, fmtMoneyCompact } from "@/lib/format";

/**
 * 차트 컴포넌트 (외부 라이브러리 없이 SVG).
 * 데이터 시각화 원칙:
 *  - 막대 두께 ≤ 24px, 데이터 끝 4px 라운드 / 기준선 쪽은 직각, 누적 구간 사이 2px 표면색 간격
 *  - 격자/축은 1px 실선 회색으로 조용하게, 텍스트는 본문 잉크색(데이터 색 사용 금지)
 *  - 2개 이상 계열이면 범례 표시, 호버/포커스 툴팁은 해당 X의 모든 계열 값을 보여준다
 *  - 툴팁 없이도 값을 읽을 수 있도록 "표로 보기"를 제공한다
 */

export interface Series {
  key: string;
  label: string;
  color: string;
}

/** 0부터 시작하는 보기 좋은 눈금 */
export function niceTicks(max: number, count = 4): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const ticks: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(Number(v.toFixed(10)));
  if (ticks[ticks.length - 1]! < max) ticks.push(ticks[ticks.length - 1]! + step);
  return ticks;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    ro.observe(el);
    setWidth(Math.floor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** 위쪽 모서리만 둥근 막대 경로 */
function topRoundedRect(x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

export function Legend({ series }: { series: Series[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-2">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-[3px]" style={{ backgroundColor: s.color }} aria-hidden="true" />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

export interface StackedBarProps {
  periods: string[];
  /** 아래에서 위로 쌓는 순서 */
  series: Series[];
  /** values[periodIndex][seriesKey] */
  values: Record<string, number>[];
  currency: string;
  height?: number;
  /** 기간 라벨 형식 (서버 컴포넌트에서 함수를 넘길 수 없으므로 형식 이름으로 받는다) */
  periodFormat?: "auto" | "raw";
  /** 표 보기의 첫 열 제목 */
  periodLabel?: string;
  ariaLabel: string;
}

/** YYYY-MM-DD → 12/1, YYYY-MM → 26.12 */
function autoPeriod(p: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(p)) return `${Number(p.slice(5, 7))}/${Number(p.slice(8, 10))}`;
  if (/^\d{4}-\d{2}$/.test(p)) return `${p.slice(2, 4)}.${p.slice(5, 7)}`;
  return p;
}

export function StackedBarChart({ periods, series, values, currency, height = 260, periodFormat = "auto", periodLabel = "기간", ariaLabel }: StackedBarProps) {
  const formatPeriod = periodFormat === "auto" ? autoPeriod : (p: string) => p;
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  const totals = useMemo(() => values.map((v) => series.reduce((s, x) => s + Math.max(0, v[x.key] ?? 0), 0)), [values, series]);
  const ticks = useMemo(() => niceTicks(Math.max(...totals, 0)), [totals]);
  const yMax = ticks[ticks.length - 1]!;

  const margin = { top: 8, right: 8, bottom: 26, left: 64 };
  const plotW = Math.max(0, width - margin.left - margin.right);
  const plotH = height - margin.top - margin.bottom;
  const band = periods.length ? plotW / periods.length : 0;
  const barW = Math.max(2, Math.min(24, band * 0.68));
  const y = (v: number) => margin.top + plotH - (v / yMax) * plotH;
  // X 라벨이 겹치지 않도록 간격을 둔다 (라벨 1개당 약 44px)
  const labelEvery = Math.max(1, Math.ceil(periods.length / Math.max(1, Math.floor(plotW / 48))));

  const hovered = hover !== null ? { period: periods[hover]!, value: values[hover]!, total: totals[hover]! } : null;
  const tooltipLeft = hover !== null ? margin.left + band * hover + band / 2 : 0;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        {series.length > 1 ? <Legend series={series} /> : <span />}
        <button type="button" className="btn-ghost btn-sm" onClick={() => setShowTable((v) => !v)} aria-pressed={showTable}>
          {showTable ? "차트로 보기" : "표로 보기"}
        </button>
      </div>

      {showTable ? (
        <DataTable periods={periods} series={series} values={values} totals={totals} currency={currency} formatPeriod={formatPeriod} periodLabel={periodLabel} />
      ) : (
        <div ref={wrapRef} className="relative w-full" style={{ height }}>
          {width > 0 && (
            <svg width={width} height={height} role="img" aria-label={ariaLabel} className="block select-none">
              {/* 격자 + Y축 눈금 */}
              {ticks.map((t) => (
                <g key={t}>
                  <line x1={margin.left} x2={width - margin.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? "#c2c2c2" : "#e7e7e7"} strokeWidth={1} shapeRendering="crispEdges" />
                  <text x={margin.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="#666666" className="tabular">
                    {fmtMoneyCompact(t, currency)}
                  </text>
                </g>
              ))}
              {/* 막대 */}
              {periods.map((p, i) => {
                const x = margin.left + band * i + (band - barW) / 2;
                let acc = 0;
                const visible = series.filter((s) => (values[i]![s.key] ?? 0) > 0);
                return (
                  <g key={p} opacity={hover === null || hover === i ? 1 : 0.55}>
                    {visible.map((s, si) => {
                      const v = values[i]![s.key] ?? 0;
                      const y0 = y(acc);
                      acc += v;
                      const y1 = y(acc);
                      const isTop = si === visible.length - 1;
                      // 구간 사이 2px 표면색 간격 (맨 아래 구간은 기준선에 붙임)
                      const gap = si === 0 ? 0 : 2;
                      const h = Math.max(0, y0 - y1 - gap);
                      if (h <= 0.3) return null;
                      return isTop ? (
                        <path key={s.key} d={topRoundedRect(x, y1, barW, h, 4)} fill={s.color} />
                      ) : (
                        <rect key={s.key} x={x} y={y1} width={barW} height={h} fill={s.color} />
                      );
                    })}
                  </g>
                );
              })}
              {/* X축 라벨 */}
              {periods.map((p, i) =>
                i % labelEvery === 0 ? (
                  <text key={p} x={margin.left + band * i + band / 2} y={height - 8} textAnchor="middle" fontSize={11} fill="#666666" className="tabular">
                    {formatPeriod(p)}
                  </text>
                ) : null,
              )}
              {/* 호버/포커스 영역: 막대보다 넓은 열 전체 */}
              {periods.map((p, i) => (
                <rect
                  key={`hit-${p}`}
                  x={margin.left + band * i}
                  y={margin.top}
                  width={band}
                  height={plotH}
                  fill="transparent"
                  tabIndex={0}
                  aria-label={`${formatPeriod(p)} 합계 ${fmtMoney(totals[i]!, currency)}`}
                  onPointerEnter={() => setHover(i)}
                  onPointerLeave={() => setHover(null)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                  className="outline-none"
                />
              ))}
            </svg>
          )}
          {hovered && (
            <div
              className="pointer-events-none absolute top-0 z-10 min-w-44 rounded-lg border border-black/10 bg-white px-3 py-2 text-xs shadow-lg"
              style={{
                left: Math.min(Math.max(tooltipLeft, 90), Math.max(90, width - 90)),
                transform: "translateX(-50%)",
              }}
              role="status"
            >
              <div className="mb-1 text-ink-2">{formatPeriod(hovered.period)}</div>
              <div className="mb-1.5 text-sm font-semibold text-ink tabular">{fmtMoney(hovered.total, currency)}</div>
              <ul className="space-y-0.5">
                {[...series].reverse().map((s) => (
                  <li key={s.key} className="flex items-center gap-2">
                    <span className="inline-block h-0.5 w-3 rounded" style={{ backgroundColor: s.color }} aria-hidden="true" />
                    <span className="font-medium text-ink tabular">{fmtMoney(hovered.value[s.key] ?? 0, currency)}</span>
                    <span className="truncate text-ink-2">{s.label}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function DataTable({
  periods,
  series,
  values,
  totals,
  currency,
  formatPeriod,
  periodLabel,
}: {
  periods: string[];
  series: Series[];
  values: Record<string, number>[];
  totals: number[];
  currency: string;
  formatPeriod: (p: string) => string;
  periodLabel: string;
}) {
  return (
    <div className="max-h-80 overflow-auto rounded-lg border border-black/5">
      <table className="w-full min-w-max text-xs">
        <thead className="sticky top-0 bg-slate-50">
          <tr>
            <th className="th">{periodLabel}</th>
            {series.map((s) => (
              <th key={s.key} className="th text-right">
                {s.label}
              </th>
            ))}
            <th className="th text-right">합계</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-black/5">
          {periods.map((p, i) => (
            <tr key={p}>
              <td className="px-3 py-1.5 tabular">{formatPeriod(p)}</td>
              {series.map((s) => (
                <td key={s.key} className="px-3 py-1.5 text-right tabular">
                  {fmtMoney(values[i]![s.key] ?? 0, currency)}
                </td>
              ))}
              <td className="px-3 py-1.5 text-right font-medium tabular">{fmtMoney(totals[i]!, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 가로 막대 순위 (단일 계열이므로 범례 없음, 값은 막대 끝에) */
export function RankBars({ items, currency, color = "#257de0" }: { items: { label: string; amount: number }[]; currency: string; color?: string }) {
  const max = Math.max(...items.map((i) => i.amount), 0);
  return (
    <ul className="space-y-3">
      {items.map((it) => (
        <li key={it.label}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate text-ink" title={it.label}>
              {it.label}
            </span>
            <span className="shrink-0 font-medium text-ink tabular">{fmtMoney(it.amount, currency)}</span>
          </div>
          <div className="h-2 w-full">
            <div className="h-2 rounded-r-[4px]" style={{ width: `${max > 0 ? Math.max(1, (it.amount / max) * 100) : 0}%`, backgroundColor: color }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
