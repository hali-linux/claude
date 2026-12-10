/** searchParams에서 빈 값/배열을 정리한다 ("" → 제거, 배열 → 첫 값) */
export function cleanParams(sp: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(sp)) {
    const val = Array.isArray(v) ? v[0] : v;
    if (val !== undefined && val !== "") out[k] = val;
  }
  return out;
}

/** 현재 조건에 일부 값을 덮어쓴 URL (undefined/""면 해당 키 제거) */
export function withParams(path: string, current: Record<string, string>, overrides: Record<string, string | number | undefined> = {}) {
  const params = new URLSearchParams();
  const merged: Record<string, string | number | undefined> = { ...current, ...overrides };
  for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "") params.set(k, String(v));
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}
