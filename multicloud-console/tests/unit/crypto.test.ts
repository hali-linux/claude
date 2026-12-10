import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, hashToken, isEncryptedWithCurrentKey, maskSecret, randomToken, safeEqual } from "@/lib/crypto";

describe("자격증명 암호화 (AES-256-GCM)", () => {
  const secret = { accessKeyId: "AKIAEXAMPLE123456789", secretAccessKey: "s3cr3t/+==" };

  it("암호화한 값을 같은 AAD로 복호화한다", () => {
    const enc = encryptSecret(secret, "cloud-account:a1");
    expect(enc).toMatch(/^v1\.[0-9a-f]{8}\./);
    expect(enc).not.toContain("s3cr3t");
    expect(decryptSecret(enc, "cloud-account:a1")).toEqual(secret);
    expect(isEncryptedWithCurrentKey(enc)).toBe(true);
  });

  it("같은 값도 매번 다른 암호문이 된다 (무작위 IV)", () => {
    expect(encryptSecret(secret, "x")).not.toBe(encryptSecret(secret, "x"));
  });

  it("다른 계정(AAD)으로 옮겨 붙인 암호문은 복호화되지 않는다", () => {
    const enc = encryptSecret(secret, "cloud-account:a1");
    expect(() => decryptSecret(enc, "cloud-account:a2")).toThrow();
  });

  it("변조된 암호문은 거부한다", () => {
    const enc = encryptSecret(secret, "aad");
    const parts = enc.split(".");
    const ct = Buffer.from(parts[4]!, "base64url");
    ct[0] = ct[0]! ^ 0xff;
    parts[4] = ct.toString("base64url");
    expect(() => decryptSecret(parts.join("."), "aad")).toThrow();
    expect(() => decryptSecret("v2.abc.def", "aad")).toThrow(/형식/);
  });

  it("ENCRYPTION_KEY_PREVIOUS 로 이전 키의 암호문을 읽고, 현재 키 여부를 구분한다", async () => {
    const oldKey = process.env.ENCRYPTION_KEY!;
    const enc = encryptSecret(secret, "aad");
    const { vi } = await import("vitest");
    vi.resetModules();
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.ENCRYPTION_KEY_PREVIOUS = oldKey;
    try {
      const fresh = await import("@/lib/crypto");
      expect(fresh.decryptSecret(enc, "aad")).toEqual(secret);
      expect(fresh.isEncryptedWithCurrentKey(enc)).toBe(false);
      expect(fresh.isEncryptedWithCurrentKey(fresh.encryptSecret(secret, "aad"))).toBe(true);
    } finally {
      process.env.ENCRYPTION_KEY = oldKey;
      process.env.ENCRYPTION_KEY_PREVIOUS = "";
      vi.resetModules();
    }
  });
});

describe("토큰/비교/마스킹", () => {
  it("randomToken 은 URL에 안전하고 매번 다르다", () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(a);
  });
  it("hashToken 은 결정적이고 원문을 드러내지 않는다", () => {
    expect(hashToken("abc")).toBe(hashToken("abc"));
    expect(hashToken("abc")).not.toContain("abc");
  });
  it("safeEqual", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
  it("maskSecret", () => {
    // 가운데 길이는 드러내지 않는다
    expect(maskSecret("AKIAABCDEFGHIJKL")).toBe("AKIA****IJKL");
    expect(maskSecret("short")).toBe("*****");
    expect(maskSecret(null)).toBeNull();
  });
});
