import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "./env";

/** URL-safe 무작위 토큰(기본 256bit) */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/**
 * 토큰을 DB에 저장하기 위한 HMAC-SHA256 해시.
 * AUTH_SECRET을 키로 사용하므로 DB만 유출되어서는 토큰을 위조/재사용할 수 없다.
 */
export function hashToken(token: string): string {
  return createHmac("sha256", env().AUTH_SECRET).update(token).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/* ───────────────────────── 클라우드 자격증명 암호화 ─────────────────────────
 * Cloudforet의 secret 서비스 역할.
 *  - AES-256-GCM (인증 암호화: 변조되면 복호화 실패)
 *  - 형식: v1.<keyId>.<iv>.<tag>.<ciphertext>  (모두 base64url)
 *  - keyId(키 지문)를 함께 저장하므로 ENCRYPTION_KEY를 교체해도
 *    ENCRYPTION_KEY_PREVIOUS로 기존 값을 복호화한 뒤 재암호화할 수 있다.
 *  - AAD로 계정 ID를 묶어 다른 계정 행으로 암호문을 옮겨 붙이는 공격을 막는다.
 */
interface Key {
  id: string;
  key: Buffer;
}

function toKey(b64: string): Key {
  const key = Buffer.from(b64, "base64");
  return { id: createHash("sha256").update(key).digest("hex").slice(0, 8), key };
}

function keys(): { current: Key; all: Key[] } {
  const e = env();
  const current = toKey(e.ENCRYPTION_KEY);
  const all = [current];
  if (e.ENCRYPTION_KEY_PREVIOUS) all.push(toKey(e.ENCRYPTION_KEY_PREVIOUS));
  return { current, all };
}

export function encryptSecret(plain: unknown, aad: string): string {
  const { current } = keys();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", current.key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(JSON.stringify(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", current.id, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret<T = unknown>(payload: string, aad: string): T {
  const [ver, keyId, ivB64, tagB64, ctB64] = payload.split(".");
  if (ver !== "v1" || !keyId || !ivB64 || !tagB64 || ctB64 === undefined) throw new Error("암호문 형식이 올바르지 않습니다.");
  const key = keys().all.find((k) => k.id === keyId);
  if (!key) throw new Error("이 자격증명을 암호화한 키를 찾을 수 없습니다. ENCRYPTION_KEY(_PREVIOUS)를 확인하세요.");
  const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(ivB64, "base64url"));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  const plain = Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]).toString("utf8");
  return JSON.parse(plain) as T;
}

/** 현재 키로 암호화된 값인지 (키 교체 CLI에서 사용) */
export function isEncryptedWithCurrentKey(payload: string): boolean {
  return payload.split(".")[1] === keys().current.id;
}

/** 화면 표시용 마스킹: 앞 4자리와 뒤 4자리만 남긴다 */
export function maskSecret(value: string | undefined | null, keep = 4): string | null {
  if (!value) return null;
  if (value.length <= keep * 2) return "*".repeat(value.length);
  return `${value.slice(0, keep)}****${value.slice(-keep)}`;
}
