import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";

process.env.ZIWEI_DISABLE_AUTO_LISTEN = "1";

import { registerApiRoutes } from "../server.ts";
import { KeyPoolCryptoStore } from "../server/key-pool/crypto-store.ts";
import { KeyPoolManager } from "../server/key-pool/index.ts";
import {
  ADMIN_SESSION_TTL_MS,
  issueAdminSessionToken,
  verifyAdminSessionToken,
} from "../server/security/admin-auth.ts";
import { AuditLogger, sanitizeAuditText } from "../server/security/audit-log.ts";
import { SecurityRateLimiter } from "../server/security/rate-limiter.ts";
import {
  clearAllHistoryFourLayers,
  configureChartLibraryRuntimeForTest,
  isHistoryDisabledOnDevice,
  NO_HISTORY_STORAGE_KEY,
  saveDossierSectionToLibrary,
  setHistoryDisabledOnDevice,
  upsertChartToLibrary,
  type StorageWithOptionalKeys,
} from "../src/lib/chart-library.ts";
import { generateChart } from "../src/lib/ziwei/algorithm.ts";
import { formToBirthInfo } from "../src/lib/ziwei/share.ts";
import type { BirthFormState } from "../src/lib/ziwei/types.ts";

const SAMPLE_FORM: BirthFormState = {
  name: "Nguyễn Văn A",
  year: "1990",
  month: "5",
  day: "15",
  clockHour: "10",
  clockMinute: "00",
  unknownTime: false,
  province: "Hà Nội",
  city: "Hà Nội",
  longitude: 105.85,
  gender: "male",
};

const KEY_LEAK_REGEX = /AIza[A-Za-z0-9_-]{8,}|AQ\.[A-Za-z0-9_-]{8,}/;

function createMockStorage(initial: Record<string, string> = {}): StorageWithOptionalKeys {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    keys() {
      return Array.from(map.keys());
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
    removeItem(k: string) {
      map.delete(k);
    },
  };
}

