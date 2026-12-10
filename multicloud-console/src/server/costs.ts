import "server-only";
import { prisma } from "@/lib/db";
import { env, fxRates } from "@/lib/env";
import { Prisma } from "@/generated/prisma/client";
import type { CostRow, DateRange } from "@/cloud/types";
import type { CloudAccount, Provider } from "@/generated/prisma/client";

/**
 * 비용 데이터 (Cloudforet cost-analysis).
 *  - 수집: 기간 단위로 "삭제 후 다시 넣기" → 공급자가 과거 비용을 정정해도 정확히 반영된다.
 *  - 원래 통화(amount)와 기준 통화(amountBase, FX_RATES 환율 적용)를 함께 저장한다.
 */

/** 원래 통화 금액 → 기준 통화. 환율 정보가 없으면 null (호출부에서 경고) */
export function toBase(amount: number, currency: string): number | null {
  const rate = fxRates()[currency.toUpperCase()];
  return rate === undefined ? null : amount * rate;
}

export async function syncCosts(account: Pick<CloudAccount, "id" | "provider">, rows: CostRow[], range: DateRange) {
  const missingFx = new Set<string>();
  // 같은 (날짜, 서비스, 리전)이 여러 번 오면 합산 (예: 통화 단위로 나뉜 행)
  const merged = new Map<string, CostRow & { amountBase: number }>();
  for (const r of rows) {
    if (r.date < range.start || r.date >= range.end) continue;
    const base = toBase(r.amount, r.currency);
    if (base === null) missingFx.add(r.currency);
    const service = r.service.slice(0, 200);
    const region = r.region.slice(0, 64);
    const key = `${r.date}|${service}|${region}`;
    const cur = merged.get(key);
    if (cur) {
      cur.amount += r.amount;
      cur.amountBase += base ?? 0;
    } else {
      merged.set(key, { ...r, service, region, amountBase: base ?? 0 });
    }
  }
  const data = [...merged.values()].map((r) => ({
    accountId: account.id,
    provider: account.provider,
    date: new Date(`${r.date}T00:00:00Z`),
    service: r.service,
    region: r.region,
    currency: r.currency.slice(0, 8),
    amount: new Prisma.Decimal(r.amount.toFixed(6)),
    amountBase: new Prisma.Decimal(r.amountBase.toFixed(6)),
  }));
  await prisma.$transaction([
    prisma.costRecord.deleteMany({
      where: { accountId: account.id, date: { gte: new Date(`${range.start}T00:00:00Z`), lt: new Date(`${range.end}T00:00:00Z`) } },
    }),
    prisma.costRecord.createMany({ data }),
  ]);
  return { rows: data.length, missingFx: [...missingFx] };
}

/* ─────────────────────────── 조회 ─────────────────────────── */

export type CostGroupBy = "provider" | "account" | "project" | "service" | "region";
export type Granularity = "day" | "month";

export interface CostFilter {
  start: string; // YYYY-MM-DD 포함
  end: string; // YYYY-MM-DD 미포함
  provider?: Provider;
  accountId?: string;
  projectId?: string;
}

function whereSql(f: CostFilter) {
  const conds: Prisma.Sql[] = [
    Prisma.sql`c."date" >= ${new Date(`${f.start}T00:00:00Z`)}::date`,
    Prisma.sql`c."date" < ${new Date(`${f.end}T00:00:00Z`)}::date`,
  ];
  if (f.provider) conds.push(Prisma.sql`c."provider" = ${f.provider}::"Provider"`);
  if (f.accountId) conds.push(Prisma.sql`c."accountId" = ${f.accountId}`);
  if (f.projectId) conds.push(Prisma.sql`a."projectId" = ${f.projectId}`);
  return Prisma.join(conds, " AND ");
}

