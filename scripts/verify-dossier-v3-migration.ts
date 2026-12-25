import assert from "node:assert/strict";
import { generateChart } from "../src/lib/ziwei/algorithm.ts";
import { buildYunxianPeriodContext } from "../src/lib/ziwei/yunxian-context.ts";
import {
  DOSSIER_CHAPTER_SPECS,
  DOSSIER_PERIOD_PROMPT_VERSION_V3,
  DOSSIER_TEMPLATE_VERSION_V3,
  QC_SOURCE_CHAPTER_IDS,
  buildChartIdentityKey,
  buildDossierStorageKey,
  buildPeriodCacheKeyForYear,
  canGenerateChecklistChapter8,
  canGenerateQuickConclusion,
  classifyDossierRecord,
  computeDossierSourceHash,
  getDossierRecordKindLabel,
  isQuickConclusionStale,
  readDossierCacheEntry,
  saveDossierSectionToCache,
  shouldAutoReauditChapter,
  type StorageLike,
  type StoredDossierRecord,
} from "../src/lib/dossier-chat-ui.ts";
import {
  mergeDossierRecords,
  sanitizeFullDossierRecord,
} from "../src/lib/chart-library.ts";
import { validateDossierSummaryInput } from "../server/dossier-summary.ts";

let failures = 0;

function check(label: string, fn: () => void): void {
  try {
    fn();
    console.log("PASS: " + label);
  } catch (err) {
    failures += 1;
    const msg = err instanceof Error ? err.message : String(err);
    console.error("FAIL: " + label + " -> " + msg);
  }
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(k: string) {
      return map.has(k) ? (map.get(k) ?? null) : null;
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
    removeItem(k: string) {
      map.delete(k);
    },
  };
}

const sampleChart = generateChart({
  name: "Trần Thị B",
  gender: "female",
  year: 1992,
  month: 8,
  day: 20,
  hour: 4,
});
const chartKey = buildChartIdentityKey(sampleChart);

check("1. Bản ghi cũ qua sanitize/merge không bị ghi templateVersion và miễn reaudit khi APP_VERSION đổi", () => {
  const legacyA: StoredDossierRecord = {
    chartIdentityKey: chartKey,
    updatedAt: 1700000000000,
    sections: {
      chapter_overview: {
        chapterId: "chapter_overview",
        sectionCacheKey: chartKey + "::chapter_overview",
        status: "completed",
        text: "Nội dung tổng quan mẫu cũ đủ dài để giữ lại sau sanitize.",
        reauditedForVersion: "1.0.0",
        updatedAt: 1700000000000,
      },
    },
  };
  const legacyB: StoredDossierRecord = {
    chartIdentityKey: chartKey,
    updatedAt: 1700000001000,
    sections: {
      palaces_core: {
        chapterId: "palaces_core",
        sectionCacheKey: chartKey + "::palaces_core",
        status: "completed",
        text: "Nội dung cung chính mẫu cũ đủ dài để giữ lại sau sanitize.",
        reauditedForVersion: "1.0.0",
        updatedAt: 1700000001000,
      },
    },
  };

  const sanitized = sanitizeFullDossierRecord(legacyA, chartKey, sampleChart);
  assert.equal(sanitized.templateVersion, undefined, "sanitize must not add templateVersion");
  assert.equal(sanitized.sections.chapter_overview?.templateVersion, undefined);

  const merged = mergeDossierRecords(chartKey, legacyA, legacyB, sampleChart);
  assert.ok(merged !== null);
  assert.equal(merged.templateVersion, undefined, "merge of legacy records must not add templateVersion");
  assert.equal(classifyDossierRecord(merged), "legacy");

  const reauditLegacy = shouldAutoReauditChapter({
    status: merged.sections.chapter_overview?.status,
    text: merged.sections.chapter_overview?.text,
    reauditedForVersion: merged.sections.chapter_overview?.reauditedForVersion,
    templateVersion: merged.sections.chapter_overview?.templateVersion,
  });
  assert.equal(reauditLegacy, false, "legacy chapter must be exempt from reaudit");

  const reauditV3 = shouldAutoReauditChapter({
    status: "completed",
    text: "Nội dung mẫu v3 cần kiểm chứng lại khi đổi phiên bản.",
    reauditedForVersion: "1.0.0",
    templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
  });
  assert.equal(reauditV3, true, "v3 chapter with older reauditedForVersion should trigger reaudit");
});

