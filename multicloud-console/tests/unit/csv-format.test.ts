import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "@/lib/csv";
import { fmtDuration, fmtMoney, fmtMoneyCompact } from "@/lib/format";
import { safeNextPath } from "@/lib/safe-redirect";

describe("CSV", () => {
  it("엑셀 수식 주입을 막는다", () => {
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
  });
  it("쉼표·따옴표·줄바꿈을 인용한다", () => {
    expect(csvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(new Date("2026-01-02T03:04:05Z"))).toBe("2026-01-02T03:04:05.000Z");
  });
  it("UTF-8 BOM 과 CRLF 로 한글이 엑셀에서 깨지지 않게 한다", () => {
    const csv = toCsv(["이름", "값"], [["서울", 1]]);
    expect(csv.startsWith("﻿이름,값\r\n")).toBe(true);
    expect(csv.endsWith("서울,1\r\n")).toBe(true);
  });
});

describe("표시 형식", () => {
  it("통화", () => {
    expect(fmtMoney(1234.5, "USD")).toBe("$1,234.50");
    expect(fmtMoney(1234.5, "KRW")).toBe("₩1,235");
    expect(fmtMoneyCompact(42, "USD")).toBe("$42");
    expect(fmtMoneyCompact(12.34, "USD")).toBe("$12.34");
  });
  it("소요 시간", () => {
    expect(fmtDuration("2026-01-01T00:00:00Z", "2026-01-01T00:01:05Z")).toBe("1분 5초");
    expect(fmtDuration(null, null)).toBe("-");
  });
});

describe("로그인 후 이동 경로 (open redirect 방지)", () => {
  it("내부 경로만 허용한다", () => {
    expect(safeNextPath("/inventory?provider=AWS")).toBe("/inventory?provider=AWS");
    expect(safeNextPath("//evil.example.com")).toBe("/");
    expect(safeNextPath("https://evil.example.com")).toBe("/");
    expect(safeNextPath("/\\evil.example.com")).toBe("/");
    expect(safeNextPath(null)).toBe("/");
  });
});
