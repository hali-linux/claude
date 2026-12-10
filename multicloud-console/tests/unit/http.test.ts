import { describe, expect, it } from "vitest";
import { assertSameOrigin } from "@/lib/http";
import { can } from "@/lib/access";

const req = (headers: Record<string, string>, url = "http://localhost:3000/api/x") => new Request(url, { method: "POST", headers });

describe("CSRF Origin 검사", () => {
  it("APP_URL 과 같은 Origin 은 허용한다", () => {
    expect(() => assertSameOrigin(req({ origin: "http://localhost:3000" }))).not.toThrow();
  });
  it("Host 헤더 기준 같은 출처도 허용한다 (IP 로 접속하는 경우)", () => {
    expect(() => assertSameOrigin(req({ origin: "http://10.0.0.5:3000", host: "10.0.0.5:3000" }, "http://10.0.0.5:3000/api/x"))).not.toThrow();
  });
  it("다른 사이트의 요청은 거부한다", () => {
    expect(() => assertSameOrigin(req({ origin: "https://evil.example.com" }))).toThrow();
    expect(() => assertSameOrigin(req({ origin: "http://localhost:3000", "sec-fetch-site": "cross-site" }))).toThrow();
  });
  it("Origin/Referer 가 없으면 거부한다", () => {
    expect(() => assertSameOrigin(req({}))).toThrow();
  });
  it("TRUST_PROXY=false 이면 X-Forwarded-Host 를 믿지 않는다", () => {
    expect(() => assertSameOrigin(req({ origin: "https://evil.example.com", "x-forwarded-host": "evil.example.com", "x-forwarded-proto": "https" }))).toThrow();
  });
});

describe("역할별 권한", () => {
  it("조회자는 읽기만, 운영자는 수집·VM 제어, 관리자는 전부", () => {
    expect(can({ role: "VIEWER" }, "read")).toBe(true);
    expect(can({ role: "VIEWER" }, "collect")).toBe(false);
    expect(can({ role: "OPERATOR" }, "resource:action")).toBe(true);
    expect(can({ role: "OPERATOR" }, "account:manage")).toBe(false);
    expect(can({ role: "ADMIN" }, "user:manage")).toBe(true);
    expect(can(null, "read")).toBe(false);
  });
});