function groupExpr(groupBy: CostGroupBy): Prisma.Sql {
  // 화이트리스트로만 SQL 조각을 고른다 (사용자 입력을 SQL에 직접 넣지 않음)
  switch (groupBy) {
    case "provider":
      return Prisma.sql`c."provider"::text`;
    case "account":
      return Prisma.sql`a."name"`;
    case "project":
      return Prisma.sql`COALESCE(p."name", '(프로젝트 없음)')`;
    case "service":
      return Prisma.sql`c."service"`;
    case "region":
      return Prisma.sql`COALESCE(NULLIF(c."region", ''), '(전역)')`;
  }
}

export interface CostPoint {
  period: string;
  group: string;
  amount: number;
}

/** 기간 × 그룹별 합계 (차트용) */
export async function costSeries(f: CostFilter, groupBy: CostGroupBy, granularity: Granularity): Promise<CostPoint[]> {
  const period =
    granularity === "month" ? Prisma.sql`to_char(c."date", 'YYYY-MM')` : Prisma.sql`to_char(c."date", 'YYYY-MM-DD')`;
  const rows = await prisma.$queryRaw<{ period: string; grp: string; amount: Prisma.Decimal }[]>`
    SELECT ${period} AS period, ${groupExpr(groupBy)} AS grp, SUM(c."amountBase") AS amount
    FROM "CostRecord" c
    JOIN "CloudAccount" a ON a."id" = c."accountId"
    LEFT JOIN "Project" p ON p."id" = a."projectId"
    WHERE ${whereSql(f)}
    GROUP BY 1, 2
    ORDER BY 1, 2`;
  return rows.map((r) => ({ period: r.period, group: r.grp, amount: Number(r.amount) }));
}

/** 그룹별 합계 (표/순위용) */
export async function costBreakdown(f: CostFilter, groupBy: CostGroupBy, limit = 500): Promise<{ group: string; amount: number }[]> {
  const rows = await prisma.$queryRaw<{ grp: string; amount: Prisma.Decimal }[]>`
    SELECT ${groupExpr(groupBy)} AS grp, SUM(c."amountBase") AS amount
    FROM "CostRecord" c
    JOIN "CloudAccount" a ON a."id" = c."accountId"
    LEFT JOIN "Project" p ON p."id" = a."projectId"
    WHERE ${whereSql(f)}
    GROUP BY 1
    ORDER BY 2 DESC
    LIMIT ${limit}`;
  return rows.map((r) => ({ group: r.grp, amount: Number(r.amount) }));
}

export async function costTotal(f: CostFilter): Promise<number> {
  const rows = await prisma.$queryRaw<{ amount: Prisma.Decimal | null }[]>`
    SELECT SUM(c."amountBase") AS amount
    FROM "CostRecord" c
    JOIN "CloudAccount" a ON a."id" = c."accountId"
    WHERE ${whereSql(f)}`;
  return Number(rows[0]?.amount ?? 0);
}

/* ─────────────────────────── 날짜 도우미 ─────────────────────────── */

/** TZ 기준 오늘 날짜 'YYYY-MM-DD' */
export function today(tz = process.env.TZ || "Asia/Seoul"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

export function monthRange(ref: string, offset = 0): DateRange {
  const [y, m] = ref.split("-").map(Number) as [number, number];
  const start = new Date(Date.UTC(y, m - 1 + offset, 1));
  const end = new Date(Date.UTC(y, m + offset, 1));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

export function daysInMonth(ref: string) {
  const [y, m] = ref.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * 이번 달 예상 비용: (어제까지 비용 ÷ 지난 일수) × 이번 달 일수.
 * 클라우드 비용 데이터는 보통 하루 정도 늦게 들어오므로 오늘은 경과 일수에서 뺀다.
 */
export function forecastMonth(mtd: number, ref: string): number {
  const day = Number(ref.slice(8, 10));
  if (day <= 1) return mtd;
  return (mtd / (day - 1)) * daysInMonth(ref);
}

export const baseCurrency = () => env().COST_BASE_CURRENCY;