async function run() {
  let passed = 0;
  const check = (name: string) => {
    passed += 1;
    console.log(`[PASS ${passed}] ${name}`);
  };

  const origPub = process.env.PUBLIC_DEPLOYMENT;
  const origPin = process.env.KEY_POOL_ADMIN_PIN;
  const origMaster = process.env.KEY_POOL_MASTER_SECRET;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ziwei-sec-test-"));

  try {
    // 1. B1 + B2 + B4 + B5 HTTP integration with PUBLIC_DEPLOYMENT=1
    process.env.PUBLIC_DEPLOYMENT = "1";
    process.env.KEY_POOL_ADMIN_PIN = "super-secret-passphrase-2026";
    process.env.KEY_POOL_MASTER_SECRET = "master-secret-for-security-test-2026";

    const limiter = new SecurityRateLimiter({
      dailyByCategory: { chapter: 3, chat: 2, heming: 2 },
      burstPerMinByCategory: { chapter: 10, chat: 10, heming: 10 },
      pinMaxFailures: 5,
      pinBaseLockMs: 15 * 60 * 1000,
    });

    const app = express();
    registerApiRoutes(app, { rateLimiter: limiter });
    assert.strictEqual(app.get("trust proxy"), 1, "trust proxy must be 1 in PUBLIC_DEPLOYMENT=1");
    check("B2: trust proxy = 1 when PUBLIC_DEPLOYMENT=1");

    const srv = await new Promise<import("node:http").Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });

    try {
      const port = (srv.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;

      // B1 unauthenticated
      const diagRes = await fetch(`${base}/api/ai-diagnostics`);
      assert.strictEqual(diagRes.status, 200);
      const diagJson = (await diagRes.json()) as Record<string, unknown>;
      assert.strictEqual(diagJson.ok, true);
      assert.strictEqual(typeof diagJson.ready, "number");
      assert.strictEqual(typeof diagJson.total, "number");
      assert.strictEqual(diagJson.envSecretPresent, undefined);
      assert.strictEqual(diagJson.supportedModels, undefined);
      assert.ok(!KEY_LEAK_REGEX.test(JSON.stringify(diagJson)), "No key leak in diagnostics");
      check("B1: /api/ai-diagnostics unauthenticated returns only {ok, ready, total}");

      // B2 unauthenticated
      const poolRes = await fetch(`${base}/api/key-pool`);
      assert.strictEqual(poolRes.status, 200);
      const poolJson = (await poolRes.json()) as Record<string, unknown>;
      assert.strictEqual(poolJson.isReadOnly, true);
      assert.strictEqual(poolJson.adminPinRequired, true);
      assert.deepStrictEqual(poolJson.keys, []);
      assert.deepStrictEqual(poolJson.recentLogs, []);
      assert.ok(poolJson.summary && typeof poolJson.summary === "object");
      assert.ok(poolJson.modelConfig && typeof poolJson.modelConfig === "object");
      assert.ok(!KEY_LEAK_REGEX.test(JSON.stringify(poolJson)), "No key leak in unauthenticated key-pool");
      check("B2: GET /api/key-pool unauthenticated returns schema with keys=[]");

      // B2 write without auth -> 403
      const writeBlocked = await fetch(`${base}/api/key-pool/sync-env`, { method: "POST" });
      assert.strictEqual(writeBlocked.status, 403);
      check("B2: write endpoint blocked 403 without token in PUBLIC_DEPLOYMENT=1");

      // B4 PIN brute-force lockout per IP (5 wrong -> 429)
      for (let i = 1; i <= 4; i += 1) {
        const bad = await fetch(`${base}/api/admin/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.10" },
          body: JSON.stringify({ pin: "wrong-pin" }),
        });
        assert.strictEqual(bad.status, 403);
      }
      const fifth = await fetch(`${base}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.10" },
        body: JSON.stringify({ pin: "wrong-pin" }),
      });
      assert.strictEqual(fifth.status, 429);
      const fifthJson = (await fifth.json()) as { error: string; retryAfterSec: number };
      assert.strictEqual(fifthJson.error, "PIN_LOCKED");
      assert.ok(fifthJson.retryAfterSec >= 800);
      check("B4: 5 wrong PIN attempts lock IP for 15 minutes (429 PIN_LOCKED)");

      // Different IP can still log in
      const loginOk = await fetch(`${base}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.99" },
        body: JSON.stringify({ pin: "super-secret-passphrase-2026" }),
      });
      assert.strictEqual(loginOk.status, 200);
      const loginJson = (await loginOk.json()) as { ok: boolean; token: string; expiresAt: number };
      assert.strictEqual(loginJson.ok, true);
      assert.ok(loginJson.token.includes("."));
      check("B5 + B4: valid PIN from another IP issues HMAC token");

      // Authenticated B1 diagnostics
      const diagAuthRes = await fetch(`${base}/api/ai-diagnostics`, {
        headers: { "x-admin-token": loginJson.token },
      });
      assert.strictEqual(diagAuthRes.status, 200);
      const diagAuthJson = (await diagAuthRes.json()) as Record<string, unknown>;
      assert.ok(Array.isArray(diagAuthJson.supportedModels));
      check("B1: authenticated /api/ai-diagnostics returns full details");

      // B5 tampered / expired token rejected 401
      const badSigRes = await fetch(`${base}/api/key-pool/sync-env`, {
        method: "POST",
        headers: { "x-admin-token": `${loginJson.token}tamper` },
      });
      assert.strictEqual(badSigRes.status, 401);

      const expiredTok = issueAdminSessionToken("super-secret-passphrase-2026", Date.now() - ADMIN_SESSION_TTL_MS - 5000);
      const expCheck = verifyAdminSessionToken(expiredTok.token, "super-secret-passphrase-2026");
      assert.strictEqual(expCheck.valid, false);
      assert.strictEqual(expCheck.reason, "expired");
      const expHttp = await fetch(`${base}/api/key-pool/sync-env`, {
        method: "POST",
        headers: { "x-admin-token": expiredTok.token },
      });
      assert.strictEqual(expHttp.status, 401);
      check("B5: tampered and expired HMAC tokens rejected with 401");

      // B4 AI rate-limit (daily chapter=3)
      for (let i = 0; i < 3; i += 1) {
        const r = await fetch(`${base}/api/interpret-dossier-section`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.5" },
          body: JSON.stringify({}),
        });
        assert.notStrictEqual(r.status, 429);
      }
      const rateBlocked = await fetch(`${base}/api/interpret-dossier-section`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.5" },
        body: JSON.stringify({}),
      });
      assert.strictEqual(rateBlocked.status, 429);
      check("B4: AI rate limit blocks 429 after threshold");
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }

    // 2. B5 Audit log sanitization + 90-day retention
    const auditDir = path.join(tmpDir, "audit");
    const logger = new AuditLogger(auditDir, 90);
    const oldMs = Date.now() - 95 * 24 * 60 * 60 * 1000;
    const oldDate = new Date(oldMs).toISOString().slice(0, 10);
    fs.mkdirSync(auditDir, { recursive: true });
    fs.writeFileSync(path.join(auditDir, `audit-${oldDate}.jsonl`), "{}\n", "utf8");
    const entry = logger.log({
      action: "TEST_LEAK_GUARD",
      ip: "127.0.0.1",
      result: "error",
      detail: "failed key AIzaSyAbcDefGhiJklMnoPqrStuVwxyz1234 and AQ.AbcDefGhiJkl1234 Bearer tok.sig",
    });
    assert.ok(!KEY_LEAK_REGEX.test(JSON.stringify(entry)), "Audit log must redact key patterns");
    assert.ok(!fs.existsSync(path.join(auditDir, `audit-${oldDate}.jsonl`)), "Audit logs >90d must be pruned");
    assert.ok(sanitizeAuditText("AIzaSy1234567890abcdef").includes("[REDACTED]"));
    check("B5: audit log redacts key patterns and enforces 90-day retention");

    // 3. B6 Strict master secret + atomic rotation
    delete process.env.KEY_POOL_MASTER_SECRET;
    process.env.PUBLIC_DEPLOYMENT = "1";
    const storeStrict = new KeyPoolCryptoStore(path.join(tmpDir, "strict"));
    assert.throws(() => storeStrict.resolveMasterKey(), /KEY_POOL_MASTER_SECRET/);
    check("B6: missing KEY_POOL_MASTER_SECRET throws in PUBLIC_DEPLOYMENT=1");

    process.env.KEY_POOL_MASTER_SECRET = "initial-master-secret-123456";
    const poolDir = path.join(tmpDir, "pool");
    const mgr = new KeyPoolManager(poolDir);
    const prev = mgr.previewBatchImport("AIzaSyTestRotationKey1234567890abcdefghijk", "TestKey");
    mgr.confirmBatchImport(prev.previewSessionId);
    await mgr.flushPersistence();

    const rot = mgr.rotateMasterSecret("rotated-master-secret-987654");
    assert.strictEqual(rot.rotatedCount, 1);
    assert.ok(rot.backupPath && fs.existsSync(rot.backupPath));

    process.env.KEY_POOL_MASTER_SECRET = "rotated-master-secret-987654";
    const mgrReloaded = new KeyPoolManager(poolDir);
    const snapReloaded = mgrReloaded.getPublicSnapshot({
      isReadOnly: false,
      isSharedOrigin: false,
      adminPinRequired: false,
      hasAdminPinConfigured: false,
    });
    assert.strictEqual(snapReloaded.summary.total, 1);
    check("B6: atomic master secret rotation preserves decryption of all keys");

    // 4. B3 Four-layer clear + No-history toggle
    const mockIdbMap = new Map<string, unknown>();
    const ls = createMockStorage({
      ziwei_vi_theme: "dark",
      "ziwei-school-config-v1": "{\"leapMonth\":\"split\"}",
      ziwei_history: "[{\"id\":\"old\"}]",
    });
    const ss = createMockStorage({
      ziwei_admin_token: "hdr.sig",
      ziwei_admin_token_expires_at: "9999999999999",
      "ziwei_dossier_v1::k1": "{\"dummy\":1}",
      ziwei_key_pool_pin: "legacy-pin",
    });
    configureChartLibraryRuntimeForTest({
      localStorage: ls,
      sessionStorage: ss,
      idbAdapter: {
        async isAvailable() { return { ok: true, reason: null }; },
        async get(k) { return (mockIdbMap.get(k) as never) ?? null; },
        async getAll() { return Array.from(mockIdbMap.values()) as never[]; },
        async put(rec) { mockIdbMap.set(rec.chartIdentityKey, rec); },
        async delete(k) { mockIdbMap.delete(k); },
        async clear() { mockIdbMap.clear(); },
      },
      resetState: true,
    });

    const chart = generateChart(formToBirthInfo(SAMPLE_FORM));
    upsertChartToLibrary(SAMPLE_FORM);
    saveDossierSectionToLibrary(chart, "chapter_overview", {
      chapterId: "chapter_overview",
      sectionCacheKey: "k_test_ch1",
      status: "completed",
      text: "Nội dung chương 1 để kiểm thử xóa 4 tầng.",
      updatedAt: Date.now(),
    });
    assert.ok(ls.getItem("ziwei_chart_library_v1") !== null);
    await clearAllHistoryFourLayers();
    assert.strictEqual(ls.getItem("ziwei_history"), null);
    assert.strictEqual(ls.getItem("ziwei_chart_library_v1"), null);
    assert.strictEqual(ss.getItem("ziwei_dossier_v1::k1"), null);
    assert.strictEqual(ss.getItem("ziwei_key_pool_pin"), null);
    assert.strictEqual(mockIdbMap.size, 0);
    // Preserved keys
    assert.strictEqual(ls.getItem("ziwei_vi_theme"), "dark");
    assert.ok(ls.getItem("ziwei-school-config-v1") !== null);
    assert.strictEqual(ss.getItem("ziwei_admin_token"), "hdr.sig");

    await setHistoryDisabledOnDevice(true);
    assert.strictEqual(isHistoryDisabledOnDevice(), true);
    assert.strictEqual(ls.getItem(NO_HISTORY_STORAGE_KEY), "1");
    const blockedUpsert = upsertChartToLibrary(SAMPLE_FORM);
    assert.strictEqual(blockedUpsert.ok, false);
    const blockedSection = saveDossierSectionToLibrary(chart, "chapter_overview", {
      chapterId: "chapter_overview",
      sectionCacheKey: "k_test_ch1_blocked",
      status: "completed",
      text: "Không được phép lưu khi bật chế độ riêng tư.",
      updatedAt: Date.now(),
    });
    assert.strictEqual(blockedSection, false);
    assert.strictEqual(ls.getItem("ziwei_chart_library_v1"), null);
    check("B3: 4-layer clear preserves theme/school/admin token and no-history toggle blocks writes");

    console.log(`\n=== ALL ${passed} SECURITY VERIFICATION CHECKS PASSED ===`);
  } finally {
    if (origPub !== undefined) process.env.PUBLIC_DEPLOYMENT = origPub;
    else delete process.env.PUBLIC_DEPLOYMENT;
    if (origPin !== undefined) process.env.KEY_POOL_ADMIN_PIN = origPin;
    else delete process.env.KEY_POOL_ADMIN_PIN;
    if (origMaster !== undefined) process.env.KEY_POOL_MASTER_SECRET = origMaster;
    else delete process.env.KEY_POOL_MASTER_SECRET;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("SECURITY VERIFY FAILED:", err);
  process.exit(1);
});