check("2. Bản ghi mới ghi templateVersion v3-2tier và khóa đệm period chứa v3", () => {
  const storage = createMemoryStorage();
  const storageKey = buildDossierStorageKey(chartKey);
  const ok = saveDossierSectionToCache(storage, sampleChart, "chapter_overview", {
    chapterId: "chapter_overview",
    sectionCacheKey: chartKey + "::chapter_overview",
    status: "completed",
    text: "Nội dung chương 1 mẫu mới v3-2tier.",
    templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
    updatedAt: Date.now(),
  });
  assert.equal(ok, true);

  const readBack = readDossierCacheEntry(storage, storageKey, sampleChart);
  assert.ok(readBack !== null);
  assert.equal(readBack.templateVersion, DOSSIER_TEMPLATE_VERSION_V3);
  assert.equal(readBack.sections.chapter_overview?.templateVersion, DOSSIER_TEMPLATE_VERSION_V3);
  assert.equal(classifyDossierRecord(readBack), "v3-2tier");

  const pKeyYear = buildPeriodCacheKeyForYear(sampleChart, 2026);
  assert.ok(pKeyYear.endsWith("__" + DOSSIER_PERIOD_PROMPT_VERSION_V3), "period key=" + pKeyYear);

  const ctx = buildYunxianPeriodContext(sampleChart, { mode: "liunian", year: 2026 });
  assert.ok(ctx !== null && ctx.cacheKey.endsWith("__" + DOSSIER_PERIOD_PROMPT_VERSION_V3), "ctx cacheKey=" + ctx?.cacheKey);
});

check("3. Bản ghi trộn: quyết định sinh QC false khi thiếu chương mẫu mới và nhãn trộn đúng", () => {
  const mixedRecord: StoredDossierRecord = {
    chartIdentityKey: chartKey,
    updatedAt: Date.now(),
    templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
    sections: {
      chapter_overview: {
        chapterId: "chapter_overview",
        sectionCacheKey: chartKey + "::chapter_overview",
        status: "completed",
        text: "Chương 1 mẫu mới.",
        templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
      },
      palaces_core: {
        chapterId: "palaces_core",
        sectionCacheKey: chartKey + "::palaces_core",
        status: "completed",
        text: "Chương 2 mẫu cũ.",
      },
    },
  };

  const kind = classifyDossierRecord(mixedRecord);
  assert.equal(kind, "mixed");
  const label = getDossierRecordKindLabel(kind);
  assert.ok(label.toLowerCase().includes("trộn"), "label=" + label);

  const qcDecision = canGenerateQuickConclusion(mixedRecord);
  assert.equal(qcDecision.ok, false);
  assert.ok(qcDecision.nonV3ChapterIds.includes("palaces_core"));
  assert.ok(qcDecision.missingChapterIds.length > 0);

  const checklistDecision = canGenerateChecklistChapter8(mixedRecord);
  assert.equal(checklistDecision.ok, false);
  assert.ok(checklistDecision.nonV3ChapterIds.includes("palaces_core"));
});

check("4. sourceHash đổi khi chương nguồn đổi một ký tự, không đổi khi giữ nguyên", () => {
  const baseChapters = QC_SOURCE_CHAPTER_IDS.map((id, idx) => ({
    id,
    text: "Nội dung chuẩn của chương " + (idx + 1) + " trong hồ sơ v3.",
  }));
  const hash1 = computeDossierSourceHash(baseChapters);
  const hash2 = computeDossierSourceHash([...baseChapters].reverse());
  assert.equal(hash1, hash2, "hash must be order-independent for canonical chapters");

  const mutated = baseChapters.map((c, idx) =>
    idx === 3 ? { ...c, text: c.text.slice(0, -1) + "!" } : c,
  );
  const hashMutated = computeDossierSourceHash(mutated);
  assert.notEqual(hash1, hashMutated, "hash must change on 1-character edit");

  const qcState = {
    text: "Kết luận nhanh mẫu.",
    sourceHash: hash1,
    updatedAt: Date.now(),
    templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
  };
  assert.equal(isQuickConclusionStale(qcState, baseChapters, "v3-2tier"), false);
  assert.equal(isQuickConclusionStale(qcState, mutated, "v3-2tier"), true);
});

