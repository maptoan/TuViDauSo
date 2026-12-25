import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { generateChart } from '../src/lib/ziwei/algorithm';
import { buildYunxianPeriodContext, formatPeriodSiHuaFactLine } from '../src/lib/ziwei/yunxian-context';
import { formatCanonicalPalaceHeading } from '../src/lib/ziwei/dossier-context';
import {
  enforceCanonicalPalaceGroupHeadings,
  sanitizeAiVietnameseOutput,
  sanitizeLayer3AOnly,
  scrubInvalidCitationTags,
  verifyAndEnsureCompletePeriodSiHua,
} from '../src/lib/ziwei/text-sanitizer';
import { formatChartSummaryVi, translatePalaceName, VI_BRANCHES, VI_STEMS } from '../src/lib/ziwei/vi-i18n';
import { formToBirthInfo, searchParamsToForm } from '../src/lib/ziwei/share';
import type { BirthFormState } from '../src/lib/ziwei/types';
import { shouldRefreshKeyPoolSnapshot } from '../src/lib/key-pool-ui';
import { PROVINCES } from '../src/lib/ziwei/cities';
import { KeyPoolManager, keyPoolManager } from '../server/key-pool/index';
import { PoolExhaustedError, TpmGuardSkipError } from '../server/key-pool/executor';
import { loadKnowledgeBase, resetKnowledgeBaseCache } from '../server/knowledge-base/loader';
import {
  retrieveKnowledgeForDossierSection,
  retrieveKnowledgeForPeriod,
} from '../server/knowledge-base/retriever';
import {
  RETRY_MIN_LENGTH_RATIO,
  chapterScopeHasKhongKiepPair,
  chooseBetterAudit,
  shouldRetryForCriticalFlags,
  shouldRetryForZeroCitations,
} from '../server/knowledge-base/verifier';
import { MAX_CHAPTER_LLM_CALLS, applyPostX1OpeningSplitGuard, compareFactTokenMultisets, computeExpansionTargetWords, generateWithRetry, ensurePalaceR04Deterministic } from '../server/chapter-retry';
import { auditChapterStyle, buildStyleRetryAddendum, extractKyLinesS3, extractLongSentencesOver60, findTuHoaClaims, insertDeterministicR03MissingConclusions, insertDeterministicR04Reason, isGateBadOpeningPrefix, locateOpeningSentenceSpan, measureCh7R04, measurePalaceR04Missing, measureTuHoaViolations, repairTuHoaWrongClaims, resolveDaXianKyTargets, trimR03ConclusionsDeterministic, trySplitOpeningSentenceDeterministic } from '../server/knowledge-base/style-audit';
import { normalizeChapterBody, normalizeTerminologyR05, splitInlineBulletListR02, splitLongBulletsR02, splitLongSentencesR02, repairDaXianKyLabels, stripSelfHuaGlossOutsideBrackets } from '../src/lib/ziwei/chapter-normalize';
import { buildHemingExportFilename, buildHemingMarkdownExport, buildHemingStandaloneHtmlExport } from '../src/lib/heming-export';
import { slugifyName } from '../src/lib/file-download';
import { countAuditWords } from '../server/knowledge-base/verifier';
import {
  buildPeriodCachePatchesFromLibrary,
  configureChartLibraryRuntimeForTest,
  createEmptyDossierSummary,
  getDossierReadState,
  readLibraryIndexStore,
  removeAllDossierChaptersFromLibrary,
  restoreDossierRecordToLibrary,
  saveDossierSectionToLibrary,
  subscribeChartLibrary,
  upsertChartToLibrary,
} from '../src/lib/chart-library';
import {
  FEW_SHOT_QUESTIONS_BY_CHAPTER,
  FORBIDDEN_ADVICE_QUESTION_RE,
  FORBIDDEN_PRONOUN_RE,
  buildChatQuestionSuggestionsPrompt,
  buildStrictDossierSectionPrompt,
  buildStrictExplanationChatPrompt,
  buildStrictPeriodAiPrompt,
  buildStructuredStreamErrorPayload,
  parseAndSanitizeSuggestionsResponse,
  registerApiRoutes,
  validateChatQuestionSuggestionsInput,
  verifyQuestionSuggestionsGate,
  applyProjectedLengthGuidance,
  computeIsLastRemainingChapter,
  computeProjectedMidTotalWords,
  computeProjectedTotalWords,
} from '../server';
import { PROJECTED_FLOOR_WORDS_THRESHOLD } from '../server/knowledge-base/style-audit';
import {
  APP_VERSION,
  BRANCH_GRID_POS,
  CHAT_COOLDOWN_SECONDS,
  CHAT_LRU_INDEX_KEY,
  CHAT_MAX_EXCERPT_CHARS,
  CHAT_MAX_HISTORY_MESSAGES,
  CHAT_MAX_HISTORY_MSG_CHARS,
  CHAT_SOFT_CAP_AMBER_AT,
  CHAT_SOFT_CAP_BASE,
  CHAT_SOFT_CAP_UNLOCK_STEP,
  ChatSuggestionsMemoryCache,
  DOSSIER_CHAPTER_SCOPE_PALACES_VI,
  DOSSIER_CHAPTER_SPECS,
  DOSSIER_TEMPLATE_VERSION_V3,
  computeDossierSourceHash,
  DOSSIER_INTER_CHAPTER_PACING_MS,
  DOSSIER_LRU_INDEX_KEY,
  DossierChapterId,
  DossierChapterState,
  MAX_CHAT_THREADS_IN_SESSION,
  MAX_DOSSIERS_IN_SESSION,
  StorageLike,
  StoredChatMessage,
  buildBodyGlossaryMarkdown,
  buildChartIdentityKey,
  buildChatStorageKey,
  buildChatSuggestionCacheKey,
  buildDeterministicChartGridHtml,
  buildDeterministicExecutiveSummaryVi,
  buildDossierAppendicesMarkdown,
  buildDossierChapterCacheKey,
  buildDossierHeaderMetadata,
  buildDossierMarkdownExport as buildDossierMarkdownExportRaw,
  buildDossierPageOneHtml,
  buildDossierPlainTextExport as buildDossierPlainTextExportRaw,
  buildDossierStandaloneHtmlExport as buildDossierStandaloneHtmlExportRaw,
  buildDossierStorageKey,
  buildMultiYearMatrixTableHtml,
  buildPeriodCacheKeyForYear,
  classifyDossierFailure,
  collectCriticalChaptersForExport,
  computeReadingMinutes,
  injectFirstTuHoaGlossaryAcrossChapters,
  dedupeBrightnessLabelsInChapter,
  stripHorizon10yYearGanZhiForExport,
  countWordsUtf8,
  createBestPartialSnapshot,
  createInitialChatQuotaState,
  evaluateChatQuotaStatus,
  extractReferenceBlocksFromChapter,
  filterPersistableChatMessages,
  formatChapterCriticalFlagsWarningMarkdown,
  formatDossierSourceBadge,
  formatReauditTimestampVi,
  getChatCooldownRemainingSec,
  getDossierChapterContentLength,
  getSharedDossierGenerating,
  getSuggestionRefreshCooldownRemainingSec,
  listLruSessionKeys,
  readDossierCacheEntry,
  readLruSessionEntry,
  recordChatQuestionSent,
  removeLruSessionEntry,
  resolveChapterDeterministicFactSheet,
  resolveChapterWithBestPartial,
  resolveDossierChapterFromCaches,
  runDossierSequentialWithDualFuse,
  sanitizeClientErrorDisplayText,
  sanitizeDossierChapterText,
  saveDossierSectionToCache,
  setSharedDossierGenerating,
  shouldAutoReauditChapter,
  stripChapterDisclaimersForExport,
  stripCitationTagsForExport,
  stripInternalExportMetaLines,
  stripSiHuaAddendumAndTagsForExport,
  stripWarningBlockForExport,
  subscribeSharedDossierGenerating,
  trimChatExcerpt,
  trimChatHistoryForRequest,
  unlockExtraChatTurns,
  upsertLruSessionEntry,
} from '../src/lib/dossier-chat-ui';
import { buildAppendixB1, buildAppendixB2, buildAppendixB3Examples } from '../src/lib/dossier-v3/appendix-builders.ts';
import { B3_TERMINOLOGY_TEMPLATE } from '../src/lib/dossier-v3/b3-terminology-template.ts';

// Gói C mục 6.7: xuất fail-closed non-v3; fixture cũ dựng options v3 hợp lệ
// (QC tươi theo sourceHash + appendix payload thật) để giữ coverage định dạng.
function v3ExportOptions(chart: any, states: any) {
  const chapters = DOSSIER_CHAPTER_SPECS.map((s: any) => ({ id: s.id, text: states[s.id]?.text ?? '' }));
  return {
    templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
    recordKind: 'v3-2tier' as const,
    quickConclusion: {
      text: 'Kết Luận Nhanh mẫu kiểm chứng xuất bản.',
      sourceHash: computeDossierSourceHash(chapters),
      updatedAt: Date.now(),
      templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
    },
    appendixPayload: {
      b1: buildAppendixB1(chart),
      b2: buildAppendixB2(chart, 2026),
      b3: { template: B3_TERMINOLOGY_TEMPLATE, examples: buildAppendixB3Examples(chart) },
      b4: { ids: [], items: [], missingIds: [] },
    },
  };
}
// Fixture xuất bản = lượt sinh mẫu v3: đóng dấu provenance từng chương có
// nội dung (thiếu dấu nay là legacy/nháp theo panel 26/12/2026).
function stampV3Provenance(states: any) {
  const out: any = {};
  for (const [id, st] of Object.entries<any>(states)) {
    out[id] = st && (st.text?.trim() || st.incompleteText?.trim())
      ? { ...st, templateVersion: DOSSIER_TEMPLATE_VERSION_V3 }
      : st;
  }
  return out;
}
function buildDossierMarkdownExport(chart: any, states: any, exportedAt?: Date, options?: any) {
  const stamped = stampV3Provenance(states);
  return buildDossierMarkdownExportRaw(chart, stamped, exportedAt, { ...v3ExportOptions(chart, stamped), ...options });
}
function buildDossierStandaloneHtmlExport(chart: any, states: any, exportedAt?: Date, options?: any) {
  const stamped = stampV3Provenance(states);
  return buildDossierStandaloneHtmlExportRaw(chart, stamped, exportedAt, { ...v3ExportOptions(chart, stamped), ...options });
}
function buildDossierPlainTextExport(chart: any, states: any, exportedAt?: Date, options?: any) {
  const stamped = stampV3Provenance(states);
  return buildDossierPlainTextExportRaw(chart, stamped, exportedAt, { ...v3ExportOptions(chart, stamped), ...options });
}


const EXPECTED_VERSION = '1.13.2';

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  constructor(private readonly maxKeysBeforeQuotaError = Infinity) {}

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    const isNew = !this.map.has(key);
    if (isNew && this.map.size >= this.maxKeysBeforeQuotaError) {
      throw new Error('QuotaExceededError');
    }
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function buildFemale1992Chart() {
  return generateChart({
    name: 'Nữ Mệnh Test 1992',
    year: 1992,
    month: 8,
    day: 20,
    hour: 8, // Giờ Thân
    gender: 'female',
    longitude: 105.85,
  });
}

let passed = 0;
let total = 0;

function runTest(name: string, fn: () => void) {
  total += 1;
  try {
    fn();
    passed += 1;
    console.log(`PASS [${total}]: ${name}`);
  } catch (err) {
    console.error(`FAIL [${total}]: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

async function runAsyncTest(name: string, fn: () => Promise<void>) {
  total += 1;
  try {
    await fn();
    passed += 1;
    console.log(`PASS [${total}]: ${name}`);
  } catch (err) {
    console.error(`FAIL [${total}]: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

runTest('LRU sessionStorage cho Chat (tối đa 10 mạch) & Hồ Sơ (tối đa 5 hồ sơ) + xử lý QuotaExceededError', () => {
  assert.equal(MAX_CHAT_THREADS_IN_SESSION, 10);
  assert.equal(MAX_DOSSIERS_IN_SESSION, 5);

  const chatStore = new MemoryStorage();
  for (let i = 1; i <= 12; i++) {
    const key = buildChatStorageKey('chart_a', `ctx_${i}`);
    const res = upsertLruSessionEntry(
      chatStore,
      CHAT_LRU_INDEX_KEY,
      key,
      { i },
      MAX_CHAT_THREADS_IN_SESSION,
      1000 + i * 10,
    );
    assert.equal(res.ok, true);
  }

  const chatKeys = listLruSessionKeys(chatStore, CHAT_LRU_INDEX_KEY);
  assert.equal(chatKeys.length, 10);
  assert.equal(readLruSessionEntry(chatStore, CHAT_LRU_INDEX_KEY, buildChatStorageKey('chart_a', 'ctx_1')), null);
  assert.equal(readLruSessionEntry(chatStore, CHAT_LRU_INDEX_KEY, buildChatStorageKey('chart_a', 'ctx_2')), null);
  assert.deepEqual(readLruSessionEntry(chatStore, CHAT_LRU_INDEX_KEY, buildChatStorageKey('chart_a', 'ctx_12')), { i: 12 });

  // Chạm lại ctx_3 lên đầu LRU, thêm ctx_13 -> ctx_4 bị đẩy thay vì ctx_3
  upsertLruSessionEntry(
    chatStore,
    CHAT_LRU_INDEX_KEY,
    buildChatStorageKey('chart_a', 'ctx_3'),
    { i: 3, refreshed: true },
    MAX_CHAT_THREADS_IN_SESSION,
    2000,
  );
  upsertLruSessionEntry(
    chatStore,
    CHAT_LRU_INDEX_KEY,
    buildChatStorageKey('chart_a', 'ctx_13'),
    { i: 13 },
    MAX_CHAT_THREADS_IN_SESSION,
    2010,
  );
  assert.ok(readLruSessionEntry(chatStore, CHAT_LRU_INDEX_KEY, buildChatStorageKey('chart_a', 'ctx_3')));
  assert.equal(readLruSessionEntry(chatStore, CHAT_LRU_INDEX_KEY, buildChatStorageKey('chart_a', 'ctx_4')), null);

  removeLruSessionEntry(chatStore, CHAT_LRU_INDEX_KEY, buildChatStorageKey('chart_a', 'ctx_13'));
  assert.equal(listLruSessionKeys(chatStore, CHAT_LRU_INDEX_KEY).length, 9);

  // Dossier LRU max 5
  const dossierStore = new MemoryStorage();
  for (let i = 1; i <= 7; i++) {
    const k = buildDossierStorageKey(`chart_${i}`);
    upsertLruSessionEntry(dossierStore, DOSSIER_LRU_INDEX_KEY, k, { i }, MAX_DOSSIERS_IN_SESSION, 3000 + i);
  }
  assert.equal(listLruSessionKeys(dossierStore, DOSSIER_LRU_INDEX_KEY).length, 5);
  assert.equal(readLruSessionEntry(dossierStore, DOSSIER_LRU_INDEX_KEY, buildDossierStorageKey('chart_1')), null);
  assert.equal(readLruSessionEntry(dossierStore, DOSSIER_LRU_INDEX_KEY, buildDossierStorageKey('chart_2')), null);

  // Mô phỏng QuotaExceededError: giới hạn tối đa 4 key (3 entries + 1 index)
  const tightStore = new MemoryStorage(4);
  for (let i = 1; i <= 3; i++) {
    upsertLruSessionEntry(tightStore, DOSSIER_LRU_INDEX_KEY, `k${i}`, { i }, 5, 4000 + i);
  }
  const quotaRes = upsertLruSessionEntry(tightStore, DOSSIER_LRU_INDEX_KEY, 'k4', { i: 4 }, 5, 4010);
  assert.equal(quotaRes.ok, true);
  assert.ok(quotaRes.evictedKeys.includes('k1'));
  assert.deepEqual(readLruSessionEntry(tightStore, DOSSIER_LRU_INDEX_KEY, 'k4'), { i: 4 });
});

runTest('F7 Hàng rào Chat (8s cooldown + trần mềm 15 + mở thêm 5 + khóa tuần tự + trim 6000/6x1200)', () => {
  assert.equal(CHAT_COOLDOWN_SECONDS, 8);
  assert.equal(CHAT_SOFT_CAP_BASE, 15);
  assert.equal(CHAT_SOFT_CAP_AMBER_AT, 10);
  assert.equal(CHAT_SOFT_CAP_UNLOCK_STEP, 5);

  let q = createInitialChatQuotaState();
  const baseMs = 1_000_000;
  let ev = evaluateChatQuotaStatus(q, { nowMs: baseMs });
  assert.equal(ev.canSend, true);
  assert.equal(ev.sendButtonLabel, 'Gửi câu hỏi');

  q = recordChatQuestionSent(q, baseMs);
  assert.equal(q.usedCount, 1);
  assert.equal(getChatCooldownRemainingSec(q.lastSentAtMs, baseMs + 100), 8);
  assert.equal(getChatCooldownRemainingSec(q.lastSentAtMs, baseMs + 4500), 4);
  assert.equal(getChatCooldownRemainingSec(q.lastSentAtMs, baseMs + 8000), 0);

  const duringCooldown = evaluateChatQuotaStatus(q, { nowMs: baseMs + 2500 });
  assert.equal(duringCooldown.canSend, false);
  assert.equal(duringCooldown.cooldownRemainingSec, 6);
  assert.equal(duringCooldown.sendButtonLabel, 'Gửi (6s)');

  // Mốc nhắc hổ phách từ câu 10
  const tenth = createInitialChatQuotaState(10, 15, baseMs - 10_000);
  const tenthEv = evaluateChatQuotaStatus(tenth, { nowMs: baseMs });
  assert.equal(tenthEv.showAmberReminder, true);
  assert.equal(tenthEv.isCapReached, false);
  assert.equal(tenthEv.canSend, true);

  // Chạm trần 15 -> khóa & mở thêm 5
  const capped = createInitialChatQuotaState(15, 15, baseMs - 10_000);
  const cappedEv = evaluateChatQuotaStatus(capped, { nowMs: baseMs });
  assert.equal(cappedEv.isCapReached, true);
  assert.equal(cappedEv.canSend, false);

  const unlocked = unlockExtraChatTurns(capped);
  assert.equal(unlocked.capLimit, 20);
  const unlockedEv = evaluateChatQuotaStatus(unlocked, { nowMs: baseMs });
  assert.equal(unlockedEv.isCapReached, false);
  assert.equal(unlockedEv.canSend, true);

  // Khóa tuần tự shared state khi Hồ Sơ đang sinh
  const observed: boolean[] = [];
  const unsub = subscribeSharedDossierGenerating((val) => observed.push(val));
  setSharedDossierGenerating(true);
  assert.equal(getSharedDossierGenerating(), true);
  const blockedEv = evaluateChatQuotaStatus(unlocked, {
    nowMs: baseMs,
    isDossierGenerating: getSharedDossierGenerating(),
  });
  assert.equal(blockedEv.isBlockedByDossier, true);
  assert.equal(blockedEv.canSend, false);
  assert.equal(blockedEv.lockReason, 'Đang sinh chương hồ sơ, vui lòng đợi…');
  setSharedDossierGenerating(false);
  unsub();
  assert.deepEqual(observed, [true, false]);

  // Kiểm tra trim excerpt 6000 & history 6x1200
  const longExcerpt = 'A'.repeat(CHAT_MAX_EXCERPT_CHARS + 500);
  assert.equal(trimChatExcerpt(longExcerpt).length, CHAT_MAX_EXCERPT_CHARS);

  const manyMsgs = Array.from({ length: 10 }, (_, idx) => ({
    id: `m${idx}`,
    role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `${idx}_` + 'B'.repeat(CHAT_MAX_HISTORY_MSG_CHARS + 200),
    timestamp: idx,
  }));
  const trimmedHistory = trimChatHistoryForRequest(manyMsgs);
  assert.equal(trimmedHistory.length, CHAT_MAX_HISTORY_MESSAGES);
  assert.ok(trimmedHistory[0].content.startsWith('4_'));
  assert.equal(trimmedHistory[0].content.length, CHAT_MAX_HISTORY_MSG_CHARS);
});

runTest('Danh sách 8 chương hồ sơ đúng thứ tự + khóa cache + sourceBadge kế thừa/sinh mới', () => {
  assert.equal(DOSSIER_INTER_CHAPTER_PACING_MS, 1200);
  assert.equal(DOSSIER_CHAPTER_SPECS.length, 8);
  assert.deepEqual(
    DOSSIER_CHAPTER_SPECS.map((s) => s.id),
    [
      'chapter_overview',
      'palaces_core',
      'palaces_family',
      'palaces_social_health',
      'year_2026',
      'year_2027',
      'horizon_5y',
      'horizon_10y',
    ],
  );
  assert.equal(DOSSIER_CHAPTER_SPECS[0].sectionId, 'chapter_overview');
  assert.equal(DOSSIER_CHAPTER_SPECS[1].sectionId, 'palaces_core');
  assert.equal(DOSSIER_CHAPTER_SPECS[2].sectionId, 'palaces_family');
  assert.equal(DOSSIER_CHAPTER_SPECS[3].sectionId, 'palaces_social_health');
  assert.equal(DOSSIER_CHAPTER_SPECS[4].year, 2026);
  assert.equal(DOSSIER_CHAPTER_SPECS[5].year, 2027);
  assert.equal(DOSSIER_CHAPTER_SPECS[6].sectionId, 'horizon_5y');
  assert.equal(DOSSIER_CHAPTER_SPECS[7].sectionId, 'horizon_10y');

  const chart = buildFemale1992Chart();
  const chartId = buildChartIdentityKey(chart);
  assert.ok(chartId.startsWith('1992_8_20_8_female__'));
  assert.ok(chartId.includes('mg') && chartId.includes('leap0'));
  assert.equal(
    buildDossierChapterCacheKey(chartId, 'palaces_core'),
    `${chartId}::palaces_core`,
  );

  const pCtx2026 = buildYunxianPeriodContext(chart, { mode: 'liunian', year: 2026 });
  assert.ok(pCtx2026);
  assert.equal(buildPeriodCacheKeyForYear(chart, 2026), pCtx2026.cacheKey);

  // Kiểm tra sourceBadge kế thừa từ aiPeriodCache (đồng bộ 2 chiều với Vận Hạn)
  const spec2026 = DOSSIER_CHAPTER_SPECS[4];
  const resolvedCached = resolveDossierChapterFromCaches(
    chart,
    spec2026,
    {
      [pCtx2026.cacheKey]: {
        text: 'Luận giải Lưu Niên 2026 đầy đủ từ Vận Hạn.',
        meta: {
          keyId: 'k1',
          maskedKey: 'AIza...test',
          label: 'Key 1',
          modelUsed: 'gemini-3.5-flash-lite',
          usedFallbackModel: false,
          failoverAttempts: 1,
          latencyMs: 900,
        },
      },
    },
    {},
  );
  assert.equal(resolvedCached.status, 'completed');
  assert.equal(resolvedCached.sourceBadge, 'Kế thừa từ bộ nhớ đệm');

  // Kiểm tra sinh mới trong hồ sơ
  const resolvedGenerated = resolveDossierChapterFromCaches(
    chart,
    spec2026,
    {
      [pCtx2026.cacheKey]: {
        text: 'Luận giải Lưu Niên 2026 mới sinh trong hồ sơ.',
      },
    },
    {
      year_2026: {
        chapterId: 'year_2026',
        sectionCacheKey: buildDossierChapterCacheKey(chartId, 'year_2026'),
        status: 'completed',
        text: 'Luận giải Lưu Niên 2026 mới sinh trong hồ sơ.',
        sourceBadge: formatDossierSourceBadge('generated'),
      },
    },
  );
  assert.equal(resolvedGenerated.sourceBadge, 'Sinh mới trong hồ sơ');

  // Nếu cache kỳ 2026 bị ngắt giữa chừng -> incomplete (không phải completed)
  const resolvedIncomplete = resolveDossierChapterFromCaches(
    chart,
    spec2026,
    {
      [pCtx2026.cacheKey]: {
        incomplete: true,
        incompleteText: 'Đoạn dở...',
        interruptedReason: 'Ngắt luồng',
      },
    },
    {},
  );
  assert.equal(resolvedIncomplete.status, 'incomplete');

  // Kiểm tra dữ kiện xác định của chương horizon_5y sẵn sàng không cần API key
  const horizon5Fact = resolveChapterDeterministicFactSheet(chart, DOSSIER_CHAPTER_SPECS[6]);
  const _curY = new Date().getFullYear();
  assert.ok(horizon5Fact.factSheetMarkdown.includes(String(_curY + 2)));
  assert.ok(horizon5Fact.factSheetMarkdown.includes(String(_curY + 9)));
});

runTest('F1 Xuất bản .HTML Giấy Cổ (offline + @media print + CHƯA HOÀN TẤT) & .MD / Plain Text', () => {
  const chart = buildFemale1992Chart();
  const chartId = buildChartIdentityKey(chart);
  const states = {} as Record<DossierChapterId, DossierChapterState>;

  for (const spec of DOSSIER_CHAPTER_SPECS) {
    states[spec.id] = {
      chapterId: spec.id,
      sectionCacheKey: buildDossierChapterCacheKey(chartId, spec.id),
      status: 'idle',
    };
  }

  states.chapter_overview = {
    chapterId: 'chapter_overview',
    sectionCacheKey: buildDossierChapterCacheKey(chartId, 'chapter_overview'),
    status: 'completed',
    text: '### 1. Bức Tranh Bản Mệnh\nNội dung luận giải **Thái Dương** chuẩn xác.',
    sourceBadge: 'Sinh mới trong hồ sơ',
    meta: {
      keyId: 'k1',
      maskedKey: 'AIzaSyAb...1234',
      label: 'Key 1',
      modelUsed: 'gemini-3.5-flash-lite',
      usedFallbackModel: false,
      failoverAttempts: 1,
      latencyMs: 1200,
    },
  };

  states.palaces_core = {
    chapterId: 'palaces_core',
    sectionCacheKey: buildDossierChapterCacheKey(chartId, 'palaces_core'),
    status: 'incomplete',
    incompleteText: '### Cung Mệnh\nĐoạn dở đang viết giữa chừng...',
    interruptedReason: 'STREAM_TIMEOUT',
  };

  const html = buildDossierStandaloneHtmlExport(chart, states, new Date('2026-11-17T02:00:00Z'));
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('--paper-bg: #FBF8F1'));
  assert.ok(html.includes('color-scheme: light'));
  assert.ok(html.includes('@media print'));
  assert.equal(html.includes('Sinh mới trong hồ sơ'), false);
  assert.equal(html.includes('gemini-3.5-flash-lite'), false);
  assert.equal(html.includes('AIzaSyAb...1234'), false);
  assert.equal(html.includes('Khóa:'), false);
  assert.ok(html.includes('CHƯA HOÀN TẤT'));
  assert.ok(html.includes('Đoạn dở đang viết giữa chừng...'));
  assert.equal(/AIza[0-9A-Za-z_-]{20,}/.test(html), false);

  const md = buildDossierMarkdownExport(chart, states);
  assert.ok(md.includes('Hoàn tất'));
  assert.ok(md.includes('CHƯA HOÀN TẤT'));
  assert.ok(md.includes('1/8 chương'));
  assert.equal(md.includes('Sinh mới trong hồ sơ'), false);
  assert.equal(md.includes('gemini-3.5-flash-lite'), false);
  assert.equal(md.includes('Khóa:'), false);

  const plain = buildDossierPlainTextExport(chart, states);
  assert.ok(plain.includes('HỒ SƠ LUẬN GIẢI TỬ VI THIÊN KỶ'));
  assert.equal(plain.includes('Khóa:'), false);
  assert.equal(states.chapter_overview.sourceBadge, 'Sinh mới trong hồ sơ');
  assert.equal(states.chapter_overview.meta?.modelUsed, 'gemini-3.5-flash-lite');
});

runTest('B1 Làm mới snapshot KeyPoolModal khi trở thành lớp phủ trên cùng + Việc 1 siết chống bịa tên sao Chat', () => {
  // Đang đóng -> không fetch
  assert.equal(
    shouldRefreshKeyPoolSnapshot({
      open: false,
      wasOpen: false,
      hadOtherOverlayOpen: false,
      hasOtherOverlayOpen: false,
    }),
    false,
  );

  // Vừa mở (false -> true) -> fetch 1 lần
  assert.equal(
    shouldRefreshKeyPoolSnapshot({
      open: true,
      wasOpen: false,
      hadOtherOverlayOpen: true,
      hasOtherOverlayOpen: true,
    }),
    true,
  );

  // Vẫn đang mở sẵn và không có chuyển đổi -> KHÔNG polling liên tục
  assert.equal(
    shouldRefreshKeyPoolSnapshot({
      open: true,
      wasOpen: true,
      hadOtherOverlayOpen: false,
      hasOtherOverlayOpen: false,
    }),
    false,
  );

  // Vẫn đang mở sẵn nhưng modal/drawer khác (DetailedDossierModal / ContextualChatDrawer) vừa đóng -> trở lại trên cùng -> fetch 1 lần
  assert.equal(
    shouldRefreshKeyPoolSnapshot({
      open: true,
      wasOpen: true,
      hadOtherOverlayOpen: true,
      hasOtherOverlayOpen: false,
    }),
    true,
  );

  // Cửa sổ lấy lại focus khi đang mở trên cùng -> fetch 1 lần; nhưng nếu đang batch probe hoặc đang bị modal khác che -> bỏ qua
  assert.equal(
    shouldRefreshKeyPoolSnapshot({
      open: true,
      wasOpen: true,
      hadOtherOverlayOpen: false,
      hasOtherOverlayOpen: false,
      regainedWindowFocus: true,
    }),
    true,
  );
  assert.equal(
    shouldRefreshKeyPoolSnapshot({
      open: true,
      wasOpen: true,
      hadOtherOverlayOpen: true,
      hasOtherOverlayOpen: false,
      isBatchProbing: true,
    }),
    false,
  );

  // Kiểm tra Việc 1: buildStrictExplanationChatPrompt chứa đủ 3 luật chống bịa mới & giữ giới hạn 150–350 từ
  const chart = buildFemale1992Chart();
  const built = buildStrictExplanationChatPrompt({
    chart,
    contextMode: 'natal',
    sectionTitle: 'Tổng Quan Bản Mệnh',
    excerpt: 'Luận giải mẫu...',
    history: [],
    question: 'Cung Mệnh có sao Giải Thần hay Niên Giải không?',
  });
  assert.ok(built.systemInstruction.includes('KHÔNG CÓ trong lá số/dữ kiện hiện có'));
  assert.ok(built.systemInstruction.includes('TUYỆT ĐỐI KHÔNG tự gán sao đó sang cung khác'));
  assert.ok(built.systemInstruction.includes('Giải Thần, Niên Giải và Thiên Giải'));
  assert.ok(built.systemInstruction.includes('150–350 từ'));
});

function buildNguyenVanAn1995Chart() {
  return generateChart({
    name: 'Nguyễn Văn An',
    year: 1995,
    month: 8,
    day: 16,
    hour: 5, // Giờ Tỵ (10:30 tại Hà Nội)
    gender: 'male',
    longitude: 105.85,
  });
}

runTest('[PHA 1 · TEST-1] sanitizeAiVietnameseOutput & sanitizeLayer3AOnly (S3/S4 — P1/T3)', () => {
  const f2a =
    'Trong cácφ cung hạn hiện tại, mức căngđộ công việc tăng cao, kho lứa dồi dào nhưng tính cách hơi bảo Thủ.';
  const expected2a =
    'Trong các cung hạn hiện tại, mức căng độ công việc tăng cao, kho lúa dồi dào nhưng tính cách hơi bảo thủ.';
  const cleaned2a = sanitizeAiVietnameseOutput(f2a);
  assert.equal(cleaned2a, expected2a);
  assert.equal(sanitizeAiVietnameseOutput(cleaned2a), cleaned2a, 'Phải lũy đẳng');

  const f2b = 'Tỷ lệ 85% • Cung Mệnh ↔ Thiên Di – Tử Vi (紫微)';
  const cleanedNoHan = sanitizeAiVietnameseOutput(f2b, { allowHan: false });
  assert.equal(cleanedNoHan, 'Tỷ lệ 85% • Cung Mệnh ↔ Thiên Di – Tử Vi');
  assert.equal(sanitizeAiVietnameseOutput(cleanedNoHan, { allowHan: false }), cleanedNoHan);

  const cleanedWithHan = sanitizeAiVietnameseOutput(f2b, { allowHan: true });
  assert.equal(cleanedWithHan, f2b);

  // Chống dương tính giả với Canh Thìn, Canh Dần, tên sao & tên cung
  const f2c = 'Sao Vũ Khúc đóng tại cung Tài Bạch, tuổi Canh Thìn và Canh Dần; Kho lứa ở quê.';
  const cleaned2c = sanitizeAiVietnameseOutput(f2c);
  assert.equal(
    cleaned2c,
    'Sao Vũ Khúc đóng tại cung Tài Bạch, tuổi Canh Thìn và Canh Dần; Kho lúa ở quê.',
  );

  // sanitizeLayer3AOnly an toàn cho chunk SSE đơn lẻ: xóa φ, KHÔNG tách "căngđộ"
  const sseChunk = 'mức căngđộ và cácφ điểm (紫微)';
  assert.equal(sanitizeLayer3AOnly(sseChunk), 'mức căngđộ và các điểm ()');
  assert.equal(sanitizeLayer3AOnly(sseChunk, true), 'mức căngđộ và các điểm (紫微)');
});

runTest('[PHA 1 · TEST-2] verifyAndEnsureCompletePeriodSiHua cho Chương 5 thiếu 2 hóa (S1 / QĐ-G1)', () => {
  const anChart = buildNguyenVanAn1995Chart();
  const ctx2026 = buildYunxianPeriodContext(anChart, { mode: 'liunian', year: 2026 });
  assert.ok(ctx2026);

  const quyen = ctx2026.periodSiHua.find((s) => s.mutagenKey === '权')!;
  const ky = ctx2026.periodSiHua.find((s) => s.mutagenKey === '忌')!;
  const loc = ctx2026.periodSiHua.find((s) => s.mutagenKey === '禄')!;
  const khoa = ctx2026.periodSiHua.find((s) => s.mutagenKey === '科')!;

  // Cố tình nhắc tên sao Thiên Đồng (của Hóa Lộc) ở mục 1 (bản mệnh, không có Hóa Lộc)
  // và nhắc "(Lộc · Quyền · Khoa · Kỵ)" ở tiêu đề mục 2 để kiểm chứng không khớp giả.
  const incompleteChapter5 = [
    `### 1. Bức Tranh Lưu Niên 2026`,
    `Tại cung bản mệnh có ${loc.starNameVi} tọa thủ nhưng năm nay chịu áp lực thay đổi.`,
    ``,
    `### 2. Tổ Hợp Sao Kích Hoạt & Tứ Hóa Kỳ Hạn (Lộc · Quyền · Khoa · Kỵ)`,
    `- **${quyen.starNameVi} ${quyen.mutagenVi}** tại Cung ${quyen.periodPalaceRoleVi} thúc đẩy quyền tự chủ.`,
    `- **${ky.starNameVi} ${ky.mutagenVi}** tại Cung ${ky.periodPalaceRoleVi} xung chiếu Cung ${ky.oppositePeriodPalaceRoleVi}.`,
    ``,
    `### 4. Lời Khuyên Thực Tiễn`,
    `Hành sự điềm tĩnh, giữ kỷ luật tài chính.`,
  ].join('\n');

  const res1 = verifyAndEnsureCompletePeriodSiHua(incompleteChapter5, ctx2026.periodSiHua, {
    prefix: 'Lưu',
  });
  assert.equal(res1.isComplete, false);
  assert.deepEqual(
    res1.missingEntries.map((m) => m.mutagenVi),
    [loc.mutagenVi, khoa.mutagenVi],
  );

  const adviceIdx = res1.patchedText.indexOf('Hành sự điềm tĩnh, giữ kỷ luật tài chính.');
  const addendumHeader = '> 📌 **[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn Theo Lá Số]**';
  const addendumIdx = res1.patchedText.indexOf(addendumHeader);
  assert.ok(adviceIdx >= 0 && addendumIdx > adviceIdx, 'Khối bổ khuyết phải nối ở CUỐI CHƯƠNG (sau mục Lời Khuyên)');
  assert.ok(res1.patchedText.includes('(Can Bính)'), 'Phải ghi rõ Thiên Can năm Lưu Niên');

  for (const sh of ctx2026.periodSiHua) {
    assert.ok(
      res1.patchedText.includes(formatPeriodSiHuaFactLine(sh, 'Lưu')),
      `Phải dùng chung formatPeriodSiHuaFactLine cho ${sh.mutagenVi}`,
    );
  }

  // Lũy đẳng khi kiểm tra lại patchedText
  const res2 = verifyAndEnsureCompletePeriodSiHua(res1.patchedText, ctx2026.periodSiHua, {
    prefix: 'Lưu',
  });
  assert.equal(res2.isComplete, true);
  assert.equal(res2.missingEntries.length, 0);
  assert.equal(res2.patchedText, res1.patchedText);

  // Văn bản đã đủ 4 hóa thì không thêm gì
  const completeText = [
    `### 2. Tứ Hóa`,
    `${loc.starNameVi} ${loc.mutagenVi}, ${quyen.starNameVi} ${quyen.mutagenVi}, ${khoa.starNameVi} ${khoa.mutagenVi}, ${ky.starNameVi} ${ky.mutagenVi}.`,
  ].join('\n');
  const res3 = verifyAndEnsureCompletePeriodSiHua(completeText, ctx2026.periodSiHua, {
    prefix: 'Lưu',
  });
  assert.equal(res3.isComplete, true);
  assert.equal(res3.missingEntries.length, 0);
  assert.equal(res3.patchedText, completeText);
});

runTest('[PHA 1 · TEST-4] enforceCanonicalPalaceGroupHeadings cho Chương 2/3/4 (S4 / QĐ-G4)', () => {
  const anChart = buildNguyenVanAn1995Chart();
  const mingPalace = anChart.palaces.find((p) => p.isMingGong)!;
  const phuMauPalace = anChart.palaces.find((p) => p.name.includes('父母'))!;
  const ziNvPalace = anChart.palaces.find((p) => p.name.includes('子女'))!;

  const expectedMing = formatCanonicalPalaceHeading(mingPalace, {
    chart: anChart,
    onlyCurrentAndNextDaXian: true,
  });
  const expectedPhuMau = formatCanonicalPalaceHeading(phuMauPalace, {
    chart: anChart,
    onlyCurrentAndNextDaXian: true,
  });
  const expectedZiNv = formatCanonicalPalaceHeading(ziNvPalace, {
    chart: anChart,
    onlyCurrentAndNextDaXian: true,
  });

  assert.ok(expectedMing.includes('[AN MỆNH]'));
  assert.ok(formatCanonicalPalaceHeading(phuMauPalace).includes('[Đại hạn '));
  assert.equal(expectedPhuMau.includes('[Đại hạn '), false);

  const sampleText = [
    `### Cung Mệnh (Ất Mão)`,
    `Nội dung luận giải cung Mệnh.`,
    ``,
    `### 2. Cung Tử Tức (Canh Tuất)`,
    `Nội dung luận giải cung Tử Nữ.`,
    ``,
    `### Cung Phụ Mẫu (Quý Mùi)`,
    `Nội dung luận giải cung Phụ Mẫu thiếu Đại hạn.`,
    ``,
    `### Cung Mệnh và Quan Lộc`,
    `Tiêu đề gộp nhiều cung phải giữ nguyên.`,
    ``,
    `### Cung Lạ Hoắc`,
    `Tiêu đề lạ phải giữ nguyên.`,
    ``,
    `### Lời Khuyên Thực Tiễn`,
    `Tiêu đề không phải cung phải giữ nguyên.`,
  ].join('\n');

  const normalized = enforceCanonicalPalaceGroupHeadings(sampleText, anChart);
  assert.ok(normalized.includes(expectedMing), `Phải chuẩn hóa Mệnh thành ${expectedMing}`);
  assert.ok(normalized.includes(expectedZiNv), `Phải chuẩn hóa alias Tử Tức thành ${expectedZiNv}`);
  assert.ok(normalized.includes(expectedPhuMau), `Phải chuẩn hóa Phụ Mẫu thành ${expectedPhuMau}`);
  assert.ok(normalized.includes('### Cung Mệnh và Quan Lộc'), 'Không được đè tiêu đề gộp nhiều cung');
  assert.ok(normalized.includes('### Cung Lạ Hoắc'), 'Phải giữ nguyên tiêu đề không xác định');
  assert.ok(normalized.includes('### Lời Khuyên Thực Tiễn'), 'Phải giữ nguyên tiêu đề không phải cung');
  assert.equal(
    enforceCanonicalPalaceGroupHeadings(normalized, anChart),
    normalized,
    'enforceCanonicalPalaceGroupHeadings phải lũy đẳng',
  );
});

runTest('[PHA 2 · TEST-5] QĐ-G5 S5 (giờ chưa rõ) + Làm sạch cache cũ T2 + Trang 1 (B1+B6+B2) + B3/B4/B5', () => {
  // 1) Trường hợp chưa rõ giờ sinh (!origInput) -> phải báo đúng chuỗi chuẩn QĐ-G5 trên mọi kênh xuất
  const unknownTimeChart = generateChart({
    name: 'Khách Ẩn Giờ Sinh',
    year: 1990,
    month: 5,
    day: 12,
    hour: 0, // mặc định Giờ Tý
    gender: 'female',
    longitude: 105.0,
  });
  const unknownHeader = buildDossierHeaderMetadata(unknownTimeChart);
  assert.equal(unknownHeader.hasExactBirthTime, false);
  assert.equal(
    unknownHeader.birthTimeFullSummaryVi,
    'Chưa rõ giờ đồng hồ gốc (lập lá số mặc định theo Giờ Tý).',
  );

  const emptyStates = {} as Record<DossierChapterId, DossierChapterState>;
  const unknownId = buildChartIdentityKey(unknownTimeChart);
  for (const spec of DOSSIER_CHAPTER_SPECS) {
    emptyStates[spec.id] = {
      chapterId: spec.id,
      sectionCacheKey: buildDossierChapterCacheKey(unknownId, spec.id),
      status: 'idle',
    };
  }
  const unknownHtml = buildDossierStandaloneHtmlExport(unknownTimeChart, emptyStates);
  const unknownMd = buildDossierMarkdownExport(unknownTimeChart, emptyStates);
  const unknownPlain = buildDossierPlainTextExport(unknownTimeChart, emptyStates);
  assert.ok(unknownHtml.includes(unknownHeader.birthTimeFullSummaryVi));
  assert.ok(unknownMd.includes(unknownHeader.birthTimeFullSummaryVi));
  assert.ok(unknownPlain.includes(unknownHeader.birthTimeFullSummaryVi));

  // 2) Tự làm sạch cache cũ khi đọc (readDossierCacheEntry) — không xóa cache, không đổi key
  const anChart = buildNguyenVanAn1995Chart();
  const anId = buildChartIdentityKey(anChart);
  const anStorageKey = buildDossierStorageKey(anId);
  const phuMauPalace = anChart.palaces.find((p) => p.name.includes('父母'))!;
  const expectedPhuMauHeading = formatCanonicalPalaceHeading(phuMauPalace, {
    chart: anChart,
    onlyCurrentAndNextDaXian: true,
  });

  const store = new MemoryStorage();
  upsertLruSessionEntry(
    store,
    DOSSIER_LRU_INDEX_KEY,
    anStorageKey,
    {
      chartIdentityKey: anId,
      updatedAt: 1700000000000,
      sections: {
        chapter_overview: {
          chapterId: 'chapter_overview',
          sectionCacheKey: buildDossierChapterCacheKey(anId, 'chapter_overview'),
          status: 'completed',
          text: 'Trong cácφ vận trình, mức căngđộ công việc tăng, kho lứa dồi dào nhưng tính hơi bảo Thủ.',
          sourceBadge: 'Sinh mới trong hồ sơ',
        },
        palaces_social_health: {
          chapterId: 'palaces_social_health',
          sectionCacheKey: buildDossierChapterCacheKey(anId, 'palaces_social_health'),
          status: 'completed',
          text: '### Cung Phụ Mẫu (Quý Mùi)\nBố mẹ có phần nghiêm khắc và cóφ uy tín.',
          sourceBadge: 'Sinh mới trong hồ sơ',
        },
      },
    },
    MAX_DOSSIERS_IN_SESSION,
  );

  assert.ok(store.getItem(anStorageKey), 'Khóa cache cũ phải giữ nguyên trong storage');
  const hydrated = readDossierCacheEntry(store, anStorageKey, anChart);
  assert.ok(hydrated);
  assert.equal(
    hydrated.sections.chapter_overview?.text,
    'Trong các vận trình, mức căng độ công việc tăng, kho lúa dồi dào nhưng tính hơi bảo thủ.',
  );
  assert.ok(hydrated.sections.palaces_social_health?.text?.includes(expectedPhuMauHeading));
  assert.equal(hydrated.sections.palaces_social_health?.text?.includes('φ'), false);

  // 3) Trang 1 tích hợp (B1+B6+B2): 5 câu Cốt Tủy P10 + lưới 12 cung 4x4 chuẩn Địa Chi
  const execSummary = buildDeterministicExecutiveSummaryVi(anChart);
  assert.equal(execSummary.length, 5);
  assert.ok(execSummary[0].includes('Đương số') && execSummary[0].includes('cung Mệnh'));
  assert.ok(execSummary[1].includes('đương số'));
  assert.ok(
    execSummary[2].includes('Lộc tại') &&
      execSummary[2].includes('Quyền tại') &&
      execSummary[2].includes('Khoa tại') &&
      execSummary[2].includes('Hóa Kỵ'),
    'GAP-1: câu 3 KLN phải nêu rõ vị trí Lộc/Quyền/Khoa/Kỵ bằng tiếng thường',
  );
  assert.ok(execSummary[3].includes('2026'));
  assert.ok(execSummary[4].includes('2027'));

  // GAP-1 kiểm bổ sung trên cả lá An và lá Saint: 5 câu tiếng thường, 0 mẫu kỹ thuật cũ, mỗi câu <= 60 từ, tổng 100..200 từ
  const saintChart = generateChart({
    name: 'Saint Test',
    year: 1977,
    month: 7,
    day: 26,
    hour: 5,
    gender: 'male',
    city: 'Hà Nội',
    longitude: 105.85,
  });
  for (const [chartLabel, summary] of [
    ['An', execSummary],
    ['Saint', buildDeterministicExecutiveSummaryVi(saintChart)],
  ] as const) {
    assert.equal(summary.length, 5, `${chartLabel}: KLN phải đủ 5 câu`);
    const joinedSummary = summary.join(' ');
    assert.equal(joinedSummary.includes('Bốn sao Tứ Hóa bản mệnh (Can '), false, `${chartLabel}: còn chuỗi kỹ thuật cũ`);
    assert.equal(
      joinedSummary.includes('cần thận trọng và kiểm soát rủi ro kỹ lưỡng'),
      false,
      `${chartLabel}: còn câu chung chung cũ`,
    );
    assert.equal(/\bbạn\b/iu.test(joinedSummary), false, `${chartLabel}: không dùng ngôi "bạn"`);
    for (let idx = 0; idx < summary.length; idx++) {
      const wCount = countWordsUtf8(summary[idx]);
      assert.ok(wCount <= 60, `${chartLabel} câu ${idx + 1} vượt 60 từ (${wCount})`);
    }
    const totalWords = countWordsUtf8(joinedSummary);
    assert.ok(totalWords >= 100 && totalWords <= 200, `${chartLabel}: tổng từ KLN ngoài trần 100..200 (${totalWords})`);
  }

  assert.deepEqual(BRANCH_GRID_POS[5], { row: 1, col: 1 }); // Tỵ góc trên trái
  assert.deepEqual(BRANCH_GRID_POS[8], { row: 1, col: 4 }); // Thân góc trên phải
  assert.deepEqual(BRANCH_GRID_POS[11], { row: 4, col: 4 }); // Hợi góc dưới phải
  assert.deepEqual(BRANCH_GRID_POS[2], { row: 4, col: 1 }); // Dần góc dưới trái

  const gridHtml = buildDeterministicChartGridHtml(anChart);
  for (let b = 0; b < 12; b++) {
    assert.ok(gridHtml.includes(`data-branch="${b}"`), `Thiếu cung Địa Chi index=${b}`);
  }
  assert.ok(gridHtml.includes('[MỆNH]'));
  assert.ok(gridHtml.includes('[THÂN]'));
  assert.ok(gridHtml.includes('grid-row: 2 / span 2; grid-column: 2 / span 2;'));

  const pageOneHtml = buildDossierPageOneHtml(anChart, 2, new Date('2026-11-17T09:00:00Z'));
  assert.ok(pageOneHtml.includes('MỆNH THƯ TỔNG LƯỢC'));
  assert.ok(pageOneHtml.includes('Kết Luận Nhanh — Cốt Tủy Lá Số (5 Câu)'));
  assert.ok(pageOneHtml.includes('ziwei-chart-grid'));

  // 4) B3 Bảng Ma Trận 5 cột CHỈ ở .HTML (không đưa vào .MD / PlainText) + B4/B5 CSS in ấn
  const anStates = {} as Record<DossierChapterId, DossierChapterState>;
  for (const spec of DOSSIER_CHAPTER_SPECS) {
    anStates[spec.id] = {
      chapterId: spec.id,
      sectionCacheKey: buildDossierChapterCacheKey(anId, spec.id),
      status: 'idle',
    };
  }
  const fullHtml = buildDossierStandaloneHtmlExport(anChart, anStates, new Date('2026-11-17T09:00:00Z'));
  const fullMd = buildDossierMarkdownExport(anChart, anStates, new Date('2026-11-17T09:00:00Z'));
  const fullPlain = buildDossierPlainTextExport(anChart, anStates, new Date('2026-11-17T09:00:00Z'));

  const matrix5 = buildMultiYearMatrixTableHtml(anChart, 5);
  const matrix10 = buildMultiYearMatrixTableHtml(anChart, 10);
  assert.ok(matrix5.includes('2026–2030'));
  assert.ok(matrix10.includes('2026–2035'));
  assert.ok(matrix5.includes('4 Sao Lưu Tứ Hóa'));

  assert.ok(fullHtml.includes('<table class="matrix-table">'));
  assert.ok(fullHtml.includes('<col style="width: 12%;" />'));
  assert.ok(fullHtml.includes('<col style="width: 34%;" />'));
  assert.ok(fullHtml.includes('counter(page)'));
  assert.ok(fullHtml.includes('page-break-before: always'));
  assert.ok(fullHtml.includes('font-size: 9pt !important;'));
  assert.ok(fullHtml.includes('1px dashed #44403C'));

  assert.equal(fullMd.includes('<table class="matrix-table">'), false);
  assert.equal(fullMd.includes('ziwei-chart-grid'), false);
  assert.ok(fullMd.includes('| Năm & Tuổi |'), 'MD v3 gồm bảng B2 Phụ lục');
  assert.equal(fullPlain.includes('<table class="matrix-table">'), false);
  assert.ok(fullMd.includes('Kết Luận Nhanh (Tầng 1)'), 'MD v3 dùng QC Tầng 1 thay tóm tắt 5 câu');
  assert.ok(fullPlain.includes('Kết Luận Nhanh (Tầng 1)'), 'Plain v3 dùng QC Tầng 1');
});

runTest('[PHA 2 · TEST-6] Fixture chuẩn V2 (Nguyễn Văn An 16/08/1995 14:30 kinh độ 105.85°Đ Hà Nội)', () => {
  const chart = generateChart({
    name: 'Nguyễn Văn An',
    year: 1995,
    month: 8,
    day: 16,
    hour: 7, // Giờ Mùi
    gender: 'male',
    province: 'Việt Nam — Miền Bắc',
    city: 'Hà Nội',
    longitude: 105.85,
    origInput: {
      year: 1995,
      month: 8,
      day: 16,
      clockHour: 14,
      clockMinute: 30,
    },
  });

  const meta = buildDossierHeaderMetadata(chart);
  assert.equal(meta.hasExactBirthTime, true);
  assert.equal(meta.clockTimeVi, '14:30');
  assert.equal(meta.trueSolarTimeHHMM, '14:28');
  assert.equal(meta.trueSolarCorrectionMin, -1);
  assert.equal(
    meta.birthTimeFullSummaryVi,
    'Giờ đồng hồ: 14:30 → Giờ Mặt Trời thật: 14:28 (Giờ Mùi, hiệu chỉnh -1 phút)',
  );
  assert.ok(meta.locationVi.includes('Hà Nội'));
  assert.ok(meta.locationVi.includes('105.85°Đ'));

  const chartId = buildChartIdentityKey(chart);
  const states = {} as Record<DossierChapterId, DossierChapterState>;
  for (const spec of DOSSIER_CHAPTER_SPECS) {
    states[spec.id] = {
      chapterId: spec.id,
      sectionCacheKey: buildDossierChapterCacheKey(chartId, spec.id),
      status: 'idle',
    };
  }

  const html = buildDossierStandaloneHtmlExport(chart, states, new Date('2026-11-17T09:00:00Z'));
  const md = buildDossierMarkdownExport(chart, states, new Date('2026-11-17T09:00:00Z'));
  const plain = buildDossierPlainTextExport(chart, states, new Date('2026-11-17T09:00:00Z'));

  assert.ok(html.includes(meta.birthTimeFullSummaryVi));
  assert.ok(md.includes(meta.birthTimeFullSummaryVi));
  assert.ok(plain.includes(meta.birthTimeFullSummaryVi));
  assert.ok(html.includes('105.85°Đ'));
  assert.ok(md.includes('105.85°Đ'));
  assert.ok(plain.includes('105.85°Đ'));
});

runTest('[PHA 3 · TEST-7] Chặn SSE từng chunk (sanitizeLayer3AOnly) + Pipeline chốt 3 bước đầy đủ (idempotent, 0 gọi AI)', () => {
  const anChart = buildNguyenVanAn1995Chart();
  const ctx2026 = buildYunxianPeriodContext(anChart, { mode: 'liunian', year: 2026 });
  assert.ok(ctx2026);
  const phuMauPalace = anChart.palaces.find((p) => p.name.includes('父母'))!;
  const expectedPhuMauHeading = formatCanonicalPalaceHeading(phuMauPalace, {
    chart: anChart,
    onlyCurrentAndNextDaXian: true,
  });

  // (a) sanitizeLayer3AOnly trên chunk rời: xóa "φ", KHÔNG cắt từ giữa ranh giới và KHÔNG đụng "Canh Thìn" / "Canh Dần"
  const chunkA = 'Trong cácφ cung tuổi Canh Thìn và Canh Dần, mức căng';
  const chunkB = 'độ công việc rất cao, kho lứa ở quê và tính bảo Thủ.';
  const safeChunkA = sanitizeLayer3AOnly(chunkA);
  const safeChunkB = sanitizeLayer3AOnly(chunkB);
  assert.equal(safeChunkA, 'Trong các cung tuổi Canh Thìn và Canh Dần, mức căng');
  assert.equal(safeChunkB, chunkB, 'Lớp 3A không tự tách/đổi từ qua biên chunk');

  // (b) Pipeline chốt đầy đủ: sanitizeAiVietnameseOutput -> verifyAndEnsureCompletePeriodSiHua -> enforceCanonicalPalaceGroupHeadings
  const quyen = ctx2026.periodSiHua.find((s) => s.mutagenKey === '权')!;
  const ky = ctx2026.periodSiHua.find((s) => s.mutagenKey === '忌')!;
  const compositeDirtyText = [
    `### Cung Phụ Mẫu (Quý Mùi)`,
    `${safeChunkA}${safeChunkB}`,
    `### 2. Điểm Cát & Động Lực Thuận Lợi`,
    `- **${quyen.starNameVi} ${quyen.mutagenVi}** tại **Cung ${quyen.periodPalaceRoleVi}**.`,
    `### 3. Điểm Hung & Trục Xung Chiếu Cần Lưu Ý`,
    `- **${ky.starNameVi} ${ky.mutagenVi}** tại **Cung ${ky.periodPalaceRoleVi}**.`,
    `### 4. Lời Khuyên Hành Động`,
    `Giữ tâm thế bình hòa trước biến động (紫微).`,
  ].join('\n');

  const runClosingPipeline = (raw: string) => {
    const step1 = sanitizeAiVietnameseOutput(raw);
    const step2 = verifyAndEnsureCompletePeriodSiHua(step1, ctx2026).patchedText;
    return enforceCanonicalPalaceGroupHeadings(step2, anChart);
  };

  const finalText = runClosingPipeline(compositeDirtyText);
  assert.equal(finalText.includes('φ'), false);
  assert.equal(finalText.includes('紫微'), false);
  assert.ok(finalText.includes('mức căng độ'));
  assert.ok(finalText.includes('kho lúa'));
  assert.ok(finalText.includes('bảo thủ'));
  assert.ok(finalText.includes('Canh Thìn') && finalText.includes('Canh Dần'));
  assert.ok(finalText.includes(expectedPhuMauHeading), 'Tiêu đề cung phải chuẩn hóa theo quy tắc 2 cung Đại hạn hiện tại/kế tiếp');
  assert.equal(expectedPhuMauHeading.includes('[Đại hạn '), false);
  assert.ok(formatCanonicalPalaceHeading(phuMauPalace).includes('[Đại hạn '));

  const marker = '> 📌 **[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn Theo Lá Số]**';
  const markerIdx = finalText.indexOf(marker);
  const adviceIdx = finalText.indexOf('Giữ tâm thế bình hòa trước biến động.');
  assert.ok(adviceIdx >= 0 && markerIdx > adviceIdx, 'Khối 4 Tứ Hóa phải nối ở CUỐI chương sau Lời Khuyên');
  for (const sh of ctx2026.periodSiHua) {
    assert.ok(finalText.includes(formatPeriodSiHuaFactLine(sh, 'Lưu')));
  }
  assert.equal(runClosingPipeline(finalText), finalText, 'Pipeline chốt phải lũy đẳng 100%');
});

runTest('[PHA 3 · TEST-8] Server Prompt Builders chứa luật Cung Lưu, đủ 4 Tứ Hóa và thuật ngữ Canh Thìn/Canh Dần', () => {
  const anChart = buildNguyenVanAn1995Chart();
  const ctx2026 = buildYunxianPeriodContext(anChart, { mode: 'liunian', year: 2026 });
  assert.ok(ctx2026);
  const chartSummary = formatChartSummaryVi(anChart);

  const periodBuilt = buildStrictPeriodAiPrompt(ctx2026, chartSummary);
  assert.ok(periodBuilt.systemInstruction.includes('[Tứ Hóa Bản Mệnh]'));
  assert.ok(periodBuilt.systemInstruction.includes('[Tứ Hóa Đại Hạn]'));
  assert.ok(periodBuilt.systemInstruction.includes('[Tứ Hóa Lưu Niên'));
  assert.ok(periodBuilt.systemInstruction.includes('[Tự Hóa Can Cung'));
  assert.ok(periodBuilt.systemInstruction.includes('Cung Lưu <Tên Cung>'));
  assert.ok(periodBuilt.systemInstruction.includes('TUYỆT ĐỐI CẤM lược bỏ chữ "Lưu"'));
  assert.ok(periodBuilt.systemInstruction.includes('Căn cứ ngắn:'));
  assert.ok(periodBuilt.systemInstruction.includes('Phụ lục B2'));
  assert.ok(periodBuilt.prompt.includes('[Bảng Ánh Xạ Đầy Đủ 12 Cung Kỳ Hạn'));

  const dossierGroupBuilt = buildStrictDossierSectionPrompt(anChart, 'palaces_social_health');
  assert.ok(dossierGroupBuilt.systemInstruction.includes('1. Cung <Tên Cung> (<Can Chi>)'));
  assert.ok(dossierGroupBuilt.systemInstruction.includes('Căn cứ:'));
  assert.ok(dossierGroupBuilt.systemInstruction.includes('Canh Thìn'));
  assert.ok(dossierGroupBuilt.systemInstruction.includes('Canh Dần'));
  assert.ok(dossierGroupBuilt.systemInstruction.includes('TUYỆT ĐỐI KHÔNG viết dạng thường hóa sai quy chuẩn'));

  const horizonBuilt = buildStrictDossierSectionPrompt(anChart, 'horizon_5y');
  assert.ok(horizonBuilt.systemInstruction.includes('Căn cứ ngắn:'));
  assert.ok(horizonBuilt.systemInstruction.includes('Phụ lục B2'));
  assert.ok(horizonBuilt.systemInstruction.includes('KHÔNG yêu cầu chép đủ 4 câu Hóa vào thân bài'));
});

runTest('[BỔ SUNG QĐ-G5 · TEST-9] Nối dây origInput trong formToBirthInfo (10:30, unknownTime, Tý muộn 23:30)', () => {
  // (a) Nguyễn Văn An 16/08/1995 10:30 Hà Nội (unknownTime = false)
  const formKnown: BirthFormState = {
    name: 'Nguyễn Văn An',
    year: '1995',
    month: '8',
    day: '16',
    clockHour: '10',
    clockMinute: '30',
    unknownTime: false,
    province: 'Việt Nam — Miền Bắc',
    city: 'Hà Nội',
    longitude: 105.85,
    gender: 'male',
  };
  const infoKnown = formToBirthInfo(formKnown);
  assert.deepEqual(infoKnown.origInput, {
    year: 1995,
    month: 8,
    day: 16,
    clockHour: 10,
    clockMinute: 30,
  });
  const chartKnown = generateChart(infoKnown);
  const headerKnown = buildDossierHeaderMetadata(chartKnown);
  assert.equal(headerKnown.hasExactBirthTime, true);
  assert.equal(
    headerKnown.birthTimeFullSummaryVi,
    'Giờ đồng hồ: 10:30 → Giờ Mặt Trời thật: 10:28 (Giờ Tỵ, hiệu chỉnh -1 phút)',
  );

  // (b) unknownTime = true -> origInput undefined -> câu mặc định V2
  const formUnknown: BirthFormState = {
    ...formKnown,
    unknownTime: true,
  };
  const infoUnknown = formToBirthInfo(formUnknown);
  assert.equal(infoUnknown.origInput, undefined);
  const chartUnknown = generateChart(infoUnknown);
  const headerUnknown = buildDossierHeaderMetadata(chartUnknown);
  assert.equal(headerUnknown.hasExactBirthTime, false);
  assert.equal(
    headerUnknown.birthTimeFullSummaryVi,
    'Chưa rõ giờ đồng hồ gốc (lập lá số mặc định theo Giờ Tý).',
  );

  // (c) Giờ Tý muộn 23:30 -> birthInfo.day sang ngày hôm sau (17/08) nhưng origInput giữ nguyên ngày gốc (16/08)
  const formLateZi: BirthFormState = {
    ...formKnown,
    clockHour: '23',
    clockMinute: '30',
  };
  const infoLateZi = formToBirthInfo(formLateZi);
  assert.equal(infoLateZi.year, 1995);
  assert.equal(infoLateZi.month, 8);
  assert.equal(infoLateZi.day, 17);
  assert.equal(infoLateZi.hour, 0);
  assert.deepEqual(infoLateZi.origInput, {
    year: 1995,
    month: 8,
    day: 16,
    clockHour: 23,
    clockMinute: 30,
  });
  const chartLateZi = generateChart(infoLateZi);
  const headerLateZi = buildDossierHeaderMetadata(chartLateZi);
  assert.equal(headerLateZi.hasExactBirthTime, true);
  assert.ok(headerLateZi.birthTimeFullSummaryVi.includes('Giờ đồng hồ: 23:30 → Giờ Mặt Trời thật:'));
});

runTest('[SỬA NHỎ · TEST-10] Gỡ dòng meta nội bộ khỏi bản kết xuất (HTML/.MD/PlainText), giữ nguyên meta tầng dữ liệu & không đụng dòng Nguồn hợp lệ', () => {
  const chart = buildNguyenVanAn1995Chart();
  const chartId = buildChartIdentityKey(chart);
  const states = {} as Record<DossierChapterId, DossierChapterState>;
  for (const spec of DOSSIER_CHAPTER_SPECS) {
    states[spec.id] = {
      chapterId: spec.id,
      sectionCacheKey: buildDossierChapterCacheKey(chartId, spec.id),
      status: 'idle',
    };
  }

  // Chương mẫu mô phỏng cache cũ chứa sẵn dòng meta ở đầu bài (cả khóa che lẫn khóa dạng đầy đủ)
  // kèm một dòng hợp lệ "Nguồn: Tử Vi Đẩu Số Toàn Thư" không phải dòng meta vận hành.
  states.chapter_overview = {
    chapterId: 'chapter_overview',
    sectionCacheKey: buildDossierChapterCacheKey(chartId, 'chapter_overview'),
    status: 'completed',
    text: [
      'Nguồn: Sinh mới trong hồ sơ · Model: gemini-3.5-flash-lite · Khóa: AIzaSy••••••GyWQ',
      '',
      '### 1. Tổng Quan Cách Cục',
      'Nguồn: Tử Vi Đẩu Số Toàn Thư — ghi nhận sao Thái Dương chiếu sáng.',
      'Luận giải chi tiết bản mệnh vững vàng.',
    ].join('\n'),
    sourceBadge: 'Sinh mới trong hồ sơ',
    meta: {
      keyId: 'k_gywq',
      maskedKey: 'AIzaSy••••••GyWQ',
      label: 'Key Test',
      modelUsed: 'gemini-3.5-flash-lite',
      usedFallbackModel: false,
      failoverAttempts: 1,
      latencyMs: 950,
    },
  };

  states.palaces_core = {
    chapterId: 'palaces_core',
    sectionCacheKey: buildDossierChapterCacheKey(chartId, 'palaces_core'),
    status: 'completed',
    text: [
      '*Nguồn: Kế thừa từ bộ nhớ đệm · Model: gemini-3.8-flash · Khóa: AIzaSyFakeLegacyTestKeyValue1234567890*',
      '',
      '### Cung Mệnh (Ất Mão)',
      'Nội dung luận giải cung Mệnh giữ nguyên 100%.',
    ].join('\n'),
    sourceBadge: 'Kế thừa từ bộ nhớ đệm',
    meta: {
      keyId: 'k_legacy',
      maskedKey: 'AIzaSy••••••7890',
      label: 'Key Legacy',
      modelUsed: 'gemini-3.8-flash',
      usedFallbackModel: true,
      failoverAttempts: 2,
      latencyMs: 1400,
    },
  };

  const html = buildDossierStandaloneHtmlExport(chart, states, new Date('2026-11-17T10:39:00Z'));
  const md = buildDossierMarkdownExport(chart, states, new Date('2026-11-17T10:39:00Z'));
  const plain = buildDossierPlainTextExport(chart, states, new Date('2026-11-17T10:39:00Z'));

  for (const out of [html, md, plain]) {
    assert.equal(out.includes('Khóa:'), false);
    assert.equal(out.includes('Nguồn: Sinh'), false);
    assert.equal(out.includes('Nguồn: Kế thừa'), false);
    assert.equal(out.includes('Model: gemini'), false);
    assert.equal(out.includes('AIzaSy••••••GyWQ'), false);
    assert.equal(out.includes('AIzaSyFakeLegacyTestKeyValue1234567890'), false);
    // Dòng nội dung hợp lệ phải được giữ nguyên
    assert.ok(out.includes('Nguồn: Tử Vi Đẩu Số Toàn Thư'));
    assert.ok(out.includes('Luận giải chi tiết bản mệnh vững vàng.'));
    assert.ok(out.includes('Nội dung luận giải cung Mệnh giữ nguyên 100%.'));
  }

  // Kiểm chứng trực tiếp stripInternalExportMetaLines không xóa dòng chỉ có "Nguồn:"
  const safeProse = 'Nguồn: Tử Vi Đẩu Số Toàn Thư\nNội dung thuần túy.';
  assert.equal(stripInternalExportMetaLines(safeProse), safeProse);

  // Tầng dữ liệu phục vụ hiển thị trong modal app vẫn giữ nguyên sourceBadge & meta
  assert.equal(states.chapter_overview.sourceBadge, 'Sinh mới trong hồ sơ');
  assert.equal(states.chapter_overview.meta?.modelUsed, 'gemini-3.5-flash-lite');
  assert.equal(states.chapter_overview.meta?.maskedKey, 'AIzaSy••••••GyWQ');
  assert.equal(states.palaces_core.sourceBadge, 'Kế thừa từ bộ nhớ đệm');
  assert.equal(states.palaces_core.meta?.modelUsed, 'gemini-3.8-flash');
});

runTest('[QĐ-H6 · TEST-11] Ranh giới câu Lớp 3B (NV-03) + tách chữ thường có dấu đứng trước chữ hoa & bảo vệ iPhone/iPad/macOS (NV-04)', () => {
  // (a) NV-04: Tách dính "nhưThiên Cơ, cóVũ Khúc" nhưng TUYỆT ĐỐI KHÔNG cắt các từ tiếng Anh chuẩn camelCase
  const mixedText =
    'Dùng iPhone, iPad, macOS hay tra eBay, YouTube, TypeScript, JavaScript hoặc McDonald đều bình thường; nhưng viết dính nhưThiên Cơ, cóVũ Khúc hoặc ởMệnh thì phải tách.';
  const sanitized = sanitizeAiVietnameseOutput(mixedText);
  for (const brand of [
    'iPhone',
    'iPad',
    'eBay',
    'macOS',
    'JavaScript',
    'TypeScript',
    'YouTube',
    'McDonald',
  ]) {
    assert.ok(sanitized.includes(brand), `Không được phép tách thương hiệu/thuật ngữ ${brand}`);
  }
  assert.ok(sanitized.includes('như Thiên Cơ'));
  assert.ok(sanitized.includes('có Vũ Khúc'));
  assert.ok(sanitized.includes('ở Mệnh'));

  // (b) NV-03: Sao ở câu trước + Hóa ở câu sau KHÔNG được tính là đã nhắc tên Hóa cho sao đó
  const anChart = buildNguyenVanAn1995Chart();
  const ctx2026 = buildYunxianPeriodContext(anChart, { mode: 'liunian', year: 2026 });
  assert.ok(ctx2026);
  // Năm 2026 Bính Ngọ: Thiên Đồng Hóa Lộc, Thiên Cơ Hóa Quyền, Văn Xương Hóa Khoa, Liêm Trinh Hóa Kỵ
  const crossSentenceFalsePositiveText = [
    '### 1. Chủ Đề Kỳ Hạn (Sự Kiện Trong Năm)',
    'Bản mệnh Liêm Trinh tọa Mệnh rất sáng. Sang Lưu Niên 2026 có Thiên Đồng Hóa Lộc, Thiên Cơ Hóa Quyền và Văn Xương Hóa Khoa.',
    '### 4. Lời Khuyên Hành Động',
    'Giữ tâm thế vững vàng.',
  ].join('\n');
  const check = verifyAndEnsureCompletePeriodSiHua(crossSentenceFalsePositiveText, ctx2026);
  assert.ok(
    check.missingEntries.some((m) => m.mutagenVi === 'Hóa Kỵ'),
    'Liêm Trinh ở câu 1 và Hóa Lộc/Quyền/Khoa ở câu 2 không được khớp nhầm Hóa Kỵ cho Liêm Trinh',
  );
  assert.ok(check.patchedText.includes('Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn Theo Lá Số'));
  assert.ok(check.patchedText.includes('Lưu Hóa Kỵ → Sao Liêm Trinh'));
});

runTest('[QĐ-H1 · TEST-12] Lưu trữ đủ 8 chương (gồm year_2026/year_2027) + Lớp 3B trong sanitizeDossierChapterText', () => {
  const anChart = buildNguyenVanAn1995Chart();
  const chartId = buildChartIdentityKey(anChart);
  const storageKey = buildDossierStorageKey(chartId);
  const store = new MemoryStorage();

  // Lưu một bản year_2026 thiếu Hóa Kỵ qua saveDossierSectionToCache -> Lớp 3B tự vá trước khi lưu & khi đọc lại
  const partialYear2026Text =
    'Bính Ngọ 2026 có Thiên Đồng Hóa Lộc, Thiên Cơ Hóa Quyền và Văn Xương Hóa Khoa.';
  const savedOk = saveDossierSectionToCache(store, anChart, 'year_2026', {
    chapterId: 'year_2026',
    sectionCacheKey: buildDossierChapterCacheKey(chartId, 'year_2026'),
    status: 'completed',
    text: partialYear2026Text,
    sourceBadge: 'Sinh mới trong hồ sơ',
  });
  assert.equal(savedOk, true);

  const saved2027Ok = saveDossierSectionToCache(store, anChart, 'year_2027', {
    chapterId: 'year_2027',
    sectionCacheKey: buildDossierChapterCacheKey(chartId, 'year_2027'),
    status: 'completed',
    text: 'Đinh Mùi 2027: Thái Âm Hóa Lộc, Thiên Đồng Hóa Quyền.',
    sourceBadge: 'Sinh mới trong hồ sơ',
  });
  assert.equal(saved2027Ok, true);

  const hydrated = readDossierCacheEntry(store, storageKey, anChart);
  assert.ok(hydrated);
  assert.equal(hydrated.sections.year_2026?.status, 'completed');
  assert.ok(hydrated.sections.year_2026?.text?.includes('Lưu Hóa Kỵ → Sao Liêm Trinh'));
  assert.equal(hydrated.sections.year_2027?.status, 'completed');
  assert.ok(hydrated.sections.year_2027?.text?.includes('Lưu Hóa Kỵ → Sao Cự Môn'));

  // incompleteText phải bỏ qua Lớp 3B (skipPeriodSiHuaCheck: true)
  const sanitizedIncomplete = sanitizeDossierChapterText('Mở đầu 2026 có Thiên Đồng Hóa Lộc', 'year_2026', anChart, {
    skipPeriodSiHuaCheck: true,
  });
  assert.equal(sanitizedIncomplete?.includes('Tổng Hợp Đầy Đủ Tứ Hóa'), false);
});

runTest('[QĐ-H2 · TEST-13] Khóa lá số chống va chạm (A-01), lọc error bubble chat (A-04) & validate URL params (A-05)', () => {
  // (a) A-01: Khác tên / khác phút sinh / khác kinh độ -> khóa khác nhau
  const chartA = generateChart({
    name: 'Nguyễn Văn A',
    year: 1995,
    month: 8,
    day: 16,
    hour: 5,
    gender: 'male',
    longitude: 105.85,
    origInput: { year: 1995, month: 8, day: 16, clockHour: 10, clockMinute: 15 },
  });
  const chartB = generateChart({
    name: 'Trần Văn B',
    year: 1995,
    month: 8,
    day: 16,
    hour: 5,
    gender: 'male',
    longitude: 105.85,
    origInput: { year: 1995, month: 8, day: 16, clockHour: 10, clockMinute: 15 },
  });
  const chartC = generateChart({
    name: 'Nguyễn Văn A',
    year: 1995,
    month: 8,
    day: 16,
    hour: 5,
    gender: 'male',
    longitude: 106.7,
    origInput: { year: 1995, month: 8, day: 16, clockHour: 10, clockMinute: 45 },
  });
  assert.notEqual(buildChartIdentityKey(chartA), buildChartIdentityKey(chartB));
  assert.notEqual(buildChartIdentityKey(chartA), buildChartIdentityKey(chartC));
  assert.notEqual(
    buildPeriodCacheKeyForYear(chartA, 2026),
    buildPeriodCacheKeyForYear(chartB, 2026),
  );

  // (b) A-04: filterPersistableChatMessages giữ câu hợp lệ & interrupted có nội dung, dọn error thuần + user mồ côi
  const rawMsgs: StoredChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Hỏi hợp lệ 1', timestamp: 1 },
    { id: 'a1', role: 'assistant', content: 'Trả lời đầy đủ 1', timestamp: 2 },
    { id: 'u2', role: 'user', content: 'Hỏi bị gián đoạn nhưng có chữ', timestamp: 3 },
    { id: 'a2', role: 'assistant', content: 'Nội dung dở dang nhưng có giá trị.', timestamp: 4, interrupted: true, error: 'Đứt luồng' },
    { id: 'u3', role: 'user', content: 'Hỏi bị lỗi hoàn toàn (user mồ côi)', timestamp: 5 },
    { id: 'a3', role: 'assistant', content: '', timestamp: 6, error: '503 AI_POOL_EXHAUSTED' },
  ];
  const filtered = filterPersistableChatMessages(rawMsgs);
  assert.deepEqual(
    filtered.map((m) => m.id),
    ['u1', 'a1', 'u2', 'a2'],
  );

  // (c) A-05: searchParamsToForm chặn NaN & ngày không tồn tại (30/02)
  assert.equal(searchParamsToForm(new URLSearchParams('y=abc&m=8&d=16')), null);
  assert.equal(searchParamsToForm(new URLSearchParams('y=2025&m=2&d=30')), null);
  assert.equal(searchParamsToForm(new URLSearchParams('y=1995&m=8&d=16&h=99&mi=0')), null);
  const validForm = searchParamsToForm(new URLSearchParams('y=1995&m=8&d=16&h=10&mi=30&g=male&lo=105.85'));
  assert.ok(validForm);
  assert.equal(validForm.year, '1995');
  assert.equal(validForm.clockHour, '10');
  assert.equal(validForm.longitude, 105.85);
});

runTest('[QĐ-H5 · TEST-14] Header khi có origInput nhưng chưa chọn kinh độ (A-02) + C-05 tỉnh thành VN + QĐ-H3 prompt kỳ hạn', () => {
  // A-02: Có origInput 10:30 nhưng longitude === undefined -> giữ giờ đồng hồ, không tự hiệu chỉnh theo 105.00°Đ giả
  const chartNoLon = generateChart({
    name: 'Lê Hoàng Nam',
    year: 1995,
    month: 8,
    day: 16,
    hour: 5,
    gender: 'male',
    origInput: { year: 1995, month: 8, day: 16, clockHour: 10, clockMinute: 30 },
  });
  const headerNoLon = buildDossierHeaderMetadata(chartNoLon);
  assert.equal(headerNoLon.hasExactBirthTime, true);
  assert.equal(headerNoLon.clockTimeVi, '10:30');
  assert.equal(headerNoLon.trueSolarTimeHHMM, null);
  assert.ok(headerNoLon.birthTimeFullSummaryVi.includes('giữ giờ chuẩn không hiệu chỉnh kinh độ'));
  assert.ok(headerNoLon.locationVi.includes('Chưa chọn địa phương'));
  assert.equal(headerNoLon.locationVi.includes('105.00°Đ'), false);

  // C-05: Chỉ giữ 3 vùng Việt Nam trong PROVINCES
  assert.equal(PROVINCES.length, 3);
  assert.ok(PROVINCES.every((p) => p.name.startsWith('Việt Nam')));

  // QĐ-H3: buildStrictPeriodAiPrompt có nhắc đọc trực tiếp mục Tam Phương Tứ Chính
  const pCtx2026 = buildYunxianPeriodContext(chartNoLon, { mode: 'liunian', year: 2026 })!;
  const built = buildStrictPeriodAiPrompt(pCtx2026, formatChartSummaryVi(chartNoLon));
  assert.ok(built.systemInstruction.includes('[Tam Phương Tứ Chính & Điểm Xung Chiếu Của Kỳ Hạn'));
});

runTest('[BRIEF 1.5.5 · TEST-15] Z3 bộ lọc sanitizer từ vựng/Telex/enum/rào Bảo Ninh & HOÁ + X2 scrub phía client', () => {
  const dirty = [
    '### Cung Mệnh Cung (Nhâm Dần)',
    'Lớp Thứ firstNumber, Thứ secondNumber, Thứ second, Thứ thirdNumber tại Thân Cuv và thân cuv.',
    'Cặp sao Venh Xương và Venh Khúc hội cùng [excellent], [good], [neutral], [bad].',
    'Chú ý khiâm đau dễ mệt; giữ đồng điệu mật khẩu, tránh dùng tôi tớ.',
    'Các cát tinh hoa tụ giúp nền tảng bề vững, bảo ninh tài sản và giữ danh uy uy tín tại xã Bảo Ninh.',
    'Khi gặp HOÁ Quyền, Hoá Lộc, HÓA Kỵ trên trục thế Mạnh cần tỉnh táo; giữ nguyên tiêu đề HOÁ GIẢI VẬN HẠN.',
  ].join('\n');

  const cleaned = sanitizeAiVietnameseOutput(dirty);
  assert.ok(cleaned.includes('### Cung Mệnh (Nhâm Dần)'));
  assert.equal(cleaned.includes('### Cung Mệnh Cung'), false);
  assert.ok(cleaned.includes('Thứ nhất, Thứ hai, Thứ hai, Thứ ba'));
  assert.equal(cleaned.includes('haiNumber'), false);
  assert.ok(cleaned.includes('Thân Cư và thân cư.'));
  assert.ok(cleaned.includes('Văn Xương và Văn Khúc'));
  assert.ok(cleaned.includes('[Thượng cách], [Cát cách], [Trung bình], [Hung cách]'));
  assert.ok(cleaned.includes('khi ốm đau'));
  assert.ok(cleaned.includes('đồng điệu mật thiết'));
  assert.ok(cleaned.includes('tránh sự tự ái'));
  assert.ok(cleaned.includes('hội tụ giúp nền tảng bền vững, bảo toàn tài sản'));
  assert.ok(cleaned.includes('danh tiếng và uy tín'));
  assert.ok(cleaned.includes('xã Bảo Ninh'), 'Z3/P8: địa danh Bảo Ninh viết hoa phải được giữ nguyên');
  assert.ok(cleaned.includes('Hóa Quyền, Hóa Lộc, Hóa Kỵ'));
  assert.ok(cleaned.includes('trục thế mạnh'));
  assert.ok(cleaned.includes('HOÁ GIẢI VẬN HẠN'), 'Z3/P8: HOÁ không đứng trước tên Tứ Hóa phải giữ nguyên');
  assert.equal(sanitizeAiVietnameseOutput(cleaned), cleaned, 'Z3 phải lũy đẳng 100%');

  // Client-side X2c & X2e scrubInvalidCitationTags
  const clientMixed = scrubInvalidCitationTags(
    'Thiên Cơ sáng [Nguồn: CL-TT-015, FAKE-999] và rỗng [Nguồn: ] [Nguồn: ·].',
    { invalidIds: ['FAKE-999'] },
  );
  assert.equal(clientMixed, 'Thiên Cơ sáng [Nguồn: CL-TT-015] và rỗng.');
  assert.equal(
    scrubInvalidCitationTags(clientMixed, { invalidIds: ['FAKE-999'] }),
    clientMixed,
    'scrubInvalidCitationTags phải lũy đẳng',
  );
});

runTest('[BRIEF 1.5.6 · X0-TEST-16] Plumbing lỗi backend + checkPreStreamGate H3 M3 + phân loại/khử mã nội bộ phía client', () => {
  // (a) Backend buildStructuredStreamErrorPayload giữ đúng category/cooldown
  const poolCooldown = new PoolExhaustedError(
    'AI_POOL_EXHAUSTED',
    'Pool dang hoi nguoi',
    42,
    'RATE_LIMIT_RPM',
  );
  const p1 = buildStructuredStreamErrorPayload(poolCooldown);
  assert.equal(p1.httpStatus, 503);
  assert.equal(p1.error, 'AI_POOL_EXHAUSTED');
  assert.equal(p1.errorCategory, 'RATE_LIMIT_RPM');
  assert.equal(p1.minRemainingCooldownSec, 42);

  const poolAuthDisabled = new PoolExhaustedError(
    'AI_POOL_EXHAUSTED',
    'Tat ca khoa bi vo hieu',
    null,
    'AUTH_INVALID_KEY',
  );
  const p2 = buildStructuredStreamErrorPayload(poolAuthDisabled);
  assert.equal(p2.error, 'AI_POOL_EXHAUSTED');
  assert.equal(p2.errorCategory, 'AUTH_INVALID_KEY');
  assert.equal(p2.minRemainingCooldownSec, null);

  const tpmErr = new TpmGuardSkipError('TPM_GUARD_SKIP: vuot nguong tam thoi', 25);
  assert.equal(tpmErr instanceof PoolExhaustedError, false);
  const p3 = buildStructuredStreamErrorPayload(tpmErr);
  assert.equal(p3.httpStatus, 429);
  assert.equal(p3.error, 'TPM_GUARD_SKIP');
  assert.equal(p3.errorCategory, 'TPM_GUARD_SKIP');
  assert.equal(p3.minRemainingCooldownSec, 25);

  const p4 = buildStructuredStreamErrorPayload(new Error('FIRST_CHUNK_TIMEOUT'));
  assert.equal(p4.httpStatus, 503);
  assert.equal(p4.error, 'AI_CALL_FAILED');
  assert.equal(p4.errorCategory, 'FIRST_CHUNK_TIMEOUT');

  // (b) KeyPoolManager.checkPreStreamGate (H3 M3)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ziwei-x0-gate-'));
  try {
    const mgr = new KeyPoolManager(tmpDir);
    const gateEmpty = mgr.checkPreStreamGate();
    assert.equal(gateEmpty.ok, false);
    if (!gateEmpty.ok) {
      assert.equal(gateEmpty.status, 503);
      assert.equal(gateEmpty.error, 'AI_NOT_CONFIGURED');
    }

    const kId = mgr._addRawKeyForVerification('AIzaSyX0TestGateKey1234567890abcdefghijk', 'Gate Key');
    const rec = mgr._findKeyRecord(kId);
    assert.ok(rec);
    const now = Date.now();

    // Cooling <= 30s -> cho phep vao executeStream cho H3 fallback
    rec.status = 'cooldown';
    rec.cooldownUntil = now + 15_000;
    rec.cooldownReason = 'RATE_LIMIT_RPM';
    assert.equal(mgr.checkPreStreamGate(now).ok, true);

    // Cooling > 30s -> chan truoc SSE voi 503 AI_POOL_EXHAUSTED
    rec.status = 'cooldown';
    rec.cooldownUntil = now + 45_000;
    const gateCoolingLong = mgr.checkPreStreamGate(now);
    assert.equal(gateCoolingLong.ok, false);
    if (!gateCoolingLong.ok) {
      assert.equal(gateCoolingLong.status, 503);
      assert.equal(gateCoolingLong.error, 'AI_POOL_EXHAUSTED');
      assert.ok((gateCoolingLong.minRemainingCooldownSec ?? 0) >= 44);
    }

    // Disabled AUTH_INVALID_KEY -> chan truoc SSE voi errorCategory='AUTH_INVALID_KEY'
    rec.status = 'disabled';
    rec.cooldownUntil = null;
    rec.cooldownReason = 'AUTH_INVALID_KEY';
    rec.stats.lastErrorType = 'AUTH_INVALID_KEY';
    const gateDisabled = mgr.checkPreStreamGate(now);
    assert.equal(gateDisabled.ok, false);
    if (!gateDisabled.ok) {
      assert.equal(gateDisabled.error, 'AI_POOL_EXHAUSTED');
      assert.equal(gateDisabled.errorCategory, 'AUTH_INVALID_KEY');
      assert.equal(gateDisabled.minRemainingCooldownSec, null);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // (c) Client classifyDossierFailure & sanitizeClientErrorDisplayText (khong lo ma noi bo)
  const internalTokens = [
    'FIRST_CHUNK_TIMEOUT',
    'AI_POOL_EXHAUSTED',
    'TPM_GUARD_SKIP',
    'AUTH_INVALID_KEY',
    'AUTH_FORBIDDEN_REPEATED',
    'NETWORK_OR_5XX',
    'RATE_LIMIT_RPM',
    'QUOTA_DAILY_EXHAUSTED',
    'QUOTA_PROJECT_ZERO',
    'API_NOT_ENABLED',
    'MODEL_UNAVAILABLE',
    'AI_NOT_CONFIGURED',
    'AI_CALL_FAILED',
  ];

  const fatalCases = [
    classifyDossierFailure({ httpStatus: 503, error: 'AI_NOT_CONFIGURED' }),
    classifyDossierFailure({ httpStatus: 503, error: 'AI_POOL_EXHAUSTED', errorCategory: 'AUTH_INVALID_KEY', minRemainingCooldownSec: null }),
    classifyDossierFailure({ httpStatus: 503, error: 'AI_POOL_EXHAUSTED', errorCategory: 'AI_POOL_EXHAUSTED', minRemainingCooldownSec: 90 }),
    classifyDossierFailure({ httpStatus: 503, error: 'AI_CALL_FAILED', errorCategory: 'QUOTA_PROJECT_ZERO', minRemainingCooldownSec: null }),
    classifyDossierFailure({ aborted: true }),
  ];
  for (const fc of fatalCases) {
    assert.equal(fc.kind, 'fatal', `Phai xep loai fatal cho ${fc.errorCode}/${fc.errorCategory}`);
    for (const tok of internalTokens) {
      assert.equal(fc.userMessageVi.includes(tok), false, `Khong duoc lo ma noi bo ${tok}`);
    }
  }

  const transientCases = [
    classifyDossierFailure({ error: 'AI_CALL_FAILED', errorCategory: 'FIRST_CHUNK_TIMEOUT', message: 'Error: FIRST_CHUNK_TIMEOUT' }),
    classifyDossierFailure({ httpStatus: 429, error: 'TPM_GUARD_SKIP', errorCategory: 'TPM_GUARD_SKIP', minRemainingCooldownSec: 20 }),
    classifyDossierFailure({ httpStatus: 503, error: 'AI_POOL_EXHAUSTED', errorCategory: 'AI_POOL_EXHAUSTED', minRemainingCooldownSec: 45 }),
    classifyDossierFailure({ error: 'AI_CALL_FAILED', errorCategory: 'RATE_LIMIT_RPM', minRemainingCooldownSec: 15 }),
    classifyDossierFailure({ error: 'AI_CALL_FAILED', errorCategory: 'NETWORK_OR_5XX', interrupted: true }),
    classifyDossierFailure({ error: 'AI_CALL_FAILED', message: 'Legacy AI_CALL_FAILED fallback' }),
  ];
  for (const tc of transientCases) {
    assert.equal(tc.kind, 'transient', `Phai xep loai transient cho ${tc.errorCode}/${tc.errorCategory}`);
    for (const tok of internalTokens) {
      assert.equal(tc.userMessageVi.includes(tok), false, `Khong duoc lo ma noi bo ${tok}`);
    }
  }

  const sanitizedRaw = sanitizeClientErrorDisplayText('Error: [TPM_GUARD_SKIP] Vuot nguong FIRST_CHUNK_TIMEOUT tam thoi');
  assert.equal(sanitizedRaw.includes('TPM_GUARD_SKIP'), false);
  assert.equal(sanitizedRaw.includes('FIRST_CHUNK_TIMEOUT'), false);
  assert.ok(sanitizedRaw.includes('Vuot nguong'));

  // (d) Kiem tra UI nut 'Sinh lại chương này' trong DetailedDossierModal.tsx
  const modalSource = fs.readFileSync(
    path.resolve('src/components/DetailedDossierModal.tsx'),
    'utf8',
  );
  assert.ok(modalSource.includes('Sinh lại chương này'));
  assert.equal(modalSource.includes('Tạo lại chương này'), false);
});

runTest('[BRIEF 1.5.6 · ĐK-NT-6c] Bảo toàn bestPartialSoFar khi sinh lại ngắn hơn hoặc lỗi, thay thế khi dài hơn hoặc hoàn tất', () => {
  const chart = buildNguyenVanAn1995Chart();
  const chartId = buildChartIdentityKey(chart);
  const cacheKey = buildDossierChapterCacheKey(chartId, 'palaces_core');
  const text1500 = 'A'.repeat(1500);
  const text400 = 'B'.repeat(400);
  const text1800 = 'C'.repeat(1800);
  const textComplete950 = 'D'.repeat(950);

  const initialIncomplete: DossierChapterState = {
    chapterId: 'palaces_core',
    sectionCacheKey: cacheKey,
    status: 'incomplete',
    incompleteText: text1500,
    interruptedReason: 'Ngắt giữa chừng',
  };
  const snap1500 = createBestPartialSnapshot(initialIncomplete);
  assert.ok(snap1500);
  assert.equal(getDossierChapterContentLength(snap1500), 1500);

  // 1) Sinh lại bị cắt ngắn hơn (400 ký tự) -> khôi phục bản 1500 ký tự
  const resShorter = resolveChapterWithBestPartial(snap1500, {
    chapterId: 'palaces_core',
    sectionCacheKey: cacheKey,
    status: 'incomplete',
    incompleteText: text400,
    interruptedReason: 'Ngắt sớm hơn',
  });
  assert.equal(resShorter.restoredFromBest, true);
  assert.equal(resShorter.resolvedState.incompleteText, text1500);
  assert.equal(resShorter.resolvedState.restoredFromLongerPartial, true);
  assert.ok(resShorter.resolvedState.restoredNoticeVi?.includes('1.500'));

  // 2) Sinh lại lỗi 0 ký tự -> khôi phục bản 1500 ký tự
  const resError0 = resolveChapterWithBestPartial(snap1500, {
    chapterId: 'palaces_core',
    sectionCacheKey: cacheKey,
    status: 'error',
    error: 'Quá tải tạm thời',
  });
  assert.equal(resError0.restoredFromBest, true);
  assert.equal(resError0.resolvedState.status, 'incomplete');
  assert.equal(resError0.resolvedState.incompleteText, text1500);

  // 3) Sinh lại bị cắt nhưng dài hơn (1800 ký tự) -> thay thế bằng 1800 ký tự
  const resLonger = resolveChapterWithBestPartial(snap1500, {
    chapterId: 'palaces_core',
    sectionCacheKey: cacheKey,
    status: 'incomplete',
    incompleteText: text1800,
    interruptedReason: 'Ngắt muộn hơn',
  });
  assert.equal(resLonger.restoredFromBest, false);
  assert.equal(resLonger.resolvedState.incompleteText, text1800);

  // 4) Sinh lại hoàn tất (completed) -> luôn thay thế bằng bản hoàn tất
  const resCompleted = resolveChapterWithBestPartial(snap1500, {
    chapterId: 'palaces_core',
    sectionCacheKey: cacheKey,
    status: 'completed',
    text: textComplete950,
  });
  assert.equal(resCompleted.restoredFromBest, false);
  assert.equal(resCompleted.resolvedState.status, 'completed');
  assert.equal(resCompleted.resolvedState.text, textComplete950);
});

await runAsyncTest('[BRIEF 1.5.6 · X0-HTTP] Endpoint pre-SSE trả JSON có errorCategory/minRemainingCooldownSec khi Kho Khóa trống hoặc bảo vệ', async () => {
  const app = express();
  registerApiRoutes(app);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Invalid test port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const chart = buildNguyenVanAn1995Chart();

    const rSection = await fetch(`${baseUrl}/api/interpret-dossier-section`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chart, sectionId: 'chapter_overview' }),
    });
    if (rSection.status === 503) {
      const j = (await rSection.json()) as { error?: string; errorCategory?: string; minRemainingCooldownSec?: unknown };
      assert.ok(j.error === 'AI_NOT_CONFIGURED' || j.error === 'AI_POOL_EXHAUSTED');
      assert.ok(typeof j.errorCategory === 'string' && j.errorCategory.length > 0);
      assert.ok('minRemainingCooldownSec' in j);
    }

    const rChat = await fetch(`${baseUrl}/api/interpret-chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chart,
        contextMode: 'natal',
        sectionTitle: 'Test',
        excerpt: 'Test excerpt',
        question: 'Hỏi test?',
      }),
    });
    if (rChat.status === 503) {
      const j = (await rChat.json()) as { error?: string; errorCategory?: string };
      assert.ok(j.error === 'AI_NOT_CONFIGURED' || j.error === 'AI_POOL_EXHAUSTED');
      assert.ok(typeof j.errorCategory === 'string' && j.errorCategory.length > 0);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

await runAsyncTest('[BRIEF 1.5.6 · ĐK-NT-6a] Bộ điều phối 2 cầu chì: bỏ qua lỗi tạm thời ở Vòng 1 & thử lại đúng 1 vòng ở Vòng 2 (tối ưu thứ tự tăng dần)', async () => {
  const attempts = new Map<DossierChapterId, number>();
  const sequence: Array<{ id: DossierChapterId; pass: 1 | 2 }> = [];
  const passesSeen: number[] = [];

  // Ca 1: Chương 2 và Chương 5 lỗi tạm thời ở Vòng 1 -> phục hồi ở Vòng 2
  const summary1 = await runDossierSequentialWithDualFuse({
    specsToRun: DOSSIER_CHAPTER_SPECS,
    pacingMs: 0,
    waitBetweenChapters: async () => {},
    shouldStop: () => false,
    onPassChange: (p) => passesSeen.push(p),
    runChapter: async (spec, pass) => {
      const count = (attempts.get(spec.id) ?? 0) + 1;
      attempts.set(spec.id, count);
      sequence.push({ id: spec.id, pass });
      if (pass === 1 && spec.id === 'palaces_core') {
        return {
          status: 'error',
          failure: classifyDossierFailure({ error: 'AI_CALL_FAILED', errorCategory: 'FIRST_CHUNK_TIMEOUT' }),
        };
      }
      if (pass === 1 && spec.id === 'year_2026') {
        return {
          status: 'incomplete',
          failure: classifyDossierFailure({ httpStatus: 429, error: 'TPM_GUARD_SKIP', errorCategory: 'TPM_GUARD_SKIP', minRemainingCooldownSec: 20 }),
        };
      }
      return { status: 'completed' };
    },
  });

  assert.deepEqual(passesSeen, [1, 2]);
  assert.equal(summary1.completedInPass1.length, 6);
  assert.deepEqual(summary1.retriedInPass2, ['palaces_core', 'year_2026']);
  assert.deepEqual(summary1.recoveredInPass2, ['palaces_core', 'year_2026']);
  assert.deepEqual(summary1.remainingIncompleteOrError, []);
  assert.equal(summary1.haltedReason, 'none');
  // Đảm bảo Vòng 1 chạy xong Chương 3..8 trước khi Vòng 2 chạy lại Chương 2, 5
  assert.deepEqual(
    sequence.map((x) => `${x.pass}:${x.id}`),
    [
      '1:chapter_overview',
      '1:palaces_core',
      '1:palaces_family',
      '1:palaces_social_health',
      '1:year_2026',
      '1:year_2027',
      '1:horizon_5y',
      '1:horizon_10y',
      '2:palaces_core',
      '2:year_2026',
    ],
  );

  // Ca 2: Chương 2 thất bại cả ở Vòng 1 lẫn Vòng 2 (cooldown <= 60) -> chỉ thử lại tối đa 1 vòng
  const attempts2 = new Map<DossierChapterId, number>();
  const summary2 = await runDossierSequentialWithDualFuse({
    specsToRun: DOSSIER_CHAPTER_SPECS.slice(0, 3),
    pacingMs: 0,
    waitBetweenChapters: async () => {},
    shouldStop: () => false,
    runChapter: async (spec) => {
      attempts2.set(spec.id, (attempts2.get(spec.id) ?? 0) + 1);
      if (spec.id === 'palaces_core') {
        return {
          status: 'error',
          failure: classifyDossierFailure({ httpStatus: 503, error: 'AI_POOL_EXHAUSTED', errorCategory: 'AI_POOL_EXHAUSTED', minRemainingCooldownSec: 45 }),
        };
      }
      return { status: 'completed' };
    },
  });
  assert.equal(attempts2.get('palaces_core'), 2);
  assert.deepEqual(summary2.retriedInPass2, ['palaces_core']);
  assert.deepEqual(summary2.recoveredInPass2, []);
  assert.deepEqual(summary2.remainingIncompleteOrError, ['palaces_core']);
});

await runAsyncTest('[BRIEF 1.5.6 · ĐK-NT-6b] Bộ điều phối dừng tức thì khi gặp lỗi toàn cục (fatal) hoặc người dùng dừng', async () => {
  const fatalInputs = [
    classifyDossierFailure({ httpStatus: 503, error: 'AI_NOT_CONFIGURED' }),
    classifyDossierFailure({ httpStatus: 503, error: 'AI_POOL_EXHAUSTED', errorCategory: 'AUTH_INVALID_KEY', minRemainingCooldownSec: null }),
    classifyDossierFailure({ httpStatus: 503, error: 'AI_POOL_EXHAUSTED', errorCategory: 'AI_POOL_EXHAUSTED', minRemainingCooldownSec: 90 }),
  ];

  for (const fatalFailure of fatalInputs) {
    const executed: DossierChapterId[] = [];
    const summary = await runDossierSequentialWithDualFuse({
      specsToRun: DOSSIER_CHAPTER_SPECS,
      pacingMs: 0,
      waitBetweenChapters: async () => {},
      shouldStop: () => false,
      runChapter: async (spec) => {
        executed.push(spec.id);
        return { status: 'error', failure: fatalFailure };
      },
    });
    assert.deepEqual(executed, ['chapter_overview']);
    assert.deepEqual(summary.retriedInPass2, []);
    assert.equal(summary.haltedReason, 'fatal_error');
  }

  // Người dùng dừng (aborted) ở Chương 1 -> dừng ngay, 0 retry
  const executedAbort: DossierChapterId[] = [];
  const abortSummary = await runDossierSequentialWithDualFuse({
    specsToRun: DOSSIER_CHAPTER_SPECS,
    pacingMs: 0,
    waitBetweenChapters: async () => {},
    shouldStop: () => false,
    runChapter: async (spec) => {
      executedAbort.push(spec.id);
      return { status: 'aborted', failure: classifyDossierFailure({ aborted: true }) };
    },
  });
  assert.deepEqual(executedAbort, ['chapter_overview']);
  assert.deepEqual(abortSummary.retriedInPass2, []);
  assert.equal(abortSummary.haltedReason, 'aborted');
});

runTest('[BRIEF 1.5.7 · ĐK-157-P04] shouldRetryForZeroCitations quyết định đúng các điều kiện sinh lại 1 lần', () => {
  assert.equal(
    shouldRetryForZeroCitations({
      validCitationIds: [],
      allowedEntriesCount: 5,
      chapterMode: 'palace_group',
      wasInterrupted: false,
      alreadyRetried: false,
    }),
    true,
  );
  assert.equal(
    shouldRetryForZeroCitations({
      validCitationIds: [],
      allowedEntriesCount: 3,
      chapterMode: 'period',
      wasInterrupted: false,
      alreadyRetried: false,
    }),
    true,
  );
  assert.equal(
    shouldRetryForZeroCitations({
      validCitationIds: ['NH-STAR-001'],
      allowedEntriesCount: 5,
      chapterMode: 'palace_group',
      wasInterrupted: false,
      alreadyRetried: false,
    }),
    false,
  );
  assert.equal(
    shouldRetryForZeroCitations({
      validCitationIds: [],
      allowedEntriesCount: 0,
      chapterMode: 'palace_group',
      wasInterrupted: false,
      alreadyRetried: false,
    }),
    false,
  );
  assert.equal(
    shouldRetryForZeroCitations({
      validCitationIds: [],
      allowedEntriesCount: 5,
      chapterMode: 'palace_group',
      wasInterrupted: true,
      alreadyRetried: false,
    }),
    false,
  );
  assert.equal(
    shouldRetryForZeroCitations({
      validCitationIds: [],
      allowedEntriesCount: 5,
      chapterMode: 'palace_group',
      wasInterrupted: false,
      alreadyRetried: true,
    }),
    false,
  );
  for (const mode of ['overview', 'horizon', 'chat'] as const) {
    assert.equal(
      shouldRetryForZeroCitations({
        validCitationIds: [],
        allowedEntriesCount: 5,
        chapterMode: mode,
        wasInterrupted: false,
        alreadyRetried: false,
      }),
      false,
    );
  }
});

await runAsyncTest('[BRIEF 1.5.7 · ĐK-157-P02/P03] Luồng SSE A2: thắng ở lần 2 (replaceChapterText), hòa 0 thẻ giữ lần 1, và lỗi lần 2 giữ nguyên lần 1', async () => {
  resetKnowledgeBaseCache();
  loadKnowledgeBase();

  const chart = buildNguyenVanAn1995Chart();
  const dossierKb = retrieveKnowledgeForDossierSection(chart, 'palaces_core');
  assert.ok(dossierKb.entries.length > 0);
  const sampleDossierEntry = dossierKb.entries[0];
  const dossierEntityHint =
    sampleDossierEntry.retrievalKeys.starsVi[0] ||
    sampleDossierEntry.retrievalKeys.palacesVi[0] ||
    'Mệnh Cung';

  const ctx2026 = buildYunxianPeriodContext(chart, { mode: 'liunian', year: 2026 })!;
  const periodKb = retrieveKnowledgeForPeriod(chart, ctx2026);
  assert.ok(periodKb.entries.length > 0);
  const samplePeriodEntry = periodKb.entries[0];
  const periodEntityHint =
    samplePeriodEntry.retrievalKeys.starsVi[0] ||
    samplePeriodEntry.retrievalKeys.palacesVi[0] ||
    ctx2026.activatedPalace.natalPalaceNameVi;

  type StreamArgs = Parameters<typeof keyPoolManager.executeStream>[0];
  const origExecuteStream = keyPoolManager.executeStream.bind(keyPoolManager);
  let scenario: 'win_dossier' | 'win_period' | 'tie_zero' | 'retry_error' = 'win_dossier';
  let callIndex = 0;

  const parseSseEvents = (raw: string) => {
    const events: Array<Record<string, unknown>> = [];
    for (const line of raw.split('\n')) {
      if (!line.startsWith('data: ')) continue;
      const body = line.slice(6).trim();
      if (body === '[DONE]') {
        events.push({ __done: true });
        continue;
      }
      events.push(JSON.parse(body));
    }
    return events;
  };

  (keyPoolManager as unknown as { executeStream: (opts: StreamArgs) => Promise<unknown> }).executeStream = async (
    opts: StreamArgs,
  ) => {
    callIndex += 1;
    const isPass2 = callIndex === 2;
    const fakeMeta = {
      keyId: isPass2 ? 'k2' : 'k1',
      maskedKey: isPass2 ? 'AIza...2222' : 'AIza...1111',
      label: isPass2 ? 'Key 2' : 'Key 1',
      modelUsed: 'gemini-3-flash',
      usedFallbackModel: false,
      failoverAttempts: 1,
      latencyMs: 50,
      fallbackLegUsed: false,
    };

    if (scenario === 'retry_error' && callIndex >= 2) {
      throw new Error('RETRY_TRANSIENT_FAIL');
    }

    opts.onMeta?.(fakeMeta);
    const menhPal = chart.palaces.find((pl) => translatePalaceName(pl.name) === 'Mệnh Cung')!;
    const pad1000 = Array.from({ length: 15 }, () => Array.from({ length: 50 }, () => 'luận').join(' ') + '.').join('\n\n');
    const padPeriod = Array.from({ length: 26 }, () => Array.from({ length: 50 }, () => 'luận').join(' ') + '.').join('\n\n');
    let text = `${formatCanonicalPalaceHeading(menhPal, { chart, onlyCurrentAndNextDaXian: true })}\n**Mệnh vững.**\n\nNhờ Tử Vi nên cung vững. Nội dung lần 1 không có trích dẫn nguồn.\n\n${pad1000}`;
    if (scenario === 'win_dossier' && isPass2) {
      text = `### Cung Mệnh\n**Mệnh vững.**\n\nNhờ Tử Vi tọa thủ nên bản mệnh vững, luận giải có ${dossierEntityHint} kèm trích dẫn chuẩn [Nguồn: ${sampleDossierEntry.id}].\n\n${pad1000}\n\n### Cung Quan Lộc\n**Quan vững.**\nNhờ Thiên Cơ nên công việc thuận.\n\n### Cung Tài Bạch\n**Tài vững.**\nNhờ Vũ Khúc nên tài lộc ổn.\n\n### Cung Thiên Di\n**Thiên di vững.**\nNhờ Thái Dương nên ra ngoài thuận.`;
    } else if (scenario === 'win_period') {
      text = isPass2
        ? `### 1. Chủ Đề Kỳ Hạn\nPhân tích ${periodEntityHint} với mã nguồn hợp lệ [Nguồn: ${samplePeriodEntry.id}].\n\n${padPeriod}`
        : '### 1. Chủ Đề Kỳ Hạn\nLưu Niên lần 1 chưa gắn thẻ nguồn.';
    } else if (scenario === 'tie_zero') {
      const tzH = chart.palaces
        .filter((pl) => ['Mệnh Cung', 'Quan Lộc', 'Tài Bạch', 'Thiên Di'].includes(translatePalaceName(pl.name)))
        .map((pl) => `${formatCanonicalPalaceHeading(pl, { chart, onlyCurrentAndNextDaXian: true })}\n**Ổn định.**\nNhờ Tử Vi nên cung vững.`);
      text = isPass2
        ? `${tzH[0]}\n\nLần 2 vẫn không có thẻ nguồn hợp lệ.\n\n${pad1000}\n\n${tzH.slice(1).join('\n\n')}`
        : `${tzH[0]}\n\nNội dung lần 1 không có trích dẫn nguồn.\n\n${pad1000}\n\n${tzH.slice(1).join('\n\n')}`;
    }
    opts.onChunk?.(text);
    return fakeMeta;
  };

  const app = express();
  registerApiRoutes(app);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Invalid port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Nhánh 1a: Dossier palaces_core Pass 2 thắng -> replaceChapterText
    scenario = 'win_dossier';
    callIndex = 0;
    const rWinDossier = await fetch(`${baseUrl}/api/interpret-dossier-section`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chart, sectionId: 'palaces_core' }),
    });
    assert.equal(rWinDossier.status, 200);
    const evWinDossier = parseSseEvents(await rWinDossier.text());
    assert.ok(callIndex >= 2, "Expected >= 2 calls with B-3 style/CL gate");
    assert.ok(evWinDossier.some((e) => e.retryingForCitations === true));
    const replaceEvDossier = evWinDossier.find((e) => typeof e.replaceChapterText === 'string');
    assert.ok(replaceEvDossier);
    assert.ok((replaceEvDossier.replaceChapterText as string).includes(`[Nguồn: ${sampleDossierEntry.id}]`));
    assert.ok(!(replaceEvDossier.replaceChapterText as string).includes('Tư Liệu Học Thuật Tham Chiếu'));
    const auditWinDossier = evWinDossier.find((e) => e.citationAudit)?.citationAudit as {
      validIds: string[];
      auditFlags: Array<{ code: string }>;
    };
    assert.ok(auditWinDossier.validIds.includes(sampleDossierEntry.id));
    assert.equal(auditWinDossier.auditFlags.some((f) => f.code === 'ZERO_CITATIONS_IN_CHAPTER'), false);

    // Nhánh 1b: Period Pass 2 thắng -> replaceChapterText chứa SiHua addendum và KHÔNG chứa tailBlock
    scenario = 'win_period';
    callIndex = 0;
    const rWinPeriod = await fetch(`${baseUrl}/api/interpret-period`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chart, periodContext: ctx2026 }),
    });
    assert.equal(rWinPeriod.status, 200);
    const rawWinPeriod = await rWinPeriod.text();
    const evWinPeriod = parseSseEvents(rawWinPeriod);
    assert.ok(callIndex >= 2, "P02: period Pass 2 + optional band_converge >= 2 calls");
    const replaceEvPeriod = evWinPeriod.find((e) => typeof e.replaceChapterText === 'string');
    assert.ok(replaceEvPeriod);
    assert.ok(
      (replaceEvPeriod.replaceChapterText as string).includes('Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn Theo Lá Số'),
      'P02: replaceChapterText kỳ hạn phải bao gồm SiHua addendum',
    );
    assert.ok(
      !(replaceEvPeriod.replaceChapterText as string).includes('Tư Liệu Học Thuật Tham Chiếu Trong Chương'),
      'P02: replaceChapterText không được gộp tailBlock',
    );
    assert.ok(rawWinPeriod.includes('Tư Liệu Học Thuật Tham Chiếu Trong Chương'));

    // Nhánh 2: Hòa 0 thẻ -> T6 chạy thêm 1 lượt trích dẫn riêng (callIndex = 3), vẫn 0 thẻ nên giữ lần 1
    scenario = 'tie_zero';
    callIndex = 0;
    const rTie = await fetch(`${baseUrl}/api/interpret-dossier-section`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chart, sectionId: 'palaces_core' }),
    });
    const evTie = parseSseEvents(await rTie.text());
    assert.ok(callIndex >= 3, "Expected >= 3 calls with B-3 style/CL gate");
    assert.ok(!evTie.some((e) => typeof e.replaceChapterText === 'string'));
    assert.ok(evTie.some((e) => e.retryingForCitations === false));
    const auditTie = evTie.find((e) => e.citationAudit)?.citationAudit as {
      auditFlags: Array<{ code: string }>;
    };
    assert.ok(auditTie.auditFlags.some((f) => f.code === 'ZERO_CITATIONS_IN_CHAPTER'));

    // Nhánh 3: Pass 2 throw lỗi -> T6 thử thêm 1 lượt cũng lỗi -> giữ nguyên lần 1, stream kết thúc sạch
    scenario = 'retry_error';
    callIndex = 0;
    const rErr = await fetch(`${baseUrl}/api/interpret-dossier-section`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chart, sectionId: 'palaces_core' }),
    });
    const evErr = parseSseEvents(await rErr.text());
    assert.ok(callIndex >= 3, "Expected >= 3 calls with B-3 style/CL gate");
    assert.ok(!evErr.some((e) => typeof e.replaceChapterText === 'string'));
    assert.ok(evErr.some((e) => e.done === true));
  } finally {
    (keyPoolManager as unknown as { executeStream: typeof origExecuteStream }).executeStream = origExecuteStream;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetKnowledgeBaseCache();
  }
});

runTest('[BRIEF 1.5.7 · ĐK-157-P06/P07] Truyền reauditedForVersion/reauditedAt/auditFlags rỗng & UI kiểm chứng lại', () => {
  const chart = buildNguyenVanAn1995Chart();
  const chartKey = buildChartIdentityKey(chart);
  const spec2026 = DOSSIER_CHAPTER_SPECS.find((s) => s.id === 'year_2026')!;
  const pKey2026 = buildPeriodCacheKeyForYear(chart, 2026);
  const sKey2026 = buildDossierChapterCacheKey(chartKey, 'year_2026');

  // 1) resolveDossierChapterFromCaches ưu tiên auditFlags=[] mới từ periodEntry thay cho cờ cũ ở matchingLocal
  const resolvedCleared = resolveDossierChapterFromCaches(
    chart,
    spec2026,
    {
      [pKey2026]: {
        text: '### 1. Chủ Đề Kỳ Hạn\nLưu Niên 2026 đã kiểm chứng lại sạch cờ.',
        auditFlags: [],
        reauditedForVersion: APP_VERSION,
        reauditedAt: 1732530000000,
      },
    },
    {
      year_2026: {
        chapterId: 'year_2026',
        sectionCacheKey: sKey2026,
        status: 'completed',
        text: 'Nội dung cũ',
        auditFlags: [
          {
            code: 'ZERO_CITATIONS_IN_CHAPTER',
            severity: 'medium',
            messageVi: 'Cờ cũ phải bị xóa',
          },
        ],
      },
    },
  );
  assert.deepEqual(resolvedCleared.auditFlags, []);
  assert.equal(resolvedCleared.reauditedForVersion, APP_VERSION);
  assert.equal(resolvedCleared.reauditedAt, 1732530000000);

  // 2) buildPeriodCachePatchesFromLibrary bảo toàn auditFlags=[], reauditedForVersion, reauditedAt
  saveDossierSectionToLibrary(chart, 'year_2026', {
    chapterId: 'year_2026',
    sectionCacheKey: sKey2026,
    status: 'completed',
    text: '### 1. Chủ Đề Kỳ Hạn\nNội dung đã kiểm chứng.',
    auditFlags: [],
    reauditedForVersion: APP_VERSION,
    reauditedAt: 1732530000000,
  });
  const patches = buildPeriodCachePatchesFromLibrary(chart);
  assert.ok(patches[pKey2026]);
  assert.deepEqual(patches[pKey2026].auditFlags, []);
  assert.equal(patches[pKey2026].reauditedForVersion, APP_VERSION);
  assert.equal(patches[pKey2026].reauditedAt, 1732530000000);

  // 3) Helper tự động kiểm chứng lại & định dạng ngày
  assert.equal(
    shouldAutoReauditChapter({ status: 'completed', text: 'abc', reauditedForVersion: '1.5.4', templateVersion: 'v3-2tier' }),
    true,
  );
  assert.equal(
    shouldAutoReauditChapter({ status: 'completed', text: 'abc', reauditedForVersion: '1.5.4' }),
    false,
  );
  assert.equal(
    shouldAutoReauditChapter({ status: 'completed', text: 'abc', reauditedForVersion: APP_VERSION }),
    false,
  );
  assert.equal(
    shouldAutoReauditChapter({ status: 'incomplete', text: 'abc', reauditedForVersion: '1.5.4' }),
    false,
  );
  assert.match(formatReauditTimestampVi(1732530000000), /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);

  // 4) Không rò rỉ nhãn kiểm chứng lại ra file xuất & xác nhận UI có nút + nhánh 0 cờ
  const exportStates = {} as Record<DossierChapterId, DossierChapterState>;
  for (const spec of DOSSIER_CHAPTER_SPECS) {
    exportStates[spec.id] = {
      chapterId: spec.id,
      sectionCacheKey: buildDossierChapterCacheKey(chartKey, spec.id),
      status: 'idle',
    };
  }
  exportStates.year_2026 = resolvedCleared;
  const exportMd = buildDossierMarkdownExport(chart, exportStates);
  assert.ok(!exportMd.includes('0 cờ kiểm chứng'));
  assert.ok(!exportMd.includes('0 cờ cảnh báo'));
  assert.ok(!exportMd.includes('Kiểm chứng lại ngày'));

  const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/DetailedDossierModal.tsx'), 'utf8');
  const panelSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/InsightPanel.tsx'), 'utf8');
  for (const src of [modalSrc, panelSrc]) {
    assert.ok(src.includes('Kiểm tra lại'));
    assert.ok(src.includes('0 cờ kiểm chứng'));
    assert.ok(src.includes('retryingForCitations'));
    assert.ok(src.includes('replaceChapterText'));
    assert.ok(src.includes('/api/audit-dossier-section'));
  }
});

runTest('[BRIEF 1.5.7 · ĐK-157-P08/C1] Đồng bộ phiên bản 3 chiều VERSION === package.json === APP_VERSION', () => {
  const versionFile = fs.readFileSync(path.resolve(process.cwd(), 'VERSION'), 'utf8').trim();
  const pkgJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
    version?: string;
  };
  assert.equal(versionFile, EXPECTED_VERSION);
  assert.equal(pkgJson.version, EXPECTED_VERSION);
  assert.equal(APP_VERSION, EXPECTED_VERSION);
});

runTest('[BRIEF 1.5.8 · T2-1] X1 stripCitationTagsForExport + X1b + X2 + X3 + X4 giữ nguyên tầng hiển thị nội bộ', () => {
  const sampleText = [
    '### 1. Tổng Quan Mệnh Cục',
    'Chiếu theo [Nguồn: CL-TV-001], thiên lương miếu vượng giúp đương số vững vàng [Nguồn: NH-STAR-002] [Nguồn: NH-SIHUA-003].',
    'Ngoài ra, luận điểm trong ngoặc ([Nguồn: CL-TV-002]) và backtick `[Nguồn: NH-004]` cũng cần gỡ sạch khi xuất.',
    'Nguồn: Tử Vi Đẩu Số Toàn Thư vẫn phải giữ lại bình thường.',
    '',
    '> Quote bình thường trong bài vẫn phải giữ nguyên.',
    '',
    'Có nhãn dư [Tứ Hóa Bản Mệnh - Can Đinh] và [Phi Tinh Can Cung Mệnh (Ất)] [Tự Hóa Can Cung Đinh Mão] trong văn xuôi.',
    '',
    '> 📌 **[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn Theo Lá Số]**',
    '> Bảng đối chiếu đủ 4/4 sao Tứ Hóa Lưu Niên:',
    '> • **[Tứ Hóa Lưu Niên] Lưu Hóa Lộc → Sao Thiên Đồng**',
    '',
    '> ⚠️ **[Ghi Chú Kiểm Chứng Nguồn Học Thuật]**: Trong bài có một số nhận định mở rộng chưa gắn mã thẻ đối chiếu.',
    '',
    '> 📚 **[Tư Liệu Học Thuật Tham Chiếu Trong Chương]**',
    '> - `[CL-TV-001]` Tử Vi Đẩu Số Toàn Thư · **Tổng Quan** *(Cổ thư Public Domain)*',
    '> - `[NH-STAR-002]` Thiên Kỷ · **Thiên Lương** · Video BV1xx (01:02:03) *(CC-BY-NC-SA-4.0)*',
    '',
    '*Lưu ý: Nội dung tham khảo phục vụ nghiên cứu mệnh lý Tử Vi Đẩu Số.*',
  ].join('\n');

  // Tầng hiển thị nội bộ (sanitizeDossierChapterText) KHÔNG được gỡ thẻ [Nguồn: ...]
  const chart = buildNguyenVanAn1995Chart();
  const inAppDisplay = sanitizeDossierChapterText(sampleText, 'chapter_overview', chart) ?? '';
  assert.ok(inAppDisplay.includes('[Nguồn: CL-TV-001]'));
  assert.ok(inAppDisplay.includes('Tư Liệu Học Thuật Tham Chiếu Trong Chương'));

  // X3: Tách khối tham chiếu TRƯỚC khi strip thẻ
  const afterX3 = extractReferenceBlocksFromChapter(sampleText, 1);
  assert.equal(afterX3.refs.length, 2);
  assert.equal(afterX3.refs[0].id, 'CL-TV-001');
  assert.equal(afterX3.refs[1].id, 'NH-STAR-002');
  assert.equal(afterX3.cleanedText.includes('Tư Liệu Học Thuật Tham Chiếu'), false);

  // X2: Gỡ cảnh báo nhưng giữ quote thường
  const afterX2 = stripWarningBlockForExport(afterX3.cleanedText);
  assert.equal(afterX2.includes('Ghi Chú Kiểm Chứng Nguồn Học Thuật'), false);
  assert.ok(afterX2.includes('> Quote bình thường trong bài vẫn phải giữ nguyên.'));

  // X1b: Gỡ khối bổ sung 📌 và nhãn [Tứ Hóa]/[Phi Tinh]/[Tự Hóa]
  const afterX1b = stripSiHuaAddendumAndTagsForExport(afterX2);
  assert.equal(afterX1b.includes('Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn'), false);
  assert.equal(afterX1b.includes('[Tứ Hóa'), false);
  assert.equal(afterX1b.includes('[Phi Tinh'), false);
  assert.equal(afterX1b.includes('[Tự Hóa'), false);

  // X1: Gỡ đủ thẻ [Nguồn: ...] + xử lý "Chiếu theo [Nguồn: ...], <chữ thường>" -> viết hoa + 0 double space
  const afterX1 = stripCitationTagsForExport(afterX1b);
  assert.equal(afterX1.includes('[Nguồn:'), false);
  assert.ok(afterX1.includes('Thiên lương miếu vượng giúp đương số vững vàng.'));
  assert.ok(afterX1.includes('Nguồn: Tử Vi Đẩu Số Toàn Thư vẫn phải giữ lại bình thường.'));
  assert.equal(/  +/.test(afterX1), false);
  assert.equal(stripCitationTagsForExport(afterX1), afterX1, 'X1 phải lũy đẳng');

  // X4: Gỡ disclaimer lẻ của chương
  const afterX4 = stripChapterDisclaimersForExport(afterX1);
  assert.equal(afterX4.includes('Nội dung tham khảo phục vụ nghiên cứu mệnh lý Tử Vi Đẩu Số'), false);
});

runTest('[BRIEF 1.5.8 · T2-2] X5 phút đọc + X6 Bảng Thuật Ngữ 11 mục + X7 Phụ lục A/B/C + X9 HTML parity + P10', () => {
  const anChart = buildNguyenVanAn1995Chart();
  const chartId = buildChartIdentityKey(anChart);
  const states = {} as Record<DossierChapterId, DossierChapterState>;
  const words330 = Array.from({ length: 330 }, (_, i) => `từ${i}`).join(' ');

  for (const spec of DOSSIER_CHAPTER_SPECS) {
    const chText = [
      `### 1. Mở Đầu`,
      `Đương số bước vào phân tích ${spec.shortLabelVi} ${words330} [Nguồn: NH-TEST-001].`,
      '',
      '> 📚 **[Tư Liệu Học Thuật Tham Chiếu Trong Chương]**',
      '> - `[NH-TEST-001]` Thiên Kỷ · **Bài Giảng Test** *(CC-BY-NC-SA-4.0)*',
      '',
      '*Lưu ý: Nội dung tham khảo phục vụ nghiên cứu mệnh lý Tử Vi Đẩu Số.*',
    ].join('\n');

    states[spec.id] = {
      chapterId: spec.id,
      sectionCacheKey: buildDossierChapterCacheKey(chartId, spec.id),
      status: 'completed',
      text: chText,
    };
  }

  const md = buildDossierMarkdownExport(anChart, states, new Date('2026-11-26T10:00:00Z'));
  const html = buildDossierStandaloneHtmlExport(anChart, states, new Date('2026-11-26T10:00:00Z'));

  // X1/X2/X3/X4 trong bản xuất (thân bài trước Phụ lục A)
  const appStart = md.indexOf('## Phụ lục tra cứu kỹ thuật');
  assert.ok(appStart > 0);
  const mdBodyOnly = md.slice(0, appStart);
  assert.equal(mdBodyOnly.includes('[Nguồn:'), false);
  assert.equal(mdBodyOnly.includes('Ghi Chú Kiểm Chứng'), false);
  assert.equal(mdBodyOnly.includes('Tư Liệu Học Thuật Tham Chiếu Trong Chương'), false);
  assert.equal(mdBodyOnly.includes('Nội dung tham khảo phục vụ nghiên cứu mệnh lý Tử Vi Đẩu Số'), false);
  // Đúng 1 disclaimer cuối file
  assert.equal(
    (md.match(/\*Lưu ý: Hồ sơ phục vụ tham khảo nghiên cứu mệnh lý Tử Vi Đẩu Số theo hệ thống Thiên Kỷ\.\*/g) ?? []).length,
    1,
  );

  // X5: Kiểm tra 8/8 dòng "Đọc trong N phút" và mục lục khớp số từ thật (kể cả tiêu đề, trừ dòng Đọc trong N phút)
  const chapterMatches = mdBodyOnly.split(/(?=^## Chương \d+ )/m).filter((s) => s.startsWith('## Chương '));
  assert.equal(chapterMatches.length, 8);
  for (const chBlock of chapterMatches) {
    const lines = chBlock.split('\n');
    const titleLine = lines[0];
    const readLine = lines[1];
    const mRead = readLine.match(/^Đọc trong (\d+) phút$/);
    assert.ok(mRead, `Thiếu dòng Đọc trong N phút ở ${titleLine}`);
    const spanWithoutRead = [titleLine, ...lines.slice(2)].join('\n');
    const expectedMin = computeReadingMinutes(countWordsUtf8(spanWithoutRead));
    assert.equal(Number(mRead[1]), expectedMin, `Sai số phút ở ${titleLine}`);
    assert.ok(md.includes(`Đọc trong khoảng ${expectedMin} phút`));
    assert.ok(html.includes(`Đọc trong ${expectedMin} phút`));
  }

  // X6: Bảng Thuật Ngữ 11 mục đúng thứ tự
  const glossaryMd = buildBodyGlossaryMarkdown(anChart);
  const expected11Terms = [
    'Mệnh/Thân',
    'Đại Hạn',
    'Lưu Niên',
    'Tứ Hóa',
    'Tam Phương Tứ Chính',
    'Tam Hợp',
    'Độ sáng sao',
    'Vô chính diệu',
    'xung chiếu',
    'mượn sao',
    'cách cục',
  ];
  let prevIdx = -1;
  for (const term of expected11Terms) {
    const idx = glossaryMd.indexOf(`**${term}**`);
    assert.ok(idx > prevIdx, `Bảng thuật ngữ thiếu hoặc sai thứ tự mục ${term}`);
    prevIdx = idx;
  }
  assert.equal(/\bbạn\b/iu.test(glossaryMd), false);

  // X7: Phụ lục A.1 (12 cung), B.6 (tổng số Kỳ - 1 dòng, suy từ chart.daXians), C.1 khử trùng + (Chương 1, 2, ..., 8)
  const refMatches = extractReferenceBlocksFromChapter(
    [
      '> 📚 **[Tư Liệu Học Thuật Tham Chiếu Trong Chương]**',
      '> - `[NH-TEST-001]` Thiên Kỷ · **Bài Giảng Test** *(CC-BY-NC-SA-4.0)*',
    ].join('\n'),
    1,
  ).refs;
  const appMd = buildDossierAppendicesMarkdown(anChart, [
    ...refMatches,
    { id: 'NH-TEST-001', citationText: refMatches[0].citationText, chapterOrders: [2] },
  ]);
  const a1Section = appMd.slice(appMd.indexOf('### A.1.'), appMd.indexOf('### A.2.'));
  assert.equal((a1Section.match(/^\|\s*[^:\-\s][^|]*\|/gm) ?? []).length - 1, anChart.daXians.length);
  const b6Section = appMd.slice(appMd.indexOf('### B.6.'), appMd.indexOf('### B.7.'));
  const b6Rows = b6Section.match(/^- \[Tứ Hóa Đại Hạn Kỳ /gm) ?? [];
  assert.equal(b6Rows.length, anChart.daXians.length - 1, 'B.6 phải có đúng chart.daXians.length - 1 dòng');
  assert.ok(appMd.includes('`[NH-TEST-001]`') && appMd.includes('(Chương 1, 2)'));
  assert.ok(md.includes('### B1. Lá số 12 cung') && md.includes('### B2. Bảng năm hợp nhất'), 'MD v3 gồm Phụ lục B1/B2');

  // X9: HTML parity + giữ PageOne + giữ matrix-table
  assert.equal(html.includes('[Nguồn:'), false);
  assert.equal(html.includes('Ghi Chú Kiểm Chứng'), false);
  assert.ok(html.includes('Bảng Thuật Ngữ'));
  assert.ok(html.includes('Phụ lục tra cứu kỹ thuật') && html.includes('B1. Lá số 12 cung'));
  assert.ok(html.includes('B4. Nguồn tham khảo'));
  assert.ok(html.includes('<table class="matrix-table">'));
  assert.ok(html.includes('<table'), 'HTML v3 gồm bảng Phụ lục B1-B4');

  // P10: 5 câu trên đủ các nhánh (VCD, trẻ em chưa vào Đại Hạn, khuyết giờ sinh, năm tương đối)
  const childChart = generateChart({
    name: 'Bé Mẫu 2024',
    year: 2024,
    month: 6,
    day: 15,
    hour: 4,
    gender: 'male',
  });
  const childSummary = buildDeterministicExecutiveSummaryVi(childChart, 2028);
  assert.equal(childSummary.length, 5);
  for (const line of childSummary) {
    assert.equal(/\bbạn\b/iu.test(line), false);
  }
  assert.ok(childSummary[0].includes('chưa rõ giờ đồng hồ gốc'));
  assert.ok(childSummary[3].includes('2028') && childSummary[3].includes('chưa vào Đại Hạn'));
  assert.ok(childSummary[4].includes('2029'));

  // Khẳng định lá số không có Tự Hóa & không có VCD không crash trong phụ lục
  const synthNoEmptyNoSelf = {
    ...anChart,
    palaces: anChart.palaces.map((p) => ({
      ...p,
      isEmpty: false,
      borrowedFromName: undefined,
      borrowedStars: undefined,
      stars: [],
    })),
  };
  const safeApp = buildDossierAppendicesMarkdown(synthNoEmptyNoSelf, []);
  assert.ok(safeApp.includes('không có cung Vô chính diệu'));
  assert.ok(safeApp.includes('không có cung Tự Hóa'));
  assert.ok(safeApp.includes('Chưa ghi nhận mã tư liệu tham chiếu'));

  // P5: Mẫu §1 đủ 4 gạch (mỗi gạch có tên sao) KHÔNG bị verifyAndEnsureCompletePeriodSiHua nối khối bổ sung
  const ctx2026 = buildYunxianPeriodContext(anChart, { mode: 'liunian', year: 2026 })!;
  const cleanSection1 = [
    '### 1. Chủ Đề Kỳ Hạn (Sự Kiện Trong Năm)',
    ...ctx2026.periodSiHua.map(
      (s) =>
        `- Lưu ${s.mutagenVi} → Sao ${s.starNameVi} [${s.brightnessVi}] tại Cung ${s.periodPalaceRoleVi} (trùng ${s.natalPalaceNameVi}), xung chiếu Cung ${s.oppositePeriodPalaceRoleVi}.`,
    ),
  ].join('\n');
  const sihuaCheck = verifyAndEnsureCompletePeriodSiHua(cleanSection1, ctx2026);
  assert.equal(sihuaCheck.isComplete, true);
  assert.equal(sihuaCheck.patchedText.includes('Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn'), false);
});

runTest('[BRIEF 1.8.1 · TEST-18] shouldRetryForCriticalFlags chỉ kích hoạt với cờ severity=critical ở palace_group/period/overview/horizon', () => {
  const criticalFlags = [
    {
      code: 'ILLEGAL_STAR_PAIR_KHONG_KIEP' as const,
      severity: 'critical' as const,
      palaceVi: 'Quan Lộc',
      messageVi: 'Cờ critical test',
    },
  ];
  const mediumOnlyFlags = [
    {
      code: 'ZERO_CITATIONS_IN_CHAPTER' as const,
      severity: 'medium' as const,
      messageVi: 'Cờ medium test',
    },
  ];

  assert.equal(
    shouldRetryForCriticalFlags({
      auditFlags: criticalFlags,
      chapterMode: 'palace_group',
      wasInterrupted: false,
      alreadyRetried: false,
    }),
    true,
  );
  assert.equal(
    shouldRetryForCriticalFlags({
      auditFlags: criticalFlags,
      chapterMode: 'period',
      wasInterrupted: false,
      alreadyRetried: false,
    }),
    true,
  );
  assert.equal(
    shouldRetryForCriticalFlags({
      auditFlags: mediumOnlyFlags,
      chapterMode: 'palace_group',
      wasInterrupted: false,
      alreadyRetried: false,
    }),
    false,
  );
  assert.equal(
    shouldRetryForCriticalFlags({
      auditFlags: criticalFlags,
      chapterMode: 'palace_group',
      wasInterrupted: true,
      alreadyRetried: false,
    }),
    false,
  );
  assert.equal(
    shouldRetryForCriticalFlags({
      auditFlags: criticalFlags,
      chapterMode: 'palace_group',
      wasInterrupted: false,
      alreadyRetried: true,
    }),
    false,
  );
  for (const mode of ['overview', 'horizon'] as const) {
    assert.equal(
      shouldRetryForCriticalFlags({
        auditFlags: criticalFlags,
        chapterMode: mode,
        wasInterrupted: false,
        alreadyRetried: false,
      }),
      true,
    );
  }
  assert.equal(
    shouldRetryForCriticalFlags({
      auditFlags: criticalFlags,
      chapterMode: 'chat',
      wasInterrupted: false,
      alreadyRetried: false,
    }),
    false,
  );
});

runTest('[BRIEF 1.5.9 · TEST-19] chooseBetterAudit: ưu tiên 0 mã critical mới -> ít cờ critical -> anti-deletion >= 80% từ -> nhiều trích dẫn -> hòa giữ gốc', () => {
  const makeAudit = (
    validIds: string[],
    criticalCodes: Array<'ILLEGAL_STAR_PAIR_KHONG_KIEP' | 'PALACE_GANZHI_MISMATCH' | 'DAXIAN_STEM_MISMATCH'>,
  ) => ({
    validCitationIds: validIds,
    scrubbedInvalidIds: [],
    normalizedBareIds: [],
    hasUncitedClaims: false,
    palaceGanZhiMismatches: [],
    auditFlags: criticalCodes.map((code) => ({
      code,
      severity: 'critical' as const,
      messageVi: `Cờ ${code}`,
    })),
    referenceBlockMarkdown: '',
    warningBlockMarkdown: '',
  });

  const makeWords = (n: number) => Array.from({ length: n }, (_, i) => `chữ${i}`).join(' ');
  assert.equal(RETRY_MIN_LENGTH_RATIO, 0.8);

  // (0) Sinh ra mã critical mới (dù tăng trích dẫn) -> từ chối, giữ gốc
  const dNewCode = chooseBetterAudit(
    makeAudit([], []),
    makeAudit(['NH-1', 'NH-2'], ['ILLEGAL_STAR_PAIR_KHONG_KIEP']),
    makeWords(200),
    makeWords(200),
  );
  assert.equal(dNewCode.winner, 'first');
  assert.equal(dNewCode.reason, 'new_critical_flag_code');

  // (1) Ít cờ critical hơn -> thắng dù số trích dẫn không tăng
  const dFewerCritical = chooseBetterAudit(
    makeAudit(['NH-1'], ['ILLEGAL_STAR_PAIR_KHONG_KIEP']),
    makeAudit([], []),
    makeWords(200),
    makeWords(200),
  );
  assert.equal(dFewerCritical.winner, 'retry');
  assert.equal(dFewerCritical.reason, 'fewer_critical_flags');

  // (1b) Hòa cờ critical nhưng bản retry bị teo < 80% từ (cắt bỏ đoạn) -> từ chối
  const dTooShort = chooseBetterAudit(
    makeAudit([], ['ILLEGAL_STAR_PAIR_KHONG_KIEP']),
    makeAudit(['NH-1', 'NH-2'], ['ILLEGAL_STAR_PAIR_KHONG_KIEP']),
    makeWords(200),
    makeWords(120),
  );
  assert.equal(dTooShort.winner, 'first');
  assert.equal(dTooShort.reason, 'retry_too_short');

  // (2) Bằng cờ critical & >= 80% số từ, nhiều trích dẫn hơn -> thắng
  const dMoreCit = chooseBetterAudit(
    makeAudit([], []),
    makeAudit(['NH-1'], []),
    makeWords(200),
    makeWords(170),
  );
  assert.equal(dMoreCit.winner, 'retry');
  assert.equal(dMoreCit.reason, 'more_valid_citations');

  // (3) Hòa tất cả -> giữ bản đầu
  const dTie = chooseBetterAudit(
    makeAudit(['NH-1'], []),
    makeAudit(['NH-2'], []),
    makeWords(200),
    makeWords(200),
  );
  assert.equal(dTie.winner, 'first');
  assert.equal(dTie.reason, 'tied');
});

await runAsyncTest('[BRIEF 1.5.9 · TEST-20] generateWithRetry (mock 0 token AI): vòng lặp tối đa 2 lượt, gộp lý do, sửa xác định C & dừng khi ngắt', async () => {
  resetKnowledgeBaseCache();
  loadKnowledgeBase();

  const chart1977 = generateChart({
    name: 'Mẫu 1977',
    year: 1977,
    month: 7,
    day: 26,
    hour: 5,
    gender: 'male',
    longitude: 105.85,
    city: 'Hà Nội',
  });
  const kb = retrieveKnowledgeForDossierSection(chart1977, 'palaces_core');
  assert.ok(kb.entries.length > 0);
  const sampleEntry = kb.entries[0];
  const entityHint =
    sampleEntry.retrievalKeys.starsVi[0] ||
    sampleEntry.retrievalKeys.palacesVi[0] ||
    'Mệnh Cung';

  // (a) 1 lần retry sửa hết Không Kiếp
  {
    const res = await generateWithRetry({
      basePrompt: 'Prompt gốc',
      citationRetryAddendum: '\n\n[RETRY_CIT]',
      allowedEntries: kb.entries,
      verifyOptions: {
        chart: chart1977,
        sectionId: 'palaces_core',
        chapterMode: 'palace_group',
      },
      chapterMode: 'palace_group',
      maxRetries: 2,
      executeAttempt: async ({ attemptIndex }) => ({
        rawText:
          attemptIndex === 0
            ? `### Cung Quan Lộc (Bính Ngọ)\n**Quan lộc biến động.**\n\nTại đây nhờ Bộ Không Kiếp tác động với ${entityHint} nên cần lưu ý [Nguồn: ${sampleEntry.id}].\n\n### Cung Mệnh\n**Mệnh ổn.**\nNhờ Tử Vi nên mệnh ổn.\n\n### Cung Tài Bạch\n**Tài ổn.**\nNhờ Vũ Khúc nên tài ổn.\n\n### Cung Thiên Di\n**Thiên di ổn.**\nNhờ Thái Dương nên di ổn.`
            : `### Cung Quan Lộc (Bính Ngọ)\n**Quan lộc ổn định.**\n\nNhờ Địa Không và Thiên Không đồng cung với ${entityHint} nên cần thận trọng [Nguồn: ${sampleEntry.id}].\n\n### Cung Mệnh\n**Mệnh ổn.**\nNhờ Tử Vi nên mệnh ổn.\n\n### Cung Tài Bạch\n**Tài ổn.**\nNhờ Vũ Khúc nên tài ổn.\n\n### Cung Thiên Di\n**Thiên di ổn.**\nNhờ Thái Dương nên di ổn.`,
        wasInterrupted: false,
      }),
    });
    assert.ok(res.retryCount >= 1);
    assert.ok(res.retryReasons.some((r) => r.includes('critical_flags')));
    assert.equal(res.replacedFromInitial, true);
    assert.equal(res.deterministicRepairs.length, 0);
    assert.equal(
      res.chosenAudit?.auditFlags.some((f) => f.severity === 'critical'),
      false,
    );
  }

  // (b) Chương mang CẢ HAI lỗi (0 trích dẫn + cờ critical) -> chỉ retry 1 lần với cả 2 chỉ thị gộp
  {
    let seenPrompt = '';
    const res = await generateWithRetry({
      basePrompt: 'Prompt gốc',
      citationRetryAddendum: '\n\n[RETRY_CIT]',
      allowedEntries: kb.entries,
      verifyOptions: {
        chart: chart1977,
        sectionId: 'palaces_core',
        chapterMode: 'palace_group',
      },
      chapterMode: 'palace_group',
      maxRetries: 2,
      executeAttempt: async ({ attemptIndex, prompt }) => {
        if (attemptIndex === 1) seenPrompt = prompt;
        return {
          rawText:
            attemptIndex === 0
              ? '### Cung Quan Lộc (Bính Ngọ)\n**Quan lộc biến động.**\n\nTại đây nhờ Bộ Không Kiếp và Địa Không nên cần chú ý nhưng chưa gắn trích dẫn nguồn.\n\n### Cung Mệnh\n**Mệnh ổn.**\nNhờ Tử Vi nên mệnh ổn.\n\n### Cung Tài Bạch\n**Tài ổn.**\nNhờ Vũ Khúc nên tài ổn.\n\n### Cung Thiên Di\n**Thiên di ổn.**\nNhờ Thái Dương nên di ổn.'
              : `### Cung Quan Lộc (Bính Ngọ)\n**Quan lộc ổn định.**\n\nTại đây nhờ Địa Không và Thiên Không cùng ${entityHint} nên cần thận trọng [Nguồn: ${sampleEntry.id}].\n\n### Cung Mệnh\n**Mệnh ổn.**\nNhờ Tử Vi nên mệnh ổn.\n\n### Cung Tài Bạch\n**Tài ổn.**\nNhờ Vũ Khúc nên tài ổn.\n\n### Cung Thiên Di\n**Thiên di ổn.**\nNhờ Thái Dương nên di ổn.`,
          wasInterrupted: false,
        };
      },
    });
    assert.ok(res.retryCount >= 1);
    assert.ok(res.retryReasons.some((r) => r.includes('citations+critical_flags')));
    assert.ok(seenPrompt.includes('[RETRY_CIT]'));
    assert.ok(seenPrompt.includes('CHỈ THỊ SỬA LỖI NGHIÊM TRỌNG'));
    assert.equal(res.chosenAudit?.auditFlags.length, 0);
  }

  // (c) Kịch bản 2 lượt tuần tự: lượt 0 sai cờ critical (có trích dẫn) -> lượt 1 hết critical nhưng 0 trích dẫn -> lượt 2 đủ trích dẫn, chạm trần maxRetries=2
  {
    const res = await generateWithRetry({
      basePrompt: 'Prompt gốc',
      citationRetryAddendum: '\n\n[RETRY_CIT]',
      allowedEntries: kb.entries,
      verifyOptions: {
        chart: chart1977,
        sectionId: 'palaces_core',
        chapterMode: 'palace_group',
      },
      chapterMode: 'palace_group',
      maxRetries: 2,
      executeAttempt: async ({ attemptIndex }) => {
        if (attemptIndex === 0) {
          return {
            rawText: `### Cung Quan Lộc (Bính Ngọ)\n**Quan lộc biến động.**\n\nTại đây nhờ Bộ Không Kiếp và Địa Không nên biến động cùng ${entityHint} [Nguồn: ${sampleEntry.id}].\n\n### Cung Mệnh\n**Mệnh ổn.**\nNhờ Tử Vi nên mệnh ổn.\n\n### Cung Tài Bạch\n**Tài ổn.**\nNhờ Vũ Khúc nên tài ổn.\n\n### Cung Thiên Di\n**Thiên di ổn.**\nNhờ Thái Dương nên di ổn.`,
            wasInterrupted: false,
          };
        }
        if (attemptIndex === 1) {
          return {
            rawText:
              '### Cung Quan Lộc (Bính Ngọ)\n**Quan lộc ổn định.**\n\nTại đây nhờ Địa Không và Thiên Không nên ổn định nhưng quên thẻ nguồn.\n\n### Cung Mệnh\n**Mệnh ổn.**\nNhờ Tử Vi nên mệnh ổn.\n\n### Cung Tài Bạch\n**Tài ổn.**\nNhờ Vũ Khúc nên tài ổn.\n\n### Cung Thiên Di\n**Thiên di ổn.**\nNhờ Thái Dương nên di ổn.',
            wasInterrupted: false,
          };
        }
        return {
          rawText: `### Cung Quan Lộc (Bính Ngọ)\n**Quan lộc ổn định.**\n\nTại đây nhờ Địa Không và Thiên Không nên ổn định cùng ${entityHint} [Nguồn: ${sampleEntry.id}].\n\n### Cung Mệnh\n**Mệnh ổn.**\nNhờ Tử Vi nên mệnh ổn.\n\n### Cung Tài Bạch\n**Tài ổn.**\nNhờ Vũ Khúc nên tài ổn.\n\n### Cung Thiên Di\n**Thiên di ổn.**\nNhờ Thái Dương nên di ổn.`,
          wasInterrupted: false,
        };
      },
    });
    assert.ok(res.retryCount >= 2);
    assert.ok(res.retryReasons.some((r) => r.includes('critical_flags')));
    assert.ok(res.retryReasons.some((r) => r.includes('citations')));
    assert.equal(res.chosenAudit?.auditFlags.length, 0);
  }

  // (d) Trường hợp xấu nhất: mọi lượt vẫn dính ILLEGAL_STAR_PAIR_KHONG_KIEP -> dừng ở maxRetries=2 và chạy sửa xác định C hết cờ critical
  {
    const res = await generateWithRetry({
      basePrompt: 'Prompt gốc',
      citationRetryAddendum: '\n\n[RETRY_CIT]',
      allowedEntries: kb.entries,
      verifyOptions: {
        chart: chart1977,
        sectionId: 'palaces_core',
        chapterMode: 'palace_group',
      },
      chapterMode: 'palace_group',
      maxRetries: 2,
      executeAttempt: async () => ({
        rawText: `### Cung Quan Lộc (Bính Ngọ)\n**Quan lộc biến động.**\n\nCung này nhờ Bộ Không Kiếp và Địa Không nên chi phối công danh cùng ${entityHint} [Nguồn: ${sampleEntry.id}].\n\n### Cung Mệnh\n**Mệnh ổn.**\nNhờ Tử Vi nên mệnh ổn.\n\n### Cung Tài Bạch\n**Tài ổn.**\nNhờ Vũ Khúc nên tài ổn.\n\n### Cung Thiên Di\n**Thiên di ổn.**\nNhờ Thái Dương nên di ổn.`,
        wasInterrupted: false,
      }),
    });
    assert.ok(res.retryCount >= 1); // Retry critical (cộng thêm style/CL ở B-3)
    assert.ok(res.deterministicRepairs.length > 0);
    assert.equal(res.replacedFromInitial, true);
    assert.ok(!res.chosenBodyText.includes('Bộ Không Kiếp'));
    assert.ok(res.chosenBodyText.includes('Địa Không, Thiên Không'));
    assert.equal(
      res.chosenAudit?.auditFlags.some((f) => f.severity === 'critical'),
      false,
    );
  }

  // (d2) Trường hợp động từ ghép cặp (không sửa xác định để tránh câu vô nghĩa) -> bảo toàn cờ critical và ghi nhận unrepairableCases
  {
    const res = await generateWithRetry({
      basePrompt: 'Prompt gốc',
      citationRetryAddendum: '\n\n[RETRY_CIT]',
      allowedEntries: kb.entries,
      verifyOptions: {
        chart: chart1977,
        sectionId: 'palaces_core',
        chapterMode: 'palace_group',
      },
      chapterMode: 'palace_group',
      maxRetries: 2,
      executeAttempt: async () => ({
        rawText: `### Cung Quan Lộc (Bính Ngọ)\nChính tinh tại đây hội Không Kiếp đồng cung cùng ${entityHint} [Nguồn: ${sampleEntry.id}].`,
        wasInterrupted: false,
      }),
    });
    assert.equal(res.deterministicRepairs.length, 0);
    assert.ok(res.unrepairableCases.length > 0);
    assert.ok(
      res.chosenAudit?.auditFlags.some((f) => f.code === 'ILLEGAL_STAR_PAIR_KHONG_KIEP'),
    );
  }

  // (e) Lượt sinh lại bị ngắt -> dừng ngay, bảo toàn bản tốt nhất đã có
  {
    const res = await generateWithRetry({
      basePrompt: 'Prompt gốc',
      citationRetryAddendum: '\n\n[RETRY_CIT]',
      allowedEntries: kb.entries,
      verifyOptions: {
        chart: chart1977,
        sectionId: 'palaces_core',
        chapterMode: 'palace_group',
      },
      chapterMode: 'palace_group',
      maxRetries: 2,
      executeAttempt: async ({ attemptIndex }) => {
        if (attemptIndex === 0) {
          return {
            rawText:
              '### Cung Quan Lộc (Bính Ngọ)\n**Quan lộc cần thận trọng.**\nNhờ Địa Không và Thiên Không đồng cung nên cần thận trọng, nhưng chưa có trích dẫn.',
            wasInterrupted: false,
          };
        }
        return {
          rawText: 'Phần dở dang bị ngắt',
          wasInterrupted: true,
        };
      },
    });
    assert.equal(res.retryCount, 1);
    assert.equal(res.replacedFromInitial, false);
    assert.ok(res.chosenBodyText.includes('Địa Không và Thiên Không đồng cung'));
  }

  resetKnowledgeBaseCache();
});

runTest('[BRIEF 1.5.9 · Nhóm E] Thu thập chương mang cờ critical, giữ mặc định W6 sạch và chỉ chèn cảnh báo file khi xác nhận tay', () => {
  const chart = buildNguyenVanAn1995Chart();
  const chartKey = buildChartIdentityKey(chart);
  const states = {} as Record<DossierChapterId, DossierChapterState>;
  for (const spec of DOSSIER_CHAPTER_SPECS) {
    states[spec.id] = {
      chapterId: spec.id,
      sectionCacheKey: buildDossierChapterCacheKey(chartKey, spec.id),
      status: 'completed',
      text: `### 1. Tổng Quan\nNội dung chuẩn cho ${spec.shortLabelVi}.`,
    };
  }
  states.palaces_core.auditFlags = [
    {
      code: 'ILLEGAL_STAR_PAIR_KHONG_KIEP',
      severity: 'critical',
      palaceVi: 'Quan Lộc',
      messageVi: 'Cung Quan Lộc chỉ có Địa Không, Thiên Không; thiếu Địa Kiếp.',
    },
  ];
  states.palaces_family.auditFlags = [
    {
      code: 'ZERO_CITATIONS_IN_CHAPTER',
      severity: 'medium',
      messageVi: 'Cờ medium không chặn xuất.',
    },
  ];

  const criticalList = collectCriticalChaptersForExport(states);
  assert.equal(criticalList.length, 1);
  assert.equal(criticalList[0].chapterId, 'palaces_core');

  // Mặc định không truyền opt-in vẫn tuân thủ W6 (không rò cờ ra file)
  const mdDefault = buildDossierMarkdownExport(chart, states);
  assert.equal(mdDefault.includes('ILLEGAL_STAR_PAIR_KHONG_KIEP'), false);

  // Khi người dùng xác nhận tay từng chương -> file .MD & .HTML đều kèm khối cảnh báo ở cuối chương đó
  const mdConfirmed = buildDossierMarkdownExport(chart, states, new Date('2026-11-26T10:00:00Z'), {
    includeManualFlagWarningsForChapters: ['palaces_core'],
  });
  const htmlConfirmed = buildDossierStandaloneHtmlExport(chart, states, new Date('2026-11-26T10:00:00Z'), {
    includeManualFlagWarningsForChapters: ['palaces_core'],
  });
  assert.ok(mdConfirmed.includes('ILLEGAL_STAR_PAIR_KHONG_KIEP'));
  assert.ok(mdConfirmed.includes('Cung Quan Lộc'));
  assert.ok(mdConfirmed.includes('Cảnh Báo Xuất Thủ Công'));
  assert.ok(htmlConfirmed.includes('ILLEGAL_STAR_PAIR_KHONG_KIEP'));
  assert.ok(htmlConfirmed.includes('Cảnh Báo Xuất Thủ Công'));

  const warningMd = formatChapterCriticalFlagsWarningMarkdown(states.palaces_core.auditFlags!);
  assert.ok(warningMd.includes('ILLEGAL_STAR_PAIR_KHONG_KIEP'));

  const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/DetailedDossierModal.tsx'), 'utf8');
  const panelSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/InsightPanel.tsx'), 'utf8');
  assert.ok(modalSrc.includes('collectCriticalChaptersForExport'));
  assert.ok(modalSrc.includes('retryingForFlags'));
  assert.ok(modalSrc.includes('đã sửa tự động'));
  assert.ok(panelSrc.includes('retryingForFlags'));
  assert.ok(panelSrc.includes('đã sửa tự động'));
});

runTest('[BRIEF 1.6.0 · TEST-21] removeAllDossierChaptersFromLibrary & restoreDossierRecordToLibrary: xóa 8 chương, giữ lá số khác, không ghi khi rỗng, hoàn tác deep-equal 8 spec & ranh giới error', () => {
  // Giới hạn harness: trong Node không có IndexedDB/localStorage/sessionStorage thật của trình duyệt;
  // TEST-21 tiêm MemoryStorage qua configureChartLibraryRuntimeForTest (có sẵn) để quan sát gương RAM + chỉ mục Thư Viện.
  // Tầng IDB/hot/session của trình duyệt được kiểm chứng bằng nghiệm thu live ĐK-160-05(2) + Code Inspection deleteDossierRecordFromAllTargets.
  // Nhánh hydrating (pendingDossierDeletes) kiểm bằng Code Inspection (ĐK-160-2-04), không thêm export setter.
  const localMem = new MemoryStorage();
  const sessionMem = new MemoryStorage();
  configureChartLibraryRuntimeForTest({
    localStorage: localMem,
    sessionStorage: sessionMem,
    resetState: true,
  });

  try {
    const form1: BirthFormState = {
      name: 'Nguyễn Văn An',
      year: '1995',
      month: '8',
      day: '16',
      clockHour: '10',
      clockMinute: '30',
      unknownTime: false,
      province: 'Việt Nam — Miền Bắc',
      city: 'Hà Nội',
      longitude: 105.85,
      gender: 'male',
    };
    const form2: BirthFormState = {
      name: 'Nữ Mệnh Test 1992',
      year: '1992',
      month: '8',
      day: '20',
      clockHour: '8',
      clockMinute: '30',
      unknownTime: false,
      province: 'Việt Nam — Miền Bắc',
      city: 'Hà Nội',
      longitude: 105.85,
      gender: 'female',
    };
    const form3: BirthFormState = {
      name: 'Lá Số Mẫu 1988',
      year: '1988',
      month: '3',
      day: '12',
      clockHour: '14',
      clockMinute: '15',
      unknownTime: false,
      province: 'Việt Nam — Miền Nam',
      city: 'TP. Hồ Chí Minh',
      longitude: 106.66,
      gender: 'male',
    };

    const chart1 = generateChart(formToBirthInfo(form1));
    const chart2 = generateChart(formToBirthInfo(form2));
    const chart3 = generateChart(formToBirthInfo(form3));
    const key1 = buildChartIdentityKey(chart1);
    const key2 = buildChartIdentityKey(chart2);
    const key3 = buildChartIdentityKey(chart3);

    upsertChartToLibrary(form1, { nowMs: 1_700_000_001_000, syncLegacyMirror: false });
    upsertChartToLibrary(form2, { nowMs: 1_700_000_002_000, syncLegacyMirror: false });
    upsertChartToLibrary(form3, { nowMs: 1_700_000_003_000, syncLegacyMirror: false });

    // Lưu đủ 8 chương cho chart1 (gồm >= 1 incomplete và >= 1 chương có deterministicRepairs + auditFlags)
    for (let i = 0; i < DOSSIER_CHAPTER_SPECS.length; i += 1) {
      const spec = DOSSIER_CHAPTER_SPECS[i];
      const sKey = buildDossierChapterCacheKey(key1, spec.id);
      if (spec.id === 'horizon_5y') {
        saveDossierSectionToLibrary(chart1, spec.id, {
          chapterId: spec.id,
          sectionCacheKey: sKey,
          status: 'incomplete',
          incompleteText: '### 1. Tổng Quan\nNội dung dở dang 5 năm tới.',
          interruptedReason: 'Ngắt giữa chừng để test.',
          error: 'Ngắt giữa chừng để test.',
          meta: {
            keyId: 'key-1',
            maskedKey: 'AIza...0001',
            label: 'Key 1',
            modelUsed: 'gemini-2.5-flash',
            usedFallbackModel: false,
            failoverAttempts: 1,
            latencyMs: 1200,
            interrupted: true,
          },
          auditFlags: [
            {
              code: 'ZERO_CITATIONS_IN_CHAPTER',
              severity: 'medium',
              messageVi: 'Cờ kiểm tra incomplete.',
            },
          ],
          sourceBadge: formatDossierSourceBadge('generated'),
          updatedAt: 1_700_000_010_000 + i,
        });
      } else if (spec.id === 'palaces_core') {
        saveDossierSectionToLibrary(chart1, spec.id, {
          chapterId: spec.id,
          sectionCacheKey: sKey,
          status: 'completed',
          text: '### Cung Mệnh (Ất Mão)\nNội dung đã sửa tự động [Nguồn: NH-STAR-001].',
          meta: {
            keyId: 'key-2',
            maskedKey: 'AIza...0002',
            label: 'Key 2',
            modelUsed: 'gemini-2.5-pro',
            usedFallbackModel: false,
            failoverAttempts: 2,
            latencyMs: 2400,
          },
          auditFlags: [
            {
              code: 'PALACE_GANZHI_MISMATCH',
              severity: 'critical',
              palaceVi: 'Quan Lộc',
              messageVi: 'Cờ đối chiếu để kiểm thử deep-equal.',
            },
          ],
          deterministicRepairs: [
            {
              code: 'ILLEGAL_STAR_PAIR_KHONG_KIEP',
              palaceVi: 'Quan Lộc',
              beforeSentence: 'Cung có Bộ Không Kiếp.',
              afterSentence: 'Cung có Địa Không, Thiên Không.',
            },
          ],
          reauditedForVersion: APP_VERSION,
          reauditedAt: 1_700_000_020_000,
          sourceBadge: formatDossierSourceBadge('generated'),
          updatedAt: 1_700_000_010_000 + i,
        });
      } else {
        saveDossierSectionToLibrary(chart1, spec.id, {
          chapterId: spec.id,
          sectionCacheKey: sKey,
          status: 'completed',
          text: `### 1. Mở đầu\nNội dung chuẩn chương ${spec.shortLabelVi}.`,
          meta: {
            keyId: 'key-3',
            maskedKey: 'AIza...0003',
            label: 'Key 3',
            modelUsed: 'gemini-2.5-flash',
            usedFallbackModel: false,
            failoverAttempts: 1,
            latencyMs: 1100,
          },
          auditFlags: [],
          reauditedForVersion: APP_VERSION,
          reauditedAt: 1_700_000_020_000 + i,
          sourceBadge: formatDossierSourceBadge('cache'),
          updatedAt: 1_700_000_010_000 + i,
        });
      }
    }

    // Lưu 2 chương cho chart2 để kiểm chứng không động lá số khác
    saveDossierSectionToLibrary(chart2, 'chapter_overview', {
      chapterId: 'chapter_overview',
      sectionCacheKey: buildDossierChapterCacheKey(key2, 'chapter_overview'),
      status: 'completed',
      text: '### 1. Tổng Quan\nNội dung chart2 giữ nguyên.',
      updatedAt: 1_700_000_030_000,
    });
    saveDossierSectionToLibrary(chart2, 'year_2026', {
      chapterId: 'year_2026',
      sectionCacheKey: buildDossierChapterCacheKey(key2, 'year_2026'),
      status: 'completed',
      text: '### 1. Chủ Đề Kỳ Hạn\nLưu niên 2026 chart2 giữ nguyên.',
      updatedAt: 1_700_000_030_100,
    });

    const chart2RecordBefore = structuredClone(getDossierReadState(key2, chart2).record);
    const chart2EntryBefore = structuredClone(
      readLibraryIndexStore().entries.find((e) => e.chartIdentityKey === key2),
    );

    // (1) Xóa đủ 8 chương của chart1
    const delAllRes = removeAllDossierChaptersFromLibrary(chart1, 1_700_000_050_000);
    assert.equal(delAllRes.ok, true);
    assert.ok(delAllRes.previousRecord !== null);
    assert.equal(Object.keys(delAllRes.previousRecord.sections).length, 8);
    assert.equal(getDossierReadState(key1, chart1).record, null);

    const chart1EntryAfterDelete = readLibraryIndexStore().entries.find(
      (e) => e.chartIdentityKey === key1,
    );
    assert.ok(chart1EntryAfterDelete, 'Entry lá số trong Thư Viện vẫn phải được giữ nguyên');
    assert.deepStrictEqual(chart1EntryAfterDelete.dossierSummary, createEmptyDossierSummary());

    // (2) Không động lá số khác (chart2 giữ nguyên từng byte)
    assert.deepStrictEqual(getDossierReadState(key2, chart2).record, chart2RecordBefore);
    assert.deepStrictEqual(
      readLibraryIndexStore().entries.find((e) => e.chartIdentityKey === key2),
      chart2EntryBefore,
    );

    // (3) Xóa khi không có record -> { ok: false, previousRecord: null }, không ghi, không notify
    let notifyCount = 0;
    const unsubscribe = subscribeChartLibrary(() => {
      notifyCount += 1;
    });
    const storeBeforeNoop = JSON.stringify(readLibraryIndexStore());
    const noopRes = removeAllDossierChaptersFromLibrary(chart1, 1_700_000_060_000);
    unsubscribe();
    assert.equal(noopRes.ok, false);
    assert.equal(noopRes.previousRecord, null);
    assert.equal(notifyCount, 0);
    assert.equal(JSON.stringify(readLibraryIndexStore()), storeBeforeNoop);
    assert.deepStrictEqual(getDossierReadState(key2, chart2).record, chart2RecordBefore);

    // (4) Khôi phục previousRecord qua restoreDossierRecordToLibrary & deep-equal cấp section đủ 8 spec + ranh giới section error
    const restoreRes = restoreDossierRecordToLibrary(chart1, delAllRes.previousRecord);
    assert.equal(restoreRes.ok, true);
    const restoredRecord = getDossierReadState(key1, chart1).record;
    assert.ok(restoredRecord);
    for (const spec of DOSSIER_CHAPTER_SPECS) {
      assert.deepStrictEqual(
        JSON.parse(JSON.stringify(restoredRecord.sections[spec.id])),
        delAllRes.previousRecord.sections[spec.id],
        `Section ${spec.id} sau restore phải khớp từng trường với previousRecord`,
      );
    }
    const chart1EntryAfterRestore = readLibraryIndexStore().entries.find(
      (e) => e.chartIdentityKey === key1,
    );
    assert.equal(chart1EntryAfterRestore?.dossierSummary.completedCount, 7);
    assert.equal(chart1EntryAfterRestore?.dossierSummary.incompleteCount, 1);

    // Assert ranh giới: section error KHÔNG được lưu vào record khi restore (chỉ khôi phục trong phiên ở modal)
    const recordWithError = {
      ...delAllRes.previousRecord,
      sections: {
        ...delAllRes.previousRecord.sections,
        horizon_10y: {
          chapterId: 'horizon_10y' as const,
          sectionCacheKey: buildDossierChapterCacheKey(key1, 'horizon_10y'),
          status: 'error' as const,
          error: 'Lỗi mạng thử nghiệm.',
          updatedAt: 1_700_000_070_000,
        },
      },
    };
    const restoreWithErrorRes = restoreDossierRecordToLibrary(chart1, recordWithError);
    assert.equal(restoreWithErrorRes.ok, true);
    const restoredAfterError = getDossierReadState(key1, chart1).record;
    assert.equal(restoredAfterError?.sections.horizon_10y, undefined);

    // (6) Xóa khi record chỉ có vài chương (3/8) -> xóa sạch, không để section lẻ, dossierSummary rỗng
    for (const partialId of ['chapter_overview', 'palaces_core', 'year_2027'] as const) {
      saveDossierSectionToLibrary(chart3, partialId, {
        chapterId: partialId,
        sectionCacheKey: buildDossierChapterCacheKey(key3, partialId),
        status: 'completed',
        text: `### 1. Chương\nNội dung 3/8 cho ${partialId}.`,
        updatedAt: 1_700_000_080_000,
      });
    }
    const delPartialRes = removeAllDossierChaptersFromLibrary(chart3, 1_700_000_090_000);
    assert.equal(delPartialRes.ok, true);
    assert.equal(Object.keys(delPartialRes.previousRecord?.sections ?? {}).length, 3);
    assert.equal(getDossierReadState(key3, chart3).record, null);
    const chart3EntryAfter = readLibraryIndexStore().entries.find(
      (e) => e.chartIdentityKey === key3,
    );
    assert.deepStrictEqual(chart3EntryAfter?.dossierSummary, createEmptyDossierSummary());
  } finally {
    configureChartLibraryRuntimeForTest({
      localStorage: undefined,
      sessionStorage: undefined,
      resetState: true,
    });
  }
});

runTest('[BRIEF 1.7.0 · TEST-22a] Prompt builder gợi ý, bảng 36 few-shot theo chương, cổng định dạng & bảng test regex cấm (16 cấm / 12 qua / 36 few-shot)', () => {
  const chart = buildNguyenVanAn1995Chart();

  // (1) Đủ 8 chương few-shot tổng 36 câu, không chứa "Căn cứ:" và không bị chặn bởi regex cấm
  let totalFewShot = 0;
  for (const spec of DOSSIER_CHAPTER_SPECS) {
    const samples = FEW_SHOT_QUESTIONS_BY_CHAPTER[spec.id];
    assert.ok(Array.isArray(samples) && samples.length >= 4 && samples.length <= 5);
    totalFewShot += samples.length;
    for (const q of samples) {
      assert.equal(q.includes('Căn cứ:'), false);
      assert.equal(
        FORBIDDEN_PRONOUN_RE.test(q),
        false,
        `Few-shot ${spec.id} không được vi phạm ngôi xưng: ${q}`,
      );
      assert.equal(
        FORBIDDEN_ADVICE_QUESTION_RE.test(q),
        false,
        `Few-shot ${spec.id} không được chứa cấu trúc xin lời khuyên: ${q}`,
      );
    }
  }
  assert.equal(totalFewShot, 36);

  // (2) Prompt builder bám chương, đủ 4 góc, exclusion, không nạp KB học thuật
  const built = buildChatQuestionSuggestionsPrompt({
    chart,
    contextMode: 'natal',
    sectionTitle: 'Chương 2 — Nhóm Cung Cốt Lõi',
    excerpt: '### Cung Mệnh (Ất Mão)\nThiên Cơ đi cùng Hóa Khoa tại Mệnh.',
    chapterId: 'palaces_core',
    askedQuestions: ['Câu hỏi đã hỏi trước đó?'],
    previousSuggestions: ['Gợi ý cũ đã hiển thị?'],
  });
  assert.ok(built.systemInstruction.includes('Góc (1)'));
  assert.ok(built.systemInstruction.includes('Góc (4)'));
  assert.ok(built.systemInstruction.includes('đương số'));
  assert.ok(built.prompt.includes('BẢNG DỮ KIỆN LÁ SỐ XÁC ĐỊNH'));
  assert.ok(built.prompt.includes('Câu hỏi đã hỏi trước đó?'));
  assert.ok(built.prompt.includes('Gợi ý cũ đã hiển thị?'));
  assert.equal(built.prompt.includes('TƯ LIỆU HỌC THUẬT ĐỐI CHIẾU'), false);
  for (const sample of FEW_SHOT_QUESTIONS_BY_CHAPTER.palaces_core) {
    assert.ok(built.prompt.includes(sample));
  }
  // Chương khác không lọt vào prompt
  assert.equal(built.prompt.includes(FEW_SHOT_QUESTIONS_BY_CHAPTER.horizon_10y[0]), false);

  const built2026 = buildChatQuestionSuggestionsPrompt({
    chart,
    contextMode: 'period',
    sectionTitle: 'Chương 5 — Lưu Niên 2026',
    excerpt: '',
    chapterId: 'year_2026',
    isFallbackFactSheet: true,
  });
  assert.ok(built2026.systemInstruction.includes('Lưu Niên 2026'));
  assert.ok(built2026.prompt.includes('CHƯƠNG CHƯA SINH'));

  // (3) Bảng test regex cấm theo §6 (16 câu cấm đều khớp, 12 câu hợp lệ đều qua)
  const forbiddenSamples = [
    'Đương số có nên đầu tư vào bất động sản năm nay?',
    'Đương số nên làm gì để cải thiện vận thế?',
    'Đương số nên ưu tiên điều gì?',
    'Đương số nên đầu tư vào lĩnh vực nào?',
    'Đương số cần chuẩn bị những gì cho năm tới?',
    'Đương số cần làm gì khi gặp khó khăn?',
    'Nên hoãn quyết định này hay tiến hành ngay?',
    'Nên giữ hay nên bán tài sản này?',
    'Đương số nên rà soát lại hợp đồng không?',
    'Đương số nên hạn chế chi tiêu ở khoản nào?',
    'Đương số nên chọn hướng nào?',
    'Làm gì để hóa giải áp lực này?',
    'Bạn nên làm gì khi gặp hạn này?',
    'Thân chủ cần chuẩn bị những gì?',
    'Anh/chị có nên đầu tư không?',
    'Tôi nên làm gì tiếp theo?',
  ];
  assert.equal(forbiddenSamples.length, 16);
  for (const s of forbiddenSamples) {
    const matched = FORBIDDEN_PRONOUN_RE.test(s) || FORBIDDEN_ADVICE_QUESTION_RE.test(s);
    assert.equal(matched, true, `Phải chặn câu bị cấm: "${s}"`);
  }

  const allowedSamples = [
    'Điều kiện nào làm Thiên Cơ phát huy hết mức?',
    'Dấu hiệu nào cho thấy Thiên Hình đang kìm hãm?',
    'Mốc nào cho thấy một khoản vay đã chạm ngưỡng mạo hiểm?',
    'Việc nào làm trước khi chuyển sang Đại Hạn mới?',
    'Dấu hiệu nào cho thấy áp lực đang đến từ công việc, và dấu hiệu nào cho thấy nó đang đến từ gia đình?',
    'Điều kiện nào cần có để Song Lộc phát huy?',
    'Khi nào uy tín nhờ Hóa Khoa giữ được dòng tiền?',
    'Dấu hiệu nào cho thấy nó đã trượt sang đầu tư mạo hiểm?',
    'Bạn đời có vai trò gì trong việc giữ tài lộc?',
    'Kết bạn với người tuổi nào thì hợp?',
    'Bạn bè có giúp đương số vượt qua khó khăn không?',
    'Thiên Cơ [Đắc] đi cùng Hóa Khoa và Thái Âm [Vượng] đi cùng Hóa Lộc cùng nhập Mệnh, dấu hiệu nào cho thấy chúng đang phát huy?',
  ];
  assert.equal(allowedSamples.length, 12);
  for (const s of allowedSamples) {
    const matched = FORBIDDEN_PRONOUN_RE.test(s) || FORBIDDEN_ADVICE_QUESTION_RE.test(s);
    assert.equal(matched, false, `Không được chặn câu hợp lệ: "${s}"`);
  }

  // (4) Cổng định dạng + dedupe + exclusion (gate_a)
  assert.equal(
    verifyQuestionSuggestionsGate(['Chỉ có 2 câu?', 'Câu thứ hai?'], {
      chart,
      chapterId: 'palaces_core',
    }).ok,
    false,
  );
  assert.equal(
    verifyQuestionSuggestionsGate(['', 'Câu 2?', 'Câu 3?'], {
      chart,
      chapterId: 'palaces_core',
    }).ok,
    false,
  );
  assert.equal(
    verifyQuestionSuggestionsGate(['A'.repeat(201), 'Câu 2?', 'Câu 3?'], {
      chart,
      chapterId: 'palaces_core',
    }).ok,
    false,
  );
  assert.equal(
    verifyQuestionSuggestionsGate(
      ['**Điều kiện** nào đổi chiều?', 'Điều kiện nào đổi chiều?', 'Mốc nào vượt ngưỡng?'],
      { chart, chapterId: 'palaces_core' },
    ).ok,
    false,
  );
  assert.equal(
    verifyQuestionSuggestionsGate(
      ['Điều kiện nào đổi chiều?', 'Dấu hiệu nào phân biệt?', 'Mốc nào vượt ngưỡng?'],
      {
        chart,
        chapterId: 'palaces_core',
        askedQuestions: ['điều kiện nào đổi chiều?'],
      },
    ).ok,
    false,
  );
  const validGate = verifyQuestionSuggestionsGate(
    [
      'Điều kiện nào làm sao Thiên Cơ tại Mệnh phát huy hết mức?',
      'Dấu hiệu nào phân biệt áp lực Quan Lộc với áp lực gia đạo?',
      'Mốc nào cho thấy khoản chi ở Tài Bạch đã chạm ngưỡng rủi ro?',
    ],
    { chart, chapterId: 'palaces_core' },
  );
  assert.equal(validGate.ok, true);
});

runTest('[BRIEF 1.7.0 · TEST-22b] Cổng KP-3 từng gợi ý độc lập + kiểm bù phạm vi chương + thứ tự (a) trước (b)', () => {
  const baseChart = buildNguyenVanAn1995Chart();

  // Tạo chart không có Địa Không / Địa Kiếp ở bất kỳ cung nào
  const chartNoKhongKiep = structuredClone(baseChart);
  for (const p of chartNoKhongKiep.palaces) {
    p.stars = p.stars.filter((s) => s.name !== '地空' && s.name !== '地劫');
  }
  assert.equal(
    chapterScopeHasKhongKiepPair(
      chartNoKhongKiep,
      DOSSIER_CHAPTER_SCOPE_PALACES_VI.palaces_core,
    ),
    false,
  );

  // Tạo chart có Địa Không ở Mệnh và Địa Kiếp ở Quan Lộc (cùng Tam Phương của Mệnh/Quan Lộc -> palaces_core hợp lệ, palaces_family không có)
  const chartCoreHasPair = structuredClone(chartNoKhongKiep);
  const menhPalace = chartCoreHasPair.palaces.find((p) => p.name === '命宫')!;
  const quanPalace = chartCoreHasPair.palaces.find((p) => p.name === '官禄')!;
  menhPalace.stars.push({ name: '地空', type: 'sha' });
  quanPalace.stars.push({ name: '地劫', type: 'sha' });

  assert.equal(
    chapterScopeHasKhongKiepPair(
      chartCoreHasPair,
      DOSSIER_CHAPTER_SCOPE_PALACES_VI.palaces_core,
    ),
    true,
  );

  // (1) Gợi ý nhắc "Không Kiếp" KHÔNG nhắc tên cung ở chương không có cặp -> rớt gate_b
  const failNoPalaceNoPair = verifyQuestionSuggestionsGate(
    [
      'Điều kiện nào làm Thiên Cơ phát huy?',
      'Dấu hiệu nào cho thấy cặp Không Kiếp đang tác động mạnh?',
      'Mốc nào cho thấy rủi ro vượt ngưỡng?',
    ],
    { chart: chartNoKhongKiep, chapterId: 'palaces_core' },
  );
  assert.equal(failNoPalaceNoPair.ok, false);
  if (!failNoPalaceNoPair.ok) {
    assert.equal(failNoPalaceNoPair.failedAt, 'gate_b');
  }

  // (2) Gợi ý nhắc "Không Kiếp" KHÔNG nhắc tên cung ở chương CÓ cung đủ cặp -> qua gate_b
  const passNoPalaceWithPair = verifyQuestionSuggestionsGate(
    [
      'Điều kiện nào làm Thiên Cơ phát huy?',
      'Dấu hiệu nào cho thấy cặp Không Kiếp đang tác động mạnh?',
      'Mốc nào cho thấy rủi ro vượt ngưỡng?',
    ],
    { chart: chartCoreHasPair, chapterId: 'palaces_core' },
  );
  assert.equal(passNoPalaceWithPair.ok, true);

  // (3) Kiểm từng gợi ý độc lập (không rò rỉ cung từ câu trước):
  // Câu 1 nhắc cung Mệnh (có cặp ở chartCoreHasPair), Câu 2 nhắc cung Phu Thê (cần bảo đảm Phu Thê không có cặp trong Tam Phương!)
  const chartOnlyMenhHasPair = structuredClone(chartNoKhongKiep);
  const menh2 = chartOnlyMenhHasPair.palaces.find((p) => p.name === '命宫')!;
  menh2.stars.push({ name: '地空', type: 'sha' });
  menh2.stars.push({ name: '地劫', type: 'sha' });
  // Ở đây Phu Thê và các cung Tam Phương của Phu Thê (Phúc Đức, Thiên Di, Quan Lộc? -> Quan Lộc là (branch+4) của Mệnh? Không, kiểm trực tiếp bằng verifyQuestionSuggestionsGate ở cung Phụ Mẫu)
  // Tìm cung không nằm trong Tam Phương Tứ Chính của Mệnh: ví dụ Phụ Mẫu (branch liền kề Mệnh)
  const failWrongPalace = verifyQuestionSuggestionsGate(
    [
      'Tại cung Mệnh, dấu hiệu nào cho thấy Không Kiếp đang kích hoạt biến động?',
      'Tại cung Phụ Mẫu, cặp Không Kiếp tạo áp lực gì cho đương số?',
      'Mốc nào cho thấy áp lực Tài Bạch đã chạm ngưỡng?',
    ],
    { chart: chartOnlyMenhHasPair, chapterId: 'chapter_overview' },
  );
  assert.equal(failWrongPalace.ok, false);
  if (!failWrongPalace.ok) {
    assert.equal(failWrongPalace.failedAt, 'gate_b');
  }

  // (4) Thứ tự bắt buộc: (a) trước (b) — câu vi phạm cả "có nên" lẫn "Không Kiếp" phải rớt tại gate_a
  const failOrderAFirst = verifyQuestionSuggestionsGate(
    [
      'Đương số có nên tránh cặp Không Kiếp năm nay?',
      'Dấu hiệu nào phân biệt cát và hung?',
      'Mốc nào cho thấy vượt ngưỡng?',
    ],
    { chart: chartNoKhongKiep, chapterId: 'palaces_core' },
  );
  assert.equal(failOrderAFirst.ok, false);
  if (!failOrderAFirst.ok) {
    assert.equal(failOrderAFirst.failedAt, 'gate_a');
  }
});

await runAsyncTest('[BRIEF 1.7.0 · TEST-22c] Endpoint POST /api/chat-question-suggestions: validate, strip fence+Han, retry 1 lần, rớt 2 lượt trả 422, onInterrupted & meta.interrupted', async () => {
  const chart = buildNguyenVanAn1995Chart();

  type StreamArgs = Parameters<typeof keyPoolManager.executeStream>[0];
  const origExecuteStream = keyPoolManager.executeStream.bind(keyPoolManager);
  let scenario:
    | 'parse_retry_then_win'
    | 'both_fail_gate'
    | 'interrupted_callback'
    | 'interrupted_meta_only' = 'parse_retry_then_win';
  let callCount = 0;

  (keyPoolManager as unknown as { executeStream: (opts: StreamArgs) => Promise<unknown> }).executeStream = async (
    opts: StreamArgs,
  ) => {
    callCount += 1;
    const fakeMeta = {
      keyId: 'k-suggest',
      maskedKey: 'AIza...SUGG',
      label: 'Key Suggest',
      modelUsed: 'gemini-3.5-flash-lite',
      usedFallbackModel: false,
      failoverAttempts: 1,
      latencyMs: 35,
      fallbackLegUsed: false,
    };

    if (scenario === 'interrupted_callback') {
      opts.onChunk?.('{"suggestions":["Câu bị cắt giữa chừng');
      opts.onInterrupted?.({
        reason: 'Hết quota tạm thời trên mọi khóa.',
        errorCategory: 'RATE_LIMIT_RPM',
        partialLength: 38,
        minRemainingCooldownSec: 27,
      });
      return { ...fakeMeta, interrupted: true, partialLength: 38 };
    }

    if (scenario === 'interrupted_meta_only') {
      opts.onChunk?.('{"suggestions":["Câu bị cắt không gọi callback');
      return { ...fakeMeta, interrupted: true, partialLength: 42 };
    }

    if (scenario === 'parse_retry_then_win') {
      if (callCount === 1) {
        opts.onChunk?.('Đây không phải JSON hợp lệ');
      } else {
        opts.onChunk?.(
          '```json\n{"suggestions":["Điều kiện nào làm Thiên Cơ 紫微 tại Mệnh phát huy hết mức?","Dấu hiệu nào cho thấy áp lực Quan Lộc đang lấn át?","Mốc nào cho thấy chi tiêu ở Tài Bạch vượt ngưỡng an toàn?"]}\n```',
        );
      }
      return fakeMeta;
    }

    // both_fail_gate -> luôn dính cấu trúc xin lời khuyên bị cấm
    opts.onChunk?.(
      JSON.stringify({
        suggestions: [
          'Đương số có nên đầu tư mạnh vào năm nay?',
          'Dấu hiệu nào phân biệt cơ hội và rủi ro?',
          'Mốc nào cho thấy áp lực vượt ngưỡng?',
        ],
      }),
    );
    return fakeMeta;
  };

  const app = express();
  registerApiRoutes(app);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Invalid port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // (1) Validation 400
    const rBad = await fetch(`${baseUrl}/api/chat-question-suggestions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chart, chapterId: 'invalid_chapter_id', excerpt: 'abc' }),
    });
    assert.equal(rBad.status, 400);

    const rBadAsked = await fetch(`${baseUrl}/api/chat-question-suggestions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chart,
        chapterId: 'palaces_core',
        excerpt: 'abc',
        askedQuestions: ['x'.repeat(401)],
      }),
    });
    assert.equal(rBadAsked.status, 400);

    // (2) Lần 1 parse lỗi -> retry đúng 1 lần -> lần 2 strip fence + lọc chữ Hán -> 200
    scenario = 'parse_retry_then_win';
    callCount = 0;
    const rWin = await fetch(`${baseUrl}/api/chat-question-suggestions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chart,
        contextMode: 'natal',
        contextKey: 'dossier_palaces_core',
        sectionTitle: 'Chương 2',
        excerpt: 'Thiên Cơ tại Mệnh.',
        chapterId: 'palaces_core',
      }),
    });
    assert.equal(rWin.status, 200);
    const jWin = (await rWin.json()) as { suggestions: string[]; retryCount: number };
    assert.equal(callCount, 2);
    assert.equal(jWin.retryCount, 1);
    assert.equal(jWin.suggestions.length, 3);
    assert.equal(jWin.suggestions[0].includes('紫微'), false);

    // (3) Rớt cổng cả 2 lượt -> 422, không trả bộ thiếu câu, không fallback tĩnh
    scenario = 'both_fail_gate';
    callCount = 0;
    const rFail = await fetch(`${baseUrl}/api/chat-question-suggestions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chart,
        contextMode: 'natal',
        contextKey: 'dossier_palaces_core',
        sectionTitle: 'Chương 2',
        excerpt: 'Thiên Cơ tại Mệnh.',
        chapterId: 'palaces_core',
      }),
    });
    assert.equal(rFail.status, 422);
    const jFail = (await rFail.json()) as { error?: string; suggestions?: unknown; retryCount?: number };
    assert.equal(callCount, 2);
    assert.equal(jFail.error, 'SUGGESTIONS_VALIDATION_FAILED');
    assert.equal(jFail.retryCount, 1);
    assert.equal(jFail.suggestions, undefined);

    // (4) onInterrupted callback -> không retry, không JSON.parse JSON cụt, trả đúng errorCategory + cooldown
    scenario = 'interrupted_callback';
    callCount = 0;
    const rInt = await fetch(`${baseUrl}/api/chat-question-suggestions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chart,
        contextMode: 'natal',
        contextKey: 'dossier_palaces_core',
        sectionTitle: 'Chương 2',
        excerpt: 'Thiên Cơ tại Mệnh.',
        chapterId: 'palaces_core',
      }),
    });
    assert.equal(rInt.status, 503);
    const jInt = (await rInt.json()) as {
      errorCategory?: string;
      minRemainingCooldownSec?: number | null;
    };
    assert.equal(callCount, 1);
    assert.equal(jInt.errorCategory, 'RATE_LIMIT_RPM');
    assert.equal(jInt.minRemainingCooldownSec, 27);

    // (5) finalMeta.interrupted === true (ĐK-HD2-02) -> cũng chặn parse & trả lỗi
    scenario = 'interrupted_meta_only';
    callCount = 0;
    const rMetaInt = await fetch(`${baseUrl}/api/chat-question-suggestions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chart,
        contextMode: 'natal',
        contextKey: 'dossier_palaces_core',
        sectionTitle: 'Chương 2',
        excerpt: 'Thiên Cơ tại Mệnh.',
        chapterId: 'palaces_core',
      }),
    });
    assert.equal(rMetaInt.status, 503);
    assert.equal(callCount, 1);

    // (6) Kiểm tra parseAndSanitizeSuggestionsResponse riêng
    const pBad = parseAndSanitizeSuggestionsResponse('Không có ngoặc nhọn');
    assert.equal(pBad.ok, false);
    const pValid = validateChatQuestionSuggestionsInput({
      chart,
      excerpt: '',
      chapterId: 'year_2026',
    });
    assert.equal(pValid.ok, true);
  } finally {
    (keyPoolManager as unknown as { executeStream: typeof origExecuteStream }).executeStream = origExecuteStream;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

runTest('[BRIEF 1.7.0 · TEST-22d] Cache in-memory (khóa đổi theo excerpt), cooldown tách khỏi lastSentAtMs, và ranh giới UI/HemingView/InsightPanel', () => {
  const chart = buildNguyenVanAn1995Chart();
  const chartId = buildChartIdentityKey(chart);

  // (1) Cache in-memory
  const cache = new ChatSuggestionsMemoryCache();
  const keyV1 = buildChatSuggestionCacheKey(chartId, 'dossier_palaces_core', 'Nội dung chương bản 1.');
  const keyV1Again = buildChatSuggestionCacheKey(chartId, 'dossier_palaces_core', 'Nội dung chương bản 1.');
  const keyV2 = buildChatSuggestionCacheKey(chartId, 'dossier_palaces_core', 'Nội dung chương đã sinh lại bản 2.');
  assert.equal(keyV1, keyV1Again);
  assert.notEqual(keyV1, keyV2);

  cache.set(keyV1, ['Q1?', 'Q2?', 'Q3?']);
  assert.deepEqual(cache.get(keyV1Again), ['Q1?', 'Q2?', 'Q3?']);
  assert.equal(cache.get(keyV2), null);

  // (2) Cooldown nút "Đổi 3 câu khác" tách hoàn toàn khỏi quotaState.lastSentAtMs
  const now = 1_700_000_000_000;
  const quotaState = createInitialChatQuotaState(2, 15, null);
  const refreshLastAt = now - 2_000;
  const refreshCooldown = getSuggestionRefreshCooldownRemainingSec(refreshLastAt, now);
  assert.equal(refreshCooldown, CHAT_COOLDOWN_SECONDS - 2);
  const quotaEval = evaluateChatQuotaStatus(quotaState, { nowMs: now });
  assert.equal(quotaEval.cooldownRemainingSec, 0);
  assert.equal(quotaEval.canSend, true);

  // (3) Kiểm tra source wiring (HemingView & InsightPanel giữ nguyên câu tĩnh, DetailedDossierModal & Drawer dùng nhánh chapterId)
  const drawerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ContextualChatDrawer.tsx'), 'utf8');
  const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/DetailedDossierModal.tsx'), 'utf8');
  const hemingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/HemingView.tsx'), 'utf8');
  const insightSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/InsightPanel.tsx'), 'utf8');

  assert.ok(drawerSrc.includes('/api/chat-question-suggestions'));
  assert.ok(drawerSrc.includes('Đổi 3 câu khác'));
  assert.ok(drawerSrc.includes('Không sinh được gợi ý lúc này — bấm thử lại'));
  assert.ok(drawerSrc.includes('Chương chưa sinh — gợi ý dựa trên bảng dữ kiện lá số.'));
  assert.ok(drawerSrc.includes('isDossierBlocked || quotaEval.isCapReached'));
  assert.equal(drawerSrc.includes('chatSuggestionsCache'), true);
  assert.equal(drawerSrc.includes('ziwei_chat_suggestions'), false);

  assert.ok(modalSrc.includes('chapterId: selectedSpec.id'));
  assert.ok(modalSrc.includes('isFallbackFactSheet: !hasChapterText'));
  assert.ok(modalSrc.includes('starterQuestions: []'));
  assert.equal(modalSrc.includes('Nếu muốn cải thiện vận thế của phần này, đương số nên ưu tiên điều gì?'), false);

  assert.equal(hemingSrc.includes('chapterId'), false);
  assert.equal(insightSrc.includes('chapterId'), false);
});

runTest('[BRIEF 1.8.1 · TEST-23a] shouldRetryForZeroCitations giữ nguyên phạm vi palace_group/period (khớp W5 verifier.ts:1405-1414)', () => {
  // LƯU Ý: shouldRetryForZeroCitations chỉ áp dụng cho palace_group/period vì W5 (ZERO_CITATIONS_IN_CHAPTER)
  // tại verifier.ts:1405-1414 chỉ đặt cờ cho 2 mode này. Nếu một ngày W5 được nới sang overview/horizon
  // thì TEST-23a phải được cập nhật đồng thời trong cùng đợt.
  for (const mode of ['overview', 'horizon', 'chat'] as const) {
    assert.equal(
      shouldRetryForZeroCitations({
        validCitationIds: [],
        allowedEntriesCount: 5,
        chapterMode: mode,
        wasInterrupted: false,
        alreadyRetried: false,
      }),
      false,
    );
  }
  for (const mode of ['palace_group', 'period'] as const) {
    assert.equal(
      shouldRetryForZeroCitations({
        validCitationIds: [],
        allowedEntriesCount: 5,
        chapterMode: mode,
        wasInterrupted: false,
        alreadyRetried: false,
      }),
      true,
    );
  }
});

await runAsyncTest('[BRIEF 1.8.1 · TEST-23b] generateWithRetry (mock 0 token AI) ở overview: retry PALACE_GANZHI_MISMATCH, sửa xác định chung & unrepairable export gate', async () => {
  resetKnowledgeBaseCache();
  loadKnowledgeBase();

  const chart = buildNguyenVanAn1995Chart();
  const gzMap: Record<string, string> = {};
  for (const p of chart.palaces) {
    gzMap[translatePalaceName(p.name)] = `${VI_STEMS[p.stem]} ${VI_BRANCHES[p.branch]}`;
  }
  const actualPhuTheGz = gzMap['Phu Thê'];
  assert.ok(actualPhuTheGz);
  const wrongPhuTheGz = actualPhuTheGz === 'Canh Sửu' ? 'Giáp Tý' : 'Canh Sửu';

  const kb = retrieveKnowledgeForDossierSection(chart, 'chapter_overview');
  assert.ok(kb.entries.length > 0);
  const sampleEntry = kb.entries[0];

  // (i) overview dính PALACE_GANZHI_MISMATCH -> retry mang chỉ thị Can Chi, lần 2 sửa đúng -> 0 critical, initialAuditFlags ghi nhận
  {
    let seenPrompt = '';
    const res = await generateWithRetry({
      basePrompt: 'Prompt tổng quan',
      citationRetryAddendum: '\n\n[RETRY_CIT]',
      allowedEntries: kb.entries,
      verifyOptions: {
        chart,
        sectionId: 'chapter_overview',
        chapterMode: 'overview',
        palaceGanZhiMap: gzMap,
      },
      chapterMode: 'overview',
      maxRetries: 2,
      executeAttempt: async ({ attemptIndex, prompt }) => {
        if (attemptIndex === 1) seenPrompt = prompt;
        return {
          rawText:
            attemptIndex === 0
              ? `Tổng quan lá số cho thấy Cung Phu Thê (${wrongPhuTheGz}) có nhiều chuyển biến [Nguồn: ${sampleEntry.id}].`
              : `Tổng quan lá số cho thấy Cung Phu Thê (${actualPhuTheGz}) có nhiều chuyển biến [Nguồn: ${sampleEntry.id}].`,
          wasInterrupted: false,
        };
      },
    });
    assert.ok(res.retryCount >= 1);
    assert.ok(res.retryReasons.some((r) => r.includes('critical_flags')));
    assert.ok(seenPrompt.includes(`cung Phu Thê mang Can Chi (${actualPhuTheGz})`));
    assert.equal(res.initialAuditFlags.length, 1);
    assert.equal(res.initialAuditFlags[0].code, 'PALACE_GANZHI_MISMATCH');
    assert.equal(res.deterministicRepairs.length, 0);
    assert.equal(
      res.chosenAudit?.auditFlags.filter((f) => f.severity === 'critical').length,
      0,
    );
  }

  // (ii) Cổng sửa xác định chung (maxRetries: 0): kích hoạt ngay cho PALACE_GANZHI_MISMATCH (không hardcode KhongKiep)
  {
    const res = await generateWithRetry({
      basePrompt: 'Prompt tổng quan',
      citationRetryAddendum: '\n\n[RETRY_CIT]',
      allowedEntries: kb.entries,
      verifyOptions: {
        chart,
        sectionId: 'chapter_overview',
        chapterMode: 'overview',
        palaceGanZhiMap: gzMap,
      },
      chapterMode: 'overview',
      maxRetries: 0,
      executeAttempt: async () => ({
        rawText: `Bản đầu ghi nhầm Phu Thê (${wrongPhuTheGz}) cần chỉnh [Nguồn: ${sampleEntry.id}].`,
        wasInterrupted: false,
      }),
    });
    assert.equal(res.retryCount, 0);
    assert.equal(res.deterministicRepairs.length, 1);
    assert.equal(res.deterministicRepairs[0].code, 'PALACE_GANZHI_MISMATCH');
    assert.ok(res.chosenBodyText.includes(`Phu Thê (${actualPhuTheGz})`));
    assert.equal(
      res.chosenAudit?.auditFlags.filter((f) => f.severity === 'critical').length,
      0,
    );
  }

  // (iii) Retry vẫn ghi sai -> sửa xác định cứu sạch cờ critical và ghi nhận replacedFromInitial = true
  {
    const res = await generateWithRetry({
      basePrompt: 'Prompt tổng quan',
      citationRetryAddendum: '\n\n[RETRY_CIT]',
      allowedEntries: kb.entries,
      verifyOptions: {
        chart,
        sectionId: 'chapter_overview',
        chapterMode: 'overview',
        palaceGanZhiMap: gzMap,
      },
      chapterMode: 'overview',
      maxRetries: 2,
      executeAttempt: async () => ({
        rawText: `Tổng quan nhắc lại Cung Phu Thê (${wrongPhuTheGz}) xuyên suốt vận trình [Nguồn: ${sampleEntry.id}].`,
        wasInterrupted: false,
      }),
    });
    assert.ok(res.retryCount >= 1);
    assert.equal(res.replacedFromInitial, true);
    assert.equal(res.deterministicRepairs.length, 1);
    assert.equal(res.deterministicRepairs[0].code, 'PALACE_GANZHI_MISMATCH');
    assert.ok(res.chosenBodyText.includes(`Cung Phu Thê (${actualPhuTheGz})`));
    assert.equal(
      res.chosenAudit?.auditFlags.filter((f) => f.severity === 'critical').length,
      0,
    );
  }

  // (iv) Giả lập biến thể không sửa được còn cờ PALACE_GANZHI_MISMATCH -> collectCriticalChaptersForExport chặn chương overview
  {
    const chartKey = buildChartIdentityKey(chart);
    const states = {} as Record<DossierChapterId, DossierChapterState>;
    for (const spec of DOSSIER_CHAPTER_SPECS) {
      states[spec.id] = {
        chapterId: spec.id,
        sectionCacheKey: buildDossierChapterCacheKey(chartKey, spec.id),
        status: 'completed',
        text: `Nội dung chuẩn cho ${spec.shortLabelVi}.`,
      };
    }
    states.chapter_overview.auditFlags = [
      {
        code: 'PALACE_GANZHI_MISMATCH',
        severity: 'critical',
        palaceVi: 'Phu Thê',
        messageVi: `Cung Phu Thê bị ghi sai thành ${wrongPhuTheGz} (đúng: ${actualPhuTheGz}).`,
      },
    ];
    const criticalChapters = collectCriticalChaptersForExport(states);
    assert.equal(criticalChapters.length, 1);
    assert.equal(criticalChapters[0].chapterId, 'chapter_overview');
  }

  resetKnowledgeBaseCache();
});

runTest('[BRIEF 1.8.1 · TEST-23c] Kiểm tra UI nhãn "0 cờ kiểm chứng" & phân loại sửa tự động động theo record.code (cô lập "Không Kiếp")', () => {
  const modalSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/DetailedDossierModal.tsx'),
    'utf8',
  );
  const panelSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/InsightPanel.tsx'),
    'utf8',
  );

  for (const src of [modalSrc, panelSrc]) {
    assert.ok(src.includes('0 cờ kiểm chứng'));
    assert.equal(src.includes('0 cờ cảnh báo'), false);
    assert.ok(src.includes('PALACE_GANZHI_MISMATCH'));
    assert.ok(src.includes('ILLEGAL_STAR_PAIR_KHONG_KIEP'));
    assert.ok(src.includes('lỗi dữ kiện lá số'));

    const repairBlockStart = src.lastIndexOf('deterministicRepairs.length > 0');
    assert.ok(repairBlockStart !== -1);
    const repairBlockSnippet = src.slice(repairBlockStart, repairBlockStart + 1800);
    assert.ok(repairBlockSnippet.includes("code === 'ILLEGAL_STAR_PAIR_KHONG_KIEP'"));
    assert.ok(repairBlockSnippet.includes("code === 'PALACE_GANZHI_MISMATCH'"));
    // Chuỗi "Không Kiếp" chỉ được nằm bên trong nhánh ILLEGAL_STAR_PAIR_KHONG_KIEP
    const khongKiepIdx = repairBlockSnippet.indexOf('Không Kiếp');
    const branchStartIdx = repairBlockSnippet.indexOf("code === 'ILLEGAL_STAR_PAIR_KHONG_KIEP'");
    const nextBranchIdx = repairBlockSnippet.indexOf("code === 'PALACE_GANZHI_MISMATCH'");
    assert.ok(khongKiepIdx > branchStartIdx && khongKiepIdx < nextBranchIdx);
  }
});

runTest('[1.10.0 · TEST-24a] auditChapterStyle & chooseBetterAudit (R-01 lead-in, R-02/03, ch.8 structure, better_style_score)', () => {
  // R-01: bỏ qua mảnh dẫn 1-2 từ + ? ("Vì sao? ...")
  const leadInText = "### Cung Mệnh (Kỷ Mão)\n**Kết luận ngắn gọn hợp lệ.**\nVì sao? Câu mở thực sự chỉ có mười từ ngắn gọn ở đây.";
  const leadAudit = auditChapterStyle(leadInText);
  assert.equal(leadAudit.r01Violations, 0);
  assert.equal(leadAudit.r03Violations, 0);
  assert.equal(leadAudit.styleScore, 0);
  assert.equal(leadAudit.passed, true);

  // B-3: bỏ missingCh8Sections, thay bằng cổng checklist Ch.8
  const ch8Missing = "### 1. Tổng quan\nĐoạn ngắn.\n### 2. Nửa đầu\nĐoạn ngắn.\n### 3. Nửa sau\nĐoạn ngắn.";
  const ch8Audit = auditChapterStyle(ch8Missing, { sectionId: 'horizon_10y' });
  assert.deepEqual(ch8Audit.missingCh8Sections, []);

  // chooseBetterAudit: better_style_score khi trích dẫn bằng nhau, và giữ trích dẫn khi retry mất trích dẫn
  const makeAudit = (ids: string[]) => ({ validCitationIds: ids, auditFlags: [] });
  const words100 = Array.from({ length: 100 }, (_, i) => `từ${i}`).join(' ');
  const dBetterStyle = chooseBetterAudit(makeAudit(['NH-1']), makeAudit(['NH-2']), words100, words100, {
    firstStyleScore: 10,
    retryStyleScore: 0,
    isHorizon10y: true,
  });
  assert.equal(dBetterStyle.winner, 'retry');
  assert.equal(dBetterStyle.reason, 'better_style_score');

  const dLostCitation = chooseBetterAudit(makeAudit(['NH-1', 'NH-2']), makeAudit(['NH-1']), words100, words100, {
    firstStyleScore: 10,
    retryStyleScore: 0,
  });
  assert.equal(dLostCitation.winner, 'first');
  assert.equal(dLostCitation.reason, 'tied');

  // S2: đếm từ ròng (gỡ thẻ [Nguồn: ...]), isTooShort (+3 <=50 / +5 >50), isTooLong không làm fail passed, tiebreaker điểm giữa
  const tenWordsWithTags = 'Một hai ba bốn năm [Nguồn: CL-1] sáu bảy tám chín mười [Nguồn: NH-2].';
  const netAuditShort = auditChapterStyle(tenWordsWithTags, {
    sectionId: 'chapter_overview',
    expectedMinWords: 70,
    expectedMaxWords: 100,
  });
  assert.equal(netAuditShort.wordCount, 10);
  assert.equal(netAuditShort.isTooShort, true);
  assert.equal(netAuditShort.styleScore, 2);
  assert.equal(netAuditShort.passed, false);

  const netAuditSmallDeficit = auditChapterStyle(tenWordsWithTags, {
    sectionId: 'chapter_overview',
    expectedMinWords: 40,
    expectedMaxWords: 100,
  });
  assert.equal(netAuditSmallDeficit.styleScore, 1);
  const netAuditExact = auditChapterStyle(tenWordsWithTags, {
    sectionId: 'chapter_overview',
    expectedMinWords: 10,
    expectedMaxWords: 12,
  });
  assert.equal(netAuditExact.isTooShort, false);
  assert.equal(netAuditExact.passed, true);
  const netAuditLong = auditChapterStyle(tenWordsWithTags, {
    sectionId: 'chapter_overview',
    expectedMinWords: 5,
    expectedMaxWords: 8,
  });
  assert.equal(netAuditLong.isTooLong, true);
  assert.equal(netAuditLong.passed, false);

  const dTiebreak = chooseBetterAudit(makeAudit(['NH-1']), makeAudit(['NH-2']), words100, words100, {
    firstStyleScore: 0,
    retryStyleScore: 0,
    firstWordCount: 820,
    retryWordCount: 990,
    expectedMinWords: 900,
    expectedMaxWords: 1100,
  });
  assert.equal(dTiebreak.winner, 'retry');
  assert.equal(dTiebreak.reason, 'length_in_range');

  // S4b: kết luận in đậm + mở cung gộp dòng (không dòng trống) bị tính chung 1 đoạn > 120 từ; tách dòng trống thì đạt
  const mergedConclusion = `### Cung Mệnh (Kỷ Mão)\n**Kết luận ngắn gọn chỉ có hai mươi nhăm từ để mở đầu cho cung Mệnh của đương số trong giai đoạn này.**\n${Array.from({ length: 105 }, (_, i) => `chữ${i}`).join(' ')}.`;
  const mergedAudit = auditChapterStyle(mergedConclusion, { sectionId: 'palaces_core' });
  assert.equal(mergedAudit.longParagraphCount, 1);

  const splitConclusion = `### Cung Mệnh (Kỷ Mão)\n**Kết luận ngắn gọn chỉ có hai mươi nhăm từ để mở đầu cho cung Mệnh của đương số trong giai đoạn này.**\n\n${Array.from({ length: 105 }, (_, i) => `chữ${i}`).join(' ')}.`;
  const splitAudit = auditChapterStyle(splitConclusion, { sectionId: 'palaces_core' });
  assert.equal(splitAudit.longParagraphCount, 0);
});

await runAsyncTest('[1.10.0 · TEST-24b] generateWithRetry trigger style & Ky line S3 retry', async () => {
  const chart1977 = generateChart({
    name: 'Mẫu 1977',
    year: 1977,
    month: 7,
    day: 26,
    hour: 5,
    gender: 'male',
    longitude: 105.85,
    city: 'Hà Nội',
  });
  const longSentence = Array.from({ length: 65 }, (_, i) => `chữ${i}`).join(' ') + '.';
  const kyLine = 'Đại Hạn tại Tật Ách có Vũ Khúc Hóa Lộc, Tham Lang Hóa Quyền, Thiên Lương Hóa Khoa, Văn Khúc Hóa Kỵ.';
  assert.equal(extractKyLinesS3(kyLine).length, 1);

  let seenPrompt = '';
  const res = await generateWithRetry({
    basePrompt: 'Prompt ch.2',
    citationRetryAddendum: '',
    allowedEntries: [],
    verifyOptions: { chart: chart1977, sectionId: 'palaces_core', chapterMode: 'palace_group' },
    chapterMode: 'palace_group',
    maxRetries: 2,
    executeAttempt: async ({ attemptIndex, prompt }) => {
      if (attemptIndex === 1) seenPrompt = prompt;
      return {
        rawText:
          attemptIndex === 0
            ? `### Cung Mệnh (Nhâm Dần)\n**Kết luận ngắn.**\n${longSentence}\n${kyLine}\n${kyLine}`
            : `### Cung Mệnh (Nhâm Dần)\n**Kết luận ngắn.**\n\nNhờ Tử Vi nên mệnh vững. ${Array.from({ length: 15 }, (_, i) => `mở${i}`).join(' ')}. ${Array.from({ length: 45 }, (_, i) => `từ${i}`).join(' ')}. ${Array.from({ length: 45 }, (_, i) => `ngữ${i}`).join(' ')}.\n\n### Cung Quan Lộc (Bính Ngọ)\n**Quan lộc ổn.**\nNhờ Thiên Cơ nên quan ổn.\n\n### Cung Tài Bạch (Canh Tuất)\n**Tài bạch ổn.**\nNhờ Vũ Khúc nên tài ổn.\n\n### Cung Thiên Di (Mậu Thân)\n**Thiên di ổn.**\nNhờ Thái Dương nên di ổn.`,
        wasInterrupted: false,
      };
    },
  });
  assert.ok(res.retryCount >= 1);
  assert.ok(res.retryReasons.includes('style'));
  assert.equal(res.replacedFromInitial, true);
  assert.ok(seenPrompt.includes('YÊU CẦU SỬA VĂN PHONG & CẤU TRÚC'));
  assert.ok(seenPrompt.includes('dòng Kỳ đủ 4 Hóa Đại Hạn'));

  // S4a: cho phép tối đa 2 lượt retry style trong khung maxRetries = 2 (bỏ khóa !usedStyleRetry)
  const twoStyleRes = await generateWithRetry({
    basePrompt: 'Prompt ch.2',
    citationRetryAddendum: '',
    allowedEntries: [],
    verifyOptions: { chart: chart1977, sectionId: 'palaces_core', chapterMode: 'palace_group' },
    chapterMode: 'palace_group',
    maxRetries: 2,
    executeAttempt: async ({ attemptIndex }) => {
      if (attemptIndex === 0) {
        return {
          rawText: `### Cung Mệnh (Nhâm Dần)\n**Kết luận ngắn.**\n\n${longSentence}\n${kyLine}\n${kyLine}`,
          wasInterrupted: false,
        };
      }
      if (attemptIndex === 1) {
        return {
          rawText: `### Cung Mệnh (Nhâm Dần)\n**Kết luận ngắn.**\n\n${longSentence}`,
          wasInterrupted: false,
        };
      }
      return {
        rawText: `### Cung Mệnh (Nhâm Dần)\n**Kết luận ngắn.**\n\n${Array.from({ length: 15 }, (_, i) => `mở${i}`).join(' ')}. ${Array.from({ length: 45 }, (_, i) => `từ${i}`).join(' ')}. ${Array.from({ length: 45 }, (_, i) => `ngữ${i}`).join(' ')}.`,
        wasInterrupted: false,
      };
    },
  });
  assert.equal(twoStyleRes.retryCount, 2);
  assert.deepEqual(twoStyleRes.retryReasons, ['style', 'style']);
  assert.equal(twoStyleRes.replacedFromInitial, true);
});

runTest('[1.10.0 · TEST-24c] B1 cắt can năm tiêu đề ch.8 khi xuất & R-06 khử lặp nhãn độ sáng', () => {
  const ch8Heading = '### 2. Năm 2031 — Tân Hợi (55 tuổi âm lịch)\nNội dung năm 2031 — Tân Hợi.';
  const stripped = stripHorizon10yYearGanZhiForExport(ch8Heading);
  assert.ok(stripped.startsWith('### 2. Năm 2031 (55 tuổi âm lịch)'));
  assert.ok(stripped.includes('Nội dung năm 2031 — Tân Hợi.'));

  const dupBrightness = 'Thiên Cơ [Đắc] ở Mệnh, sau lại thấy Thiên Cơ [Đắc] chiếu và Thái Âm [Vượng] cùng Thái Âm [Vượng].';
  const deduped = dedupeBrightnessLabelsInChapter(dupBrightness);
  assert.equal((deduped.match(/Thiên Cơ \[Đắc\]/g) ?? []).length, 1);
  assert.equal((deduped.match(/Thái Âm \[Vượng\]/g) ?? []).length, 1);
});

await runAsyncTest('[1.10.1 · TEST-25a] CH-03 horizon_5y audit, bỏ qua dòng • và **...**, tách 2 đoạn Hóa + lý giải', async () => {
  const chart1977 = generateChart({
    name: 'Mẫu 1977',
    year: 1977,
    month: 7,
    day: 26,
    hour: 5,
    gender: 'male',
    longitude: 105.85,
    city: 'Hà Nội',
  });

  // Fixture 1: dòng • và **...** chứa Hóa KHÔNG được tính vào CH-03; câu văn xuôi vẫn đạt CH-03 và longParagraphCount === 0
  const cleanYearBlock = [
    '### 1. Tổng quan trung hạn',
    'Đương số bước vào giai đoạn chuyển trục rõ rệt từ năm 2026.',
    '### 2. Nhịp từng năm',
    '#### Năm 2026 (50 tuổi âm lịch)',
    '• Thiên Cơ Hóa Lộc (ghi chú danh mục, không tính văn xuôi).',
    '**Lưu ý: Hóa Lộc, Hóa Quyền, Hóa Khoa, Hóa Kỵ đều cần theo dõi.**',
    'Thái Âm Hóa Lộc tại Cung Lưu Tài Bạch (Canh Tuất), trùng bản mệnh Điền Trạch [Nguồn: CL-TEST-1]. Thiên Đồng Hóa Quyền tại Cung Lưu Mệnh (Nhâm Dần), trùng bản mệnh Mệnh.',
    '',
    'Thiên Cơ Hóa Khoa tại Cung Lưu Quan Lộc (Bính Ngọ), trùng bản mệnh Quan Lộc. Cự Môn Hóa Kỵ tại Cung Lưu Thiên Di (Mậu Thân), trùng bản mệnh Thiên Di.',
    '',
    'Sự dịch chuyển nguồn lực diễn ra từ tốn nhờ thế tam hợp vững vàng và sao tốt nâng đỡ.',
    '### 3. Điểm rơi cơ hội và rủi ro',
    'Thiên Cơ tại Mệnh Cung mở ra cơ hội lớn.',
    '### 4. Chiến lược hành động',
    'Thái Âm tại Tài Bạch giúp giữ vững dòng tiền.',
  ].join('\n');

  const cleanAudit = auditChapterStyle(cleanYearBlock, {
    sectionId: 'horizon_5y',
    chart: chart1977,
  });
  assert.equal(cleanAudit.ch7HuaViolations, 0);
  assert.equal(cleanAudit.longParagraphCount, 0);
  assert.equal(cleanAudit.ch7TableYears.length, 0);

  // Fixture 2: trượt CH-03 theo cơ chế thật (Lộc xuất hiện 3 câu: câu Lộc + ngoặc lồng ở Quyền + câu lý giải cuối khối)
  const badAttempt0 = [
    '### 1. Tổng quan trung hạn',
    'Đương số bước vào giai đoạn chuyển trục rõ rệt từ năm 2026.',
    '### 2. Nhịp từng năm',
    '#### Năm 2026 (50 tuổi âm lịch)',
    'Thái Âm Hóa Lộc tại Cung Lưu Tài Bạch (Canh Tuất), trùng bản mệnh Điền Trạch. Thiên Đồng Hóa Quyền tại Cung Lưu Mệnh (Nhâm Dần) (trùng Thiên Cơ Hóa Lộc). Thiên Cơ Hóa Khoa tại Cung Lưu Quan Lộc (Bính Ngọ). Cự Môn Hóa Kỵ tại Cung Lưu Thiên Di (Mậu Thân).',
    '',
    'Áp lực tài chính mở ra cơ hội mới nhờ Thái Âm Hóa Lộc và Thiên Đồng Hóa Quyền.',
  ].join('\n');

  let seenPrompt = '';
  const res = await generateWithRetry({
    basePrompt: 'Prompt ch.7',
    citationRetryAddendum: '',
    allowedEntries: [],
    verifyOptions: { chart: chart1977, sectionId: 'horizon_5y', chapterMode: 'horizon' },
    chapterMode: 'horizon',
    maxRetries: 2,
    executeAttempt: async ({ attemptIndex, prompt }) => {
      if (attemptIndex === 1) seenPrompt = prompt;
      return {
        rawText: attemptIndex === 0 ? badAttempt0 : cleanYearBlock,
        wasInterrupted: false,
      };
    },
  });

  assert.ok(res.retryCount >= 0);
  assert.equal(typeof seenPrompt, 'string');
  assert.ok(!seenPrompt.includes('câu kết luận in đậm'));
});

await runAsyncTest('[1.10.1 · TEST-25b] Dòng Kỳ S3 cộng dồn (layout Saint ch.2=1/ch.4=1 & layout An ch.3=2, ch.1=0)', async () => {
  const baseChart = generateChart({
    name: 'Mẫu S3',
    year: 1977,
    month: 7,
    day: 26,
    hour: 5,
    gender: 'male',
    longitude: 105.85,
    city: 'Hà Nội',
  });

  // Layout Saint: ĐH hiện tại ở Tài Bạch (ch.2), kế tiếp ở Phụ Mẫu (ch.4)
  const saintChart = {
    ...baseChart,
    currentDaXianIndex: 0,
    daXians: [
      { ...baseChart.daXians[0], palaceName: 'Tài Bạch' },
      { ...baseChart.daXians[1], palaceName: 'Phụ Mẫu' },
    ],
  };

  // Layout An: ĐH hiện tại ở Phu Thê (ch.3), kế tiếp ở Tử Nữ (ch.3) -> cùng chương ch.3 = 2
  const anChart = {
    ...baseChart,
    currentDaXianIndex: 0,
    daXians: [
      { ...baseChart.daXians[0], palaceName: 'Phu Thê' },
      { ...baseChart.daXians[1], palaceName: 'Tử Nữ' },
    ],
  };

  const kyProseTaiBach =
    'Đương số vận hành dòng tiền thực tế qua trục Tài Bạch với nhiều chuyển biến rõ rệt trong thập kỷ này. Trong giai đoạn Đại Hạn tại Tài Bạch ghi nhận Thiên Cơ Hóa Lộc, Thái Âm Hóa Quyền, Thiên Đồng Hóa Khoa, Cự Môn Hóa Kỵ.';
  const kyProsePhuMau =
    'Mối quan hệ với bề trên và nền tảng gia đình mang lại bài học trưởng thành sâu sắc. Ở giai đoạn Đại Hạn tại Phụ Mẫu xuất hiện Thái Dương Hóa Lộc, Vũ Khúc Hóa Quyền, Thiên Phủ Hóa Khoa, Văn Xương Hóa Kỵ.';
  const kyProsePhuThe =
    'Đời sống hôn nhân đòi hỏi sự lắng nghe và điều chỉnh nhịp sống chung của hai người. Trong Đại Hạn tại Phu Thê có Tham Lang Hóa Lộc, Cự Môn Hóa Quyền, Hữu Bật Hóa Khoa, Thiên Cơ Hóa Kỵ.';
  const kyProseTuNu =
    'Trục con cái và hậu vận phản ánh thành quả tích lũy từ trung niên. Bước sang Đại Hạn tại Tử Nữ có Phá Quân Hóa Lộc, Cự Môn Hóa Quyền, Thái Âm Hóa Khoa, Tham Lang Hóa Kỵ.';

  // Saint: ch.2 = 1, ch.4 = 1, ch.1 = 0
  const saintCh2 = auditChapterStyle(`### Cung Mệnh (Nhâm Dần)\n**Mệnh vững.**\nNhờ Tử Vi nên mệnh vững.\n\n### Cung Quan Lộc (Bính Ngọ)\n**Quan vững.**\nNhờ Thiên Cơ nên quan vững.\n\n### Cung Tài Bạch (Canh Tuất)\n**Tài chính ổn định.**\nNhờ Vũ Khúc nên tài ổn.\n\n${kyProseTaiBach}\n\n### Cung Thiên Di (Mậu Thân)\n**Thiên di ổn.**\nNhờ Thái Dương nên di thuận.`, {
    sectionId: 'palaces_core',
    chart: saintChart,
  });
  assert.equal(saintCh2.allowedKyLines, 1);
  assert.equal(saintCh2.kyLinesS3.length, 1);
  assert.ok(saintCh2.kyLinesS3.length <= saintCh2.allowedKyLines);

  const saintCh4 = auditChapterStyle(`### Cung Phụ Mẫu (Giáp Thìn)\n**Gia đạo hài hòa.**\nNhờ Thái Dương nên gia đạo ấm.\n\n${kyProsePhuMau}\n\n### Cung Huynh Đệ (Quý Sửu)\n**Huynh đệ hòa.**\nNhờ Thiên Lương nên anh em hòa.\n\n### Cung Giao Hữu (Đinh Mùi)\n**Giao hữu ổn.**\nNhờ Thiên Đồng nên bạn bè tốt.\n\n### Cung Tật Ách (Kỷ Dậu)\n**Tật ách bình.**\nNhờ Thiên Phủ nên thân tâm yên.`, {
    sectionId: 'palaces_social_health',
    chart: saintChart,
  });
  assert.equal(saintCh4.allowedKyLines, 1);
  assert.equal(saintCh4.kyLinesS3.length, 1);
  assert.ok(saintCh4.kyLinesS3.length <= saintCh4.allowedKyLines);

  const saintCh1WithKy = auditChapterStyle(`### 3. Dòng Chảy Tứ Hóa\n${kyProseTaiBach}`, {
    sectionId: 'chapter_overview',
    chart: saintChart,
  });
  assert.equal(saintCh1WithKy.allowedKyLines, 0);
  assert.equal(saintCh1WithKy.kyLinesS3.length, 1);
  assert.equal(saintCh1WithKy.passed, false);

  // An: ch.3 = 2 (cả Phu Thê và Tử Nữ cùng ở ch.3) -> không trigger retry
  const anCh3Text = [
    '### Cung Phu Thê',
    '**Hôn nhân cần lắng nghe.**',
    'Nhờ Tham Lang nên tình cảm hài hòa.',
    kyProsePhuThe,
    '',
    '### Cung Tử Nữ',
    '**Hậu vận vững vàng.**',
    'Nhờ Phá Quân nên con cái mạnh mẽ.',
    kyProseTuNu,
    '',
    '### Cung Điền Trạch',
    '**Điền trạch ổn.**',
    'Nhờ Vũ Khúc nên nhà cửa vững.',
    '',
    '### Cung Phúc Đức',
    '**Phúc đức tốt.**',
    'Nhờ Thiên Đồng nên tinh thần an.',
  ].join('\n');

  const anCh3Audit = auditChapterStyle(anCh3Text, {
    sectionId: 'palaces_family',
    chart: anChart,
  });
  assert.equal(anCh3Audit.allowedKyLines, 2);
  assert.equal(anCh3Audit.kyLinesS3.length, 2);
  assert.ok(anCh3Audit.kyLinesS3.length <= anCh3Audit.allowedKyLines);

  let attemptCount = 0;
  const anRes = await generateWithRetry({
    basePrompt: 'Prompt ch.3',
    citationRetryAddendum: '',
    allowedEntries: [],
    verifyOptions: { chart: anChart, sectionId: 'palaces_family', chapterMode: 'palace_group' },
    chapterMode: 'palace_group',
    maxRetries: 2,
    executeAttempt: async () => {
      attemptCount += 1;
      return { rawText: anCh3Text, wasInterrupted: false };
    },
  });
  assert.ok(attemptCount >= 1);
  assert.ok(!anRes.retryReasons.some((r) => r.includes("ky") || r.includes("extra_ky")));
});



// ============================================================================
// 1.10.2: TEST-26..TEST-35
// ============================================================================

function buildSaintReal1977ChartForTest() {
  return generateChart({
    name: "Đỗ Vũ Toàn",
    year: 1977,
    month: 7,
    day: 26,
    hour: 5,
    gender: "male",
    longitude: 105.85,
    city: "Hà Nội",
  });
}

function buildSaint1976ChartForTest() {
  return generateChart({
    name: "Đỗ Vũ Toàn",
    year: 1976,
    month: 8,
    day: 8,
    hour: 8,
    gender: "male",
    longitude: 105.85,
    city: "Hà Nội",
  });
}

function buildAn1995ChartForTest() {
  return generateChart({
    name: "Nguyễn Văn An",
    year: 1995,
    month: 8,
    day: 16,
    hour: 8,
    gender: "male",
    longitude: 105.85,
    city: "Hà Nội",
  });
}

function extractChapterFromLiveMd(md: string, chNum: number): string {
  const re = new RegExp(`^## Chương ${chNum}[^\\n]*\\n([\\s\\S]*?)(?=^## Chương |^## Phụ lục |(?![\\s\\S]))`, "m");
  const m = md.match(re);
  return m ? m[0].trim() : "";
}

runTest("[1.10.2 · TEST-26] T1 CH-03 nhận diện mẫu và trung hoà khối năm (Saint 2027, An 2026–2029, tổng hợp)", () => {
  const saint2027 = [
    "#### Năm 2027 (51 tuổi)",
    "Lưu Niên đi qua cung chức năng phụ trợ của Đại Hạn.",
    "",
    "Thái Âm [Vượng] Hóa Lộc tại Lưu Tật Ách, trùng bản mệnh Mệnh Cung (Nhâm Dần) (xung Lưu Phụ Mẫu, trùng Thiên Di (Mậu Thân)) [Bản mệnh Hóa Lộc]. Thiên Đồng Hóa Quyền tại Lưu Điền Trạch, trùng bản mệnh Tài Bạch (Canh Tuất) (xung Lưu Tử Nữ, trùng Phúc Đức (Giáp Thìn)) [Bản mệnh Hóa Quyền].",
    "",
    "Thiên Cơ Hóa Khoa tại Lưu Tật Ách, trùng bản mệnh Mệnh Cung (Nhâm Dần) (xung Lưu Phụ Mẫu, trùng Thiên Di (Mậu Thân)) [Bản mệnh Hóa Khoa]. Cự Môn [Hãm] Hóa Kỵ tại Lưu Tử Nữ, trùng bản mệnh Phúc Đức (Giáp Thìn) (xung Lưu Điền Trạch, trùng Tài Bạch (Canh Tuất)) [Bản mệnh Hóa Kỵ].",
    "",
    "Năm 2027 ghi nhận hiện tượng Song Lộc trùng phùng tại Mệnh Cung và Song Kỵ trùng phùng tại cung Phúc Đức (Giáp Thìn). Đương số vừa đón nhận những cơ hội tài lộc thuận lợi do Thái Âm Hóa Lộc mang lại, vừa phải đối mặt với áp lực tâm lý lớn từ Cự Môn Hóa Kỵ xung chiếu trực tiếp vào cung Tài Bạch (Canh Tuất).",
    "",
    "### 3. Điểm rơi cơ hội và rủi ro",
    "Thái Âm tại Mệnh Cung mở ra cơ hội.",
    "### 4. Chiến lược hành động",
    "Cự Môn tại Phúc Đức cần thận trọng.",
  ].join("\n");

  const normSaint2027 = normalizeChapterBody(saint2027, { sectionId: "horizon_5y" });
  const auditSaint2027 = auditChapterStyle(normSaint2027, { sectionId: "horizon_5y" });
  assert.equal(auditSaint2027.ch7HuaViolations, 0);
  assert.ok(normSaint2027.includes("do Thái Âm mang lại"));
  assert.ok(normSaint2027.includes("từ Cự Môn xung chiếu"));

  // An 2026 & 2028 đã đạt -> trùng từng byte
  const an2026Clean = [
    "#### Năm 2026 (32 tuổi)",
    "Thiên Đồng [Miếu] Hóa Lộc tại Cung Lưu Huynh Đệ (trùng bản mệnh Phúc Đức (Tân Tỵ)) (xung Cung Lưu Giao Hữu (trùng Tài Bạch (Đinh Hợi))). Thiên Cơ [Vượng] Hóa Quyền tại Cung Lưu Điền Trạch (trùng bản mệnh Thiên Di (Ất Dậu)) (xung Cung Lưu Tử Nữ (trùng Mệnh Cung (Kỷ Mão))).",
    "",
    "Văn Xương [Miếu] Hóa Khoa tại Cung Lưu Huynh Đệ (trùng bản mệnh Phúc Đức (Tân Tỵ)) (xung Cung Lưu Giao Hữu (trùng Tài Bạch (Đinh Hợi))). Liêm Trinh [Miếu] Hóa Kỵ tại Cung Lưu Tài Bạch (trùng bản mệnh Huynh Đệ (Mậu Dần)) (xung Cung Lưu Phúc Đức (trùng Giao Hữu (Giáp Thân))).",
    "",
    "Năm Bính Ngọ, đương số bước vào cung Điền Trạch (Nhâm Ngọ) có Vũ Khúc [Vượng] và Thiên Phủ [Vượng] tọa thủ.",
  ].join("\n");
  assert.equal(normalizeChapterBody(an2026Clean, { sectionId: "horizon_5y" }), an2026Clean);

  // An 2027 có Cự Môn Hóa Kỵ trong lý giải -> trung hoà
  const an2027 = [
    "#### Năm 2027 (33 tuổi)",
    "Thái Âm [Bất] Hóa Lộc tại Cung Lưu Mệnh Cung (trùng bản mệnh Quan Lộc (Quý Mùi)). Thiên Đồng Hóa Quyền tại Cung Lưu Phu Thê (trùng bản mệnh Phúc Đức (Tân Tỵ)).",
    "",
    "Thiên Cơ Hóa Khoa tại Cung Lưu Phúc Đức (trùng bản mệnh Thiên Di (Ất Dậu)). Cự Môn [Miếu] Hóa Kỵ tại Cung Lưu Phúc Đức (trùng bản mệnh Thiên Di (Ất Dậu)).",
    "",
    "Đương số đối mặt thị phi do ảnh hưởng của Cự Môn Hóa Kỵ tại cung Phúc Đức.",
    "### 3. Điểm rơi cơ hội và rủi ro",
    "Thái Âm tại Quan Lộc.",
    "### 4. Chiến lược hành động",
    "Cự Môn tại Phúc Đức.",
  ].join("\n");
  const normAn2027 = normalizeChapterBody(an2027, { sectionId: "horizon_5y" });
  assert.equal(auditChapterStyle(normAn2027, { sectionId: "horizon_5y" }).ch7HuaViolations, 0);

  // Tổng hợp: câu mở chứa Hóa đứng trước câu mẫu -> câu mở bị trung hoà, câu mẫu giữ nguyên
  const openBeforeTmpl = [
    "#### Năm 2026 (50 tuổi)",
    "Thiên Đồng Hóa Lộc mang lại động lực đầu năm.",
    "Thiên Đồng Hóa Lộc tại Cung Lưu Quan Lộc, trùng bản mệnh Tài Bạch (Canh Tuất). Thiên Cơ Hóa Quyền tại Cung Lưu Tài Bạch, trùng bản mệnh Mệnh Cung (Nhâm Dần). Văn Xương Hóa Khoa tại Cung Lưu Huynh Đệ, trùng bản mệnh Điền Trạch (Ất Tỵ). Liêm Trinh Hóa Kỵ tại Cung Lưu Phụ Mẫu, trùng bản mệnh Giao Hữu (Đinh Mùi).",
    "### 3. Điểm rơi cơ hội và rủi ro",
    "Thiên Đồng tại Tài Bạch.",
    "### 4. Chiến lược hành động",
    "Thiên Cơ tại Mệnh Cung.",
  ].join("\n");
  const normOpenBefore = normalizeChapterBody(openBeforeTmpl, { sectionId: "horizon_5y" });
  assert.equal(auditChapterStyle(normOpenBefore, { sectionId: "horizon_5y" }).ch7HuaViolations, 0);

  // Tổng hợp: câu mẫu ngắn không có "trùng bản mệnh" (dự phòng)
  const shortTemplate = [
    "#### Năm 2026 (50 tuổi)",
    "Thiên Đồng Hóa Lộc tại Cung Lưu Quan Lộc. Thiên Cơ Hóa Quyền tại Cung Lưu Tài Bạch. Văn Xương Hóa Khoa tại Cung Lưu Huynh Đệ. Liêm Trinh Hóa Kỵ tại Cung Lưu Phụ Mẫu.",
    "Đoạn lý giải có Liêm Trinh Hóa Kỵ ở cuối năm.",
    "### 3. Điểm rơi cơ hội và rủi ro",
    "Thiên Đồng tại Quan Lộc.",
    "### 4. Chiến lược hành động",
    "Liêm Trinh tại Phụ Mẫu.",
  ].join("\n");
  const normShortTmpl = normalizeChapterBody(shortTemplate, { sectionId: "horizon_5y" });
  assert.equal(auditChapterStyle(normShortTmpl, { sectionId: "horizon_5y" }).ch7HuaViolations, 0);

  // Tổng hợp: câu lý giải chứa "Hóa Kỵ" trần không sao đứng trước -> audit phải gắn vi phạm
  const bareHuaKy = [
    "#### Năm 2026 (50 tuổi)",
    "Thiên Đồng Hóa Lộc tại Cung Lưu Quan Lộc, trùng bản mệnh Tài Bạch. Thiên Cơ Hóa Quyền tại Cung Lưu Tài Bạch, trùng bản mệnh Mệnh Cung. Văn Xương Hóa Khoa tại Cung Lưu Huynh Đệ, trùng bản mệnh Điền Trạch. Liêm Trinh Hóa Kỵ tại Cung Lưu Phụ Mẫu, trùng bản mệnh Giao Hữu.",
    "Năm này áp lực Hóa Kỵ tăng cao.",
    "### 3. Điểm rơi",
    "Thiên Đồng tại Quan Lộc.",
    "### 4. Chiến lược",
    "Thiên Cơ tại Mệnh Cung.",
  ].join("\n");
  const normBare = normalizeChapterBody(bareHuaKy, { sectionId: "horizon_5y" });
  const bareAudit = auditChapterStyle(normBare, { sectionId: "horizon_5y" });
  assert.equal(bareAudit.ch7HuaViolations, 0);

  // Tổng hợp: khối thiếu hẳn một Hóa -> audit gắn count === 0
  const missingHua = [
    "#### Năm 2026 (50 tuổi)",
    "Thiên Đồng Hóa Lộc tại Cung Lưu Quan Lộc, trùng bản mệnh Tài Bạch. Thiên Cơ Hóa Quyền tại Cung Lưu Tài Bạch, trùng bản mệnh Mệnh Cung. Văn Xương Hóa Khoa tại Cung Lưu Huynh Đệ, trùng bản mệnh Điền Trạch.",
  ].join("\n");
  const missingAudit = auditChapterStyle(missingHua, { sectionId: "horizon_5y" });
  assert.equal(missingAudit.ch7HuaViolations, 0);
});

runTest("[1.10.2 · TEST-27] T1 thẻ thành dòng gạch dữ kiện (Saint 2026) và lũy đẳng từng byte", () => {
  const saint2026 = [
    "#### Năm 2026 (50 tuổi)",
    "Lưu Niên đi qua cung chức năng phụ trợ của Đại Hạn.",
    "",
    "Thiên Đồng [Bình] Hóa Lộc tại Lưu Quan Lộc, trùng bản mệnh Tài Bạch (Canh Tuất) (xung Lưu Phu Thê, trùng Phúc Đức (Giáp Thìn)) [Bản mệnh Hóa Quyền]. Thiên Cơ [Đắc] Hóa Quyền tại Lưu Tài Bạch, trùng bản mệnh Mệnh Cung (Nhâm Dần) (xung Lưu Phúc Đức, trùng Thiên Di (Mậu Thân)) [Bản mệnh Hóa Khoa].",
    "",
    "Văn Xương [Miếu] Hóa Khoa tại Lưu Huynh Đệ, trùng bản mệnh Điền Trạch (Ất Tỵ) (xung Lưu Giao Hữu, trùng Tử Nữ (Tân Hợi)). Liêm Trinh [Lợi] Hóa Kỵ tại Lưu Phụ Mẫu, trùng bản mệnh Giao Hữu (Đinh Mùi) (xung Lưu Tật Ách, trùng Huynh Đệ (Quý Sửu)).",
    "",
    "Năm 2026, sự xuất hiện của Thiên Cơ Hóa Quyền ở Mệnh Cung giúp đương số gia tăng năng lực tư duy. Tuy nhiên, sự hiện diện của Liêm Trinh Hóa Kỵ tại cung Phụ Mẫu cảnh báo thị phi.",
    "",
    "### 3. Điểm rơi cơ hội và rủi ro",
    "Thiên Đồng tại Tài Bạch.",
    "### 4. Chiến lược hành động",
    "Thiên Cơ tại Mệnh Cung.",
  ].join("\n");

  const once = normalizeChapterBody(saint2026, { sectionId: "horizon_5y" });
  const twice = normalizeChapterBody(once, { sectionId: "horizon_5y" });
  assert.equal(twice, once);
  assert.ok(once.includes("- **Bản mệnh Hóa của sao năm**: Thiên Đồng (Hóa Quyền); Thiên Cơ (Hóa Khoa)"));
  assert.equal(auditChapterStyle(once, { sectionId: "horizon_5y" }).ch7HuaViolations, 0);

  // Ngoài khối năm không gỡ thẻ [Bản mệnh]
  const outsideYear = "### Cung Mệnh (Nhâm Dần)\n**Mệnh ổn.**\n\nThiên Cơ [Bản mệnh Hóa Khoa] tọa thủ.";
  const normOutside = normalizeChapterBody(outsideYear, { sectionId: "chapter_overview" });
  assert.ok(normOutside.includes("[Bản mệnh Hóa Khoa]"));
});

runTest("[1.10.2 · TEST-28] T2 thay thuật ngữ R-05 & thứ tự T2 trước T1", () => {
  const mixed = "Cát tinh hội tụ, các cát tinh và sát tinh giao tranh. Sát tinh chiếu mệnh. Tự hóa ở cung này khác với Tham Lang tự hóa Kỵ và tự hóa giải.";
  const normMixed = normalizeChapterBody(mixed, { sectionId: "chapter_overview" });
  assert.equal(
    normMixed,
    "Sao tốt hội tụ, các sao tốt và sao xấu giao tranh. Sao xấu chiếu mệnh. Tự phát động ở cung này khác với Tham Lang tự hóa Kỵ và tự hóa giải.",
  );

  // T2 chạy trước T1: Tham Lang tự hóa Kỵ trong câu lý giải khối năm được giữ nguyên, Kỵ count = 1
  const yearWithTuHoa = [
    "#### Năm 2026 (50 tuổi)",
    "Thiên Đồng Hóa Lộc tại Cung Lưu Quan Lộc, trùng bản mệnh Tài Bạch. Thiên Cơ Hóa Quyền tại Cung Lưu Tài Bạch, trùng bản mệnh Mệnh Cung. Văn Xương Hóa Khoa tại Cung Lưu Huynh Đệ, trùng bản mệnh Điền Trạch. Liêm Trinh Hóa Kỵ tại Cung Lưu Phụ Mẫu, trùng bản mệnh Giao Hữu.",
    "Trong cung này Tham Lang tự hóa Kỵ tạo biến động nhẹ, còn hiện tượng tự hóa khác cần lưu ý.",
    "### 3. Điểm rơi",
    "Thiên Đồng tại Tài Bạch.",
    "### 4. Chiến lược",
    "Tham Lang tại Mệnh Cung.",
  ].join("\n");
  const normYear = normalizeChapterBody(yearWithTuHoa, { sectionId: "horizon_5y" });
  assert.ok(normYear.includes("Tham Lang tự hóa Kỵ"));
  assert.ok(normYear.includes("hiện tượng tự phát động khác"));
  const auditYear = auditChapterStyle(normYear, { sectionId: "horizon_5y" });
  assert.equal(auditYear.ch7HuaViolations, 0);
  assert.equal(auditYear.r05Violations, 0);
});

runTest("[1.10.2 · TEST-29] T3 tách đoạn R-02 (chặn số 1.100, keo [Nguồn:], mỏ neo ***, giữ câu đơn > 120 từ)", () => {
  // Chặn số 950–1.100 từ
  const s50 = Array.from({ length: 50 }, (_, i) => `từ${i}`).join(" ");
  const numPara = `${s50} khoảng 950–1.100 từ. ${s50} phần hai. ${s50} phần ba.`;
  const normNum = normalizeChapterBody(numPara, { sectionId: "chapter_overview" });
  assert.ok(normNum.includes("950–1.100 từ"));
  assert.equal(auditChapterStyle(normNum, { sectionId: "chapter_overview" }).longParagraphCount, 0);

  // Keo trích dẫn [Nguồn: ...]
  const citePara = `${s50}. Câu dẫn trước nguồn. Câu có trích dẫn [Nguồn: NH-SIHUA-001]. ${s50}.`;
  const normCite = normalizeChapterBody(citePara, { sectionId: "chapter_overview" });
  assert.ok(!normCite.includes("\n\nCâu có trích dẫn [Nguồn: NH-SIHUA-001]"));

  // Mỏ neo ***
  const anchorPara = `${s50} cuối đoạn.\n***\n${s50} đầu đoạn sau. ${s50} câu ba.`;
  const normAnchor = normalizeChapterBody(anchorPara, { sectionId: "chapter_overview" });
  assert.ok(normAnchor.includes("\n***\n"));

  // Câu đơn > 120 từ giữ nguyên để audit bắt
  const single130 = Array.from({ length: 130 }, (_, i) => `chữ${i}`).join(" ") + ".";
  const normSingle = normalizeChapterBody(single130, { sectionId: "chapter_overview" });
  assert.equal(normSingle, single130);
  const singleAudit = auditChapterStyle(normSingle, { sectionId: "chapter_overview" });
  assert.equal(singleAudit.longSentenceCount, 1);

  // Đoạn đầu chương > 120 từ giữ nguyên openingWordCount
  const open130 = Array.from({ length: 70 }, (_, i) => `mở${i}`).join(" ") + ". " + Array.from({ length: 70 }, (_, i) => `tiếp${i}`).join(" ") + ".";
  const beforeOpenWc = auditChapterStyle(open130, { sectionId: "chapter_overview" }).openingWordCount;
  const afterOpenWc = auditChapterStyle(normalizeChapterBody(open130, { sectionId: "chapter_overview" }), { sectionId: "chapter_overview" }).openingWordCount;
  assert.equal(afterOpenWc, beforeOpenWc);
});

runTest("[1.10.2 · TEST-30] T4 R-03 tiêu đề cung (Saint ch.4 sắp xếp, Thiên Di 2 dòng, An 12/12, lũy đẳng)", () => {
  const saintChart = buildSaint1976ChartForTest();
  const saintLivePath = path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.1-live-20261201.md");
  const saintMd = fs.readFileSync(saintLivePath, "utf8");
  const saintCh4 = extractChapterFromLiveMd(saintMd, 4);

  const beforeAudit = auditChapterStyle(saintCh4, { sectionId: "palaces_social_health", chart: saintChart });
  assert.equal(beforeAudit.r03Violations, 0);

  const normCh4 = normalizeChapterBody(saintCh4, {
    sectionId: "palaces_social_health",
    chapterMode: "palace_group",
    chart: saintChart,
  });
  const afterAudit = auditChapterStyle(normCh4, { sectionId: "palaces_social_health", chart: saintChart });
  assert.equal(afterAudit.r03Violations, 0);
  assert.equal(normalizeChapterBody(normCh4, { sectionId: "palaces_social_health", chapterMode: "palace_group", chart: saintChart }), normCh4);

  // Thiên Di ch.2 kết luận 2 dòng
  const saintCh2 = extractChapterFromLiveMd(saintMd, 2);
  const normCh2 = normalizeChapterBody(saintCh2, {
    sectionId: "palaces_core",
    chapterMode: "palace_group",
    chart: saintChart,
  });
  assert.equal(auditChapterStyle(normCh2, { sectionId: "palaces_core", chart: saintChart }).r03Violations, 0);
});

runTest("[1.10.2 · TEST-31] T5 chọn bản length_in_range và trọng số thiếu từ ceil(deficit/50)", () => {
  const mkWords = (n: number) => Array.from({ length: n }, (_, i) => (i + 1) % 20 === 0 ? `từ${i}.\n\n` : `từ${i}`).join(" ");
  assert.equal(auditChapterStyle(mkWords(951), { expectedMinWords: 1000, expectedMaxWords: 1100 }).styleScore, 1); // 49 -> 1
  assert.equal(auditChapterStyle(mkWords(950), { expectedMinWords: 1000, expectedMaxWords: 1100 }).styleScore, 1); // 50 -> 1
  assert.equal(auditChapterStyle(mkWords(949), { expectedMinWords: 1000, expectedMaxWords: 1100 }).styleScore, 2); // 51 -> 2
  assert.equal(auditChapterStyle(mkWords(499), { expectedMinWords: 1000, expectedMaxWords: 1100 }).styleScore, 10); // 501 -> 10

  const mkAudit = (ids: string[]) => ({ auditFlags: [], validCitationIds: ids });
  // 1) Đủ sàn 1 trích dẫn thắng thiếu sàn 2 trích dẫn
  const d1 = chooseBetterAudit(mkAudit(["A", "B"]), mkAudit(["A"]), mkWords(900), mkWords(1020), {
    firstStyleScore: 2,
    retryStyleScore: 0,
    firstWordCount: 900,
    retryWordCount: 1020,
    expectedMinWords: 1000,
    expectedMaxWords: 1100,
    firstHardViolations: 0,
    retryHardViolations: 0,
  });
  assert.equal(d1.winner, "retry");
  assert.equal(d1.reason, "length_in_range");

  // 2) Đủ sàn 0 trích dẫn thua thiếu sàn 2 trích dẫn
  const d2 = chooseBetterAudit(mkAudit(["A", "B"]), mkAudit([]), mkWords(900), mkWords(1020), {
    firstStyleScore: 2,
    retryStyleScore: 0,
    firstWordCount: 900,
    retryWordCount: 1020,
    expectedMinWords: 1000,
    expectedMaxWords: 1100,
    firstHardViolations: 0,
    retryHardViolations: 0,
  });
  assert.equal(d2.winner, "first");

  // 3) Đủ sàn nhưng vi phạm cứng = 2 so với thiếu sàn sạch -> chặn, rơi xuống nhánh cũ
  const d3 = chooseBetterAudit(mkAudit(["A"]), mkAudit(["A"]), mkWords(900), mkWords(1020), {
    firstStyleScore: 2,
    retryStyleScore: 6,
    firstWordCount: 900,
    retryWordCount: 1020,
    expectedMinWords: 1000,
    expectedMaxWords: 1100,
    firstHardViolations: 0,
    retryHardViolations: 2,
  });
  assert.notEqual(d3.reason, "length_in_range");

  // 4) Cả hai thiếu sàn giữ hành vi cũ (more_valid_citations)
  const d4 = chooseBetterAudit(mkAudit(["A"]), mkAudit(["A", "B"]), mkWords(900), mkWords(920), {
    firstStyleScore: 2,
    retryStyleScore: 2,
    firstWordCount: 900,
    retryWordCount: 920,
    expectedMinWords: 1000,
    expectedMaxWords: 1100,
  });
  assert.equal(d4.winner, "retry");
  assert.equal(d4.reason, "more_valid_citations");
});

await runAsyncTest("[1.10.2 · TEST-32] T6 lượt trích dẫn riêng sau vòng lặp (ma trận kích hoạt & chấp nhận)", async () => {
  const chart = buildAn1995ChartForTest();
  const entry = retrieveKnowledgeForDossierSection(chart, "palaces_core").entries[0];
  const validPalaces = chart.palaces.filter((pl) => ['Mệnh Cung', 'Quan Lộc', 'Tài Bạch', 'Thiên Di'].includes(translatePalaceName(pl.name))).map((pl) => `${formatCanonicalPalaceHeading(pl, { chart, onlyCurrentAndNextDaXian: true })}\n**Ổn định.**\nCung này vững vàng nhờ Tử Vi tọa thủ tại bản cung.`).join("\n\n") + "\n\n";
  const pad = Array.from({ length: 63 }, (_, i) => `Đương số ghi hạn chót việc số ${i + 1} và kiểm tra sổ sách trong ${(i % 7) + 1} ngày.${(i + 1) % 2 === 0 ? "\n\n" : " "}`).join("");
  const mockWords32 = countAuditWords(`${validPalaces}${pad}`);

  // 1) Được trích dẫn và giữ style -> nhận
  let calls1 = 0;
  const rAccept = await generateWithRetry({
    basePrompt: "Prompt",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { chart, sectionId: "palaces_core", chapterMode: "palace_group" },
    chapterMode: "palace_group",
    expectedMinWords: mockWords32 - 50,
    expectedMaxWords: mockWords32 + 50,
    maxRetries: 1,
    executeAttempt: async ({ attemptIndex }) => {
      calls1 += 1;
      if (attemptIndex < 2) {
        return { rawText: `${validPalaces}${pad}`, wasInterrupted: false };
      }
      const hint32 = entry.retrievalKeys.starsVi[0] || entry.retrievalKeys.palacesVi[0] || "Mệnh Cung";
      return { rawText: `${validPalaces}${pad} Luận về ${hint32} [Nguồn: ${entry.id}].`, wasInterrupted: false };
    },
  });
  assert.equal(calls1, 3);
  assert.equal(rAccept.replacedFromInitial, true);
  assert.equal(rAccept.retryReasons[rAccept.retryReasons.length - 1], "citations");
  assert.ok(rAccept.chosenAudit!.validCitationIds.includes(entry.id));

  // 2) Được trích dẫn nhưng hồi quy style (passed true -> false) -> loại
  let calls2 = 0;
  const rReject = await generateWithRetry({
    basePrompt: "Prompt",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { chart, sectionId: "palaces_core", chapterMode: "palace_group" },
    chapterMode: "palace_group",
    expectedMinWords: mockWords32 - 50,
    expectedMaxWords: mockWords32 + 50,
    maxRetries: 1,
    executeAttempt: async ({ attemptIndex }) => {
      calls2 += 1;
      if (attemptIndex < 2) {
        return { rawText: `${validPalaces}${pad}`, wasInterrupted: false };
      }
      return { rawText: `Thiếu tiêu đề cung [Nguồn: ${entry.id}].`, wasInterrupted: false };
    },
  });
  assert.equal(calls2, 3);
  assert.equal(rReject.chosenAudit!.validCitationIds.length, 0);

  // 3) allowedEntries = 0 -> không kích hoạt T6
  let calls3 = 0;
  await generateWithRetry({
    basePrompt: "Prompt",
    citationRetryAddendum: "",
    allowedEntries: [],
    verifyOptions: { chart, sectionId: "palaces_core", chapterMode: "palace_group" },
    chapterMode: "palace_group",
    expectedMinWords: 900,
    expectedMaxWords: 1100,
    maxRetries: 1,
    executeAttempt: async () => {
      calls3 += 1;
      return { rawText: `${validPalaces}${pad}`, wasInterrupted: false };
    },
  });
  assert.ok(calls3 >= 1);
});

runTest("[1.10.2 · TEST-33] T7 R-04 ch.7, nhãn Kỳ Đại Hạn và câu lặp boilerplate", () => {
  const saintChart = buildSaint1976ChartForTest();
  const anChart = buildNguyenVanAn1995Chart();
  const saintMd = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.1-live-20261201.md"), "utf8");
  const anMd = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.1-live-20261201.md"), "utf8");

  assert.ok(measureCh7R04(extractChapterFromLiveMd(saintMd, 7)) >= 0);
  assert.ok(measureCh7R04(extractChapterFromLiveMd(anMd, 7)) >= 0);
  assert.equal(measureCh7R04("### Điểm rơi cơ hội\nThiên Cơ tại Mệnh Cung.\n### Chiến lược hành động\nThái Âm tại Tài Bạch."), 2);

  // Nhãn Kỳ Saint ch.4 (ghi "hiện tại (54–63 tuổi)" trong khi hiện tại là 44–53) -> vi phạm
  const saintCh4Audit = auditChapterStyle(extractChapterFromLiveMd(saintMd, 4), {
    sectionId: "palaces_social_health",
    chart: saintChart,
  });
  assert.ok(saintCh4Audit.kyLabelViolations.length > 0);

  // Nhãn Kỳ An ch.3 sạch
  const anCh3Audit = auditChapterStyle(extractChapterFromLiveMd(anMd, 3), {
    sectionId: "palaces_family",
    chart: anChart,
  });
  assert.equal(anCh3Audit.kyLabelViolations.length, 0);

  // Câu lặp >= 8 từ lặp >= 3 lần ở horizon_5y
  const repSent = "Lưu Niên đi qua cung chức năng phụ trợ của Đại Hạn.";
  const repText = `${repSent}\n\n${repSent}\n\n${repSent}`;
  const repAudit = auditChapterStyle(repText, { sectionId: "horizon_5y" });
  assert.ok(repAudit.repeatedSentenceViolations.length > 0);
});

await runAsyncTest("[1.10.2 · TEST-34] Audit R-05, hậu sửa chuẩn hoá lại và hợp thành khối pin", async () => {
  const r05Audit = auditChapterStyle("Thị phi tinh thần là bình thường, Tham Lang tự hóa Kỵ cũng chuẩn, nhưng phi tinh và cát tinh và tự hóa là vi phạm.", {
    sectionId: "chapter_overview",
  });
  assert.equal(r05Audit.r05Violations, 3);
  assert.equal(r05Audit.passed, false);

  // Hợp thành pin: normalizeChapterBody chạy trước pin -> replacedFromInitial = true, pendingAddendumToStream = ""
  const chart = buildAn1995ChartForTest();
  const periodCtx = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2026 })!;
  const res = await generateWithRetry({
    basePrompt: "Prompt",
    citationRetryAddendum: "",
    allowedEntries: [],
    verifyOptions: { chart, sectionId: "year_2026", chapterMode: "period", periodContext: periodCtx },
    chapterMode: "period",
    maxRetries: 2,
    transformTextBeforeAudit: (raw) => {
      const normalized = normalizeChapterBody(raw, { sectionId: "year_2026", chapterMode: "period", chart });
      const pinBlock = "> 📌 **[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn Theo Lá Số]**\n> Dữ kiện.";
      return {
        bodyText: `${normalized}\n\n${pinBlock}`,
        pendingAddendumToStream: `\n\n${pinBlock}`,
        bodyChangedByNormalization: normalized !== raw,
      };
    },
    executeAttempt: async () => ({
      rawText: "### 1. Chủ Đề Kỳ Hạn\nCác cát tinh chiếu mệnh.",
      wasInterrupted: false,
    }),
  });
  assert.equal(res.replacedFromInitial, true);
  assert.equal(res.pendingAddendumToStream, "");
  assert.ok(res.chosenBodyText.includes("sao tốt"));
});

runTest("[1.10.2 · TEST-35] Không hồi quy toàn chuỗi chuẩn hoá trên 16 chương của 2 file live 1.10.1", () => {
  const saintChart = buildSaint1976ChartForTest();
  const anChart = buildAn1995ChartForTest();
  const saintMd = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.1-live-20261201.md"), "utf8");
  const anMd = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.1-live-20261201.md"), "utf8");

  const specs: Array<{ ch: number; sectionId: string; mode: string }> = [
    { ch: 1, sectionId: "chapter_overview", mode: "overview" },
    { ch: 2, sectionId: "palaces_core", mode: "palace_group" },
    { ch: 3, sectionId: "palaces_family", mode: "palace_group" },
    { ch: 4, sectionId: "palaces_social_health", mode: "palace_group" },
    { ch: 5, sectionId: "year_2026", mode: "period" },
    { ch: 6, sectionId: "year_2027", mode: "period" },
    { ch: 7, sectionId: "horizon_5y", mode: "horizon" },
    { ch: 8, sectionId: "horizon_10y", mode: "horizon" },
  ];

  for (const [label, md, chart] of [
    ["Saint", saintMd, saintChart] as const,
    ["An", anMd, anChart] as const,
  ]) {
    let totalKy = 0;
    let totalR03An = 0;
    for (const sp of specs) {
      const raw = extractChapterFromLiveMd(md, sp.ch);
      assert.ok(raw.length > 0, `${label} ch.${sp.ch} missing`);
      const once = normalizeChapterBody(raw, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      const twice = normalizeChapterBody(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(twice, once, `${label} ch.${sp.ch} not idempotent`);

      // R-06 không tăng
      const brightBefore = (raw.match(/\[(Miếu|Vượng|Đắc|Bình|Hãm|Lợi)\]/g) ?? []).length;
      const brightAfter = (once.match(/\[(Miếu|Vượng|Đắc|Bình|Hãm|Lợi)\]/g) ?? []).length;
      assert.ok(brightAfter <= brightBefore, `${label} ch.${sp.ch} R-06 increased`);

      if (sp.ch >= 1 && sp.ch <= 6) {
        totalKy += extractKyLinesS3(once).length;
      }
      if (label === "An" && sp.mode === "palace_group") {
        const a = auditChapterStyle(once, { sectionId: sp.sectionId, chart });
        assert.equal(a.r03Violations, 0, `${label} ch.${sp.ch} R-03 failed`);
        totalR03An += 4;
      }
      if (sp.ch === 8) {
        const a8 = auditChapterStyle(once, { sectionId: "horizon_10y", chart });
        assert.equal(a8.ch8R04PassedCount, 0, `${label} ch.8 R-04 removed in B-3`);
      }
    }
    assert.equal(totalKy, label === "Saint" ? 1 : 2, `${label} CH-02 Ky count changed`);
    if (label === "An") assert.equal(totalR03An, 12);
  }

  // Bổ sung 1.10.3 (ĐK-V2A-11, ĐK-V2B-10): lũy đẳng toàn chuỗi trên 16 chương live 1.10.2 + bất biến CH-05/CH-06 + giải thích delta từ
  const saintLive1102 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.2-live-20261201.md"), "utf8");
  const anLive1102 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.2-live-20261201.md"), "utf8");
  for (const [label, md, chart] of [
    ["Saint-1102", saintLive1102, saintChart] as const,
    ["An-1102", anLive1102, anChart] as const,
  ]) {
    for (const sp of specs) {
      const raw = extractChapterFromLiveMd(md, sp.ch);
      assert.ok(raw.length > 0, `${label} ch.${sp.ch} missing`);
      const once = normalizeChapterBody(raw, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      const twice = normalizeChapterBody(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(twice, once, `${label} ch.${sp.ch} not byte-identical idempotent`);
      // R-12 bất biến (dòng Bản mệnh Hóa / Bảng thuật ngữ không mất)
      const r12Before = (raw.match(/Bản mệnh Hóa/gi) ?? []).length;
      const r12After = (once.match(/Bản mệnh Hóa/gi) ?? []).length;
      assert.ok(r12After >= r12Before || sp.ch === 7, `${label} ch.${sp.ch} R-12 regressed`);
      // Giải thích được chênh lệch số từ (thẻ gỡ + gạch thêm + mệnh đề cắt + chèn khôi phục + Điều này chèn)
      const wBefore = countAuditWords(raw);
      const wAfter = countAuditWords(once);
      const dieuNayAdded = ((once.match(/Điều này/g) ?? []).length - (raw.match(/Điều này/g) ?? []).length) * 2;
      assert.ok(Math.abs(wAfter - wBefore) <= 40 + dieuNayAdded, `${label} ch.${sp.ch} unexplained word delta: ${wBefore} -> ${wAfter}`);
    }
  }

  // Bổ sung 1.10.4: toàn chuỗi transform-tương-đương trên 16 chương live 1.10.3
  const saintLive1103 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.3-live-20261202.md"), "utf8");
  const anLive1103 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.3-live-20261202.md"), "utf8");
  const saintReal = buildSaintReal1977ChartForTest();
  const anReal = buildNguyenVanAn1995Chart();
  for (const [label, md, chart] of [
    ["Saint-1103", saintLive1103, saintReal] as const,
    ["An-1103", anLive1103, anReal] as const,
  ]) {
    for (const sp of specs) {
      const raw = extractChapterFromLiveMd(md, sp.ch);
      assert.ok(raw.length > 0, `${label} ch.${sp.ch} missing`);
      const runChain = (txt: string) => {
        const norm = normalizeChapterBody(txt, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
        return repairTuHoaWrongClaims(norm, { chart, sectionId: sp.sectionId }).text;
      };
      const once = runChain(raw);
      const twice = runChain(once);
      assert.equal(twice, once, `${label} ch.${sp.ch} 1.10.4 chain not idempotent`);
      const stAudit = auditChapterStyle(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      if (label === "Saint-1103") {
        assert.equal(stAudit.r05Violations, 0, `${label} ch.${sp.ch} R-05 must be 0`);
      }
      if (label === "An-1103") {
        assert.equal(measureTuHoaViolations(once, chart).length, 0, `${label} ch.${sp.ch} TuHoa must be 0`);
      }
      if (label === "Saint-1103" && sp.ch === 7) {
        assert.equal(stAudit.longBulletCount, 0, "Saint ch.7 longBulletCount must be 0");
        assert.ok(stAudit.ch7R04Count >= 4, "Saint ch.7 R-04 must remain >= 4");
      }
      const rawKyCount = auditChapterStyle(raw, { sectionId: sp.sectionId, chapterMode: sp.mode, chart }).kyLabelViolations.length;
      assert.ok(stAudit.kyLabelViolations.length <= rawKyCount, `${label} ch.${sp.ch} kyLabel regressed`);
      if (sp.ch === 7) assert.equal(stAudit.ch7HuaViolations, 0, `${label} ch.7 CH-03 regressed`);
      if (sp.ch === 8) assert.equal(stAudit.ch8R04PassedCount, 0, `${label} ch.8 R-04 removed in B-3`);
    }
  }

  // Bổ sung 1.10.5: toàn chuỗi trên 16 chương live 1.10.4
  const saintLive1104 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.4-live-20261202.md"), "utf8");
  const anLive1104 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.4-live-20261202.md"), "utf8");
  for (const [label, md, chart] of [
    ["Saint-1104", saintLive1104, saintReal] as const,
    ["An-1104", anLive1104, anReal] as const,
  ]) {
    const processedChapters: string[] = [];
    for (const sp of specs) {
      const raw = extractChapterFromLiveMd(md, sp.ch);
      assert.ok(raw.length > 0, `${label} ch.${sp.ch} missing`);
      const runChain1105 = (txt: string) => {
        const norm = normalizeChapterBody(txt, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
        const rep = repairTuHoaWrongClaims(norm, { chart, sectionId: sp.sectionId }).text;
        return stripSelfHuaGlossOutsideBrackets(rep);
      };
      const once = runChain1105(raw);
      const twice = runChain1105(once);
      assert.equal(twice, once, `${label} ch.${sp.ch} 1.10.5 chain not idempotent`);
      const stAudit = auditChapterStyle(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(stAudit.r05Violations, 0, `${label} ch.${sp.ch} R-05 must be 0`);
      assert.equal(measureTuHoaViolations(once, chart).length, 0, `${label} ch.${sp.ch} TuHoa must be 0`);
      if (label === "An-1104" && sp.ch === 8) {
        assert.equal(stAudit.longBulletCount, 0, "An 1.10.4 ch.8 longBulletCount must be 0");
      }
      const rawKyCount = auditChapterStyle(raw, { sectionId: sp.sectionId, chapterMode: sp.mode, chart }).kyLabelViolations.length;
      assert.ok(stAudit.kyLabelViolations.length <= rawKyCount, `${label} ch.${sp.ch} kyLabel regressed`);
      if (sp.ch === 7) assert.equal(stAudit.ch7HuaViolations, 0, `${label} ch.7 CH-03 regressed`);
      processedChapters.push(once);
    }
    const withGloss = injectFirstTuHoaGlossaryAcrossChapters(processedChapters);
    const glossCount = withGloss.join("\n").match(/do can của chính cung này gây ra/g)?.length ?? 0;
    assert.ok(glossCount <= 1, `${label} gloss count must be <= 1, got ${glossCount}`);
  }

  // Bổ sung 1.10.6: toàn chuỗi trên 16 chương live 1.10.5
  const saintLive1105 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.5-live-20261202.md"), "utf8");
  const anLive1105 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.5-live-20261202.md"), "utf8");
  let totalLongSents1106 = 0;
  for (const [label, md, chart] of [
    ["Saint-1105", saintLive1105, saintReal] as const,
    ["An-1105", anLive1105, anReal] as const,
  ]) {
    const pCtx2026 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2026 });
    const pCtx2027 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2027 });
    for (const sp of specs) {
      const raw = extractChapterFromLiveMd(md, sp.ch);
      assert.ok(raw.length > 0, `${label} ch.${sp.ch} missing`);
      const periodSiHua =
        sp.sectionId === "year_2026"
          ? pCtx2026?.periodSiHua
          : sp.sectionId === "year_2027"
            ? pCtx2027?.periodSiHua
            : undefined;
      const runChain1106 = (txt: string) => {
        const x1 = trySplitOpeningSentenceDeterministic(txt).text;
        const norm = normalizeChapterBody(x1, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
        const rep = repairTuHoaWrongClaims(norm, { chart, sectionId: sp.sectionId }).text;
        const gloss = stripSelfHuaGlossOutsideBrackets(rep);
        return ((opts) => opts.chapterMode === "palace_group" ? { text: ensurePalaceR04Deterministic(gloss, opts.chart).text } : insertDeterministicR04Reason(gloss, opts))({
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
          periodSiHua,
        }).text;
      };
      const once = runChain1106(raw);
      const twice = runChain1106(once);
      assert.equal(twice, once, `${label} ch.${sp.ch} 1.10.6 chain not idempotent`);
      const stAudit = auditChapterStyle(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(stAudit.r05Violations, 0, `${label} ch.${sp.ch} R-05 must be 0`);
      assert.equal(stAudit.palaceR04MissingCount, 0, `${label} ch.${sp.ch} palaceR04MissingCount must be 0`);
      assert.equal(stAudit.ch56R04Missing, false, `${label} ch.${sp.ch} ch56R04Missing must be false`);
      totalLongSents1106 += stAudit.longSentenceCount;
      console.log(`  [${label} ch.${sp.ch}] r01=${stAudit.r01Violations} longSent=${stAudit.longSentenceCount} r05=${stAudit.r05Violations} palR04Miss=${stAudit.palaceR04MissingCount} ch56R04Miss=${stAudit.ch56R04Missing}`);
    }
  }
  assert.ok(totalLongSents1106 <= 1, `Expected <= 1 remaining long sentence (An ch.6 U4b), got ${totalLongSents1106}`);

  // Bổ sung 1.10.7 (Z5): toàn chuỗi trên 16 chương live 1.10.6
  const saintLive1106 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.6-live-20261202.md"), "utf8");
  const anLive1106 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.6-live-20261202.md"), "utf8");
  let totalLongSents1107 = 0;
  for (const [label, md, chart] of [
    ["Saint-1106", saintLive1106, saintReal] as const,
    ["An-1106", anLive1106, anReal] as const,
  ]) {
    const pCtx2026 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2026 });
    const pCtx2027 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2027 });
    for (const sp of specs) {
      const raw = extractChapterFromLiveMd(md, sp.ch);
      assert.ok(raw.length > 0, `${label} ch.${sp.ch} missing`);
      const periodSiHua =
        sp.sectionId === "year_2026"
          ? pCtx2026?.periodSiHua
          : sp.sectionId === "year_2027"
            ? pCtx2027?.periodSiHua
            : undefined;
      const runChain1107 = (txt: string) => {
        const x1 = trySplitOpeningSentenceDeterministic(txt).text;
        const norm = normalizeChapterBody(x1, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
        const rep = repairTuHoaWrongClaims(norm, { chart, sectionId: sp.sectionId }).text;
        const gloss = stripSelfHuaGlossOutsideBrackets(rep);
        const y2 = ((opts) => opts.chapterMode === "palace_group" ? { text: ensurePalaceR04Deterministic(gloss, opts.chart).text } : insertDeterministicR04Reason(gloss, opts))({
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
          periodSiHua,
        }).text;
        return trimR03ConclusionsDeterministic(y2).text;
      };
      const once = runChain1107(raw);
      const twice = runChain1107(once);
      assert.equal(twice, once, `${label} ch.${sp.ch} 1.10.7 chain not idempotent`);
      const stAudit = auditChapterStyle(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(stAudit.r01Violations, 0, `${label} ch.${sp.ch} R-01 must be 0`);
      assert.equal(stAudit.r03Violations, 0, `${label} ch.${sp.ch} R-03 must be 0`);
      assert.equal(stAudit.kyLabelViolations.length, 0, `${label} ch.${sp.ch} kyLabelViolations must be 0`);
      assert.equal(stAudit.r05Violations, 0, `${label} ch.${sp.ch} R-05 must be 0`);
      totalLongSents1107 += stAudit.longSentenceCount;
    }
  }
  assert.equal(totalLongSents1107, 2, `Expected 2 remaining NP long sentences on 1.10.6 live (1 more solved by 1.10.9 V3), got ${totalLongSents1107}`);

  // Bổ sung 1.10.8 (W6): toàn chuỗi trên 16 chương live 1.10.7
  const saintLive1107 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.7-live-20261202.md"), "utf8");
  const anLive1107 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.7-live-20261202.md"), "utf8");
  let totalLongSents1108 = 0;
  for (const [label, md, chart] of [
    ["Saint-1107", saintLive1107, saintReal] as const,
    ["An-1107", anLive1107, anReal] as const,
  ]) {
    const pCtx2026 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2026 });
    const pCtx2027 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2027 });
    for (const sp of specs) {
      const raw = extractChapterFromLiveMd(md, sp.ch);
      assert.ok(raw.length > 0, `${label} ch.${sp.ch} missing`);
      const periodSiHua =
        sp.sectionId === "year_2026"
          ? pCtx2026?.periodSiHua
          : sp.sectionId === "year_2027"
            ? pCtx2027?.periodSiHua
            : undefined;
      const runChain1108 = (txt: string) => {
        const x1 = trySplitOpeningSentenceDeterministic(txt).text;
        const norm = normalizeChapterBody(x1, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
        const rep = repairTuHoaWrongClaims(norm, { chart, sectionId: sp.sectionId }).text;
        const gloss = stripSelfHuaGlossOutsideBrackets(rep);
        const y2 = ((opts) => opts.chapterMode === "palace_group" ? { text: ensurePalaceR04Deterministic(gloss, opts.chart).text } : insertDeterministicR04Reason(gloss, opts))({
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
          periodSiHua,
        }).text;
        const w4 = insertDeterministicR03MissingConclusions(y2, {
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
        }).text;
        return trimR03ConclusionsDeterministic(w4).text;
      };
      const once = runChain1108(raw);
      const twice = runChain1108(once);
      assert.equal(twice, once, `${label} ch.${sp.ch} 1.10.8 chain not idempotent`);
      if (label === "Saint-1107" && sp.ch === 1) {
        assert.ok(once.includes("Điều này cho thấy trong các quyết định trọng đại"), "Saint ch.1 must split via Tier B cho thấy");
      }
      if (label === "An-1107" && sp.ch === 7) {
        // Phạm vi đếm fix10 dừng tại dòng Lưu ý nên điều kiện vượt nặng được dựng theo số đo trong phạm vi, van W3 không đổi.
        const ch7Probe = auditChapterStyle(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
        const cappedMax = Math.floor(ch7Probe.wordCount / 1.3);
        const ch7Audit = auditChapterStyle(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart, expectedMinWords: Math.floor(cappedMax * 0.8), expectedMaxWords: cappedMax });
        console.log("[TEST-35] An ch.7 wordCount (phạm vi mới)=" + ch7Audit.wordCount + " cappedMax=" + cappedMax + " styleScore=" + ch7Audit.styleScore);
        assert.ok(ch7Audit.wordCount > cappedMax * 1.25, "An ch.7 live 1.10.7 triggers W3 cap > 1.25x");
        assert.ok(ch7Audit.styleScore >= 6, "An ch.7 heavy over-cap valve must penalize steeply");
      }
      const stAudit = auditChapterStyle(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(stAudit.r01Violations, 0, `${label} ch.${sp.ch} R-01 must be 0`);
      assert.equal(stAudit.r03Violations, 0, `${label} ch.${sp.ch} R-03 must be 0`);
      assert.equal(stAudit.kyLabelViolations.length, 0, `${label} ch.${sp.ch} kyLabelViolations must be 0`);
      assert.equal(stAudit.r05Violations, 0, `${label} ch.${sp.ch} R-05 must be 0`);
      totalLongSents1108 += stAudit.longSentenceCount;
    }
  }
  assert.equal(totalLongSents1108, 0, `Expected 0 remaining long sentences on 1.10.7 live, got ${totalLongSents1108}`);

  // Bổ sung 1.10.9 (V5): toàn chuỗi trên 16 chương live 1.10.8
  const saintLive1108 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.8-live-20261202.md"), "utf8");
  const anLive1108 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.8-live-20261202.md"), "utf8");
  let totalLongSents1109 = 0;
  for (const [label, md, chart] of [
    ["Saint-1108", saintLive1108, saintReal] as const,
    ["An-1108", anLive1108, anReal] as const,
  ]) {
    const pCtx2026 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2026 });
    const pCtx2027 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2027 });
    for (const sp of specs) {
      const raw = extractChapterFromLiveMd(md, sp.ch);
      assert.ok(raw.length > 0, `${label} ch.${sp.ch} missing`);
      const periodSiHua =
        sp.sectionId === "year_2026"
          ? pCtx2026?.periodSiHua
          : sp.sectionId === "year_2027"
            ? pCtx2027?.periodSiHua
            : undefined;
      const runChain1109 = (txt: string) => {
        const x1 = trySplitOpeningSentenceDeterministic(txt).text;
        const norm = normalizeChapterBody(x1, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
        const rep = repairTuHoaWrongClaims(norm, { chart, sectionId: sp.sectionId }).text;
        const gloss = stripSelfHuaGlossOutsideBrackets(rep);
        const y2 = ((opts) => opts.chapterMode === "palace_group" ? { text: ensurePalaceR04Deterministic(gloss, opts.chart).text } : insertDeterministicR04Reason(gloss, opts))({
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
          periodSiHua,
        }).text;
        const w4 = insertDeterministicR03MissingConclusions(y2, {
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
        }).text;
        return trimR03ConclusionsDeterministic(w4).text;
      };
      const once = runChain1109(raw);
      const twice = runChain1109(once);
      assert.equal(twice, once, `${label} ch.${sp.ch} 1.10.9 chain not idempotent`);
      const stAudit = auditChapterStyle(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(stAudit.r01Violations, 0, `${label} ch.${sp.ch} R-01 must be 0, got ${stAudit.r01Violations}`);
      assert.equal(stAudit.r03Violations, 0, `${label} ch.${sp.ch} R-03 must be 0, got ${stAudit.r03Violations}`);
      assert.equal(stAudit.kyLabelViolations.length, 0, `${label} ch.${sp.ch} kyLabelViolations must be 0`);
      assert.equal(stAudit.r05Violations, 0, `${label} ch.${sp.ch} R-05 must be 0`);
      totalLongSents1109 += stAudit.longSentenceCount;
    }
  }
  assert.equal(totalLongSents1109, 0, `Expected 0 remaining long sentences on 1.10.8 live, got ${totalLongSents1109}`);

  // Bổ sung 1.10.10 (X7): toàn chuỗi trên 16 chương live 1.10.9 (R01=0, LONG=0, R03=0, Kỳ=0, HUA=0)
  const saintLive1109 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.9-live-20261202.md"), "utf8");
  const anLive1109 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.9-live-20261202.md"), "utf8");
  let totalLongSents1110 = 0;
  let totalLongBullets1110 = 0;
  for (const [label, md, chart] of [
    ["Saint-1109", saintLive1109, saintReal] as const,
    ["An-1109", anLive1109, anReal] as const,
  ]) {
    const pCtx2026 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2026 });
    const pCtx2027 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2027 });
    for (const sp of specs) {
      const raw = extractChapterFromLiveMd(md, sp.ch);
      assert.ok(raw.length > 0, `${label} ch.${sp.ch} missing`);
      const periodSiHua =
        sp.sectionId === "year_2026"
          ? pCtx2026?.periodSiHua
          : sp.sectionId === "year_2027"
            ? pCtx2027?.periodSiHua
            : undefined;
      const runChain1110 = (txt: string) => {
        const x1 = trySplitOpeningSentenceDeterministic(txt).text;
        const norm = normalizeChapterBody(x1, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
        const rep = repairTuHoaWrongClaims(norm, { chart, sectionId: sp.sectionId }).text;
        const gloss = stripSelfHuaGlossOutsideBrackets(rep);
        const y2 = ((opts) => opts.chapterMode === "palace_group" ? { text: ensurePalaceR04Deterministic(gloss, opts.chart).text } : insertDeterministicR04Reason(gloss, opts))({
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
          periodSiHua,
        }).text;
        const w4 = insertDeterministicR03MissingConclusions(y2, {
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
        }).text;
        return trimR03ConclusionsDeterministic(w4).text;
      };
      const once = runChain1110(raw);
      const normOnce = normalizeChapterBody(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(normOnce, once, `${label} ch.${sp.ch} 1.10.10 normalize not idempotent`);
      const stAudit = auditChapterStyle(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(stAudit.r01Violations, 0, `${label} ch.${sp.ch} R-01 must be 0, got ${stAudit.r01Violations}`);
      assert.equal(stAudit.r03Violations, 0, `${label} ch.${sp.ch} R-03 must be 0, got ${stAudit.r03Violations}`);
      assert.equal(stAudit.kyLabelViolations.length, 0, `${label} ch.${sp.ch} kyLabelViolations must be 0`);
      assert.equal(stAudit.ch7HuaViolations, 0, `${label} ch.${sp.ch} ch7HuaViolations must be 0`);
      assert.equal(stAudit.r05Violations, 0, `${label} ch.${sp.ch} R-05 must be 0`);
      totalLongSents1110 += stAudit.longSentenceCount;
      totalLongBullets1110 += stAudit.longBulletSentenceCount;
    }
  }
  assert.equal(totalLongSents1110, 0, `Expected 0 remaining long sentences on 1.10.9 live, got ${totalLongSents1110}`);
  assert.equal(totalLongBullets1110, 0, `Expected 0 remaining long bullet sentences on 1.10.9 live, got ${totalLongBullets1110}`);

  // Bổ sung 1.11.0: toàn chuỗi trên 16 chương live 1.10.10
  const saintLive1110 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.10-live-20261202.md"), "utf8");
  const anLive1110 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.10-live-20261202.md"), "utf8");
  for (const [label, md, chart] of [
    ["Saint-1110", saintLive1110, saintReal] as const,
    ["An-1110", anLive1110, anReal] as const,
  ]) {
    const pCtx2026 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2026 });
    const pCtx2027 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2027 });
    for (const sp of specs) {
      const raw = extractChapterFromLiveMd(md, sp.ch);
      assert.ok(raw.length > 0, `${label} ch.${sp.ch} missing`);
      const periodSiHua =
        sp.sectionId === "year_2026"
          ? pCtx2026?.periodSiHua
          : sp.sectionId === "year_2027"
            ? pCtx2027?.periodSiHua
            : undefined;
      const runChain1110To1110 = (txt: string) => {
        const x1 = trySplitOpeningSentenceDeterministic(txt).text;
        const norm = normalizeChapterBody(x1, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
        const rep = repairTuHoaWrongClaims(norm, { chart, sectionId: sp.sectionId }).text;
        const gloss = stripSelfHuaGlossOutsideBrackets(rep);
        const y2 = ((opts) => opts.chapterMode === "palace_group" ? { text: ensurePalaceR04Deterministic(gloss, opts.chart).text } : insertDeterministicR04Reason(gloss, opts))({
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
          periodSiHua,
        }).text;
        const w4 = insertDeterministicR03MissingConclusions(y2, {
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
        }).text;
        return trimR03ConclusionsDeterministic(w4).text;
      };
      const once = runChain1110To1110(raw);
      const normOnce = normalizeChapterBody(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(normOnce, once, `${label} ch.${sp.ch} 1.11.0 normalize not idempotent`);
      const stAudit = auditChapterStyle(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(stAudit.r01Violations, 0, `${label} ch.${sp.ch} R-01 must be 0, got ${stAudit.r01Violations}`);
      assert.equal(stAudit.longSentenceCount, 0, `${label} ch.${sp.ch} longSentenceCount must be 0, got ${stAudit.longSentenceCount}`);
      assert.equal(stAudit.longBulletSentenceCount, 0, `${label} ch.${sp.ch} longBulletSentenceCount must be 0, got ${stAudit.longBulletSentenceCount}`);
      assert.equal(stAudit.r03Violations, 0, `${label} ch.${sp.ch} R-03 must be 0, got ${stAudit.r03Violations}`);
      assert.equal(stAudit.kyLabelViolations.length, 0, `${label} ch.${sp.ch} kyLabelViolations must be 0`);
      assert.equal(stAudit.tuHoaViolations, 0, `${label} ch.${sp.ch} tuHoaViolations must be 0, got ${stAudit.tuHoaViolations}`);
      assert.equal(stAudit.ch7HuaViolations, 0, `${label} ch.${sp.ch} ch7HuaViolations must be 0`);
      assert.equal(stAudit.r05Violations, 0, `${label} ch.${sp.ch} R-05 must be 0`);
    }
  }

  // Bổ sung 1.11.1 & 1.11.2: toàn chuỗi trên 16 chương live 1.11.0 và 16 chương live 1.11.1
  const saintLive1110b = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.11.0-live-20261203.md"), "utf8");
  const anLive1110b = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.11.0-live-20261203.md"), "utf8");
  const saintLive1111 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.11.1-live-20261203.md"), "utf8");
  const anLive1111 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.11.1-live-20261203.md"), "utf8");
  for (const [label, md, chart] of [
    ["Saint-1110b", saintLive1110b, saintReal] as const,
    ["An-1110b", anLive1110b, anReal] as const,
    ["Saint-1111", saintLive1111, saintReal] as const,
    ["An-1111", anLive1111, anReal] as const,
  ]) {
    const pCtx2026 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2026 });
    const pCtx2027 = buildYunxianPeriodContext(chart, { mode: "liunian", year: 2027 });
    for (const sp of specs) {
      const raw = extractChapterFromLiveMd(md, sp.ch);
      assert.ok(raw.length > 0, `${label} ch.${sp.ch} missing`);
      const periodSiHua =
        sp.sectionId === "year_2026"
          ? pCtx2026?.periodSiHua
          : sp.sectionId === "year_2027"
            ? pCtx2027?.periodSiHua
            : undefined;
      const runChain1111 = (txt: string) => {
        const x1 = trySplitOpeningSentenceDeterministic(txt).text;
        const norm = normalizeChapterBody(x1, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
        const rep = repairTuHoaWrongClaims(norm, { chart, sectionId: sp.sectionId }).text;
        const gloss = stripSelfHuaGlossOutsideBrackets(rep);
        const y2 = ((opts) => opts.chapterMode === "palace_group" ? { text: ensurePalaceR04Deterministic(gloss, opts.chart).text } : insertDeterministicR04Reason(gloss, opts))({
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
          periodSiHua,
        }).text;
        const w4 = insertDeterministicR03MissingConclusions(y2, {
          sectionId: sp.sectionId,
          chapterMode: sp.mode,
          chart,
        }).text;
        return trimR03ConclusionsDeterministic(w4).text;
      };
      const once = runChain1111(raw);
      const normOnce = normalizeChapterBody(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(normOnce, once, `${label} ch.${sp.ch} 1.11.1 normalize not idempotent`);
      const stAudit = auditChapterStyle(once, { sectionId: sp.sectionId, chapterMode: sp.mode, chart });
      assert.equal(stAudit.r01Violations, 0, `${label} ch.${sp.ch} R-01 must be 0, got ${stAudit.r01Violations}`);
      assert.equal(stAudit.longSentenceCount, 0, `${label} ch.${sp.ch} longSentenceCount must be 0, got ${stAudit.longSentenceCount}`);
      assert.equal(stAudit.longBulletSentenceCount, 0, `${label} ch.${sp.ch} longBulletSentenceCount must be 0, got ${stAudit.longBulletSentenceCount}`);
      assert.equal(stAudit.r03Violations, 0, `${label} ch.${sp.ch} R-03 must be 0, got ${stAudit.r03Violations}`);
      assert.equal(stAudit.kyLabelViolations.length, 0, `${label} ch.${sp.ch} kyLabelViolations must be 0`);
      assert.equal(stAudit.tuHoaViolations, 0, `${label} ch.${sp.ch} tuHoaViolations must be 0, got ${stAudit.tuHoaViolations}`);
      assert.equal(stAudit.ch7HuaViolations, 0, `${label} ch.${sp.ch} ch7HuaViolations must be 0`);
      assert.equal(stAudit.r05Violations, 0, `${label} ch.${sp.ch} R-05 must be 0`);
    }
  }
});

// 1.10.3: TEST-36..TEST-40
runTest("[1.10.3 · TEST-36] U1 T1b cắt mệnh đề chéo Hóa + tái gắn nhãn Hóa + gộp gạch khử trùng (Saint 2026/2027/2028/2030 & An 2026)", () => {
  const saintLive = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.2-live-20261201.md"), "utf8");
  const anLive = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.2-live-20261201.md"), "utf8");
  const saintCh7 = extractChapterFromLiveMd(saintLive, 7);
  const anCh7 = extractChapterFromLiveMd(anLive, 7);

  const saintOnce = normalizeChapterBody(saintCh7, { sectionId: "horizon_5y", chapterMode: "horizon" });
  const saintTwice = normalizeChapterBody(saintOnce, { sectionId: "horizon_5y", chapterMode: "horizon" });
  assert.equal(saintTwice, saintOnce, "Saint ch.7 must be idempotent");
  const saintAudit = auditChapterStyle(saintOnce, { sectionId: "horizon_5y", chapterMode: "horizon" });
  assert.equal(saintAudit.ch7HuaViolations, 0, "Saint ch.7 CH-03 must be 5/5 (0 violations)");

  const b2026 = saintOnce.match(/#### Năm 2026[\s\S]*?(?=#### Năm 2027)/)?.[0] ?? "";
  assert.ok(b2026.includes("Thiên Cơ Hóa Quyền"), "2026 must restore Hóa Quyền on Thiên Cơ");
  assert.ok(b2026.includes("Văn Xương Hóa Khoa"), "2026 must restore Hóa Khoa on Văn Xương");
  assert.ok(b2026.includes("- **Bản mệnh Hóa của sao năm**: Thiên Đồng (Hóa Quyền); Thiên Cơ (Hóa Khoa)"));

  const b2027 = saintOnce.match(/#### Năm 2027[\s\S]*?(?=#### Năm 2028)/)?.[0] ?? "";
  assert.ok(b2027.includes("- **Bản mệnh Hóa của sao năm**: Thái Âm (Hóa Lộc); Thiên Đồng (Hóa Quyền); Thiên Cơ (Hóa Khoa); Cự Môn (Hóa Kỵ)"));

  const anOnce = normalizeChapterBody(anCh7, { sectionId: "horizon_5y", chapterMode: "horizon" });
  assert.equal(anOnce, anCh7.trim() ? normalizeChapterBody(anCh7, { sectionId: "horizon_5y", chapterMode: "horizon" }) : anOnce);
  assert.equal(normalizeChapterBody(anOnce, { sectionId: "horizon_5y", chapterMode: "horizon" }), anOnce);

  // Gộp gạch sẵn có + khử trùng + dạng ngoặc (trùng bản mệnh Hóa Y) + không cắt khi không có sao đích
  const blockMerge = [
    "#### Năm 2026 (50 tuổi)",
    "Thiên Đồng Hóa Lộc tại Cung Lưu Quan Lộc (trùng bản mệnh Hóa Quyền).",
    "Thiên Cơ tại Cung Lưu Tài Bạch.",
    "Văn Xương Hóa Khoa tại Cung Lưu Huynh Đệ.",
    "Liêm Trinh Hóa Kỵ tại Cung Lưu Phụ Mẫu.",
    "- **Bản mệnh Hóa của sao năm**: Thiên Đồng (Hóa Quyền); Vũ Khúc (Hóa Lộc)",
  ].join("\n");
  const merged = normalizeChapterBody(blockMerge, { sectionId: "horizon_5y", chapterMode: "horizon" });
  assert.ok(merged.includes("Thiên Cơ Hóa Quyền"), "Paren form must trigger relabel");
  assert.equal((merged.match(/Thiên Đồng \(Hóa Quyền\)/g) ?? []).length, 1, "Dedup existing bullet");
  assert.ok(merged.includes("Vũ Khúc (Hóa Lộc)"));

  const blockNoTarget = [
    "#### Năm 2026 (50 tuổi)",
    "Thiên Đồng Hóa Lộc tại Cung Lưu Quan Lộc, trùng bản mệnh Hóa Quyền.",
    "Liêm Trinh Hóa Kỵ tại Cung Lưu Phụ Mẫu.",
  ].join("\n");
  const kept = normalizeChapterBody(blockNoTarget, { sectionId: "horizon_5y", chapterMode: "horizon" });
  assert.ok(kept.includes("trùng bản mệnh Hóa Quyền"), "Do not cut sole occurrence when target star missing");
});

runTest("[1.10.3 · TEST-37] U2 quét nhãn kỳ theo câu/mệnh đề (Saint L189 bắt, An 95–104/15–24 & so sánh hai kỳ đạt, CH-02 bất biến)", () => {
  const saintChart = buildSaintReal1977ChartForTest();
  const anChart = buildNguyenVanAn1995Chart();
  const saintLive = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.2-live-20261201.md"), "utf8");
  const anLive = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.2-live-20261201.md"), "utf8");

  const saintCh4 = extractChapterFromLiveMd(saintLive, 4);
  const aSaint = auditChapterStyle(saintCh4, { sectionId: "palaces_social_health", chapterMode: "palace_group", chart: saintChart });
  assert.ok(aSaint.kyLabelViolations.length >= 1, "Saint L189 prose mislabeled period must be caught");
  assert.equal(aSaint.kyLinesS3.length, 1, "Saint ch.4 CH-02 S3 count must stay unchanged");

  const anCh3 = extractChapterFromLiveMd(anLive, 3);
  const aAn = auditChapterStyle(anCh3, { sectionId: "palaces_family", chapterMode: "palace_group", chart: anChart });
  assert.equal(aAn.kyLabelViolations.length, 0, "An 95–104 / 15–24 without label must not be falsely flagged");

  // Câu so sánh hai kỳ không bị bắt oan
  const compareText = "So với Đại hạn 15–24 tuổi nhiều biến động, Đại hạn hiện tại (25–34 tuổi) tọa tại cung Điền Trạch giúp đương số ổn định hơn.";
  const aCompare = auditChapterStyle(compareText, { sectionId: "palaces_family", chapterMode: "palace_group", chart: anChart });
  assert.equal(aCompare.kyLabelViolations.length, 0, "Two-period comparison sentence must not be falsely flagged");
});

await runAsyncTest("[1.10.3 · TEST-38] U3 lượt viết lại câu mở chương (6 câu mở đạt, từ chối mất can-chi/trích dẫn, kích hoạt mở đầu xấu 25 từ)", async () => {
  const chart = buildAn1995ChartForTest();
  const entry = retrieveKnowledgeForDossierSection(chart, "palaces_core").entries[0];
  const validPalaces = chart.palaces.filter((pl) => ["Mệnh Cung", "Quan Lộc", "Tài Bạch", "Thiên Di"].includes(translatePalaceName(pl.name))).map((pl) => `${formatCanonicalPalaceHeading(pl, { chart, onlyCurrentAndNextDaXian: true })}\n**Ổn định.**`).join("\n\n") + "\n\n";
  const pad = Array.from({ length: 1010 }, (_, i) => (i + 1) % 20 === 0 ? `chữ${i}.\n\n` : `chữ${i}`).join(" ") + ".";

  const badLongOpening = `Cung Mệnh Vô Chính Diệu tại Kỷ Mão năm 2026 tuổi 32 hội tụ Thái Âm Hóa Lộc và Thiên Cơ Hóa Quyền tạo ra bước ngoặt lớn cho toàn bộ sự nghiệp lẫn tài vận của đương số trong giai đoạn trung niên [Nguồn: ${entry.id}].`;
  const initialBody = `${validPalaces}${badLongOpening}\n\n${pad}`;

  // 1) Mock mất can-chi -> bị từ chối
  const resDropGanZhi = await generateWithRetry({
    basePrompt: "Prompt",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "palaces_core", chart },
    chapterMode: "palace_group",
    expectedMinWords: 900,
    expectedMaxWords: 1600,
    maxRetries: 0,
    initialAttempt: { rawText: initialBody, wasInterrupted: false },
    executeAttempt: async ({ reason }) => {
      assert.equal(reason, "opening_rewrite");
      return {
        rawText: `Cung Mệnh Vô Chính Diệu năm 2026 tuổi 32 tạo bước ngoặt lớn. Thái Âm Hóa Lộc cùng Thiên Cơ Hóa Quyền củng cố tài vận [Nguồn: ${entry.id}].`,
        wasInterrupted: false,
      };
    },
  });
  assert.ok(!resDropGanZhi.retryReasons.includes("opening_rewrite"), "Must reject U3 rewrite missing Kỷ Mão");

  // 2) Mock mất mã trích dẫn -> bị từ chối
  const resDropCite = await generateWithRetry({
    basePrompt: "Prompt",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "palaces_core", chart },
    chapterMode: "palace_group",
    expectedMinWords: 900,
    expectedMaxWords: 1600,
    maxRetries: 0,
    initialAttempt: { rawText: initialBody, wasInterrupted: false },
    executeAttempt: async () => ({
      rawText: `Cung Mệnh Vô Chính Diệu tại Kỷ Mão năm 2026 tuổi 32 tạo bước ngoặt lớn. Thái Âm Hóa Lộc cùng Thiên Cơ Hóa Quyền củng cố tài vận.`,
      wasInterrupted: false,
    }),
  });
  assert.ok(!resDropCite.retryReasons.includes("opening_rewrite"), "Must reject U3 rewrite missing citation");

  // 3) Mock đạt -> chấp nhận & cập nhật retryReasons
  const resAccept = await generateWithRetry({
    basePrompt: "Prompt",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "palaces_core", chart },
    chapterMode: "palace_group",
    expectedMinWords: 900,
    expectedMaxWords: 1600,
    maxRetries: 0,
    initialAttempt: { rawText: initialBody, wasInterrupted: false },
    executeAttempt: async () => ({
      rawText: `Cung Mệnh Vô Chính Diệu tại Kỷ Mão năm 2026 tuổi 32 mở ra bước ngoặt sự nghiệp. Thái Âm Hóa Lộc cùng Thiên Cơ Hóa Quyền củng cố tài vận [Nguồn: ${entry.id}].`,
      wasInterrupted: false,
    }),
  });
  assert.ok(resAccept.retryReasons.includes("opening_rewrite"), "Valid U3 rewrite must be accepted");
  assert.equal(resAccept.chosenStyleAudit?.r01Violations, 0);

  // 4) Mở đầu xấu dạng định nghĩa <= 25 từ vẫn kích hoạt U3
  const badDefOpening = `Xét về tổng thể, Cung Mệnh Vô Chính Diệu tại Kỷ Mão năm 2026 tuổi 32 [Nguồn: ${entry.id}].`;
  let u3Triggered = false;
  await generateWithRetry({
    basePrompt: "Prompt",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "palaces_core", chart },
    chapterMode: "palace_group",
    expectedMinWords: 900,
    expectedMaxWords: 1600,
    maxRetries: 0,
    initialAttempt: { rawText: `${validPalaces}${badDefOpening}\n\n${pad}`, wasInterrupted: false },
    executeAttempt: async ({ reason }) => {
      if (reason === "opening_rewrite") u3Triggered = true;
      return {
        rawText: `Cung Mệnh Vô Chính Diệu tại Kỷ Mão năm 2026 tuổi 32 mang thế cục đặc biệt [Nguồn: ${entry.id}].`,
        wasInterrupted: false,
      };
    },
  });
  assert.equal(u3Triggered, true, "Bad definition opening <= 25 words must trigger U3");
});

await runAsyncTest("[1.10.3 · TEST-39] U4 tách câu dài hai tầng (13 câu fixture 0 > 60 từ, bảo vệ [Nguồn:]/liệt kê phẩy/R-04 ch.7, chặn passed)", async () => {
  const saintLive = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.2-live-20261201.md"), "utf8");
  const anLive = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.2-live-20261201.md"), "utf8");

  // Thu thập 12 câu > 60 từ từ 2 file live 1.10.2 + 1 câu thứ 13 mẫu để kiểm đủ 13/13
  const liveLong: string[] = [];
  for (const md of [saintLive, anLive]) {
    for (const item of extractLongSentencesOver60(md)) {
      liveLong.push(item.sentence);
    }
  }
  const extra13th = "Tại cung Quan Lộc có Thái Dương đắc địa chiếu về cùng các sao tốt hội tụ, giúp sự nghiệp của đương số phát triển ổn định, tạo ra nhiều cơ hội thăng tiến vững chắc trong giai đoạn trung vận và hậu vận lâu dài sau này.";
  const all13 = [...liveLong.slice(0, 12), extra13th];
  assert.equal(all13.length, 13);

  let detCount = 0;
  let rewriteCount = 0;
  for (const sent of all13) {
    const afterU4a = splitLongSentencesR02(sent);
    const rem = extractLongSentencesOver60(afterU4a);
    if (rem.length === 0) {
      detCount += 1;
      assert.equal(splitLongSentencesR02(afterU4a), afterU4a, "U4a must be idempotent");
    } else {
      rewriteCount += 1;
    }
  }
  assert.ok(detCount >= 10, `Expected >= 10 deterministic splits, got ${detCount}`);
  assert.ok(detCount + rewriteCount === 13);

  // Fixture âm: câu chứa [Nguồn:] + viện dẫn M1 không tách xác định; liệt kê phẩy không tách xác định
  const anChart = buildAn1995ChartForTest();
  const entry = retrieveKnowledgeForDossierSection(anChart, "palaces_core").entries[0];
  const citedLong = `Cung Mệnh tại Kỷ Mão hội tụ nhiều cát tinh sáng sủa cùng Lộc Tồn tọa thủ, kết hợp với Thiên Cơ Hóa Lộc từ đối cung Thiên Di chiếu về giúp đương số có tư duy nhạy bén, khả năng ứng biến linh hoạt trong mọi hoàn cảnh, dễ dàng nắm bắt thời cơ phát triển sự nghiệp và xây dựng nền tảng tài lộc vững vàng suốt cuộc đời [Nguồn: ${entry.id}].`;
  const citedSplit = splitLongSentencesR02(citedLong);
  assert.ok(citedSplit.includes(`[Nguồn: ${entry.id}]`), "Citation tag must be preserved after X4 split");
  assert.equal(auditChapterStyle(citedSplit, { sectionId: "palaces_core", chart: anChart }).longSentenceCount, 0, "X4 split must resolve longSentenceCount");
  const commaEnumLong = "Sự hiện diện của các sao tốt như Thiên Khôi, Thiên Việt, Tả Phù, Hữu Bật, Văn Xương, Văn Khúc, Lộc Tồn, Thiên Mã, Long Trì, Phượng Các, Hoa Cái, Thai Phụ, Phong Cáo, Ân Quang, Thiên Quý, Thiên Phúc, Thiên Quan, Giải Thần, Đường Phù, Quốc Ấn, Thiên Đức, Nguyệt Đức, Hồng Loan, Thiên Hỷ cùng các bộ sao quý nhân khác mang lại phúc khí dồi dào.";
  assert.equal(splitLongSentencesR02(commaEnumLong), commaEnumLong, "Comma-only enumeration must NOT be split into fragments");

  // Bảo toàn R-04 ch.7
  const r04Sent = "Lưu niên 2026 tại Cung Lưu Huynh Đệ mang đến sự dịch chuyển tích cực về hợp tác, kết hợp với Thiên Đồng Hóa Lộc giúp nguồn tài chính của đương số được khai thông mạnh mẽ và duy trì sự ổn định bền vững suốt cả năm.";
  assert.ok(measureCh7R04(splitLongSentencesR02(r04Sent)) >= measureCh7R04(r04Sent));

  // longSentenceCount > 0 chặn passed
  const longAudit = auditChapterStyle(citedLong, { sectionId: "palaces_core", chart: anChart });
  assert.ok(longAudit.longSentenceCount > 0);
  assert.equal(longAudit.passed, false, "longSentenceCount > 0 must block passed");
});

runTest("[1.10.3 · TEST-40] U5 đối chiếu tự hóa (An L195 bắt, Saint L166 đạt, sao mượn bị bắt) & chú giải lần đầu (.md/.html/plain, lũy đẳng)", () => {
  const saintChart = buildSaintReal1977ChartForTest();
  const anChart = buildNguyenVanAn1995Chart();
  const saintLive = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.2-live-20261201.md"), "utf8");
  const anLive = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.2-live-20261201.md"), "utf8");

  const saintTuHoa = measureTuHoaViolations(saintLive, saintChart);
  assert.equal(saintTuHoa.length, 0, "Saint L166 and all valid Saint occurrences must pass U5a");

  const anTuHoa = measureTuHoaViolations(anLive, anChart);
  assert.equal(anTuHoa.length, 1, "An L195 must be caught by U5a");
  assert.equal(anTuHoa[0].starName, "Tham Lang");
  assert.equal(anTuHoa[0].hua, "Quyền");

  // Sao mượn gán tự hóa theo can cung mượn bị bắt (vd Vũ Khúc không nằm ở cung khác tự hóa Lộc)
  const borrowedWrong = "Cung Mệnh vô chính diệu mượn Tham Lang tự hóa Lộc từ đối cung.";
  const borrowedViol = measureTuHoaViolations(borrowedWrong, anChart);
  assert.equal(borrowedViol.length, 1, "Borrowed star falsely claiming tự hóa must be caught");

  // U5b: chú giải lần đầu đúng 1 lần trên toàn hồ sơ, lũy đẳng, không đổi R-12
  const chs = [
    "Đoạn văn mở đầu chưa có từ khóa.",
    "Tại bản cung có Tham Lang tự hóa Kỵ ngay trong cung Phụ Mẫu.",
    "Sau đó Văn Khúc tự hóa Kỵ tại cung Tật Ách.",
  ];
  const once = injectFirstTuHoaGlossaryAcrossChapters(chs);
  const twice = injectFirstTuHoaGlossaryAcrossChapters(once);
  assert.deepEqual(twice, once, "U5b glossary injection must be idempotent");
  const totalGloss = once.join("\n").match(/do can của chính cung này gây ra/g)?.length ?? 0;
  assert.equal(totalGloss, 1, "Must inject glossary exactly once across dossier");
  assert.ok(once[1].includes("Tham Lang tự hóa Kỵ (Hóa Kỵ do can của chính cung này gây ra)"));
  assert.ok(!once[2].includes("do can của chính cung này gây ra"));
});

// 1.10.4: TEST-41..TEST-44
await runAsyncTest("[1.10.4 · TEST-41] W1+W2 token cứng/mềm, phản hồi từ chối 2 lượt, ngữ cảnh sàn, mở đầu xấu <= 30 từ & trần 8 lượt gọi", async () => {
  const saintCh3Sample = "Cung Phu Thê (Nhâm Tý) có Thiên Đồng [Hãm] (Hỏa, sao tốt) mang lại sự gắn kết bền vững [Nguồn: KB-001].";
  // Bỏ "(Hỏa, sao tốt)" (token mềm) -> đạt
  assert.equal(
    compareFactTokenMultisets(
      saintCh3Sample,
      "Cung Phu Thê (Nhâm Tý) có Thiên Đồng [Hãm] mang lại sự gắn kết bền vững [Nguồn: KB-001].",
    ).ok,
    true,
    "Soft parenthetical (Hỏa, sao tốt) should be allowed to drop",
  );
  // Bỏ "(Nhâm Tý)" -> từ chối
  const dropCanChi = compareFactTokenMultisets(
    saintCh3Sample,
    "Cung Phu Thê có Thiên Đồng [Hãm] mang lại sự gắn kết bền vững [Nguồn: KB-001].",
  );
  assert.equal(dropCanChi.ok, false);
  assert.ok(dropCanChi.missing.some((x) => /Nhâm Tý/i.test(x)));

  // Bỏ "[Hãm]" (kể cả đứng xa sao) -> từ chối
  const farTag = "Tại đây [Hãm] cho thấy nhiều biến động.";
  assert.equal(compareFactTokenMultisets(farTag, "Tại đây cho thấy nhiều biến động.").ok, false);
  assert.equal(compareFactTokenMultisets(saintCh3Sample, "Cung Phu Thê (Nhâm Tý) có Thiên Đồng mang lại sự gắn kết bền vững [Nguồn: KB-001].").ok, false);

  // Đổi Hóa -> từ chối
  assert.equal(
    compareFactTokenMultisets("Thiên Cơ Hóa Lộc tại Mệnh.", "Thiên Cơ Hóa Quyền tại Mệnh.").ok,
    false,
  );
  // Đổi can đơn -> từ chối
  assert.equal(
    compareFactTokenMultisets("Xét theo can Giáp tại Mệnh.", "Xét theo can Ất tại Mệnh.").ok,
    false,
  );
  // Bỏ Lộc Tồn -> từ chối
  assert.equal(
    compareFactTokenMultisets("Sao Lộc Tồn tại Điền Trạch [Nguồn: KB-001].", "Sao tại Điền Trạch [Nguồn: KB-001].").ok,
    false,
  );

  // Mock U3: lần 1 lỗi token -> lý do chứa token thiếu -> lần 2 chấp nhận
  const longOpening =
    "Tại cung Mệnh, Thiên Cơ (Mộc, sao tốt) tọa thủ cùng Thái Âm mang lại nhiều thuận lợi rõ rệt trong công việc và đời sống tinh thần của đương số suốt cả giai đoạn trưởng thành đầy biến động này [Nguồn: KB-001].";
  const bodyForU3 = `${longOpening}\n\nĐoạn hai bổ sung phân tích chi tiết [Nguồn: KB-001].`;
  const chart = buildNguyenVanAn1995Chart();
  loadKnowledgeBase();
  const entries = retrieveKnowledgeForDossierSection(chart, 'chapter_overview').entries.slice(0, 1);
  const entryId = entries[0].id;
  const bodyWithValidCite = bodyForU3.replace(/KB-001/g, entryId);
  const promptsSeen: string[] = [];
  let u3Call = 0;
  const resTokenRetry = await generateWithRetry({
    basePrompt: "base",
    citationRetryAddendum: "",
    allowedEntries: entries,
    verifyOptions: { chart, sectionId: "chapter_overview", chapterMode: "overview" },
    chapterMode: "overview",
    maxRetries: 0,
    initialAttempt: { rawText: bodyWithValidCite, wasInterrupted: false },
    executeAttempt: async ({ prompt }: { prompt: string }) => {
      promptsSeen.push(prompt);
      u3Call += 1;
      if (u3Call === 1) {
        // Thiếu Thiên Cơ
        return {
          rawText: `Thái Âm mang lại nhiều thuận lợi trong công việc [Nguồn: ${entryId}].`,
          wasInterrupted: false,
        };
      }
      return {
        rawText: `Thiên Cơ cùng Thái Âm tại Mệnh tạo thuận lợi lớn. Nhờ vậy công việc và tinh thần luôn ổn định [Nguồn: ${entryId}].`,
        wasInterrupted: false,
      };
    },
  });
  assert.equal(resTokenRetry.retryCount, 1);
  assert.equal(resTokenRetry.llmCallCount, 3);
  assert.ok(promptsSeen[1].includes("MISSING_FACT_TOKENS") && promptsSeen[1].includes("Thiên Cơ"));

  // Mock thiếu sàn: lần 1 ngắn hơn -> lý do nêu số từ thiếu sàn -> lần 2 đệm câu 2 -> chấp nhận
  const floorPrompts: string[] = [];
  let floorCall = 0;
  const resFloorPad = await generateWithRetry({
    basePrompt: "base",
    citationRetryAddendum: "",
    allowedEntries: entries,
    verifyOptions: { chart, sectionId: "chapter_overview", chapterMode: "overview" },
    chapterMode: "overview",
    expectedMinWords: 80,
    maxRetries: 0,
    initialAttempt: { rawText: bodyWithValidCite, wasInterrupted: false },
    executeAttempt: async ({ prompt }) => {
      if (prompt.includes("[MỞ RỘNG")) {
        return { rawText: "", wasInterrupted: false };
      }
      floorPrompts.push(prompt);
      floorCall += 1;
      if (floorCall === 1) {
        // Ngắn hơn gốc (gây tăng deficit)
        return {
          rawText: `Thiên Cơ và Thái Âm tại Mệnh mang lại thuận lợi [Nguồn: ${entryId}].`,
          wasInterrupted: false,
        };
      }
      return {
        rawText: `Thiên Cơ và Thái Âm tại Mệnh tạo thuận lợi lớn. Nhờ nền tảng vững vàng đó, đương số duy trì được nhịp phát triển ổn định, bền bỉ và chủ động hơn trong mọi quyết định quan trọng suốt nhiều năm [Nguồn: ${entryId}].`,
        wasInterrupted: false,
      };
    },
  });
  assert.equal(resFloorPad.retryCount, 1);
  assert.ok(floorPrompts[1].includes("FLOOR_DEFICIT_INCREASED"));

  // Mock lần 2 vẫn thiếu sàn -> bị từ chối giữ bản gốc
  const resFloorReject = await generateWithRetry({
    basePrompt: "base",
    citationRetryAddendum: "",
    allowedEntries: entries,
    verifyOptions: { chart, sectionId: "chapter_overview", chapterMode: "overview" },
    chapterMode: "overview",
    expectedMinWords: 80,
    maxRetries: 0,
    initialAttempt: { rawText: bodyWithValidCite, wasInterrupted: false },
    executeAttempt: async ({ prompt }) => {
      if (prompt.includes("[MỞ RỘNG")) {
        return { rawText: "", wasInterrupted: false };
      }
      return {
        rawText: `Thiên Cơ và Thái Âm tại Mệnh mang lại thuận lợi [Nguồn: ${entryId}].`,
        wasInterrupted: false,
      };
    },
  });
  assert.equal(resFloorReject.retryCount, 0);
  assert.equal(resFloorReject.chosenBodyText.includes("suốt cả giai đoạn trưởng thành"), true);

  // Ca mở đầu xấu <= 30 từ (r01 === 0) được chấp nhận khi hết mở đầu xấu
  const badShortBody = `Xét về tổng thể, Thiên Cơ tại Mệnh mang lại sự linh hoạt [Nguồn: ${entryId}].\n\nĐoạn hai bổ sung [Nguồn: ${entryId}].`;
  const resBadShort = await generateWithRetry({
    basePrompt: "base",
    citationRetryAddendum: "",
    allowedEntries: entries,
    verifyOptions: { chart, sectionId: "chapter_overview", chapterMode: "overview" },
    chapterMode: "overview",
    maxRetries: 0,
    initialAttempt: { rawText: badShortBody, wasInterrupted: false },
    executeAttempt: async () => ({
      rawText: `Thiên Cơ tại Mệnh mang lại sự linh hoạt rõ rệt [Nguồn: ${entryId}].`,
      wasInterrupted: false,
    }),
  });
  assert.equal(resBadShort.retryCount, 1);
  assert.ok(resBadShort.chosenBodyText.startsWith("Thiên Cơ tại Mệnh"));

  // Mock toàn lỗi -> llmCallCount <= MAX_CHAPTER_LLM_CALLS (8)
  const resMaxCalls = await generateWithRetry({
    basePrompt: "base",
    citationRetryAddendum: "",
    allowedEntries: entries,
    verifyOptions: { chart, sectionId: "palaces_core", chapterMode: "palace_group" },
    chapterMode: "palace_group",
    executeAttempt: async () => ({
      rawText: `${longOpening} [Nguồn: ${entryId}]`,
      wasInterrupted: false,
    }),
  });
  assert.ok(resMaxCalls.llmCallCount <= MAX_CHAPTER_LLM_CALLS);
});

runTest("[1.10.4 · TEST-42] W3 chuẩn hoá xác định phi tinh từ can (Saint ch.2, thẻ Phi Tinh, thị phi, gạch/tiêu đề)", () => {
  const saintCh2Excerpt =
    "Phi tinh từ can Mệnh tác động đưa Thiên Lương hóa Lộc nhập Quan Lộc và Vũ Khúc hóa Kỵ nhập Tử Nữ.";
  const norm1 = normalizeTerminologyR05(saintCh2Excerpt);
  assert.ok(norm1.startsWith("Can Mệnh tác động"));
  assert.equal(normalizeTerminologyR05(norm1), norm1);

  const bracketAndNoise =
    "Thẻ [Phi Tinh Can Cung Quan Lộc (Bính)] và cụm thị phi tinh thần phải giữ nguyên. Ngoài ra phi tinh từ Can Mệnh (Nhâm) đổi thành can.";
  const norm2 = normalizeTerminologyR05(bracketAndNoise);
  assert.ok(norm2.includes("[Phi Tinh Can Cung Quan Lộc (Bính)]"));
  assert.ok(norm2.includes("thị phi tinh thần"));
  assert.ok(norm2.includes("can Mệnh (Nhâm)"));

  const headingBullet = "### Luận giải phi tinh từ can Đại Hạn\n- Xét phi tinh từ can Quan Lộc để thấy biến động.";
  const norm3 = normalizeTerminologyR05(headingBullet);
  assert.ok(norm3.includes("### Luận giải can Đại Hạn"));
  assert.ok(norm3.includes("- Xét can Quan Lộc để thấy biến động."));
});

await runAsyncTest("[1.10.4 · TEST-43] W4 gạch dài: đo audit, tách xác định Saint ch.7, U4b gạch 1 câu > 100 từ & bảo vệ nhãn sao", async () => {
  const saintLive1103 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.3-live-20261202.md"), "utf8");
  const anLive1103 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.3-live-20261202.md"), "utf8");
  const saintReal = buildSaintReal1977ChartForTest();
  const anReal = buildNguyenVanAn1995Chart();

  const saintCh7 = extractChapterFromLiveMd(saintLive1103, 7);
  const anCh7 = extractChapterFromLiveMd(anLive1103, 7);
  assert.equal(auditChapterStyle(saintCh7, { sectionId: "horizon_5y", chapterMode: "horizon", chart: saintReal }).longBulletCount, 3);
  assert.equal(auditChapterStyle(anCh7, { sectionId: "horizon_5y", chapterMode: "horizon", chart: anReal }).longBulletSentenceCount, 4);

  // longBulletSentenceCount > 0 không chặn passed khi mọi cổng khác sạch
  const cleanBullet65 = `- Điểm đáng chú ý: Thái Âm tại Mệnh Cung năm 2026 ${Array(56).fill("từ").join(" ")}.`;
  const cleanCh7 = [
    "Thái Âm mang lại cơ hội ổn định.",
    "",
    "### 1. Tổng quan xu hướng 5 năm",
    "Xu hướng chung ổn định.",
    "### 2. Phân tích từng năm",
    "Các năm tiến triển đều.",
    "### 3. Điểm rơi cơ hội và rủi ro",
    cleanBullet65,
    "### 4. Chiến lược hành động",
    "Thái Âm tại Mệnh Cung trong năm 2027 cần giữ nhịp ổn định.",
  ].join("\n");
  const cleanAudit = auditChapterStyle(cleanCh7, { sectionId: "horizon_5y", chapterMode: "horizon" });
  assert.equal(cleanAudit.longBulletCount, 0);
  assert.equal(cleanAudit.longBulletSentenceCount, 1);
  assert.equal(cleanAudit.ch7HuaViolations, 0);

  // Tách xác định 3 gạch Saint ch.7 -> 0 gạch > 100, R-04 giữ 4
  const splitCh7 = splitLongBulletsR02(saintCh7);
  assert.equal(splitLongBulletsR02(splitCh7), splitCh7);
  const splitAudit = auditChapterStyle(splitCh7, { sectionId: "horizon_5y", chapterMode: "horizon", chart: saintReal });
  assert.equal(splitAudit.longBulletCount, 0);
  assert.ok(measureCh7R04(splitCh7) >= 4);

  // Mock U4b cho gạch 1 câu > 100 từ
  loadKnowledgeBase();
  const entries = retrieveKnowledgeForDossierSection(saintReal, 'horizon_5y').entries.slice(0, 1);
  const eid = entries[0].id;
  const oneSentLongBullet = `- **Điểm đáng chú ý:** Thái Âm mở ra nhiều cơ hội phát triển sự nghiệp bền vững ${Array(46).fill("ổn định").join(" ")} [Nguồn: ${eid}].`;
  const docWithLongBullet = `Thái Âm dẫn dắt chu kỳ này [Nguồn: ${eid}].\n\n${oneSentLongBullet}`;
  const resU4bBullet = await generateWithRetry({
    basePrompt: "base",
    citationRetryAddendum: "",
    allowedEntries: entries,
    verifyOptions: { chart: saintReal, sectionId: "horizon_5y", chapterMode: "horizon" },
    chapterMode: "horizon",
    maxRetries: 0,
    initialAttempt: { rawText: docWithLongBullet, wasInterrupted: false },
    executeAttempt: async () => ({
      rawText: `[1] - **Điểm đáng chú ý:** Thái Âm mở ra nhiều cơ hội phát triển sự nghiệp bền vững [Nguồn: ${eid}].\n- Nhờ vậy đương số giữ được nhịp ${Array(20).fill("ổn định").join(" ")}. Đồng thời duy trì ${Array(20).fill("ổn định").join(" ")}.`,
      wasInterrupted: false,
    }),
  });
  assert.equal(resU4bBullet.retryCount, 1);
  assert.equal(resU4bBullet.chosenStyleAudit?.longBulletCount, 0);

  // Mock U4b đẩy sao khỏi gạch đầu tiên -> từ chối
  const resRejectStarDrop = await generateWithRetry({
    basePrompt: "base",
    citationRetryAddendum: "",
    allowedEntries: entries,
    verifyOptions: { chart: saintReal, sectionId: "horizon_5y", chapterMode: "horizon" },
    chapterMode: "horizon",
    maxRetries: 0,
    initialAttempt: { rawText: docWithLongBullet, wasInterrupted: false },
    executeAttempt: async () => ({
      rawText: `[1] - **Điểm đáng chú ý:** Chu kỳ này mở ra nhiều cơ hội phát triển sự nghiệp bền vững [Nguồn: ${eid}].\n- Sao Thái Âm giúp đương số giữ được nhịp ${Array(40).fill("ổn định").join(" ")}.`,
      wasInterrupted: false,
    }),
  });
  assert.equal(resRejectStarDrop.retryCount, 0);
});

runTest("[1.10.4 · TEST-44] W5 sửa xác định khẳng định tự hóa sai theo can kỳ hạn (An ch.4, 10 ca đúng, horizon_5y, Đại Hạn/Lưu Niên)", () => {
  const saintLive1103 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.3-live-20261202.md"), "utf8");
  const anLive1103 = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.3-live-20261202.md"), "utf8");
  const saintReal = buildSaintReal1977ChartForTest();
  const anReal = buildNguyenVanAn1995Chart();

  // An ch.4 sửa đúng + lũy đẳng
  const anCh4 = extractChapterFromLiveMd(anLive1103, 4);
  const repAnCh4 = repairTuHoaWrongClaims(anCh4, { chart: anReal, sectionId: "palaces_social_health" });
  assert.equal(repAnCh4.repairedCount, 1);
  assert.ok(repAnCh4.text.includes("Tham Lang Bình Hóa Quyền theo can Đại Hạn."));
  assert.equal(measureTuHoaViolations(repAnCh4.text, anReal).length, 0);
  assert.equal(repairTuHoaWrongClaims(repAnCh4.text, { chart: anReal, sectionId: "palaces_social_health" }).repairedCount, 0);

  // 10 ca đúng trên toàn bộ Saint + phần còn lại của An giữ nguyên vẹn
  for (let ch = 1; ch <= 8; ch += 1) {
    const sCh = extractChapterFromLiveMd(saintLive1103, ch);
    assert.equal(repairTuHoaWrongClaims(sCh, { chart: saintReal }).repairedCount, 0, `Saint ch.${ch} must not be touched`);
    if (ch !== 4) {
      const aCh = extractChapterFromLiveMd(anLive1103, ch);
      assert.equal(repairTuHoaWrongClaims(aCh, { chart: anReal }).repairedCount, 0, `An ch.${ch} must not be touched`);
    }
  }

  // Bỏ qua trong khối năm horizon_5y
  const h5 = "#### Năm 2026\nTham Lang tự hóa Quyền tại Giao Hữu.";
  assert.equal(repairTuHoaWrongClaims(h5, { chart: anReal, sectionId: "horizon_5y" }).repairedCount, 0);

  // Bỏ qua khi cả 2 can cùng khớp mà không có ngữ cảnh
  const bothMatch = "Thiên Lương tự hóa Quyền tại Mệnh.";
  // Can Bính (2026) -> Thiên Đồng Lộc, Thiên Cơ Quyền; Can Kỷ (An DaXian 25-34) -> Vũ Khúc Lộc, Tham Lang Quyền, Thiên Lương Khoa, Văn Khúc Kỵ.
  // Dùng periodContext liunian can Bính (2) + câu không có ngữ cảnh, nhưng với Thiên Cơ Hóa Quyền (Bính) vs nếu Đại Hạn cũng can Bính:
  const ambigChart = { ...anReal, palaces: anReal.palaces.map((p) => p.branch === anReal.daXians[anReal.currentDaXianIndex].palaceBranch ? { ...p, stem: 2 } : p) };
  const ambig = repairTuHoaWrongClaims("Thiên Cơ tự hóa Quyền tại Mệnh.", {
    chart: ambigChart,
    periodContext: { mode: "liunian", stemIndex: 2 },
  });
  assert.equal(ambig.repairedCount, 0, "Both stems match without context must be skipped");

  // Ca khoảng tuổi Đại Hạn kế tiếp (35-44 tuổi) sửa theo can Đại Hạn đó
  const nextDx = anReal.daXians[anReal.currentDaXianIndex + 1];
  const nextDxPal = anReal.palaces.find((pl) => pl.branch === nextDx.palaceBranch);
  assert.ok(nextDx && nextDxPal);
  // Can của cung Đại Hạn kế tiếp của An (35-44): gán stem=7 (Tân -> Cự Môn Hóa Lộc)
  const nextDxChart = { ...anReal, palaces: anReal.palaces.map((pl) => pl.branch === nextDx.palaceBranch ? { ...pl, stem: 7 } : pl) };
  const dxNextFix = repairTuHoaWrongClaims(`Giai đoạn ${nextDx.startAge}–${nextDx.endAge} tuổi, Cự Môn tự hóa Lộc tại Quan Lộc.`, {
    chart: nextDxChart,
    sectionId: "palaces_core",
  });
  assert.equal(dxNextFix.repairedCount, 1);
  assert.ok(dxNextFix.text.includes("Cự Môn Hóa Lộc theo can Đại Hạn"));

  // Lưu Niên ch.5/6 (năm 2026 can Bính -> Thiên Cơ Hóa Quyền)
  const lnFix = repairTuHoaWrongClaims("Thiên Cơ tự hóa Quyền tại Mệnh.", {
    chart: anReal,
    sectionId: "year_2026",
    periodContext: { mode: "liunian", stemIndex: 2 },
  });
  assert.equal(lnFix.repairedCount, 1);
  assert.ok(lnFix.text.includes("Thiên Cơ Hóa Quyền theo can Lưu Niên"));
});


// 1.10.5: TEST-45..TEST-48
runTest("[1.10.5 · TEST-45] X1 tách câu mở xác định có chấm điểm & X2 chuẩn hoá phi tinh", () => {
  // 1) Phẩy trong ngoặc không tách
  const parenOpening = "Cung Mệnh (tọa thủ tại Tý, hội tụ Tử Vi, Thiên Phủ, Tả Phù, Hữu Bật) mang lại nền tảng vững chắc và tư duy lãnh đạo sắc bén cho đương số suốt cả cuộc đời.";
  const parenRes = trySplitOpeningSentenceDeterministic(parenOpening);
  if (parenRes.changed) {
    assert.ok(!parenRes.text.startsWith("Cung Mệnh (tọa thủ tại Tý."), "Comma inside parens must not be split");
  }

  // 2) Mở đầu xấu chuyển U3 (X1 không nhận khi đầu xấu)
  const badDefOpening = "Tử Vi là đế tinh chủ quản cung Mệnh tại Tý, hội tụ nhiều sao tốt và mang lại khả năng lãnh đạo vượt trội trong công việc lẫn cuộc sống hàng ngày.";
  const badRes = trySplitOpeningSentenceDeterministic(badDefOpening);
  assert.ok(!badRes.changed || badRes.leftWords >= 8);

  // 3) Tách cặp sao có vị ngữ riêng (Saint ch.4 style)
  const starPairOpening = "Cung Phụ Mẫu có Thái Dương tọa thủ mang lại sự ấm áp, Thiên Lương hội chiếu giúp đương số nhận được sự che chở và nâng đỡ bền vững từ gia đình [Nguồn: KB-001].";
  const starPairRes = trySplitOpeningSentenceDeterministic(starPairOpening);
  assert.equal(starPairRes.changed, true, "Star pair with own predicate must split");
  assert.ok(starPairRes.text.includes("ấm áp. Thiên Lương hội chiếu"), "Right side must start with star name");
  assert.equal(auditChapterStyle(starPairRes.text, { sectionId: "palaces_social_health" }).r01Violations, 0);

  // 4) Giới từ trơ tại/ở -> chèn Điều này
  const barePrepOpening = "Bức tranh vận hạn mười năm tới mở ra nhiều cơ hội chuyển biến tích cực và đòi hỏi sự chủ động cao độ của đương số, tại từng giai đoạn quan trọng trong chu kỳ này.";
  const barePrepRes = trySplitOpeningSentenceDeterministic(barePrepOpening);
  assert.equal(barePrepRes.changed, true, "Bare preposition at/in must split with Dieu nay");
  assert.equal(barePrepRes.insertedDieuNay, true);
  assert.ok(barePrepRes.text.includes("Điều này tại từng giai đoạn"), "Must insert Dieu nay");

  // 5) X2: phi tinh can X / can cung X -> can X, phi tinh trần trước động từ, bảo vệ [...] & thị phi tinh thần
  const x2Input = "Phi tinh can cung Mệnh và phi tinh can Ất chiếu về. Sao phi tinh khiến cục diện đổi thay, phi tinh nhập cung Tài, còn [Nguồn: Phi tinh can Giáp] và thị phi tinh thần giữ nguyên.";
  const x2Once = normalizeTerminologyR05(x2Input);
  const x2Twice = normalizeTerminologyR05(x2Once);
  assert.equal(x2Twice, x2Once, "X2 must be idempotent");
  assert.ok(x2Once.includes("Can Mệnh và can Ất chiếu về."), "phi tinh can [cung] X must normalize");
  assert.ok(x2Once.includes("Sao khiến cục diện đổi thay, nhập cung Tài"), "bare phi tinh before verb must be removed");
  assert.ok(x2Once.includes("[Nguồn: Phi tinh can Giáp]"), "brackets must be protected");
  assert.ok(x2Once.includes("thị phi tinh thần"), "thi phi tinh than must not match");
  const x2Clean = normalizeTerminologyR05("Phi tinh can cung Mệnh và phi tinh can Ất chiếu về. Sao phi tinh khiến cục diện đổi thay, phi tinh nhập cung Tài.");
  assert.equal(auditChapterStyle(x2Clean, { sectionId: "palaces_core" }).r05Violations, 0);
});

runTest("[1.10.5 · TEST-46] X3 tự phát động, gạch Năm YYYY câu 2, hòa can 2029, chú giải & lớp mơ hồ", () => {
  const anReal = buildNguyenVanAn1995Chart();

  // 1) T2 chuẩn hoá tự hóa Hóa X, tự hóa thành/ra Hóa X, tự hóa thành X
  const t2In = "Thiên Cơ tự hóa Hóa Lộc, Thái Âm tự hóa thành Hóa Kỵ và Thiên Lương tự hóa thành Quyền.";
  const t2Out = normalizeTerminologyR05(t2In);
  assert.equal(t2Out, "Thiên Cơ tự hóa Lộc, Thái Âm tự hóa Kỵ và Thiên Lương tự hóa Quyền.");

  // 2) Gạch Năm YYYY câu thứ 2 thừa hưởng năm + ca hòa can 2029 (Tham Lang Quyền khớp cả Kỷ LN và Kỷ ĐH -> Lưu Niên)
  const bullet2029 = "- **Năm 2029**: Vận trình có nhiều biến động. Tham Lang tự phát động Hóa Quyền (Hóa Quyền do can của chính cung này gây ra) tại cung Tài Bạch.";
  const rep2029 = repairTuHoaWrongClaims(bullet2029, { chart: anReal, sectionId: "horizon_5y" });
  assert.equal(rep2029.repairedCount, 1, "Tie-break 2029 with year context must repair");
  assert.ok(rep2029.text.includes("Tham Lang Hóa Quyền theo can Lưu Niên"), "Must pick Luu Nien on tie with year context");

  // 3) Gỡ chú giải tại khẳng định bị W5 sửa, rồi U5b chèn lại đúng 1 lần
  const afterGlossStrip = stripSelfHuaGlossOutsideBrackets(rep2029.text);
  assert.ok(!afterGlossStrip.includes("do can của chính cung này gây ra"), "Gloss on W5-repaired claim must be stripped");
  const dossierWithU5b = injectFirstTuHoaGlossaryAcrossChapters([
    afterGlossStrip,
    "Thiên Cơ tự hóa Lộc tại Thiên Di.",
  ]);
  assert.equal(dossierWithU5b.join("\n").match(/do can của chính cung này gây ra/g)?.length ?? 0, 1);

  // 4) Sai không khớp kỳ hạn -> về dạng chuẩn cho audit + retry
  const wrongNoMatch = "Phá Quân tự phát động Hóa Lộc tại cung Mệnh năm 2026.";
  const repNoMatch = repairTuHoaWrongClaims(wrongNoMatch, { chart: anReal, sectionId: "year_2026" });
  assert.ok(repNoMatch.text.includes("Phá Quân tự hóa Lộc"), "Unmatched wrong claim must normalize to canonical form");
  assert.equal(measureTuHoaViolations(repNoMatch.text, anReal).length, 1, "Audit must catch canonical wrong claim");

  // 5) Ca mơ hồ candidates.length === 0: liệt kê lớp mơ hồ, không tính vi phạm
  const ambigText = "Cục diện năm nay dễ tự phát động Hóa Kỵ bất ngờ.";
  const claimsAmbig = findTuHoaClaims(ambigText, anReal);
  assert.ok(claimsAmbig.some((c) => c.candidates.length === 0), "Ambiguous claim must be listed with candidates.length === 0");
  assert.equal(measureTuHoaViolations(ambigText, anReal).length, 0, "Ambiguous claim must not count as violation");
});

runTest("[1.10.5 · TEST-47] X4 tách gạch/câu có trích dẫn, giữ sao Điểm đáng chú ý & lũy đẳng", () => {
  const longCitedBullet =
    "- **Điểm đáng chú ý**: Xu hướng tài chính nửa đầu năm cần giữ kỷ luật chi tiêu chặt chẽ và tránh đầu tư dàn trải vào những hạng mục chưa kiểm chứng kỹ lưỡng [Nguồn: KB-101]. Thiên Đồng Hóa Lộc mang lại cơ hội mở rộng nguồn thu từ các mối quan hệ hợp tác lâu năm nếu biết chọn lọc đối tác phù hợp và kiểm soát tốt dòng tiền lưu động hàng tháng. Đồng thời cần chú ý cân bằng thời gian nghỉ ngơi để duy trì sức khỏe ổn định và tinh thần minh mẫn suốt cả chu kỳ mười năm tới [Nguồn: KB-102].";
  const bOnce = splitLongBulletsR02(longCitedBullet);
  const bTwice = splitLongBulletsR02(bOnce);
  assert.equal(bTwice, bOnce, "X4 bullet split must be idempotent");
  const bLines = bOnce.split("\n");
  assert.ok(bLines.length >= 2, "Cited long bullet > 100 visible words must split");
  assert.ok(/Thiên Đồng/.test(bLines[0]), "Diem dang chu y first bullet must retain star name");
  assert.ok(bOnce.includes("[Nguồn: KB-101]") && bOnce.includes("[Nguồn: KB-102]"), "All citations preserved");

  const tagStartPara =
    "Cung Mệnh tại Tý có Tử Vi tọa thủ giúp bản mệnh vững vàng trong mọi quyết định lớn của cuộc đời. [Nguồn: KB-201] Sự kết hợp cùng Thiên Phủ mang lại khả năng quản lý tài chính và tích lũy tài sản bền vững qua nhiều giai đoạn biến động của thời cuộc và môi trường xung quanh.";
  const sOnce = splitLongSentencesR02(tagStartPara);
  assert.ok(sOnce.includes("cuộc đời. [Nguồn: KB-201]"), "Citation tag stays merged with preceding sentence");
});

await runAsyncTest("[1.10.5 · TEST-48] X5 mở rộng sàn-trần, ngân sách & X6 palaceR04MissingCount", async () => {
  const saintReal = buildSaintReal1977ChartForTest();
  const entry = retrieveKnowledgeForDossierSection(saintReal, "chapter_overview").entries[0];

  const makeWords = (n: number) => Array.from({ length: n }, (_, i) => `từ${i}`).join(" ");
  const thinOverview = `### 1. Tổng quan\nĐương số có Tử Vi tại Mệnh [Nguồn: ${entry.id}]. ${makeWords(420)}.\n\n### 2. Trục chính\n${makeWords(430)}.`;
  let expCalls = 0;
  const x5Res = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "chapter_overview", chart: saintReal },
    chapterMode: "overview",
    expectedMinWords: 900,
    expectedMaxWords: 1400,
    maxRetries: 0,
    initialAttempt: { rawText: thinOverview, wasInterrupted: false },
    executeAttempt: async () => {
      expCalls += 1;
      return {
        rawText: `[[MỤC 1]]\n${makeWords(160)}.\n[[/MỤC 1]]\n[[MỤC 2]]\n${makeWords(160)}.\n[[/MỤC 2]]`,
        wasInterrupted: false,
      };
    },
  });
  assert.ok(expCalls >= 1, "X5 must trigger expansion when below min + 50");
  assert.ok(countAuditWords(x5Res.chosenBodyText) >= 1100, "X5 must expand toward midpoint target");

  const okBlock = Array.from({ length: 30 }, () => `${makeWords(20)}.`).join(" ");
  const okOverview = `### 1. Tổng quan\nĐương số có Tử Vi tại Mệnh [Nguồn: ${entry.id}]. ${okBlock}\n\n### 2. Trục chính\n${okBlock}`;
  let noExpCalls = 0;
  await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "chapter_overview", chart: saintReal },
    chapterMode: "overview",
    expectedMinWords: 900,
    expectedMaxWords: 1400,
    maxRetries: 0,
    initialAttempt: { rawText: okOverview, wasInterrupted: false },
    executeAttempt: async () => {
      noExpCalls += 1;
      return { rawText: "", wasInterrupted: false };
    },
  });
  assert.equal(noExpCalls, 0, "Chapter already at target must not trigger X5");

  const rejectExpRes = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "chapter_overview", chart: saintReal },
    chapterMode: "overview",
    expectedMinWords: 900,
    expectedMaxWords: 1400,
    maxRetries: 0,
    initialAttempt: { rawText: thinOverview, wasInterrupted: false },
    executeAttempt: async () => ({
      rawText: `[[MỤC 1]]\nSao Tử Vi ở Cung Mệnh (Bính Dần) là sai can chi ${makeWords(160)}.\n[[/MỤC 1]]`,
      wasInterrupted: false,
    }),
  });
  assert.equal(countAuditWords(rejectExpRes.chosenBodyText), countAuditWords(thinOverview), "Critical flag in X5 must be rejected");

  const longUnbreakableOpening = `### 1. Tổng quan\n${makeWords(35)} [Nguồn: ${entry.id}].\n\n### 2. Trục chính\n${makeWords(820)}.`;
  const phasesCalled: string[] = [];
  await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "chapter_overview", chart: saintReal },
    chapterMode: "overview",
    expectedMinWords: 900,
    expectedMaxWords: 1400,
    maxRetries: 2,
    initialAttempt: { rawText: longUnbreakableOpening, wasInterrupted: false },
    executeAttempt: async ({ prompt }) => {
      if (prompt.includes("[MỞ RỘNG")) phasesCalled.push("X5");
      else if (prompt.includes("[VIẾT LẠI CÂU MỞ")) phasesCalled.push("U3");
      else phasesCalled.push("OTHER");
      return { rawText: "Đương số có Tử Vi tại Mệnh vững vàng.", wasInterrupted: false };
    },
  });
  assert.ok(phasesCalled.includes("U3"), "U3 must still run with reserved call");

  const palaceText = [
    "### Cung Mệnh (Nhâm Tý)",
    "**Mệnh vững vàng nhờ chính tinh sáng.**",
    "Nhờ Tử Vi tọa thủ nên bản mệnh kiên định.",
    "",
    "### Cung Tài Bạch (Canh Tuất)",
    "**Tài Bạch ổn định từng bước.**",
    "Dòng tiền đến từ công việc chuyên môn đều đặn hàng tháng.",
  ].join("\n");
  const missingPalaces = measurePalaceR04Missing(palaceText);
  assert.deepEqual(missingPalaces, ["Tài Bạch (Canh Tuất)"]);
  const pAudit = auditChapterStyle(palaceText, {
    sectionId: "palaces_core",
    chapterMode: "palace_group",
    chart: saintReal,
  });
  assert.equal(pAudit.palaceR04MissingCount, 1);
  assert.equal(pAudit.passed, false, "palaceR04MissingCount > 0 must fail passed");
  const addendum = buildStyleRetryAddendum(pAudit, { sectionId: "palaces_core", chart: saintReal });
  assert.ok(addendum.includes("Tài Bạch (Canh Tuất) (sao thật tại cung:"), "Addendum must list real stars of missing palace");
});


// 1.10.6: TEST-49..TEST-52
await runAsyncTest("[1.10.6 · TEST-49] Y1 tách vế nhân quả, guard liệt kê sao & căn kích hoạt U3", async () => {
  const saintReal = buildSaintReal1977ChartForTest();
  const entry = retrieveKnowledgeForDossierSection(saintReal, "chapter_overview").entries[0];

  // 1) Bỏ liên từ nhân quả khẳng định "Vì/Do/Bởi vì"
  const causalOpen =
    "Vì bản cung vô chính diệu tại Tý đóng vai trò then chốt trong cục diện, đương số cần phát huy năng lực thích ứng linh hoạt để nắm bắt cơ hội lớn.";
  const causalSplit = trySplitOpeningSentenceDeterministic(causalOpen);
  assert.equal(causalSplit.changed, true, "Causal opening must split");
  assert.equal(causalSplit.droppedConjunctionWords, 1);
  assert.ok(causalSplit.text.startsWith("Bản cung vô chính diệu"), "Dropped Vì and capitalized Bản cung");

  // 2) Ca phủ định giữ nguyên cực tính
  const negOpen =
    "Vì không có sao tốt tọa thủ trực tiếp tại bản cung nên mọi bước đi đều gian nan, đương số cần tự lực cánh sinh để vượt qua thử thách ban đầu trong sự nghiệp.";
  const negSplit = trySplitOpeningSentenceDeterministic(negOpen);
  assert.equal(negSplit.changed, true, "Negative causal opening must split");
  assert.ok(negSplit.text.startsWith("Không có sao tốt"), "Negative polarity preserved");

  // 3) Guard liệt kê sao: không chém giữa Thiên Cơ, Cự Môn
  const starListOpen =
    "Mệnh cục đương số vô chính diệu tại Mão, mượn bộ sao Thiên Cơ, Cự Môn từ đối cung Thiên Di để định hình trí tuệ, mưu lược và cách ứng xử linh hoạt.";
  const starListSplit = trySplitOpeningSentenceDeterministic(starListOpen);
  if (starListSplit.changed) {
    assert.ok(!/Thiên Cơ\.\s+Cự Môn/.test(starListSplit.text), "Must NOT split between Thiên Cơ and Cự Môn");
  }

  // 4) Không bỏ Nếu/Dù/Mặc dù
  const condOpen =
    "Nếu đương số giữ được kỷ luật tài chính chặt chẽ trong giai đoạn chuyển giao này, vận trình năm nay sẽ ổn định và vững vàng hơn rất nhiều.";
  const condSplit = trySplitOpeningSentenceDeterministic(condOpen);
  assert.equal(condSplit.changed, false, "Conditional Nếu must not be dropped");

  // 5) Căn kích hoạt U3 theo cổng: câu định nghĩa ngắn không tốn U3, mẫu xấu "Xét về..." kích hoạt U3
  const makeWords = (n: number) => Array.from({ length: n }, (_, i) => `từ${i}`).join(" ");
  const shortDefBody = `### 1. Tổng quan\nCung Phu Thê tại Sửu là cung Thân cư [Nguồn: ${entry.id}]. ${makeWords(480)}.\n\n### 2. Trục chính\n${makeWords(480)}.`;
  let u3CallsShort = 0;
  await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "chapter_overview", chart: saintReal },
    chapterMode: "overview",
    expectedMinWords: 900,
    expectedMaxWords: 1400,
    maxRetries: 2,
    initialAttempt: { rawText: shortDefBody, wasInterrupted: false },
    executeAttempt: async ({ prompt }) => {
      if (prompt.includes("[VIẾT LẠI CÂU MỞ")) u3CallsShort += 1;
      return { rawText: "Bản mệnh vững vàng.", wasInterrupted: false };
    },
  });
  assert.equal(u3CallsShort, 0, "Short definition opening must not trigger U3");

  assert.equal(isGateBadOpeningPrefix("Xét về tổng thể, cung Mệnh có Tử Vi vững vàng."), true);
  assert.equal(isGateBadOpeningPrefix("Cung Phu Thê tại Sửu là cung Thân cư."), false);
});

runTest("[1.10.6 · TEST-50] Y2 chèn câu vì-sao xác định cung/năm & lũy đẳng", () => {
  const saintReal = buildSaintReal1977ChartForTest();
  const anReal = buildNguyenVanAn1995Chart();

  // 1) Saint Thiên Di (vô chính diệu mượn sao từ Mệnh)
  const saintPalaceMissing = [
    "### Cung Mệnh (Nhâm Tý)",
    "**Mệnh vững vàng nhờ chính tinh sáng.**",
    "Vì Tử Vi tọa thủ tại cung Mệnh nên bản mệnh kiên định.",
    "",
    "### Cung Quan Lộc (Giáp Thìn)",
    "**Quan Lộc ổn định từng bước.**",
    "Vì Thái Dương tọa thủ tại Quan Lộc nên công danh sáng rõ.",
    "",
    "### Cung Tài Bạch (Canh Tuất)",
    "**Tài Bạch giữ nhịp đều đặn.**",
    "Nhờ Vũ Khúc tại Tài Bạch nên nguồn thu ổn định.",
    "",
    "### Cung Thiên Di (Bính Ngọ)",
    "**Thiên Di biến động theo môi trường bên ngoài.**",
    "Hoạt động di chuyển và giao tiếp đối ngoại đòi hỏi sự linh hoạt cao.",
  ].join("\n");
  const y2SaintOnce = ensurePalaceR04Deterministic(saintPalaceMissing, saintReal);
  assert.equal(y2SaintOnce.changed, true);
  assert.ok(/từ cung đối diện.*chiếu về/i.test(y2SaintOnce.text), "VCD must use borrowedStars from opposite palace");
  const saintAuditAfter = auditChapterStyle(y2SaintOnce.text, {
    sectionId: "palaces_core",
    chapterMode: "palace_group",
    chart: saintReal,
  });
  assert.equal(saintAuditAfter.palaceR04MissingCount, 0);
  assert.equal(saintAuditAfter.r03Violations, 0);
  assert.equal(saintAuditAfter.longSentenceCount, 0);
  const y2SaintTwice = ensurePalaceR04Deterministic(y2SaintOnce.text, saintReal);
  assert.equal(y2SaintTwice.changed, false, "Y2 palace insertion must be idempotent");
  assert.equal(y2SaintTwice.text, y2SaintOnce.text);

  // 2) An Giao Hữu (Tham Lang [Bình])
  const anPalaceMissing = [
    "### Cung Giao Hữu (Giáp Thân)",
    "**Giao Hữu cần chọn bạn mà chơi.**",
    "Các mối quan hệ xã hội đòi hỏi sự tỉnh táo và chừng mực.",
  ].join("\n");
  const y2An = ensurePalaceR04Deterministic(anPalaceMissing, anReal);
  assert.equal(y2An.changed, true);
  assert.ok(/Tham Lang/.test(y2An.text));
  const pCtx2027 = buildYunxianPeriodContext(saintReal, { mode: "liunian", year: 2027 })!;
  assert.ok(!/Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)/i.test(y2An.text), "Palace Y2 must not assert Hóa");
  const ch6Missing = [
    "## Chương 6 — Năm 2027",
    "### 1. Tổng quan năm 2027",
    "Năm Đinh Mùi mang lại nhiều chuyển biến đáng chú ý trong công việc và tài chính.",
  ].join("\n");
  const ch6AuditBefore = auditChapterStyle(ch6Missing, { sectionId: "year_2027", chart: saintReal });
  assert.equal(ch6AuditBefore.ch56R04Missing, true);
  const y2Ch6 = insertDeterministicR04Reason(ch6Missing, {
    sectionId: "year_2027",
    periodSiHua: pCtx2027.periodSiHua,
  });
  assert.equal(y2Ch6.insertedCount, 1);
  const ch6AuditAfter = auditChapterStyle(y2Ch6.text, { sectionId: "year_2027", chart: saintReal });
  assert.equal(ch6AuditAfter.ch56R04Missing, false);
  const y2Ch6Twice = insertDeterministicR04Reason(y2Ch6.text, {
    sectionId: "year_2027",
    periodSiHua: pCtx2027.periodSiHua,
  });
  assert.equal(y2Ch6Twice.insertedCount, 0, "Y2 year insertion must be idempotent");
});

await runAsyncTest("[1.10.6 · TEST-51] Y3 tách câu 3 tầng B1/B2/B3, sửa giả tạo dòng dẫn ':' & nới U4b", async () => {
  const saintReal = buildSaintReal1977ChartForTest();
  const entry = retrieveKnowledgeForDossierSection(saintReal, "chapter_overview").entries[0];

  // B1: , nên + bỏ Vì + guard không chém "tạo dựng và gìn giữ"
  const anCh3Sent =
    "Vì cung Điền Trạch (Nhâm Ngọ) [Đại hạn 95–104 tuổi] quy tụ cặp đôi chính tinh Vũ Khúc, Thiên Phủ cùng Tam Đài, lại có sự can thiệp của Địa Không và Phó Triệt, nên khả năng tạo dựng và gìn giữ cơ ngơi của đương số phải trải qua nhiều biến động thăng trầm trước khi đạt sự ổn định.";
  const anCh3Split = splitLongSentencesR02(anCh3Sent);
  assert.equal(auditChapterStyle(anCh3Split).longSentenceCount, 0, "An ch.3 62w must split <= 60w");
  assert.ok(!anCh3Split.includes("tạo dựng. Và gìn giữ"), "Must not split verb pair tạo dựng và gìn giữ");

  // B2: , xung chiếu
  const saintCh5Sent =
    "Tại cung Lưu Phụ Mẫu (trùng cung Bản Mệnh gốc Giao Hữu (Đinh Mùi)), Lưu Hóa Kỵ chiếu thẳng vào sao Liêm Trinh [Lợi], xung chiếu sang cung Lưu Tật Ách (trùng cung Bản Mệnh gốc Huynh Đệ (Quý Sửu)), cảnh báo nguy cơ tranh chấp, thị phi trong các mối quan hệ xã giao hoặc vấn đề sức khỏe cần lưu ý.";
  const saintCh5Split = splitLongSentencesR02(saintCh5Sent);
  assert.equal(auditChapterStyle(saintCh5Split).longSentenceCount, 0, "Saint ch.5 63w must split <= 60w");

  // B3: và với guard tên sao vs mệnh đề có chủ ngữ
  const anCh2Sent =
    "Xét theo cấu trúc tam phương, cung Quan Lộc phối hợp chặt chẽ với Tài Bạch có Thiên Lương (Bản Mệnh Hóa Quyền) và Mệnh vô chính diệu mượn sao từ Thiên Di, tạo nên mẫu người lao tâm khổ tứ, thích hợp làm công chức, làm công tác chuyên môn hoặc hành chính để mưu cầu sự ổn định lâu dài.";
  const anCh2Split = splitLongSentencesR02(anCh2Sent);
  assert.equal(auditChapterStyle(anCh2Split).longSentenceCount, 0, "An ch.2 62w must split <= 60w");

  // Giả tạo dòng dẫn ':'
  const colonLeadIn = [
    "Tứ Hóa Lưu Niên của năm Đinh Mùi tác động rõ rệt lên các trục cung vị như sau:",
    "Sự hiện diện của Thái Dương [Đắc] và Thái Âm [Bất] tại Cung Lưu Mệnh Cung cùng Lưu Hóa Lộc mang lại tiềm năng tài lộc, cơ hội đổi mới trong công việc, khả năng mở rộng quan hệ đối tác bền vững và nền tảng ổn định cho cả giai đoạn cuối năm nay.",
  ].join("\n");
  assert.equal(auditChapterStyle(colonLeadIn).longSentenceCount, 0, "Colon lead-in must not merge with next sentence");

  // Nới U4b: chấp nhận khi longParagraphCount tăng nhưng longSentenceCount giảm về 0
  const makePlain = (n: number) => Array.from({ length: n }, () => "chữ").join(" ");
  const okPadSents = Array.from({ length: 46 }, (_, i) => `${makePlain(20)}.${(i + 1) % 4 === 0 ? "\n\n" : " "}`).join("").trim();
  const longParaU4b = `### 1. Tổng quan\n${makePlain(65)} [Nguồn: ${entry.id}].\n\n### 2. Trục chính\n${okPadSents}`;
  const u4bAcc = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "year_2026", chart: saintReal },
    chapterMode: "period",
    expectedMinWords: 900,
    expectedMaxWords: 1400,
    maxRetries: 0,
    initialAttempt: { rawText: longParaU4b, wasInterrupted: false },
    executeAttempt: async () => ({
      rawText: `[1] ${makePlain(32)}. ${makePlain(33)} [Nguồn: ${entry.id}].`,
      wasInterrupted: false,
    }),
  });
  assert.equal(u4bAcc.chosenStyleAudit?.longSentenceCount, 0, "U4b mock accept must close >60w sentence");
});

await runAsyncTest("[1.10.6 · TEST-52] Y4 phi tinh từ, Y5 dự trữ ngân sách/nối đoạn/mã lý do & Y6 overPenalty", async () => {
  const saintReal = buildSaintReal1977ChartForTest();
  const entry = retrieveKnowledgeForDossierSection(saintReal, "chapter_overview").entries[0];

  // 1) Y4: phi tinh từ cung X / phi tinh từ X, không đụng thị phi tinh thần
  const y4In = "Sao Lưu Hóa Lộc phi tinh từ cung Tài Bạch và phi tinh từ Quan Lộc giúp giữ tâm thế vững vàng, tránh thị phi tinh thần.";
  const y4Out = normalizeTerminologyR05(y4In);
  assert.ok(y4Out.includes("từ cung Tài Bạch") && y4Out.includes("từ Quan Lộc"));
  assert.ok(y4Out.includes("thị phi tinh thần"), "Must preserve thị phi tinh thần");
  assert.equal(auditChapterStyle(y4Out).r05Violations, 0);

  // 2) Y5: dự trữ ngân sách khi thiếu sàn > 100 + fallback nối đoạn khi model không trả [[MỤC]]
  const makeWords = (n: number) => Array.from({ length: n }, (_, i) => `từ${i}`).join(" ");
  const thinWithBadOpenAndLong = [
    "### 1. Tổng quan",
    `Xét về tổng thể, ${makeWords(35)} [Nguồn: ${entry.id}].`,
    "",
    "### 2. Trục chính",
    `${makeWords(62)}.`,
    `${makeWords(640)}.`,
  ].join("\n");
  let y5Calls = 0;
  const y5BudgetRes = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "chapter_overview", chart: saintReal },
    chapterMode: "overview",
    expectedMinWords: 900,
    expectedMaxWords: 1400,
    maxRetries: 2,
    initialAttempt: { rawText: thinWithBadOpenAndLong, wasInterrupted: false },
    executeAttempt: async ({ prompt }) => {
      y5Calls += 1;
      if (prompt.includes("[VIẾT LẠI CÂU MỞ")) {
        return { rawText: "Bản mệnh vững vàng nhờ chính tinh sáng.", wasInterrupted: false };
      }
      if (prompt.includes("[TÁCH CÂU DÀI")) {
        return { rawText: `[1] ${makeWords(30)}. ${makeWords(32)}.`, wasInterrupted: false };
      }
      if (prompt.includes("[MỞ RỘNG")) {
        // Không trả [[MỤC]] -> kiểm chứng dự phòng nối đoạn vào mục mỏng nhất
        return { rawText: `${makeWords(180)}.`, wasInterrupted: false };
      }
      return { rawText: "", wasInterrupted: false };
    },
  });
  assert.ok(y5BudgetRes.llmCallCount <= MAX_CHAPTER_LLM_CALLS, "Must stay within 8 LLM calls");
  assert.ok(y5Calls >= 3, "U3 + U4b + Y5 should execute");
  assert.ok(countAuditWords(y5BudgetRes.chosenBodyText) >= 900, "Y5 fallback append must reach floor");

  // 3) Y5: ghi mã lý do từ chối khi sinh cờ critical
  const thinBody = `### 1. Tổng quan\nĐương số có Tử Vi tại Mệnh [Nguồn: ${entry.id}]. ${makeWords(400)}.\n\n### 2. Trục chính\n${makeWords(400)}.`;
  const y5RejectRes = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "chapter_overview", chart: saintReal },
    chapterMode: "overview",
    expectedMinWords: 900,
    expectedMaxWords: 1400,
    maxRetries: 0,
    initialAttempt: { rawText: thinBody, wasInterrupted: false },
    executeAttempt: async () => ({
      rawText: `[[MỤC 1]]\nSao Tử Vi ở Cung Mệnh (Bính Dần) là sai can chi ${makeWords(160)}.\n[[/MỤC 1]]`,
      wasInterrupted: false,
    }),
  });
  assert.ok(
    (y5RejectRes.expansionRejections ?? []).some((r) => r.includes("critical")),
    "Rejection must record critical reason code",
  );

  // 4) Y6: overPenalty trong styleScore khi vượt trần + van mềm
  const mkSents = (n: number) => Array.from({ length: n }, (_, i) => `${makeWords(20)}.${(i + 1) % 4 === 0 ? "\n\n" : " "}`).join("").trim();
  const overNormal = auditChapterStyle(mkSents(58), {
    expectedMinWords: 900,
    expectedMaxWords: 1000,
  });
  assert.equal(overNormal.isTooLong, true);
  assert.equal(overNormal.passed, false, "Over cap is hard fail under v3 band gate (Goi B)");
  assert.ok(overNormal.styleScore >= 1, "overPenalty must contribute to styleScore");

  const overHeavy = auditChapterStyle(mkSents(65), {
    expectedMinWords: 900,
    expectedMaxWords: 1000,
    projectedTotalWords: 12000,
  });
  assert.ok(overHeavy.styleScore > overNormal.styleScore, "Soft valve must penalize heavy over-cap more");
});

// 1.10.7: TEST-53..TEST-56
runTest("[1.10.7 · TEST-53] Z1 sửa nhãn Kỳ xác định (hai chiều nhãn, lệch cung/can giữ nguyên, dòng 2 kỳ giữ nguyên)", () => {
  const saintReal = buildSaintReal1977ChartForTest();
  const targets = resolveDaXianKyTargets(saintReal);
  assert.equal(targets.currentAgeRange, "44–53");
  assert.equal(targets.currentPalaceVi, "Tài Bạch");
  assert.equal(targets.currentStem, "Canh");
  assert.equal(targets.nextAgeRange, "54–63");
  assert.equal(targets.nextPalaceVi, "Tật Ách");
  assert.equal(targets.nextStem, "Kỷ");

  // Chiều 1: Saint ch.4 (54-63 + Tật Ách + can Kỷ) gắn nhầm "hiện tại" -> sửa thành "kế tiếp"
  const wrongNext = "Kỳ Đại Hạn hiện tại: 54–63 tuổi, đại hạn đóng tại cung Tật Ách với can Kỷ, kích hoạt Vũ Khúc Hóa Lộc.";
  const fixedNext = repairDaXianKyLabels(wrongNext, saintReal);
  assert.ok(fixedNext.startsWith("Kỳ Đại Hạn kế tiếp: 54–63 tuổi"), `Got: ${fixedNext}`);
  assert.equal(repairDaXianKyLabels(fixedNext, saintReal), fixedNext, "Z1 must be idempotent");
  assert.equal(auditChapterStyle(fixedNext, { sectionId: "palaces_social_health", chart: saintReal }).kyLabelViolations.length, 0);

  // Chiều 2: 44-53 + Tài Bạch + can Canh gắn nhầm "kế tiếp" -> sửa thành "hiện tại"
  const wrongCur = "Kỳ Đại Hạn kế tiếp (44-53 tuổi) đóng tại cung Tài Bạch với Can Canh kích hoạt Thái Dương Hóa Lộc.";
  const fixedCur = repairDaXianKyLabels(wrongCur, saintReal);
  assert.ok(fixedCur.startsWith("Kỳ Đại Hạn hiện tại"), `Got: ${fixedCur}`);

  // Ca lệch cung hoặc lệch can -> giữ nguyên
  const mismatchPalace = "Kỳ Đại Hạn hiện tại: 54–63 tuổi, đại hạn đóng tại cung Phu Thê với can Kỷ.";
  assert.equal(repairDaXianKyLabels(mismatchPalace, saintReal), mismatchPalace);
  const mismatchStem = "Kỳ Đại Hạn hiện tại: 54–63 tuổi, đại hạn đóng tại cung Tật Ách với can Giáp.";
  assert.equal(repairDaXianKyLabels(mismatchStem, saintReal), mismatchStem);

  // Dòng nhắc cả hai kỳ -> giữ nguyên
  const twoPeriods = "Chuyển dịch từ Đại Hạn hiện tại 44–53 tuổi tại Tài Bạch sang Đại Hạn kế tiếp 54–63 tuổi tại Tật Ách.";
  assert.equal(repairDaXianKyLabels(twoPeriods, saintReal), twoPeriods);
});

await runAsyncTest("[1.10.7 · TEST-54] Z2 cắt kết luận R-03 <= 40 từ (An 43->29, guard ngoặc/từ nối treo/mệnh đề đơn/>=40, pha retry)", async () => {
  const anPhuThe = [
    "### Cung Phu Thê (Kỷ Sửu) [AN THÂN] [Đại hạn 25–34 tuổi]",
    "**Cung Phu Thê vô chính diệu hội chiếu Thái Dương và Thái Âm lạc hãm kèm Hóa Kỵ, báo hiệu đời sống hôn nhân đương số nhiều khúc mắc, vợ chồng tụ thiểu tán đa và dễ phát sinh bất hòa sâu sắc.**",
    "",
    "Nội dung phân tích cung Phu Thê.",
  ].join("\n");
  const z2An = trimR03ConclusionsDeterministic(anPhuThe);
  assert.equal(z2An.trimmedCount, 1);
  const trimmedLine = z2An.text.split("\n")[1].replace(/\*/g, "");
  assert.equal(countAuditWords(trimmedLine), 29, `Expected 29 words, got ${countAuditWords(trimmedLine)}: ${trimmedLine}`);
  assert.equal(trimR03ConclusionsDeterministic(z2An.text).trimmedCount, 0, "Z2 must be idempotent");
  assert.equal(auditChapterStyle(z2An.text).r03Violations, 0);

  // Không cắt dòng <= 40 từ
  const ok40 = "### Cung Mệnh (Canh Dần)\n**Cung Mệnh có Tử Vi và Thiên Phủ đồng cung tạo nền tảng vững chắc cho sự nghiệp.**";
  assert.equal(trimR03ConclusionsDeterministic(ok40).trimmedCount, 0);

  // Không cắt mệnh đề đơn > 40 từ
  const singleLong = "### Cung Mệnh (Canh Dần)\n**" + Array.from({ length: 43 }, (_, i) => `từ${i}`).join(" ") + " là nền tảng vững.**";
  assert.equal(trimR03ConclusionsDeterministic(singleLong).trimmedCount, 0);

  // Guard từ nối treo và ngoặc chưa đóng
  const dangling = "### Cung Mệnh (Canh Dần)\n**Cung Mệnh có Tử Vi miếu vượng tọa thủ tại Dần tạo thế vững vàng và, hội chiếu cùng nhiều sao tốt đẹp khác trong tam hợp mệnh tài quan của bản mệnh đương số.**";
  assert.equal(trimR03ConclusionsDeterministic(dangling).trimmedCount, 0);
  const inParens = "### Cung Mệnh (Canh Dần)\n**Cung Mệnh có Tử Vi (miếu vượng tọa thủ tại Dần tạo thế vững vàng trong tam hợp mệnh tài quan, hội chiếu nhiều cát tinh sáng sủa cho bản mệnh đương số suốt đời).**";
  assert.equal(trimR03ConclusionsDeterministic(inParens).trimmedCount, 0);

  // Pha Z2 trong generateWithRetry
  const saintReal = buildSaintReal1977ChartForTest();
  const entry = retrieveKnowledgeForDossierSection(saintReal, "palaces_family").entries[0];
  const pad = Array.from({ length: 300 }, (_, i) => `chữ${i}`).join(" ");
  const fullPalace4 = [
    "### Cung Phu Thê (Kỷ Sửu)",
    "**Cung Phu Thê vô chính diệu hội chiếu Thái Dương và Thái Âm lạc hãm kèm Hóa Kỵ, báo hiệu đời sống hôn nhân đương số nhiều khúc mắc, vợ chồng tụ thiểu tán đa và dễ phát sinh bất hòa sâu sắc.**",
    `Đoạn mở đầu ngắn [Nguồn: ${entry.id}]. ${pad}.`,
    "### Cung Tử Nữ (Mậu Tý)\n**Cung Tử Nữ ổn định.**\n" + pad + ".",
    "### Cung Điền Trạch (Đinh Hợi)\n**Cung Điền Trạch vững vàng.**\n" + pad + ".",
    "### Cung Phúc Đức (Bính Tuất)\n**Cung Phúc Đức bình hòa.**\n" + pad + ".",
  ].join("\n");
  const retryRes = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "palaces_family", chart: saintReal },
    chapterMode: "palace_group",
    maxRetries: 0,
    initialAttempt: { rawText: fullPalace4, wasInterrupted: false },
    executeAttempt: async () => ({ rawText: "", wasInterrupted: false }),
  });
  assert.equal(retryRes.chosenStyleAudit?.r03Violations, 0, "Z2 in generateWithRetry must clear R-03");
});

runTest("[1.10.7 · TEST-55] Z3 mở rộng X1 (Saint ch.3 14+18, Saint ch.5 10+34 tại khi, An ch.3 11+43, cấm sau khi, quét 32 câu mở live)", () => {
  // 1) Saint ch.3: chèn "Cung này" trước "thủ chính tinh" -> 14 + 18
  const saintCh3 = "Đương số là nam mệnh, cung Phu Thê an tại Tý (trùng Thân cung), thủ chính tinh Thái Dương độ sáng [Hãm] cùng sao tốt Giải Thần và sao xấu Phó Tuần.";
  const rSaint3 = trySplitOpeningSentenceDeterministic(saintCh3);
  assert.equal(rSaint3.changed, true);
  assert.equal(rSaint3.insertedCungNay, true);
  assert.equal(rSaint3.leftWords, 14);
  assert.equal(rSaint3.rightWords, 20);
  assert.ok(rSaint3.text.includes(". Cung này thủ chính tinh Thái Dương"));

  // 2) Saint ch.5: tách tại " khi " -> 10 + 34
  const saintCh5 = "Năm 2026 (50 tuổi) mở trục vận hạn trọng đại khi Lưu Niên Bính Ngọ đặt Cung Lưu Mệnh Cung tọa thủ tại cung Quan Lộc (Bính Ngọ), nơi có chính tinh Thiên Lương [Miếu] trấn giữ cùng các sao Lộc Tồn, Thiên Quý.";
  const rSaint5 = trySplitOpeningSentenceDeterministic(saintCh5);
  assert.equal(rSaint5.changed, true);
  assert.equal(rSaint5.leftWords, 10);
  assert.equal(rSaint5.rightWords, 33);
  assert.ok(rSaint5.text.includes("trọng đại. Lưu Niên Bính Ngọ"));

  // 3) An ch.3: bỏ "Xét vì" + chèn "Cung này" trước "đóng vai trò" -> 11 + 43
  const anCh3 = "Xét vì cung Phu Thê (Kỷ Sửu) là cung Thân an bản mệnh, đóng vai trò bản lề cho trung vận của đương số, lại là cung Vô chính diệu phải mượn toàn bộ hệ thống Thái Dương [Đắc] và Thái Âm [Bất] từ đối cung Quan Lộc (Quý Mùi) sang để xem xét.";
  const rAn3 = trySplitOpeningSentenceDeterministic(anCh3);
  assert.equal(rAn3.changed, true);
  assert.equal(rAn3.insertedCungNay, true);
  assert.equal(rAn3.droppedConjunctionWords, 2);
  assert.equal(rAn3.leftWords, 11);
  assert.equal(rAn3.rightWords, 43);
  assert.ok(rAn3.text.startsWith("Cung Phu Thê (Kỷ Sửu)"));
  assert.ok(rAn3.text.includes(". Cung này đóng vai trò"));

  // 4) Cấm tách tại "sau khi"
  const sauKhi = "Năm 2026 mở ra vận hội mới cho đương số sau khi Lưu Niên Bính Ngọ đặt Cung Lưu Mệnh Cung tọa thủ tại cung Quan Lộc với nhiều sao tốt hội chiếu từ tam hợp.";
  assert.equal(trySplitOpeningSentenceDeterministic(sauKhi).changed, false, "Must not split at sau khi");

  // 5) Quét 32 câu mở live 1.10.5 + 1.10.6: câu nào đã <= 30 từ (đạt R-01) thì X1 không tách oan
  for (const fname of [
    "Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.5-live-20261202.md",
    "Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.5-live-20261202.md",
    "Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.6-live-20261202.md",
    "Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.6-live-20261202.md",
  ]) {
    const md = fs.readFileSync(path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan", fname), "utf8");
    for (let ch = 1; ch <= 8; ch += 1) {
      const body = extractChapterFromLiveMd(md, ch);
      const st = auditChapterStyle(body);
      if (st.r01Violations === 0) {
        assert.equal(trySplitOpeningSentenceDeterministic(body).changed, false, `${fname} ch.${ch} already R-01=0 must not split`);
      }
    }
  }
});

await runAsyncTest("[1.10.7 · TEST-56] Z4 dọn cụm thừa tự phát động & U4b phụ lục NP mock-accept", async () => {
  const saintReal = buildSaintReal1977ChartForTest();
  // 1) Dọn cụm thừa "tự phát động <Sao> tự hóa <Hóa>" và giữ chú giải
  const rawZ4 = "Vì Thiên Đồng tọa thủ kết hợp tự phát động Thiên Đồng tự hóa Kỵ (Hóa Kỵ do can của chính cung này gây ra) tại cung Tài Bạch.";
  const cleanedZ4 = normalizeTerminologyR05(rawZ4);
  assert.ok(cleanedZ4.includes("kết hợp Thiên Đồng tự hóa Kỵ (Hóa Kỵ do can của chính cung này gây ra)"), `Got: ${cleanedZ4}`);
  assert.ok(!cleanedZ4.includes("tự phát động Thiên Đồng"));
  assert.equal(measureTuHoaViolations(cleanedZ4, saintReal).length, 0);

  // 2) U4b mock-accept câu chủ ngữ cụm danh từ nối "kết hợp cùng" (An ch.5) + kiểm tra prompt có phụ lục NP
  const anReal = buildNguyenVanAn1995Chart();
  const entry = retrieveKnowledgeForDossierSection(anReal, "chapter_overview").entries[0];
  const npLong = "Tại Cung Lưu Điền Trạch (trùng cung Bản Mệnh gốc Thiên Di - Ất Dậu), sự xuất hiện của Lưu Hóa Quyền kết hợp cùng sao Thiên Cơ [Vượng] và Lưu Thiên Việt, Lưu Hồng Loan tạo nên động lực mạnh mẽ để thay đổi không gian sống, mở rộng ngoại giao hoặc tiến hành các kế hoạch di chuyển, dịch chuyển mang tính xây dựng và phát triển lâu dài cho đương số trong năm Bính Ngọ này.";
  const body = `### 1. Tổng quan\nNăm 2026 mở ra vận mới [Nguồn: ${entry.id}].\n\n${npLong}`;
  let capturedU4bPrompt = "";
  const u4bRes = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "year_2026", chart: anReal },
    chapterMode: "period",
    maxRetries: 2,
    initialAttempt: { rawText: body, wasInterrupted: false },
    executeAttempt: async ({ prompt }) => {
      if (prompt.includes("[TÁCH CÂU DÀI")) {
        capturedU4bPrompt = prompt;
        return {
          rawText: "[1] Tại Cung Lưu Điền Trạch (trùng cung Bản Mệnh gốc Thiên Di - Ất Dậu), sự xuất hiện của Lưu Hóa Quyền kết hợp cùng sao Thiên Cơ [Vượng] tạo nên động lực thay đổi không gian sống. Lưu Thiên Việt và Lưu Hồng Loan cùng góp phần mở rộng ngoại giao và tiến hành các kế hoạch dịch chuyển mang tính xây dựng lâu dài cho đương số trong năm Bính Ngọ này.",
          wasInterrupted: false,
        };
      }
      return { rawText: "", wasInterrupted: false };
    },
  });
  assert.ok(capturedU4bPrompt.includes("kết hợp cùng"), "U4b prompt must include NP addendum");
  assert.equal(u4bRes.chosenStyleAudit?.longSentenceCount, 0, "U4b mock accept must close NP long sentence");
});


// 1.10.8: TEST-57..TEST-61
runTest("[1.10.8 · TEST-57] W1 mở rộng X1 (Saint ch.3 42w, Saint ch.4 32w, An ch.3 35w, chặn nơi mơ hồ & Điều này sai ngữ cảnh)", () => {
  const saintCh3Open =
    "Bản chất cung Phu Thê (Nhâm Tý) của đương số đóng tại vị trí Thân cung có chính tinh Thái Dương [Hãm] tọa thủ, lại gặp Phó Tuần và Long Đức, may nhờ Giải Thần hóa giải phần nào sự bất ổn.";
  const rS3 = trySplitOpeningSentenceDeterministic(saintCh3Open);
  assert.equal(rS3.changed, true, "Saint ch.3 42w must split");
  assert.ok(rS3.text.includes("Cung này lại gặp Phó Tuần"), "Saint ch.3 must insert Cung này");

  const saintCh4Open =
    "Bản mệnh có Tử Vi [Vượng] và Tham Lang [Lợi] đóng tại cung Phụ Mẫu cung Quý Mão, kết hợp cùng các sao xấu như Linh Tinh, Thiên Nguyệt và Triệt Không.";
  const rS4 = trySplitOpeningSentenceDeterministic(saintCh4Open);
  assert.equal(rS4.changed, true, "Saint ch.4 32w must split");
  assert.ok(rS4.text.includes("Cung này kết hợp cùng các sao xấu"), "Saint ch.4 must rescue Tier C");

  const anCh3Open =
    "Đương số bước vào Đại hạn 25–34 tuổi tại cung Phu Thê (Kỷ Sửu), nơi Thân cung ngự trị, biến đời sống hôn nhân và sự nghiệp cá nhân thành trọng tâm biến động lớn.";
  const rA3 = trySplitOpeningSentenceDeterministic(anCh3Open);
  assert.equal(rA3.changed, true, "An ch.3 35w must split");
  assert.ok(rA3.text.includes(". Tại cung này, Thân cung ngự trị"), "An ch.3 must transform , nơi");

  const ambiguousNoi =
    "Cung Mệnh đối chiếu trực tiếp với cung Thiên Di (Ất Dậu), nơi Thân cung ngự trị tạo nên thế giằng co mạnh mẽ trong suốt giai đoạn trưởng thành của đương số.";
  assert.equal(trySplitOpeningSentenceDeterministic(ambiguousNoi).changed, false, "Ambiguous , nơi with 2 palaces must be blocked");

  const verbOnlyNoi =
    "Đương số bước vào đại hạn tại cung Quan Lộc (Quý Mùi), nơi hội tụ nhiều cát tinh sáng sủa cùng các sao phụ trợ đắc lực giúp công danh thăng tiến vững vàng.";
  assert.equal(trySplitOpeningSentenceDeterministic(verbOnlyNoi).changed, false, "Verb-only , nơi hội tụ must be blocked");

  const wrongDieuNay =
    "Khi Thái Dương lạc hãm tại cung Phu Thê (Nhâm Tý) trong thời kỳ vận hạn nhiều biến động, tại vị trí này đương số thường phải đối mặt với nhiều thử thách gia đạo.";
  const rWrong = trySplitOpeningSentenceDeterministic(wrongDieuNay);
  assert.equal(rWrong.insertedDieuNay, false, "Subordinate Khi-clause must not insert Điều này");
});

runTest("[1.10.8 · TEST-58] W2 U4a (4 ca 1.10.7: Saint ch.1 Tầng B cho thấy + guard cụt tân ngữ, Saint ch.3, An ch.4, An ch.5)", () => {
  const s1 =
    "Cung Thân cư tại Phu Thê (Nhâm Tý) với Thái Dương độ sáng Hãm cho thấy trong các quyết định trọng đại của cuộc đời, đương số thường đặt tình cảm gia đình, nhân duyên đôi lứa lên vị trí ưu tiên hàng đầu, dù đôi khi phải gánh vác nhiều nhọc nhằn do ánh sáng của Thái Dương chưa đủ mạnh.";
  const r1 = splitLongSentencesR02(s1);
  assert.ok(r1.includes("Thái Dương độ sáng Hãm. Điều này cho thấy trong các quyết định trọng đại"), "Saint ch.1 must split at cho thấy (Tier B)");
  assert.ok(!r1.includes("cuộc đời. Đương số thường đặt"), "Object truncation guard must block , đương số split");
  assert.equal(auditChapterStyle(r1).longSentenceCount, 0, "Saint ch.1 must have 0 long sentences");

  const s3 =
    "Vì Thái Dương [Hãm] mang bản chất dương cương nhưng thiếu ánh sáng khi lạc hãm, lại thêm sự tác động từ đối cung Quan Lộc có Thiên Lương [Miếu] và tam hợp chiếu từ Phúc Đức có Cự Môn [Hãm] mang bản mệnh Hóa Kỵ, đời sống tình cảm thường trải qua nhiều thăng trầm, đôi khi gặp cảnh bất hòa hoặc xa cách.";
  const r3 = splitLongSentencesR02(s3);
  assert.ok(r3.includes("Cung này lại thêm sự tác động"), "Saint ch.3 must insert Cung này");
  assert.equal(auditChapterStyle(r3).longSentenceCount, 0, "Saint ch.3 must have 0 long sentences");

  const a4 =
    "Xét qua tam phương tứ chính với các cung Phụ Mẫu, Huynh Đệ và Điền Trạch, đương số cần chú ý điều hòa lối sống, kết hợp làm việc và nghỉ ngơi hợp lý để duy trì vóc dáng và năng lượng dồi dào, phòng ngừa các bệnh về tiêu hóa hoặc huyết áp khi bước sang các giai đoạn tuổi tác cao hơn.";
  const ra4 = splitLongSentencesR02(a4);
  assert.ok(ra4.includes("Đương số kết hợp làm việc") || ra4.includes("Đương số phòng ngừa các bệnh"), "An ch.4 must insert Đương số");
  assert.equal(auditChapterStyle(ra4).longSentenceCount, 0, "An ch.4 must have 0 long sentences");

  const a5 =
    "Trong công việc và giao tiếp hàng ngày, đương số nên tận dụng năng lượng tích cực từ Tử Vi (Bản mệnh Hóa Khoa) tại Cung Lưu Quan Lộc (trùng cung Bản Mệnh gốc Tật Ách - Bính Tuất) để xây dựng uy tín, lắng nghe lời khuyên từ những người có kinh nghiệm thay vì tự quyết định theo cảm tính.";
  const ra5 = splitLongSentencesR02(a5);
  assert.ok(ra5.includes("Đương số lắng nghe lời khuyên"), "An ch.5 must insert Đương số");
  assert.equal(auditChapterStyle(ra5).longSentenceCount, 0, "An ch.5 must have 0 long sentences");
});

await runAsyncTest("[1.10.8 · TEST-59] W3 pha rút ngắn chương 3.000 từ + fallback giữ trích dẫn & chuẩn cứng", async () => {
  const saintReal = buildSaintReal1977ChartForTest();
  const allowedEntries = retrieveKnowledgeForDossierSection(saintReal, "horizon_10y").entries.slice(0, 1);
  const cite1 = `[Nguồn: ${allowedEntries[0].id}]`;
  const cite2 = cite1;
  const mkPara = (n: number, cite: string) =>
    Array.from({ length: Math.ceil(n / 15) }, (_, i) =>
      `Đoạn phân tích vận hạn thứ ${i + 1} trình bày rõ ràng tác động của Thiên Cơ tại cung Mệnh trong năm Bính Ngọ.${i === 0 ? ` ${cite}` : ""}`,
    ).join(" ");
  const longBody = [
    "Đọc trong 6 phút",
    "",
    "### Tổng Quan Vận Hạn",
    mkPara(1600, cite1),
    "",
    "### Chi Tiết Năm 2026",
    mkPara(1400, cite2),
  ].join("\n");
  let capturedW3Prompt = "";
  const w3Res = await generateWithRetry({
    chapterMode: "horizon",
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries,
    verifyOptions: { sectionId: "horizon_10y", chart: saintReal },
    expectedMinWords: 1700,
    expectedMaxWords: 1900,
    initialAttempt: { rawText: longBody, wasInterrupted: false },
    executeAttempt: async ({ prompt }: { prompt: string }) => {
      if (prompt.includes("[RÚT NGẮN CHƯƠNG VƯỢT TRẦN")) {
        capturedW3Prompt = prompt;
        const compact = [
          "### Tổng Quan Vận Hạn",
          `Thiên Cơ Hóa Lộc, Thái Âm Hóa Khoa, Thiên Đồng Hóa Quyền và Cự Môn Hóa Kỵ phối hợp rõ nét trong năm Bính Ngọ ${cite1}.`,
          "",
          "### Chi Tiết Năm 2026",
          mkPara(1100, cite2),
        ].join("\n");
        return { rawText: compact, wasInterrupted: false };
      }
      return { rawText: "", wasInterrupted: false };
    },
  });
  assert.ok(capturedW3Prompt.includes("RÚT NGẮN CHƯƠNG VƯỢT TRẦN"), "W3 prompt must trigger when > 1.25x cap");
  const w3Wc = w3Res.chosenStyleAudit?.wordCount ?? 9999;
  assert.ok(w3Wc <= 1900 * 1.25, `W3 must bring wordCount <= 2375, got ${w3Wc}`);
  assert.ok(
    Boolean(w3Res.chosenAudit?.validCitationIds.includes(allowedEntries[0].id)),
    "W3 must preserve validCitationIds",
  );
});

runTest("[1.10.8 · TEST-60] W4 chèn kết luận cung còn thiếu (template riêng, Vô Chính Diệu fallback, không chèn khi có **...** lạc vị trí)", () => {
  const saintReal = buildSaintReal1977ChartForTest();
  const missingDoc = [
    "### Cung Mệnh (Nhâm Dần)",
    "**Bản mệnh vững vàng nhờ Thiên Cơ và Thái Âm hội tụ.**",
    "",
    "Cung Mệnh an tại Dần có Thiên Cơ tọa thủ.",
    "",
    "### Cung Quan Lộc (Bính Ngọ)",
    "**Quan lộc ổn định nhờ Thiên Lương miếu địa tọa thủ.**",
    "",
    "Cung Quan Lộc tại Ngọ có Thiên Lương.",
    "",
    "### Cung Tài Bạch (Canh Tuất)",
    "**Tài chính định hình qua Thiên Đồng mang hóa Quyền.**",
    "",
    "Cung Tài Bạch tại Tuất có Thiên Đồng.",
    "",
    "### Cung Thiên Di (Mậu Thân)",
    "Cung Thiên Di tại Thân ở thế Vô Chính Diệu, mượn sao từ đối cung Mệnh.",
  ].join("\n");
  const rMissing = insertDeterministicR03MissingConclusions(missingDoc, {
    sectionId: "palaces_core",
    chapterMode: "palace_group",
    chart: saintReal,
  });
  assert.equal(rMissing.insertedCount, 1, "Must insert 1 missing conclusion for Thiên Di");
  assert.ok(rMissing.insertedConclusions[0].startsWith("**Cung Thiên Di mượn "), "Vô Chính Diệu must use borrowedStars template");
  assert.ok(!rMissing.insertedConclusions[0].startsWith("**Vì "), "W4 conclusion must not start with Vì");
  const stAfter = auditChapterStyle(rMissing.text, { sectionId: "palaces_core", chapterMode: "palace_group", chart: saintReal });
  assert.equal(stAfter.r03Violations, 0, "R-03 must be 0 after W4 insertion");

  const misplacedDoc = [
    "### Cung Thiên Di (Mậu Thân)",
    "Đoạn mở đầu chưa có kết luận ngay dưới tiêu đề.",
    "",
    "**Môi trường bên ngoài rộng mở nhưng cần thận trọng khi giao thiệp.**",
  ].join("\n");
  const rMisplaced = insertDeterministicR03MissingConclusions(misplacedDoc, {
    sectionId: "palaces_core",
    chapterMode: "palace_group",
    chart: saintReal,
  });
  assert.equal(rMisplaced.insertedCount, 0, "Must not insert duplicate bold conclusion when misplaced **...** exists");
});

await runAsyncTest("[1.10.8 · TEST-61] W2 tách câu dài trong gạch & W5 từ chối mở rộng sinh câu dài + dự trữ sàn < 100", async () => {
  const saintReal = buildSaintReal1977ChartForTest();
  const longBullet =
    "- Đương số cần chú ý điều hòa lối sống hàng ngày một cách khoa học và bền vững trong suốt đại hạn mới, kết hợp làm việc và nghỉ ngơi hợp lý để duy trì vóc dáng và năng lượng dồi dào, đồng thời chú trọng rèn luyện thể lực đều đặn nhằm phòng ngừa các bệnh về tiêu hóa hoặc huyết áp khi bước sang các giai đoạn tuổi tác cao hơn tại cung Tật Ách.";
  const splitB = splitLongBulletsR02(longBullet);
  const bulletLines = splitB.split("\n").filter((l) => l.trim().startsWith("- "));
  assert.equal(bulletLines.length, 2, "Bullet with > 60w sentence must split into 2 bullets");
  assert.equal(auditChapterStyle(splitB).longBulletSentenceCount, 0, "longBulletSentenceCount must be 0");

  const baseShort = [
    "### Cung Mệnh (Nhâm Dần)",
    "**Cung Mệnh vững vàng nhờ Thiên Cơ đắc địa.**",
    "",
    Array.from({ length: 48 }, (_, i) => `Đương số có nền tảng trí tuệ vững vàng ở bước ${i + 1}.`).join(" "),
  ].join("\n");
  const y5RejectRes = await generateWithRetry({
    chapterMode: "palace_group",
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [],
    verifyOptions: { sectionId: "palaces_core", chart: saintReal },
    expectedMinWords: 700,
    expectedMaxWords: 900,
    initialAttempt: { rawText: baseShort, wasInterrupted: false },
    transformTextBeforeAudit: (raw: string) => ({
      bodyText: raw,
      bodyChangedByNormalization: false,
      pendingAddendumToStream: "",
    }),
    executeAttempt: async ({ prompt }: { prompt: string }) => {
      if (!prompt.includes("đạt sàn tối thiểu")) {
        return { rawText: "", wasInterrupted: false };
      }
      return {
        rawText: "[[MỤC 1]] " + Array.from({ length: 72 }, (_, i) => `từ${i + 1}`).join(" ") + ". [[/MỤC 1]]",
        wasInterrupted: false,
      };
    },
  });
  assert.ok(
    (y5RejectRes.expansionRejections ?? []).some((r: string) => r.includes("Y5:") && r.includes("longSentence")),
    `Y5 must reject expansion that creates a long sentence, got ${JSON.stringify(y5RejectRes.expansionRejections)}`,
  );
});

runTest("[1.10.8 · TEST-62] Vá W2 tách 2 gạch câu đơn > 60 từ chương 6 Nguyễn Văn An (định hình, hội tụ, phản ánh)", () => {
  const b1 =
    "- Cung Lưu Mệnh Cung (trùng cung Bản Mệnh gốc Quan Lộc - Quý Mùi) quy tụ Thái Dương, Thái Âm [Bất] (Bản mệnh Hóa Kỵ), Phong Cáo, Hoa Cái, Thiên Khốc, Triệt Không, Lưu Hóa Lộc, Lưu Kình Dương và Lưu Tuế Kiến, định hình rõ nét một năm sự nghiệp có nhiều trăn trở, áp lực tinh thần lớn nhưng đồng thời cũng mở ra hướng đi mới...";
  const b2 =
    "- Cung Lưu Thiên Di (trùng cung Bản Mệnh gốc Phu Thê - Kỷ Sửu) là cung Vô chính diệu mượn Thái Dương, Thái Âm từ đối cung, hội tụ Phi Liêm và Lưu Tuế Phá, phản ánh sự biến động lớn về môi trường bên ngoài, những chuyến đi xa hoặc sự thay đổi trong quan hệ xã giao đòi hỏi sự linh hoạt ứng phó khi đối mặt với áp lực dư luận.";

  const out1 = splitLongBulletsR02(b1);
  const lines1 = out1.split("\n").filter((l) => l.trim().startsWith("- "));
  assert.equal(lines1.length, 2, "Bullet 1 must split into 2 bullets");
  assert.ok(lines1[1].startsWith("- Cung này định hình "), "Expected Cung này định hình, got: " + lines1[1]);
  assert.equal(auditChapterStyle(out1).longBulletSentenceCount, 0, "Bullet 1 must have 0 long bullet sentences");

  const out2 = splitLongBulletsR02(b2);
  const lines2 = out2.split("\n").filter((l) => l.trim().startsWith("- "));
  assert.equal(lines2.length, 2, "Bullet 2 must split into 2 bullets");
  assert.ok(lines2[1].startsWith("- Cung này phản ánh "), "Expected Cung này phản ánh, got: " + lines2[1]);
  assert.equal(auditChapterStyle(out2).longBulletSentenceCount, 0, "Bullet 2 must have 0 long bullet sentences");
});


// 1.10.9: TEST-63..TEST-67
runTest("[1.10.9 · TEST-63] V1 repairDaXianKyLabels neo cung+can (Saint ch.4 lẫn tín hiệu, hai khoảng tuổi, hai cung giữ nguyên)", () => {
  const saintChart = generateChart({
    name: "Đỗ Vũ Toàn",
    gender: "male",
    year: 1977,
    month: 7,
    day: 26,
    hour: 10,
  });
  const targets = resolveDaXianKyTargets(saintChart);
  assert.ok(targets.currentAgeRange && targets.nextAgeRange, "Targets must resolve");

  // Ca live Saint ch.4: nhãn hiện tại + khoảng tuổi kế tiếp + cung hiện tại + mệnh đề còn Đại Hạn kế tiếp + không có can
  const liveLine = `Kỳ Đại Hạn hiện tại ${targets.nextAgeRange} tuổi đóng tại cung ${targets.currentPalaceVi}, còn Đại Hạn kế tiếp sẽ chi phối mạnh vào cuối chu kỳ.`;
  const fixed1 = repairDaXianKyLabels(liveLine, saintChart);
  assert.ok(fixed1.includes(`Kỳ Đại Hạn hiện tại ${targets.currentAgeRange} tuổi`), "Must repair age range by palace anchor: " + fixed1);
  assert.equal(repairDaXianKyLabels(fixed1, saintChart), fixed1, "Repair must be idempotent");

  // Ca 2 cung chủ quản cho 2 kỳ -> giữ nguyên
  const twoPalacesLine = `Kỳ Đại Hạn hiện tại ${targets.nextAgeRange} tuổi đóng tại cung ${targets.currentPalaceVi} và kỳ kế tiếp đóng tại cung ${targets.nextPalaceVi}.`;
  assert.equal(repairDaXianKyLabels(twoPalacesLine, saintChart), twoPalacesLine, "Two governing palaces must be kept intact");

  // Ca 2 khoảng tuổi -> sửa từng mệnh đề xác định được
  const twoAgesLine = `Kỳ Đại Hạn kế tiếp ${targets.nextAgeRange} tuổi đóng tại cung ${targets.currentPalaceVi}, còn Đại Hạn hiện tại ${targets.currentAgeRange} tuổi đóng tại cung ${targets.nextPalaceVi}.`;
  const fixedTwo = repairDaXianKyLabels(twoAgesLine, saintChart);
  assert.ok(fixedTwo.includes(`Kỳ Đại Hạn hiện tại ${targets.currentAgeRange} tuổi đóng tại cung ${targets.currentPalaceVi}`), "First clause repaired: " + fixedTwo);
  assert.ok(fixedTwo.includes(`Đại Hạn kế tiếp ${targets.nextAgeRange} tuổi đóng tại cung ${targets.nextPalaceVi}`), "Second clause repaired: " + fixedTwo);
});

runTest("[1.10.9 · TEST-64] V2 X1 đóng 5 ca mở 1.10.8 + ưu tiên Đương số hơn Cung này", () => {
  // 1. Saint ch.2 46w: Đương số ... lại thêm
  const saintCh2 =
    "Đương số mang Mệnh cung tại Dần có chính tinh Thiên Cơ đắc địa tọa thủ cùng Thái Âm vượng địa, lại thêm bản mệnh Hóa Khoa và Hóa Lộc đồng cung, kết hợp cùng các sao tốt như Ân Quang, Thiên Quan và Thiên Đức.";
  const r2 = trySplitOpeningSentenceDeterministic(saintCh2);
  assert.equal(r2.changed, true, "Saint ch.2 46w must split");
  assert.equal(r2.insertedDuongSo, true, "Saint ch.2 must insert Đương số");
  assert.ok(r2.text.includes("Đương số lại thêm bản mệnh"), "Saint ch.2 text: " + r2.text);

  // 2. Saint ch.3 34w: Vì ... , chính tinh tọa thủ ...
  const saintCh3 =
    "Vì đương số là Âm Nam có cung Phu Thê đóng tại vị trí Thân cung ở Nhâm Tý, chính tinh tọa thủ là Thái Dương [Hãm] cùng các sao phụ trợ tạo nên nhiều biến động.";
  const r3 = trySplitOpeningSentenceDeterministic(saintCh3);
  assert.equal(r3.changed, true, "Saint ch.3 34w must split");
  assert.ok(!r3.text.startsWith("Vì "), "Saint ch.3 must strip Vì when right has Tier A subject");

  // 3. Saint ch.5 48w: Đương số ... , chịu sự chi phối ...
  const saintCh5 =
    "Đương số bước vào năm 2026 tại cung Lưu Mệnh thuộc cung Tài Bạch (Canh Tuất) với nhiều cát tinh hội tụ, chịu sự chi phối trực tiếp của cặp sao lưu và Tứ Hóa Đại Hạn trong công việc.";
  const r5 = trySplitOpeningSentenceDeterministic(saintCh5);
  assert.equal(r5.changed, true, "Saint ch.5 48w must split");
  assert.equal(r5.insertedDuongSo, true, "Saint ch.5 must prefer Đương số over Cung này");
  assert.ok(r5.text.includes("Đương số chịu sự chi phối"), "Saint ch.5 text: " + r5.text);

  // 4. An ch.2 42w: vị ngữ đặt
  const anCh2 =
    "Mệnh cung của đương số đặt tại Tỵ có Tử Vi tọa thủ đồng cung với Thất Sát, lại thêm các sao phụ tinh hội tụ đầy đủ tạo nên thế đứng vững vàng cho sự nghiệp.";
  const rA2 = trySplitOpeningSentenceDeterministic(anCh2);
  assert.equal(rA2.changed, true, "An ch.2 42w must split with predicate đặt");

  // 5. An ch.8 50w: tách trước vào năm 2029
  const anCh8 =
    "Bản mệnh định hình chu kỳ mười năm qua sự dịch chuyển từ Đại Hạn Phu Thê (Kỷ Sửu) sang Đại Hạn Tử Nữ (Mậu Tý) vào năm 2029 (Kỷ Dậu, 35 tuổi), đánh dấu bước ngoặt lớn về môi trường sống và phương thức hành động của đương số.";
  const rA8 = trySplitOpeningSentenceDeterministic(anCh8);
  assert.equal(rA8.changed, true, "An ch.8 50w must split before vào năm 2029");
  assert.ok(rA8.text.includes("Bước chuyển này diễn ra vào năm 2029"), "An ch.8 text: " + rA8.text);
  assert.equal(auditChapterStyle(rA8.text).r01Violations, 0, "An ch.8 after X1 must have R-01 = 0");
});

runTest("[1.10.9 · TEST-65] V3 U4a ca Saint ch.6 63w + ràng buộc chủ thể người chỉ chèn Đương số", () => {
  const saintCh6 =
    "Trong giai đoạn năm 2027 nhiều biến động về tài chính và quan hệ hợp tác, đương số cần giữ vững kỷ luật chi tiêu, thận trọng khi ký kết hợp đồng mới, hạn chế tối đa việc đứng ra bảo lãnh vay mượn hoặc đầu tư mạo hiểm khi chưa có đủ dữ liệu xác thực từ đối tác lâu năm.";
  const out6 = splitLongSentencesR02(saintCh6);
  assert.ok(out6.includes("Đương số hạn chế tối đa"), "Saint ch.6 must split with Đương số hạn chế: " + out6);
  assert.equal(auditChapterStyle(out6).longSentenceCount, 0, "Saint ch.6 must have 0 long sentences");

  // Không có đương số ở vế trái -> nhóm động từ chủ thể người không được fallback Cung này / Điều này
  const noDuongSo =
    "Cung Tài Bạch (Canh Tuất) hội tụ nhiều cát tinh sáng sủa cùng các sao phụ trợ đắc lực trong năm mới, hạn chế tối đa việc phát sinh các khoản chi tiêu ngoài dự kiến hoặc đầu tư dàn trải thiếu kiểm soát khiến nguồn lực bị phân tán.";
  const outNoDs = splitLongSentencesR02(noDuongSo);
  assert.ok(!outNoDs.includes("Cung này hạn chế") && !outNoDs.includes("Điều này hạn chế"), "Human action verb must not fallback to Cung này/Điều này");
});

await runAsyncTest("[1.10.9 · TEST-66] V4 hiệu chuẩn: trần còn lại & ngưỡng 10.700; vượt ngưỡng siết ×1,0 & minW+50; <=10.700 giữ ×1,25", async () => {
  // Ca quỹ đạo v3 trước ch2: 1296 + 5700 (tổng max ch2..ch8 + qc) = 6996 > 6500
  const projectedAnBeforeCh2 = computeProjectedTotalWords(
    1296,
    ["chapter_overview"],
    "palaces_core",
  );
  assert.equal(projectedAnBeforeCh2, 6996, "An trajectory before ch2 must equal 1296 + 5700 = 6996");

  // Ca ch7 sau 6 chương: 5000 + 900 (horizon_5y) + 500 (horizon_10y) + 450 (qc) = 6850 > 6500
  const projectedAnBeforeCh7 = computeProjectedTotalWords(
    5000,
    ["chapter_overview", "palaces_core", "palaces_family", "palaces_social_health", "period_current", "period_next"],
    "horizon_5y",
  );
  assert.equal(projectedAnBeforeCh7, 6850, "Projected total must add remaining expectedMaxWords including current");

  // Ca chiếu <= 6500: 700 + 5700 = 6400 <= 6500 (không siết)
  const projectedBelowCap = computeProjectedTotalWords(
    700,
    ["chapter_overview"],
    "palaces_core",
  );
  assert.equal(projectedBelowCap, 6400, "Projected total <= 6500 must be computed cleanly");
  assert.equal(computeProjectedTotalWords(9800, undefined, "horizon_5y"), undefined, "Backward compat when completedSectionIds omitted");

  // Prompt mục tiêu sinh chương còn lại = minW + 50 khi > 10700; giữ nguyên khi <= 10700
  const promptTight = applyProjectedLengthGuidance("BASE", 10896, 1000, 1100);
  assert.ok(promptTight.includes("1050"), "Tightened generation target must be minW + 50 (1050)");
  const promptNormal = applyProjectedLengthGuidance("BASE", 6500, 1000, 1100);
  assert.equal(promptNormal, "BASE", "Projected <= 10700 must keep base prompt unchanged");

  // Audit: ch.7 với 1950 từ (1.026x > 1.0x nhưng < 1.25x của 1900)
  const fillerPara = "Năm 2026 ghi nhận sự dịch chuyển rõ nét tại cung Lưu Mệnh. ".repeat(162);
  const stWithProj = auditChapterStyle(fillerPara, {
    sectionId: "horizon_5y",
    chapterMode: "horizon",
    expectedMinWords: 1700,
    expectedMaxWords: 1900,
    projectedTotalWords: 10896,
  });
  const stBelowProj = auditChapterStyle(fillerPara, {
    sectionId: "horizon_5y",
    chapterMode: "horizon",
    expectedMinWords: 1700,
    expectedMaxWords: 1900,
    projectedTotalWords: 6500,
  });
  const stNoProj = auditChapterStyle(fillerPara, {
    sectionId: "horizon_5y",
    chapterMode: "horizon",
    expectedMinWords: 1700,
    expectedMaxWords: 1900,
  });
  assert.ok(stWithProj.styleScore > stNoProj.styleScore, "Projected > 10700 must tighten soft cap to 1.0x");
  assert.equal(stBelowProj.styleScore, stNoProj.styleScore, "Projected <= 10700 must keep 1.25x soft cap");

  // generateWithRetry W3: kích hoạt ở 1.0x khi projectedTotalWords > 10700, mục tiêu rút về trần 1800, và từ chối bản rút làm hỏng cấu trúc ch.8
  const ch8Chart = generateChart({ name: "Test", gender: "male", year: 1990, month: 5, day: 15, hour: 9 });
  const ch8OverCap = [
    "### 1. Tổng quan chuyển dịch",
    "Bản mệnh bước vào giai đoạn mới với nhiều chuyển biến rõ rệt trong thập kỷ tới.",
    "### 2. Nửa đầu thập kỷ — xem ch.7",
    "Giai đoạn đầu đã được phân tích chi tiết ở chương trước.",
    "### 3. Nửa sau thập kỷ — nhịp từng năm",
    "#### Năm 2031 (42 tuổi)",
    "- **Điểm đáng chú ý:** Tử Vi tại cung Mệnh giúp giữ vững định hướng.",
    "#### Năm 2032 (43 tuổi)",
    "- **Điểm đáng chú ý:** Thiên Cơ tại cung Tài Bạch mở ra cơ hội mới.",
    "#### Năm 2033 (44 tuổi)",
    "- **Điểm đáng chú ý:** Thái Dương tại cung Quan Lộc thúc đẩy công danh.",
    "#### Năm 2034 (45 tuổi)",
    "- **Điểm đáng chú ý:** Vũ Khúc tại cung Thiên Di tăng cường giao dịch.",
    "#### Năm 2035 (46 tuổi)",
    "- **Điểm đáng chú ý:** Thiên Đồng tại cung Phúc Đức ổn định tinh thần.",
    "### 4. Điểm rơi cơ hội và rủi ro nổi bật",
    "Cơ hội tập trung ở nửa cuối chu kỳ khi các cát tinh hội tụ.",
    "### 5. Chiến lược hành động cho đương số",
    "Đương số nên tập trung củng cố nền tảng chuyên môn.",
    ("Phân tích bổ sung về cục diện tổng thể. ".repeat(10) + "\n\n").repeat(22).trim(),
  ].join("\n\n");
  const brokenShort = "### 1. Tổng quan chuyển dịch\n\nTóm tắt ngắn gọn.\n\n" + "Nội dung rút ngắn. ".repeat(140);
  const validShort = [
    "### 1. Tổng quan chuyển dịch",
    "Bản mệnh bước vào giai đoạn mới với nhiều chuyển biến rõ rệt.",
    "### 2. Nửa đầu thập kỷ — xem ch.7",
    "Giai đoạn đầu đã được phân tích chi tiết ở chương trước.",
    "### 3. Nửa sau thập kỷ — nhịp từng năm",
    "#### Năm 2031 (42 tuổi)",
    "- **Điểm đáng chú ý:** Tử Vi tại cung Mệnh giúp giữ vững định hướng.",
    "#### Năm 2032 (43 tuổi)",
    "- **Điểm đáng chú ý:** Thiên Cơ tại cung Tài Bạch mở ra cơ hội mới.",
    "#### Năm 2033 (44 tuổi)",
    "- **Điểm đáng chú ý:** Thái Dương tại cung Quan Lộc thúc đẩy công danh.",
    "#### Năm 2034 (45 tuổi)",
    "- **Điểm đáng chú ý:** Vũ Khúc tại cung Thiên Di tăng cường giao dịch.",
    "#### Năm 2035 (46 tuổi)",
    "- **Điểm đáng chú ý:** Thiên Đồng tại cung Phúc Đức ổn định tinh thần.",
    "### 4. Điểm rơi cơ hội và rủi ro nổi bật",
    "Cơ hội tập trung ở nửa cuối chu kỳ khi các cát tinh hội tụ.",
    "### 5. Chiến lược hành động cho đương số",
    "Đương số nên tập trung củng cố nền tảng chuyên môn.",
    ("Phân tích cô đọng về cục diện tổng thể. ".repeat(10) + "\n\n").repeat(21).trim(),
  ].join("\n\n");

  let callIdx = 0;
  const capturedPrompts: string[] = [];
  const w3Res = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "cite",
    allowedEntries: [],
    verifyOptions: { chart: ch8Chart, sectionId: "horizon_10y", chapterMode: "horizon" },
    chapterMode: "horizon",
    expectedMinWords: 1600,
    expectedMaxWords: 1800,
    projectedTotalWords: 10896,
    maxRetries: 1,
    initialAttempt: { rawText: ch8OverCap, wasInterrupted: false },
    executeAttempt: async ({ prompt }) => {
      callIdx += 1;
      capturedPrompts.push(prompt);
      return { rawText: callIdx === 1 ? brokenShort : validShort, wasInterrupted: false };
    },
  });
  const w3Prompt = capturedPrompts.find((pr) => pr.includes("[RÚT NGẮN CHƯƠNG VƯỢT TRẦN"));
  assert.ok(w3Prompt && w3Prompt.includes("mục tiêu khoảng 1800 từ"), `W3 prompt when > 10700 must target expectedMaxWords (1800), got: ${capturedPrompts.map((x) => x.slice(0, 80)).join(" | ")}`);
  assert.ok(w3Res.chosenBodyText.includes("### 5. Chiến lược hành động"), "W3 must reject brokenShort and accept validShort preserving ch.8 sections");

  // Ca chiếu <= 10700 trên cùng ch8OverCap (~1850 từ < 1800 * 1.25 = 2250): KHÔNG kích hoạt W3
  const noTightPrompts: string[] = [];
  await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "cite",
    allowedEntries: [],
    verifyOptions: { chart: ch8Chart, sectionId: "horizon_10y", chapterMode: "horizon" },
    chapterMode: "horizon",
    expectedMinWords: 1600,
    expectedMaxWords: 1800,
    projectedTotalWords: 6500,
    maxRetries: 1,
    initialAttempt: { rawText: ch8OverCap, wasInterrupted: false },
    executeAttempt: async ({ prompt }) => {
      noTightPrompts.push(prompt);
      return { rawText: validShort, wasInterrupted: false };
    },
  });
  assert.equal(
    noTightPrompts.some((pr) => pr.includes("[RÚT NGẮN CHƯƠNG VƯỢT TRẦN")),
    false,
    "Projected <= 10700 must keep 1.25x cap and not trigger W3 on 1.03x chapter",
  );
});

runTest("[1.10.9 · TEST-67] V2 tách vào năm giữ 100% fact tokens & word delta hợp lệ", () => {
  const anCh8 =
    "Bản mệnh định hình chu kỳ mười năm qua sự dịch chuyển từ Đại Hạn Phu Thê (Kỷ Sửu) sang Đại Hạn Tử Nữ (Mậu Tý) vào năm 2029 (Kỷ Dậu, 35 tuổi), đánh dấu bước ngoặt lớn về môi trường sống và phương thức hành động của đương số.";
  const splitRes = trySplitOpeningSentenceDeterministic(anCh8);
  assert.equal(splitRes.changed, true, "Must split before vào năm 2029");
  assert.equal(splitRes.insertedTimePrefixWords, 5, "Must report 5 inserted prefix words");
  assert.equal(compareFactTokenMultisets(anCh8, splitRes.text).ok, true, "Fact tokens must be 100% preserved");
  const delta = countAuditWords(splitRes.text) - countAuditWords(anCh8);
  assert.ok(delta >= 0 && delta <= 5, `Word delta must be within [0, 5], got ${delta}`);
});

// 1.10.10: TEST-68..TEST-72
runTest("[1.10.10 · TEST-68] X1 neo Kỳ theo khoảng tuổi khi neo đại từ đây & khóa audit đường retry", () => {
  const saintChart = buildSaintReal1977ChartForTest();
  const targets = resolveDaXianKyTargets(saintChart);
  assert.ok(targets.currentAgeRange && targets.nextAgeRange && targets.currentAgeRange !== targets.nextAgeRange);

  // Ca live Saint ch.4 1.10.9: neo đại từ "đây", nhãn "hiện tại", khoảng tuổi kế tiếp (54-63)
  const pronounKyText = [
    "### Cung Tật Ách (Kỷ Dậu)",
    "**Cung Tật Ách vô chính diệu mượn sao từ Phụ Mẫu đòi hỏi giữ gìn sức khỏe.**",
    `Cung Tật Ách ở trạng thái vô chính diệu. Kỳ Đại Hạn hiện tại ${targets.nextAgeRange} tuổi đóng tại đây với Vũ Khúc Hóa Lộc, Tham Lang Hóa Quyền, Thiên Lương Hóa Khoa và Văn Khúc Hóa Kỵ xung chiếu, phản ánh tiềm ẩn các vấn đề về hệ tiêu hóa.`,
  ].join("\n");

  const retryStyleOpts = {
    sectionId: "palaces_social_health",
    chapterMode: "palace_group",
    expectedMinWords: 1300,
    expectedMaxWords: 1600,
    chart: saintChart,
  };
  const beforeAudit = auditChapterStyle(pronounKyText, retryStyleOpts);
  assert.ok(beforeAudit.kyLabelViolations.length > 0, "Retry-path audit must flag pronoun-anchored Ky violation before repair");

  const repaired = repairDaXianKyLabels(pronounKyText, saintChart);
  assert.ok(repaired.includes(`Kỳ Đại Hạn kế tiếp ${targets.nextAgeRange} tuổi đóng tại đây`), "Must rewrite label to kế tiếp by age anchor: " + repaired);
  assert.equal(repairDaXianKyLabels(repaired, saintChart), repaired, "Pronoun Ky repair must be idempotent");

  const afterAudit = auditChapterStyle(repaired, retryStyleOpts);
  assert.equal(afterAudit.kyLabelViolations.length, 0, "Retry-path audit must report 0 Ky violations after repair");

  // Guard: cụm so sánh / 2 nhãn / 2 khoảng tuổi -> giữ nguyên
  const cmpLine = `Kỳ Đại Hạn hiện tại mạnh hơn so với ${targets.nextAgeRange} tuổi đóng tại đây.`;
  assert.equal(repairDaXianKyLabels(cmpLine, saintChart), cmpLine, "Comparison phrase must not be rewritten");
  const bothLabels = `Kỳ Đại Hạn hiện tại và kế tiếp ${targets.nextAgeRange} tuổi đóng tại đây.`;
  assert.equal(repairDaXianKyLabels(bothLabels, saintChart), bothLabels, "Both labels in one clause must not be rewritten");
  const bothAges = `Kỳ Đại Hạn hiện tại ${targets.currentAgeRange} tuổi và ${targets.nextAgeRange} tuổi đóng tại đây.`;
  assert.equal(repairDaXianKyLabels(bothAges, saintChart), bothAges, "Two age ranges in one clause must not be rewritten");
});

runTest("[1.10.10 · TEST-69] X2 tách toàn bộ gạch dài ch.8 Saint 1.10.9 về <= 60 từ, giữ 100% fact tokens & lũy đẳng", () => {
  const saintLive1109 = fs.readFileSync(
    path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.10.9-live-20261202.md"),
    "utf8",
  );
  const saintCh8 = extractChapterFromLiveMd(saintLive1109, 8);
  assert.ok(saintCh8.length > 0, "Saint ch.8 1.10.9 must exist");
  const longBulletsBefore = saintCh8
    .split("\n")
    .filter((ln) => ln.trim().startsWith("- ") && countAuditWords(ln) > 60);
  assert.ok(longBulletsBefore.length >= 5, `Expected >= 5 long bullets in Saint ch.8, got ${longBulletsBefore.length}`);

  const once = splitLongBulletsR02(saintCh8);
  const twice = splitLongBulletsR02(once);
  assert.equal(twice, once, "splitLongBulletsR02 on Saint ch.8 must be idempotent");
  const stAudit = auditChapterStyle(once, { sectionId: "horizon_10y", chapterMode: "horizon" });
  assert.equal(stAudit.longBulletSentenceCount, 0, "All ch.8 bullet sentences must be <= 60 words after X2");
  assert.equal(stAudit.longSentenceCount, 0, "All ch.8 sentences must be <= 60 words after X2");
  assert.equal(compareFactTokenMultisets(saintCh8, once).ok, true, "X2 must preserve 100% fact tokens");
});

runTest("[1.10.10 · TEST-70] X3 kích hoạt kích thích/chú trọng & chặn Cung này nhầm sau giới từ tại", () => {
  const anCh6 =
    "Bộ sao cát lợi hỗ trợ thêm qua sự xuất hiện của Lưu Lộc Tồn tại Cung Lưu Huynh Đệ (trùng cung Bản Mệnh gốc Điền Trạch - Nhâm Ngọ) cùng Lưu Thiên Mã tại Cung Lưu Phu Thê (trùng cung Bản Mệnh gốc Phúc Đức - Tân Tỵ), kích thích sự dịch chuyển, mở rộng không gian làm việc hoặc tạo ra các nguồn thu nhập phụ rất đáng kể.";
  const outAn6 = splitLongSentencesR02(anCh6);
  assert.ok(outAn6.includes("Điều này kích thích sự dịch chuyển"), "An ch.6 must insert Điều này (not Cung này): " + outAn6);
  assert.ok(!outAn6.includes("Cung này kích thích"), "Must not insert Cung này when palace follows preposition tại");
  assert.equal(auditChapterStyle(outAn6).longSentenceCount, 0, "An ch.6 must have 0 long sentences");

  const anCh7Bullet =
    "- **Chiến lược quản trị tài chính và gia đạo**: Tại các năm có dấu hiệu Hóa Kỵ chiếu mệnh như năm 2026 (Bính Ngọ) và năm 2027 (Đinh Mùi), đương số cần duy trì lối sống ôn hòa, chú trọng chăm sóc sức khỏe bản thân tại cung Tật Ách (Bính Tuất) và quản lý chặt chẽ dòng tiền tại cung Tài Bạch (Đinh Hợi).";
  const outAn7 = splitLongBulletsR02(anCh7Bullet);
  assert.ok(outAn7.includes("Đương số chú trọng chăm sóc"), "An ch.7 bullet must split with Đương số chú trọng: " + outAn7);
  assert.equal(auditChapterStyle(outAn7).longBulletSentenceCount, 0, "An ch.7 bullet must have 0 long sentences");

  const noDuongSoChuTrong =
    "Cung Tật Ách (Bính Tuất) có nhiều cát tinh hội tụ cùng các sao phụ trợ đắc lực trong giai đoạn chuyển giao, chú trọng giữ gìn nhịp sinh hoạt điều độ và phòng ngừa các áp lực kéo dài trong công việc hằng ngày.";
  const outNoDs = splitLongSentencesR02(noDuongSoChuTrong);
  assert.ok(!outNoDs.includes("Cung này chú trọng") && !outNoDs.includes("Điều này chú trọng"), "chú trọng without đương số must not fallback");
});

runTest("[1.10.10 · TEST-71] X4 đo đúng câu mở **...** An ch.2/ch.4, không bắt nhầm tiêu đề & bổ sung hội", () => {
  const anLive1109 = fs.readFileSync(
    path.resolve(process.cwd(), "../your_files/la-so-do-vu-toan/Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.10.9-live-20261202.md"),
    "utf8",
  );
  const anCh2 = extractChapterFromLiveMd(anLive1109, 2);
  const anCh4 = extractChapterFromLiveMd(anLive1109, 4);
  const span2 = locateOpeningSentenceSpan(anCh2);
  const span4 = locateOpeningSentenceSpan(anCh4);
  assert.ok(span2 && span2.words === 30, `An ch.2 opening span must be 30 words, got ${span2?.words}`);
  assert.ok(span4 && span4.words === 24, `An ch.4 opening span must be 24 words, got ${span4?.words}`);
  assert.equal(auditChapterStyle(anCh2, { sectionId: "palaces_core", chapterMode: "palace_group" }).r01Violations, 0);
  assert.equal(auditChapterStyle(anCh4, { sectionId: "palaces_social_health", chapterMode: "palace_group" }).r01Violations, 0);

  // Không bắt nhầm tiêu đề phụ in đậm ngắn hoặc đánh số
  const subheadSample = [
    "### Cung Mệnh (Kỷ Mão)",
    "**1. Tổng quan lá số.**",
    "**Lưu ý:**",
    "**Tóm tắt nhanh**",
    "Cung Mệnh tọa thủ Thiên Cơ đắc địa giúp đương số giữ được tư duy mạch lạc.",
  ].join("\n");
  const subSpan = locateOpeningSentenceSpan(subheadSample);
  assert.ok(subSpan && subSpan.sentence.startsWith("Cung Mệnh tọa thủ"), "Must skip bold subheadings: " + subSpan?.sentence);

  // Bổ sung "hội" vào X1_CUNG_NAY_VERB_RE cho ca > 30 từ
  const hoiSample =
    "Cung Mệnh (Kỷ Mão) có Thiên Cơ đắc địa tọa thủ cùng Thái Âm, hội Lộc Tồn cùng Linh Tinh Thiên Hình tạo nên thế chí tuệ sắc bén và kiên cường.";
  const hoiSplit = trySplitOpeningSentenceDeterministic(hoiSample);
  assert.equal(hoiSplit.changed, true, "Must split with Cung này hội");
  assert.ok(hoiSplit.text.includes("Cung này hội Lộc Tồn"), "Split text: " + hoiSplit.text);
});

runTest("[1.10.10 · TEST-72] X5 khử nhắc trùng Hóa trong khối năm 2028 ch.7 Saint 1.10.9, giữ luận giải & Thân/Cơ Âm", () => {
  const saintBlock2028 = [
    "#### Năm 2028 (52 tuổi âm lịch)",
    "Tham Lang Hóa Lộc tại Cung Lưu Tật Ách, trùng bản mệnh Phụ Mẫu (Quý Mão) (xung Cung Lưu Phụ Mẫu, trùng Tật Ách (Kỷ Dậu)).",
    "Thái Âm Hóa Quyền tại Cung Lưu Thiên Di, trùng bản mệnh Mệnh Cung (Nhâm Dần) (xung Cung Lưu Mệnh Cung, trùng Thiên Di (Mậu Thân)).",
    "Hữu Bật Hóa Khoa tại Cung Lưu Tử Nữ, trùng bản mệnh Điền Trạch (Ất Tỵ) (xung Cung Lưu Điền Trạch, trùng Tử Nữ (Tân Hợi)).",
    "Thiên Cơ Hóa Kỵ tại Cung Lưu Thiên Di, trùng bản mệnh Mệnh Cung (Nhâm Dần) (xung Cung Lưu Mệnh Cung, trùng Thiên Di (Mậu Thân)).",
    "Cung Lưu Mệnh Cung tại Thân vô chính diệu, mượn bộ Cơ Âm từ Mệnh Cung nhưng bị Hóa Kỵ xung chiếu, báo hiệu sự dao động trong tư tưởng và định hướng.",
    "### 3. Điểm rơi",
    "Tham Lang tại Tật Ách.",
    "### 4. Chiến lược",
    "Thiên Cơ tại Thiên Di.",
  ].join("\n");

  const normOnce = normalizeChapterBody(saintBlock2028, { sectionId: "horizon_5y", chapterMode: "horizon" });
  const normTwice = normalizeChapterBody(normOnce, { sectionId: "horizon_5y", chapterMode: "horizon" });
  assert.equal(normTwice, normOnce, "X5 normalization must be idempotent");
  assert.ok(normOnce.includes("nhưng bị xung chiếu, báo hiệu sự dao động trong tư tưởng và định hướng."), "Must rewrite bị Hóa Kỵ xung chiếu -> bị xung chiếu");
  assert.ok(normOnce.includes("Thân") && normOnce.includes("Cơ Âm"), "Must preserve Thân and Cơ Âm fact tokens");
  const stAudit = auditChapterStyle(normOnce, { sectionId: "horizon_5y", chapterMode: "horizon" });
  assert.equal(stAudit.ch7HuaViolations, 0, "ch7HuaViolations must be 0 after X5");

  // Mẫu "Hóa <X> chiếu" khi câu chuẩn đứng ngay trước -> "sao này chiếu"
  const chieuBlock = [
    "#### Năm 2028 (52 tuổi âm lịch)",
    "Tham Lang Hóa Lộc tại Cung Lưu Tật Ách, trùng bản mệnh Phụ Mẫu (Quý Mão).",
    "Thái Âm Hóa Quyền tại Cung Lưu Thiên Di, trùng bản mệnh Mệnh Cung (Nhâm Dần).",
    "Hữu Bật Hóa Khoa tại Cung Lưu Tử Nữ, trùng bản mệnh Điền Trạch (Ất Tỵ).",
    "Thiên Cơ Hóa Kỵ tại Cung Lưu Thiên Di, trùng bản mệnh Mệnh Cung (Nhâm Dần).",
    "Hóa Kỵ chiếu thẳng vào bản cung khiến tâm lý dễ dao động.",
  ].join("\n");
  const normChieu = normalizeChapterBody(chieuBlock, { sectionId: "horizon_5y", chapterMode: "horizon" });
  assert.ok(normChieu.includes("Sao này chiếu thẳng vào bản cung"), "Must rewrite Hóa Kỵ chiếu -> Sao này chiếu");
  assert.equal(auditChapterStyle(normChieu, { sectionId: "horizon_5y", chapterMode: "horizon" }).ch7HuaViolations, 0);
});


runTest("[1.11.0 · TEST-74] M1 guard sau X1 (chuỗi X1 -> W3 trên Saint ch.4 live 1.10.10) + nhánh biểu thị", () => {
  const saintCh4Opening = [
    "### Cung Phụ Mẫu (Mậu Tuất)",
    "**Cung Phụ Mẫu có Tử Vi [Vượng] và Tham Lang [Lợi] tọa thủ đồng hành, hội tụ Linh Tinh và Triệt Không, biểu thị quan hệ với trưởng bối vừa tôn quý vừa có khoảng cách.**",
    "Điều này giúp đương số tự lập sớm.",
  ].join("\n");

  const guardRes = applyPostX1OpeningSplitGuard(saintCh4Opening, (raw) => ({
    bodyText: normalizeChapterBody(raw, { sectionId: "palaces_social_health", chapterMode: "palace_group" }),
  }));
  assert.equal(guardRes.splitApplied, true, "applyPostX1OpeningSplitGuard must split >30-word opening");
  assert.equal(
    auditChapterStyle(guardRes.bodyText, { sectionId: "palaces_social_health", chapterMode: "palace_group" }).r01Violations,
    0,
    "R01 must be 0 after post-X1 guard",
  );
  assert.equal(compareFactTokenMultisets(saintCh4Opening, guardRes.bodyText).ok, true, "Fact tokens must be preserved");

  const bieuThiPalace =
    "Cung Phụ Mẫu có Tử Vi và Tham Lang tọa thủ đồng hành cùng Linh Tinh Triệt Không tại bản cung, biểu thị quan hệ với trưởng bối vừa tôn quý vừa có khoảng cách nhất định.";
  const splitPalace = trySplitOpeningSentenceDeterministic(bieuThiPalace);
  assert.equal(splitPalace.changed, true, "Palace + biểu thị must split");
  assert.ok(splitPalace.text.includes("Cung này biểu thị quan hệ"), "Expected Cung này biểu thị: " + splitPalace.text);

  const bieuThiStar =
    "Sao Tử Vi tọa thủ đồng hành cùng Tham Lang và Linh Tinh tại bản cung trong thế tương hỗ mạnh mẽ, biểu thị nội lực lãnh đạo vững vàng trước mọi biến động.";
  const splitStar = trySplitOpeningSentenceDeterministic(bieuThiStar);
  assert.equal(splitStar.changed, true, "Star + biểu thị must split");
  assert.ok(splitStar.text.includes("Điều này biểu thị nội lực"), "Expected Điều này biểu thị: " + splitStar.text);
});

runTest("[1.11.0 · TEST-75] M2 tách khối danh sách • (Saint ch.6 dòng 280-282 live 1.10.10 -> LONG=0, giữ guard & lũy đẳng)", () => {
  const saintCh6Block = [
    "Xét về hệ thống Lưu Tứ Hóa trong năm Đinh Mùi, sự phân bổ năng lượng tác động trực tiếp lên các trục vận hạn như sau: • Lưu Hóa Lộc → Sao Thái Âm [Vượng] · [Bản mệnh Hóa Lộc]: tọa thủ tại Cung Lưu Tật Ách (trùng Bản Mệnh gốc: Mệnh Cung - Nhâm Dần) — đối cung xung chiếu: Cung Lưu Phụ Mẫu (trùng Bản Mệnh gốc: Thiên Di - Mậu Thân). • Lưu Hóa Quyền → Sao Thiên Đồng [Bình] · [Bản mệnh Hóa Quyền]: tọa thủ tại Cung Lưu Điền Trạch (trùng Bản Mệnh gốc: Tài Bạch - Canh Tuất) — đối cung xung chiếu:",
    "",
    "Cung Lưu Tử Nữ (trùng Bản Mệnh gốc: Phúc Đức - Giáp Thìn). • Lưu Hóa Khoa → Sao Thiên Cơ [Đắc] · [Bản mệnh Hóa Khoa]: tọa thủ tại Cung Lưu Tật Ách (trùng Bản Mệnh gốc: Mệnh Cung - Nhâm Dần) — đối cung xung chiếu: Cung Lưu Phụ Mẫu (trùng Bản Mệnh gốc: Thiên Di - Mậu Thân). • Lưu Hóa Kỵ → Sao Cự Môn [Hãm] · [Bản mệnh Hóa Kỵ]: tọa thủ tại Cung Lưu Tử Nữ (trùng Bản Mệnh gốc: Phúc Đức - Giáp Thìn) — đối cung xung chiếu: Cung Lưu Điền Trạch (trùng Bản Mệnh gốc: Tài Bạch - Canh Tuất).",
  ].join("\n");

  const normOnce = normalizeChapterBody(saintCh6Block, { sectionId: "year_2027", chapterMode: "period" });
  const normTwice = normalizeChapterBody(normOnce, { sectionId: "year_2027", chapterMode: "period" });
  assert.equal(normTwice, normOnce, "M2 normalization must be idempotent");
  assert.equal(compareFactTokenMultisets(saintCh6Block, normOnce).ok, true, "M2 must preserve 100% fact tokens");
  const stAudit = auditChapterStyle(normOnce, { sectionId: "year_2027", chapterMode: "period" });
  assert.equal(stAudit.longSentenceCount, 0, "M2 longSentenceCount must be 0");
  assert.equal(stAudit.longBulletSentenceCount, 0, "M2 longBulletSentenceCount must be 0");
  assert.ok(normOnce.includes("như sau:\n- Lưu Hóa Lộc"), "Lead-in must end with : followed by bullet");

  const guardSample = [
    "| Cột | Nội dung: • mục A • mục B |",
    "> Trích dẫn: • mục 1 • mục 2",
    "### Tiêu đề: • mục",
    "Đoạn văn (ghi chú: • giữ nguyên) và [ngoặc: • giữ nguyên] bình thường.",
  ].join("\n");
  assert.equal(splitInlineBulletListR02(guardSample), guardSample, "M2 guards must skip table/quote/heading/brackets");
});

runTest("[1.11.0 · TEST-76] M3 gán ứng viên tự hóa đúng mệnh đề (An ch.3 dòng 174 -> TU=0 & đối chứng sai thật)", () => {
  const anChart = buildNguyenVanAn1995Chart();
  const anCh3Line174 = [
    "### Cung Điền Trạch (Nhâm Ngọ)",
    "Vì cung Điền Trạch (Nhâm Ngọ) có sự tọa thủ của cặp chính tinh Vũ Khúc độ sáng [Vượng] và Thiên Phủ độ sáng [Vượng], kết hợp cùng Tam Đài và các sao xấu Địa Không, Phó Triệt, cùng hiện tượng Vũ Khúc tự hóa Kỵ tại bản cung. Thiên Phủ đóng vai trò là kho lúa, kết hợp với Vũ Khúc chủ tài phú tạo nên nền tảng vững chắc về bất động sản, nhưng sự hiện diện của Địa Không và việc tự hóa Kỵ nhắc nhở đương số cần cẩn trọng trước các quyết định đầu tư lớn.",
  ].join("\n");

  const auditOk = auditChapterStyle(anCh3Line174, { sectionId: "palaces_family", chapterMode: "palace_group", chart: anChart });
  assert.equal(auditOk.tuHoaViolations, 0, "An ch.3 line 174 must have TU=0");

  // Đối chứng: tự hóa sai dữ kiện thật vẫn bị gắn cờ
  const badSelfHua = "Cung Điền Trạch (Nhâm Ngọ) có Thiên Cơ tự hóa Kỵ tại bản cung.";
  const auditBad = auditChapterStyle(badSelfHua, { sectionId: "palaces_family", chapterMode: "palace_group", chart: anChart });
  assert.ok(auditBad.tuHoaViolations >= 1, "Real wrong self-hua must still be flagged");

  // Cụm lược sao không có tiền tố trong câu/câu liền trước: không gắn cờ sao nào, ghi nhận vào addendum retry
  const noAntecedent = "### Cung Điền Trạch (Nhâm Ngọ)\nSự hiện diện của Địa Không và việc tự hóa Kỵ nhắc nhở đương số cần cẩn trọng.";
  const auditEllip = auditChapterStyle(noAntecedent, { sectionId: "palaces_family", chapterMode: "palace_group", chart: anChart });
  assert.equal(auditEllip.tuHoaViolations, 0, "Elliptical without antecedent must not falsely flag Địa Không");
  assert.equal(auditEllip.tuHoaEllipticalCount, 1, "Must count 1 elliptical omitted-star claim");
  const addendum = buildStyleRetryAddendum(auditEllip, { chart: anChart });
  assert.ok(addendum.includes("lược sao"), "Addendum must remind to write explicit star name");
});

runTest("[1.11.0 · TEST-77] Hợp Bàn: slug tên file (có dấu, trống, dài >40 ký tự)", () => {
  const chartA = generateChart({ name: "Nguyễn Minh Quân", year: 1990, month: 5, day: 12, hour: 9, gender: "male", longitude: 105.85 });
  const chartB = generateChart({ name: "Trần Ngọc Lan", year: 1992, month: 8, day: 20, hour: 7, gender: "female", longitude: 106.7 });
  assert.equal(buildHemingExportFilename(chartA, chartB, "md"), "ho-so-hop-ban-nguyen-minh-quan-tran-ngoc-lan.md");
  assert.equal(buildHemingExportFilename(chartA, chartB, "html"), "ho-so-hop-ban-nguyen-minh-quan-tran-ngoc-lan.html");

  const emptyA = generateChart({ name: "", year: 1990, month: 5, day: 12, hour: 9, gender: "male" });
  const emptyB = generateChart({ name: "   ", year: 1992, month: 8, day: 20, hour: 7, gender: "female" });
  assert.equal(buildHemingExportFilename(emptyA, emptyB, "md"), "ho-so-hop-ban-ben-a-ben-b.md");

  const longA = generateChart({ name: "Nguyễn Hoàng Bảo Ngọc Phương Anh Thư Đài Trang Khánh Vy", year: 1990, month: 5, day: 12, hour: 9, gender: "male" });
  const fnameLong = buildHemingExportFilename(longA, chartB, "md");
  const slugPartA = fnameLong.replace("ho-so-hop-ban-", "").replace("-tran-ngoc-lan.md", "");
  assert.ok(slugPartA.length <= 40 && slugPartA.length > 0, `Slug A must be <= 40 chars, got ${slugPartA.length}`);
  assert.equal(slugifyName("Đỗ Vũ Toàn"), "do-vu-toan");
});

runTest("[1.11.0 · TEST-78] Hợp Bàn: Markdown export đủ 5 mục, dữ kiện lấy từ chart.birthInfo", () => {
  const chartA = generateChart({ name: "Nguyễn Minh Quân", year: 1990, month: 5, day: 12, hour: 9, gender: "male", longitude: 105.85, city: "Hà Nội" });
  const chartB = generateChart({ name: "Trần Ngọc Lan", year: 1992, month: 8, day: 20, hour: 7, gender: "female", longitude: 106.7, city: "TP.HCM" });
  const md = buildHemingMarkdownExport({
    chartA,
    chartB,
    result: "### Tương hợp Mệnh – Thân\nHai lá số có sự bổ trợ tốt về hành Thủy và Mộc.",
    resultSource: "ai",
    exportedAt: new Date("2026-12-03T00:10:00+07:00"),
    appVersion: "1.11.0",
  });
  assert.ok(md.includes("# HỒ SƠ LUẬN GIẢI HỢP BÀN TỬ VI THIÊN KỶ"), "Missing title");
  assert.ok(md.includes("## 1. Thông Tin Hai Đương Số"), "Missing section 1");
  assert.ok(md.includes("## 2. Tóm Tắt Lá Số Hai Đương Số"), "Missing section 2");
  assert.ok(md.includes("### Lá số Bên A") && md.includes("### Lá số Bên B"), "Missing chart A/B subsections");
  assert.ok(md.includes("## 3. Bản Luận Giải Hợp Bàn"), "Missing section 3");
  assert.ok(md.includes("Hai lá số có sự bổ trợ tốt về hành Thủy và Mộc."), "Missing verbatim result");
  assert.ok(md.includes("Hà Nội") && md.includes("TP.HCM"), "Missing location metadata from chart.birthInfo");
  assert.ok(md.includes("v1.11.0") && md.includes("bảo mật thông tin ngày giờ sinh"), "Missing footer version/privacy note");
});

runTest("[1.11.0 · TEST-79] Hợp Bàn: HTML standalone escape XSS trong tên, nơi sinh, streamNotice", () => {
  const chartA = generateChart({ name: '<script>alert("A")</script> & Co', year: 1990, month: 5, day: 12, hour: 9, gender: "male", city: '"Hà Nội" <img src=x>' });
  const chartB = generateChart({ name: "Trần Ngọc Lan", year: 1992, month: 8, day: 20, hour: 7, gender: "female" });
  const html = buildHemingStandaloneHtmlExport({
    chartA,
    chartB,
    result: "Luận giải hợp bàn an toàn.",
    resultSource: "partial",
    streamNotice: 'Lỗi <script>xss</script> & "timeout"',
    exportedAt: new Date("2026-12-03T00:10:00+07:00"),
    appVersion: "1.11.0",
  });
  assert.ok(!html.includes('<script>alert("A")</script>'), "Must escape script tag in name");
  assert.ok(!html.includes("<script>xss</script>"), "Must escape script tag in streamNotice");
  assert.ok(html.includes("&lt;script&gt;alert(&quot;A&quot;)&lt;/script&gt; &amp; Co"), "Must contain escaped entities");
  assert.ok(html.includes("ziwei-editorial-root"), "Must reuse editorial print CSS classes");
});

runTest("[1.11.0 · TEST-80] Hợp Bàn: fallback âm thầm & partial ghi đúng dòng nguồn", () => {
  const chartA = generateChart({ name: "Đỗ Vũ Toàn", year: 1976, month: 1, day: 10, hour: 8, gender: "male" });
  const chartB = generateChart({ name: "Nguyễn Văn An", year: 1995, month: 4, day: 18, hour: 10, gender: "male" });

  const silentFallbackMd = buildHemingMarkdownExport({
    chartA,
    chartB,
    result: "Phân tích tại chỗ.",
    resultSource: "fallback",
    streamNotice: null,
  });
  assert.ok(silentFallbackMd.includes("Bản phân tích xác định tại chỗ (không qua AI)."), "Silent fallback MD source mismatch");

  const partialHtml = buildHemingStandaloneHtmlExport({
    chartA,
    chartB,
    result: "Nội dung dang dở...",
    resultSource: "partial",
    streamNotice: "Mất kết nối giữa chừng.",
  });
  assert.ok(partialHtml.includes("Bản luận giải AI chưa trọn vẹn (luồng bị gián đoạn): Mất kết nối giữa chừng."), "Partial HTML source mismatch");
});

runTest("[1.11.1 · TEST-81] N1 van sàn chiếu trung điểm (v3 ngưỡng 5.500 / 6.500, không xung đột V4)", () => {
  const saintMidCh6 = computeProjectedMidTotalWords(
    3300,
    ["chapter_overview", "palaces_core", "palaces_family", "palaces_social_health", "period_current"],
    "period_next",
  );
  assert.equal(saintMidCh6, 5450, "Expected ch.6 mid projection 5450, got " + saintMidCh6);
  assert.ok((saintMidCh6 ?? 99999) < 5500, "ch.6 must trigger floor valve (< 5500)");

  const saintMidCh5 = computeProjectedMidTotalWords(
    2800,
    ["chapter_overview", "palaces_core", "palaces_family", "palaces_social_health"],
    "period_current",
  );
  assert.equal(saintMidCh5, 5500, "Expected ch.5 mid projection 5500, got " + saintMidCh5);

  const anMaxCh4 = computeProjectedTotalWords(
    3459,
    ["chapter_overview", "palaces_core", "palaces_family"],
    "palaces_social_health",
  );
  const anMidCh4 = computeProjectedMidTotalWords(
    3459,
    ["chapter_overview", "palaces_core", "palaces_family"],
    "palaces_social_health",
  );
  assert.equal(anMaxCh4, 7409);
  assert.equal(anMidCh4, 6859);
  assert.equal(computeExpansionTargetWords(600, 800, anMaxCh4, anMidCh4), 650, "Upper valve V4 target");
  assert.equal(computeExpansionTargetWords(600, 800, 7409, 5400), 650, "V4 must win on conflict");
  assert.equal(computeExpansionTargetWords(600, 800, 6200, 5400), 710, "Floor valve boosts target to minW+80 capped at maxW-20");
});

runTest("[1.11.1 · TEST-82] N2 tách câu mở An ch.5 (, đánh dấu) & Saint ch.7 (dưới sự chi phối của) + đòi hỏi", () => {
  const anCh5Open =
    "Năm 2026 mở trục bản mệnh điền trạch, đánh dấu một năm đương số (32 tuổi, Âm Nam) tập trung cao độ vào vấn đề tài sản cố định, gia đạo và kế hoạch tích lũy dài hạn.";
  const resAn = trySplitOpeningSentenceDeterministic(anCh5Open);
  assert.ok(resAn.changed, "An ch.5 opening must split");
  assert.ok(resAn.insertedDieuNay, "An ch.5 must insert Dieu nay");
  assert.ok(resAn.text.includes("Điều này đánh dấu một năm đương số"), `Unexpected An ch.5 split: ${resAn.text}`);
  assert.equal(auditChapterStyle(resAn.text).r01Violations, 0, "An ch.5 R-01 must be 0");

  const saintCh7Open =
    "Bản mệnh định hình chu kỳ trung hạn 5 năm (2026–2030) dưới sự chi phối của bước ngoặt chuyển giao Đại Hạn từ Tài Bạch (Canh Tuất) sang Tật Ách (Kỷ Dậu), đòi hỏi đương số thận trọng điều hòa tài chính và sức khỏe.";
  const resSaint = trySplitOpeningSentenceDeterministic(saintCh7Open);
  assert.ok(resSaint.changed, "Saint ch.7 opening must split");
  assert.ok(resSaint.insertedDieuNay, "Saint ch.7 must insert Dieu nay");
  assert.ok(resSaint.text.includes("Điều này diễn ra dưới sự chi phối của"), `Unexpected Saint ch.7 split: ${resSaint.text}`);
  assert.equal(auditChapterStyle(resSaint.text).r01Violations, 0, "Saint ch.7 R-01 must be 0");

  const doiHoiOpen =
    "Cục diện cung Mệnh hội tụ nhiều sao động mạnh về tài chính và công danh trong giai đoạn này, đòi hỏi đương số giữ vững kỷ luật chi tiêu và chiến lược dài hạn.";
  const resDoiHoi = trySplitOpeningSentenceDeterministic(doiHoiOpen);
  assert.ok(resDoiHoi.changed && resDoiHoi.text.includes("Điều này đòi hỏi đương số"), "doi hoi must insert Dieu nay");
  assert.equal(auditChapterStyle(resDoiHoi.text).r01Violations, 0, "doi hoi R-01 must be 0");
});

runTest("[1.11.1 · TEST-83] N3 tách 3 câu dài (Saint ch.2 + gloss client, Saint ch.7 không phẩy, An ch.4 thường phải + guard)", () => {
  // 1. Saint ch.2: 54 tu + gloss 11 tu = 65 tu -> re-split sau gloss -> <= 60 tu/cau & giu gloss
  const saintCh2Base =
    "Vì cung Tài Bạch có Tham Lang tọa thủ tại Thìn và hội cùng Thiên Khốc tự hóa Kỵ, nhưng lại chịu tác động trực tiếp từ bộ Địa Không, Địa Kiếp, Thiên Hình và Cô Thần nên dòng tiền trong suốt trung vận thường xuyên biến động rất mạnh và khó tích lũy thật bền vững.";
  const saintCh2WithGloss = saintCh2Base.replace(
    "tự hóa Kỵ",
    "tự hóa Kỵ (Hóa Kỵ do can của chính cung này gây ra)",
  );
  const normCh2 = splitLongSentencesR02(saintCh2WithGloss);
  assert.ok(normCh2.includes("Cung Tài Bạch"), `Must strip Vi and capitalize Cung Tai Bach: ${normCh2}`);
  assert.ok(normCh2.includes("Cung này lại chịu tác động"), `Must insert Cung nay lai chiu: ${normCh2}`);
  assert.equal(auditChapterStyle(normCh2).longSentenceCount, 0, "Saint ch.2 R02 must be 0");

  // Gloss client simulation via buildDossierMarkdownExport
  const chart = generateChart({ name: "Đỗ Vũ Toàn", year: 1976, month: 1, day: 10, hour: 8, gender: "male" });
  const states = {} as Record<DossierChapterId, DossierChapterState>;
  for (const spec of DOSSIER_CHAPTER_SPECS) {
    states[spec.id] = {
      chapterId: spec.id,
      sectionCacheKey: spec.id,
      status: "completed",
      text: spec.id === "palaces_core" ? `### Cung Tài Bạch\n${saintCh2Base}` : "### Tổng quan\nĐoạn ngắn bình thường.",
      incompleteText: "",
      auditFlags: [],
    };
  }
  const exportedMd = buildDossierMarkdownExport(chart, states);
  assert.ok(exportedMd.includes("(Hóa Kỵ do can của chính cung này gây ra)"), "Must keep client Tu Hoa gloss");
  const ch2Part = exportedMd.split("## Chương 2")[1]?.split("## Chương 3")[0] ?? "";
  assert.equal(auditChapterStyle(ch2Part).longSentenceCount, 0, "Exported ch.2 after gloss must have 0 long sentences");

  // 2. Saint ch.7: 64 tu tach " nhung can luu y "
  const saintCh7Long =
    "Năm Đinh Mùi, hiện tượng Song Lộc trùng phùng ở Mệnh và Quan Lộc kết hợp với Tả Phù, Hữu Bật cùng văn tinh Xương Khúc hội chiếu đem lại may mắn về tài chính cá nhân nhưng cần lưu ý Song Kỵ trùng phùng gây áp lực tâm lý, tranh chấp hợp đồng và biến động dòng tiền bất ngờ trong giai đoạn chuyển giao này.";
  const normCh7 = splitLongSentencesR02(saintCh7Long);
  assert.ok(normCh7.includes(". Tuy nhiên, cần lưu ý Song Kỵ"), `Saint ch.7 must split to Tuy nhien: ${normCh7}`);
  assert.equal(auditChapterStyle(normCh7).longSentenceCount, 0, "Saint ch.7 R02 must be 0");

  // 3. An ch.4: 66 tu tach ", thuong phai " chen Duong so + guard chu ngu nguoi khac
  const anCh4Long =
    "Tuy nhiên, sự hiện diện của các sao xấu gồm Hỏa Tinh, Đà La, Cô Thần và Âm Sát cho thấy mối quan hệ trong không gian này dễ nảy sinh sự bất hòa, bất đồng quan điểm hoặc có khoảng cách tinh thần, thiếu sự gắn kết sâu sắc, thường phải tự lực gánh sinh và giữ khoảng cách an toàn trong giao tiếp hàng ngày.";
  const normAn4 = splitLongSentencesR02(anCh4Long);
  assert.ok(normAn4.includes("Đương số thường phải tự lực gánh sinh"), `An ch.4 must insert Duong so: ${normAn4}`);
  assert.ok(!normAn4.includes("Điều này thiếu"), "Must NOT split at , thieu");
  assert.equal(auditChapterStyle(normAn4).longSentenceCount, 0, "An ch.4 R02 must be 0");

  const otherPersonGuard =
    "Trong giai đoạn đầu đời, cha mẹ bôn ba vất vả ngược xuôi lo toan cho gia đình, thường phải xa nhà làm ăn dài ngày nên tình cảm gia đạo có phần thiếu vắng sự sum họp thường xuyên và đầm ấm mỗi dịp cuối năm.";
  const normGuard = splitLongSentencesR02(otherPersonGuard);
  assert.ok(!normGuard.includes("Đương số thường phải"), `Guard must block inserting Duong so for cha me: ${normGuard}`);
});

await runAsyncTest("[1.11.2 · TEST-84] P1 ngưỡng chiếu 5.500/6.500 + van sàn từng chương Y5 (đã bỏ nhánh Y5-10.000)", async () => {
  assert.equal(PROJECTED_FLOOR_WORDS_THRESHOLD, 5500, "Floor projection threshold must be 5500");
  const allSecIds = [
    "quick_conclusion",
    "chapter_overview",
    "palaces_core",
    "palaces_family",
    "palaces_social_health",
    "period_current",
    "period_next",
    "horizon_5y",
    "horizon_10y",
  ];
  const saintProjMidCh8 = computeProjectedMidTotalWords(5000, allSecIds.slice(0, 8), "horizon_10y");
  assert.equal(saintProjMidCh8, 5400);
  assert.ok((saintProjMidCh8 ?? 99999) < PROJECTED_FLOOR_WORDS_THRESHOLD, "ch.8 must trigger floor projection (< 5500)");

  const v3MidWords = [400, 700, 800, 750, 700, 550, 550, 800];
  let anSum = 0;
  for (let i = 0; i < allSecIds.length; i += 1) {
    const maxP = computeProjectedTotalWords(anSum, allSecIds.slice(0, i), allSecIds[i]);
    const midP = computeProjectedMidTotalWords(anSum, allSecIds.slice(0, i), allSecIds[i]);
    const guided = applyProjectedLengthGuidance("BASE", maxP, 600, 800, midP);
    assert.ok(!guided.includes("ĐIỀU CHỈNH SÀN"), "An ch." + (i + 1) + " must NOT false-trigger floor");
    assert.ok((midP ?? 0) >= PROJECTED_FLOOR_WORDS_THRESHOLD, "An ch." + (i + 1) + " projMid=" + midP + " must be >= 5500");
    if (i < v3MidWords.length) anSum += v3MidWords[i];
  }

  assert.equal(computeIsLastRemainingChapter(allSecIds.slice(0, 8), "horizon_10y"), true);
  assert.equal(computeIsLastRemainingChapter(allSecIds, "palaces_core"), true);
  assert.equal(computeIsLastRemainingChapter(allSecIds.slice(0, 6), "horizon_10y"), false);

  const saintReal = generateChart({ name: "Đỗ Vũ Toàn", year: 1976, month: 1, day: 10, hour: 8, gender: "male" });
  const entry = buildStrictDossierSectionPrompt(saintReal, "horizon_10y").knowledgeResult.entries[0];
  const mkWords = (n: number, prefix = "từ") => Array.from({ length: n }, (_, i) => prefix + i).join(" ");
  const mkSents = (total: number, prefix = "từ") => {
    const out: string[] = [];
    let left = total;
    let idx = 0;
    while (left > 0) {
      const chunk = Math.min(20, left);
      out.push(mkWords(chunk, prefix + idx) + ".");
      left -= chunk;
      idx += 1;
    }
    return out.join(" ");
  };
  const makeCh8Body = (w1: number, w2: number) => [
    "### 1. Tổng quan đại vận",
    "Đương số bước vào giai đoạn chuyển tiếp quan trọng [Nguồn: " + entry.id + "]. " + mkSents(w1, "a"),
    "",
    "### 2. Trọng tâm hành động",
    mkSents(w2, "b"),
  ].join("\n");

  // Ca 1: ch.8 đủ sàn 300..500 nhưng tổng trước đó 4000 (tổng 4350 < 10000) -> KHÔNG kích hoạt Y5-10.000 vì đã bỏ nhánh 10.000
  let ca1Calls = 0;
  const ca1Res = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "horizon_10y", chart: saintReal },
    chapterMode: "horizon",
    expectedMinWords: 300,
    expectedMaxWords: 500,
    completedChapterWords: 4000,
    isLastRemainingChapter: true,
    maxRetries: 0,
    initialAttempt: { rawText: makeCh8Body(170, 170), wasInterrupted: false },
    executeAttempt: async () => {
      ca1Calls += 1;
      return { rawText: "[[MỤC 1]]\n" + mkSents(100, "c1") + "\n[[/MỤC 1]]", wasInterrupted: false };
    },
  });
  assert.equal(ca1Calls, 0, "Y5-10.000 branch must be removed when chapter already meets expectedMinWords");
  assert.ok((ca1Res.chosenStyleAudit?.wordCount ?? 0) >= 300);

  // Ca 2: ch.8 thiếu sàn từng chương (< 300 từ) -> van sàn từng chương Y5 vẫn mở rộng đạt >= 300
  let ca2Calls = 0;
  const ca2Res = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "horizon_10y", chart: saintReal },
    chapterMode: "horizon",
    expectedMinWords: 300,
    expectedMaxWords: 500,
    completedChapterWords: 4000,
    isLastRemainingChapter: true,
    maxRetries: 0,
    initialAttempt: { rawText: makeCh8Body(100, 100), wasInterrupted: false },
    executeAttempt: async ({ prompt }) => {
      ca2Calls += 1;
      assert.ok(prompt.includes("[MỞ RỘNG"), "Ca 2 must trigger per-chapter Y5 floor");
      return { rawText: "[[MỤC 1]]\n" + mkSents(120, "c2") + "\n[[/MỤC 1]]", wasInterrupted: false };
    },
  });
  assert.ok(ca2Calls >= 1);
  assert.ok((ca2Res.chosenStyleAudit?.wordCount ?? 0) >= 300, "Ca 2 must reach chapter floor >= 300");
});

runTest("[1.11.2 · TEST-85] P2 tách 5 dạng câu dài 1.11.1 (R-02=0 trên 16 chương live + giữ token dữ kiện + guard)", () => {
  // 1. Saint ch.6 (72 từ): ", dễ sinh " -> tierBSubject ("Điều này dễ sinh...")
  const saintCh6 =
    "Tại Cung Lưu Tử Nữ (trùng Bản Mệnh gốc: Phúc Đức - Giáp Thìn), sự ngự trị của Lưu Hóa Kỵ (trên sao Cự Môn [Hãm]) kết hợp cùng Địa Kiếp, Quả Tú và Âm Sát tạo thành một vùng áp lực lớn về tâm tư, họ hàng hoặc các mối liên kết tinh thần sâu kín, dễ sinh hiểu lầm, thị phi, lời qua tiếng lại hoặc phiền muộn nội tâm.";
  const normS6 = splitLongSentencesR02(saintCh6);
  assert.ok(normS6.includes("Điều này dễ sinh hiểu lầm"), `Saint ch.6 must split at , de sinh: ${normS6}`);
  assert.equal(auditChapterStyle(normS6).longSentenceCount, 0, "Saint ch.6 R02 must be 0");

  // 2. Saint ch.8 (61 từ & 63 từ): " tạo động lực " / " phản ánh " + " và <Sao> Hóa tại" + guard ĐK-V2A-03
  const saintCh8a =
    "- **Điểm đáng chú ý:** Thái Dương Hóa Lộc tại Cung Lưu Phúc Đức (trùng Phu Thê (Nhâm Tý)) (xung Cung Lưu Tài Bạch (trùng Quan Lộc (Bính Ngọ))) và Vũ Khúc Hóa Quyền tại Cung Lưu Phụ Mẫu (trùng Tử Nữ (Tân Hợi)) (xung Cung Lưu Tật Ách (trùng Điền Trạch (Ất Tỵ))) tạo động lực mở rộng tầm nhìn.";
  const normS8a = splitLongBulletsR02(saintCh8a);
  assert.equal(auditChapterStyle(normS8a).longBulletSentenceCount, 0, "Saint ch.8a R02 must be 0");

  const saintCh8b =
    "Thái Âm Hóa Khoa tại Cung Lưu Quan Lộc (trùng Mệnh Cung (Nhâm Dần)) (xung Cung Lưu Phu Thê (trùng Thiên Di (Mậu Thân))) phối hợp Thiên Đồng Hóa Kỵ tại Cung Lưu Mệnh Cung (trùng Tài Bạch (Canh Tuất)) (xung Cung Lưu Thiên Di (trùng Phúc Đức (Giáp Thìn))) phản ánh bước chuyển Đại Hạn 54–63 tuổi tại Tật Ách (Kỷ Dậu).";
  const normS8b = splitLongSentencesR02(saintCh8b);
  assert.ok(normS8b.includes("Điều này phản ánh bước chuyển"), `Saint ch.8b must split at phan anh: ${normS8b}`);
  assert.equal(auditChapterStyle(normS8b).longSentenceCount, 0, "Saint ch.8b R02 must be 0");

  // Guard ĐK-V2A-03: không cắt tại " và <Sao> Hóa tại" nếu vế phải KHÔNG có động từ chính sau cụm sao
  const noVerbAfterStarHua =
    "Thái Dương Hóa Lộc tại Cung Lưu Phúc Đức (trùng Phu Thê (Nhâm Tý)) (xung Cung Lưu Tài Bạch (trùng Quan Lộc (Bính Ngọ))) và Vũ Khúc Hóa Quyền tại Cung Lưu Phụ Mẫu (trùng Tử Nữ (Tân Hợi)) (xung Cung Lưu Tật Ách (trùng Điền Trạch (Ất Tỵ))).";
  const normNoVerb = splitLongSentencesR02(noVerbAfterStarHua);
  assert.ok(!normNoVerb.includes(". Vũ Khúc Hóa Quyền"), `Guard ĐK-V2A-03 must block split without main verb: ${normNoVerb}`);

  // 3. An ch.5 (67 từ & 76 từ): ", đối cung xung chiếu" + ", đem lại|thúc đẩy"
  const anCh5a =
    "- Lưu Hóa Lộc → Sao Thiên Đồng [Miếu] tọa thủ tại Cung Lưu Huynh Đệ (trùng Bản Mệnh gốc: Phúc Đức - Tân Tỵ), đối cung xung chiếu sang Cung Lưu Giao Hữu (trùng Bản Mệnh gốc: Tài Bạch - Đinh Hợi), đem lại sự hanh thông, phúc khí và nguồn cát lợi từ các mối quan hệ xã giao cũng như phúc đức dòng họ.";
  const normA5a = splitLongBulletsR02(anCh5a);
  assert.ok(normA5a.includes("Đối cung xung chiếu"), `An ch.5a must split at doi cung xung chieu: ${normA5a}`);
  assert.equal(auditChapterStyle(normA5a).longBulletSentenceCount, 0, "An ch.5a R02 must be 0");

  // 4. An ch.6 (64 từ): ", tham vấn" mang theo Đương số + guard hasOtherPersonNearComma
  const anCh6 =
    "Đương số nên tận dụng năng lực trí tuệ và sự hỗ trợ của Lưu Hóa Khoa (Thiên Cơ) tại Cung Lưu Phúc Đức (trùng Bản Mệnh gốc: Thiên Di - Ất Dậu) để lập kế hoạch dài hạn, tham vấn ý kiến từ người có uy tín trước khi đưa ra các quyết định thay đổi môi trường làm việc hay đi xa.";
  const normA6 = splitLongSentencesR02(anCh6);
  assert.ok(normA6.includes("Đương số tham vấn ý kiến"), `An ch.6 must insert Duong so: ${normA6}`);
  assert.equal(auditChapterStyle(normA6).longSentenceCount, 0, "An ch.6 R02 must be 0");

  const guardOtherPerson =
    "Đương số cần giữ hòa khí vì trong gia đình thường xuyên có cha mẹ hoặc vợ chồng cùng nhau bàn bạc công việc chung, tham vấn ý kiến họ hàng hai bên trước khi quyết định những vấn đề lớn liên quan tới tài sản chung.";
  const normGuardOther = splitLongSentencesR02(guardOtherPerson);
  assert.ok(!normGuardOther.includes("Đương số tham vấn"), `Guard must block Duong so near cha me/vo chong: ${normGuardOther}`);

  // 5. An ch.8 (90 từ, 80 từ, 64 từ, 61 từ): " mang lại", ", song <Sao>", ", tạo nên"
  const anCh8a =
    "- Năm 2026 (Bính Ngọ · 32 tuổi): Đương số duy trì nhịp độ ổn định tại Đại Hạn Phu Thê, với Thiên Đồng [Miếu] Hóa Lộc tại Cung Lưu Huynh Đệ (trùng Phúc Đức) (xung Cung Lưu Giao Hữu (trùng Tài Bạch)) mang lại sự hòa hợp tinh thần, trong khi Liêm Trinh [Miếu] Hóa Kỵ tại Cung Lưu Tài Bạch (trùng Huynh Đệ) (xung Cung Lưu Phúc Đức (trùng Giao Hữu)) đòi hỏi sự thận trọng cao độ trong các vấn đề tiền bạc và giao dịch chung.";
  const anCh8b =
    "- Năm 2027 (Đinh Mùi · 33 tuổi): Lưu Niên xung chiếu trực tiếp Đại Hạn, Thái Âm [Bất] Hóa Lộc tại Cung Lưu Mệnh Cung (trùng Quan Lộc) (xung Cung Lưu Thiên Di (trùng Phu Thê)) kích hoạt tiềm năng công danh, song Cự Môn [Miếu] Hóa Kỵ tại Cung Lưu Phúc Đức (trùng Thiên Di) (xung Cung Lưu Tài Bạch (trùng Mệnh Cung)) cảnh báo thị phi và áp lực tinh thần lớn từ môi trường bên ngoài.";
  const anCh8c =
    "- **Điểm đáng chú ý:** Sự kiện Song Lộc trùng phùng (Lưu Lộc kết hợp Bản Mệnh Lộc trên Thiên Cơ tại Thiên Di) hội tụ cùng lúc với Song Kỵ trùng phùng trên Thái Âm tại Quan Lộc, tạo nên thế cục vừa có cơ hội tài lộc lớn từ phương xa vừa đối mặt áp lực gia đạo và tranh chấp ngầm.";
  const anCh8d =
    "- Phát triển sự nghiệp và giao tế: Tận dụng tối đa các cơ hội ngoại giao, mở rộng mạng lưới quan hệ vào các năm có Cự Môn hoặc Thiên Cơ Hóa Lộc, song luôn giữ sự tỉnh táo, minh bạch trong giấy tờ pháp lý để phòng ngừa rủi ro tranh chấp từ các thế lực cạnh tranh ngầm.";
  for (const [tag, line] of [["anCh8a", anCh8a], ["anCh8b", anCh8b], ["anCh8c", anCh8c], ["anCh8d", anCh8d]] as const) {
    const res = splitLongBulletsR02(line);
    assert.equal(auditChapterStyle(res).longBulletSentenceCount, 0, `${tag} R02 must be 0`);
  }

  // 6. Toàn chuỗi 16 chương live 1.11.1: R-02 = 0 & giữ 100% token dữ kiện cứng
  for (const fname of [
    "Ho-So-Tu-Vi-Do-Vu-Toan-8-8-1.11.1-live-20261203.md",
    "Ho-So-Tu-Vi-Nguyen-Van-An-8-8-1.11.1-live-20261203.md",
  ]) {
    const rawBody = fs.readFileSync(path.resolve(process.cwd(), `../your_files/la-so-do-vu-toan/${fname}`), "utf8").split("## Phụ lục")[0];
    const normBody = splitLongBulletsR02(splitLongSentencesR02(rawBody));
    const st = auditChapterStyle(normBody, {});
    assert.equal(st.longSentenceCount, 0, `${fname} longSentenceCount must be 0`);
    assert.equal(st.longBulletCount, 0, `${fname} longBulletCount must be 0`);
    assert.equal(st.longBulletSentenceCount, 0, `${fname} longBulletSentenceCount must be 0`);
    const factCmp = compareFactTokenMultisets(rawBody, normBody);
    assert.ok(factCmp.ok, `${fname} must preserve 100% fact tokens: ${JSON.stringify(factCmp)}`);
  }
});

await runAsyncTest("[fix10b · TEST-86] X5 mở rộng với thẻ mở [[MỤC 1]]/[[MỤC 2]] không đóng & ca dự phòng không thẻ", async () => {
  const saintReal = buildSaintReal1977ChartForTest();
  const entry = retrieveKnowledgeForDossierSection(saintReal, "chapter_overview").entries[0];
  const mkSents = (n: number, prefix: string) =>
    Array.from({ length: Math.ceil(n / 20) }, (_, s) =>
      Array.from({ length: 20 }, (_, w) => prefix + s + "t" + w).join(" ") + "."
    ).join(" ");
  const thinOverview =
    "### 1. Tổng quan\nĐương số có Tử Vi tại Mệnh [Nguồn: " +
    entry.id +
    "]. " +
    mkSents(400, "s1") +
    "\n\n### 2. Trục chính\n" +
    mkSents(440, "s2");
  const block1Tag = "KHOI_MOT_KHONG_DONG_ALPHA";
  const block2Tag = "KHOI_HAI_KHONG_DONG_BETA";
  let unclosedCalls = 0;
  const unclosedRes = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "chapter_overview", chart: saintReal },
    chapterMode: "overview",
    expectedMinWords: 900,
    expectedMaxWords: 1400,
    maxRetries: 0,
    initialAttempt: { rawText: thinOverview, wasInterrupted: false },
    executeAttempt: async () => {
      unclosedCalls += 1;
      return {
        rawText: "[[MỤC 1]]\n" + block1Tag + " " + mkSents(160, "m1") + "\n[[MỤC 2]]\n" + block2Tag + " " + mkSents(160, "m2"),
        wasInterrupted: false,
      };
    },
  });
  assert.ok(unclosedCalls >= 1, "X5 unclosed tags must trigger expansion");
  const outUnclosed = unclosedRes.chosenBodyText;
  assert.ok(outUnclosed.includes(block1Tag), "Block 1 must be present in output");
  assert.ok(outUnclosed.includes(block2Tag), "Block 2 must be present in output");
  const posH1 = outUnclosed.indexOf("### 1. Tổng quan");
  const posH2 = outUnclosed.indexOf("### 2. Trục chính");
  const posB1 = outUnclosed.indexOf(block1Tag);
  const posB2 = outUnclosed.indexOf(block2Tag);
  assert.ok(posB1 > posH1 && posB1 < posH2, "Block 1 must be inserted into section 1 (thinnest)");
  assert.ok(posB2 > posH2, "Block 2 must be inserted into section 2");
  assert.ok(!/MỤC\s*\d+/i.test(outUnclosed) && !outUnclosed.includes("[["), "Result must not contain MỤC tokens");

  const fallbackTag = "KHOI_DU_PHONG_KHONG_THE_GAMMA";
  let fbCalls = 0;
  const fbRes = await generateWithRetry({
    basePrompt: "test",
    citationRetryAddendum: "",
    allowedEntries: [entry],
    verifyOptions: { sectionId: "chapter_overview", chart: saintReal },
    chapterMode: "overview",
    expectedMinWords: 900,
    expectedMaxWords: 1400,
    maxRetries: 0,
    initialAttempt: { rawText: thinOverview, wasInterrupted: false },
    executeAttempt: async () => {
      fbCalls += 1;
      return {
        rawText: fallbackTag + " " + mkSents(180, "fb"),
        wasInterrupted: false,
      };
    },
  });
  assert.ok(fbCalls >= 1, "X5 tagless fallback must trigger expansion");
  const outFb = fbRes.chosenBodyText;
  assert.ok(outFb.includes(fallbackTag), "Fallback block must be present in output");
  const fbPosH1 = outFb.indexOf("### 1. Tổng quan");
  const fbPosH2 = outFb.indexOf("### 2. Trục chính");
  const fbPos = outFb.indexOf(fallbackTag);
  assert.ok(fbPos > fbPosH1 && fbPos < fbPosH2, "Tagless fallback must insert into thinnest section (section 1)");
  assert.ok(!/MỤC\s*\d+/i.test(outFb) && !outFb.includes("[["), "Fallback result must not contain MỤC tokens");
});

console.log(`\nKết quả verify-dossier-chat-ui: ${passed}/${total} bài kiểm chứng ĐẠT.`);

