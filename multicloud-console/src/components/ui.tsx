import Link from "next/link";

/** 페이지 제목 + 설명 + 우측 액션 */
export function PageHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink">{title}</h1>
        {description && <p className="mt-1 text-sm text-ink-2">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className = "", bodyClassName = "p-5" }: {
  title?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 border-b border-black/5 px-5 py-3.5">
          {title && <h2 className="text-sm font-semibold text-ink">{title}</h2>}
          {actions}
        </div>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/** 지표 타일: 라벨 · 값 · (선택) 비교 */
export function StatTile({ label, value, sub, href }: { label: string; value: React.ReactNode; sub?: React.ReactNode; href?: string }) {
  const body = (
    <>
      <div className="text-sm text-ink-2">{label}</div>
      <div className="mt-1.5 text-2xl font-semibold tracking-tight text-ink">{value}</div>
      {sub && <div className="mt-1 text-xs text-ink-2">{sub}</div>}
    </>
  );
  return href ? (
    <Link href={href} className="card block p-5 transition hover:border-brand-200 hover:shadow-sm">
      {body}
    </Link>
  ) : (
    <div className="card p-5">{body}</div>
  );
}

export function EmptyState({ title, description, action }: { title: string; description?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="text-sm font-medium text-ink">{title}</div>
      {description && <div className="mt-1 max-w-md text-sm text-ink-2">{description}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** 증감 표시: 비용은 증가가 나쁜 방향이므로 증가=빨강, 감소=초록 (화살표 + 기호로 색 외 단서 제공) */
export function Delta({ current, previous, label }: { current: number; previous: number; label: string }) {
  if (!previous) return <span>{label} 데이터 없음</span>;
  const pct = ((current - previous) / previous) * 100;
  const up = pct >= 0;
  return (
    <span>
      <span className={up ? "font-medium text-red-700" : "font-medium text-[#006c10]"}>
        {up ? "▲" : "▼"} {up ? "+" : ""}
        {pct.toFixed(1)}%
      </span>{" "}
      {label} 대비
    </span>
  );
}

export function Pagination({ page, pages, hrefFor }: { page: number; pages: number; hrefFor: (p: number) => string }) {
  if (pages <= 1) return null;
  const nums = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  const list = [...nums].sort((a, b) => a - b);
  return (
    <nav className="flex items-center justify-center gap-1 py-4" aria-label="페이지">
      {page > 1 && (
        <Link className="btn-ghost btn-sm" href={hrefFor(page - 1)}>
          이전
        </Link>
      )}
      {list.map((n, i) => (
        <span key={n} className="flex items-center gap-1">
          {i > 0 && list[i - 1]! < n - 1 && <span className="px-1 text-ink-2">…</span>}
          <Link
            href={hrefFor(n)}
            aria-current={n === page ? "page" : undefined}
            className={`btn-sm rounded-md px-2.5 py-1 text-xs tabular ${n === page ? "bg-brand-600 text-white" : "text-slate-600 hover:bg-slate-100"}`}
          >
            {n}
          </Link>
        </span>
      ))}
      {page < pages && (
        <Link className="btn-ghost btn-sm" href={hrefFor(page + 1)}>
          다음
        </Link>
      )}
    </nav>
  );
}

/** 표 래퍼: 가로 스크롤 */
export function Table({ children }: { children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-max text-sm">{children}</table>
    </div>
  );
}