check("5. Validation endpoint summary trả 400 khi thiếu chương nguồn, ok khi đủ chương", () => {
  const sevenChapters = DOSSIER_CHAPTER_SPECS.slice(0, 7).map((s) => ({
    id: s.id,
    text: "Nội dung chương " + s.id,
  }));
  const eightChapters = DOSSIER_CHAPTER_SPECS.map((s) => ({
    id: s.id,
    text: "Nội dung chương " + s.id,
  }));

  const missingQc = validateDossierSummaryInput({
    chart: sampleChart,
    kind: "qc",
    chapters: sevenChapters,
  });
  assert.equal(missingQc.ok, false);
  if (!missingQc.ok) {
    assert.equal(missingQc.status, 400);
    assert.equal(missingQc.error, "MISSING_SOURCE_CHAPTERS");
    assert.deepEqual(missingQc.missingChapterIds, ["horizon_10y"]);
  }

  const missingChecklist = validateDossierSummaryInput({
    chart: sampleChart,
    kind: "checklist",
    chapters: sevenChapters.slice(0, 6),
  });
  assert.equal(missingChecklist.ok, false);
  if (!missingChecklist.ok) {
    assert.equal(missingChecklist.status, 400);
    assert.equal(missingChecklist.error, "MISSING_SOURCE_CHAPTERS");
    assert.deepEqual(missingChecklist.missingChapterIds, ["horizon_5y"]);
  }

  const validQc = validateDossierSummaryInput({
    chart: sampleChart,
    kind: "qc",
    chapters: eightChapters,
  });
  assert.equal(validQc.ok, true);

  const validChecklist = validateDossierSummaryInput({
    chart: sampleChart,
    kind: "checklist",
    chapters: sevenChapters,
  });
  assert.equal(validChecklist.ok, true);
});

check("6. C-1 pre-check: thiếu dữ kiện báo lỗi lộ kèm missingFields, không điền mặc định", () => {
  const eightChapters = DOSSIER_CHAPTER_SPECS.map((s) => ({
    id: s.id,
    text: "Nội dung chương " + s.id,
  }));
  const brokenChart = JSON.parse(JSON.stringify(sampleChart)) as typeof sampleChart;
  delete (brokenChart as { birthInfo?: unknown }).birthInfo;
  (brokenChart.lunarInfo as { lunarMonth: number }).lunarMonth = 0;
  (brokenChart.palaces[0] as { stars?: unknown }).stars = undefined;
  const broken = validateDossierSummaryInput({
    chart: brokenChart,
    kind: "qc",
    chapters: eightChapters,
  });
  assert.equal(broken.ok, false);
  if (!broken.ok) {
    assert.ok(broken.missingFields?.includes("chart.birthInfo"), "missing birthInfo listed");
    assert.ok(broken.missingFields?.includes("chart.lunarInfo.lunarMonth"), "missing lunarMonth listed");
    assert.ok(broken.missingFields?.includes("chart.palaces[0].stars"), "missing palace stars listed");
    assert.ok(broken.message.includes("chart.birthInfo"), "message exposes missing fields");
  }
  const duplicate = validateDossierSummaryInput({
    chart: sampleChart,
    kind: "qc",
    chapters: [...eightChapters, { id: eightChapters[0].id, text: "Nội dung xung đột khác hẳn." }],
  });
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) {
    assert.ok(
      duplicate.missingFields?.some((f) => f.endsWith(".duplicate")),
      "duplicate conflicting chapter listed",
    );
  }
  const missingChapter = validateDossierSummaryInput({
    chart: sampleChart,
    kind: "checklist",
    chapters: eightChapters.slice(0, 6),
  });
  assert.equal(missingChapter.ok, false);
  if (!missingChapter.ok) {
    assert.ok(missingChapter.missingFields?.includes("chapters.horizon_5y"), "missing chapter field listed");
  }
});

if (failures > 0) {
  console.error("SUMMARY: " + failures + " check(s) FAILED");
  process.exit(1);
}
console.log("SUMMARY: All v3 migration checks PASSED");
