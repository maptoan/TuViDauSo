import crypto from "crypto";
import type express from "express";

export const ADMIN_SESSION_TTL_MS = 30 * 60 * 1000;

const ephemeralProcessSecret = crypto.randomBytes(32).toString("hex");

function asCleanString(val: unknown): string {
  return typeof val === "string" ? val.trim() : "";
}

export function isPublicDeployment(): boolean {
  const v = process.env.PUBLIC_DEPLOYMENT?.trim();
  return v === "1" || v === "true";
}

export function getClientIp(req: express.Request): string {
  const raw = asCleanString(req.ip || req.socket?.remoteAddress || "unknown") || "unknown";
  return raw.replace(/^::ffff:/i, "");
}

export function timingSafePinMatches(provided: string, expected: string): boolean {
  const hashA = crypto.createHash("sha256").update(provided, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function computePinHashPrefix(configuredPin: string): string {
  return crypto.createHash("sha256").update(configuredPin, "utf8").digest("hex").slice(0, 16);
}

function deriveAdminSessionKey(configuredPin: string): Buffer {
  const master = process.env.KEY_POOL_MASTER_SECRET?.trim() || `${ephemeralProcessSecret}::${configuredPin}`;
  const derived = crypto.hkdfSync(
    "sha256",
    Buffer.from(master, "utf8"),
    Buffer.from("ziwei-admin-session-salt-v1", "utf8"),
    Buffer.from("hmac-sha256-admin-session-v1", "utf8"),
    32,
  );
  return Buffer.from(derived);
}

interface AdminTokenPayload {
  iat: number;
  exp: number;
  php: string;
  jti: string;
}

export function issueAdminSessionToken(
  configuredPin: string,
  now = Date.now(),
): { token: string; expiresAt: number } {
  const expiresAt = now + ADMIN_SESSION_TTL_MS;
  const payload: AdminTokenPayload = {
    iat: now,
    exp: expiresAt,
    php: computePinHashPrefix(configuredPin),
    jti: crypto.randomBytes(8).toString("hex"),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const key = deriveAdminSessionKey(configuredPin);
  const sig = crypto.createHmac("sha256", key).update(encodedPayload).digest("base64url");
  return {
    token: `${encodedPayload}.${sig}`,
    expiresAt,
  };
}

export type TokenVerifyReason = "missing" | "malformed" | "invalid_signature" | "expired" | "pin_changed";

export function verifyAdminSessionToken(
  token: string,
  configuredPin: string,
  now = Date.now(),
): { valid: true; expiresAt: number } | { valid: false; reason: TokenVerifyReason } {
  const clean = token.trim();
  if (!clean) return { valid: false, reason: "missing" };
  const parts = clean.split(".");
  if (parts.length !== 2) return { valid: false, reason: "malformed" };
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return { valid: false, reason: "malformed" };

  const key = deriveAdminSessionKey(configuredPin);
  const expectedSig = crypto.createHmac("sha256", key).update(encodedPayload).digest("base64url");
  const bufA = Buffer.from(providedSig, "utf8");
  const bufB = Buffer.from(expectedSig, "utf8");
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return { valid: false, reason: "invalid_signature" };
  }

  try {
    const raw = Buffer.from(encodedPayload, "base64url").toString("utf8");
    const payload = JSON.parse(raw) as Partial<AdminTokenPayload>;
    if (typeof payload.exp !== "number" || typeof payload.php !== "string") {
      return { valid: false, reason: "malformed" };
    }
    if (payload.php !== computePinHashPrefix(configuredPin)) {
      return { valid: false, reason: "pin_changed" };
    }
    if (now >= payload.exp) {
      return { valid: false, reason: "expired" };
    }
    return { valid: true, expiresAt: payload.exp };
  } catch {
    return { valid: false, reason: "malformed" };
  }
}

export function extractAdminToken(req: express.Request): string {
  const headerToken = asCleanString(req.headers["x-admin-token"]);
  if (headerToken) return headerToken;
  const auth = asCleanString(req.headers.authorization);
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return "";
}
