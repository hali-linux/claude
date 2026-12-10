/**
 * 화면 표시용 포맷터 (서버/클라이언트 공용).
 * 시간대는 TZ(서버) 또는 NEXT_PUBLIC_TIMEZONE(클라이언트), 기본 Asia/Seoul.
 */
export const TZ = process.env.NEXT_PUBLIC_TIMEZONE || process.env.TZ || "Asia/Seoul";

const NO_DECIMALS = new Set(["KRW", "JPY"]);

// USD는 "US$"가 아닌 "$"로 보이도록 en-US 형식, 원화는 ko-KR 형식(₩)을 쓴다
const localeFor = (currency: string) => (currency === "KRW" ? "ko-KR" : "en-US");

export function fmtMoney(n: number, currency = "USD", opts: { decimals?: number } = {}) {
  const d = opts.decimals ?? (NO_DECIMALS.has(currency) ? 0 : 2);
  try {
    return new Intl.NumberFormat(localeFor(currency), { style: "currency", currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
  } catch {
    return `${n.toFixed(d)} ${currency}`;
  }
}

/** 축/타일용 간단 표기: 10,000 미만은 그대로, 이상은 1.2만 대신 국제 표기(12K) */
export function fmtMoneyCompact(n: number, currency = "USD") {
  if (Math.abs(n) < 10_000) {
    const decimals = Number.isInteger(n) || NO_DECIMALS.has(currency) || Math.abs(n) >= 100 ? 0 : 2;
    return fmtMoney(n, currency, { decimals });
  }
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }).format(n);
  } catch {
    return `${n.toFixed(0)} ${currency}`;
  }
}

export function fmtNumber(n: number) {
  return new Intl.NumberFormat("ko-KR").format(n);
}

export function fmtPercent(n: number, digits = 1) {
  return `${n.toFixed(digits)}%`;
}

export function fmtDateTime(d: Date | string | null | undefined) {
  if (!d) return "-";
  const date = typeof d === "string" ? new Date(d) : d;
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function fmtDate(d: Date | string | null | undefined) {
  if (!d) return "-";
  const date = typeof d === "string" ? new Date(d) : d;
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function fmtRelative(d: Date | string | null | undefined, now = Date.now()) {
  if (!d) return "-";
  const t = (typeof d === "string" ? new Date(d) : d).getTime();
  const diff = Math.round((now - t) / 1000);
  const future = diff < 0;
  const s = Math.abs(diff);
  let text: string;
  if (s < 60) text = `${s}초`;
  else if (s < 3600) text = `${Math.floor(s / 60)}분`;
  else if (s < 86400) text = `${Math.floor(s / 3600)}시간`;
  else text = `${Math.floor(s / 86400)}일`;
  return future ? `${text} 후` : `${text} 전`;
}

export function fmtDuration(start: Date | string | null, end: Date | string | null) {
  if (!start || !end) return "-";
  const s = Math.max(0, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 1000));
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`;
}
