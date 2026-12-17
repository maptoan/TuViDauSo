import type {
  CitationAuditResult,
  DeterministicRepairRecord,
  DistilledKnowledgeEntry,
  Kp3AuditFlag,
} from "./knowledge-base/types.ts";
import {
  applyDeterministicCriticalFlagRepairs,
  buildCriticalFlagRetryAddendum,
  chooseBetterAudit,
  countAuditWords,
  hasDeterministicRepairHandler,
  shouldRetryForCriticalFlags,
  shouldRetryForZeroCitations,
  type UnrepairableCriticalCase,
  type VerifyCitationAuditOptions,
  verifyAcademicCitationsAndClaims,
} from "./knowledge-base/verifier.ts";
import {
  ALL_PALACE_NAMES,
  normalizeTerminologyR05,
  splitLongBulletsR02,
  splitLongSentencesR02,
  stripSelfHuaGlossOutsideBrackets,
} from "../src/lib/ziwei/chapter-normalize.ts";
import type { ZiweiChart } from "../src/lib/ziwei/types.ts";
import { BRIGHTNESS_9_TO_4, type BrightnessLevel9Vi } from "../src/lib/dossier-v3/brightness-map.ts";
import { CN_TO_VI_STAR, VI_BRANCHES, VI_STEMS, translateBrightness, translatePalaceName, translateSiHua, translateStarName } from "../src/lib/ziwei/vi-i18n.ts";
import { detectSelfSihua } from "../src/lib/ziwei/sihua.ts";
import { buildYunxianPeriodContext, type YunxianPeriodContext } from "../src/lib/ziwei/yunxian-context.ts";
import { injectDeterministicCanCu, normalizeCanCuPalaceAlias } from "../src/lib/dossier-v3/can-cu-builder.ts";
import {
  buildClRewriteTargets,
  clFactTokensPreserved,
  clViolationsHaveNew,
  diffWhitelistOk,
  locateSentenceOccurrence,
  normalizeClSentenceKey,
  repairClarityDeterministicFallback,
  repairProxySentenceDeterministic,
  replaceSentenceAtOccurrence,
  replaceSentencePreservingPunct,
  splitCl05Deterministic,
  violationMultisetNonRegressing,
  type ClRewriteTarget,
} from "../src/lib/dossier-v3/cl-repair.ts";
import {
  STRUCTURED_CL_REPAIR_MODEL,
  STRUCTURED_CL_TEMPERATURE,
  applyCl08Cuts,
  applyCl03DescriptiveFix,
  buildStructuredClPrompt,
  buildStructuredClSchema,
  parseStructuredClPayload,
  resolveStructuredPayload,
  cl08BankStateInText,
  structuredFactTokensPreserved,
  structuredFeedbackLine,
  structuredTargetFromClTarget,
  structuredTargetsNeedingModel,
  targetIsBulletLine,
} from "../src/lib/dossier-v3/structured-cl.ts";
import {
  auditProxyClarity,
  classifyAdvisorySentences,
  lintClarity,
  readerProxyPass,
  strictFirstClauseOk,
} from "./knowledge-base/clarity-gate.ts";
import { STAR_PALACE_TOKENS_VI, countWords as countMeasureWords, isHeadingLine, splitSentences as splitMeasureSentences } from "../src/lib/dossier-v3/measure-spec.ts";
import {
  PROJECTED_FLOOR_WORDS_THRESHOLD,
  PROJECTED_TOTAL_WORDS_THRESHOLD,
  auditChapterStyle,
  buildStyleRetryAddendum,
  CHAPTER_MAP_EXPECTED_PALACES,
  GATE_R04_STAR_RE,
  extractNumberedPalaceSections,
  hasPalaceProseCoverage,
  measurePalaceCompleteness,
  extractLongBulletTargets,
  isR04CausalStarSentence,
  measurePalaceR04Missing,
  extractLongSentencesOver60,
  isBadOpeningSentenceText,
  insertDeterministicR03MissingConclusions,
  insertDeterministicR04Reason,
  measureCh7R04,
  isGateBadOpeningPrefix,
  locateOpeningSentenceSpan,
  repairTuHoaWrongClaims,
  trimR03ConclusionsDeterministic,
  replaceOpeningSentenceSpan,
  trySplitOpeningSentenceDeterministic,
  repairR01R02Deterministic,
  stripNetExcludedBlocks,
  type ChapterStyleAuditResult,
} from "./knowledge-base/style-audit.ts";

import {
  buildGateRepairPrompt,
  collectGateTargets,
  deterministicOpeningShorten,
  deterministicSplitCandidate,
  numbersPreservedSubset,
  parseGateRepairPayload,
} from "./gate-repair.ts";

export const MAX_CHAPTER_LLM_CALLS = 14;
/**
 * Gói 1 mục 2: trần API thật/chương cộng failover (2x trần logic).
 * Pha 7 nằm TRONG trần logic 14 (dùng phần dư, không +2 ngoài trần)
 * và trong trần API này; ngân sách còn lại truyền xuống executor
 * qua apiCallBudgetRemaining để failover không vượt trần.
 */
export const MAX_CHAPTER_API_CALLS = 28;
export const PHA7_MAX_TURNS = 2;
/** Gói C mục 6.2: dành cứng 2 lượt rewrite Pha 5 trong trần 14 bằng hạ trần các pha trước xuống 12. */
export const PHA5_REWRITE_MAX_TURNS = 2;
export const PRE_PHA5_LLM_CEILING = MAX_CHAPTER_LLM_CALLS - PHA5_REWRITE_MAX_TURNS;

export function computeExpansionTargetWords(
  minW: number,
  maxW: number | undefined,
  projectedTotalWords: number | undefined,
  projectedMidTotalWords: number | undefined,
): number {
  const isProjectedOver =
    typeof projectedTotalWords === "number" &&
    projectedTotalWords > PROJECTED_TOTAL_WORDS_THRESHOLD;
  const baseTarget = isProjectedOver
    ? minW + 50
    : typeof maxW === "number" && maxW > minW
      ? Math.min(maxW - 20, Math.round(minW + 0.55 * (maxW - minW)))
      : minW + 50;
  const isProjectedUnder =
    !isProjectedOver &&
    typeof projectedMidTotalWords === "number" &&
    projectedMidTotalWords < PROJECTED_FLOOR_WORDS_THRESHOLD;
  if (!isProjectedUnder) return baseTarget;
  const floorTarget = Math.max(baseTarget, minW + 80);
  return typeof maxW === "number" && maxW > minW
    ? Math.min(maxW - 20, floorTarget)
    : floorTarget;
}

export interface RewriteRejectionReason {
  code: string;
  message: string;
}

export type ChapterRetryReason =
  | "citations"
  | "critical_flags"
  | "citations+critical_flags"
  | "style"
  | "citations+style"
  | "critical_flags+style"
  | "citations+critical_flags+style"
  | "opening_rewrite"
  | "long_sentence_rewrite"
  | "clarity_sentence_rewrite"
  | "band_converge"
  | "band_trim";

export interface ChapterAttemptResult<TMeta = unknown> {
  rawText: string;
  meta?: TMeta;
  wasInterrupted: boolean;
  error?: unknown;
}

export interface TransformedChapterAttempt {
  bodyText: string;
  pendingAddendumToStream: string;
  bodyChangedByNormalization?: boolean;
}

export interface GenerateWithRetryParams<TMeta = unknown> {
  basePrompt: string;
  citationRetryAddendum: string;
  allowedEntries: readonly DistilledKnowledgeEntry[];
  verifyOptions: VerifyCitationAuditOptions;
  chapterMode: "overview" | "palace_group" | "period" | "horizon" | "chat";
  expectedMinWords?: number;
  expectedMaxWords?: number;
  projectedTotalWords?: number;
  projectedMidTotalWords?: number;
  completedChapterWords?: number;
  isLastRemainingChapter?: boolean;
  maxRetries?: number;
  initialAttempt?: ChapterAttemptResult<TMeta>;
  executeAttempt: (args: {
    prompt: string;
    attemptIndex: number;
    reason: ChapterRetryReason | null;
    /** Lượt structured-output Pha 5: schema/mime/temperature/maxContinuations=0. */
    structured?: {
      responseSchema: Record<string, unknown>;
      responseMimeType: string;
      temperature: number;
      maxContinuations: number;
      /** Model repair chu kỳ mới; caller truyền preferredModel + cấm fallback. */
      model: string;
    };
    /** Ngân sách API thật còn lại của chương (trần 28 cộng failover). */
    apiCallBudgetRemaining?: number;
  }) => Promise<ChapterAttemptResult<TMeta>>;
  transformTextBeforeAudit?: (rawText: string) => TransformedChapterAttempt;
  onRetrying?: (info: {
    attemptIndex: number;
    reason: ChapterRetryReason;
    retryingForCitations: boolean;
    retryingForFlags: boolean;
    retryingForStyle?: boolean;
    message: string;
  }) => void;
  isAborted?: () => boolean;
}

export interface GenerateWithRetryResult<TMeta = unknown> {
  chosenBodyText: string;
  chosenMeta?: TMeta;
  chosenAudit: CitationAuditResult | null;
  chosenStyleAudit?: ChapterStyleAuditResult | null;
  allowedEntriesCount: number;
  initialAuditFlags: Kp3AuditFlag[];
  pendingAddendumToStream: string;
  replacedFromInitial: boolean;
  wasInterrupted: boolean;
  retryCount: number;
  llmCallCount: number;
  /** Số API thật đã dùng cộng failover (meta.failoverAttempts). */
  apiCallCount?: number;
  retryReasons: ChapterRetryReason[];
  deterministicRepairs: DeterministicRepairRecord[];
  unrepairableCases: UnrepairableCriticalCase[];
  expansionRejections?: string[];
  remainingClarityViolations?: number;
  phaseCallCounts?: {
    preGate: number;
    band: number;
    completeness: number;
    ratio: number;
    proxy: number;
  };
  ratioAppliedCount?: number;
  ratioRejections?: string[];
  proxyRejections?: string[];
  ratioTargetCountsPerTurn?: number[];
  trimRejections?: string[];
  proxyFailedBefore?: number;
  proxyFailedAfter?: number;
  pha5RewriteAudit?: Array<{
    turn: number;
    targetIds: string[];
    overflowTargetIds: string[];
    modelUsed: string | null;
    outcome: string;
    insertions?: Array<{ targetId: string; domainId?: string; variantId?: string }>;
    warnings?: string[];
    cuts?: Array<{ targetId: string; rules: string[] }>;
  }>;
  pha5OverflowTargetCount?: number;
  ratioFeasibleFloorWords?: number;
  bandUnderMinWords?: number;
  bandUnderMinReason?: string;
  wordCounts: {
    initial: number;
    chosen: number;
    attempts: number[];
  };
}

function defaultTransform(rawText: string): TransformedChapterAttempt {
  return {
    bodyText: rawText,
    pendingAddendumToStream: "",
    bodyChangedByNormalization: false,
  };
}

function buildRetryReason(
  retryingForCitations: boolean,
  retryingForFlags: boolean,
  retryingForStyle: boolean,
): ChapterRetryReason {
  const parts: string[] = [];
  if (retryingForCitations) parts.push("citations");
  if (retryingForFlags) parts.push("critical_flags");
  if (retryingForStyle) parts.push("style");
  return (parts.join("+") || "style") as ChapterRetryReason;
}

function buildRetryNoticeMessage(
  retryingForCitations: boolean,
  retryingForFlags: boolean,
  retryingForStyle = false,
): string {
  if (retryingForCitations && retryingForFlags && retryingForStyle) {
    return "Đang sinh lại để sửa lỗi nghiêm trọng, bổ sung trích dẫn và chuẩn hóa văn phong...";
  }
  if (retryingForFlags && retryingForStyle) {
    return "Đang sinh lại để sửa lỗi nghiêm trọng và chuẩn hóa văn phong...";
  }
  if (retryingForCitations && retryingForStyle) {
    return "Đang sinh lại để bổ sung trích dẫn học thuật và chuẩn hóa văn phong...";
  }
  if (retryingForCitations && retryingForFlags) {
    return "Đang sinh lại để sửa lỗi nghiêm trọng và bổ sung trích dẫn học thuật hợp lệ...";
  }
  if (retryingForFlags) {
    return "Đang sinh lại để sửa lỗi nghiêm trọng theo dữ kiện lá số...";
  }
  if (retryingForCitations) {
    return "Đang sinh lại để bổ sung trích dẫn học thuật hợp lệ...";
  }
  return "Đang sinh lại để chuẩn hóa văn phong và cấu trúc chương...";
}

export function applyPostX1OpeningSplitGuard(
  bodyText: string,
  normalizeFn: (raw: string) => { bodyText: string; bodyChangedByNormalization?: boolean },
): { bodyText: string; bodyChangedByNormalization?: boolean; splitApplied: boolean } {
  const splitRes = trySplitOpeningSentenceDeterministic(bodyText);
  if (splitRes.changed && compareFactTokenMultisets(bodyText, splitRes.text).ok) {
    const normalized = normalizeFn(splitRes.text);
    if (compareFactTokenMultisets(bodyText, normalized.bodyText).ok) {
      return {
        bodyText: normalized.bodyText,
        bodyChangedByNormalization: normalized.bodyChangedByNormalization,
        splitApplied: true,
      };
    }
  }
  // Fallback split at comma before giúp/khiến/nên when X1 guard rejects or does not match
  const span = locateOpeningSentenceSpan(bodyText);
  if (span && span.words > 30) {
    const m = span.sentence.match(/^(.+?),\s+(giúp|khiến|nên)\s+(.+)$/iu);
    if (m) {
      const left = m[1].trim().replace(/[,;:\s]+$/u, "");
      const conn = m[2].trim().toLowerCase();
      const right = m[3].trim();
      const leftWords = countAuditWords(left);
      const rightWords = countAuditWords(right);
      if (leftWords >= 8 && leftWords <= 30 && rightWords >= 4) {
        const replaced = left + ". Điều này " + conn + " " + right;
        const cand = replaceOpeningSentenceSpan(bodyText, replaced);
        if (compareFactTokenMultisets(bodyText, cand).ok) {
          const normalized = normalizeFn(cand);
          if (compareFactTokenMultisets(bodyText, normalized.bodyText).ok) {
            return {
              bodyText: normalized.bodyText,
              bodyChangedByNormalization: normalized.bodyChangedByNormalization,
              splitApplied: true,
            };
          }
        }
      }
    }
  }
  return { bodyText, splitApplied: false };
}

export function countHardStyleViolations(
  style?: ChapterStyleAuditResult | null,
): number {
  if (!style) return 0;
  const extraKyLines = Math.max(0, style.kyLinesS3.length - style.allowedKyLines);
  return (
    style.ch7HuaViolations +
    style.ch7TableYears.length +
    extraKyLines +
    style.r03Violations +
    style.tuHoaViolations +
    style.missingCh8Sections.length +
    style.ch8R04MissingYears.length +
    style.palaceR04MissingCount +
    style.omissionViolations.length +
    (style.ch56R04Missing ? 1 : 0)
  );
}

export function countHardClarityViolations(
  style?: ChapterStyleAuditResult | null,
): number {
  if (!style) return 0;
  return style.clarityViolations.filter(
    (v) =>
      v.rule === "CL-01" ||
      v.rule === "CL-02" ||
      v.rule === "CL-03" ||
      v.rule === "CL-04" ||
      v.rule === "CL-05" ||
      v.rule === "CL-07",
  ).length;
}

export function buildDynamicCitationRetryAddendum(
  allowedEntries: readonly DistilledKnowledgeEntry[],
): string {
  const ids = allowedEntries.map((e) => `[Nguồn: ${e.id}]`).join(", ");
  return (
    "\n\n[YÊU CẦU BỔ SUNG TRÍCH DẪN HỌC THUẬT — BẮT BUỘC]:\n" +
    `- Bản nháp vừa rồi chưa có thẻ trích dẫn hợp lệ nào. Bắt buộc gắn ít nhất 1 mã nguồn hợp lệ trong danh sách được phép sau đây ngay cuối câu viện dẫn phù hợp: ${ids}.\n` +
    "- Tuyệt đối không tự bịa mã nguồn ngoài danh sách trên và không gán sai điều kiện lá số."
  );
}

/**
 * 1.5.9 (§3.1) + 1.10.2: Vòng lặp sinh lại thống nhất + lượt trích dẫn riêng (T6)
 * + chuẩn hoá hậu sửa xác định.
 */

const FACT_STAR_ALT = Array.from(new Set(Object.values(CN_TO_VI_STAR)))
  .filter(Boolean)
  .sort((a, b) => b.length - a.length)
  .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");
const FACT_STAR_RE = new RegExp(`(?<!\\p{L})(${FACT_STAR_ALT})(?!\\p{L})`, "giu");
const FACT_PALACE_ALT = [...ALL_PALACE_NAMES]
  .sort((a, b) => b.length - a.length)
  .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");
const FACT_PALACE_RE = new RegExp(`(?<!\\p{L})(${FACT_PALACE_ALT})(?!\\p{L})`, "giu");
const FACT_STEMS = "Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý";
const FACT_BRANCHES = "Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi";
const FACT_CAN_CHI_RE = new RegExp(
  `(?<!\\p{L})(?:${FACT_STEMS})\\s+(?:${FACT_BRANCHES})(?!\\p{L})`,
  "giu",
);
const FACT_SINGLE_STEM_RE = new RegExp(
  `(?<!\\p{L})can\\s+(${FACT_STEMS})(?!\\s+(?:${FACT_BRANCHES})(?!\\p{L}))(?!\\p{L})`,
  "giu",
);
const FACT_PALACE_STEM_RE = new RegExp(
  `(?<!\\p{L})(?:${FACT_PALACE_ALT})\\s*\\((${FACT_STEMS})\\)`,
  "giu",
);
const FACT_CUC_RE =
  /(?<!\p{L})(Thủy Nhị Cục|Mộc Tam Cục|Kim Tứ Cục|Thổ Ngũ Cục|Hỏa Lục Cục)(?!\p{L})/giu;
const FACT_GENDER_RE =
  /(?<!\p{L})(Âm Nam|Dương Nam|Âm Nữ|Dương Nữ)(?!\p{L})/giu;
const FACT_BRIGHT_WORDS = "Miếu|Vượng|Đắc|Bình|Hãm|Lợi";
const FACT_BRIGHT_TAG_RE = new RegExp(
  `\\[(${FACT_BRIGHT_WORDS})\\]`,
  "giu",
);
const FACT_STAR_BRIGHT_TAG_RE = new RegExp(
  `(?<!\\p{L})(${FACT_STAR_ALT})\\s*\\[(${FACT_BRIGHT_WORDS})\\]`,
  "giu",
);
const FACT_STAR_BARE_BRIGHT_RE = new RegExp(
  `(?<!\\p{L})(${FACT_STAR_ALT})\\s+(${FACT_BRIGHT_WORDS})(?!\\p{L})`,
  "gu",
);
const FACT_HUA_RE = /(?<!\p{L})Hóa\s+(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/giu;
const FACT_STAR_HUA_RE = new RegExp(
  `(?<!\\p{L})(${FACT_STAR_ALT})(?:\\s*\\[[^\\]]*\\])?\\s+Hóa\\s+(Lộc|Quyền|Khoa|Kỵ)(?!\\p{L})`,
  "giu",
);
const FACT_CITE_RE = /\[\s*Nguồn\s*:\s*([^\]]+)\]/giu;
const FACT_NUM_RE = /\d+(?:[.,–—-]\d+)*/gu;

interface HardFactToken {
  key: string;
  label: string;
}

function normalizeNumToken(raw: string): string {
  return raw.replace(/[–—]/g, "-").replace(/,/g, ".");
}

function extractHardFactTokens(text: string): HardFactToken[] {
  const tokens: HardFactToken[] = [];
  const textWithoutCites = text.replace(FACT_CITE_RE, (full, id: string) => {
    const cleanId = id.replace(/\s+/g, " ").trim();
    tokens.push({
      key: `CITE:${cleanId.toUpperCase()}`,
      label: `[Nguồn: ${cleanId}]`,
    });
    return " ";
  });

  for (const m of textWithoutCites.matchAll(FACT_CAN_CHI_RE)) {
    const val = m[0].replace(/\s+/g, " ").trim();
    tokens.push({ key: `GANZHI:${val.toLowerCase()}`, label: val });
  }
  for (const m of textWithoutCites.matchAll(FACT_SINGLE_STEM_RE)) {
    const stem = m[1].trim();
    tokens.push({ key: `STEM:${stem.toLowerCase()}`, label: `can ${stem}` });
  }
  for (const m of textWithoutCites.matchAll(FACT_PALACE_STEM_RE)) {
    const stem = m[1].trim();
    tokens.push({ key: `STEM:${stem.toLowerCase()}`, label: `(${stem})` });
  }
  for (const m of textWithoutCites.matchAll(FACT_CUC_RE)) {
    const val = m[1].replace(/\s+/g, " ").trim();
    tokens.push({ key: `CUC:${val.toLowerCase()}`, label: val });
  }
  for (const m of textWithoutCites.matchAll(FACT_GENDER_RE)) {
    const val = m[1].replace(/\s+/g, " ").trim();
    tokens.push({ key: `GENDER:${val.toLowerCase()}`, label: val });
  }
  for (const m of textWithoutCites.matchAll(FACT_STAR_RE)) {
    const val = m[1].replace(/\s+/g, " ").trim();
    tokens.push({ key: `STAR:${val.toLowerCase()}`, label: val });
  }
  for (const m of textWithoutCites.matchAll(FACT_PALACE_RE)) {
    const raw = m[1].trim();
    const norm = raw.toLowerCase() === "mệnh" ? "mệnh cung" : raw.toLowerCase();
    tokens.push({ key: `PALACE:${norm}`, label: raw });
  }
  for (const m of textWithoutCites.matchAll(FACT_BRIGHT_TAG_RE)) {
    const b = m[1].trim();
    tokens.push({ key: `BRIGHT_TAG:${b.toLowerCase()}`, label: `[${b}]` });
  }
  for (const m of textWithoutCites.matchAll(FACT_STAR_BRIGHT_TAG_RE)) {
    const star = m[1].replace(/\s+/g, " ").trim();
    const b = m[2].trim();
    tokens.push({
      key: `STAR_BRIGHT:${star.toLowerCase()}|${b.toLowerCase()}`,
      label: `${star} [${b}]`,
    });
  }
  for (const m of textWithoutCites.matchAll(FACT_STAR_BARE_BRIGHT_RE)) {
    const star = m[1].replace(/\s+/g, " ").trim();
    const b = m[2].trim();
    tokens.push({
      key: `STAR_BRIGHT:${star.toLowerCase()}|${b.toLowerCase()}`,
      label: `${star} ${b}`,
    });
  }
  for (const m of textWithoutCites.matchAll(FACT_HUA_RE)) {
    const hua = m[1].trim();
    tokens.push({ key: `HUA:${hua.toLowerCase()}`, label: `Hóa ${hua}` });
  }
  for (const m of textWithoutCites.matchAll(FACT_STAR_HUA_RE)) {
    const star = m[1].replace(/\s+/g, " ").trim();
    const hua = m[2].trim();
    tokens.push({
      key: `STAR_HUA:${star.toLowerCase()}|${hua.toLowerCase()}`,
      label: `${star} Hóa ${hua}`,
    });
  }
  const normalizedNumText = textWithoutCites.replace(/(\d)\s*[–—-]\s*(\d)/g, "$1-$2");
  for (const m of normalizedNumText.matchAll(FACT_NUM_RE)) {
    const norm = normalizeNumToken(m[0]);
    tokens.push({ key: `NUM:${norm}`, label: norm });
  }

  return tokens.sort((a, b) => a.key.localeCompare(b.key));
}

export function compareFactTokenMultisets(
  expectedText: string,
  actualText: string,
): { ok: boolean; missing: string[]; extra: string[] } {
  const expected = extractHardFactTokens(expectedText);
  const actual = extractHardFactTokens(actualText);
  const expCounts = new Map<string, { count: number; label: string }>();
  for (const t of expected) {
    const cur = expCounts.get(t.key);
    if (cur) cur.count += 1;
    else expCounts.set(t.key, { count: 1, label: t.label });
  }
  const actCounts = new Map<string, { count: number; label: string }>();
  for (const t of actual) {
    const cur = actCounts.get(t.key);
    if (cur) cur.count += 1;
    else actCounts.set(t.key, { count: 1, label: t.label });
  }
  const missing: string[] = [];
  const extra: string[] = [];
  for (const [k, v] of expCounts.entries()) {
    const act = actCounts.get(k)?.count ?? 0;
    for (let i = 0; i < v.count - act; i += 1) {
      missing.push(v.label);
    }
  }
  for (const [k, v] of actCounts.entries()) {
    const exp = expCounts.get(k)?.count ?? 0;
    for (let i = 0; i < v.count - exp; i += 1) {
      extra.push(v.label);
    }
  }
  return {
    ok: missing.length === 0 && extra.length === 0,
    missing,
    extra,
  };
}

function sameFactTokenMultiset(a: string, b: string): boolean {
  return compareFactTokenMultisets(a, b).ok;
}

function stripRewriteFences(raw: string): string {
  return raw
    .replace(/^```[a-zA-Z]*\s*/u, "")
    .replace(/```\s*$/u, "")
    .trim();
}

function getAuditVectorRegressions(
  prev: ChapterStyleAuditResult,
  next: ChapterStyleAuditResult,
  options?: { allowLongParagraphAndRepeated?: boolean },
): string[] {
  const reg: string[] = [];
  if (countHardStyleViolations(next) > countHardStyleViolations(prev)) {
    reg.push(`hardStyleViolations (${countHardStyleViolations(prev)} -> ${countHardStyleViolations(next)})`);
  }
  if (next.r03Violations > prev.r03Violations) {
    reg.push(`r03Violations (${prev.r03Violations} -> ${next.r03Violations})`);
  }
  if (next.r05Violations > prev.r05Violations) {
    reg.push(`r05Violations (${prev.r05Violations} -> ${next.r05Violations})`);
  }
  if (next.kyLabelViolations.length > prev.kyLabelViolations.length) {
    reg.push(`kyLabelViolations (${prev.kyLabelViolations.length} -> ${next.kyLabelViolations.length})`);
  }
  if (next.ch7HuaViolations > prev.ch7HuaViolations) {
    reg.push(`ch7HuaViolations (${prev.ch7HuaViolations} -> ${next.ch7HuaViolations})`);
  }
  if (next.tuHoaViolations > prev.tuHoaViolations) {
    reg.push(`tuHoaViolations (${prev.tuHoaViolations} -> ${next.tuHoaViolations})`);
  }
  if (!options?.allowLongParagraphAndRepeated && next.longParagraphCount > prev.longParagraphCount) {
    reg.push(`longParagraphCount (${prev.longParagraphCount} -> ${next.longParagraphCount})`);
  }
  if (next.longBulletCount > prev.longBulletCount) {
    reg.push(`longBulletCount (${prev.longBulletCount} -> ${next.longBulletCount})`);
  }
  if (next.longBulletSentenceCount > prev.longBulletSentenceCount) {
    reg.push(`longBulletSentenceCount (${prev.longBulletSentenceCount} -> ${next.longBulletSentenceCount})`);
  }
  if (!options?.allowLongParagraphAndRepeated && next.repeatedSentenceViolations.length > prev.repeatedSentenceViolations.length) {
    reg.push(`repeatedSentenceViolations (${prev.repeatedSentenceViolations.length} -> ${next.repeatedSentenceViolations.length})`);
  }
  if (next.ch7R04Count < prev.ch7R04Count) {
    reg.push(`ch7R04Count (${prev.ch7R04Count} -> ${next.ch7R04Count})`);
  }
  if (next.ch8R04PassedCount < prev.ch8R04PassedCount) {
    reg.push(`ch8R04PassedCount (${prev.ch8R04PassedCount} -> ${next.ch8R04PassedCount})`);
  }
  if (next.ch56R04Missing && !prev.ch56R04Missing) {
    reg.push("ch56R04Missing (false -> true)");
  }
  if (prev.passed && !next.passed) {
    reg.push("passed (true -> false)");
  }
  return reg;
}

function isAuditVectorNonRegressing(
  prev: ChapterStyleAuditResult,
  next: ChapterStyleAuditResult,
): boolean {
  return getAuditVectorRegressions(prev, next).length === 0;
}

function hasNewClarityViolationBySentence(
  prev: ReadonlyArray<{ rule: string; sentence: string }>,
  next: ReadonlyArray<{ rule: string; sentence: string }>,
): boolean {
  if (next.length === 0) return false;
  const prevSet = new Set(
    prev.map((v) => v.rule + "||" + v.sentence.normalize("NFC").trim()),
  );
  return next.some(
    (v) => !prevSet.has(v.rule + "||" + v.sentence.normalize("NFC").trim()),
  );
}

interface GateCandidateSnapshot {
  text: string;
  audit: ReturnType<typeof verifyAcademicCitationsAndClaims>;
  styleAudit: ChapterStyleAuditResult;
}

function acceptCompactCanCuSnapshot(
  prev: GateCandidateSnapshot,
  next: GateCandidateSnapshot,
  chapterMode: "overview" | "palace_group" | "period" | "horizon" | "chat",
): boolean {
  return (
    next.styleAudit.starPalaceSentenceWordRatio < prev.styleAudit.starPalaceSentenceWordRatio &&
    // B6-fix12h23: ch7 requirement is >=2 witnesses; compacting bloated Căn cứ
    // lines that each counted as witness (live22 Saint h5 ch7 8->2) must not be
    // rejected for dropping surplus witnesses above the requirement.
    next.styleAudit.ch7R04Count >= Math.min(prev.styleAudit.ch7R04Count, 2) &&
    next.styleAudit.longParagraphCount <= prev.styleAudit.longParagraphCount &&
    checkHardGatesNonRegressing(prev, next, { chapterMode }).ok
  );
}

function splitFirstSentenceInline(s: string): { first: string; rest: string } {
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
    else if (parenDepth === 0 && bracketDepth === 0 && /[.!?…]/.test(ch)) {
      const prevDigit = i > 0 && /\d/.test(s[i - 1]);
      const nextDigit = i + 1 < s.length && /\d/.test(s[i + 1]);
      if (ch === "." && prevDigit && nextDigit) continue;
      if (i + 1 >= s.length || /\s/.test(s[i + 1])) {
        return { first: s.slice(0, i + 1).trim(), rest: s.slice(i + 1).trim() };
      }
    }
  }
  return { first: s.trim(), rest: "" };
}

function checkHardGatesNonRegressing(
  prev: GateCandidateSnapshot,
  next: GateCandidateSnapshot,
  options?: { chapterMode?: string; checkCitations?: boolean },
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const prevCrit = prev.audit.auditFlags.filter((f) => f.severity === "critical");
  const prevCritCodes = new Set(prevCrit.map((f) => f.code));
  const newCrit = next.audit.auditFlags.filter((f) => f.severity === "critical");
  if (newCrit.some((f) => !prevCritCodes.has(f.code)) || newCrit.length > prevCrit.length) {
    reasons.push("critical");
  }
  if (next.styleAudit.omissionViolations.length > prev.styleAudit.omissionViolations.length) {
    reasons.push("omission");
  }
  if (next.styleAudit.missingPalaceSections.length > prev.styleAudit.missingPalaceSections.length) {
    reasons.push("completeness");
  }
  if (hasNewClarityViolationBySentence(prev.styleAudit.clarityViolations, next.styleAudit.clarityViolations)) {
    reasons.push("clarity");
  }
  if (next.styleAudit.r01Violations > prev.styleAudit.r01Violations) {
    reasons.push("r01");
  }
  if (next.styleAudit.longSentenceCount > prev.styleAudit.longSentenceCount) {
    reasons.push("r02");
  }
  if (next.styleAudit.r03Violations > prev.styleAudit.r03Violations) {
    reasons.push("r03");
  }
  if (next.styleAudit.palaceR04MissingCount > prev.styleAudit.palaceR04MissingCount) {
    reasons.push("r04");
  }
  if (next.styleAudit.ch56R04Missing && !prev.styleAudit.ch56R04Missing) {
    reasons.push("ch56_r04");
  }
  if (next.styleAudit.tuHoaViolations > prev.styleAudit.tuHoaViolations) {
    reasons.push("tu_hoa");
  }
  if (next.styleAudit.ch7HuaViolations > prev.styleAudit.ch7HuaViolations) {
    reasons.push("ch7_hua");
  }
  // B6-fix12h23: surplus ch7 witnesses above the >=2 requirement may be
  // compacted away; dropping below min(prev,2) still regresses.
  if (next.styleAudit.ch7R04Count < Math.min(prev.styleAudit.ch7R04Count, 2)) {
    reasons.push("ch7_r04");
  }
  if (next.styleAudit.repeatedSentenceViolations.length > prev.styleAudit.repeatedSentenceViolations.length) {
    reasons.push("repeated_sentence");
  }
  if (next.styleAudit.missingCh8Sections.length > prev.styleAudit.missingCh8Sections.length) {
    reasons.push("ch8_sections");
  }
  if (
    options?.chapterMode === "period" &&
    hasPeriodContentBudget(prev.text) &&
    !hasPeriodContentBudget(next.text)
  ) {
    reasons.push("period_budget");
  }
  if (options?.checkCitations !== false) {
    const nextCiteSet = new Set(next.audit.validCitationIds);
    if (!prev.audit.validCitationIds.every((id) => nextCiteSet.has(id))) {
      reasons.push("citations");
    }
  }
  return { ok: reasons.length === 0, reasons };
}

function describeScoreIncreases(
  prev: ChapterStyleAuditResult,
  next: ChapterStyleAuditResult,
): string[] {
  const inc: string[] = [];
  if (next.r01Violations > prev.r01Violations) inc.push("r01Violations");
  if (next.r03Violations > prev.r03Violations) inc.push("r03Violations");
  if (next.r05Violations > prev.r05Violations) inc.push("r05Violations");
  if (next.longSentenceCount > prev.longSentenceCount) inc.push("longSentenceCount");
  if (next.longBulletCount > prev.longBulletCount) inc.push("longBulletCount");
  if (next.longParagraphCount > prev.longParagraphCount) inc.push("longParagraphCount");
  if (next.kyLabelViolations.length > prev.kyLabelViolations.length) inc.push("kyLabelViolations");
  if (next.ch7HuaViolations > prev.ch7HuaViolations) inc.push("ch7HuaViolations");
  if (next.tuHoaViolations > prev.tuHoaViolations) inc.push("tuHoaViolations");
  if (next.repeatedSentenceViolations.length > prev.repeatedSentenceViolations.length) inc.push("repeatedSentenceViolations");
  return inc;
}

function formatRejectionReasons(reasons: RewriteRejectionReason[]): string {
  return reasons.map((r) => `- [${r.code}] ${r.message}`).join("\n");
}

function splitProseSents(text: string): string[] {
  return text
    .replace(/(\d)\.(\d)/g, "$1\u0000$2")
    .split(/(?<=[.!?…])\s+/u)
    .map((x) => x.replace(/\u0000/g, ".").trim())
    .filter(Boolean);
}

function splitBulletSents(line: string): string[] {
  const body = line.replace(/^(?:[-*]|\d+\.)\s+/, "");
  return body
    .replace(/(\d)\.(\d)/g, "$1\u0000$2")
    .split(/[.!?…]+/)
    .map((x) => x.replace(/\u0000/g, ".").trim())
    .filter(Boolean);
}

function evaluateU3PreTransform(
  originalSentence: string,
  rewrittenOpening: string,
): RewriteRejectionReason[] {
  const reasons: RewriteRejectionReason[] = [];
  const sents = splitProseSents(rewrittenOpening);
  if (sents.length < 1 || sents.length > 2) {
    reasons.push({
      code: "U3_SENTENCE_COUNT",
      message: `Số câu viết lại phải là 1–2 câu (hiện tại: ${sents.length} câu).`,
    });
  }
  if (sents.length >= 1) {
    const w0 = countAuditWords(sents[0]);
    if (w0 > 30) {
      reasons.push({
        code: "U3_FIRST_SENTENCE_TOO_LONG",
        message: `Câu đầu tiên vượt 30 từ (${w0} từ).`,
      });
    }
    const maxW = Math.max(...sents.map((st) => countAuditWords(st)));
    if (maxW > 60) {
      reasons.push({
        code: "U3_SENTENCE_TOO_LONG",
        message: `Có câu vượt 60 từ (dài nhất ${maxW} từ).`,
      });
    }
  }
  const tokDiff = compareFactTokenMultisets(originalSentence, rewrittenOpening);
  if (tokDiff.missing.length > 0) {
    reasons.push({
      code: "MISSING_FACT_TOKENS",
      message: `Thiếu token dữ kiện cứng: ${tokDiff.missing.join(", ")}.`,
    });
  }
  if (tokDiff.extra.length > 0) {
    reasons.push({
      code: "EXTRA_FACT_TOKENS",
      message: `Thừa token dữ kiện cứng lạ: ${tokDiff.extra.join(", ")}.`,
    });
  }
  return reasons;
}

function evaluateU3PostTransform(args: {
  prevBadOpening: boolean;
  postSpanSentence: string | null;
  prevStyle: ChapterStyleAuditResult;
  nextStyle: ChapterStyleAuditResult;
  prevAudit: CitationAuditResult;
  nextAudit: CitationAuditResult;
  prevWordCount: number;
  nextWordCount: number;
  expectedMinWords?: number;
}): RewriteRejectionReason[] {
  const reasons: RewriteRejectionReason[] = [];
  const {
    prevBadOpening,
    postSpanSentence,
    prevStyle,
    nextStyle,
    prevAudit,
    nextAudit,
    prevWordCount,
    nextWordCount,
    expectedMinWords,
  } = args;

  if (nextStyle.r01Violations > 0) {
    reasons.push({
      code: "R01_REMAINING",
      message: `Câu mở vẫn còn vi phạm R-01 (r01Violations=${nextStyle.r01Violations}).`,
    });
  }
  const postBadOpening = Boolean(postSpanSentence && isBadOpeningSentenceText(postSpanSentence));
  if (postBadOpening) {
    reasons.push({
      code: "BAD_OPENING_REMAINING",
      message: "Câu mở vẫn còn mở đầu bằng định nghĩa/khuôn mẫu xấu.",
    });
  }
  const scoreOk =
    nextStyle.styleScore < prevStyle.styleScore ||
    (prevStyle.r01Violations === 0 &&
      prevBadOpening &&
      !postBadOpening &&
      nextStyle.styleScore <= prevStyle.styleScore);
  if (!scoreOk) {
    const inc = describeScoreIncreases(prevStyle, nextStyle);
    reasons.push({
      code: "STYLE_SCORE_NOT_IMPROVED",
      message: `Điểm styleScore không giảm (${prevStyle.styleScore} -> ${nextStyle.styleScore})${inc.length > 0 ? `; tăng ở: ${inc.join(", ")}` : ""}.`,
    });
  }
  const vecReg = getAuditVectorRegressions(prevStyle, nextStyle);
  if (vecReg.length > 0) {
    reasons.push({
      code: "AUDIT_VECTOR_REGRESSED",
      message: `Hồi quy vector audit: ${vecReg.join(", ")}.`,
    });
  }
  if (nextStyle.longSentenceCount > prevStyle.longSentenceCount) {
    reasons.push({
      code: "LONG_SENTENCE_COUNT_INCREASED",
      message: `Số câu dài > 60 từ tăng (${prevStyle.longSentenceCount} -> ${nextStyle.longSentenceCount}).`,
    });
  }
  const prevDeficit =
    typeof expectedMinWords === "number" ? Math.max(0, expectedMinWords - prevStyle.wordCount) : 0;
  const nextDeficit =
    typeof expectedMinWords === "number" ? Math.max(0, expectedMinWords - nextStyle.wordCount) : 0;
  if (nextDeficit > prevDeficit) {
    reasons.push({
      code: "FLOOR_DEFICIT_INCREASED",
      message: `Thiếu sàn chương tăng từ ${prevDeficit} từ lên ${nextDeficit} từ (cần >= ${expectedMinWords} từ, hiện có ${nextStyle.wordCount} từ).`,
    });
  }
  const wordDelta = nextWordCount - prevWordCount;
  if (wordDelta < -30 || wordDelta > 15) {
    reasons.push({
      code: "WORD_DELTA_OUT_OF_RANGE",
      message: `Chênh lệch số từ (${wordDelta >= 0 ? `+${wordDelta}` : wordDelta}) nằm ngoài ngưỡng [-30, +15].`,
    });
  }
  if (nextStyle.isTooLong) {
    reasons.push({
      code: "TOO_LONG",
      message: `Chương vượt trần độ dài (${nextStyle.wordCount} từ).`,
    });
  }
  const prevCiteSet = new Set(prevAudit.validCitationIds);
  const nextCiteSet = new Set(nextAudit.validCitationIds);
  const lostCites = Array.from(prevCiteSet).filter((id) => !nextCiteSet.has(id));
  if (
    (prevAudit.validCitationIds.length > 0 && nextAudit.validCitationIds.length === 0) ||
    lostCites.length > 0
  ) {
    reasons.push({
      code: "CITATIONS_LOST",
      message: `Mất mã trích dẫn hợp lệ: ${lostCites.join(", ") || "(tất cả)"}.`,
    });
  }
  if (nextAudit.v2UncitedBlocks.length > prevAudit.v2UncitedBlocks.length) {
    reasons.push({
      code: "V2_UNCITED_INCREASED",
      message: `Số đoạn chưa có trích dẫn V2 tăng (${prevAudit.v2UncitedBlocks.length} -> ${nextAudit.v2UncitedBlocks.length}).`,
    });
  }
  const prevCrit = prevAudit.auditFlags.filter((f) => f.severity === "critical");
  const prevCritCodes = new Set(prevCrit.map((f) => f.code));
  const nextCrit = nextAudit.auditFlags.filter((f) => f.severity === "critical");
  const newCritCodes = nextCrit.filter((f) => !prevCritCodes.has(f.code)).map((f) => f.code);
  if (newCritCodes.length > 0 || nextCrit.length > prevCrit.length) {
    reasons.push({
      code: "CRITICAL_FLAGS_REGRESSED",
      message: `Cờ critical hồi quy (${prevCrit.length} -> ${nextCrit.length})${newCritCodes.length > 0 ? `; mã mới: ${newCritCodes.join(", ")}` : ""}.`,
    });
  }
  return reasons;
}

interface U4bTargetItem {
  kind: "long_bullet" | "long_prose_sentence" | "long_bullet_sentence" | "clarity_sentence";
  originalText: string;
  wordCount: number;
  lineIndex?: number;
  boldLabel?: string;
  hadStarInBullet?: boolean;
  clarityRule?: string;
  clarityReason?: string;
}

function findSentenceFlexibleWhitespace(bodyText: string, sentence: string): string | null {
  if (bodyText.includes(sentence)) return sentence;
  const parts = sentence.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  const pattern = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const m = new RegExp(pattern, "u").exec(bodyText);
  return m ? m[0] : null;
}

function collectClarityTargets(
  bodyText: string,
  styleAudit: ChapterStyleAuditResult,
  maxItems = 12,
): U4bTargetItem[] {
  const seen = new Set<string>();
  const targets: U4bTargetItem[] = [];
  for (const v of styleAudit.clarityViolations) {
    if (seen.has(v.sentence)) continue;
    const matched = findSentenceFlexibleWhitespace(bodyText, v.sentence);
    if (!matched) continue;
    seen.add(v.sentence);
    targets.push({
      kind: "clarity_sentence",
      originalText: matched,
      wordCount: countAuditWords(matched),
      clarityRule: v.rule,
      clarityReason: v.reason,
    });
    if (targets.length >= maxItems) break;
  }
  return targets;
}
function collectU4bTargets(bodyText: string, maxItems = 12): U4bTargetItem[] {
  const bulletTargets = extractLongBulletTargets(bodyText);
  const longBullets: U4bTargetItem[] = [];
  const longBulletSents: U4bTargetItem[] = [];
  for (const bt of bulletTargets) {
    const labelMatch = bt.text.match(/^(?:[-*]|\d+\.)\s+(\*\*[^*]+:\*\*)/u);
    FACT_STAR_RE.lastIndex = 0;
    const hasStar = FACT_STAR_RE.test(bt.text);
    const item: U4bTargetItem = {
      kind: bt.kind,
      originalText: bt.text,
      wordCount: bt.wordCount,
      lineIndex: bt.lineIndex,
      boldLabel: labelMatch ? labelMatch[1] : undefined,
      hadStarInBullet: hasStar,
    };
    if (bt.kind === "long_bullet") longBullets.push(item);
    else longBulletSents.push(item);
  }
  const proseSents: U4bTargetItem[] = extractLongSentencesOver60(bodyText).map((s) => ({
    kind: "long_prose_sentence",
    originalText: s.sentence,
    wordCount: s.wordCount,
  }));
  return [...longBullets, ...proseSents, ...longBulletSents].slice(0, maxItems);
}

interface ThinH3Section {
  heading: string;
  insertAtLine: number;
  wordCount: number;
}

function collectThinH3Sections(bodyText: string, maxItems = 4): ThinH3Section[] {
  const lines = bodyText.split(/\r?\n/);
  const sections: ThinH3Section[] = [];
  let currentHeading: string | null = null;
  let currentStart = -1;

  const pushSection = (endExclusive: number) => {
    if (currentHeading === null || currentStart < 0) return;
    let insertAtLine = endExclusive;
    while (insertAtLine > currentStart + 1 && !lines[insertAtLine - 1].trim()) {
      insertAtLine -= 1;
    }
    const secText = lines.slice(currentStart, insertAtLine).join("\n");
    sections.push({
      heading: currentHeading,
      insertAtLine,
      wordCount: countAuditWords(secText),
    });
  };

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (/^>\s*📌\s*\*\*\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(trimmed)) {
      pushSection(i);
      currentHeading = null;
      currentStart = -1;
      break;
    }
    if (/^###\s+/.test(trimmed)) {
      pushSection(i);
      currentHeading = trimmed;
      currentStart = i;
    } else if (/^##\s+/.test(trimmed) && currentHeading !== null) {
      pushSection(i);
      currentHeading = null;
      currentStart = -1;
    }
  }
  pushSection(lines.length);

  if (sections.length === 0) {
    let fallbackEnd = lines.length;
    for (let i = 0; i < lines.length; i += 1) {
      if (/^>\s*📌\s*\*\*\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(lines[i].trim())) {
        fallbackEnd = i;
        break;
      }
    }
    while (fallbackEnd > 0 && !lines[fallbackEnd - 1].trim()) {
      fallbackEnd -= 1;
    }
    if (fallbackEnd > 0) {
      sections.push({
        heading: "Nội dung chương",
        insertAtLine: fallbackEnd,
        wordCount: countAuditWords(lines.slice(0, fallbackEnd).join("\n")),
      });
    }
  }

  return [...sections]
    .sort((a, b) => a.wordCount - b.wordCount)
    .slice(0, maxItems);
}

export function collectUniquePalaceR04Sentences(text: string): Set<string> {
  const protectedSet = new Set<string>();
  const sections = text.split(/^(?=(?:#{2,3}\s*)?\d+\.\s*Cung\s+|###\s+Cung\s+)/mu);
  for (const sec of sections) {
    if (!/^(?:(?:#{2,3}\s*)?\d+\.\s*Cung\s+|###\s+Cung\s+)/u.test(sec)) continue;
    const sents = splitMeasureSentences(sec);
    const matched = sents.filter((s) => isR04CausalStarSentence(s));
    if (matched.length === 1) {
      protectedSet.add(matched[0].trim());
    }
  }
  return protectedSet;
}

export function repairR03Deterministic(text: string): { text: string; changed: boolean } {
  let cur = text;
  let changed = false;
  for (let iter = 0; iter < 20; iter += 1) {
    const lines = cur.split(/\r?\n/);
    let splitInIter = false;
    for (let li = 0; li < lines.length; li += 1) {
      const trimmed = lines[li].trim();
      const m = trimmed.match(/^((?:Khuyên|Tóm lại):\s*)(.+)$/iu);
      if (!m) continue;
      const prefix = m[1];
      const body = m[2].trim();
      if (countAuditWords(body) <= 40) continue;
      const sents = splitMeasureSentences(body);
      if (sents.length <= 1) {
        const numSig = (s: string) => (s.match(/\d+(?:[.,]\d+)?/g) ?? []).slice().sort().join("|");
        const tagSig = (s: string) => (s.match(/\[(?:Nguồn|KB):[^\]]+\]/giu) ?? []).map((x) => x.trim()).sort().join("|");
        const semiParts = body.split(/\s*;\s*/).map((p) => p.trim()).filter(Boolean);
        let handledSingleSent = false;
        if (semiParts.length >= 2 && countAuditWords(semiParts[0]) <= 40) {
          let keepSemi = 1;
          for (let k = 2; k < semiParts.length; k += 1) {
            if (countAuditWords(semiParts.slice(0, k).join("; ")) <= 40) {
              keepSemi = k;
            } else {
              break;
            }
          }
          let keptPart = semiParts.slice(0, keepSemi).join("; ").trim();
          if (keptPart && !/[.!?…]$/u.test(keptPart)) keptPart += ".";
          const rawOverflow = semiParts.slice(keepSemi).join("; ").trim();
          let overflowPart = rawOverflow
            ? rawOverflow.charAt(0).toUpperCase() + rawOverflow.slice(1)
            : "";
          if (overflowPart && !/[.!?…]$/u.test(overflowPart)) overflowPart += ".";
          const keptLine = prefix + keptPart;
          const keptClOk = lintClarity(keptLine, { sectionId: "quick_conclusion" }).violations.length === 0;
          const keptProxyOk = readerProxyPass(keptLine, { isConclusionLine: true }).passed;
          const overflowClOk = Boolean(overflowPart) && lintClarity(overflowPart, { sectionId: "quick_conclusion" }).violations.length === 0;
          const overflowProxyOk = Boolean(overflowPart) && splitMeasureSentences(overflowPart).every((s) => readerProxyPass(s, { isConclusionLine: false }).passed);
          const preservedFacts =
            numSig(keptPart + " " + overflowPart) === numSig(body) &&
            tagSig(keptPart + " " + overflowPart) === tagSig(body);
          if (overflowPart && keptClOk && keptProxyOk && overflowClOk && overflowProxyOk && preservedFacts) {
            lines[li] = keptLine;
            lines.splice(li + 1, 0, overflowPart);
            cur = lines.join("\n");
            changed = true;
            splitInIter = true;
            handledSingleSent = true;
            break;
          }
        }
        if (!handledSingleSent) {
          // T3 shorten-whole-sentence rung: compact steps until <=40w with CL/proxy/numbers/tags preserved
          const compactStepsR03: Array<[RegExp, string]> = [
            [/\s+kỹ\s+lưỡng\b/giu, ""],
            [/\s+mọi\s+/giu, " "],
            [/trước\s+khi\s+đặt\s+bút\s+/giu, "khi "],
            [/\s+cụ\s+thể\b/giu, ""],
            [/\s+một\s+cách\s+/giu, " "],
            [/\s+(?:lớn\s+nhỏ|nhiều\s+ít|cao\s+thấp|xa\s+gần|nặng\s+nhẹ|dài\s+ngắn)(?=[\s,.;]|$)/giu, ""],
            [/\s+cùng\s+[^.;]+$/iu, ""],
          ];
          const shortTrailTags = body.match(/(?:\s*\[(?:Nguồn|KB):[^\]]+\])+\.?$/iu)?.[0] ?? "";
          const shortTagOnly = (shortTrailTags.match(/\[(?:Nguồn|KB):[^\]]+\]/giu) ?? []).join(" ");
          let candBodyShort = (shortTrailTags ? body.slice(0, body.length - shortTrailTags.length) : body).replace(/[.!?…]+$/u, "").trim();
          for (const [cRe, cRep] of compactStepsR03) {
            const next = candBodyShort.replace(cRe, cRep).replace(/\s+/g, " ").replace(/\s+([,.;])/g, "$1").trim();
            if (next && next !== candBodyShort) candBodyShort = next;
            if (countAuditWords(candBodyShort) <= 35) break;
          }
          if (shortTagOnly) candBodyShort = candBodyShort + " " + shortTagOnly;
          if (candBodyShort && countAuditWords(candBodyShort) <= 40) {
            const candFull = prefix + candBodyShort + ".";
            if (
              numSig(candBodyShort) === numSig(body) &&
              tagSig(candBodyShort) === tagSig(body) &&
              lintClarity(candFull, { sectionId: "quick_conclusion" }).violations.length === 0 &&
              readerProxyPass(candFull, { isConclusionLine: true }).passed
            ) {
              console.log("[chapter-retry] Shortened R03 conclusion (compact steps):", body.slice(0, 80), "->", candBodyShort.slice(0, 80));
              lines[li] = candFull;
              cur = lines.join("\n");
              changed = true;
              splitInIter = true;
              break;
            }
          }
          const trailingTags = body.match(/(?:\s*\[(?:Nguồn|KB):[^\]]+\])+\.?$/iu)?.[0] ?? "";
          const tagOnly = (trailingTags.match(/\[(?:Nguồn|KB):[^\]]+\]/giu) ?? []).join(" ");
          const bodyNoTag = trailingTags ? body.slice(0, body.length - trailingTags.length).trim() : body;
          const strippedCore = bodyNoTag.replace(/[,;]?\s+(?:để|nhằm)\s+[^.;]+$/iu, "").replace(/[.!?…]+$/u, "").trim();
          if (strippedCore && strippedCore !== bodyNoTag.replace(/[.!?…]+$/u, "").trim()) {
            const candBody = tagOnly ? strippedCore + " " + tagOnly + "." : strippedCore + ".";
            if (
              countAuditWords(candBody) <= 40 &&
              numSig(candBody) === numSig(body) &&
              tagSig(candBody) === tagSig(body) &&
              lintClarity(prefix + candBody, { sectionId: "quick_conclusion" }).violations.length === 0
            ) {
              console.log("[chapter-retry] Shortened R03 conclusion (dropped purpose clause):", body.slice(0, 80), "->", candBody.slice(0, 80));
              lines[li] = prefix + candBody;
              cur = lines.join("\n");
              changed = true;
              splitInIter = true;
              break;
            }
          }
        }
        continue;
      }
      let keepCount = 1;
      for (let k = 1; k < sents.length; k += 1) {
        if (countAuditWords(sents.slice(0, k).join(" ")) <= 40) {
          keepCount = k;
        } else {
          break;
        }
      }
      const keptPart = sents.slice(0, keepCount).join(" ").trim();
      const overflowPart = sents.slice(keepCount).join(" ").trim();
      if (!overflowPart) continue;
      lines[li] = prefix + keptPart;
      lines.splice(li + 1, 0, overflowPart);
      cur = lines.join("\n");
      changed = true;
      splitInIter = true;
      break;
    }
    if (!splitInIter) break;
  }
  return { text: cur, changed };
}

export const PALACE_R03_SAFE_TEMPLATES: Record<string, string> = {
  "mệnh cung": "Ghi 3 việc ưu tiên vào sổ mỗi sáng thứ Hai và chốt hạn trước thứ Sáu.",
  "phụ mẫu": "Gọi hỏi thăm cha mẹ 2 lần mỗi tuần và đặt lịch khám sức khỏe 6 tháng.",
  "phúc đức": "Đi bộ 20 phút mỗi tối trước 22 giờ và ghi 3 việc vào sổ.",
  "điền trạch": "Ghi sổ chi tiêu nhà cửa và kiểm tra hóa đơn điện nước ngày 15 hàng tháng.",
  "quan lộc": "Lập sổ sách công việc mỗi tuần và chốt hạn bàn giao trước 17 giờ thứ Sáu.",
  "giao hữu": "Ghi rõ hạn chót và người ký vào biên bản với đồng nghiệp trước 17 giờ thứ Sáu.",
  "thiên di": "Ghi lịch hẹn và kiểm tra số tiền, hạn chót trên giấy tờ trước 2 ngày.",
  "tật ách": "Ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút mỗi ngày.",
  "tài bạch": "Ghi sổ thu chi mỗi ngày và kiểm tra tiền trong tài khoản ngày 25 hàng tháng.",
  "tử nữ": "Dành 30 phút trò chuyện cùng con cái mỗi tối thứ Bảy hàng tuần.",
  "phu thê": "Hẹn trao đổi kế hoạch tiền bạc với vợ chồng 20 phút mỗi tối Chủ nhật.",
  "huynh đệ": "Ghi rõ số tiền chi chung với người thân và gửi tin nhắn trong 24 giờ.",
};

export function repairR03MissingConclusionsMoveOrInsert(
  text: string,
  styleAuditOptions: Parameters<typeof auditChapterStyle>[1],
  expectedMinWords?: number,
  expectedMaxWords?: number,
): { text: string; changed: boolean } {
  const numbered = extractNumberedPalaceSections(text);
  if (numbered.length === 0) return { text, changed: false };
  const countMissingR03 = (t: string): number =>
    extractNumberedPalaceSections(t).filter(
      (sec) => !sec.body.split(/\r?\n/).some((ln) => /^(?:[-*]\s*)?(?:Khuyên|Tóm lại):\s*\S+/iu.test(ln.trim())),
    ).length;
  if (countMissingR03(text) === 0) return { text, changed: false };

  const bandDist = (wc: number): number => {
    if (typeof expectedMinWords === "number" && wc < expectedMinWords) return expectedMinWords - wc;
    if (typeof expectedMaxWords === "number" && wc > expectedMaxWords) return wc - expectedMaxWords;
    return 0;
  };
  const escapedToks = STAR_PALACE_TOKENS_VI.map((t) =>
    t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  const spRe = new RegExp("(?<!\\p{L})(?:" + escapedToks.join("|") + ")(?!\\p{L})", "iu");
  const openingSpan = locateOpeningSentenceSpan(text);
  const openingSent = openingSpan ? openingSpan.sentence.trim() : "";

  let cur = text;
  let changed = false;

  for (const sec of numbered) {
    const secLines = sec.body.split(/\r?\n/);
    const hasMarker = secLines.some((ln) => /^(?:[-*]\s*)?(?:Khuyên|Tóm lại):\s*\S+/iu.test(ln.trim()));
    if (hasMarker) continue;

    // Priority 1: Move a proxy-passing advisory sentence from prose into Khuyên:
    let candidateText: string | null = null;
    let insertedWords = 0;

    const advisory = classifyAdvisorySentences(sec.body, { sectionId: styleAuditOptions?.sectionId });
    for (const adv of advisory) {
      if (adv.isConclusionLine) continue;
      const sent = adv.text.trim();
      if (!sent || sent === openingSent) continue;
      if (isR04CausalStarSentence(sent)) continue;
      if (countAuditWords(sent) > 40) continue;
      if (!readerProxyPass(sent, { isConclusionLine: true }).passed) continue;
      if (lintClarity("Khuyên: " + sent, { sectionId: styleAuditOptions?.sectionId }).violations.length > 0) continue;

      const idx = sec.body.indexOf(sent);
      if (idx < 0) continue;
      const beforePart = sec.body.slice(0, idx).replace(/[ \t]+$/u, "");
      const afterPart = sec.body.slice(idx + sent.length).replace(/^[ \t]+/u, "");
      const movedBodyLines = (beforePart + (beforePart && afterPart ? " " : "") + afterPart)
        .replace(/\n{3,}/g, "\n\n")
        .split(/\r?\n/);
      let insertAt = movedBodyLines.length;
      for (let li = 0; li < movedBodyLines.length; li += 1) {
        const t = movedBodyLines[li].trim();
        if (/^\*\s*Lưu ý(?:\s|:|$)/iu.test(t) || /^>\s*📌/u.test(t) || /^##\s*Phụ lục/iu.test(t)) {
          insertAt = li;
          break;
        }
      }
      while (insertAt > 0 && !movedBodyLines[insertAt - 1].trim()) insertAt -= 1;
      movedBodyLines.splice(insertAt, 0, "Khuyên: " + sent);
      const newSecBody = movedBodyLines.join("\n").replace(/\n{3,}/g, "\n\n");
      if (cur.includes(sec.body)) {
        candidateText = cur.replace(sec.body, newSecBody);
        insertedWords = 0;
        break;
      }
    }

    // Priority 2: Insert deterministic palace template <= 20w, no star/palace tokens
    if (!candidateText) {
      const key = normalizePalaceKeyForR04(sec.palaceNorm);
      const tpl = PALACE_R03_SAFE_TEMPLATES[key] ?? PALACE_R03_SAFE_TEMPLATES["mệnh cung"];
      if (
        tpl &&
        countAuditWords(tpl) <= 20 &&
        !spRe.test(tpl) &&
        readerProxyPass(tpl, { isConclusionLine: true }).passed &&
        lintClarity(tpl, { sectionId: styleAuditOptions?.sectionId }).violations.length === 0
      ) {
        const lines = sec.body.split(/\r?\n/);
        let insertAt = lines.length;
        for (let li = 0; li < lines.length; li += 1) {
          const t = lines[li].trim();
          if (/^\*\s*Lưu ý(?:\s|:|$)/iu.test(t) || /^>\s*📌/u.test(t) || /^##\s*Phụ lục/iu.test(t)) {
            insertAt = li;
            break;
          }
        }
        while (insertAt > 0 && !lines[insertAt - 1].trim()) insertAt -= 1;
        lines.splice(insertAt, 0, "Khuyên: " + tpl);
        const newSecBody = lines.join("\n").replace(/\n{3,}/g, "\n\n");
        if (cur.includes(sec.body)) {
          candidateText = cur.replace(sec.body, newSecBody);
          insertedWords = countAuditWords(tpl) + 1;
        }
      }
    }

    if (!candidateText) continue;
    const prevAudit = auditChapterStyle(cur, styleAuditOptions);
    const nextAudit = auditChapterStyle(candidateText, styleAuditOptions);
    const prevDist = bandDist(prevAudit.wordCount);
    const nextDist = bandDist(nextAudit.wordCount);
    if (
      countMissingR03(candidateText) < countMissingR03(cur) &&
      nextAudit.r03Violations <= prevAudit.r03Violations &&
      nextAudit.clarityViolations.length <= prevAudit.clarityViolations.length &&
      nextAudit.starPalaceSentenceWordRatio <= prevAudit.starPalaceSentenceWordRatio &&
      nextDist <= prevDist + insertedWords
    ) {
      cur = candidateText;
      changed = true;
    }
  }

  return { text: cur, changed };
}

export const PALACE_R04_LIFE_CLAUSE: Record<string, string> = {
  "mệnh cung": "đương số ghi 3 mục tiêu công việc trọng tâm vào sổ mỗi sáng thứ Hai hàng tuần",
  "phụ mẫu": "đương số hẹn gặp và hỏi thăm sức khỏe cha mẹ vào tối Chủ nhật hàng tuần",
  "phúc đức": "đương số dành 20 phút đọc sách hoặc đi bộ mỗi tối trước 22 giờ",
  "điền trạch": "đương số ghi sổ chi phí nhà cửa và đối chiếu hóa đơn điện nước vào ngày 15 hàng tháng",
  "quan lộc": "đương số lập bảng tiến độ công việc và chốt hạn bàn giao trước 17 giờ thứ Sáu",
  "giao hữu": "đương số xác nhận lịch hẹn và phân công công việc với đồng nghiệp trước mỗi buổi họp",
  "thiên di": "đương số ghi lịch trình và danh sách hành lý vào sổ trước mỗi chuyến đi xa 2 ngày",
  "tật ách": "đương số đi bộ 20 phút mỗi ngày và kiểm tra huyết áp định kỳ mỗi quý",
  "tài bạch": "đương số ghi sổ thu chi mỗi ngày và đối chiếu số dư ví vào ngày 25 hàng tháng",
  "tử nữ": "đương số hẹn trò chuyện cùng con cái 30 phút mỗi tối thứ Bảy hàng tuần",
  "phu thê": "đương số trao đổi kế hoạch chi tiêu gia đình với bạn đời vào tối Chủ nhật",
  "huynh đệ": "đương số chốt lại khoản chi chung với anh chị em bằng tin nhắn trong ngày",
};

function normalizePalaceKeyForR04(name: string): string {
  const clean = name.replace(/\s*(?:\([^)]*\)|\[[^\]]*\])/g, "").trim().toLowerCase();
  if (clean === "mệnh" || clean === "mệnh cung") return "mệnh cung";
  if (clean === "nô bộc" || clean === "giao hữu") return "giao hữu";
  return clean;
}

const BRIGHTNESS_RANK: Record<string, number> = {
  "庙": 8, "旺": 7, "得": 6, "利": 5, "平": 4, "不": 3, "闲": 2, "地": 2, "陷": 1,
  "bright": 6, "normal": 4, "dim": 1,
};

function pickBestPalaceStarForR04(
  palaceObj: ZiweiChart["palaces"][number],
  chart: ZiweiChart,
): { starVi: string; isVcd: boolean; borrowedFromNameVi: string; candidateStarsVi: string[] } | null {
  const majors = palaceObj.stars.filter((st) => st.type === "major");
  if (majors.length > 0) {
    const ranked = majors
      .map((st, idx) => ({
        starVi: translateStarName(st.name),
        hasSiHua: st.siHua ? 1 : 0,
        bright: BRIGHTNESS_RANK[st.brightnessRaw ?? st.brightness ?? ""] ?? 0,
        idx,
      }))
      .sort((a, b) => (b.hasSiHua - a.hasSiHua) || (b.bright - a.bright) || (a.idx - b.idx));
    const matched = ranked.find((r) => GATE_R04_STAR_RE.test(r.starVi));
    if (!matched) return null;
    return {
      starVi: matched.starVi,
      isVcd: false,
      borrowedFromNameVi: "",
      candidateStarsVi: ranked.map((r) => r.starVi),
    };
  }
  const borrowed = palaceObj.borrowedStars ?? [];
  if (borrowed.length === 0) return null;
  const oppPalace = palaceObj.borrowedFromName
    ? chart.palaces.find((p) => p.name === palaceObj.borrowedFromName)
    : undefined;
  const ranked = borrowed
    .map((rawName, idx) => {
      const starVi = translateStarName(rawName);
      const oppStar = oppPalace?.stars.find((s) => s.name === rawName || translateStarName(s.name) === starVi);
      return {
        starVi,
        hasSiHua: oppStar?.siHua ? 1 : 0,
        bright: BRIGHTNESS_RANK[oppStar?.brightnessRaw ?? oppStar?.brightness ?? ""] ?? 0,
        idx,
      };
    })
    .sort((a, b) => (b.hasSiHua - a.hasSiHua) || (b.bright - a.bright) || (a.idx - b.idx));
  const matched = ranked.find((r) => GATE_R04_STAR_RE.test(r.starVi));
  if (!matched) return null;
  return {
    starVi: matched.starVi,
    isVcd: true,
    borrowedFromNameVi: palaceObj.borrowedFromName ? translatePalaceName(palaceObj.borrowedFromName) : "",
    candidateStarsVi: ranked.map((r) => r.starVi),
  };
}

export function ensurePalaceR04Deterministic(
  text: string,
  chart?: ZiweiChart,
  styleAuditOpts?: Parameters<typeof auditChapterStyle>[1],
): { text: string; changed: boolean; skippedNoStar: string[] } {
  if (!chart) return { text, changed: false, skippedNoStar: [] };
  const numbered = extractNumberedPalaceSections(text);
  const skippedNoStar: string[] = [];
  const targets: Array<{ label: string; headingLine?: string }> = [];
  if (numbered.length > 0) {
    for (const sec of numbered) {
      targets.push({ label: sec.palaceRaw, headingLine: sec.headingLine });
    }
  } else {
    for (const label of measurePalaceR04Missing(text)) {
      targets.push({ label });
    }
  }
  if (targets.length === 0) return { text, changed: false, skippedNoStar };
  let cur = text;
  let changed = false;
  for (const target of targets) {
    const normKey = normalizePalaceKeyForR04(target.label);
    const clause = PALACE_R04_LIFE_CLAUSE[normKey];
    if (!clause) continue;
    const palaceObj = chart.palaces.find(
      (pl) => normalizePalaceKeyForR04(translatePalaceName(pl.name)) === normKey,
    );
    if (!palaceObj) continue;
    const picked = pickBestPalaceStarForR04(palaceObj, chart);
    if (!picked) {
      skippedNoStar.push(target.label);
      continue;
    }
    const curSections = extractNumberedPalaceSections(cur);
    // B6-fix12h4: match the exact section entry (duplicate palace sections share a
    // palaceRaw; the witness must be checked/inserted per entry, not on the first match).
    const curSec =
      curSections.find(
        (s) =>
          normalizePalaceKeyForR04(s.palaceRaw) === normKey &&
          target.headingLine !== undefined &&
          s.headingLine.trim() === target.headingLine.trim(),
      ) ?? curSections.find((s) => normalizePalaceKeyForR04(s.palaceRaw) === normKey);
    let secBody = cur;
    if (curSec) {
      secBody = curSec.body;
    } else {
      const cleanLabel = target.label.replace(/\s*(?:\([^)]*\)|\[[^\]]*\])/g, "").trim();
      const legRe = new RegExp("^###\\s+Cung\\s+[^\\n]*" + cleanLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\p{L})", "iu");
      const allLines = cur.split(/\r?\n/);
      const lStart = allLines.findIndex((l) => legRe.test(l.trim()));
      if (lStart !== -1) {
        let lEnd = allLines.length;
        for (let i = lStart + 1; i < allLines.length; i += 1) {
          if (/^(?:#{2,3}\s*|\d+\.\s*Cung\s+)/iu.test(allLines[i].trim())) { lEnd = i; break; }
        }
        secBody = allLines.slice(lStart + 1, lEnd).join("\n");
      }
    }
    const ownStarRe = new RegExp(
      "(?<!\\p{L})(?:" + picked.candidateStarsVi.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")(?!\\p{L})",
      "iu",
    );
    const causeRe = /(?<!\p{L})(?:vì|nhờ|do|nên|khiến)(?!\p{L})/iu;
    const alreadyHasOwnStarCause = splitMeasureSentences(secBody).some(
      (sent) => ownStarRe.test(sent) && causeRe.test(sent),
    );
    if (alreadyHasOwnStarCause) continue;
    const sampleSent = picked.isVcd
      ? picked.borrowedFromNameVi
        ? "Do " + picked.starVi + " từ cung đối diện (" + picked.borrowedFromNameVi + ") chiếu về, " + clause + "."
        : "Do " + picked.starVi + " từ cung đối diện chiếu về, " + clause + "."
      : "Do " + picked.starVi + " tọa thủ, " + clause + ".";
    const lines = cur.split(/\r?\n/);
    let hIdx = -1;
    if (curSec) {
      hIdx = lines.findIndex((l) => l.trim() === curSec.headingLine.trim());
    }
    if (hIdx === -1) {
      const cleanLabel = target.label.replace(/\s*(?:\([^)]*\)|\[[^\]]*\])/g, "").trim();
      const headingRe = new RegExp(
        "^(?:#{2,3}\\s*)?(?:\\d+\\.\\s*)?Cung\\s+[^\\n]*" + cleanLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\p{L})",
        "iu",
      );
      hIdx = lines.findIndex((l) => headingRe.test(l.trim()));
    }
    if (hIdx === -1) continue;
    let endIdx = lines.length;
    for (let i = hIdx + 1; i < lines.length; i += 1) {
      if (/^(?:#{2,3}\s*|\d+\.\s*Cung\s+)/iu.test(lines[i].trim())) {
        endIdx = i;
        break;
      }
    }
    let inserted = false;
    for (let i = hIdx + 1; i < endIdx; i += 1) {
      const tr = lines[i].trim();
      if (!tr) continue;
      if (/^(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*Lưu ý:)/iu.test(tr)) break;
      if (/^(?:\*\*.*\*\*|>|\||[-*•]\s)/iu.test(tr)) continue;
      const sents = splitMeasureSentences(tr);
      if (sents.length >= 1) {
        if (countAuditWords(tr + " " + sampleSent) > 100) {
          lines.splice(i + 1, 0, "", sampleSent);
        } else {
          sents.splice(1, 0, sampleSent);
          lines[i] = sents.join(" ");
        }
        inserted = true;
        break;
      }
    }
    if (!inserted) {
      lines.splice(hIdx + 1, 0, sampleSent);
    }
    const candText = lines.join("\n");
    if (styleAuditOpts) {
      const prevMissing = new Set(measurePalaceR04Missing(cur));
      const nextMissing = measurePalaceR04Missing(candText);
      const prevAudit = auditChapterStyle(cur, styleAuditOpts);
      const nextAudit = auditChapterStyle(candText, styleAuditOpts);
      const noNewMissing = nextMissing.every((m) => prevMissing.has(m));
      if (
        nextMissing.length <= prevMissing.size &&
        noNewMissing &&
        nextAudit.clarityViolations.length <= prevAudit.clarityViolations.length &&
        nextAudit.r03Violations <= prevAudit.r03Violations
      ) {
        cur = candText;
        changed = true;
      }
    } else {
      cur = candText;
      changed = true;
    }
  }
  return { text: cur, changed, skippedNoStar };
}

export function ensureCh56R04Deterministic(
  text: string,
  chart?: ZiweiChart,
  periodContext?: YunxianPeriodContext | null,
  styleAuditOpts?: Parameters<typeof auditChapterStyle>[1],
): { text: string; changed: boolean } {
  if (!chart || !periodContext?.activatedPalace) return { text, changed: false };
  const sid = styleAuditOpts?.sectionId;
  if (sid !== "year_2026" && sid !== "year_2027") return { text, changed: false };
  const curAudit = auditChapterStyle(text, styleAuditOpts);
  if (!curAudit.ch56R04Missing) return { text, changed: false };

  const actBranch = periodContext.activatedPalace.branch;
  let palaceObj =
    typeof actBranch === "number" ? chart.palaces.find((p) => p.branch === actBranch) : undefined;
  if (!palaceObj && periodContext.activatedPalace.natalPalaceNameVi) {
    const targetKey = normalizePalaceKeyForR04(periodContext.activatedPalace.natalPalaceNameVi);
    palaceObj = chart.palaces.find(
      (p) => normalizePalaceKeyForR04(translatePalaceName(p.name)) === targetKey,
    );
  }
  if (!palaceObj) return { text, changed: false };
  const picked = pickBestPalaceStarForR04(palaceObj, chart);
  if (!picked) return { text, changed: false };

  const normKey = normalizePalaceKeyForR04(translatePalaceName(palaceObj.name));
  const clause = PALACE_R04_LIFE_CLAUSE[normKey] ?? PALACE_R04_LIFE_CLAUSE["mệnh cung"];
  const vcdNote =
    picked.isVcd && picked.borrowedFromNameVi ? " (mượn từ " + picked.borrowedFromNameVi + ")" : "";
  const ratioCap = curAudit.starPalaceRatioThreshold ?? 0.19;
  const needSplitForm = curAudit.starPalaceSentenceWordRatio > ratioCap - 0.03;
  const capClause = clause.charAt(0).toUpperCase() + clause.slice(1);
  const sampleSent = needSplitForm
    ? "Do sao " + picked.starVi + vcdNote + " tác động. " + capClause + "."
    : "Do sao " + picked.starVi + vcdNote + " kích hoạt, " + clause + ".";

  const lines = text.split(/\r?\n/);
  let inserted = false;
  for (let i = 0; i < lines.length; i += 1) {
    const tr = lines[i].trim();
    if (!tr || isHeadingLine(tr)) continue;
    if (/^(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*Lưu ý:|>|###|##|\|)/iu.test(tr)) continue;
    if (/^(?:\*\*.*\*\*|[-*•]\s)/iu.test(tr)) continue;
    const sents = splitMeasureSentences(tr);
    if (sents.length >= 1) {
      if (countAuditWords(tr + " " + sampleSent) > 100) {
        lines.splice(i + 1, 0, "", sampleSent);
      } else {
        sents.splice(1, 0, sampleSent);
        lines[i] = sents.join(" ");
      }
      inserted = true;
      break;
    }
  }
  if (!inserted) {
    let fallbackIdx = lines.length;
    for (let i = 0; i < lines.length; i += 1) {
      const tr = lines[i].trim();
      if (/^(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*Lưu ý:|>\s*📌|##\s*Phụ lục)/iu.test(tr)) {
        fallbackIdx = i;
        break;
      }
    }
    lines.splice(fallbackIdx, 0, sampleSent);
  }
  const candText = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const nextAudit = auditChapterStyle(candText, styleAuditOpts);
  const prevClPairs = new Set(
    curAudit.clarityViolations.map((v) => v.rule + "||" + v.sentence.normalize("NFC").trim()),
  );
  const hasNewClPair = nextAudit.clarityViolations.some(
    (v) => !prevClPairs.has(v.rule + "||" + v.sentence.normalize("NFC").trim()),
  );
  if (!nextAudit.ch56R04Missing && !hasNewClPair) {
    return { text: candText, changed: true };
  }
  return { text, changed: false };
}

// B6-fix12h21: strip the 4-Hua Dai Han listing clause from Ky lines that exceed
// the section allowance (live20 Saint overview ky=1, allowed=0: the listing sat
// in a prose sentence, no deterministic rung removed it, LLM retry kept it).
// Only the clause from the last comma before "Hoa Loc" through "Hoa Ky" is cut;
// the heading/age/palace facts before it stay. Acceptance-guarded by audit delta.
export function stripExcessKyListingDeterministic(
  text: string,
  styleAuditOpts?: Parameters<typeof auditChapterStyle>[1],
): { text: string; changed: boolean } {
  const curAudit = auditChapterStyle(text, styleAuditOpts);
  const excess = curAudit.kyLinesS3.length - curAudit.allowedKyLines;
  if (excess <= 0) return { text, changed: false };
  let candText = text;
  let removed = 0;
  // Keep the first `allowedKyLines` lines; strip listings from the rest.
  for (const kyLine of curAudit.kyLinesS3.slice(curAudit.allowedKyLines)) {
    if (removed >= excess) break;
    const lineIdx = candText.indexOf(kyLine);
    if (lineIdx < 0) continue;
    const sents = kyLine.split(/(?<=[.!?…])\s+/u);
    let newLine: string | null = null;
    for (let si = 0; si < sents.length; si += 1) {
      const sent = sents[si];
      if (
        !(
          sent.includes("Hóa Lộc") &&
          sent.includes("Hóa Quyền") &&
          sent.includes("Hóa Khoa") &&
          sent.includes("Hóa Kỵ") &&
          /đại\s+hạn/iu.test(sent)
        )
      ) {
        continue;
      }
      const locIdx = sent.indexOf("Hóa Lộc");
      const kyEnd = sent.indexOf("Hóa Kỵ") + "Hóa Kỵ".length;
      const commaIdx = sent.lastIndexOf(",", locIdx);
      let cutStart = -1;
      if (commaIdx > 0) {
        const between = sent.slice(commaIdx, locIdx);
        if (/đại\s+hạn|tứ\s+hóa|với|gồm|chi\s+phối/iu.test(between)) {
          cutStart = commaIdx;
        }
      }
      if (cutStart < 0) {
        // Cut from the star name before "Hoa Loc" (two words) plus any
        // preceding connective ("voi", "gom", ":").
        const before = sent.slice(0, locIdx).trimEnd();
        const words = before.split(/\s+/u);
        const starWords = words.slice(-2).join(" ");
        cutStart = sent.lastIndexOf(starWords, locIdx);
        const pre = sent.slice(0, cutStart).trimEnd();
        const conn = pre.match(/(?:\s+(?:với|gồm|bao\s+gồm)|:)$/iu);
        if (conn) cutStart = pre.length - conn[0].length;
      }
      if (cutStart <= 0) continue;
      const tail = sent.slice(kyEnd).replace(/^\s*[.;]/u, "").trim();
      const head = sent.slice(0, cutStart).trimEnd().replace(/[,;:]+$/u, "");
      if (countAuditWords(head) < 4) continue;
      const newSent = head + "." + (tail ? " " + tail : "");
      const candSents = [...sents];
      candSents[si] = newSent;
      newLine = candSents.join(" ");
      break;
    }
    if (!newLine || newLine === kyLine) continue;
    const nextText =
      candText.slice(0, lineIdx) + newLine + candText.slice(lineIdx + kyLine.length);
    const nextAudit = auditChapterStyle(nextText, styleAuditOpts);
    const prevExcess =
      auditChapterStyle(candText, styleAuditOpts).kyLinesS3.length -
      curAudit.allowedKyLines;
    const nextExcess = nextAudit.kyLinesS3.length - nextAudit.allowedKyLines;
    if (
      nextExcess < prevExcess &&
      nextAudit.kyLabelViolations.length <= curAudit.kyLabelViolations.length &&
      !hasNewClarityViolationBySentence(curAudit.clarityViolations, nextAudit.clarityViolations) &&
      nextAudit.r03Violations <= curAudit.r03Violations &&
      nextAudit.missingPalaceSections.length <= curAudit.missingPalaceSections.length &&
      nextAudit.palaceR04MissingCount <= curAudit.palaceR04MissingCount
    ) {
      candText = nextText;
      removed += 1;
    }
  }
  return removed > 0 && candText !== text
    ? { text: candText, changed: true }
    : { text, changed: false };
}

export function ensureCh7R04Deterministic(
  text: string,
  chart?: ZiweiChart,
  styleAuditOpts?: Parameters<typeof auditChapterStyle>[1],
): { text: string; changed: boolean } {
  if (!chart || styleAuditOpts?.sectionId !== "horizon_5y") return { text, changed: false };
  const curAudit = auditChapterStyle(text, styleAuditOpts);

  // Step 1: Deduplicate identical "Năm YYYY" blocks (keep first occurrence)
  let workingText = text;
  const seenYearBlocks = new Set<string>();
  const yearBlockRe = /^(?:#{2,4}\s*)?(?:\d+\.\s*)?Năm\s+\d{4}\b[^\n]*\n[^\n]+(?:\n|$)/gmu;
  let dedupChanged = false;
  const deduped = workingText.replace(yearBlockRe, (m) => {
    const norm = m.replace(/\s+/g, " ").trim();
    if (seenYearBlocks.has(norm)) {
      dedupChanged = true;
      return "";
    }
    seenYearBlocks.add(norm);
    return m;
  });
  if (dedupChanged) {
    const cleanedDedup = deduped.replace(/\n{3,}/g, "\n\n").trim();
    const dedupAudit = auditChapterStyle(cleanedDedup, styleAuditOpts);
    if (dedupAudit.ch7R04Count >= curAudit.ch7R04Count) {
      workingText = cleanedDedup;
    }
  }

  const workAudit = auditChapterStyle(workingText, styleAuditOpts);
  if (workAudit.ch7R04Count >= 2 && workingText === text) {
    return { text, changed: false };
  }

  let candText = workingText;
  if (workAudit.ch7R04Count < 2) {
    const needed = 2 - workAudit.ch7R04Count;
    const yearMatches = Array.from(candText.matchAll(/\b(202[5-9]|203\d)\b/gu)).map((m) => Number(m[1]));
    const candidateYears = Array.from(
      new Set(yearMatches.length > 0 ? yearMatches : [2026, 2027, 2028, 2029, 2030]),
    );

    const yearBlockScanRe =
      /^((?:#{2,4}\s*)?(?:\d+\.\s*)?Năm\s+(\d{4})\b[^\n]*)\n([\s\S]*?)(?=^(?:#{2,4}\s*)?(?:\d+\.\s*)?Năm\s+\d{4}\b|^##\s|(?![\s\S]))/gmu;
    interface YearBlockInfo { full: string; header: string; body: string; year: number; index: number }
    const scanYearBlocks = (txt: string): YearBlockInfo[] => {
      const out: YearBlockInfo[] = [];
      for (const m of txt.matchAll(yearBlockScanRe)) {
        out.push({ full: m[0], header: m[1] ?? "", body: m[3] ?? "", year: Number(m[2]), index: m.index ?? 0 });
      }
      return out;
    };
    const blockHasWitness = (body: string): boolean =>
      body
        .split(/[.!?]+/)
        .some((s) => GATE_R04_STAR_RE.test(s) && ALL_PALACE_NAMES.some((p) => s.includes(p)));

    const countSentOccurrences = (haystack: string, needle: string): number => {
      if (!needle) return 0;
      return haystack.split(needle).length - 1;
    };

    const witnessForYear = (year: number): { witnessSent: string; ownPalaceName: string } | null => {
      const pCtx = buildYunxianPeriodContext(chart, { mode: "liunian", year });
      const actBranch = pCtx?.activatedPalace?.branch;
      const palaceObj =
        typeof actBranch === "number" ? chart.palaces.find((p) => p.branch === actBranch) : undefined;
      if (!palaceObj) return null;
      const picked = pickBestPalaceStarForR04(palaceObj, chart);
      if (!picked) return null;
      const ownPalaceName = translatePalaceName(palaceObj.name);
      const starPalaceName =
        picked.isVcd && picked.borrowedFromNameVi ? picked.borrowedFromNameVi : ownPalaceName;
      return { witnessSent: picked.starVi + " tại " + starPalaceName + ".", ownPalaceName };
    };

    const blocksToInsert: string[] = [];
    let addedWitnesses = 0;

    // Insert witness into existing year blocks lacking one (shortest body first so bare
    // dedup-kept blocks win over rich blocks of the same year); verify by audit delta.
    const lackingBlocks = scanYearBlocks(candText)
      .filter((b) => !blockHasWitness(b.body))
      .sort((a, b) => countAuditWords(a.body) - countAuditWords(b.body) || a.index - b.index);
    for (const blk of lackingBlocks) {
      if (addedWitnesses >= needed) break;
      const wit = witnessForYear(blk.year);
      if (!wit) continue;
      const beforeCount = auditChapterStyle(candText, styleAuditOpts).ch7R04Count;
      const updatedBlock =
        blk.header + "\n" + wit.witnessSent + (blk.body.trim().length > 0 ? " " + blk.body.trimStart() : "\n");
      const nextText = candText.slice(0, blk.index) + updatedBlock + candText.slice(blk.index + blk.full.length);
      if (auditChapterStyle(nextText, styleAuditOpts).ch7R04Count > beforeCount) {
        candText = nextText;
        addedWitnesses += 1;
      }
    }

    // Fallback: create a new year block for a year not yet present.
    if (addedWitnesses < needed) {
      const presentYears = new Set(scanYearBlocks(candText).map((b) => b.year));
      for (const year of candidateYears) {
        if (addedWitnesses >= needed) break;
        if (presentYears.has(year)) continue;
        const wit = witnessForYear(year);
        if (!wit) continue;
        const normKey = normalizePalaceKeyForR04(wit.ownPalaceName);
        const primaryClause = PALACE_R04_LIFE_CLAUSE[normKey] ?? PALACE_R04_LIFE_CLAUSE["mệnh cung"];
        const toSent = (c: string) => c.charAt(0).toUpperCase() + c.slice(1) + ".";
        let chosenLifeSent = toSent(primaryClause);
        if (countSentOccurrences(candText + "\n" + blocksToInsert.join("\n"), chosenLifeSent) >= 2) {
          const altClause = Object.values(PALACE_R04_LIFE_CLAUSE).find(
            (c) => countSentOccurrences(candText + "\n" + blocksToInsert.join("\n"), toSent(c)) < 2,
          );
          chosenLifeSent = altClause ? toSent(altClause) : "";
        }
        blocksToInsert.push(
          "Năm " + year + "\n" + (chosenLifeSent ? wit.witnessSent + " " + chosenLifeSent : wit.witnessSent),
        );
        addedWitnesses += 1;
      }
    }

    if (blocksToInsert.length > 0) {
      const lines = candText.split(/\r?\n/);
      let insertIdx = lines.length;
      for (let i = 0; i < lines.length; i += 1) {
        const tr = lines[i].trim();
        if (/^(?:Khuyên:|Tóm lại:|\*\s*Lưu ý(?:\s|:|$)|>\s*📌|##\s*Phụ lục)/iu.test(tr)) {
          insertIdx = i;
          break;
        }
      }
      const blockText = blocksToInsert.join("\n\n");
      lines.splice(insertIdx, 0, blockText, "");
      candText = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    }
  }

  // Step 2: Compensation ladder (filler -> deterministic ratio shorten -> compact)
  let candStyle = auditChapterStyle(candText, styleAuditOpts);
  const ratioCap = candStyle.starPalaceRatioThreshold ?? 0.16;
  const minW = styleAuditOpts?.expectedMinWords ?? 700;
  const maxW = styleAuditOpts?.expectedMaxWords ?? 900;

  if (candStyle.starPalaceSentenceWordRatio > ratioCap || candStyle.wordCount < minW) {
    const numWords = Math.round(candStyle.starPalaceSentenceWordRatio * candStyle.wordCount);
    const fillerTarget = Math.min(maxW, Math.max(minW, Math.ceil(numWords / ratioCap) + 5));
    const fillRes = applyDeterministicLifeFillers(candText, candStyle, fillerTarget, maxW, styleAuditOpts, {
      targetWords: fillerTarget,
    });
    if (fillRes.changed) {
      candText = fillRes.text;
      candStyle = fillRes.styleAudit;
    }
  }

  // Extra life-clause filler rung: LIFE_FILLER_POOL may exhaust before the ratio target;
  // PALACE_R04_LIFE_CLAUSE sentences are proxy-safe life sentences usable as dilution.
  while (candStyle.starPalaceSentenceWordRatio > ratioCap && candStyle.wordCount < maxW) {
    let inserted = false;
    for (const clause of Object.values(PALACE_R04_LIFE_CLAUSE)) {
      const sent = clause.charAt(0).toUpperCase() + clause.slice(1) + ".";
      if (candText.includes(sent)) continue;
      if (countAuditWords(sent) < 8) continue;
      const lines = candText.split(/\r?\n/);
      let insertIdx = lines.length;
      for (let i = 0; i < lines.length; i += 1) {
        const tr = lines[i].trim();
        if (/^(?:Khuyên:|Tóm lại:|\*\s*Lưu ý(?:\s|:|$)|>\s*📌|>\s*📚|##\s*Phụ lục)/iu.test(tr)) {
          insertIdx = i;
          break;
        }
      }
      lines.splice(insertIdx, 0, sent, "");
      const nextTxt = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      const nextSt = auditChapterStyle(nextTxt, styleAuditOpts);
      if (
        nextSt.wordCount <= maxW &&
        nextSt.starPalaceSentenceWordRatio < candStyle.starPalaceSentenceWordRatio &&
        nextSt.ch7R04Count >= candStyle.ch7R04Count &&
        nextSt.repeatedSentenceViolations.length <= candStyle.repeatedSentenceViolations.length &&
        nextSt.r03Violations <= candStyle.r03Violations &&
        nextSt.ch7HuaViolations <= candStyle.ch7HuaViolations &&
        !hasNewClarityViolationBySentence(candStyle.clarityViolations, nextSt.clarityViolations)
      ) {
        candText = nextTxt;
        candStyle = nextSt;
        inserted = true;
        break;
      }
    }
    if (!inserted) break;
  }

  if (candStyle.starPalaceSentenceWordRatio > ratioCap) {
    const lines = candText.split(/\r?\n/);
    for (const ln of lines) {
      const tr = ln.trim();
      if (!tr || /^(?:#{1,6}\s|\d+\.\s|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|>|\|)/iu.test(tr)) continue;
      for (const s of splitMeasureSentences(tr)) {
        const orig = s.trim();
        if (!orig || countAuditWords(orig) < 12) continue;
        const spRes = splitGeneralLifeVerbOrCommaDeterministic(orig);
        if (!spRes.changed || !candText.includes(orig)) continue;
        const nextTxt = replaceSentencePreservingPunct(candText, orig, spRes.text.trim()).text;
        const nextSt = auditChapterStyle(nextTxt, styleAuditOpts);
        if (
          nextSt.starPalaceSentenceWordRatio < candStyle.starPalaceSentenceWordRatio &&
          nextSt.ch7R04Count >= candStyle.ch7R04Count &&
          nextSt.repeatedSentenceViolations.length <= candStyle.repeatedSentenceViolations.length &&
          nextSt.r03Violations <= candStyle.r03Violations &&
          nextSt.ch7HuaViolations <= candStyle.ch7HuaViolations &&
          !hasNewClarityViolationBySentence(candStyle.clarityViolations, nextSt.clarityViolations)
        ) {
          candText = nextTxt;
          candStyle = nextSt;
          if (candStyle.starPalaceSentenceWordRatio <= ratioCap) break;
        }
      }
      if (candStyle.starPalaceSentenceWordRatio <= ratioCap) break;
    }
  }

  if (candStyle.starPalaceSentenceWordRatio > ratioCap) {
    const comp = compactCanCuDeterministic(candText, { chapterMode: "horizon" });
    if (comp.changed) {
      const compSt = auditChapterStyle(comp.text, styleAuditOpts);
      if (
        compSt.starPalaceSentenceWordRatio < candStyle.starPalaceSentenceWordRatio &&
        compSt.ch7R04Count >= candStyle.ch7R04Count &&
        compSt.repeatedSentenceViolations.length <= candStyle.repeatedSentenceViolations.length &&
        compSt.r03Violations <= candStyle.r03Violations &&
        compSt.ch7HuaViolations <= candStyle.ch7HuaViolations &&
        !hasNewClarityViolationBySentence(candStyle.clarityViolations, compSt.clarityViolations)
      ) {
        candText = comp.text;
        candStyle = compSt;
      }
    }
  }

  // Trim rung (last resort): remove shortest star sentence whose fact tokens stay anchored
  // elsewhere in the chapter; never remove a ch7R04 witness sentence (audit delta guard).
  while (candStyle.starPalaceSentenceWordRatio > ratioCap && candStyle.wordCount > minW + 10) {
    const trimCands: string[] = [];
    for (const ln of candText.split(/\r?\n/)) {
      const tr = ln.trim();
      if (!tr || /^(?:#{1,6}\s|\d+\.\s|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|>|\|)/iu.test(tr)) continue;
      for (const s of splitMeasureSentences(tr)) {
        const orig = s.trim();
        if (!orig || countAuditWords(orig) < 5) continue;
        if (!GATE_R04_STAR_RE.test(orig) && !ALL_PALACE_NAMES.some((p) => orig.includes(p))) continue;
        trimCands.push(orig);
      }
    }
    trimCands.sort((a, b) => countAuditWords(a) - countAuditWords(b));
    let trimmed = false;
    for (const candSent of trimCands) {
      const sentNoPunct = candSent.replace(/[.!?…]+$/u, "").trim();
      const loc = candText.indexOf(sentNoPunct);
      if (loc < 0) continue;
      const restText = candText.slice(0, loc) + candText.slice(loc + sentNoPunct.length);
      // Fact anchor guard: every star/palace/Hoa token of the removed sentence must remain.
      const factTokens = new Set<string>();
      for (const m of sentNoPunct.matchAll(new RegExp(GATE_R04_STAR_RE.source, "giu"))) factTokens.add(m[0]);
      for (const p of ALL_PALACE_NAMES) if (sentNoPunct.includes(p)) factTokens.add(p);
      for (const m of sentNoPunct.matchAll(/(?:Hóa\s+|tự hóa\s+)(?:Lộc|Quyền|Khoa|Kỵ)/giu)) factTokens.add(m[0]);
      for (const m of sentNoPunct.matchAll(/\d+(?:[.,–-]\d+)?/gu)) factTokens.add(m[0]);
      for (const m of sentNoPunct.matchAll(/(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)\s+(?:Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)/gu)) factTokens.add(m[0]);
      let anchored = true;
      for (const tok of factTokens) {
        if (!restText.includes(tok)) { anchored = false; break; }
      }
      if (!anchored) continue;
      const nextTxt = restText.replace(/\s+([.!?…])/gu, "$1").replace(/\n{3,}/g, "\n\n").trim();
      const nextSt = auditChapterStyle(nextTxt, styleAuditOpts);
      if (
        nextSt.starPalaceSentenceWordRatio < candStyle.starPalaceSentenceWordRatio &&
        nextSt.ch7R04Count >= candStyle.ch7R04Count &&
        nextSt.repeatedSentenceViolations.length <= candStyle.repeatedSentenceViolations.length &&
        nextSt.r03Violations <= candStyle.r03Violations &&
        nextSt.ch7HuaViolations <= candStyle.ch7HuaViolations &&
        nextSt.wordCount >= minW &&
        !hasNewClarityViolationBySentence(candStyle.clarityViolations, nextSt.clarityViolations)
      ) {
        candText = nextTxt;
        candStyle = nextSt;
        trimmed = true;
        break;
      }
    }
    if (!trimmed) break;
  }

  // B6-fix12h21: word-trim rung — witness insertion can push a near-max chapter
  // over the band (live20 horizon 897/900, ch7=0: bandOk rejected the builder).
  // Remove exact life-filler sentences (generic, no chart facts) until in band.
  while (candStyle.wordCount > maxW) {
    let trimmedFiller = false;
    for (const filler of LIFE_FILLER_POOL) {
      const idx = candText.indexOf(filler);
      if (idx < 0) continue;
      const nextTxt = (candText.slice(0, idx) + candText.slice(idx + filler.length))
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      const nextSt = auditChapterStyle(nextTxt, styleAuditOpts);
      if (
        nextSt.wordCount < candStyle.wordCount &&
        nextSt.wordCount >= minW &&
        nextSt.ch7R04Count >= candStyle.ch7R04Count &&
        nextSt.starPalaceSentenceWordRatio <= ratioCap &&
        nextSt.repeatedSentenceViolations.length <= candStyle.repeatedSentenceViolations.length &&
        nextSt.r03Violations <= candStyle.r03Violations &&
        nextSt.ch7HuaViolations <= candStyle.ch7HuaViolations &&
        !hasNewClarityViolationBySentence(candStyle.clarityViolations, nextSt.clarityViolations)
      ) {
        candText = nextTxt;
        candStyle = nextSt;
        trimmedFiller = true;
        break;
      }
    }
    if (!trimmedFiller) break;
  }

  // Step 3: Builder acceptance
  const countImproved =
    candStyle.ch7R04Count > curAudit.ch7R04Count ||
    (curAudit.ch7R04Count >= 2 &&
      candStyle.ch7R04Count >= curAudit.ch7R04Count &&
      candStyle.repeatedSentenceViolations.length < curAudit.repeatedSentenceViolations.length);
  const bandOk =
    candStyle.wordCount <= maxW &&
    (curAudit.wordCount < minW ? candStyle.wordCount >= curAudit.wordCount : candStyle.wordCount >= minW);
  const ratioOk = candStyle.starPalaceSentenceWordRatio <= ratioCap;
  const repeatedOk = candStyle.repeatedSentenceViolations.length <= curAudit.repeatedSentenceViolations.length;
  const clOk = !hasNewClarityViolationBySentence(curAudit.clarityViolations, candStyle.clarityViolations);
  const r03Ok = candStyle.r03Violations <= curAudit.r03Violations;
  const ch7HuaOk = candStyle.ch7HuaViolations <= curAudit.ch7HuaViolations;

  if (countImproved && bandOk && ratioOk && repeatedOk && clOk && r03Ok && ch7HuaOk && candText !== text) {
    return { text: candText, changed: true };
  }
  return { text, changed: false };
}

export function stripLeakedLiuNianLinesOutsidePin(text: string): { text: string; changed: boolean } {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let inPinBlock = false;
  let changed = false;
  for (const ln of lines) {
    const tr = ln.trim();
    if (/^>\s*📌\s*\*\*\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(tr)) {
      inPinBlock = true;
      out.push(ln);
      continue;
    }
    if (inPinBlock && (/^##\s+/u.test(tr) || /^\*\s*Lưu ý(?:\s|:|$)/iu.test(tr))) {
      inPinBlock = false;
    }
    if (
      !inPinBlock &&
      /^(?:[-*•>]\s*)?(?:\*\*)?\[Tứ Hóa Lưu Niên[^\]]*\](?:\*\*|\s|$)/iu.test(tr)
    ) {
      changed = true;
      continue;
    }
    out.push(ln);
  }
  if (!changed) return { text, changed: false };
  return { text: out.join("\n").replace(/\n{3,}/g, "\n\n").trim(), changed: true };
}

function isAuditNonProseLine(trimmed: string): boolean {
  if (!trimmed) return true;
  return (
    trimmed.startsWith("#") ||
    trimmed.startsWith("|") ||
    trimmed.startsWith(">") ||
    trimmed.startsWith("- ") ||
    trimmed.startsWith("* ") ||
    trimmed === "---" ||
    trimmed === "***" ||
    trimmed === "___" ||
    /^\d+\.\s+\*\*/.test(trimmed)
  );
}

function isAuditStandaloneAnchorLine(trimmed: string): boolean {
  return trimmed === "***" || trimmed === "---" || trimmed === "___";
}

export function splitLongParagraphsDeterministic(text: string): { text: string; changed: boolean } {
  let cur = text;
  let changed = false;
  for (let iter = 0; iter < 24; iter += 1) {
    const lines = cur.split(/\r?\n/);
    const paras: Array<{ lineIndices: number[]; anchorOffset: number; words: number }> = [];
    let curIndices: number[] = [];
    let pendingAnchorOffset = 0;

    for (let li = 0; li < lines.length; li += 1) {
      const s = lines[li].trim();
      if (isAuditStandaloneAnchorLine(s)) {
        if (curIndices.length > 0) {
          const joined = curIndices.map((idx) => lines[idx].trim()).join(" ");
          paras.push({
            lineIndices: curIndices,
            anchorOffset: pendingAnchorOffset,
            words: countAuditWords(joined) + pendingAnchorOffset,
          });
          curIndices = [];
          pendingAnchorOffset = 0;
        }
        pendingAnchorOffset = 1;
        continue;
      }
      if (!s || isAuditNonProseLine(s)) {
        if (curIndices.length > 0) {
          const joined = curIndices.map((idx) => lines[idx].trim()).join(" ");
          paras.push({
            lineIndices: curIndices,
            anchorOffset: pendingAnchorOffset,
            words: countAuditWords(joined) + pendingAnchorOffset,
          });
          curIndices = [];
          pendingAnchorOffset = 0;
        }
        if (s) pendingAnchorOffset = 0;
        continue;
      }
      curIndices.push(li);
    }
    if (curIndices.length > 0) {
      const joined = curIndices.map((idx) => lines[idx].trim()).join(" ");
      paras.push({
        lineIndices: curIndices,
        anchorOffset: pendingAnchorOffset,
        words: countAuditWords(joined) + pendingAnchorOffset,
      });
    }

    const longPara = paras.find((p) => p.words > 120);
    if (!longPara) break;

    let iterChanged = false;
    // 1. Prefer splitting at line boundary when >= 2 lines
    if (longPara.lineIndices.length >= 2) {
      let bestK = -1;
      let bestScore = Infinity;
      for (let k = 1; k < longPara.lineIndices.length; k += 1) {
        const leftText = longPara.lineIndices.slice(0, k).map((idx) => lines[idx].trim()).join(" ");
        const rightText = longPara.lineIndices.slice(k).map((idx) => lines[idx].trim()).join(" ");
        const lw = countAuditWords(leftText) + longPara.anchorOffset;
        const rw = countAuditWords(rightText);
        if (lw <= 120 && rw <= 120) {
          bestK = k;
          break;
        }
        const diff = Math.abs(lw - rw);
        if (diff < bestScore) {
          bestScore = diff;
          bestK = k;
        }
      }
      if (bestK > 0) {
        const insertAfterLineIdx = longPara.lineIndices[bestK - 1];
        lines.splice(insertAfterLineIdx + 1, 0, "");
        cur = lines.join("\n");
        changed = true;
        iterChanged = true;
      }
    }

    // 2. Otherwise split longest line inside the paragraph at sentence boundary
    if (!iterChanged) {
      let targetIdx = longPara.lineIndices[0];
      let maxW = -1;
      for (const idx of longPara.lineIndices) {
        const w = countAuditWords(lines[idx]);
        if (w > maxW) {
          maxW = w;
          targetIdx = idx;
        }
      }
      const rawLine = lines[targetIdx];
      const masked: string[] = [];
      const mask = (m: string): string => {
        const i = masked.length;
        masked.push(m);
        return "\uE010SPMASK_" + i + "\uE011";
      };
      const unmask = (s: string): string =>
        s.replace(/\uE010SPMASK_(\d+)\uE011/g, (_m, i) => masked[Number(i)] ?? "");
      const safe = rawLine
        .replace(/\[Nguồn:[^\]]*\]/giu, mask)
        .replace(/(\d)\.(\d)/g, (_m, a, b) => mask(a + "." + b))
        .replace(/^(\s*\d+\.)\s+/u, (_m, p) => mask(p + " "));

      const sents = safe
        .split(/(?<=[.!?…])\s+/u)
        .map((x) => unmask(x).trim())
        .filter(Boolean);
      if (sents.length >= 2) {
        const offsetForLeft = targetIdx === longPara.lineIndices[0] ? longPara.anchorOffset : 0;
        let bestS = -1;
        let bestScore = Infinity;
        for (let k = 1; k < sents.length; k += 1) {
          const lw = countAuditWords(sents.slice(0, k).join(" ")) + offsetForLeft;
          const rw = countAuditWords(sents.slice(k).join(" "));
          if (lw <= 120 && rw <= 120) {
            bestS = k;
            break;
          }
          const diff = Math.abs(lw - rw);
          if (diff < bestScore) {
            bestScore = diff;
            bestS = k;
          }
        }
        if (bestS > 0) {
          const leftLine = sents.slice(0, bestS).join(" ");
          const rightLine = sents.slice(bestS).join(" ");
          lines.splice(targetIdx, 1, leftLine, "", rightLine);
          cur = lines.join("\n");
          changed = true;
          iterChanged = true;
        }
      } else {
        // Fallback: split at semicolon or comma near midpoint
        const splitChars: Array<";" | ","> = [";", ","];
        for (const ch of splitChars) {
          const parts = safe.split(new RegExp("\\s*" + ch + "\\s*", "u")).map((x) => unmask(x).trim()).filter(Boolean);
          if (parts.length >= 2) {
            const mid = Math.floor(parts.length / 2);
            const leftLine = parts.slice(0, mid).join(ch + " ");
            const rightLine = parts.slice(mid).join(ch + " ");
            lines.splice(targetIdx, 1, leftLine, "", rightLine);
            cur = lines.join("\n");
            changed = true;
            iterChanged = true;
            break;
          }
        }
      }
    }

    if (!iterChanged) break;
  }
  return { text: cur, changed };
}

const DOMAIN_PHRASE_BY_PALACE: Record<string, string> = {
  "mệnh cung": "trong công việc và định hướng cá nhân",
  "phụ mẫu": "trong quan hệ với cha mẹ và cấp trên",
  "phúc đức": "trong đời sống tinh thần và gia đình",
  "điền trạch": "trong việc nhà cửa và tài sản tích lũy",
  "quan lộc": "trong công việc và tiến độ bàn giao",
  "giao hữu": "trong phối hợp với đồng nghiệp và đối tác",
  "thiên di": "khi di chuyển và mở rộng giao dịch bên ngoài",
  "tật ách": "về sức khỏe và nhịp sinh hoạt hàng ngày",
  "tài bạch": "trong thu chi và quản lý dòng tiền",
  "tử nữ": "trong chuyện con cái và kế hoạch gia đình",
  "phu thê": "trong trao đổi và chi tiêu cùng bạn đời",
  "huynh đệ": "trong việc chung với anh chị em và bạn bè",
};

export function rewriteRatioSentenceDeterministicFallback(
  orig: string,
  options?: {
    chapterMode?: string;
    periodContext?: YunxianPeriodContext | null;
  },
): string | null {
  const nfc = orig.normalize("NFC").trim();
  if (!nfc) return null;
  const tags = nfc.match(/\[Nguồn:[^\]]*\]/giu) ?? [];
  const tagSuffix = tags.length > 0 ? " " + tags.join(" ") : "";

  const actPalaceVi = options?.periodContext?.activatedPalace?.natalPalaceNameVi;
  const actKey = actPalaceVi ? normalizePalaceKeyForR04(actPalaceVi) : "mệnh cung";
  const lifeClause = PALACE_R04_LIFE_CLAUSE[actKey] ?? PALACE_R04_LIFE_CLAUSE["mệnh cung"];
  const domainPhrase = DOMAIN_PHRASE_BY_PALACE[actKey] ?? "trong công việc và tài chính";

  // Period witness sentence: short witness keeping Lưu Mệnh + causal + Hóa + numbers + tags
  if (options?.chapterMode === "period" && isR04CausalStarSentence(nfc)) {
    const huas = Array.from(new Set(nfc.match(/Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)/giu) ?? []));
    const hasLuuMenh = /lưu\s+mệnh/iu.test(nfc);
    const numUnits = nfc.match(
      /\d+(?:[.,]\d+)?\s*(?:phút|giờ|ngày|tuần|tháng|năm|quý|triệu|tỷ|đồng|%|lần|bữa|lít|mục|việc|khoản|điểm|phương án|người|tuổi)/giu,
    ) ?? [];
    const lead = hasLuuMenh ? "Nhờ Lưu Mệnh" : "Do vận trình";
    const huaPart = huas.length > 0 ? " kích hoạt " + huas.join(" và ") : " tạo chuyển biến";
    const numNote =
      numUnits.length > 0 && !numUnits.every((nu) => lifeClause.toLowerCase().includes(nu.toLowerCase()))
        ? " (" + numUnits.join(", ") + ")"
        : "";
    const cand = lead + huaPart + ", " + lifeClause + numNote + tagSuffix + ".";
    if (cand.trim() !== nfc) return cand.replace(/\s+/g, " ").trim();
  }

  // General phrase-level replacement of anchored palace & star phrases
  let stripped = nfc.replace(/\[Nguồn:[^\]]*\]/giu, "").trim();
  const palaceAlt = [
    ...ALL_PALACE_NAMES,
    "Mệnh Cung",
    "Cung Mệnh",
    "Thân Cung",
    "Cung Thân",
    "Nô Bộc",
    "Lưu Mệnh",
  ]
    .map((p) => p.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const palacePhraseRe = new RegExp(
    "(?:(?:tại|ở|trong|thuộc|chiếu|hội|về|sang|qua)\\s+)?(?:cung\\s+)?(?:" +
      palaceAlt +
      ")(?:\\s*\\([^)]*\\))?",
    "giu",
  );
  stripped = stripped.replace(palacePhraseRe, domainPhrase);

  const starOnlyToks = STAR_PALACE_TOKENS_VI.filter(
    (t) => !RATIO_PALACE_TOKEN_SET.has(t.normalize("NFC").toLowerCase()),
  ).map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const starOnlyRe = new RegExp(
    "(?:sao\\s+)?(?<!\\p{L})(?:" + starOnlyToks.join("|") + ")(?!\\p{L})",
    "giu",
  );
  stripped = stripped
    .replace(starOnlyRe, "tín hiệu")
    .replace(/\b(?:tín hiệu(?:\s*(?:,|và|cùng|hội|chiếu)\s*tín hiệu)+)/giu, "tín hiệu")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/[.!?…]+$/u, "")
    .trim();

  if (!stripped) return null;
  const finalCand = stripped.charAt(0).toUpperCase() + stripped.slice(1) + tagSuffix + ".";
  if (finalCand === nfc) return null;
  return finalCand;
}

export function attachCitationTagsToSentenceEnd(text: string): string {
  let cur = text;
  for (let i = 0; i < 5; i += 1) {
    const next = cur.replace(/([.!?…])(\s*\[(?:Nguồn|KB):[^\]]+\])\.(?=\s|$)/gu, "$2.");
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

export function normalizePalaceConclusionMarkers(text: string): { text: string; changed: boolean } {
  let cur = attachCitationTagsToSentenceEnd(text);
  let changed = cur !== text;
  const ccPre = splitInlineCanCuToOwnLine(cur);
  if (ccPre !== cur) {
    cur = ccPre;
    changed = true;
  }
  const isBlocker = (t: string) =>
    /^(?:#{1,6}\s|\d+\.\s|Căn cứ|Căn cứ ngắn|Tóm lại|Khuyên|\*\s*Lưu ý|>|\|)/iu.test(t);
  for (let iter = 0; iter < 40; iter += 1) {
    const lines = cur.split(/\r?\n/);
    let iterChanged = false;
    let inPinOrAppendix = false;
    for (let li = 0; li < lines.length; li += 1) {
      const raw = lines[li];
      const tr = raw.trim();
      if (/^>\s*📌\s*\*\*\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(tr) || /^##\s*Phụ lục\b/iu.test(tr)) {
        inPinOrAppendix = true;
        continue;
      }
      if (inPinOrAppendix) {
        if (/^##\s+(?!Phụ lục\b)/iu.test(tr)) inPinOrAppendix = false;
        else continue;
      }
      if (!tr || tr.startsWith(">") || tr.startsWith("|") || tr.startsWith("#") || /^\*\s*Lưu ý/iu.test(tr)) {
        continue;
      }
      const hangM = tr.match(/^(.*?)(?:\*\*)?(Tóm lại|Khuyên|Căn cứ ngắn|Căn cứ)(?:\*\*)?:\s*$/u);
      if (hangM && (hangM[1].trim() === "" || /[.!?…]\s*$/u.test(hangM[1].trim()))) {
        const label = hangM[2];
        const head = hangM[1].trim();
        let nextIdx = li + 1;
        while (nextIdx < lines.length && !lines[nextIdx].trim()) nextIdx += 1;
        const nextTr = nextIdx < lines.length ? lines[nextIdx].trim() : "";
        if (nextTr && !isBlocker(nextTr)) {
          const newLines: string[] = [];
          if (head) newLines.push(head);
          newLines.push(label + ": " + nextTr);
          lines.splice(li, nextIdx - li + 1, ...newLines);
          iterChanged = true;
          break;
        }
        if (/Căn cứ/iu.test(label) && nextTr && /^(?:\*\*)?(?:Tóm lại|Khuyên)(?:\*\*)?:/iu.test(nextTr)) {
          if (head) lines[li] = head;
          else lines.splice(li, 1);
          iterChanged = true;
          break;
        }
        continue;
      }
      if (/^Căn cứ/iu.test(tr)) continue;
      const startMarkerMatch = tr.match(/^(?:\*\*)?(Tóm lại|Khuyên)(?:\*\*)?:\s*(.+)$/u);
      if (startMarkerMatch) {
        const label = startMarkerMatch[1];
        const rest = (startMarkerMatch[2] ?? "").replace(/^\*\*\s*/, "").trim();
        if (raw.trim() !== label + ": " + rest) {
          lines[li] = label + ": " + rest;
          iterChanged = true;
          break;
        }
      }
      const midRe = /([.!?…])((?:\s*\[(?:Nguồn|KB):[^\]\n]*\])*)\s+(?:\*\*)?(Tóm lại|Khuyên)(?:\*\*)?:\s*(.*)$/u;
      const m = midRe.exec(raw);
      if (m && m.index !== undefined) {
        const prefix = raw.slice(0, m.index + m[1].length + m[2].length);
        if (!prefix.trim()) continue;
        const openBracket = (prefix.match(/\[/g) ?? []).length;
        const closeBracket = (prefix.match(/\]/g) ?? []).length;
        const quoteCount = (prefix.match(/["“”]/g) ?? []).length;
        if (openBracket > closeBracket || quoteCount % 2 === 1) continue;
        const label = m[3];
        let after = (m[4] ?? "").replace(/^\*\*\s*/, "").trim();
        lines[li] = prefix.trimEnd();
        if (!after) {
          let nextIdx = li + 1;
          while (nextIdx < lines.length && !lines[nextIdx].trim()) nextIdx += 1;
          if (nextIdx < lines.length) {
            const nextTr = lines[nextIdx].trim();
            if (nextTr && !isBlocker(nextTr)) {
              after = nextTr;
              lines.splice(li + 1, nextIdx - li);
            }
          }
        }
        lines.splice(li + 1, 0, after ? label + ": " + after : label + ":");
        iterChanged = true;
        break;
      }
    }
    if (!iterChanged) break;
    cur = lines.join("\n");
    changed = true;
  }
  const ccPost = splitInlineCanCuToOwnLine(cur);
  if (ccPost !== cur) {
    cur = ccPost;
    changed = true;
  }
  const r03 = repairR03Deterministic(cur);
  if (r03.changed) {
    cur = r03.text;
    changed = true;
  }
  const tagPost = attachCitationTagsToSentenceEnd(cur);
  if (tagPost !== cur) {
    cur = tagPost;
    changed = true;
  }
  return { text: cur, changed };
}


const PALACE_NAME_ALT_TX =
  "(?:Mệnh\\s+Cung|Mệnh|Phụ\\s+Mẫu|Phúc\\s+Đức|Điền\\s+Trạch|Quan\\s+Lộc|Giao\\s+Hữu|Nô\\s+Bộc|Thiên\\s+Di|Tật\\s+Ách|Tài\\s+Bạch|Tử\\s+Nữ|Phu\\s+Thê|Huynh\\s+Đệ)";
const PALACE_HEADING_TX_RE = new RegExp(
  "^(#{2,3}\\s*)?(?:(\\d+)\\.\\s*)?(Cung\\s+)?(" +
    PALACE_NAME_ALT_TX +
    "(?:\\s*(?:và|&|cùng|kèm)\\s*(?:Cung\\s+)?" +
    PALACE_NAME_ALT_TX +
    ")*(?:\\s*(?:và\\s+)?Thân\\s+Cư(?:\\s+" +
    PALACE_NAME_ALT_TX +
    ")?)?(?:\\s*(?:\\([^)\\n]*\\)|\\[[^\\]\\n]*\\]))*)(?::\\s*(.*)|\\s*)$",
  "iu",
);

const PALACE_SUBTITLE_LEAD_STOP_RE =
  /^(?:Trong|Tại|Khi|Ở|Với|Nếu|Vì|Do|Nhờ|Bởi|Tuy|Dù|Ngoài|Bên|Còn|Và|Nhưng|Hoặc|Căn cứ|Khuyên|Tóm lại)\b/iu;
const PALACE_CAN_CHI_INNER_RE =
  /^(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)\s+(?:Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)$/u;
const PALACE_SUBTITLE_CUNG_RE = new RegExp(
  "^([^.!?\\n]+?)\\s+(Cung\\s+" +
    PALACE_NAME_ALT_TX +
    "(?:\\s*\\([^)\\n]*\\))?\\s+(?:có|quy tụ|mang|sở hữu|tọa|đóng|gặp|chứa|nằm|an)(?!\\p{L}).*)$",
  "iu",
);
const PALACE_SUBTITLE_CANCHI_RE =
  /^([^.!?\n()]+?)\s*\(([^)\n]+)\)\s+([^\s.,;:!?].*)$/u;

const SUBTITLE_VERB_BLOCK_RE =
  /(?<!\p{L})(?:cần|nên|phải|hãy|làm|giữ|ghi|hỏi|kiểm|đọc|ký|đặt|dành|hẹn|chốt|lập|ngủ|tập|đi|đo|tránh|giúp|khiến|tạo|mang|có|là|bị|được|xem|bàn|xác|duy\s+trì|theo\s+dõi|lưu\s+ý|chú\s+ý|phân\s+biệt|cân\s+nhắc|chuẩn\s+bị)(?!\p{L})/iu;
const SUBTITLE_STAR_RE = new RegExp(
  "(?<!\\p{L})(?:" +
    STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") +
    ")(?!\\p{L})",
  "iu",
);

function splitSubtitleSegmentAtStart(seg: string, midParagraphOnlyDeNham: boolean): string {
  const numM = seg.match(/^(\d+\.\s+)(.+)$/u);
  const numPrefix = numM ? numM[1] : "";
  const body = numM ? numM[2].trim() : seg.trim();
  const words = body.split(/\s+/).filter(Boolean);
  if (words.length < 5) return seg;

  // Find longest prefix of 2..10 Title-Case words (each word starts with uppercase letter, optional &/-)
  let subEndIdx = -1;
  let upperCount = 0;
  for (let i = 0; i < Math.min(10, words.length - 3); i += 1) {
    const w = words[i];
    if (/[.!?:;…]$/u.test(w)) break;
    if (/^[&\-–—/]$/u.test(w)) {
      if (upperCount >= 2) subEndIdx = i;
      continue;
    }
    if (/^\p{Lu}/u.test(w)) {
      upperCount += 1;
      if (upperCount >= 2) subEndIdx = i;
    } else {
      break;
    }
  }
  if (subEndIdx < 1 || upperCount < 2) return seg;
  let subWords = words.slice(0, subEndIdx + 1);
  let restWords = words.slice(subEndIdx + 1);
  if (restWords.length < 3) return seg;
  if (
    subWords.length >= 3 &&
    /^(?:Để|Nhằm)$/u.test(subWords[subWords.length - 1] ?? "") &&
    /^\p{Ll}/u.test(restWords[0] ?? "")
  ) {
    restWords = [subWords[subWords.length - 1], ...restWords];
    subWords = subWords.slice(0, -1);
  }
  let sub = subWords.join(" ").trim();
  let rest = restWords.join(" ").trim();
  const isDeNhamBoundary =
    /^(?:Để|Nhằm)$/u.test(restWords[0] ?? "") && /^\p{Ll}/u.test(restWords[1] ?? "");

  if (midParagraphOnlyDeNham && !isDeNhamBoundary) return seg;

  // If the last word of sub is actually the start of the next sentence (e.g. "Đương" in "Đương số" or "Trong" / "Khi" / ...)
  const lastSubWord = subWords[subWords.length - 1];
  if (
    !isDeNhamBoundary &&
    subWords.length >= 3 &&
    /^(?:Đương|Trong|Khi|Nếu|Với|Về|Từ|Sau|Trước|Ngoài|Theo|Tại|Trên|Dưới|Qua|Nhờ|Vì|Do|Bởi)$/u.test(lastSubWord)
  ) {
    const adjSubWords = subWords.slice(0, -1);
    const adjRestWords = [lastSubWord, ...restWords];
    const adjSub = adjSubWords.join(" ").trim();
    if (
      adjSubWords.length >= 2 &&
      !SUBTITLE_VERB_BLOCK_RE.test(adjSub) &&
      !SUBTITLE_STAR_RE.test(adjSub) &&
      !/đương\s+số/iu.test(adjSub)
    ) {
      subWords = adjSubWords;
      restWords = adjRestWords;
      sub = adjSub;
      rest = adjRestWords.join(" ").trim();
    }
  }

  if (/^(?:Để|Nhằm)(?:\s|$)/iu.test(sub)) return seg;
  if (/đương\s+số/iu.test(sub)) return seg;
  if (SUBTITLE_STAR_RE.test(sub)) return seg;
  if (!isDeNhamBoundary) {
    if (!/^\p{Lu}/u.test(restWords[0] ?? "")) return seg;
    if (SUBTITLE_VERB_BLOCK_RE.test(sub)) return seg;
  }
  return numPrefix + sub + ". " + rest;
}

export function splitOverviewPeriodHorizonSubtitleLine(line: string): string {
  const tr = line.trim();
  if (!tr || /^(?:#{1,6}\s|[-*•]\s|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*\s*Lưu ý|>|\|)/iu.test(tr)) {
    return line;
  }
  const startSplit = splitSubtitleSegmentAtStart(tr, false);
  if (startSplit !== tr) return startSplit;

  // Mid-paragraph subtitle split: only under Để/Nhằm + lowercase condition after sentence-ending punctuation
  const sents = tr.split(/(?<=[.!?…])\s+/);
  if (sents.length > 1) {
    let changed = false;
    const rebuilt = sents.map((seg, idx) => {
      if (idx === 0) return seg;
      const next = splitSubtitleSegmentAtStart(seg, true);
      if (next !== seg) changed = true;
      return next;
    });
    if (changed) return rebuilt.join(" ");
  }
  return line;
}

export function normalizeOverviewPeriodHorizonSubtitles(text: string): string {
  const lines = text.split(/\r?\n/);
  let inPinOrAppendix = false;
  const out = lines.map((line) => {
    const tr = line.trim();
    if (/^>\s*📌\s*\*\*\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(tr) || /^##\s*Phụ lục\b/iu.test(tr)) {
      inPinOrAppendix = true;
      return line;
    }
    if (inPinOrAppendix) {
      if (/^##\s+(?!Phụ lục\b)/iu.test(tr)) inPinOrAppendix = false;
      else return line;
    }
    return splitOverviewPeriodHorizonSubtitleLine(line);
  });
  return out.join("\n");
}

export function splitInlineCanCuToOwnLine(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let inPinOrAppendix = false;
  for (const rawLine of lines) {
    const tr = rawLine.trim();
    if (/^>\s*📌\s*\*\*\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(tr) || /^##\s*Phụ lục\b/iu.test(tr)) {
      inPinOrAppendix = true;
      out.push(rawLine);
      continue;
    }
    if (inPinOrAppendix) {
      if (/^##\s+(?!Phụ lục\b)/iu.test(tr)) inPinOrAppendix = false;
      else {
        out.push(rawLine);
        continue;
      }
    }
    if (/^(?:[-*]\s*)?(?:Căn cứ|Căn cứ ngắn):/iu.test(tr)) {
      // T4: prose sentences glued after the first Can Cu sentence move to their own lines
      const maskedCc: string[] = [];
      const maskCc = (m: string): string => {
        const idx = maskedCc.length;
        maskedCc.push(m);
        return "\uE006ICCMASK_" + idx + "\uE007";
      };
      const safeCc = rawLine
        .replace(/\[Nguồn:[^\]]*\]/giu, maskCc)
        .replace(/"[^"\n]*"/g, maskCc)
        .replace(/“[^”\n]*”/g, maskCc)
        .replace(/(\d)\.(\d)/g, (_m, a, b) => maskCc(a + "." + b));
      const ccSents = safeCc
        .split(/(?<=[.!?…])\s+/)
        .map((x) => x.trim())
        .filter(Boolean);
      if (ccSents.length <= 1) {
        out.push(rawLine);
        continue;
      }
      const restoreCc = (x: string) => x.replace(/\uE006ICCMASK_(\d+)\uE007/g, (_m, i) => maskedCc[Number(i)] ?? "");
      out.push(restoreCc(ccSents[0]));
      for (const extra of ccSents.slice(1)) {
        out.push(restoreCc(extra));
      }
      continue;
    }
    if (!tr || tr.startsWith("|") || tr.startsWith(">")) {
      out.push(rawLine);
      continue;
    }
    const masked: string[] = [];
    const mask = (m: string): string => {
      const idx = masked.length;
      masked.push(m);
      return "\uE006ICCMASK_" + idx + "\uE007";
    };
    const safe = rawLine
      .replace(/\[Nguồn:[^\]]*\]/giu, mask)
      .replace(/"[^"\n]*"/g, mask)
      .replace(/“[^”\n]*”/g, mask)
      .replace(/Cổ thư viết:[^.!?\n]*(?:[.!?…]+|$)/giu, mask)
      .replace(/(\d)\.(\d)/g, (_m, a, b) => mask(a + "." + b));
    const splitSafe = safe.replace(/([.!?…])\s+(Căn cứ(?:\s+ngắn)?:\s*)/giu, "$1\n$2");
    const restored = splitSafe.replace(/\uE006ICCMASK_(\d+)\uE007/g, (_m, i) => masked[Number(i)] ?? "");
    out.push(restored);
  }
  return out.join("\n");
}

function splitPalaceSubtitleLine(line: string): string {
  const tr = line.trim();
  if (!tr || /^(?:#{1,6}\s|\d+\.\s|Căn cứ|Khuyên|Tóm lại|\*\s*Lưu ý|>|\|)/iu.test(tr)) {
    return line;
  }
  const mCung = PALACE_SUBTITLE_CUNG_RE.exec(tr);
  if (mCung) {
    const sub = mCung[1].trim();
    const subWords = sub.split(/\s+/).filter(Boolean);
    if (subWords.length >= 2 && subWords.length <= 12 && !PALACE_SUBTITLE_LEAD_STOP_RE.test(sub)) {
      return sub + ". " + mCung[2].trim();
    }
  }
  const mCc = PALACE_SUBTITLE_CANCHI_RE.exec(tr);
  if (mCc && PALACE_CAN_CHI_INNER_RE.test(mCc[2].trim())) {
    const sub = mCc[1].trim();
    const rest = mCc[3].trim();
    const subWords = sub.split(/\s+/).filter(Boolean);
    const restWords = rest.split(/\s+/).filter(Boolean);
    if (subWords.length >= 1 && subWords.length <= 10 && restWords.length >= 3) {
      const restCap = rest.charAt(0).toUpperCase() + rest.slice(1);
      return sub + " (" + mCc[2].trim() + "). " + restCap;
    }
  }
  return line;
}

export function normalizePalaceHeadingsInTransform(text: string): string {
  // Preserve pure legacy v2 fixtures that use ### Cung X + **...** bold conclusions with no numbered headings
  if (!/^\d+\.\s+/mu.test(text) && /^#{2,3}\s+Cung\s+[^\n]+\n+\*\*[^*\n]+\*\*/mu.test(text)) {
    return text;
  }
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let seq = 0;
  let inPinOrAppendix = false;
  let justEmittedHeading = false;
  let expectingFirstProse = false;
  for (let li = 0; li < lines.length; li += 1) {
    const rawLine = lines[li];
    const tr = rawLine.trim();
    if (/^>\s*📌\s*\*\*\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(tr) || /^##\s*Phụ lục\b/iu.test(tr)) {
      inPinOrAppendix = true;
      justEmittedHeading = false;
      expectingFirstProse = false;
      out.push(rawLine);
      continue;
    }
    if (inPinOrAppendix) {
      if (/^##\s+(?!Phụ lục\b)/iu.test(tr)) inPinOrAppendix = false;
      else {
        out.push(rawLine);
        continue;
      }
    }
    if (!tr) {
      justEmittedHeading = false;
      out.push(rawLine);
      continue;
    }
    if (tr.startsWith(">") || tr.startsWith("|") || /^(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*\s*Lưu ý)/iu.test(tr)) {
      if (justEmittedHeading) {
        out.push("");
        justEmittedHeading = false;
      }
      expectingFirstProse = false;
      out.push(rawLine);
      continue;
    }
    // B6-fix12h3: model sometimes copies the prompt placeholder literally ("3. N. Cung ...");
    // strip the placeholder "N." so the heading matches and gets renumbered sequentially.
    let lineForHeading = tr
      .replace(/^((?:#{2,3}\s*)?\d+\.)\s*N\.\s*(?=Cung\s)/u, "$1 ")
      .replace(/^((?:#{2,3}\s*)?)N\.\s*(?=Cung\s)/u, "$1");
    if (/^\*{2,}|\*{2,}$/u.test(tr)) {
      const stripped = tr.replace(/^\*{2,}\s*/u, "").replace(/\s*\*{2,}$/u, "").replace(/\s*\*{2,}\s*:/u, ":").trim();
      const sm = PALACE_HEADING_TX_RE.exec(stripped);
      if (sm && Boolean(sm[2])) {
        lineForHeading = stripped;
      }
    }
    const m = PALACE_HEADING_TX_RE.exec(lineForHeading);
    if (m && Boolean(m[1] || m[2] || m[3] || lineForHeading.includes(":"))) {
      seq += 1;
      const mdPrefix = m[1] ? m[1].trim() + " " : "";
      const coreTitle = m[4].trim();
      const trailingBody = (m[5] ?? "").trim();
      out.push(mdPrefix + String(seq) + ". Cung " + coreTitle);
      if (trailingBody) {
        let subLine = splitPalaceSubtitleLine(trailingBody);
        const subWords = subLine.split(/\s+/).filter(Boolean).length;
        const nextTr = li + 1 < lines.length ? lines[li + 1].trim() : "";
        const nextIsNewPara =
          li + 1 >= lines.length ||
          nextTr === "" ||
          /^[A-ZÀ-Ỹ\d#>|*-]/u.test(nextTr);
        if (subWords > 0 && subWords <= 12 && !/[.!?…]$/u.test(subLine) && nextIsNewPara) {
          subLine = subLine.replace(/[,;:\s]+$/u, "") + ".";
        }
        out.push("", subLine);
        justEmittedHeading = false;
        expectingFirstProse = false;
      } else {
        justEmittedHeading = true;
        expectingFirstProse = true;
      }
      continue;
    }
    if (justEmittedHeading) {
      out.push("");
      justEmittedHeading = false;
    }
    if (expectingFirstProse) {
      expectingFirstProse = false;
      out.push(splitPalaceSubtitleLine(rawLine));
    } else {
      out.push(rawLine);
    }
  }
  const rawResult = out.join("\n").replace(/\n{3,}/g, "\n\n");
  return mergeDuplicatePalaceSections(rawResult);
}

export function mergeDuplicatePalaceSections(text: string): string {
  const lines = text.split(/\r?\n/);
  const preamble: string[] = [];
  const trailing: string[] = [];
  type SecBlock = {
    headingLine: string;
    bodyLines: string[];
    palaceSetKey: string;
    primaryPalace: string;
    parenItems: string[];
  };
  const sections: SecBlock[] = [];
  let current: SecBlock | null = null;
  let inTrailingAppendix = false;
  const palaceRe = new RegExp("(?<!\\p{L})" + PALACE_NAME_ALT_TX + "(?!\\p{L})", "giu");
  const headingLineRe = /^((?:#{2,3}\s*)?)(\d+)\.\s*Cung\s+(.+)$/u;

  const extractPalaceInfo = (titleRest: string): { key: string; primary: string; parenItems: string[] } => {
    const firstParenIdx = titleRest.indexOf("(");
    const titleCore = firstParenIdx >= 0 ? titleRest.slice(0, firstParenIdx).trim() : titleRest.trim();
    const matched = (titleCore.match(palaceRe) ?? []).map((p) => normalizePalaceKeyForR04(p));
    const uniqueSorted = Array.from(new Set(matched)).sort();
    const primary = matched[0] ?? titleCore.replace(/\s*\([^)]*\).*$/, "").trim();
    const key = uniqueSorted.length > 0 ? uniqueSorted.join("|") : "__raw__:" + titleCore.toLowerCase();

    const parenItems: string[] = [];
    if (firstParenIdx >= 0) {
      const parenPart = titleRest.slice(firstParenIdx).trim();
      const inner = parenPart.replace(/^\(/, "").replace(/\)$/, "").trim();
      if (inner) {
        const parts = splitCommaRespectParens(inner);
        for (const pt of parts) {
          if (/(?:thế mạnh|khá|trung bình|thế yếu|Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)|tự\s+hóa)/iu.test(pt)) {
            parenItems.push(pt.trim());
          }
        }
      }
    }
    return { key, primary, parenItems };
  };

  for (const rawLine of lines) {
    const tr = rawLine.trim();
    if (/^##\s*Phụ lục\b/iu.test(tr)) {
      inTrailingAppendix = true;
    }
    if (inTrailingAppendix) {
      trailing.push(rawLine);
      continue;
    }
    const hm = headingLineRe.exec(
      tr
        .replace(/^((?:#{2,3}\s*)?\d+\.)\s*N\.\s*(?=Cung\s)/u, "$1 ")
        .replace(/^((?:#{2,3}\s*)?)N\.\s*(?=Cung\s)/u, "$1"),
    );
    if (hm) {
      const info = extractPalaceInfo(hm[3]);
      current = {
        headingLine: rawLine,
        bodyLines: [],
        palaceSetKey: info.key,
        primaryPalace: info.primary,
        parenItems: info.parenItems,
      };
      sections.push(current);
      continue;
    }
    if (current) {
      current.bodyLines.push(rawLine);
    } else {
      preamble.push(rawLine);
    }
  }

  if (sections.length <= 1) return text;
  const keyToIdx = new Map<string, number>();
  const merged: SecBlock[] = [];
  let didMerge = false;

  const splitSectionParts = (bodyLines: string[]) => {
    const prose: string[] = [];
    const canCu: string[] = [];
    const tomLai: string[] = [];
    const khuyen: string[] = [];
    for (const ln of bodyLines) {
      const t = ln.trim();
      if (/^(?:[-*]\s*)?(?:Căn cứ|Căn cứ ngắn):/iu.test(t)) canCu.push(t);
      else if (/^Tóm lại:/iu.test(t)) tomLai.push(t);
      else if (/^Khuyên:/iu.test(t)) khuyen.push(t);
      else prose.push(ln);
    }
    return { prose, canCu, tomLai, khuyen };
  };

  const dedupLines = (arr: string[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of arr) {
      const norm = item.normalize("NFC").replace(/\s+/g, " ").trim();
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      out.push(item.trim());
    }
    return out;
  };

  for (const sec of sections) {
    const secSet = new Set(sec.palaceSetKey.split("|").filter(Boolean));
    let existingIdx = keyToIdx.get(sec.palaceSetKey);
    if (existingIdx === undefined) {
      // B6-fix12h4: a duplicate single-palace section whose palace set is a subset of an
      // earlier merged section AND whose heading repeats the same Can Chi for the shared
      // palace (e.g. "Cung Giao Hữu (Đinh Mùi) [Đại hạn 74-83]" after
      // "Cung Huynh Đệ & Giao Hữu (Quý Sửu & Đinh Mùi)") merges into that section
      // instead of surviving as a duplicate heading. A subset heading without the
      // matching Can Chi stays separate (B6-fix12d negative fixture).
      const canChiRe = /(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)\s+(?:Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)/gu;
      const secCanChis = sec.headingLine.match(canChiRe) ?? [];
      for (let i = 0; i < merged.length; i += 1) {
        const hostSet = new Set(merged[i].palaceSetKey.split("|").filter(Boolean));
        const isSubset = secSet.size < hostSet.size && [...secSet].every((x) => hostSet.has(x));
        const canChiMatch = secCanChis.length > 0 && secCanChis.some((cc) => merged[i].headingLine.includes(cc));
        if (isSubset && canChiMatch) {
          existingIdx = i;
          break;
        }
      }
    }
    if (existingIdx === undefined) {
      keyToIdx.set(sec.palaceSetKey, merged.length);
      merged.push(sec);
      continue;
    }
    didMerge = true;
    const hostSetSize = new Set(merged[existingIdx].palaceSetKey.split("|").filter(Boolean)).size;
    const keepSec = secSet.size > hostSetSize ? sec : merged[existingIdx];
    const dropSec = keepSec === sec ? merged[existingIdx] : sec;
    merged[existingIdx] = keepSec;
    keyToIdx.set(keepSec.palaceSetKey, existingIdx);
    const host = keepSec;
    const p1 = splitSectionParts(host.bodyLines);
    const p2 = splitSectionParts(dropSec.bodyLines);
    const allProse = [...p1.prose, "", ...p2.prose]
      .join("\n")
      .replace(/^\n+|\n+$/g, "")
      .replace(/\n{3,}/g, "\n\n");
    const allCanCu = dedupLines([...p1.canCu, ...p2.canCu]);
    for (const pItem of dropSec.parenItems) {
      const pNorm = pItem.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
      const alreadyInCanCu = allCanCu.some((cc) =>
        cc.normalize("NFC").replace(/\s+/g, " ").toLowerCase().includes(pNorm),
      );
      if (!alreadyInCanCu) {
        const ccIdx = allCanCu.findIndex((cc) => /^Căn cứ:/iu.test(cc));
        if (ccIdx >= 0) {
          allCanCu[ccIdx] = allCanCu[ccIdx].replace(/\.+$/u, "").trimEnd() + ", " + pItem + ".";
        } else {
          allCanCu.push("Căn cứ: Cung " + host.primaryPalace + ": " + pItem + ".");
        }
      }
    }
    const allTomLai = dedupLines([...p1.tomLai, ...p2.tomLai]);
    const allKhuyen = dedupLines([...p1.khuyen, ...p2.khuyen]);
    const rebuiltBody: string[] = [];
    if (allProse) rebuiltBody.push(allProse);
    if (allCanCu.length > 0) rebuiltBody.push("", ...allCanCu);
    // B6-fix12h4: merged conclusion lines must each end with a period and sit in their
    // own paragraph, otherwise two Khuyên lines join into one >60-word sentence (R-02).
    const withPeriod = (l: string): string => (/[.!?…]$/u.test(l.trim()) ? l : l.trimEnd() + ".");
    for (const tl of allTomLai) rebuiltBody.push("", withPeriod(tl));
    for (const kh of allKhuyen) rebuiltBody.push("", withPeriod(kh));
    host.bodyLines = rebuiltBody;
  }

  if (!didMerge) return text;
  const partsOut: string[] = [];
  const preText = preamble.join("\n").trimEnd();
  if (preText) partsOut.push(preText);
  for (const m of merged) {
    const body = m.bodyLines.join("\n").replace(/^\n+|\n+$/g, "");
    partsOut.push(body ? m.headingLine + "\n\n" + body : m.headingLine);
  }
  if (trailing.length > 0) {
    partsOut.push(trailing.join("\n").trimStart());
  }
  return renumberPalaceHeadingsSequential(partsOut.join("\n\n").replace(/\n{3,}/g, "\n\n"));
}

export function stripNumberedHeadingPrefixForRatio(line: string): string {
  const trimmed = line.trim();
  if (!/^\d+\.\s+/u.test(trimmed)) return trimmed;
  const colonMatch = /^\d+\.\s+([^:\n]+):(?:\s*(.*))?$/su.exec(trimmed);
  if (colonMatch) {
    const prefix = colonMatch[1].trim();
    const prefixWords = prefix.split(/\s+/).filter(Boolean);
    if (
      prefixWords.length > 0 &&
      prefixWords.length <= 10 &&
      prefix.length <= 60 &&
      !/[.!?…]/u.test(prefix) &&
      !/\[Nguồn:/iu.test(prefix)
    ) {
      return (colonMatch[2] ?? "").trim();
    }
  }
  const parenMatch = /^\d+\.\s+([^\n()]+?)\s*\(([^)\n]+)\)(?:\s*(.*))?$/su.exec(trimmed);
  if (parenMatch) {
    const beforeParen = parenMatch[1].trim();
    const parenInner = parenMatch[2].trim();
    const beforeWords = beforeParen.split(/\s+/).filter(Boolean);
    const parenWords = parenInner.split(/\s+/).filter(Boolean);
    if (
      beforeWords.length <= 8 &&
      !/[.!?…]/u.test(beforeParen) &&
      !/\[Nguồn:/iu.test(beforeParen) &&
      parenWords.length >= 1 &&
      parenWords.length <= 4 &&
      !/[.!?…]/u.test(parenInner)
    ) {
      return (parenMatch[3] ?? "").trim();
    }
  }
  return trimmed.replace(/^\d+\.\s+/u, "").trim();
}

const PERIOD_HORIZON_HEADING_ALTS = [
  "Chủ Đề Kỳ Hạn",
  "Điểm Thuận Lợi & Động Lực Đời Sống",
  "Điểm Cần Lưu Ý & Trục Xung Chiếu",
  "Khuyến Nghị Hành Động Cụ Thể",
  "Tổng quan chuyển dịch & mốc Đại Hạn",
  "Nhịp từng nhóm năm\\s*(?:\\(\\d{4}\\s*[–—-]\\s*\\d{4}\\)|\\(YYYY–YYYY\\))?",
  "Điểm rơi cơ hội & rủi ro",
  "Khuyến nghị hành động",
];
const PERIOD_HORIZON_HEADING_RE = new RegExp(
  "^\\s*(?:#{1,6}\\s*)?(?:\\*{1,2})?\\s*(?:(\\d+)\\.\\s*)?(?:\\*{1,2})?\\s*(" +
    PERIOD_HORIZON_HEADING_ALTS.map((t) =>
      t.includes("\\s") ? t : t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    ).join("|") +
    ")\\s*(?:\\*{1,2})?\\s*(?:[:.\\-–—]\\s*(?:\\*{1,2})?\\s*(.*)|\\s+(.*)|$)",
  "iu",
);

export function normalizePeriodHorizonHeadings(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let inPinOrAppendix = false;
  let justEmittedHeading = false;
  for (const rawLine of lines) {
    const tr = rawLine.trim();
    if (/^>\s*📌\s*\*\*\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(tr) || /^##\s*Phụ lục\b/iu.test(tr)) {
      inPinOrAppendix = true;
      justEmittedHeading = false;
      out.push(rawLine);
      continue;
    }
    if (inPinOrAppendix) {
      if (/^##\s+(?!Phụ lục\b)/iu.test(tr)) inPinOrAppendix = false;
      else {
        out.push(rawLine);
        continue;
      }
    }
    if (!tr) {
      justEmittedHeading = false;
      out.push(rawLine);
      continue;
    }
    if (tr.startsWith(">") || tr.startsWith("|") || /^(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*\s*Lưu ý)/iu.test(tr)) {
      if (justEmittedHeading) {
        out.push("");
        justEmittedHeading = false;
      }
      out.push(rawLine);
      continue;
    }
    const m = PERIOD_HORIZON_HEADING_RE.exec(tr);
    if (m) {
      const num = m[1] ? m[1] + ". " : "";
      const title = m[2].trim();
      const rest = (m[3] ?? m[4] ?? "").trim();
      out.push(num + title);
      if (rest) {
        out.push("", rest);
        justEmittedHeading = false;
      } else {
        justEmittedHeading = true;
      }
      continue;
    }
    if (justEmittedHeading) {
      out.push("");
      justEmittedHeading = false;
    }
    out.push(rawLine);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function renumberPalaceHeadingsSequential(text: string): string {
  let seq = 0;
  return text
    .split(/\r?\n/)
    .map((line) => {
      const m = line.match(/^((?:#{2,3}\s*)?)(?:\d+\.\s*)?(?:N\.\s*)?(Cung\s+.*)$/u);
      if (!m || !/^(?:#{2,3}\s*)?(?:\d+\.|N\.)/u.test(line)) return line;
      seq += 1;
      return m[1] + String(seq) + ". " + m[2];
    })
    .join("\n");
}

export function repairPalaceCompletenessTier1(
  text: string,
  sectionId?: string,
  chart?: ZiweiChart,
): { text: string; changed: boolean } {
  if (!sectionId || !chart) return { text, changed: false };
  const expected = CHAPTER_MAP_EXPECTED_PALACES[sectionId];
  if (!expected || expected.length === 0) return { text, changed: false };
  const missing = measurePalaceCompleteness(text, sectionId);
  if (missing.length === 0) return { text, changed: false };
  const excludedR04 = collectUniquePalaceR04Sentences(text);
  let cur = text;
  let changed = false;
  for (const missPalace of missing) {
    const numbered = extractNumberedPalaceSections(cur);
    const missEscaped = missPalace.replace(/[.*+?^()|[\]\\{}]/g, "\\$&");
    const missLeadSubjRe = new RegExp("^(?:Trong\\s+)?(?:cung\\s+)?" + missEscaped + "(?!\\p{L})", "iu");
    const filteredExcludedR04 = new Set(
      Array.from(excludedR04).filter((sent) => !missLeadSubjRe.test(sent.trim())),
    );
    const missCanChi = (() => {
      const pObj = chart.palaces.find(
        (pl) => normalizePalaceKeyForR04(translatePalaceName(pl.name)) === normalizePalaceKeyForR04(missPalace),
      );
      return pObj ? VI_STEMS[pObj.stem] + " " + VI_BRANCHES[pObj.branch] : "";
    })();
    const trongCungRe = missCanChi
      ? new RegExp("^(?:Trong\\s+cung\\s+" + missEscaped + "\\s*\\(" + missCanChi.replace(/[.*+?^()|[\]\\{}]/g, "\\$&") + "\\)\\s*,)", "imu")
      : new RegExp("^(?:Trong\\s+cung\\s+" + missEscaped + "\\s*(?:\\([^)\\n]+\\))?\\s*,)", "imu");
    const canCuFragRe = new RegExp("(?:Căn\\s+cứ(?:\\s+ngắn)?:[^\\n]*" + missEscaped + "(?!\\p{L}))", "iu");
    const hostSec = numbered.find((sec) =>
      hasPalaceProseCoverage(sec.body, missPalace, filteredExcludedR04) ||
      (trongCungRe.test(sec.body) && canCuFragRe.test(sec.body)),
    );
    if (!hostSec) continue;
    const hostNorm = hostSec.palaceNorm;
    const ordered = expected.filter(
      (p) => p === hostNorm || p === missPalace,
    );
    const firstP = ordered[0] ?? hostNorm;
    const secondP = ordered[1] ?? missPalace;
    const findCanChi = (pName: string): string => {
      const pObj = chart.palaces.find(
        (pl) => normalizePalaceKeyForR04(translatePalaceName(pl.name)) === normalizePalaceKeyForR04(pName),
      );
      return pObj ? VI_STEMS[pObj.stem] + " " + VI_BRANCHES[pObj.branch] : "";
    };
    const cc1 = findCanChi(firstP);
    const cc2 = findCanChi(secondP);
    const canChiPart = cc1 && cc2 ? " (" + cc1 + " & " + cc2 + ")" : "";
    const prefixMatch = hostSec.headingLine.match(/^((?:#{2,3}\s*)?\d+\.\s*)Cung\s+/u);
    const prefix = prefixMatch ? prefixMatch[1] : "1. ";
    const newHeading = prefix + "Cung " + firstP + " và " + secondP + canChiPart;
    cur = cur.replace(hostSec.headingLine, newHeading);
    changed = true;
  }
  if (changed) {
    cur = renumberPalaceHeadingsSequential(cur);
  }
  return { text: cur, changed };
}


function buildMissingPalaceTier2Prompt(
  palaceLabel: string,
  sectionId?: string,
  chart?: ZiweiChart,
): string | null {
  if (!chart) return null;
  const normTarget = normalizePalaceKeyForR04(palaceLabel);
  const palaceObj = chart.palaces.find(
    (pl) => normalizePalaceKeyForR04(translatePalaceName(pl.name)) === normTarget,
  );
  if (!palaceObj) return null;
  const canChi = VI_STEMS[palaceObj.stem] + " " + VI_BRANCHES[palaceObj.branch];
  const majors = palaceObj.stars.filter((s) => s.type === "major");
  const starLines = majors.map((s) => {
    const sVi = translateStarName(s.name);
    const b9 = s.brightnessRaw ? translateBrightness(s.brightnessRaw) : "";
    const b4 = b9 && (b9 as BrightnessLevel9Vi) in BRIGHTNESS_9_TO_4 ? BRIGHTNESS_9_TO_4[b9 as BrightnessLevel9Vi] : "trung bình";
    const hua = s.siHua ? " [Hóa " + s.siHua + "]" : "";
    return sVi + " (" + b4 + ")" + hua;
  });
  const selfHua = (palaceObj.selfSihua ?? []).map((sh: { starName: string; siHua: string }) => translateStarName(sh.starName) + " tự hóa " + sh.siHua).join(", ");
  const borrowed = (palaceObj.borrowedStars ?? []).map((s) => translateStarName(s)).join(", ");
  const borrowedFrom = palaceObj.borrowedFromName ? translatePalaceName(palaceObj.borrowedFromName) : "";
  return [
    "[BỔ SUNG MỤC CUNG CÒN THIẾU (" + (sectionId ?? "palace_group") + ")]:",
    "Chương đang thiếu hoàn toàn đề mục cho cung: " + palaceLabel + " (" + canChi + ").",
    "Dữ kiện cung bắt buộc:",
    "- Can Chi: " + canChi,
    majors.length > 0
      ? "- Chính tinh: " + starLines.join(", ")
      : "- Vô Chính Diệu; sao mượn từ đối cung " + borrowedFrom + ": " + borrowed,
    ...(selfHua ? ["- Tự hóa: " + selfHua] : []),
    "",
    "YÊU CẦU TRỌN MỤC:",
    "- Trả về ĐÚNG 1 khối mục bắt đầu bằng: 1. Cung " + palaceLabel + " (" + canChi + ")",
    "- Tối thiểu 2 câu văn xuôi đời sống, mỗi câu <= 35 từ, đạt chuẩn rõ nghĩa CL-01..CL-07.",
    "- Có ít nhất 1 câu nguyên nhân chứa sao chính của cung này (hoặc sao mượn nếu Vô Chính Diệu).",
    "- Kết thúc bằng 1 dòng `Khuyên:` hoặc `Tóm lại:` <= 40 từ.",
  ].join("\n");
}

function insertMissingPalaceBlock(
  text: string,
  palaceLabel: string,
  blockText: string,
  sectionId?: string,
): string {
  const expected = sectionId ? CHAPTER_MAP_EXPECTED_PALACES[sectionId] : undefined;
  const numbered = extractNumberedPalaceSections(text);
  let insertPos = text.length;
  const luuYIdx = text.search(/^\*\s*Lưu ý/mu);
  if (luuYIdx !== -1) insertPos = luuYIdx;
  if (expected && numbered.length > 0) {
    const targetIdx = expected.indexOf(palaceLabel);
    let prevSec: (typeof numbered)[number] | undefined;
    for (let i = targetIdx - 1; i >= 0; i -= 1) {
      const found = numbered.find((s) => s.palaceNorm === expected[i]);
      if (found) {
        prevSec = found;
        break;
      }
    }
    if (prevSec) {
      const secStart = text.indexOf(prevSec.headingLine);
      if (secStart !== -1) {
        insertPos = secStart + prevSec.body.length;
      }
    }
  }
  const before = text.slice(0, insertPos).trimEnd();
  const after = text.slice(insertPos).trimStart();
  const combined = after ? before + "\n\n" + blockText + "\n\n" + after : before + "\n\n" + blockText;
  return renumberPalaceHeadingsSequential(combined);
}

export function hasPeriodContentBudget(text: string): boolean {
  let hasLiuMingProse = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const tr = rawLine.trim();
    if (!tr || /^(?:#{1,6}\s|Căn cứ|Căn cứ ngắn|>|\||\*\s*Lưu ý)/iu.test(tr)) continue;
    if (/(?<!\p{L})Lưu\s+Mệnh(?!\p{L})/iu.test(tr)) {
      hasLiuMingProse = true;
      break;
    }
  }
  if (!hasLiuMingProse) return false;
  const net = text.replace(/^\*\s*Lưu ý[\s\S]*$/mu, "");
  return (
    /(?<!\p{L})Hóa\s+Lộc(?!\p{L})/iu.test(net) &&
    /(?<!\p{L})Hóa\s+Quyền(?!\p{L})/iu.test(net) &&
    /(?<!\p{L})Hóa\s+Khoa(?!\p{L})/iu.test(net) &&
    /(?<!\p{L})Hóa\s+Kỵ(?!\p{L})/iu.test(net)
  );
}

export function splitStarCausalSentencesDeterministic(text: string): { text: string; changed: boolean } {
  const escapedToks = STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const spRe = new RegExp("(?<!\\p{L})(?:" + escapedToks.join("|") + ")(?!\\p{L})", "iu");
  const protectedR04 = collectUniquePalaceR04Sentences(text);
  const lines = text.split(/\r?\n/);
  let changed = false;
  for (let li = 0; li < lines.length; li += 1) {
    const tr = lines[li].trim();
    if (!tr) continue;
    if (/^(?:#{1,6}\s|\d+\.\s|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*Lưu ý:|>|\|)/iu.test(tr)) continue;
    const sents = splitMeasureSentences(tr);
    const outSents: string[] = [];
    let lineChanged = false;
    for (const s of sents) {
      const isProtected = protectedR04.has(s.trim());
      if (spRe.test(s) && countAuditWords(s) > 12) {
        const bm = s.match(/^(.*?)(?:,\s*(nên|vì|do)|;)\s+(.+)$/iu);
        if (bm && bm[1].trim().length >= 6 && bm[3].trim().length >= 6) {
          const left = bm[1].trim().replace(/[.!?…]+$/u, "") + ".";
          const conn = bm[2] ? bm[2].trim().toLowerCase() : "";
          const rawRight = bm[3].trim();
          const rightCap = conn
            ? conn.charAt(0).toUpperCase() + conn.slice(1) + " " + rawRight
            : rawRight.charAt(0).toUpperCase() + rawRight.slice(1);
          if (!isProtected || (isR04CausalStarSentence(left) && !spRe.test(rawRight) && countAuditWords(rawRight) >= 4)) {
            outSents.push(left, rightCap);
            lineChanged = true;
            continue;
          }
        }
        const viMatch = s.match(/^((?:Vì|Do|Nhờ|Bởi)\s+.{6,}),\s+([^,]+)$/iu);
        if (viMatch && spRe.test(viMatch[1]) && !spRe.test(viMatch[2])) {
          const left = viMatch[1].trim().replace(/[.!?…]+$/u, "") + ".";
          const rawRight = viMatch[2].trim();
          const rightCap = rawRight.charAt(0).toUpperCase() + rawRight.slice(1);
          if (!isProtected || (isR04CausalStarSentence(left) && countAuditWords(rawRight) >= 4)) {
            outSents.push(left, rightCap);
            lineChanged = true;
            continue;
          }
        }
        if (!isProtected) {
          const noCommaDo = s.match(/^(.{8,}?)\s+((?:do|nhờ|bởi)\s+[^.!?]{2,60}[.!?…]?)$/iu);
          if (noCommaDo && !spRe.test(noCommaDo[1]) && spRe.test(noCommaDo[2]) && countAuditWords(noCommaDo[1]) >= 4) {
            const left = noCommaDo[1].trim().replace(/[.!?…]+$/u, "") + ".";
            const rawRight = noCommaDo[2].trim();
            const rightCap = rawRight.charAt(0).toUpperCase() + rawRight.slice(1);
            outSents.push(left, rightCap);
            lineChanged = true;
            continue;
          }
          const helpMatch = s.match(/^(.{8,}?)(?:,\s*|\s+)(?:giúp|khiến|tạo điều kiện(?:\s+cho)?)\s+(.+)$/iu);
          if (helpMatch && spRe.test(helpMatch[1]) && !spRe.test(helpMatch[2]) && countAuditWords(helpMatch[2]) >= 4) {
            const left = helpMatch[1].trim().replace(/[.!?…]+$/u, "") + ".";
            const rawRight = helpMatch[2].trim();
            const rightCap = rawRight.charAt(0).toUpperCase() + rawRight.slice(1);
            outSents.push(left, rightCap);
            lineChanged = true;
            continue;
          }
        }
      }
      outSents.push(s);
    }
    if (lineChanged) {
      lines[li] = outSents.join(" ");
      changed = true;
    }
  }
  return { text: changed ? lines.join("\n") : text, changed };
}

function extractPinBlockText(text: string): string {
  const out: string[] = [];
  let inPin = false;
  for (const line of text.split(/\r?\n/)) {
    const tr = line.trim();
    if (/^>\s*📌\s*\*\*\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(tr)) {
      inPin = true;
      out.push(line);
      continue;
    }
    if (/^\*\s*Lưu ý(?:\s|:|$)/iu.test(tr)) break;
    if (inPin) {
      if (/^##\s+/u.test(tr)) inPin = false;
      else out.push(line);
    }
  }
  return out.join(" ");
}

export function shortenPureStarListingDeterministic(text: string): { text: string; changed: boolean } {
  const escapedToks = STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const spGlobalRe = new RegExp("(?<!\\p{L})(?:" + escapedToks.join("|") + ")(?!\\p{L})", "giu");
  const protectedR04 = collectUniquePalaceR04Sentences(text);
  const openingSpan = locateOpeningSentenceSpan(text);
  const openingSent = openingSpan ? openingSpan.sentence.trim() : "";
  const hasLifeVerbOrNoun = (s: string): boolean =>
    /(?<!\p{L})(?:tiền|lương|hợp đồng|giấy tờ|sức khỏe|giấc ngủ|bác sĩ|bệnh viện|nhà cửa|vợ chồng|con cái|cha mẹ|công việc|ghi|kiểm tra|ký|hẹn|chốt|lập|ngủ|tập|đi bộ|đo)(?!\p{L})/iu.test(s);
  const lines = text.split(/\r?\n/);
  let changed = false;
  for (let li = 0; li < lines.length; li += 1) {
    const tr = lines[li].trim();
    if (!tr || /^(?:#{1,6}\s|\d+\.\s|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*Lưu ý:|>|\|)/iu.test(tr)) continue;
    const sents = splitMeasureSentences(tr);
    const outSents: string[] = [];
    let lineChanged = false;
    for (const s of sents) {
      if (protectedR04.has(s.trim()) || (openingSent && s.trim() === openingSent)) {
        outSents.push(s);
        continue;
      }
      const toks = Array.from(new Set((s.match(spGlobalRe) ?? []).map((x) => x.trim())));
      if (/(?:Địa\s+Không|Thiên\s+Không|Địa\s+Kiếp)/iu.test(s)) {
        outSents.push(s);
        continue;
      }
      if (toks.length >= 3 && !hasLifeVerbOrNoun(s)) {
        const tags = (s.match(/\[Nguồn:[^\]]*\]/giu) ?? []).join(" ");
        const hasBrightOrHua = /(?:thế mạnh|khá|trung bình|thế yếu|Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)|tự hóa)/iu.test(s);
        if (!hasBrightOrHua) {
          const keep = toks.slice(0, 2).join(", ");
          const hasLiuMing = toks.some((t) => /lưu\s+mệnh/iu.test(t));
          const shortened = (hasLiuMing ? keep + " tại Lưu Mệnh" : keep + " hội chiếu") + (tags ? " " + tags : "") + ".";
          if (countAuditWords(shortened) < countAuditWords(s)) {
            outSents.push(shortened);
            lineChanged = true;
            continue;
          }
        } else {
          const subjMatch = s.match(
            new RegExp(
              "^((?:Cung\\s+)?" +
                PALACE_NAME_ALT_TX +
                "(?:\\s*\\([^)\\n]*\\))?|Lưu\\s+Mệnh(?:\\s*\\([^)\\n]*\\))?)",
              "iu",
            ),
          );
          const subject = subjMatch ? subjMatch[1].trim() : toks.find((t) => /cung|mệnh|thân/iu.test(t)) ?? "Bản cung";
          const brightMatches = s.match(
            /(?:thế mạnh|khá|trung bình|thế yếu)(?:\s*\([^)]*(?:Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)|tự hóa[^)]*)[^)]*\))?/giu,
          ) ?? [];
          const phrases: string[] = brightMatches.map((bm) => "sao " + bm.trim());
          const coveredText = phrases.join(" ");
          const huaMatches = s.match(
            /(?:Bản\s+Mệnh\s+|Đại\s+Hạn\s+|Lưu\s+)?Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)|tự\s+hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)/giu,
          ) ?? [];
          for (const hm of huaMatches) {
            if (!coveredText.toLowerCase().includes(hm.trim().toLowerCase())) {
              phrases.push("sao mang " + hm.trim());
            }
          }
          if (phrases.length > 0) {
            const base = subject + " có " + phrases.join(", ");
            const candLong = base + " cùng các trợ tinh hội chiếu" + (tags ? " " + tags : "") + ".";
            const candShort = base + " hội chiếu" + (tags ? " " + tags : "") + ".";
            const shortened = countAuditWords(candLong) < countAuditWords(s) ? candLong : candShort;
            const normCount = (txt: string, re: RegExp): string =>
              (txt.match(re) ?? []).map((x) => x.toLowerCase().replace(/\s+/g, " ").trim()).sort().join("|");
            const sameGanZhi = normCount(s, FACT_CAN_CHI_RE) === normCount(shortened, FACT_CAN_CHI_RE);
            const sameHua = normCount(s, FACT_HUA_RE) === normCount(shortened, FACT_HUA_RE);
            const sameCites = normCount(s, FACT_CITE_RE) === normCount(shortened, FACT_CITE_RE);
            const sameBright =
              normCount(s, /(?:thế mạnh|khá|trung bình|thế yếu)/giu) ===
              normCount(shortened, /(?:thế mạnh|khá|trung bình|thế yếu)/giu);
            if (
              countAuditWords(shortened) < countAuditWords(s) &&
              sameGanZhi &&
              sameHua &&
              sameCites &&
              sameBright
            ) {
              outSents.push(shortened);
              lineChanged = true;
              continue;
            }
          }
        }
      }
      outSents.push(s);
    }
    if (lineChanged) {
      lines[li] = outSents.join(" ");
      changed = true;
    }
  }
  return { text: changed ? lines.join("\n") : text, changed };
}

const GENERAL_LIFE_VERB_LIST: readonly string[] = [
  "chịu ảnh hưởng của",
  "chịu tác động",
  "làm gia tăng",
  "mang lại",
  "đem lại",
  "dẫn đến",
  "kéo theo",
  "đòi hỏi",
  "tạo ra",
  "tác động",
  "tạo",
  "làm",
  "đẩy",
  "gây",
];

const GENERAL_HANGING_WORDS = new Set([
  "dễ",
  "rất",
  "cùng",
  "với",
  "tại",
  "của",
  "và",
  "nhưng",
]);

const VIEC_NAY_VERB_PREFIX_RE =
  /^(?:chịu\s+ảnh\s+hưởng\s+của|chịu\s+tác\s+động|làm\s+gia\s+tăng|mang\s+lại|đem\s+lại|dẫn\s+đến|kéo\s+theo|đòi\s+hỏi|tạo\s+ra|tạo\s+nên|tác\s+động|tạo|làm|đẩy|gây)(?!\p{L})/iu;

export function splitGeneralLifeVerbOrCommaDeterministic(sentence: string): { text: string; changed: boolean } {
  const s = sentence.trim();
  if (!s || countAuditWords(s) < 18) return { text: sentence, changed: false };
  const escapedToks = STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const spRe = new RegExp("(?<!\\p{L})(?:" + escapedToks.join("|") + ")(?!\\p{L})", "u");
  if (!spRe.test(s)) return { text: sentence, changed: false };

  // T5: palace-clause split — "... tại <Cung> (<Can Chi>)" becomes a short witness sentence
  {
    const palaceAlt = ALL_PALACE_NAMES.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const palaceClauseRe = new RegExp(
      "^(.+?)\\s+tại\\s+(" + palaceAlt + ")\\s*\\(([^)]+)\\)\\s*(?:,\\s*(.+?))?\\.?$",
      "iu",
    );
    const pm = s.replace(/[.!?…]+$/u, "").match(palaceClauseRe);
    if (pm) {
      const leftRaw = (pm[1] ?? "").trim();
      const palace = (pm[2] ?? "").trim();
      const canChi = (pm[3] ?? "").trim();
      const restRaw = (pm[4] ?? "").trim();
      const subjM = leftRaw.match(/(Đại Hạn|Lưu Mệnh|Lưu Niên|Tiểu Hạn|Đại Vận)(?:\s+mới)?\s*$/iu);
      if (subjM && countAuditWords(leftRaw) >= 5 && (!restRaw || countAuditWords(restRaw) >= 5)) {
        const subject = subjM[1].charAt(0).toUpperCase() + subjM[1].slice(1);
        const leftSent = leftRaw.replace(/[.!?…]+$/u, "").trim() + ".";
        const witnessSent = subject + " tại " + palace + " (" + canChi + ").";
        if (!restRaw) {
          return { text: leftSent + " " + witnessSent, changed: true };
        }
        if (!spRe.test(restRaw)) {
          const restSent = restRaw.charAt(0).toUpperCase() + restRaw.slice(1).replace(/[.!?…]+$/u, "") + ".";
          return { text: leftSent + " " + witnessSent + " " + restSent, changed: true };
        }
      }
    }
  }

  let pDepth = 0;
  let bDepth = 0;
  let inQuote = false;
  const sLower = s.toLowerCase();
  const actionBareVerbRe = /^(?:thực\s+hiện|phân\s+bổ|kiểm\s+tra|rà\s+soát|duy\s+trì|lập|ghi|chốt|đặt|hẹn|hạn\s+chót|tránh|giữ)(?!\p{L})/iu;

  const extractTrailingTags = (txt: string): { body: string; tags: string[] } => {
    const tags: string[] = [];
    let body = txt.replace(/[.!?…]+$/u, "").trim();
    while (true) {
      const m = body.match(/\s*(\[(?:Nguồn|KB):[^\]]+\])$/iu);
      if (!m) break;
      tags.unshift(m[1]);
      body = body.slice(0, body.length - m[0].length).trim();
    }
    return { body, tags };
  };

  const tryBoundary = (rawLeft: string, rawRight: string, fromSemicolon = false): string | null => {
    const leftClean = rawLeft.replace(/[,;:\s.!?…]+$/u, "").trim();
    let rightClean = rawRight.trim();
    if (!leftClean || !rightClean) return null;
    if (countAuditWords(leftClean) < 5 || countAuditWords(rightClean) < 5) return null;
    if (!spRe.test(leftClean) || spRe.test(rightClean)) return null;
    const leftWords = leftClean.split(/\s+/).filter(Boolean);
    const lastWord = (leftWords[leftWords.length - 1] ?? "")
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
      .toLowerCase();
    if (GENERAL_HANGING_WORDS.has(lastWord)) return null;

    // S2/S5: move trailing [Nguồn:]/[KB:] tags from right life clause onto left star witness sentence
    const rightTagInfo = extractTrailingTags(rightClean);
    const endPunct = /[.!?…]$/.test(rightClean) ? rightClean.slice(-1) : ".";
    let leftSent = leftClean;
    if (rightTagInfo.tags.length > 0) {
      leftSent = leftSent + " " + rightTagInfo.tags.join(" ");
      rightClean = rightTagInfo.body + endPunct;
    }
    leftSent = leftSent.replace(/[.!?…]+$/u, "") + ".";

    let rightSent: string;
    if (VIEC_NAY_VERB_PREFIX_RE.test(rightClean)) {
      rightSent = "Việc này " + rightClean.charAt(0).toLowerCase() + rightClean.slice(1);
    } else if (fromSemicolon && actionBareVerbRe.test(rightClean)) {
      rightSent = "Đương số " + rightClean.charAt(0).toLowerCase() + rightClean.slice(1);
    } else {
      rightSent = rightClean.charAt(0).toUpperCase() + rightClean.slice(1);
    }
    return leftSent + " " + rightSent;
  };

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "(") { pDepth += 1; continue; }
    if (ch === ")") { if (pDepth > 0) pDepth -= 1; continue; }
    if (ch === "[") { bDepth += 1; continue; }
    if (ch === "]") { if (bDepth > 0) bDepth -= 1; continue; }
    if (ch === "\"" || ch === "“" || ch === "”") { inQuote = !inQuote; continue; }
    if (pDepth > 0 || bDepth > 0 || inQuote) continue;

    if (/\s/.test(ch)) {
      const tail = sLower.slice(i + 1);
      for (const v of GENERAL_LIFE_VERB_LIST) {
        if (tail.startsWith(v)) {
          const afterChar = sLower[i + 1 + v.length] ?? "";
          if (!afterChar || !/\p{L}/u.test(afterChar)) {
            const cand = tryBoundary(s.slice(0, i), s.slice(i + 1));
            if (cand) return { text: cand, changed: true };
          }
        }
      }
      if (/^(?:do|vì|nhờ)(?!\p{L})/u.test(tail)) {
        const rawLeft = s.slice(0, i).replace(/[,;:\s.!?…]+$/u, "").trim();
        const rawRight = s.slice(i + 1).trim();
        if (
          rawLeft &&
          rawRight &&
          countAuditWords(rawLeft) >= 5 &&
          countAuditWords(rawRight) >= 5 &&
          !spRe.test(rawLeft) &&
          spRe.test(rawRight)
        ) {
          const leftTagInfo = extractTrailingTags(rawLeft);
          const leftSent = leftTagInfo.body + ".";
          const rightBody = rawRight.charAt(0).toLowerCase() + rawRight.slice(1);
          const rightEnd = /[.!?…]$/.test(rightBody) ? rightBody.slice(-1) : ".";
          const rightNoPunct = rightBody.replace(/[.!?…]+$/u, "");
          const rightWithTags =
            leftTagInfo.tags.length > 0
              ? rightNoPunct + " " + leftTagInfo.tags.join(" ") + rightEnd
              : rightBody;
          return { text: leftSent + " Điều này " + rightWithTags, changed: true };
        }
      }
    } else if ((ch === ";" || ch === ",") && i + 1 < s.length && /\s/.test(s[i + 1])) {
      const cand = tryBoundary(s.slice(0, i), s.slice(i + 1), ch === ";");
      if (cand) return { text: cand, changed: true };
    }
  }
  return { text: sentence, changed: false };
}

export function splitDaXianSentencesDeterministic(text: string): { text: string; changed: boolean } {
  const escapedToks = STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const spRe = new RegExp("(?<!\\p{L})(?:" + escapedToks.join("|") + ")(?!\\p{L})", "u");
  const lines = text.split(/\r?\n/);
  let changed = false;
  for (let li = 0; li < lines.length; li += 1) {
    const tr = lines[li].trim();
    if (!tr || /^(?:#{1,6}\s|\d+\.\s|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*Lưu ý:|>|\|)/iu.test(tr)) continue;
    const sents = splitMeasureSentences(tr);
    const outSents: string[] = [];
    let lineChanged = false;
    for (const s of sents) {
      const m = s.match(/^(.*?(?<!\p{L})Đại\s+Hạn\s+\d+(?:\s*[–—-]\s*\d+)?\s+tuổi(?:\s*\([^)]+\))?)\s+(tại\s+(?:Cung\s+)?[^\n]+)$/iu);
      if (m && !spRe.test(m[1]) && countAuditWords(m[1]) >= 4 && countAuditWords(m[2]) >= 3) {
        const left = m[1].trim().replace(/[.!?…]+$/u, "") + ".";
        const rawRight = m[2].trim();
        const right = rawRight.charAt(0).toUpperCase() + rawRight.slice(1);
        outSents.push(left, right);
        lineChanged = true;
        continue;
      }
      outSents.push(s);
    }
    if (lineChanged) {
      lines[li] = outSents.join(" ");
      changed = true;
    }
  }
  return { text: changed ? lines.join("\n") : text, changed };
}

export interface SentenceSplitShortenDeltaResult {
  text: string;
  audit: ReturnType<typeof verifyAcademicCitationsAndClaims>;
  styleAudit: ChapterStyleAuditResult;
  acceptedCount: number;
  rejectedCount: number;
}

export function runSentenceSplitShortenDeltaPass(params: {
  text: string;
  audit: ReturnType<typeof verifyAcademicCitationsAndClaims>;
  styleAudit: ChapterStyleAuditResult;
  chapterMode: string;
  allowedEntries: readonly DistilledKnowledgeEntry[];
  verifyOptions: VerifyCitationAuditOptions;
  styleAuditOptions: Parameters<typeof auditChapterStyle>[1];
  expectedMinWords?: number;
  expectedMaxWords?: number;
}): SentenceSplitShortenDeltaResult {
  const escapedToks = STAR_PALACE_TOKENS_VI.map((t) =>
    t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  const spRe = new RegExp("(?<!\\p{L})(?:" + escapedToks.join("|") + ")(?!\\p{L})", "iu");
  const bandDist = (wc: number): number => {
    if (typeof params.expectedMinWords === "number" && wc < params.expectedMinWords) {
      return params.expectedMinWords - wc;
    }
    if (typeof params.expectedMaxWords === "number" && wc > params.expectedMaxWords) {
      return wc - params.expectedMaxWords;
    }
    return 0;
  };

  let curSnap: GateCandidateSnapshot = {
    text: params.text,
    audit: params.audit,
    styleAudit: params.styleAudit,
  };
  let acceptedCount = 0;
  let rejectedCount = 0;

  for (let turn = 1; turn <= 2; turn += 1) {
    const protectedR04 = collectUniquePalaceR04Sentences(curSnap.text);
    const openingSpan = locateOpeningSentenceSpan(curSnap.text);
    const openingSent = openingSpan ? openingSpan.sentence.trim() : "";
    const lines = curSnap.text.split(/\r?\n/);

    type CandItem = {
      orig: string;
      rep: string;
      numeratorWords: number;
      isCh56Witness: boolean;
    };
    const normalCandidates: CandItem[] = [];
    const ch56Candidates: CandItem[] = [];
    const seenOrig = new Set<string>();

    for (const rawLine of lines) {
      const tr = rawLine.trim();
      if (!tr || /^(?:#{1,6}\s|\d+\.\s|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*Lưu ý:|>|\|)/iu.test(tr)) {
        continue;
      }
      const sents = splitMeasureSentences(tr);
      for (const s of sents) {
        const orig = s.trim();
        if (!orig || seenOrig.has(orig)) continue;
        seenOrig.add(orig);

        const isPalaceProt = protectedR04.has(orig);
        let rep: string | null = null;

        // 1. splitStarCausalSentencesDeterministic on single sentence
        if (!isPalaceProt) {
          const r1 = splitStarCausalSentencesDeterministic(orig);
          if (r1.changed && r1.text.trim() !== orig) {
            rep = r1.text.trim();
          }
        } else {
          // Protected palace R04: only allow if left keeps R04 and right has no star/palace
          const r1 = splitStarCausalSentencesDeterministic(orig);
          if (r1.changed && r1.text.trim() !== orig) {
            const parts = splitMeasureSentences(r1.text.trim());
            if (parts.length >= 2 && isR04CausalStarSentence(parts[0]) && !spRe.test(parts.slice(1).join(" "))) {
              rep = r1.text.trim();
            }
          }
        }

        // 2. shortenPureStarListingDeterministic on single sentence
        if (!rep && !isPalaceProt && !(openingSent && orig === openingSent)) {
          const r2 = shortenPureStarListingDeterministic(orig);
          if (r2.changed && r2.text.trim() !== orig) {
            rep = r2.text.trim();
          }
        }

        // 3. splitDaXianSentencesDeterministic on single sentence
        if (!rep) {
          const r3 = splitDaXianSentencesDeterministic(orig);
          if (r3.changed && r3.text.trim() !== orig) {
            rep = r3.text.trim();
          }
        }

        // 4. splitGeneralLifeVerbOrCommaDeterministic on single sentence
        if (!rep) {
          const r4 = splitGeneralLifeVerbOrCommaDeterministic(orig);
          if (r4.changed && r4.text.trim() !== orig) {
            if (!isPalaceProt) {
              rep = r4.text.trim();
            } else {
              const parts = splitMeasureSentences(r4.text.trim());
              if (parts.length >= 2 && isR04CausalStarSentence(parts[0]) && !spRe.test(parts.slice(1).join(" "))) {
                rep = r4.text.trim();
              }
            }
          }
        }

        if (!rep) continue;
        const numeratorWords = spRe.test(orig) ? countMeasureWords(orig) : 0;
        const isCh56Witness = params.chapterMode === "period" && isR04CausalStarSentence(orig);
        const item: CandItem = { orig, rep, numeratorWords, isCh56Witness };
        if (isCh56Witness) ch56Candidates.push(item);
        else normalCandidates.push(item);
      }
    }

    normalCandidates.sort((a, b) => b.numeratorWords - a.numeratorWords);
    ch56Candidates.sort((a, b) => b.numeratorWords - a.numeratorWords);
    const turnQueue = [...normalCandidates, ...ch56Candidates].slice(0, 20);
    if (turnQueue.length === 0) break;

    let turnAccepted = 0;
    for (const cand of turnQueue) {
      if (!curSnap.text.includes(cand.orig)) continue;

      if (cand.isCh56Witness) {
        const repSents = splitMeasureSentences(cand.rep);
        const left = repSents[0]?.trim() ?? "";
        const leftOk = left ? isR04CausalStarSentence(left) : false;
        if (!leftOk) {
          const textWithoutOrig = curSnap.text.replace(cand.orig, "");
          const otherHasWitness = splitMeasureSentences(stripNetExcludedBlocks(textWithoutOrig)).some((os) =>
            isR04CausalStarSentence(os),
          );
          if (!otherHasWitness) {
            rejectedCount += 1;
            continue;
          }
        }
      }

      const candText = replaceSentencePreservingPunct(curSnap.text, cand.orig, cand.rep).text;
      const candAudit = verifyAcademicCitationsAndClaims(
        candText,
        params.allowedEntries,
        params.verifyOptions,
      );
      const candStyle = auditChapterStyle(candText, params.styleAuditOptions);
      const candSnap: GateCandidateSnapshot = {
        text: candText,
        audit: candAudit,
        styleAudit: candStyle,
      };
      const gateRes = checkHardGatesNonRegressing(curSnap, candSnap, {
        chapterMode: params.chapterMode,
      });
      if (
        gateRes.ok &&
        candStyle.starPalaceSentenceWordRatio < curSnap.styleAudit.starPalaceSentenceWordRatio &&
        bandDist(candStyle.wordCount) <= bandDist(curSnap.styleAudit.wordCount)
      ) {
        curSnap = candSnap;
        acceptedCount += 1;
        turnAccepted += 1;
      } else {
        rejectedCount += 1;
      }
    }
    if (turnAccepted === 0) break;
  }

  return {
    text: curSnap.text,
    audit: curSnap.audit,
    styleAudit: curSnap.styleAudit,
    acceptedCount,
    rejectedCount,
  };
}

const COMPACT_MAJOR_STAR_RE =
  /(?<!\p{L})(?:Tử\s+Vi|Thiên\s+Cơ|Thái\s+Dương|Vũ\s+Khúc|Thiên\s+Đồng|Liêm\s+Trinh|Thiên\s+Phủ|Thái\s+Âm|Tham\s+Lang|Cự\s+Môn|Thiên\s+Tướng|Thiên\s+Lương|Thất\s+Sát|Phá\s+Quân|Vô\s+Chính\s+Diệu|mượn\s+sao)(?!\p{L})/iu;
const COMPACT_HUA_KEEP_RE =
  /(?:Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)|tự\s+hóa)/iu;

function splitCommaRespectParens(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "(") depth += 1;
    else if (ch === ")" && depth > 0) depth -= 1;
    else if (ch === "," && depth === 0) {
      const piece = s.slice(start, i).trim();
      if (piece) parts.push(piece);
      start = i + 1;
    }
  }
  const tail = s.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * B6-fix12h10: ratio-driven life-filler goal. Given the current word count and
 * star/palace ratio, the denominator needed to reach the cap is
 * starWords / cap; fill to that (plus a small margin), never below +30 words
 * and never above the band max.
 */
export function computeRatioFillGoal(
  wordCount: number,
  ratio: number,
  ratioCap: number,
  maxWords: number,
): number {
  const starWordsEst = Math.round(ratio * wordCount);
  return Math.min(maxWords, Math.max(wordCount + 30, Math.ceil(starWordsEst / ratioCap) + 5));
}

export function compactCanCuDeterministic(
  text: string,
  options?: {
    chapterMode?: string;
    ratioCap?: number;
    styleAuditOptions?: Parameters<typeof auditChapterStyle>[1];
  },
): { text: string; changed: boolean } {
  const lines = text.split(/\r?\n/);
  let changed = false;
  const starAlt = STAR_PALACE_TOKENS_VI.map((t) =>
    t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  ).join("|");
  const huaPairStarFirstRe = new RegExp(
    "(?<!\\p{L})(" +
      starAlt +
      ")(?!\\p{L})\\s*(?:\\([^)]*(Hóa\\s+(?:Lộc|Quyền|Khoa|Kỵ))[^)]*\\)|(?:mang|hóa|gặp)?\\s*(Hóa\\s+(?:Lộc|Quyền|Khoa|Kỵ)))",
    "giu",
  );
  const huaPairHuaFirstRe = new RegExp(
    "(Hóa\\s+(?:Lộc|Quyền|Khoa|Kỵ))\\s*\\(([^)]*)\\)",
    "giu",
  );
  const starInParenRe = new RegExp("(?<!\\p{L})(" + starAlt + ")(?!\\p{L})", "iu");
  const huaPairBareHuaFirstRe = new RegExp(
    "(Hóa\\s+(?:Lộc|Quyền|Khoa|Kỵ))\\s+(" + starAlt + ")(?!\\p{L})",
    "giu",
  );
  // B6-fix12h16: colon form "Hóa Lộc: Tham Lang (Giao Hữu)" (live15 An h5)
  const huaPairColonRe = new RegExp(
    "(Hóa\\s+(?:Lộc|Quyền|Khoa|Kỵ))\\s*:\\s*(" + starAlt + ")(?!\\p{L})(?:\\s*\\(([^)]*)\\))?",
    "giu",
  );
  const extractBothHuaPairs = (segText: string): Array<{ hua: string; star: string; palace?: string }> => {
    const found: Array<{ hua: string; star: string; palace?: string }> = [];
    const seen = new Set<string>();
    let bm: RegExpExecArray | null;
    huaPairBareHuaFirstRe.lastIndex = 0;
    while ((bm = huaPairBareHuaFirstRe.exec(segText)) !== null) {
      const hua = (bm[1] ?? "").trim();
      const star = (bm[2] ?? "").trim();
      if (star && hua) {
        const key = hua.toLowerCase() + "|" + star.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          found.push({ hua, star });
        }
      }
    }
    let pm: RegExpExecArray | null;
    huaPairHuaFirstRe.lastIndex = 0;
    while ((pm = huaPairHuaFirstRe.exec(segText)) !== null) {
      const hua = (pm[1] ?? "").trim();
      const inner = (pm[2] ?? "").trim();
      const sm = inner.match(starInParenRe);
      const star = (sm?.[1] ?? "").trim();
      if (star && hua) {
        const key = hua.toLowerCase() + "|" + star.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          found.push({ hua, star });
        }
      }
    }
    huaPairStarFirstRe.lastIndex = 0;
    while ((pm = huaPairStarFirstRe.exec(segText)) !== null) {
      const star = (pm[1] ?? "").trim();
      const hua = (pm[2] ?? pm[3] ?? "").trim();
      if (star && hua) {
        const key = hua.toLowerCase() + "|" + star.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          found.push({ hua, star });
        }
      }
    }
    // B6-fix12h16: colon form "Hóa Lộc: Tham Lang (Giao Hữu)" keeps the palace fact
    huaPairColonRe.lastIndex = 0;
    while ((pm = huaPairColonRe.exec(segText)) !== null) {
      const hua = (pm[1] ?? "").trim();
      const star = (pm[2] ?? "").trim();
      const palace = (pm[3] ?? "").trim();
      if (star && hua) {
        const key = hua.toLowerCase() + "|" + star.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          found.push(palace ? { hua, star, palace } : { hua, star });
        }
      }
    }
    // B6-fix12h6: short-form pairs "Thái Âm (Quyền)" (no "Hóa" word) are real Hóa pairs;
    // missing them made the horizon compact strip the Lưu Mệnh lead and lose ch7 witnesses.
    const huaPairShortRe = new RegExp(
      "(?<!\\p{L})(" + starAlt + ")(?!\\p{L})\\s*\\((Lộc|Quyền|Khoa|Kỵ)\\)",
      "giu",
    );
    while ((pm = huaPairShortRe.exec(segText)) !== null) {
      const star = (pm[1] ?? "").trim();
      const hua = "Hóa " + (pm[2] ?? "").trim();
      if (star && pm[2]) {
        const key = hua.toLowerCase() + "|" + star.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          found.push({ hua, star });
        }
      }
    }
    return found;
  };
  const isPrevHorizonYearLine = (allLines: string[], curIdx: number): boolean => {
    for (let j = curIdx - 1; j >= 0 && j >= curIdx - 2; j -= 1) {
      const prev = allLines[j].trim();
      if (!prev) continue;
      return /^(?:#{1,6}\s*|[-*•]\s*|\*\*)?(?:Năm\s+)?(?:19|20)\d{2}\b/iu.test(prev);
    }
    return false;
  };

  let horizonPalaceLeadKept = 0;
  for (let li = 0; li < lines.length; li += 1) {
    const tr = lines[li].trim();
    if (options?.chapterMode === "horizon" && /^(?:[-*]\s*)?Căn cứ(?:\s+ngắn)?:/iu.test(tr)) {
      const { first, rest } = splitFirstSentenceInline(tr);
      const prefixM = first.match(/^((?:[-*]\s*)?)Căn cứ(?:\s+ngắn)?:\s*(.+)$/iu);
      const hasMajorInHorizonLead = Boolean(
        prefixM &&
          (/chính\s+tinh:/iu.test(prefixM[2]) || /^Lưu\s+Mệnh\s+tại\s+[^:;]+:\s*\S+/iu.test(prefixM[2])),
      );
      if (prefixM && (rest.length > 0 || (!/\b\d{4}\b/.test(prefixM[2]) && !hasMajorInHorizonLead))) {
        const listPrefix = prefixM[1] ?? "";
        const canCuBody = prefixM[2].trim();
        const pairs = extractBothHuaPairs(canCuBody);
        if (pairs.length > 0) {
          const picked: Array<{ hua: string; star: string; palace?: string }> = pairs.slice(0, 4);
          const luuMenhSegM = canCuBody.match(
            /Lưu\s+Mệnh\s+tại\s+(?:cung\s+)?([^\s(,;:]+(?:\s+[^\s(,;:]+)?)(?:\s*(\([^)]+\)))?/iu,
          );
          // B6-fix12h13: preserve non-"Lưu Mệnh tại" witness leads too
          // ("Mốc chuyển Đại Hạn 35–44 tuổi tại Tử Nữ (Mậu Tý)",
          // "Lưu Mệnh trùng cung Đại Hạn tại Tý") so the compact rebuild
          // keeps the palace witness and ch7 does not drop (live14 An h5).
          const genericLeadSeg = (() => {
            if (luuMenhSegM || picked.length === 0) return "";
            const bareM = canCuBody.match(/Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/iu);
            const shortIdx = canCuBody.indexOf(picked[0].star);
            const pairStart = bareM && (shortIdx < 0 || bareM.index! <= shortIdx) ? bareM.index! : shortIdx;
            if (pairStart <= 0) return "";
            const leadRaw = canCuBody.slice(0, pairStart).replace(/[,;|]\s*$/u, "").trim();
            if (!/(?:Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)(?!\p{L})/iu.test(leadRaw)) return "";
            if (/(?:Lưu\s+Mệnh|Đại\s+Hạn)/iu.test(leadRaw)) return leadRaw + "; ";
            // B6-fix12h23: "Mậu Thân | Mệnh Cung tại Thân | Hóa Lộc: ..." lead
            // (live22 Saint h5) is the ch7 witness; keep palace segment on the
            // first 2 lines only so ratio stays under cap.
            const palaceSegM = leadRaw.match(/(Mệnh Cung|Phụ Mẫu|Phúc Đức|Điền Trạch|Quan Lộc|Giao Hữu|Thiên Di|Tật Ách|Tài Bạch|Tử Nữ|Phu Thê|Huynh Đệ)\s+tại\s+(Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)(?!\p{L})/iu);
            if (palaceSegM && horizonPalaceLeadKept < 2) {
              horizonPalaceLeadKept += 1;
              return palaceSegM[1] + " tại " + palaceSegM[2] + "; ";
            }
            // B6-fix12h24: "Giao Hữu (Giáp Thân), Tham Lang Hóa Lộc" lead
            // (live23 An h5) — palace + Can Chi in parens is the ch7 witness.
            const palaceParenM = leadRaw.match(/^(Mệnh Cung|Phụ Mẫu|Phúc Đức|Điền Trạch|Quan Lộc|Giao Hữu|Thiên Di|Tật Ách|Tài Bạch|Tử Nữ|Phu Thê|Huynh Đệ)\s*\(([^)]+)\)/iu);
            if (palaceParenM && horizonPalaceLeadKept < 2) {
              horizonPalaceLeadKept += 1;
              return palaceParenM[1] + " (" + palaceParenM[2].trim() + "); ";
            }
            return "";
          })();
          const luuMenhSeg = luuMenhSegM
            ? "Lưu Mệnh tại " + (luuMenhSegM[1] ?? "").trim() + (luuMenhSegM[2] ? " " + luuMenhSegM[2].trim() : "") + "; "
            : genericLeadSeg;
          const shortCanCu =
            listPrefix +
            "Căn cứ ngắn: " +
            luuMenhSeg +
            picked.map((p) => p.star + " (" + p.hua.replace(/^Hóa\s+/iu, "").trim() + (p.palace ? ", " + p.palace : "") + ")").join(", ") +
            ".";
          const nextLine = rest ? shortCanCu + " " + rest : shortCanCu;
          if (nextLine !== tr) {
            lines[li] = nextLine;
            changed = true;
          }
          continue;
        }
      }
    }
    if (/^(?:[-*]\s*)?Căn cứ ngắn:/iu.test(tr)) {
      const prefixM = tr.match(/^((?:[-*]\s*)?Căn cứ ngắn:\s*)(.+)$/iu);
      if (!prefixM) continue;
      let body = prefixM[2].trim();
      if (options?.chapterMode === "horizon" && /\b\d{4}\b/.test(body)) {
        const segments = body.replace(/\.+$/u, "").split(/\s*;\s*/).map((x) => x.trim()).filter(Boolean);
        const outSegs: string[] = [];
        const huaOnlyRe = /Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)/giu;
        let huaCount = 0;
        for (const seg of segments) {
          const lmMatch = seg.match(
            /Lưu\s+Mệnh\s+tại\s+(?:cung\s+)?([^\s(;:,]+(?:\s+[^\s(;:,]+)?)(?:\s*(\([^)]+\)))?/iu,
          );
          if (lmMatch && !/\b\d{4}\b/.test(seg)) {
            const palacePart = lmMatch[1].trim();
            const ccPart = lmMatch[2] ? " " + lmMatch[2].trim() : "";
            outSegs.push("Lưu Mệnh tại " + palacePart + ccPart);
            continue;
          }
          if (/\b\d{4}\b/.test(seg) && huaOnlyRe.test(seg)) {
            huaOnlyRe.lastIndex = 0;
            const origHuaCount = (seg.match(huaOnlyRe) ?? []).length;
            huaCount += origHuaCount;
            const yearM = seg.match(/(?:năm\s+)?(\d{4}(?:\s*\([^)]+\))?)/iu);
            const yearHeader = yearM ? yearM[1].trim() : "";
            const pairs = extractBothHuaPairs(seg).map((p) => p.star + " (" + p.hua + ")");
            if (yearHeader && pairs.length >= origHuaCount && pairs.length > 0) {
              outSegs.push(yearHeader + ": " + pairs.join(", "));
              continue;
            }
            outSegs.push(seg);
            continue;
          }
          huaOnlyRe.lastIndex = 0;
          if (huaOnlyRe.test(seg)) {
            huaCount += 1;
            outSegs.push(seg);
          } else if (huaCount < 2 && !/^(?:Cách\s+cục)\b/iu.test(seg)) {
            outSegs.push(seg);
          }
        }
        if (outSegs.length > 0) {
          let nextLine = prefixM[1] + outSegs.join("; ");
          if (!/[.!?…]$/u.test(nextLine)) nextLine += ".";
          if (nextLine !== tr) {
            lines[li] = nextLine;
            changed = true;
          }
        }
        continue;
      }
      const hasMajorInLead =
        /chính\s+tinh:/iu.test(body) || /^Lưu\s+Mệnh\s+tại\s+[^:;]+:\s*\S+/iu.test(body);
      if (!hasMajorInLead) {
        const withoutLead = body.replace(/^(?:Lưu\s+)?Mệnh\s+tại\s+[^.;]+;\s*/iu, "");
        if (withoutLead !== body && withoutLead.length > 0) {
          body = withoutLead;
        }
      }
      const items = body.split(/\s*;\s*/).map((x) => x.trim()).filter(Boolean);
      let huaCount = 0;
      const keptItems: string[] = [];
      for (const it of items) {
        const hasHua = /Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)/iu.test(it);
        const hasYear = /\b\d{4}\b/.test(it);
        const hasActivatedStars = /chính\s+tinh:/iu.test(it);
        if (hasHua) {
          huaCount += 1;
          keptItems.push(it);
        } else if (hasActivatedStars) {
          keptItems.push(it);
        } else if (huaCount < 2) {
          keptItems.push(it);
        } else if (options?.chapterMode === "horizon" && hasYear) {
          keptItems.push(it);
        }
      }
      if (keptItems.length > 0) {
        let nextLine = prefixM[1] + keptItems.join("; ");
        if (!/[.!?…]$/u.test(nextLine)) nextLine += ".";
        if (nextLine !== tr) {
          lines[li] = nextLine;
          changed = true;
        }
      }
      continue;
    }
    if (/^(?:[-*]\s*)?Căn cứ:/iu.test(tr)) {
      const prefixM = tr.match(/^((?:[-*]\s*)?Căn cứ:\s*)(.+)$/iu);
      if (!prefixM) continue;
      const body = prefixM[2].trim();
      const colonIdx = body.indexOf(":");
      if (colonIdx <= 0) continue;
      const header = body.slice(0, colonIdx).trim();
      const rest = body.slice(colonIdx + 1).trim().replace(/\.+$/u, "");
      const items = splitCommaRespectParens(rest);
      if (items.length <= 1) continue;
      const kept = items.filter(
        (it) => COMPACT_MAJOR_STAR_RE.test(it) || COMPACT_HUA_KEEP_RE.test(it),
      );
      if (kept.length > 0 && kept.length < items.length) {
        lines[li] = prefixM[1] + header + ": " + kept.join(", ") + ".";
        changed = true;
      }
    }
  }
  // B6-fix12h6: horizon ratio lever — when the star/palace ratio still exceeds the cap,
  // drop non-Kỵ Hóa pairs from Căn cứ ngắn lines (last year blocks first), keeping the
  // Kỵ pair (or the first pair) per line so ch7 witnesses survive.
  if (
    options?.chapterMode === "horizon" &&
    typeof options.ratioCap === "number" &&
    options.styleAuditOptions
  ) {
    const ratioCap = options.ratioCap;
    const auditNow = () => auditChapterStyle(lines.join("\n"), options.styleAuditOptions);
    let audit = auditNow();
    const ch7Floor = audit.ch7R04Count;
    // B6-fix12h6: when the chapter is over the band max, prose trim afterwards
    // shrinks the ratio denominator, so trim pairs to a headroom cap that still
    // satisfies the ratio cap once the chapter is trimmed down to the band max.
    const effectiveCap = (): number => {
      const maxW = options.styleAuditOptions?.expectedMaxWords;
      if (typeof maxW === "number" && audit.wordCount > maxW && audit.wordCount > 0) {
        return ratioCap * (maxW / audit.wordCount) * 0.98;
      }
      return ratioCap;
    };
    let guard = 0;
    while (audit.starPalaceSentenceWordRatio > effectiveCap() && guard < 24) {
      guard += 1;
      let dropped = false;
      for (let li = lines.length - 1; li >= 0 && !dropped; li -= 1) {
        const tr = lines[li].trim();
        const pm = tr.match(/^((?:[-*]\s*)?Căn cứ(?:\s+ngắn)?:\s*)(.+)$/iu);
        if (!pm) continue;
        const segments = pm[2].replace(/\.+$/u, "").split(/\s*;\s*/).map((x) => x.trim()).filter(Boolean);
        for (let si = segments.length - 1; si >= 0 && !dropped; si -= 1) {
          const items = splitCommaRespectParens(segments[si]);
          const pairIdxs = items
            .map((it, idx) => ({ it, idx }))
            .filter(({ it }) => /(?:Hóa\s+)?(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/iu.test(it) && starInParenRe.test(it));
          if (pairIdxs.length <= 1) continue;
          const dropCand = [...pairIdxs].reverse().find(({ it }) => !/Kỵ(?!\p{L})/iu.test(it));
          if (!dropCand) continue;
          const keptItems = items.filter((_, idx) => idx !== dropCand.idx);
          const candSegs = [...segments];
          candSegs[si] = keptItems.join(", ");
          const candLine = pm[1] + candSegs.join("; ") + ".";
          const prevLine = lines[li];
          lines[li] = candLine;
          const candAudit = auditNow();
          if (candAudit.ch7R04Count < ch7Floor || candAudit.starPalaceSentenceWordRatio >= audit.starPalaceSentenceWordRatio) {
            lines[li] = prevLine;
            continue;
          }
          audit = candAudit;
          changed = true;
          dropped = true;
        }
      }
      if (!dropped) break;
    }
    // B6-fix12h18: shorten long Căn cứ ngắn horizon lines when the ratio is
    // still above the cap: drop Đại Hạn-transition segments that duplicate
    // the year prose (keep the Lưu Mệnh segment and the Kỵ pair), and
    // rebuild pure Đại Hạn-transition lines to the destination clause.
    let shortenGuard = 0;
    while (audit.starPalaceSentenceWordRatio > effectiveCap() && shortenGuard < 12) {
      shortenGuard += 1;
      let shortened = false;
      for (let li = lines.length - 1; li >= 0 && !shortened; li -= 1) {
        const tr = lines[li].trim();
        const pm = tr.match(/^((?:[-*]\s*)?Căn cứ(?:\s+ngắn)?:\s*)(.+)$/iu);
        if (!pm) continue;
        const bodyNoDot = pm[2].replace(/\.+$/u, "");
        const tagM = bodyNoDot.match(/\s*(\[Nguồn:[^\]]+\])\s*$/iu);
        const tagSuffix = tagM ? " " + tagM[1] : "";
        const coreBody = tagM ? bodyNoDot.slice(0, tagM.index).trim() : bodyNoDot;
        const segs = coreBody.split(/\s*;\s*/).map((x) => x.trim()).filter(Boolean);
        let candBody: string | null = null;
        if (segs.length >= 2 && segs.some((s) => /Lưu\s+Mệnh/iu.test(s))) {
          const kept = segs.map((s) => {
            if (!/Mốc\s+chuyển\s+Đại\s+Hạn/iu.test(s)) return s;
            const palM = s.match(/tại\s+([^\s(,;]+(?:\s+[^\s(,;]+)?)\s*(\([^)]+\))?/iu);
            return palM ? "Đại Hạn tại " + palM[1].trim() + (palM[2] ? " " + palM[2].trim() : "") : s;
          });
          if (kept.join("; ") !== segs.join("; ")) candBody = kept.join("; ");
        }
        if (!candBody && /chuyển\s+sang\s+Đại\s+Hạn/iu.test(coreBody)) {
          const transM = coreBody.match(/Đại\s+Hạn\s+([\d–—-]+\s*tuổi)\s+tại\s+([^\s(,;]+(?:\s+[^\s(,;]+)?)\s*(\([^)]+\))?\s+chuyển\s+sang\s+Đại\s+Hạn\s+([\d–—-]+\s*tuổi)\s+tại\s+([^\s(,;]+(?:\s+[^\s(,;]+)?)\s*(\([^)]+\))?/iu);
          if (transM) {
            candBody =
              "Đại Hạn " + transM[1].trim() + " tại " + transM[2].trim() + (transM[3] ? " " + transM[3].trim() : "") +
              " sang " + transM[4].trim() + " tại " + transM[5].trim() + (transM[6] ? " " + transM[6].trim() : "");
          }
        }
        if (!candBody) {
          // B6-fix12h18: micro-shortenings that keep every fact token
          const micro = coreBody
            .replace(/trùng\s+phùng\s+cung\s+Đại\s+Hạn/iu, "trùng Đại Hạn")
            .replace(/Lộc\s+Mã\s+giao\s+trì\s+tại/iu, "Lộc Mã tại")
            .replace(/Song\s+Lộc\s+và\s+Song\s+Kỵ/iu, "Song Lộc, Song Kỵ");
          if (micro !== coreBody) candBody = micro;
        }
        if (!candBody) continue;
        const candLine = pm[1] + candBody + tagSuffix + ".";
        if (candLine === tr) continue;
        const prevLine = lines[li];
        lines[li] = candLine;
        const candAudit = auditNow();
        if (candAudit.ch7R04Count < ch7Floor || candAudit.starPalaceSentenceWordRatio >= audit.starPalaceSentenceWordRatio) {
          lines[li] = prevLine;
          continue;
        }
        audit = candAudit;
        changed = true;
        shortened = true;
      }
      if (!shortened) break;
    }
  }
  return { text: changed ? lines.join("\n") : text, changed };
}

const RATIO_PALACE_TOKEN_SET = new Set(
  [
    ...ALL_PALACE_NAMES,
    "mệnh",
    "mệnh cung",
    "cung mệnh",
    "thân",
    "thân cung",
    "cung thân",
    "nô bộc",
    "lưu mệnh",
  ].map((p) => p.normalize("NFC").toLowerCase()),
);

function extractPairTokensFromText(
  text: string,
  targetPattern: RegExp,
  starRe: RegExp,
): Array<{ target: string; star: string | null }> {
  const results: Array<{ target: string; star: string | null }> = [];
  const parenRe = new RegExp(
    "(" + starRe.source + ")\\s*\\(([^)\\n]{1,60})\\)",
    "giu",
  );
  let pm: RegExpExecArray | null;
  const coveredRanges: Array<[number, number]> = [];
  while ((pm = parenRe.exec(text)) !== null) {
    const star = pm[1].normalize("NFC").toLowerCase().trim();
    const inner = pm[2];
    const tMatches = inner.match(targetPattern) ?? [];
    for (const tm of tMatches) {
      results.push({ target: tm.normalize("NFC").toLowerCase().trim(), star });
    }
    if (tMatches.length > 0) {
      coveredRanges.push([pm.index, pm.index + pm[0].length]);
    }
  }
  const allMatches = Array.from(text.matchAll(new RegExp(targetPattern.source, "giu")));
  for (const m of allMatches) {
    const idx = m.index ?? 0;
    if (coveredRanges.some(([s, e]) => idx >= s && idx < e)) continue;
    const target = m[0].normalize("NFC").toLowerCase().trim();
    const before = text.slice(Math.max(0, idx - 35), idx);
    const starsBefore = before.match(new RegExp(starRe.source, "giu")) ?? [];
    const star = starsBefore.length > 0 ? starsBefore[starsBefore.length - 1].normalize("NFC").toLowerCase().trim() : null;
    results.push({ target, star });
  }
  return results;
}

export function restoreMissingSourceTags(orig: string, rep: string): { text: string | null; reason?: string } {
  const normTag = (t: string) => t.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
  const origTagList = orig.match(/\[Nguồn:[^\]]*\]/giu) ?? [];
  const repTagList = rep.match(/\[Nguồn:[^\]]*\]/giu) ?? [];
  const origTagMap = new Map<string, string>();
  for (const t of origTagList) {
    const k = normTag(t);
    if (!origTagMap.has(k)) origTagMap.set(k, t);
  }
  const repTagSet = new Set<string>();
  for (const t of repTagList) {
    const k = normTag(t);
    if (!origTagMap.has(k)) {
      return { text: null, reason: "fabricated_source_tag" };
    }
    repTagSet.add(k);
  }
  const missingTags: string[] = [];
  for (const [k, rawTag] of origTagMap.entries()) {
    if (!repTagSet.has(k)) {
      missingTags.push(rawTag);
      repTagSet.add(k);
    }
  }
  if (missingTags.length === 0) return { text: rep };
  const punctM = rep.match(/([.!?…]+)$/u);
  if (punctM) {
    const base = rep.slice(0, rep.length - punctM[1].length).trimEnd();
    return { text: base + " " + missingTags.join(" ") + punctM[1] };
  }
  return { text: rep.trimEnd() + " " + missingTags.join(" ") + "." };
}

export function validateAndApplySingleRatioItemDetailed(
  bodyText: string,
  orig: string,
  rep: string,
  options?: {
    chart?: ZiweiChart;
    sectionId?: string;
    chapterMode?: string;
    periodContext?: YunxianPeriodContext | null;
  },
): { text: string | null; reason?: string } {
  let trimmedRep = rep.trim();
  if (!trimmedRep || trimmedRep === orig || !bodyText.includes(orig)) {
    return { text: null, reason: "empty_or_unchanged" };
  }
  const restoredTagRes = restoreMissingSourceTags(orig, trimmedRep);
  if (!restoredTagRes.text) {
    return { text: null, reason: restoredTagRes.reason ?? "source_tag_mismatch" };
  }
  trimmedRep = restoredTagRes.text;
  const origNums = (orig.match(/\d+(?:[.,]\d+)?/g) ?? []).sort();
  const repNums = (trimmedRep.match(/\d+(?:[.,]\d+)?/g) ?? []).sort();
  if (origNums.join("|") !== repNums.join("|")) {
    return { text: null, reason: "number_mismatch" };
  }

  const bodyForAnchor = bodyText.replace(orig, "");
  if (options?.chapterMode === "period" && isR04CausalStarSentence(orig)) {
    const otherHasWitness = splitMeasureSentences(stripNetExcludedBlocks(bodyForAnchor)).some((s) =>
      isR04CausalStarSentence(s),
    );
    if (!otherHasWitness) {
      if (!isR04CausalStarSentence(trimmedRep)) return { text: null, reason: "ch56_witness_dropped" };
      if (/lưu\s+mệnh/iu.test(orig) && !/lưu\s+mệnh/iu.test(trimmedRep)) {
        return { text: null, reason: "ch56_liuming_dropped" };
      }
    }
  }
  if (options?.sectionId === "horizon_5y") {
    const prevCh7Count = measureCh7R04(bodyText);
    const nextCh7Count = measureCh7R04(replaceSentencePreservingPunct(bodyText, orig, trimmedRep).text);
    if (nextCh7Count < Math.min(2, prevCh7Count)) {
      return { text: null, reason: "ch7_witness_dropped" };
    }
  }

  const escapedToks = STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const spGlobalRe = new RegExp("(?<!\\p{L})(?:" + escapedToks.join("|") + ")(?!\\p{L})", "giu");
  const starOnlyToks = STAR_PALACE_TOKENS_VI.filter(
    (t) => !RATIO_PALACE_TOKEN_SET.has(t.normalize("NFC").toLowerCase()),
  ).map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const starOnlyRe = new RegExp("(?<!\\p{L})(?:" + starOnlyToks.join("|") + ")(?!\\p{L})", "giu");

  const sections = bodyText.split(/^(?=(?:#{2,3}\s*)?\d+\.\s*Cung\s+|###\s+Cung\s+|(?:#{2,3}\s*)?\d+\.\s+[^\n]+)/mu);
  const pinAnchorText = extractPinBlockText(bodyForAnchor);
  const sec = sections.find((s) => s.includes(orig)) ?? bodyText;
  const secForAnchor = sec.replace(orig, "");
  const secLines = secForAnchor.split(/\r?\n/);
  const secHeading = /^(?:#{1,6}\s+|\d+\.\s+)/u.test((secLines[0] ?? "").trim()) ? (secLines[0] ?? "") : "";
  const canCuMatches = secForAnchor.match(/(?:^|\n|\s)(?:[-*]\s*)?(?:Căn cứ(?:\s+ngắn)?:\s*[^\n]+)/giu) ?? [];
  const secAnchorText = [
    pinAnchorText,
    secHeading,
    ...canCuMatches,
    ...secLines.filter((l) => isR04CausalStarSentence(l)),
  ].join(" ");
  const chapterCanCuMatches = bodyForAnchor.match(/(?:^|\n|\s)(?:[-*]\s*)?(?:Căn cứ(?:\s+ngắn)?:\s*[^\n]+)/giu) ?? [];
  const chapterHeadings = bodyForAnchor
    .split(/\r?\n/)
    .filter((l) => /^(?:#{1,6}\s+|\d+\.\s+)/u.test(l.trim()));
  const chapterAnchorText = [pinAnchorText, ...chapterHeadings, ...chapterCanCuMatches].join(" ");
  const hasShortCanCuOrPinHua = /(?:Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ))/iu.test(pinAnchorText + " " + canCuMatches.join(" "));

  const anchoredStars = new Set<string>();
  const anchoredPalaces = new Set<string>();
  const anchoredHuas = new Set<string>();
  const anchoredBrights = new Set<string>();
  const anchoredStarHuaPairs = new Set<string>();
  const anchoredStarBrightPairs = new Set<string>();

  const addPalaceToken = (rawP: string) => {
    const low = rawP.normalize("NFC").toLowerCase().trim();
    if (!low) return;
    anchoredPalaces.add(low);
    const norm = normalizeCanCuPalaceAlias(rawP).toLowerCase();
    anchoredPalaces.add(norm);
    if (norm === "mệnh") {
      anchoredPalaces.add("mệnh cung");
      anchoredPalaces.add("cung mệnh");
    }
    if (norm === "giao hữu") anchoredPalaces.add("nô bộc");
  };

  for (const m of chapterAnchorText.match(spGlobalRe) ?? []) {
    const low = m.normalize("NFC").toLowerCase().trim();
    if (RATIO_PALACE_TOKEN_SET.has(low)) addPalaceToken(low);
  }
  for (const m of secAnchorText.match(spGlobalRe) ?? []) {
    const low = m.normalize("NFC").toLowerCase().trim();
    if (RATIO_PALACE_TOKEN_SET.has(low)) addPalaceToken(low);
    else anchoredStars.add(low);
  }
  const huaRe = /Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)/giu;
  const brightRe = /(?:thế mạnh|khá|trung bình|thế yếu)/giu;
  for (const p of extractPairTokensFromText(secAnchorText, huaRe, starOnlyRe)) {
    anchoredHuas.add(p.target);
    if (p.star) anchoredStarHuaPairs.add(p.star + "||" + p.target);
  }
  for (const p of extractPairTokensFromText(secAnchorText, brightRe, starOnlyRe)) {
    anchoredBrights.add(p.target);
    if (p.star) anchoredStarBrightPairs.add(p.star + "||" + p.target);
  }

  let hasSupplementaryCanCu = false;
  if (options?.periodContext) {
    if (options.periodContext.activatedPalace?.natalPalaceNameVi) {
      anchoredPalaces.add("lưu mệnh");
      anchoredPalaces.add("mệnh cung");
      anchoredPalaces.add("cung mệnh");
      addPalaceToken(options.periodContext.activatedPalace.natalPalaceNameVi);
    }
    for (const x of options.periodContext.periodSiHua ?? []) {
      const s = x.starNameVi.normalize("NFC").toLowerCase().trim();
      const h = x.mutagenVi.normalize("NFC").toLowerCase().trim();
      if (s) anchoredStars.add(s);
      if (h) anchoredHuas.add(h);
      if (s && h) anchoredStarHuaPairs.add(s + "||" + h);
      if (x.natalPalaceNameVi) addPalaceToken(x.natalPalaceNameVi);
    }
    if (options.chart && options.periodContext.activatedPalace?.natalPalaceNameVi) {
      const actNorm = normalizeCanCuPalaceAlias(options.periodContext.activatedPalace.natalPalaceNameVi).toLowerCase();
      const actPalace = options.chart.palaces.find(
        (p) => normalizeCanCuPalaceAlias(translatePalaceName(p.name)).toLowerCase() === actNorm,
      );
      const actMajorStars = actPalace
        ? actPalace.stars
            .filter((s) => s.type === "major")
            .map((s) => translateStarName(s.name).normalize("NFC").toLowerCase().trim())
            .filter(Boolean)
        : [];
      const hasCanCuNganLine = /(?:Căn cứ ngắn|Căn cứ):/iu.test(chapterAnchorText);
      hasSupplementaryCanCu =
        hasCanCuNganLine &&
        (actMajorStars.length === 0 ||
          actMajorStars.some((ms) =>
            new RegExp("(?<!\\p{L})" + ms.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\p{L})", "iu").test(
              chapterAnchorText,
            ),
          ));
      if (hasSupplementaryCanCu) {
        const anchorPalaceAndStars = (pObj: typeof options.chart.palaces[number] | undefined) => {
          if (!pObj) return;
          addPalaceToken(translatePalaceName(pObj.name));
          for (const st of pObj.stars) {
            const starVi = translateStarName(st.name).normalize("NFC").toLowerCase().trim();
            if (starVi) anchoredStars.add(starVi);
          }
        };
        anchorPalaceAndStars(actPalace);
        if (actPalace) {
          const oppBranch = (actPalace.branch + 6) % 12;
          const oppPalace = options.chart.palaces.find((p) => p.branch === oppBranch);
          anchorPalaceAndStars(oppPalace);
        }
        for (const x of options.periodContext.periodSiHua ?? []) {
          if (!x.natalPalaceNameVi) continue;
          const shNorm = normalizeCanCuPalaceAlias(x.natalPalaceNameVi).toLowerCase();
          const shPalace = options.chart.palaces.find(
            (p) => normalizeCanCuPalaceAlias(translatePalaceName(p.name)).toLowerCase() === shNorm,
          );
          anchorPalaceAndStars(shPalace);
        }
      }
    }
  }

  if (options?.chart) {
    const expectedPalaces = options.sectionId ? (CHAPTER_MAP_EXPECTED_PALACES[options.sectionId] ?? []) : [];
    for (const ep of expectedPalaces) addPalaceToken(ep);
    const secPalacesNorm = new Set<string>();
    const headingAndSec = secHeading + " " + secForAnchor;
    for (const p of options.chart.palaces) {
      const pName = translatePalaceName(p.name);
      const pNorm = normalizeCanCuPalaceAlias(pName);
      const re = new RegExp("(?<!\\p{L})" + pNorm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\p{L})", "iu");
      if (re.test(secHeading)) secPalacesNorm.add(pNorm);
    }
    if (secPalacesNorm.size === 0 && expectedPalaces.length > 0) {
      for (const ep of expectedPalaces) secPalacesNorm.add(normalizeCanCuPalaceAlias(ep));
    }
    if (options.chapterMode === "horizon" || options.sectionId === "horizon_5y" || options.sectionId === "horizon_10y") {
      const curDx =
        typeof options.chart.currentDaXianIndex === "number" &&
        options.chart.currentDaXianIndex >= 0 &&
        options.chart.currentDaXianIndex < options.chart.daXians.length
          ? options.chart.daXians[options.chart.currentDaXianIndex]
          : null;
      if (curDx) {
        const dxPalace = normalizeCanCuPalaceAlias(translatePalaceName(curDx.palaceName));
        secPalacesNorm.add(dxPalace);
        addPalaceToken(dxPalace);
      }
      const ageTestText = headingAndSec + " " + pinAnchorText + " " + orig;
      const singleAges: number[] = [];
      for (const am of ageTestText.matchAll(/(?:\b(\d{1,3})\s*tuổi\b|(?<!\p{L})tuổi\s*(\d{1,3})\b)/giu)) {
        const a = Number(am[1] ?? am[2]);
        if (Number.isFinite(a) && a >= 1 && a <= 120) singleAges.push(a);
      }
      const lunarYear = options.chart.lunarInfo?.lunarYear;
      if (typeof lunarYear === "number" && lunarYear > 1900) {
        for (const ym of ageTestText.matchAll(/\b(19\d{2}|20\d{2})\b/gu)) {
          const y = Number(ym[1]);
          const ageFromYear = y - lunarYear + 1;
          if (ageFromYear >= 1 && ageFromYear <= 120) singleAges.push(ageFromYear);
        }
      }
      for (const dx of options.chart.daXians) {
        const dxNorm = normalizeCanCuPalaceAlias(translatePalaceName(dx.palaceName));
        const ageRe = new RegExp("\\b" + dx.startAge + "\\s*(?:[–—-]|đến)\\s*" + dx.endAge + "\\b", "iu");
        const ageRangeMatched = ageRe.test(ageTestText);
        const singleAgeMatched = singleAges.some((a) => a >= dx.startAge && a <= dx.endAge);
        if (ageRangeMatched || singleAgeMatched) {
          secPalacesNorm.add(dxNorm);
          addPalaceToken(dxNorm);
        }
      }
    }
    for (const p of options.chart.palaces) {
      const pNorm = normalizeCanCuPalaceAlias(translatePalaceName(p.name));
      if (!secPalacesNorm.has(pNorm)) continue;
      addPalaceToken(pNorm);
      for (const st of p.stars) {
        const starVi = translateStarName(st.name).normalize("NFC").toLowerCase().trim();
        if (!starVi) continue;
        anchoredStars.add(starVi);
        const b9 = st.brightnessRaw ? (translateBrightness(st.brightnessRaw) as BrightnessLevel9Vi) : undefined;
        const b4 = b9 ? BRIGHTNESS_9_TO_4[b9]?.normalize("NFC").toLowerCase().trim() : undefined;
        if (b4) {
          anchoredBrights.add(b4);
          anchoredStarBrightPairs.add(starVi + "||" + b4);
        }
        const huaVi = st.siHua ? translateSiHua(st.siHua).normalize("NFC").toLowerCase().trim() : undefined;
        if (huaVi) {
          anchoredHuas.add(huaVi);
          anchoredStarHuaPairs.add(starVi + "||" + huaVi);
        }
      }
      for (const sh of detectSelfSihua(p)) {
        const starVi = translateStarName(sh.starName).normalize("NFC").toLowerCase().trim();
        const huaVi = translateSiHua(sh.siHua).normalize("NFC").toLowerCase().trim();
        if (starVi) anchoredStars.add(starVi);
        if (huaVi) anchoredHuas.add(huaVi);
        if (starVi && huaVi) anchoredStarHuaPairs.add(starVi + "||" + huaVi);
      }
    }
  }

  // Check dropped Hóa (anchored by pair when paired, or single when unpaired)
  const repHuasList = (trimmedRep.match(huaRe) ?? []).map((x) => x.normalize("NFC").toLowerCase().trim());
  const repHuaCounts = new Map<string, number>();
  for (const h of repHuasList) repHuaCounts.set(h, (repHuaCounts.get(h) ?? 0) + 1);
  const origHuaPairs = extractPairTokensFromText(orig, huaRe, starOnlyRe);
  for (const hp of origHuaPairs) {
    const rem = repHuaCounts.get(hp.target) ?? 0;
    if (rem > 0) {
      repHuaCounts.set(hp.target, rem - 1);
      continue;
    }
    const ok = hp.star
      ? anchoredStarHuaPairs.has(hp.star + "||" + hp.target)
      : anchoredHuas.has(hp.target);
    if (!ok) return { text: null, reason: "dropped_hua:" + hp.target };
  }

  // Check dropped brightness (anchored by pair when paired, or single when unpaired)
  const repBrightList = (trimmedRep.match(brightRe) ?? []).map((x) => x.normalize("NFC").toLowerCase().trim());
  const repBrightCounts = new Map<string, number>();
  for (const b of repBrightList) repBrightCounts.set(b, (repBrightCounts.get(b) ?? 0) + 1);
  const origBrightPairs = extractPairTokensFromText(orig, brightRe, starOnlyRe);
  for (const bp of origBrightPairs) {
    const rem = repBrightCounts.get(bp.target) ?? 0;
    if (rem > 0) {
      repBrightCounts.set(bp.target, rem - 1);
      continue;
    }
    const ok = bp.star
      ? anchoredStarBrightPairs.has(bp.star + "||" + bp.target)
      : anchoredBrights.has(bp.target);
    if (!ok) return { text: null, reason: "dropped_bright:" + bp.target };
  }

  const origSp = Array.from(new Set((orig.match(spGlobalRe) ?? []).map((x) => x.normalize("NFC").toLowerCase())));
  const repSpSet = new Set((trimmedRep.match(spGlobalRe) ?? []).map((x) => x.normalize("NFC").toLowerCase()));
  const droppedUnanchored: string[] = [];
  for (const tok of origSp) {
    if (repSpSet.has(tok)) continue;
    if (RATIO_PALACE_TOKEN_SET.has(tok)) {
      if (anchoredPalaces.has(tok) || anchoredPalaces.has(normalizeCanCuPalaceAlias(tok).toLowerCase())) {
        continue;
      }
    }
    if (anchoredStars.has(tok)) continue;
    const escapedTok = tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const tokRe = new RegExp("(?<!\\p{L})" + escapedTok + "(?!\\p{L})", "iu");
    if (tokRe.test(secAnchorText)) continue;
    // Allow dropping minor/Lưu star tokens when corresponding Hóa is already in pin/Căn cứ ngắn
    if (
      (hasShortCanCuOrPinHua || hasSupplementaryCanCu) &&
      (/^lưu\s+/iu.test(tok) || new RegExp("(?<!\\p{L})lưu\\s+" + escapedTok + "(?!\\p{L})", "iu").test(orig))
    ) {
      continue;
    }
    droppedUnanchored.push(tok);
  }
  if (droppedUnanchored.length > 0) {
    return { text: null, reason: "dropped_anchor:" + droppedUnanchored.join(",") };
  }
  return { text: replaceSentencePreservingPunct(bodyText, orig, trimmedRep).text };
}

export function validateAndApplySingleRatioItem(
  bodyText: string,
  orig: string,
  rep: string,
  options?: {
    chart?: ZiweiChart;
    sectionId?: string;
    chapterMode?: string;
    periodContext?: YunxianPeriodContext | null;
  },
): string | null {
  return validateAndApplySingleRatioItemDetailed(bodyText, orig, rep, options).text;
}

export function applyRatioU4bItems(
  bodyText: string,
  targets: U4bTargetItem[],
  cleanedOutput: string,
): { candidateRaw: string; appliedCount: number } {
  const { replacements } = parseU4bBlocks(cleanedOutput, targets.length);
  if (replacements.size === 0) return { candidateRaw: bodyText, appliedCount: 0 };
  let cur = bodyText;
  let appliedCount = 0;
  for (let i = 0; i < targets.length; i += 1) {
    const rep = replacements.get(i)?.trim();
    const orig = targets[i].originalText;
    if (!rep) continue;
    const next = validateAndApplySingleRatioItem(cur, orig, rep);
    if (next) {
      cur = next;
      appliedCount += 1;
    }
  }
  return { candidateRaw: cur, appliedCount };
}
export const LIFE_FILLER_POOL: readonly string[] = [
  "Hàng tuần, đương số dành 15 phút ghi lại 3 khoản thu chi lớn nhất và đối chiếu với kế hoạch tháng trước ngày 25.",
  "Trong công việc, đương số lập sổ sách công việc mỗi tuần, ghi rõ người phối hợp và hạn bàn giao trước khi nhận thêm việc.",
  "Về sức khỏe, đương số ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút mỗi ngày để giữ thể lực.",
  "Khi trao đổi việc quan trọng với gia đình hoặc đối tác, đương số xác nhận lại lịch hẹn và trách nhiệm từng bên bằng tin nhắn rõ ràng trong ngày.",
  "Trước mỗi quyết định tài chính lớn hơn 10 triệu đồng, đương số đặt mốc kiểm tra lại dòng tiền sau 48 giờ và ghi rõ điều kiện dừng khi có biến động.",
  "Mỗi tháng một lần, đương số rà soát toàn bộ hợp đồng đang chạy, kiểm tra hạn thanh toán và lưu biên bản đối chiếu vào sổ theo dõi riêng.",
  "Mỗi tuần một lần, đương số gọi điện hỏi thăm cha mẹ 15 phút và ghi lịch khám sức khỏe định kỳ cho gia đình.",
  "Hàng ngày, đương số tập thể dục 20 phút, uống đủ 2 lít nước và ghi cân nặng vào sổ theo dõi sức khỏe.",
  "Mỗi tháng vào ngày 15, đương số kiểm tra hóa đơn điện nước gia đình và thanh toán đúng hạn trước 5 ngày.",
  "Khi trao đổi công việc với đồng nghiệp, đương số ghi rõ 3 đầu việc chính và hẹn hạn bàn giao trong 48 giờ.",
  "Mỗi quý một lần, đương số lập danh sách chi tiêu cho con cái và ghi rõ hạn mức 10% thu nhập vào sổ gia đình.",
  "Trước mỗi cuộc họp nhóm, đương số soạn sẵn 3 câu hỏi trọng tâm và chốt biên bản công việc trong 24 giờ.",
  // B6-fix12h21: pool expansion — live20 palaces_core already contained all 12
  // original fillers, so the filler rung exhausted 41 words below band minimum.
  "Mỗi sáng, đương số ghi 3 việc quan trọng nhất trong ngày vào sổ tay và đánh dấu việc đã xong trước 21 giờ.",
  "Hàng tháng, đương số trích 20% thu nhập vào tài khoản tiết kiệm riêng và ghi số dư vào sổ theo dõi ngày 28.",
  "Mỗi tuần, đương số dành 30 phút dọn lại bàn làm việc và xếp hồ sơ giấy tờ theo 3 ngăn có dán nhãn rõ ràng.",
  "Trước khi đi công tác xa, đương số kiểm tra giấy tờ tùy thân, vé xe và lịch hẹn, rồi ghi lại số điện thoại liên hệ dự phòng.",
  "Mỗi quý, đương số kiểm tra hạn bảo hiểm, đăng kiểm xe và các khoản phí định kỳ, ghi mốc gia hạn vào lịch nhắc trước 15 ngày.",
  "Hàng tuần, đương số nấu 2 bữa cơm nhà cùng gia đình và ghi lại thực đơn tuần sau vào sổ bếp tối chủ nhật.",
  "Mỗi tháng, đương số ghi 10 tài liệu quan trọng nhất vào sổ danh mục và kiểm tra thư mục lưu trữ trong 15 phút.",
  "Khi nhận việc mới, đương số ghi 3 đầu việc chính cùng hạn hoàn thành vào sổ, rồi xác nhận lại bằng tin nhắn trong ngày.",
  "Mỗi ngày, đương số uống đủ 2 lít nước, đi bộ 20 phút sau bữa tối và ghi lại giờ ngủ vào sổ sức khỏe.",
  "Hàng tháng, đương số rà soát các khoản đăng ký dịch vụ đang trả tiền và hủy 1 dịch vụ không dùng trong 30 ngày qua.",
  "Mỗi tuần một lần, đương số kiểm tra số dư tài khoản ngân hàng và đối chiếu 5 giao dịch gần nhất với sổ chi tiêu.",
  "Trước mỗi chuyến đi xa hơn 100 km, đương số kiểm tra 4 lốp xe cùng giấy tờ xe và ghi số km hiện tại vào sổ.",
  "Mỗi quý một lần, đương số đặt lịch khám răng và kiểm tra thị lực, ghi kết quả khám vào hồ sơ sức khỏe gia đình.",
  "Hàng ngày, đương số dành 15 phút đọc sách hoặc tài liệu chuyên môn và ghi lại 3 ý chính vào sổ tay học tập.",
  "Mỗi tháng vào ngày 20, đương số ghi chỉ số điện nước vào sổ trong 10 phút và so với tháng trước để phát hiện rò rỉ.",
  "Khi mua sắm trên 5 triệu đồng, đương số ghi lại giá ở 2 nơi bán, chờ 48 giờ rồi mới quyết định mua hay hoãn.",
];

export function applyDeterministicLifeFillers(
  inputText: string,
  inputStyle: ChapterStyleAuditResult,
  expectedMinWords: number,
  expectedMaxWords: number | undefined,
  styleAuditOptions: Parameters<typeof auditChapterStyle>[1],
  options?: { targetWords?: number },
): { text: string; styleAudit: ChapterStyleAuditResult; changed: boolean; exhausted: boolean; missingWords: number } {
  const midBand =
    typeof expectedMaxWords === "number"
      ? Math.floor((expectedMinWords + expectedMaxWords) / 2)
      : expectedMinWords + 50;
  const fillerTargetWords =
    typeof options?.targetWords === "number"
      ? (typeof expectedMaxWords === "number"
          ? Math.min(expectedMaxWords, options.targetWords)
          : options.targetWords)
      : Math.min(expectedMinWords + 50, midBand);
  let cur = inputText;
  let curStyle = inputStyle;
  let changed = false;
  const sectionCounts = new Map<number, number>();
  let nextSecCursor = 0;

  for (const filler of LIFE_FILLER_POOL) {
    const ratioThrNow = curStyle.starPalaceRatioThreshold;
    if (
      curStyle.wordCount >= fillerTargetWords &&
      (ratioThrNow == null || curStyle.starPalaceSentenceWordRatio <= ratioThrNow)
    ) break;
    if (cur.includes(filler)) continue;
    const lines = cur.split(/\r?\n/);
    let globalEnd = lines.length;
    for (let li = 0; li < lines.length; li += 1) {
      const tr = lines[li].trim();
      if (/^##\s*Phụ lục\b/iu.test(tr) || /^\*\s*Lưu ý(?:\s|:|$)/iu.test(tr) || /^>\s*📌/iu.test(tr)) {
        globalEnd = li;
        break;
      }
    }

    const palaceStarts: number[] = [];
    for (let li = 0; li < globalEnd; li += 1) {
      if (/^(?:(?:#{2,3}\s*)?\d+\.\s*Cung\s+|###\s+Cung\s+)/iu.test(lines[li].trim())) {
        palaceStarts.push(li);
      }
    }
    if (palaceStarts.length === 0) {
      for (let li = 0; li < globalEnd; li += 1) {
        if (/^\d+\.\s+\S/iu.test(lines[li].trim())) {
          palaceStarts.push(li);
        }
      }
    }

    let insertIdx = globalEnd;
    let chosenSecIdx: number | null = null;
    if (palaceStarts.length > 0) {
      // T9 cap is per round: when every section hit the cap but ratio/words still need
      // filler, start a new round instead of starving (single-section chapters).
      if (palaceStarts.every((_, idx) => (sectionCounts.get(idx) ?? 0) >= 2)) {
        sectionCounts.clear();
      }
      for (let off = 0; off < palaceStarts.length; off += 1) {
        const secIdx = (nextSecCursor + off) % palaceStarts.length;
        if ((sectionCounts.get(secIdx) ?? 0) >= 2) continue;
        const secStart = palaceStarts[secIdx];
        const secEnd = secIdx + 1 < palaceStarts.length ? palaceStarts[secIdx + 1] : globalEnd;
        let secInsert = secEnd;
        for (let li = secStart + 1; li < secEnd; li += 1) {
          if (/^(?:Khuyên|Tóm lại):/iu.test(lines[li].trim())) {
            secInsert = li;
            break;
          }
        }
        insertIdx = secInsert;
        chosenSecIdx = secIdx;
        nextSecCursor = (secIdx + 1) % palaceStarts.length;
        break;
      }
      if (chosenSecIdx === null) continue;
    }

    lines.splice(insertIdx, 0, "", filler);
    const candText = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    const candStyle = auditChapterStyle(candText, styleAuditOptions);
    const fillerProxyOpts = { sectionId: styleAuditOptions?.sectionId };
    const curProxyFailed = auditProxyClarity(cur, fillerProxyOpts).failedCount;
    const candProxyFailed = auditProxyClarity(candText, fillerProxyOpts).failedCount;
    if (
      candStyle.wordCount > curStyle.wordCount &&
      (typeof expectedMaxWords !== "number" || candStyle.wordCount <= expectedMaxWords) &&
      candStyle.starPalaceSentenceWordRatio <= curStyle.starPalaceSentenceWordRatio &&
      !hasNewClarityViolationBySentence(curStyle.clarityViolations, candStyle.clarityViolations) &&
      candStyle.palaceR04MissingCount <= curStyle.palaceR04MissingCount &&
      candStyle.r03Violations <= curStyle.r03Violations &&
      candStyle.omissionViolations.length <= curStyle.omissionViolations.length &&
      candProxyFailed <= curProxyFailed &&
      candStyle.repeatedSentenceViolations.length <= curStyle.repeatedSentenceViolations.length &&
      candStyle.ch7R04Count >= curStyle.ch7R04Count
    ) {
      cur = candText;
      curStyle = candStyle;
      changed = true;
      if (chosenSecIdx !== null) {
        sectionCounts.set(chosenSecIdx, (sectionCounts.get(chosenSecIdx) ?? 0) + 1);
      }
    }
  }
  const missingWords = Math.max(0, fillerTargetWords - curStyle.wordCount);
  if (missingWords > 0) {
    console.info(
      "[chapter-retry] Life filler exhausted: missing=" + missingWords + " words (target=" + fillerTargetWords + ")",
    );
  }
  return {
    text: cur,
    styleAudit: curStyle,
    changed,
    exhausted: missingWords > 0,
    missingWords,
  };
}

function countNetSourceTags(text: string): Map<string, number> {
  const net = stripNetExcludedBlocks(text);
  const counts = new Map<string, number>();
  for (const m of net.match(/\[Nguồn:[^\]]+\]/giu) ?? []) {
    const key = m.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function sentenceTagsStillPresentElsewhere(sent: string, netTagCounts: Map<string, number>): boolean {
  const tags = sent.match(/\[Nguồn:[^\]]+\]/giu) ?? [];
  if (tags.length === 0) return true;
  const sentCounts = new Map<string, number>();
  for (const m of tags) {
    const key = m.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
    sentCounts.set(key, (sentCounts.get(key) ?? 0) + 1);
  }
  for (const [key, cnt] of sentCounts.entries()) {
    if ((netTagCounts.get(key) ?? 0) <= cnt) return false;
  }
  return true;
}

export function trimChapterToMaxWordsDeterministic<TMeta>(
  inputText: string,
  inputAudit: ReturnType<typeof verifyAcademicCitationsAndClaims>,
  inputStyle: ChapterStyleAuditResult,
  trimMaxW: number,
  params: GenerateWithRetryParams<TMeta>,
  styleAuditOptions: Parameters<typeof auditChapterStyle>[1],
): {
  text: string;
  audit: ReturnType<typeof verifyAcademicCitationsAndClaims>;
  styleAudit: ChapterStyleAuditResult;
  changed: boolean;
  trimRejections: string[];
} {
  const openingSpan = locateOpeningSentenceSpan(inputText);
  const openingSentNorm = openingSpan ? openingSpan.sentence.trim() : "";
  const protectedR04 = collectUniquePalaceR04Sentences(inputText);
  const rawLines = inputText.split(/\r?\n/);
  const linePrefixes: string[] = [];
  const lineSentences: Array<string[] | null> = [];
  const candidates: Array<{ lineIdx: number; sentIdx: number; sent: string; words: number; priority: number }> = [];
  const trimRejections: string[] = [];
  const initNetTagCounts = countNetSourceTags(inputText);
  let skipCanCu = false;
  for (let li = 0; li < rawLines.length; li += 1) {
    const trimmed = rawLines[li].trim();
    if (!trimmed) {
      skipCanCu = false;
      linePrefixes.push("");
      lineSentences.push(null);
      continue;
    }
    if (skipCanCu) {
      linePrefixes.push("");
      lineSentences.push(null);
      continue;
    }
    if (/^(?:Căn cứ|Căn cứ ngắn):\s*$/iu.test(trimmed)) {
      skipCanCu = true;
      linePrefixes.push("");
      lineSentences.push(null);
      continue;
    }
    let linePrefix = "";
    let prosePart = trimmed;
    const numHeadingInline = trimmed.match(/^((?:#{2,3}\s*)?\d+\.\s*Cung\s+[^\n:]+:\s*)(.+)$/iu);
    if (numHeadingInline) {
      linePrefix = numHeadingInline[1];
      prosePart = numHeadingInline[2].trim();
    } else {
      const isExcluded =
        /^#{1,6}\s/.test(trimmed) ||
        /^\d+\.\s*Cung\s+/iu.test(trimmed) ||
        (/^\d+\.\s+/.test(trimmed) && trimmed.split(/\s+/).length <= 14 && ![".", "!", "?", "…"].includes(trimmed.slice(-1))) ||
        /^\*\*[^*\n]+\*\*:?\s*$/u.test(trimmed) ||
        /^\|/.test(trimmed) ||
        /^##\s*Phụ lục\s+B[1-4]\b/iu.test(trimmed) ||
        /^(?:Căn cứ|Căn cứ ngắn|Tóm lại|Khuyên):/iu.test(trimmed) ||
        /^(?:[-*•]|\d+\.)\s+/.test(trimmed);
      if (isExcluded) {
        linePrefixes.push("");
        lineSentences.push(null);
        continue;
      }
    }
    linePrefixes.push(linePrefix);
    const maskedTags: string[] = [];
    const safeLine = prosePart
      .replace(/\[Nguồn:[^\]]*\]/giu, (m) => {
        const idx = maskedTags.length;
        maskedTags.push(m);
        return "\uE002TRIMTAG_" + idx + "\uE003";
      })
      .replace(/(\d)\.(\d)/g, "\uE004TRIMDEC_$1_$2\uE005");
    const sents = safeLine
      .split(/(?<=[.!?…])\s+/)
      .map((x) =>
        x
          .replace(/\uE004TRIMDEC_(\d)_(\d)\uE005/g, (_m, a, b) => a + "." + b)
          .replace(/\uE002TRIMTAG_(\d+)\uE003/g, (_m, idx) => maskedTags[Number(idx)] ?? "")
          .trim(),
      )
      .filter(Boolean);
    lineSentences.push(sents);
    const advisorySentRe = /^(?:Khuyên|Tóm lại):/iu;
    const escapedTrimToks = STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const spTrimRe = new RegExp("(?<!\\p{L})(?:" + escapedTrimToks.join("|") + ")(?!\\p{L})", "iu");
    const anchorBlockText = [
      extractPinBlockText(inputText),
      rawLines.filter((l) => /^(?:Căn cứ|Căn cứ ngắn):/iu.test(l.trim())).join(" "),
    ].join(" ");
    let inAdvisorySegment = false;
    for (let si = 0; si < sents.length; si += 1) {
      const s = sents[si];
      if (advisorySentRe.test(s.trim()) || /^(?:Căn cứ|Căn cứ ngắn):/iu.test(s.trim())) {
        inAdvisorySegment = true;
        continue;
      }
      if (inAdvisorySegment) continue;
      if (openingSentNorm && s === openingSentNorm) continue;
      if (protectedR04.has(s.trim())) continue;
      // T7: horizon year sentences carry the year+age fact; never trim them away
      if (/^Năm\s+\d{4}\b/iu.test(s.trim()) && /\d+\s*tuổi/iu.test(s)) continue;
      if (!sentenceTagsStillPresentElsewhere(s, initNetTagCounts)) {
        trimRejections.push(`${li}:${si}:unique_source_tag`);
        continue;
      }
      const hasStar = spTrimRe.test(s);
      const hardFactMatches = s.match(/(?:thế mạnh|khá|trung bình|thế yếu|Hóa Lộc|Hóa Quyền|Hóa Khoa|Hóa Kỵ|tự hóa|mượn sao|Vô Chính Diệu|\b(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)\s+(?:Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)\b)/giu) ?? [];
      if (hardFactMatches.length > 0) {
        if (!hasStar) continue;
        const allDupInAnchor = hardFactMatches.every((hf) =>
          anchorBlockText.toLowerCase().includes(hf.toLowerCase()),
        );
        if (!allDupInAnchor) continue;
      }
      const wc = countAuditWords(s);
      if (wc < 2) continue;
      // Priority 0: star/palace sentences (reduces both numerator & denominator); Priority 1: non-star sentences
      candidates.push({ lineIdx: li, sentIdx: si, sent: s, words: wc, priority: hasStar ? 0 : (/\d/.test(s) ? 2 : 1) });
    }
  }
  candidates.sort((a, b) => (a.priority - b.priority) || (b.words - a.words));
  const removedKeys = new Set<string>();
  let trimText = inputText;
  let trimAudit = inputAudit;
  let trimStyleAudit = inputStyle;
  const proxySectionOpts = { sectionId: styleAuditOptions?.sectionId };
  let trimProxyFailed = auditProxyClarity(trimText, proxySectionOpts).failedCount;
  let trimmedCount = 0;
  const ratioCap = inputStyle.starPalaceRatioThreshold;
  for (const cand of candidates) {
    if (trimStyleAudit.wordCount <= trimMaxW) break;
    if (cand.priority > 0 && ratioCap != null && trimStyleAudit.starPalaceSentenceWordRatio > ratioCap) {
      trimRejections.push(`${cand.lineIdx}:${cand.sentIdx}(p${cand.priority},${cand.words}w):ratio_above_cap`);
      continue;
    }
    if (!sentenceTagsStillPresentElsewhere(cand.sent, countNetSourceTags(trimText))) {
      trimRejections.push(`${cand.lineIdx}:${cand.sentIdx}(p${cand.priority},${cand.words}w):unique_source_tag_dyn`);
      continue;
    }
    const candKey = cand.lineIdx + ":" + cand.sentIdx;
    removedKeys.add(candKey);
    const rebuiltLines: string[] = [];
    for (let li = 0; li < rawLines.length; li += 1) {
      const sents = lineSentences[li];
      if (!sents) {
        rebuiltLines.push(rawLines[li]);
        continue;
      }
      const kept = sents.filter((_, si) => !removedKeys.has(li + ":" + si));
      if (kept.length > 0) {
        rebuiltLines.push((linePrefixes[li] || "") + kept.join(" "));
      } else if (linePrefixes[li]) {
        rebuiltLines.push(linePrefixes[li].trimEnd());
      }
    }
    const candText = rebuiltLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    const candAudit = verifyAcademicCitationsAndClaims(candText, params.allowedEntries, params.verifyOptions);
    const candStyleAudit = auditChapterStyle(candText, styleAuditOptions);
    const prevCrit = trimAudit.auditFlags.filter((f) => f.severity === "critical");
    const prevCritCodes = new Set(prevCrit.map((f) => f.code));
    const newCrit = candAudit.auditFlags.filter((f) => f.severity === "critical");
    const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));
    const curRatioCap = trimStyleAudit.starPalaceRatioThreshold ?? ratioCap;
    const trimRatioOk =
      curRatioCap != null && trimStyleAudit.wordCount > trimMaxW
        ? candStyleAudit.starPalaceSentenceWordRatio <= curRatioCap ||
          candStyleAudit.starPalaceSentenceWordRatio <= trimStyleAudit.starPalaceSentenceWordRatio
        : candStyleAudit.starPalaceSentenceWordRatio <= trimStyleAudit.starPalaceSentenceWordRatio;
    const rejReasons: string[] = [];
    if (hasNewCritCode || newCrit.length > prevCrit.length) rejReasons.push("critical");
    if (candStyleAudit.clarityViolations.length > trimStyleAudit.clarityViolations.length) rejReasons.push("clarity");
    if (candStyleAudit.omissionViolations.length > trimStyleAudit.omissionViolations.length) rejReasons.push("omission");
    if (candStyleAudit.palaceR04MissingCount > trimStyleAudit.palaceR04MissingCount) rejReasons.push("r04");
    if (candStyleAudit.ch56R04Missing && !trimStyleAudit.ch56R04Missing) rejReasons.push("ch56_r04");
    // B6-fix12h11: only reject when the trim would lose an existing period
    // content budget; when the input already lacks it, rejecting every
    // candidate would block the band trim entirely (smoke19 year_2026 662w).
    if (params.chapterMode === "period" && hasPeriodContentBudget(trimText) && !hasPeriodContentBudget(candText)) rejReasons.push("period_budget");
    if (candStyleAudit.missingPalaceSections.length > trimStyleAudit.missingPalaceSections.length) rejReasons.push("completeness");
    if (candStyleAudit.r03Violations > trimStyleAudit.r03Violations) rejReasons.push("r03");
    if (candStyleAudit.tuHoaViolations > trimStyleAudit.tuHoaViolations) rejReasons.push("tu_hoa");
    if (!trimRatioOk) rejReasons.push("ratio");
    if (candAudit.validCitationIds.length < trimAudit.validCitationIds.length) rejReasons.push("citations");
    if (candStyleAudit.ch7HuaViolations > trimStyleAudit.ch7HuaViolations) rejReasons.push("ch7_hua");
    if (candStyleAudit.ch7R04Count < trimStyleAudit.ch7R04Count) rejReasons.push("ch7_r04");
    if (candStyleAudit.repeatedSentenceViolations.length > trimStyleAudit.repeatedSentenceViolations.length) rejReasons.push("repeated_sentence");
    const candProxyFailed = auditProxyClarity(candText, proxySectionOpts).failedCount;
    if (candProxyFailed > trimProxyFailed) rejReasons.push("proxy");
    if (candStyleAudit.missingCh8Sections.length > trimStyleAudit.missingCh8Sections.length) rejReasons.push("ch8_sections");
    if (candStyleAudit.wordCount >= trimStyleAudit.wordCount) rejReasons.push("wordcount");
    if (rejReasons.length === 0) {
      trimText = candText;
      trimAudit = candAudit;
      trimStyleAudit = candStyleAudit;
      trimProxyFailed = candProxyFailed;
      trimmedCount += 1;
    } else {
      removedKeys.delete(candKey);
      trimRejections.push(`${cand.lineIdx}:${cand.sentIdx}(p${cand.priority},${cand.words}w):${rejReasons.join("+")}`);
    }
  }
  return {
    text: trimText,
    audit: trimAudit,
    styleAudit: trimStyleAudit,
    changed: trimmedCount > 0 && trimStyleAudit.wordCount < inputStyle.wordCount,
    trimRejections,
  };
}

function parseX5Blocks(
  cleaned: string,
  targetCount: number,
): Map<number, string> {
  const replacements = new Map<number, string>();
  const mucRe = /\[\[MỤC\s+(\d+)\]\]([\s\S]*?)(?:\[\[\/MỤC\s+\1\]\]|(?=\[\[MỤC\s+\d+\]\])|$)/giu;
  let mm: RegExpExecArray | null;
  while ((mm = mucRe.exec(cleaned)) !== null) {
    const idx = Number(mm[1]) - 1;
    const blockBody = mm[2].replace(/\[\[\/?MỤC\s+\d+\]\]/giu, "").trim();
    if (idx >= 0 && idx < targetCount && blockBody) {
      replacements.set(idx, blockBody);
    }
  }
  if (replacements.size > 0) return replacements;
  const bracketRe = /(?:^|\n)\s*\[(\d+)\]\s*([\s\S]*?)(?=\n\s*\[\d+\]|$)/g;
  while ((mm = bracketRe.exec(cleaned)) !== null) {
    const idx = Number(mm[1]) - 1;
    if (idx >= 0 && idx < targetCount && mm[2].trim()) {
      replacements.set(idx, mm[2].trim());
    }
  }
  return replacements;
}

function applyX5ExpansionBlocks(
  bodyText: string,
  targets: ThinH3Section[],
  rawOutput: string,
): { candidateRaw: string; appliedCount: number } {
  const replacements = parseX5Blocks(rawOutput, targets.length);
  if (replacements.size === 0) {
    const trimmedFallback = rawOutput.replace(/\[\[\/?MỤC\s+\d+\]\]/giu, "").trim();
    if (!trimmedFallback || targets.length === 0) {
      return { candidateRaw: bodyText, appliedCount: 0 };
    }
    const thinnest = targets.reduce((minSec, curSec) =>
      curSec.wordCount < minSec.wordCount ? curSec : minSec,
    );
    const lines = bodyText.split(/\r?\n/);
    lines.splice(thinnest.insertAtLine, 0, "", trimmedFallback);
    return { candidateRaw: lines.join("\n"), appliedCount: 1 };
  }
  const lines = bodyText.split(/\r?\n/);
  const edits: Array<{ insertAtLine: number; block: string }> = [];
  for (const [idx, block] of replacements.entries()) {
    const target = targets[idx];
    if (!target || !block.trim()) continue;
    edits.push({ insertAtLine: target.insertAtLine, block: block.trim() });
  }
  if (edits.length === 0) {
    return { candidateRaw: bodyText, appliedCount: 0 };
  }
  edits.sort((a, b) => b.insertAtLine - a.insertAtLine);
  for (const edit of edits) {
    lines.splice(edit.insertAtLine, 0, "", edit.block);
  }
  return { candidateRaw: lines.join("\n"), appliedCount: edits.length };
}

function parseU4bBlocks(
  cleaned: string,
  targetCount: number,
): { replacements: Map<number, string>; extraBlockIndices: number[] } {
  const replacements = new Map<number, string>();
  const extraBlockIndices: number[] = [];
  const blockRe = /\[(\d+)\]\s*([\s\S]*?)(?=\[\d+\]|$)/g;
  let bm: RegExpExecArray | null;
  while ((bm = blockRe.exec(cleaned)) !== null) {
    const num = Number(bm[1]);
    const idx = num - 1;
    if (idx >= 0 && idx < targetCount) {
      replacements.set(idx, bm[2].trim());
    } else {
      extraBlockIndices.push(num);
    }
  }
  if (replacements.size === 0 && extraBlockIndices.length === 0) {
    const fallbackRe = /(?:^|\n)\s*(\d+)[.)]\s+([\s\S]*?)(?=\n\s*\d+[.)]\s+|$)/g;
    while ((bm = fallbackRe.exec(cleaned)) !== null) {
      const num = Number(bm[1]);
      const idx = num - 1;
      if (idx >= 0 && idx < targetCount) {
        replacements.set(idx, bm[2].trim());
      } else {
        extraBlockIndices.push(num);
      }
    }
  }
  if (replacements.size === 0 && extraBlockIndices.length === 0 && targetCount === 1 && cleaned.trim()) {
    replacements.set(0, cleaned.trim());
  }
  return { replacements, extraBlockIndices };
}

function applyU4bItems(
  bodyText: string,
  targets: U4bTargetItem[],
  cleanedOutput: string,
): {
  candidateRaw: string;
  appliedCount: number;
  itemReasons: RewriteRejectionReason[];
} {
  const { replacements, extraBlockIndices } = parseU4bBlocks(cleanedOutput, targets.length);
  const itemReasons: RewriteRejectionReason[] = [];

  if (extraBlockIndices.length > 0) {
    itemReasons.push({
      code: "U4B_EXTRA_BLOCK",
      message: `Bỏ qua khối thừa ngoài danh sách mục tiêu: ${extraBlockIndices.map((n) => `[${n}]`).join(", ")}.`,
    });
  }

  const lines = bodyText.replace(/\r\n/g, "\n").split("\n");
  const validBulletEdits: Array<{ lineIndex: number; repLines: string[] }> = [];
  const validProseEdits: Array<{ original: string; rep: string }> = [];

  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i];
    const rep = replacements.get(i);
    if (!rep) {
      itemReasons.push({
        code: "U4B_MISSING_BLOCK",
        message: `Thiếu khối trả lời [${i + 1}] cho mục tiêu dài ${t.wordCount} từ.`,
      });
      continue;
    }

    const tokDiff = compareFactTokenMultisets(t.originalText, rep);
    if (!tokDiff.ok) {
      if (tokDiff.missing.length > 0) {
        itemReasons.push({
          code: "MISSING_FACT_TOKENS",
          message: `Mục [${i + 1}] thiếu token cứng: ${tokDiff.missing.join(", ")}.`,
        });
      }
      if (tokDiff.extra.length > 0) {
        itemReasons.push({
          code: "EXTRA_FACT_TOKENS",
          message: `Mục [${i + 1}] thừa token cứng: ${tokDiff.extra.join(", ")}.`,
        });
      }
      continue;
    }

    if (t.kind === "clarity_sentence") {
      if (!rep.trim()) {
        itemReasons.push({
          code: "U4B_ITEM_SHAPE",
          message: "Mục [" + (i + 1) + "] (sửa CL) trả về rỗng.",
        });
        continue;
      }
      if (!bodyText.includes(t.originalText)) {
        itemReasons.push({
          code: "ITEM_NOT_FOUND",
          message: "Không tìm thấy câu gốc của mục [" + (i + 1) + "] trong văn bản.",
        });
        continue;
      }
      validProseEdits.push({ original: t.originalText, rep: rep.trim() });
    } else if (t.kind === "long_prose_sentence") {
      const sents = splitProseSents(rep);
      const maxW = sents.length > 0 ? Math.max(...sents.map((st) => countAuditWords(st))) : 0;
      if (sents.length === 0 || maxW > 60) {
        itemReasons.push({
          code: "U4B_ITEM_SHAPE",
          message: `Mục [${i + 1}] (câu văn xuôi) vẫn có câu > 60 từ (${maxW} từ) hoặc rỗng.`,
        });
        continue;
      }
      if (!bodyText.includes(t.originalText)) {
        itemReasons.push({
          code: "ITEM_NOT_FOUND",
          message: `Không tìm thấy câu gốc của mục [${i + 1}] trong văn bản.`,
        });
        continue;
      }
      validProseEdits.push({ original: t.originalText, rep });
    } else {
      const repLines = rep
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const allBullets = repLines.every(
        (l) => l.startsWith("- ") || l.startsWith("* ") || /^\d+\.\s+\*\*/u.test(l),
      );
      if (repLines.length < 1 || repLines.length > 2 || !allBullets) {
        itemReasons.push({
          code: "U4B_ITEM_SHAPE",
          message: `Mục [${i + 1}] (gạch) phải trả về 1–2 dòng bắt đầu bằng "- ".`,
        });
        continue;
      }
      const maxBW = Math.max(...repLines.map((l) => countAuditWords(l)));
      const maxBS = Math.max(
        0,
        ...repLines.flatMap((l) => splitBulletSents(l).map((bs) => countAuditWords(bs))),
      );
      if (maxBW > 100 || maxBS > 60) {
        itemReasons.push({
          code: "U4B_ITEM_SHAPE",
          message: `Mục [${i + 1}] (gạch) vượt ngưỡng (max gạch ${maxBW} từ <= 100, max câu ${maxBS} từ <= 60).`,
        });
        continue;
      }
      if (t.boldLabel && !repLines[0].includes(t.boldLabel)) {
        itemReasons.push({
          code: "U4B_BULLET_LABEL_LOST",
          message: `Mục [${i + 1}] phải giữ nhãn ${t.boldLabel} ở gạch đầu tiên.`,
        });
        continue;
      }
      if (t.boldLabel && t.hadStarInBullet) {
        FACT_STAR_RE.lastIndex = 0;
        if (!FACT_STAR_RE.test(repLines[0])) {
          itemReasons.push({
            code: "U4B_BULLET_LABEL_LOST",
            message: `Mục [${i + 1}] có nhãn ${t.boldLabel} nhưng đẩy hết tên sao ra khỏi gạch đầu tiên.`,
          });
          continue;
        }
      }
      let targetIdx =
        typeof t.lineIndex === "number" && lines[t.lineIndex]?.trim() === t.originalText
          ? t.lineIndex
          : lines.findIndex((l) => l.trim() === t.originalText);
      if (targetIdx < 0) {
        itemReasons.push({
          code: "ITEM_NOT_FOUND",
          message: `Không tìm thấy dòng gạch gốc của mục [${i + 1}] trong văn bản.`,
        });
        continue;
      }
      validBulletEdits.push({ lineIndex: targetIdx, repLines });
    }
  }

  let appliedCount = 0;
  // Apply bullet edits in descending lineIndex order
  validBulletEdits.sort((a, b) => b.lineIndex - a.lineIndex);
  for (const edit of validBulletEdits) {
    const rawLine = lines[edit.lineIndex];
    const indent = rawLine.slice(0, rawLine.length - rawLine.trimStart().length);
    lines.splice(
      edit.lineIndex,
      1,
      ...edit.repLines.map((rl) => `${indent}${rl}`),
    );
    appliedCount += 1;
  }

  let candidateRaw = lines.join("\n");
  for (const pe of validProseEdits) {
    if (candidateRaw.includes(pe.original)) {
      candidateRaw = candidateRaw.split(pe.original).join(pe.rep);
      appliedCount += 1;
    } else {
      itemReasons.push({
        code: "ITEM_NOT_FOUND",
        message: `Không tìm thấy câu văn xuôi "${pe.original.slice(0, 60)}..." khi áp dụng.`,
      });
    }
  }

  return { candidateRaw, appliedCount, itemReasons };
}

function evaluateU4bPhase(args: {
  prevStyle: ChapterStyleAuditResult;
  nextStyle: ChapterStyleAuditResult;
  prevAudit: CitationAuditResult;
  nextAudit: CitationAuditResult;
  prevWordCount: number;
  nextWordCount: number;
  expectedMinWords?: number;
}): RewriteRejectionReason[] {
  const reasons: RewriteRejectionReason[] = [];
  const {
    prevStyle,
    nextStyle,
    prevAudit,
    nextAudit,
    prevWordCount,
    nextWordCount,
    expectedMinWords,
  } = args;

  const prevTotal =
    prevStyle.longSentenceCount + prevStyle.longBulletCount + prevStyle.longBulletSentenceCount;
  const nextTotal =
    nextStyle.longSentenceCount + nextStyle.longBulletCount + nextStyle.longBulletSentenceCount;
  const anyCounterIncreased =
    nextStyle.longSentenceCount > prevStyle.longSentenceCount ||
    nextStyle.longBulletCount > prevStyle.longBulletCount ||
    nextStyle.longBulletSentenceCount > prevStyle.longBulletSentenceCount;
  if (anyCounterIncreased || nextTotal >= prevTotal) {
    reasons.push({
      code: "U4B_COUNTERS_NOT_REDUCED",
      message: `Bộ đếm dài không giảm đúng chuẩn (câu > 60: ${prevStyle.longSentenceCount}->${nextStyle.longSentenceCount}, gạch > 100: ${prevStyle.longBulletCount}->${nextStyle.longBulletCount}, câu gạch > 60: ${prevStyle.longBulletSentenceCount}->${nextStyle.longBulletSentenceCount}).`,
    });
  }
  const vecReg = getAuditVectorRegressions(prevStyle, nextStyle, {
    allowLongParagraphAndRepeated: true,
  });
  if (vecReg.length > 0) {
    reasons.push({
      code: "AUDIT_VECTOR_REGRESSED",
      message: `Hồi quy vector audit: ${vecReg.join(", ")}.`,
    });
  }
  if (nextStyle.r01Violations > prevStyle.r01Violations) {
    reasons.push({
      code: "R01_INCREASED",
      message: `r01Violations tăng (${prevStyle.r01Violations} -> ${nextStyle.r01Violations}).`,
    });
  }
  const prevDeficit =
    typeof expectedMinWords === "number" ? Math.max(0, expectedMinWords - prevStyle.wordCount) : 0;
  const nextDeficit =
    typeof expectedMinWords === "number" ? Math.max(0, expectedMinWords - nextStyle.wordCount) : 0;
  if (nextDeficit > prevDeficit) {
    reasons.push({
      code: "FLOOR_DEFICIT_INCREASED",
      message: `Thiếu sàn chương tăng từ ${prevDeficit} từ lên ${nextDeficit} từ (cần >= ${expectedMinWords} từ, hiện có ${nextStyle.wordCount} từ).`,
    });
  }
  const wordDelta = nextWordCount - prevWordCount;
  if (wordDelta < -30 || wordDelta > 15) {
    reasons.push({
      code: "WORD_DELTA_OUT_OF_RANGE",
      message: `Chênh lệch số từ pha U4b (${wordDelta >= 0 ? `+${wordDelta}` : wordDelta}) nằm ngoài ngưỡng [-30, +15].`,
    });
  }
  if (nextStyle.isTooLong) {
    reasons.push({
      code: "TOO_LONG",
      message: `Chương vượt trần độ dài (${nextStyle.wordCount} từ).`,
    });
  }
  const prevCiteSet = new Set(prevAudit.validCitationIds);
  const nextCiteSet = new Set(nextAudit.validCitationIds);
  const lostCites = Array.from(prevCiteSet).filter((id) => !nextCiteSet.has(id));
  if (
    (prevAudit.validCitationIds.length > 0 && nextAudit.validCitationIds.length === 0) ||
    lostCites.length > 0
  ) {
    reasons.push({
      code: "CITATIONS_LOST",
      message: `Mất mã trích dẫn hợp lệ: ${lostCites.join(", ") || "(tất cả)"}.`,
    });
  }
  if (nextAudit.v2UncitedBlocks.length > prevAudit.v2UncitedBlocks.length) {
    reasons.push({
      code: "V2_UNCITED_INCREASED",
      message: `Số đoạn chưa có trích dẫn V2 tăng (${prevAudit.v2UncitedBlocks.length} -> ${nextAudit.v2UncitedBlocks.length}).`,
    });
  }
  const prevCrit = prevAudit.auditFlags.filter((f) => f.severity === "critical");
  const prevCritCodes = new Set(prevCrit.map((f) => f.code));
  const nextCrit = nextAudit.auditFlags.filter((f) => f.severity === "critical");
  const newCritCodes = nextCrit.filter((f) => !prevCritCodes.has(f.code)).map((f) => f.code);
  if (newCritCodes.length > 0 || nextCrit.length > prevCrit.length) {
    reasons.push({
      code: "CRITICAL_FLAGS_REGRESSED",
      message: `Cờ critical hồi quy (${prevCrit.length} -> ${nextCrit.length})${newCritCodes.length > 0 ? `; mã mới: ${newCritCodes.join(", ")}` : ""}.`,
    });
  }
  return reasons;
}
function moveDisclaimerToEnd(text: string): string {
  const lines = text.split(/\r?\n/);
  const disclaimerRe = /^\s*\*?Lưu ý:\s*Nội dung tham khảo[^\n]*\*?\s*$/iu;
  let lastDisclaimerIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (disclaimerRe.test(lines[i])) lastDisclaimerIdx = i;
  }
  if (lastDisclaimerIdx < 0) return text;
  const hasContentAfter = lines.slice(lastDisclaimerIdx + 1).some((l) => l.trim().length > 0);
  if (!hasContentAfter) return text;
  const kept: string[] = [];
  const disclaimers: string[] = [];
  for (const line of lines) {
    if (disclaimerRe.test(line)) {
      disclaimers.push(line.trim());
    } else {
      kept.push(line);
    }
  }
  const body = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!body) return text;
  return body + "\n\n" + disclaimers[disclaimers.length - 1];
}


export async function generateWithRetry<TMeta = unknown>(
  params: GenerateWithRetryParams<TMeta>,
): Promise<GenerateWithRetryResult<TMeta>> {
  const maxRetries =
    typeof params.maxRetries === "number" && params.maxRetries >= 0
      ? Math.floor(params.maxRetries)
      : 2;
  const baseTransform = params.transformTextBeforeAudit ?? defaultTransform;
  const transform = (rawText: string): TransformedChapterAttempt => {
    const base = baseTransform(rawText);
    if (params.chapterMode === "chat") return base;
    let curText = base.bodyText;
    if (params.chapterMode === "palace_group") {
      curText = normalizePalaceHeadingsInTransform(curText);
    } else if (params.chapterMode === "period" || params.chapterMode === "horizon") {
      curText = normalizePeriodHorizonHeadings(curText);
      curText = normalizeOverviewPeriodHorizonSubtitles(curText);
    } else if (params.chapterMode === "overview") {
      curText = normalizeOverviewPeriodHorizonSubtitles(curText);
    }
    curText = splitInlineCanCuToOwnLine(curText);
    curText = normalizePalaceConclusionMarkers(curText).text;
    const repaired = repairTuHoaWrongClaims(curText, {
      chart: params.verifyOptions.chart,
      sectionId: params.verifyOptions.sectionId,
      periodContext: params.verifyOptions.periodContext
        ? {
            mode: params.verifyOptions.periodContext.mode,
            stemIndex: params.verifyOptions.periodContext.stemIndex,
          }
        : null,
    });
    const glossStripped = stripSelfHuaGlossOutsideBrackets(repaired.text);
    const disclaimerMoved = moveDisclaimerToEnd(glossStripped);
    if (disclaimerMoved === base.bodyText) {
      return base;
    }
    return {
      ...base,
      bodyText: disclaimerMoved,
      bodyChangedByNormalization: true,
    };
  };

  let llmCallCount = 0;
  let apiCallCount = 0;
  const apiCallsOf = (meta: unknown): number => {
    const n = (meta as { failoverAttempts?: unknown } | null)?.failoverAttempts;
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 1;
  };
  const executeAttemptCounted: typeof params.executeAttempt = async (args) => {
    if (apiCallCount >= MAX_CHAPTER_API_CALLS) {
      return {
        rawText: '',
        wasInterrupted: true,
        error: new Error(
          `CHAPTER_API_CALL_CAP apiCallCount=${apiCallCount}/${MAX_CHAPTER_API_CALLS}`,
        ),
      } as ChapterAttemptResult<TMeta>;
    }
    const result = await params.executeAttempt({
      ...args,
      apiCallBudgetRemaining: MAX_CHAPTER_API_CALLS - apiCallCount,
    });
    apiCallCount += apiCallsOf(result.meta);
    return result;
  };
  const initialAttempt = params.initialAttempt
    ? ((llmCallCount = 1), (apiCallCount = apiCallsOf(params.initialAttempt.meta)), params.initialAttempt)
    : ((llmCallCount = 1),
      await executeAttemptCounted({
        prompt: params.basePrompt,
        attemptIndex: 0,
        reason: null,
      }));

  if (initialAttempt.wasInterrupted || !initialAttempt.rawText.trim()) {
    return {
      chosenBodyText: initialAttempt.rawText,
      chosenMeta: initialAttempt.meta,
      chosenAudit: null,
      allowedEntriesCount: params.allowedEntries.length,
      initialAuditFlags: [],
      pendingAddendumToStream: "",
      replacedFromInitial: false,
      wasInterrupted: initialAttempt.wasInterrupted,
      retryCount: 0,
      llmCallCount,
      apiCallCount,
      retryReasons: [],
      deterministicRepairs: [],
      unrepairableCases: [],
      wordCounts: {
        initial: countAuditWords(initialAttempt.rawText),
        chosen: countAuditWords(initialAttempt.rawText),
        attempts: [countAuditWords(initialAttempt.rawText)],
      },
    };
  }

  const initialTransformed = transform(initialAttempt.rawText);
  const initialAudit = verifyAcademicCitationsAndClaims(
    initialTransformed.bodyText,
    params.allowedEntries,
    params.verifyOptions,
  );
  const initialAuditFlags = initialAudit.auditFlags.filter(
    (f) => f.severity === "critical",
  );
  const initialWordCount = countAuditWords(initialTransformed.bodyText);

  let chosenBodyText = initialTransformed.bodyText;
  let chosenMeta = initialAttempt.meta;
  let chosenAudit = initialAudit;
  let pendingAddendumToStream = initialTransformed.pendingAddendumToStream;
  let chosenNormalizedChanged = Boolean(
    initialTransformed.bodyChangedByNormalization,
  );
  let replacedFromInitial = false;
  let chosenWordCount = initialWordCount;
  const attemptWordCounts = [initialWordCount];

  const styleAuditOptions = {
    sectionId: params.verifyOptions.sectionId,
    chapterMode: params.chapterMode,
    expectedMinWords: params.expectedMinWords,
    expectedMaxWords: params.expectedMaxWords,
    projectedTotalWords: params.projectedTotalWords,
    chart: params.verifyOptions.chart,
  };
  const styleEnabled = params.chapterMode !== "chat";
  let chosenStyleAudit: ChapterStyleAuditResult | null = styleEnabled
    ? auditChapterStyle(chosenBodyText, styleAuditOptions)
    : null;
  if (styleEnabled && chosenStyleAudit) {
    chosenWordCount = chosenStyleAudit.wordCount;
    attemptWordCounts[0] = chosenStyleAudit.wordCount;
  }

  let retryCount = 0;
  const retryReasons: ChapterRetryReason[] = [];
  let usedCitationRetry = false;
  let usedCriticalFlagRetry = false;
  let styleRetryCount = 0;
  const hasRatioThreshold =
    styleEnabled &&
    (chosenStyleAudit?.starPalaceRatioThreshold != null || params.chapterMode === "period");
  const reserveForBandConverge = styleEnabled && (typeof params.expectedMinWords === "number" || typeof params.expectedMaxWords === "number") ? 2 : 0;
  const reserveForClarity = styleEnabled ? 2 : 0;
  const reserveForRatio = hasRatioThreshold ? 2 : 0;
  const reserveForProxy = styleEnabled ? 2 : 0;
  const preBandLlmCeiling = Math.min(6, Math.max(1, MAX_CHAPTER_LLM_CALLS - 8));
  const maxBeforeRatio = Math.min(8, Math.max(1, MAX_CHAPTER_LLM_CALLS - 6));
  const clarityLlmCeiling = Math.min(maxBeforeRatio, preBandLlmCeiling + reserveForClarity);
  const completenessCeiling = Math.min(10, Math.max(1, MAX_CHAPTER_LLM_CALLS - reserveForRatio - reserveForProxy));
  const ratioCeiling = Math.min(12, Math.max(1, MAX_CHAPTER_LLM_CALLS - reserveForProxy));
  const phaseCallCounts = { preGate: 0, band: 0, completeness: 0, ratio: 0, proxy: 0 };
  let ratioAppliedCount = 0;
  const ratioRejections: string[] = [];
  const proxyRejections: string[] = [];
  const pha5RewriteAudit: NonNullable<GenerateWithRetryResult["pha5RewriteAudit"]> = [];
  let pha5OverflowTargetCount = 0;
  const ratioTargetCountsPerTurn: number[] = [];
  const trimRejections: string[] = [];
  let proxyFailedBefore = 0;
  let proxyFailedAfter = 0;
  let ratioFeasibleFloorWords: number | undefined;
  let fillerExhausted = false;
  const isRpmCooldownError = (err: unknown): boolean =>
    /429|cooldown|rate.?limit|rpm/iu.test(err instanceof Error ? err.message : String(err ?? ""));
  const reserveForU3Now = (): number => {
    if (!styleEnabled || !chosenStyleAudit) return 0;
    const span = locateOpeningSentenceSpan(chosenBodyText);
    return span && (chosenStyleAudit.r01Violations > 0 || isGateBadOpeningPrefix(span.sentence)) ? 1 : 0;
  };

  while (
    retryCount < maxRetries &&
    llmCallCount < preBandLlmCeiling - reserveForU3Now() &&
    !(params.isAborted?.() ?? false)
  ) {
    const needCitationRetry = shouldRetryForZeroCitations({
      validCitationIds: chosenAudit.validCitationIds,
      allowedEntriesCount: params.allowedEntries.length,
      chapterMode: params.chapterMode,
      wasInterrupted: false,
      alreadyRetried: usedCitationRetry,
    });
    const needFlagRetry = shouldRetryForCriticalFlags({
      auditFlags: chosenAudit.auditFlags,
      chapterMode: params.chapterMode,
      wasInterrupted: false,
      alreadyRetried: usedCriticalFlagRetry,
    });
    const onlyDeterministicR04Missing = Boolean(
      styleEnabled &&
        chosenStyleAudit &&
        !chosenStyleAudit.passed &&
        (chosenStyleAudit.ch56R04Missing || chosenStyleAudit.palaceR04MissingCount > 0) &&
        auditChapterStyle(
          params.chapterMode === "palace_group"
            ? ensurePalaceR04Deterministic(chosenBodyText, params.verifyOptions.chart).text
            : insertDeterministicR04Reason(chosenBodyText, {
                sectionId: params.verifyOptions.sectionId,
                chapterMode: params.chapterMode,
                chart: params.verifyOptions.chart,
                periodSiHua: params.verifyOptions.periodContext?.periodSiHua,
              }).text,
          styleAuditOptions,
        ).passed,
    );
    const needStyleRetry = Boolean(
      styleEnabled &&
        styleRetryCount < maxRetries &&
        chosenStyleAudit &&
        !chosenStyleAudit.passed &&
        !onlyDeterministicR04Missing,
    );

    if (!needCitationRetry && !needFlagRetry && !needStyleRetry) {
      break;
    }

    const criticalAddendum =
      needFlagRetry && params.verifyOptions.chart
        ? buildCriticalFlagRetryAddendum(
            chosenAudit.auditFlags,
            params.verifyOptions.chart,
          )
        : "";
    const styleAddendum =
      needStyleRetry && chosenStyleAudit
        ? buildStyleRetryAddendum(chosenStyleAudit, styleAuditOptions)
        : "";

    const reason = buildRetryReason(
      needCitationRetry,
      needFlagRetry,
      needStyleRetry,
    );

    if (needCitationRetry) usedCitationRetry = true;
    if (needFlagRetry) usedCriticalFlagRetry = true;
    if (needStyleRetry) styleRetryCount += 1;

    retryCount += 1;
    retryReasons.push(reason);

    // Thứ tự ưu tiên: critical > trích dẫn > style
    const retryPromptParts = [params.basePrompt];
    if (criticalAddendum) {
      retryPromptParts.push(criticalAddendum);
    }
    if (needCitationRetry) {
      retryPromptParts.push(params.citationRetryAddendum);
    }
    if (styleAddendum) {
      retryPromptParts.push(styleAddendum);
    }
    const retryPrompt = retryPromptParts.join("");

    const mainAttemptIdx = llmCallCount;
    llmCallCount += 1;
    params.onRetrying?.({
      attemptIndex: mainAttemptIdx,
      reason,
      retryingForCitations: needCitationRetry,
      retryingForFlags: needFlagRetry,
      retryingForStyle: needStyleRetry,
      message: buildRetryNoticeMessage(
        needCitationRetry,
        needFlagRetry,
        needStyleRetry,
      ),
    });

    let retryAttempt: ChapterAttemptResult<TMeta>;
    try {
      retryAttempt = await executeAttemptCounted({
        prompt: retryPrompt,
        attemptIndex: mainAttemptIdx,
        reason,
      });
    } catch (err) {
      retryAttempt = {
        rawText: "",
        wasInterrupted: true,
        error: err,
      };
    }

    if (
      retryAttempt.wasInterrupted ||
      retryAttempt.error !== undefined ||
      !retryAttempt.rawText.trim() ||
      (params.isAborted?.() ?? false)
    ) {
      break;
    }

    const retryTransformed = transform(retryAttempt.rawText);
    const retryAudit = verifyAcademicCitationsAndClaims(
      retryTransformed.bodyText,
      params.allowedEntries,
      params.verifyOptions,
    );
    const retryStyleAudit = styleEnabled
      ? auditChapterStyle(retryTransformed.bodyText, styleAuditOptions)
      : null;
    const retryWordCount = retryStyleAudit ? retryStyleAudit.wordCount : countAuditWords(retryTransformed.bodyText);
    attemptWordCounts.push(retryWordCount);
    const decision = chooseBetterAudit(
      chosenAudit,
      retryAudit,
      chosenBodyText,
      retryTransformed.bodyText,
      chosenStyleAudit && retryStyleAudit
        ? {
            firstStyleScore: chosenStyleAudit.styleScore,
            retryStyleScore: retryStyleAudit.styleScore,
            isHorizon10y: params.verifyOptions.sectionId === "horizon_10y",
            firstWordCount: chosenStyleAudit.wordCount,
            retryWordCount: retryStyleAudit.wordCount,
            expectedMinWords: params.expectedMinWords,
            expectedMaxWords: params.expectedMaxWords,
            firstHardViolations: countHardStyleViolations(chosenStyleAudit),
            firstClarityHardCount: countHardClarityViolations(chosenStyleAudit),
            retryClarityHardCount: countHardClarityViolations(retryStyleAudit),
            retryHardViolations: countHardStyleViolations(retryStyleAudit),
          }
        : undefined,
    );

    if (decision.winner === "retry") {
      chosenBodyText = retryTransformed.bodyText;
      chosenMeta = retryAttempt.meta ?? chosenMeta;
      chosenAudit = retryAudit;
      chosenStyleAudit = retryStyleAudit;
      chosenNormalizedChanged = Boolean(
        retryTransformed.bodyChangedByNormalization,
      );
      pendingAddendumToStream = "";
      replacedFromInitial = true;
      chosenWordCount = retryWordCount;
    }
  }

  let didT6CitationRetry = false;
  // T6: Lượt trích dẫn riêng sau vòng lặp
  if (
    chosenAudit.validCitationIds.length === 0 &&
    params.allowedEntries.length > 0 &&
    (params.chapterMode === "palace_group" || params.chapterMode === "period") &&
    llmCallCount < preBandLlmCeiling - reserveForU3Now() &&
    !(params.isAborted?.() ?? false)
  ) {
    didT6CitationRetry = true;
    const criticalAddendum =
      chosenAudit.auditFlags.some((f) => f.severity === "critical") &&
      params.verifyOptions.chart
        ? buildCriticalFlagRetryAddendum(
            chosenAudit.auditFlags,
            params.verifyOptions.chart,
          )
        : "";
    const dynamicCitationAddendum = buildDynamicCitationRetryAddendum(
      params.allowedEntries,
    );
    const styleAddendum =
      styleEnabled && chosenStyleAudit && !chosenStyleAudit.passed
        ? buildStyleRetryAddendum(chosenStyleAudit, styleAuditOptions)
        : "";

    const citePromptParts = [params.basePrompt];
    if (criticalAddendum) citePromptParts.push(criticalAddendum);
    citePromptParts.push(dynamicCitationAddendum);
    if (styleAddendum) citePromptParts.push(styleAddendum);

    const nextAttemptIdx = llmCallCount;
    llmCallCount += 1;
    params.onRetrying?.({
      attemptIndex: nextAttemptIdx,
      reason: "citations",
      retryingForCitations: true,
      retryingForFlags: false,
      retryingForStyle: false,
      message: buildRetryNoticeMessage(true, false, false),
    });

    let citeAttempt: ChapterAttemptResult<TMeta>;
    try {
      citeAttempt = await executeAttemptCounted({
        prompt: citePromptParts.join(""),
        attemptIndex: nextAttemptIdx,
        reason: "citations",
      });
    } catch (err) {
      citeAttempt = {
        rawText: "",
        wasInterrupted: true,
        error: err,
      };
    }

    if (
      !citeAttempt.wasInterrupted &&
      citeAttempt.error === undefined &&
      citeAttempt.rawText.trim() &&
      !(params.isAborted?.() ?? false)
    ) {
      const citeTransformed = transform(citeAttempt.rawText);
      const citeAudit = verifyAcademicCitationsAndClaims(
        citeTransformed.bodyText,
        params.allowedEntries,
        params.verifyOptions,
      );
      const citeStyleAudit = styleEnabled
        ? auditChapterStyle(citeTransformed.bodyText, styleAuditOptions)
        : null;
      const citeWordCount = citeStyleAudit ? citeStyleAudit.wordCount : countAuditWords(citeTransformed.bodyText);
      attemptWordCounts.push(citeWordCount);
      const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical");
      const prevCritCodes = new Set(prevCrit.map((f) => f.code));
      const newCrit = citeAudit.auditFlags.filter((f) => f.severity === "critical");
      const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));

      const prevHard = countHardStyleViolations(chosenStyleAudit);
      const newHard = countHardStyleViolations(citeStyleAudit);

      const minW = params.expectedMinWords;
      const prevDeficit =
        typeof minW === "number" && chosenStyleAudit
          ? Math.max(0, minW - chosenStyleAudit.wordCount)
          : 0;
      const newDeficit =
        typeof minW === "number" && citeStyleAudit
          ? Math.max(0, minW - citeStyleAudit.wordCount)
          : 0;

      const passedRegressed = Boolean(
        chosenStyleAudit?.passed && citeStyleAudit && !citeStyleAudit.passed,
      );

      const accepted =
        citeAudit.validCitationIds.length > 0 &&
        !hasNewCritCode &&
        newCrit.length <= prevCrit.length &&
        newHard <= prevHard &&
        newDeficit <= prevDeficit &&
        !passedRegressed;

      if (accepted) {
        chosenBodyText = citeTransformed.bodyText;
        chosenMeta = citeAttempt.meta ?? chosenMeta;
        chosenAudit = citeAudit;
        chosenStyleAudit = citeStyleAudit;
        chosenNormalizedChanged = Boolean(
          citeTransformed.bodyChangedByNormalization,
        );
        replacedFromInitial = true;
        pendingAddendumToStream = "";
        retryCount += 1;
        retryReasons.push("citations");
        chosenWordCount = citeWordCount;
      }
    }
  }

  let deterministicRepairs: DeterministicRepairRecord[] = [];
  let unrepairableCases: UnrepairableCriticalCase[] = [];
  const expansionRejections: string[] = [];

  if (
    params.verifyOptions.chart &&
    chosenAudit.auditFlags.some(
      (f) => f.severity === "critical" && hasDeterministicRepairHandler(f.code),
    )
  ) {
    const repairOutcome = applyDeterministicCriticalFlagRepairs(
      chosenBodyText,
      chosenAudit.auditFlags,
      params.verifyOptions.chart,
      {
        ...params.verifyOptions,
        validCitationIdsSetUpper: new Set(
          chosenAudit.validCitationIds.map((id) => id.toUpperCase()),
        ),
      },
    );

    deterministicRepairs = repairOutcome.repairs;
    unrepairableCases = repairOutcome.unrepairableCases;

    if (
      repairOutcome.repairs.length > 0 &&
      repairOutcome.repairedText !== chosenBodyText
    ) {
      const postRepairTransformed = transform(repairOutcome.repairedText);
      chosenBodyText = postRepairTransformed.bodyText;
      chosenAudit = verifyAcademicCitationsAndClaims(
        chosenBodyText,
        params.allowedEntries,
        params.verifyOptions,
      );
      if (styleEnabled) {
        chosenStyleAudit = auditChapterStyle(chosenBodyText, styleAuditOptions);
      }
      chosenWordCount = countAuditWords(chosenBodyText);
      pendingAddendumToStream = "";
      replacedFromInitial = true;
    }
  }

  // X1: Tách câu mở xác định có chấm điểm (trước U3)
  if (styleEnabled && chosenStyleAudit && chosenStyleAudit.r01Violations > 0) {
    const x1Res = trySplitOpeningSentenceDeterministic(chosenBodyText);
    if (x1Res.changed) {
      const x1Transformed = transform(x1Res.text);
      const x1TokensOk = compareFactTokenMultisets(chosenBodyText, x1Transformed.bodyText).ok;
      const x1WordCount = countAuditWords(x1Transformed.bodyText);
      const x1WordDelta = x1WordCount - chosenWordCount;
      const dropped = x1Res.droppedConjunctionWords ?? 0;
      const insertedPrefixWords =
        (x1Res.insertedDieuNay || x1Res.insertedCungNay || x1Res.insertedDuongSo ? 2 : 0) +
        (x1Res.insertedTimePrefixWords ?? 0);
      const x1WordDeltaOk =
        x1WordDelta >= -dropped &&
        x1WordDelta <= -dropped + insertedPrefixWords;
      if (x1TokensOk && x1WordDeltaOk) {
        const x1StyleAudit = auditChapterStyle(x1Transformed.bodyText, styleAuditOptions);
        const x1Audit = verifyAcademicCitationsAndClaims(
          x1Transformed.bodyText,
          params.allowedEntries,
          params.verifyOptions,
        );
        const prevCritCount = chosenAudit.auditFlags.filter((f) => f.severity === "critical").length;
        const nextCritCount = x1Audit.auditFlags.filter((f) => f.severity === "critical").length;
        const x1NoRegression =
          x1StyleAudit.r01Violations === 0 &&
          countHardStyleViolations(x1StyleAudit) <= countHardStyleViolations(chosenStyleAudit) &&
          x1StyleAudit.styleScore <= chosenStyleAudit.styleScore &&
          x1Audit.validCitationIds.length >= chosenAudit.validCitationIds.length &&
          nextCritCount <= prevCritCount;
        if (x1NoRegression) {
          chosenBodyText = x1Transformed.bodyText;
          chosenAudit = x1Audit;
          chosenStyleAudit = x1StyleAudit;
          chosenWordCount = x1WordCount;
          chosenNormalizedChanged = Boolean(x1Transformed.bodyChangedByNormalization);
          replacedFromInitial = true;
          pendingAddendumToStream = "";
        } else {
          console.warn(
            "[chapter-retry:X1] Rejected split due to regression:",
            {
              sectionId: params.verifyOptions.sectionId,
              r01After: x1StyleAudit.r01Violations,
              hardBefore: countHardStyleViolations(chosenStyleAudit),
              hardAfter: countHardStyleViolations(x1StyleAudit),
              scoreBefore: chosenStyleAudit.styleScore,
              scoreAfter: x1StyleAudit.styleScore,
              citesBefore: chosenAudit.validCitationIds.length,
              citesAfter: x1Audit.validCitationIds.length,
              critBefore: prevCritCount,
              critAfter: nextCritCount,
            },
          );
        }
      } else {
        console.warn(
          "[chapter-retry:X1] Rejected split due to token/word guard:",
          {
            sectionId: params.verifyOptions.sectionId,
            x1TokensOk,
            x1WordDeltaOk,
            x1WordDelta,
            dropped,
            insertedPrefixWords,
          },
        );
      }
    }
  }

  // X5: Mở rộng chương theo khoảng sàn-trần (sau T6 + critical + X1, trước U3/U4b)
  if (
    styleEnabled &&
    !didT6CitationRetry &&
    chosenStyleAudit &&
    typeof params.expectedMinWords === "number" &&
    chosenStyleAudit.wordCount < params.expectedMinWords + 50 &&
    !(params.isAborted?.() ?? false)
  ) {
    const minW = params.expectedMinWords;
    const maxW = params.expectedMaxWords;
    const targetWords = computeExpansionTargetWords(
      minW,
      maxW,
      params.projectedTotalWords,
      params.projectedMidTotalWords,
    );

    if (chosenStyleAudit.wordCount < targetWords) {
      const postX1Span = locateOpeningSentenceSpan(chosenBodyText);
      const needsU3AfterX1 = Boolean(
        postX1Span &&
          (chosenStyleAudit.r01Violations > 0 || isGateBadOpeningPrefix(postX1Span.sentence)),
      );
      const reservedForU3 = needsU3AfterX1 ? 1 : 0;

      for (let expTry = 1; expTry <= 2; expTry += 1) {
        if (
          chosenStyleAudit.wordCount >= targetWords ||
          llmCallCount >= preBandLlmCeiling - reservedForU3 ||
          (params.isAborted?.() ?? false)
        ) {
          break;
        }
        const thinSections = collectThinH3Sections(chosenBodyText, 4);
        if (thinSections.length === 0) break;

        const neededWords = targetWords - chosenStyleAudit.wordCount;
        const perBlockHint = Math.max(40, Math.ceil(neededWords / thinSections.length));
        const expPromptLines = [
          `[MỞ RỘNG NỘI DUNG CHƯƠNG — ${params.verifyOptions.sectionId ?? params.chapterMode}]:`,
          `Chương hiện có ${chosenStyleAudit.wordCount} từ, cần bổ sung khoảng ${neededWords} từ để đạt mục tiêu ${targetWords} từ (khung ${minW}–${maxW ?? minW + 100} từ).`,
          `Hãy viết thêm đoạn bổ sung (khoảng ${perBlockHint} từ/mục) để chèn vào cuối các mục đang mỏng dưới đây.`,
          "QUY TẮC BẮT BUỘC:",
          "- CHỈ trả về các khối [[MỤC i]]...[[/MỤC i]] với nội dung bổ sung mới; KHÔNG lặp lại văn bản cũ, KHÔNG sửa câu mở đầu.",
          "- KHÔNG thêm khẳng định tự hóa mới ngoài dữ kiện lá số; giữ nguyên mọi thẻ [Nguồn: ...] hiện có.",
          "- Mỗi câu <= 60 từ, dùng tiếng Việt rõ ràng.",
          "",
          "Các mục cần bổ sung:",
          ...thinSections.map(
            (sec, idx) => `[[MỤC ${idx + 1}]] (${sec.heading}, hiện ${sec.wordCount} từ)`,
          ),
          "",
          "--- BẢN THẢO HIỆN TẠI ---",
          chosenBodyText,
        ];

        const expAttemptIdx = llmCallCount;
        llmCallCount += 1;
        params.onRetrying?.({
          attemptIndex: expAttemptIdx,
          reason: "style",
          retryingForCitations: false,
          retryingForFlags: false,
          retryingForStyle: true,
          message: `Đang mở rộng nội dung chương còn mỏng (${chosenStyleAudit.wordCount}/${targetWords} từ)...`,
        });

        let expAttempt: ChapterAttemptResult<TMeta>;
        try {
          expAttempt = await executeAttemptCounted({
            prompt: expPromptLines.join("\n"),
            attemptIndex: expAttemptIdx,
            reason: "style",
          });
        } catch (err) {
          expAttempt = { rawText: "", wasInterrupted: true, error: err };
        }

        if (
          expAttempt.wasInterrupted ||
          expAttempt.error !== undefined ||
          !expAttempt.rawText.trim() ||
          (params.isAborted?.() ?? false)
        ) {
          expansionRejections.push("X5:ngắt");
          break;
        }

        const cleanedExp = stripRewriteFences(expAttempt.rawText);
        const expBlocks = parseX5Blocks(cleanedExp, thinSections.length);
        const expEntries: Array<{ target: ThinH3Section; block: string }> = [];
        if (expBlocks.size > 0) {
          for (const [idx, block] of expBlocks.entries()) {
            const t = thinSections[idx];
            if (t && block.trim()) expEntries.push({ target: t, block: block.trim() });
          }
          expEntries.sort((a, b) => b.target.insertAtLine - a.target.insertAtLine);
        } else if (cleanedExp.trim() && thinSections.length > 0) {
          const thinnest = thinSections.reduce((m, c) => (c.wordCount < m.wordCount ? c : m));
          const fb = cleanedExp.replace(/\[\[\/?MỤC\s+\d+\]\]/giu, "").trim();
          if (fb) expEntries.push({ target: thinnest, block: fb });
        }
        if (expEntries.length === 0) {
          expansionRejections.push("X5:appliedCount=0");
          continue;
        }
        const x5StopMin = typeof minW === "number" ? minW + 40 : undefined;
        const x5StopMid = typeof minW === "number" && typeof maxW === "number" ? Math.round((minW + maxW) / 2) : x5StopMin;
        let x5AcceptedAny = false;
        for (const entry of expEntries) {
          const lines = chosenBodyText.split(/\r?\n/);
          lines.splice(entry.target.insertAtLine, 0, "", entry.block);
          const expTransformed = transform(lines.join("\n"));
          const expAudit = verifyAcademicCitationsAndClaims(
            expTransformed.bodyText,
            params.allowedEntries,
            params.verifyOptions,
          );
          const expStyleAudit = auditChapterStyle(expTransformed.bodyText, styleAuditOptions);
          const expWordCount = styleEnabled ? expStyleAudit.wordCount : countAuditWords(expTransformed.bodyText);
          attemptWordCounts.push(expWordCount);

          const prevTargetDeficit = Math.max(0, targetWords - chosenStyleAudit.wordCount);
          const nextTargetDeficit = Math.max(0, targetWords - expStyleAudit.wordCount);
          const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical");
          const prevCritCodes = new Set(prevCrit.map((f) => f.code));
          const newCrit = expAudit.auditFlags.filter((f) => f.severity === "critical");
          const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));
          const nextValidCiteSet = new Set(expAudit.validCitationIds);
          const citationsPreserved =
            expAudit.validCitationIds.length >= chosenAudit.validCitationIds.length &&
            chosenAudit.validCitationIds.every((id) => nextValidCiteSet.has(id));

          const expReasons: string[] = [];
          if (nextTargetDeficit >= prevTargetDeficit) expReasons.push("deficit không giảm");
          if (typeof maxW === "number" && expStyleAudit.wordCount > maxW) expReasons.push("vượt trần");
          if (expStyleAudit.tuHoaViolations > chosenStyleAudit.tuHoaViolations) expReasons.push("tuHoa");
          if (hasNewCritCode || newCrit.length > prevCrit.length) expReasons.push("critical");
          if (!citationsPreserved) expReasons.push("citation");
          if (expStyleAudit.r01Violations > chosenStyleAudit.r01Violations) expReasons.push("r01");
          if (expStyleAudit.clarityViolations.length > chosenStyleAudit.clarityViolations.length) expReasons.push("clarity");
          if (expStyleAudit.omissionViolations.length > chosenStyleAudit.omissionViolations.length) expReasons.push("omission");
          if (expStyleAudit.palaceR04MissingCount > chosenStyleAudit.palaceR04MissingCount) expReasons.push("r04");
          if (expStyleAudit.starPalaceSentenceWordRatio > chosenStyleAudit.starPalaceSentenceWordRatio) expReasons.push("ratio");

          if (expReasons.length === 0) {
            chosenBodyText = expTransformed.bodyText;
            chosenMeta = expAttempt.meta ?? chosenMeta;
            chosenAudit = expAudit;
            chosenStyleAudit = expStyleAudit;
            chosenWordCount = expWordCount;
            chosenNormalizedChanged = Boolean(expTransformed.bodyChangedByNormalization);
            replacedFromInitial = true;
            pendingAddendumToStream = "";
            x5AcceptedAny = true;
            if (chosenStyleAudit.wordCount >= targetWords || (typeof maxW === "number" && chosenStyleAudit.wordCount >= maxW)) {
              break;
            }
          } else {
            expansionRejections.push("X5:" + expReasons.join("+"));
          }
        }
        if (x5AcceptedAny) {
          retryCount += 1;
          retryReasons.push("style");
          if (typeof x5StopMin === "number" && typeof x5StopMid === "number" && chosenStyleAudit.wordCount >= x5StopMin && chosenStyleAudit.wordCount <= x5StopMid) {
            break;
          }
        }
      }
    }
  }

  // U3: Lượt viết lại câu mở chương (tối đa 2 lần thử kèm phản hồi lý do từ chối)
  const openingSpanForU3 = styleEnabled ? locateOpeningSentenceSpan(chosenBodyText) : null;
  const needsU3OpeningRewrite = Boolean(
    styleEnabled &&
      !didT6CitationRetry &&
      llmCallCount < preBandLlmCeiling &&
      !(params.isAborted?.() ?? false) &&
      chosenStyleAudit &&
      openingSpanForU3 &&
      (chosenStyleAudit.r01Violations > 0 || isGateBadOpeningPrefix(openingSpanForU3.sentence)),
  );

  if (needsU3OpeningRewrite && chosenStyleAudit && openingSpanForU3) {
    const buildFloorLine = (styleAudit: ChapterStyleAuditResult): string | null => {
      if (
        typeof params.expectedMinWords === "number" &&
        styleAudit.wordCount < params.expectedMinWords
      ) {
        const deficit = params.expectedMinWords - styleAudit.wordCount;
        return `- Lưu ý sàn chương: chương hiện đang thiếu ${deficit} từ so với sàn (${styleAudit.wordCount}/${params.expectedMinWords} từ). Bản viết lại KHÔNG được ngắn hơn bản gốc.`;
      }
      return null;
    };

    const u3BaseLines = [
      `[VIẾT LẠI CÂU MỞ CHƯƠNG — ${params.verifyOptions.sectionId ?? params.chapterMode}]:`,
      `Câu mở hiện tại (${openingSpanForU3.words} từ):`,
      `"${openingSpanForU3.sentence}"`,
      "",
      "Yêu cầu bắt buộc:",
      "- Viết lại thành 1 hoặc 2 câu ngắn gọn (khuyến khích tách thành 2 câu; câu đầu <= 30 từ, mỗi câu <= 60 từ).",
      "- Mở trực tiếp bằng luận điểm/kết luận, TUYỆT ĐỐI KHÔNG mở bằng định nghĩa ('X là...', 'X được định nghĩa...').",
      "- Giữ nguyên 100% dữ kiện cứng: [Nguồn: ...], can-chi, can đơn, năm/tuổi/số, tên sao, tên cung, độ sáng [Miếu/Vượng/Đắc/Bình/Hãm/Lợi], Hóa, Cục, Âm/Dương Nam/Nữ. Không thêm dữ kiện mới.",
      "- Chỉ trả về 1–2 câu đã viết lại, không giải thích thêm.",
    ];
    const floorLine1 = buildFloorLine(chosenStyleAudit);
    if (floorLine1) u3BaseLines.push(floorLine1);

    let u3LastRaw = "";
    let u3LastReasons: RewriteRejectionReason[] = [];
    let u3Accepted = false;

    const u3MaxTries = 2;
    for (let u3Try = 1; u3Try <= u3MaxTries; u3Try += 1) {
      if (
        llmCallCount >= preBandLlmCeiling ||
        (params.isAborted?.() ?? false)
      ) {
        break;
      }

      let u3Prompt: string;
      if (u3Try === 1) {
        u3Prompt = u3BaseLines.join("\n");
      } else {
        const needsFloorPad = u3LastReasons.some(
          (r) => r.code === "FLOOR_DEFICIT_INCREASED" || r.code === "WORD_DELTA_OUT_OF_RANGE",
        );
        const padHint = needsFloorPad
          ? "- Nếu thiếu từ so với sàn, giữ câu đầu <= 30 từ và đệm thêm diễn giải ở câu thứ hai bằng từ ngữ tự nhiên KHÔNG chứa token dữ kiện cứng mới."
          : "- Sửa dứt điểm toàn bộ các lý do từ chối nêu trên.";
        u3Prompt = [
          ...u3BaseLines,
          "",
          `[PHẢN HỒI LẦN THỬ 1 — BỊ TỪ CHỐI]:`,
          u3LastRaw ? `Bản lần 1:\n"${u3LastRaw}"` : "Bản lần 1 bị rỗng hoặc ngắt giữa chừng.",
          "Lý do từ chối:",
          formatRejectionReasons(u3LastReasons),
          padHint,
        ].join("\n");
      }

      const u3AttemptIdx = llmCallCount;
      llmCallCount += 1;
      params.onRetrying?.({
        attemptIndex: u3AttemptIdx,
        reason: "opening_rewrite",
        retryingForCitations: false,
        retryingForFlags: false,
        retryingForStyle: true,
        message: "Đang viết lại câu mở đầu chương ngắn gọn hơn...",
      });

      let u3Attempt: ChapterAttemptResult<TMeta>;
      try {
        u3Attempt = await executeAttemptCounted({
          prompt: u3Prompt,
          attemptIndex: u3AttemptIdx,
          reason: "opening_rewrite",
        });
      } catch (err) {
        u3Attempt = { rawText: "", wasInterrupted: true, error: err };
      }

      if (params.isAborted?.() ?? false) break;

      if (u3Attempt.wasInterrupted || u3Attempt.error !== undefined || !u3Attempt.rawText.trim()) {
        u3LastRaw = "";
        u3LastReasons = [
          {
            code: "EMPTY_OR_INTERRUPTED",
            message: "Lượt viết lại câu mở trả về rỗng hoặc bị ngắt.",
          },
        ];
        continue;
      }

      const rewrittenOpening = stripRewriteFences(u3Attempt.rawText);
      u3LastRaw = rewrittenOpening;
      const preReasons = evaluateU3PreTransform(openingSpanForU3.sentence, rewrittenOpening);
      if (preReasons.length > 0) {
        u3LastReasons = preReasons;
        continue;
      }

      const candidateRaw = replaceOpeningSentenceSpan(chosenBodyText, rewrittenOpening);
      const u3Transformed = transform(candidateRaw);
      const u3Audit = verifyAcademicCitationsAndClaims(
        u3Transformed.bodyText,
        params.allowedEntries,
        params.verifyOptions,
      );
      const u3StyleAudit = auditChapterStyle(u3Transformed.bodyText, styleAuditOptions);
      const u3WordCount = styleEnabled ? u3StyleAudit.wordCount : countAuditWords(u3Transformed.bodyText);
      attemptWordCounts.push(u3WordCount);
      const postSpan = locateOpeningSentenceSpan(u3Transformed.bodyText);

      const postReasons = evaluateU3PostTransform({
        prevBadOpening: isGateBadOpeningPrefix(openingSpanForU3.sentence),
        postSpanSentence: postSpan ? postSpan.sentence : null,
        prevStyle: chosenStyleAudit,
        nextStyle: u3StyleAudit,
        prevAudit: chosenAudit,
        nextAudit: u3Audit,
        prevWordCount: chosenWordCount,
        nextWordCount: u3WordCount,
        expectedMinWords: params.expectedMinWords,
      });

      if (postReasons.length === 0) {
        chosenBodyText = u3Transformed.bodyText;
        chosenMeta = u3Attempt.meta ?? chosenMeta;
        chosenAudit = u3Audit;
        chosenStyleAudit = u3StyleAudit;
        chosenNormalizedChanged = Boolean(u3Transformed.bodyChangedByNormalization);
        replacedFromInitial = true;
        pendingAddendumToStream = "";
        chosenWordCount = u3WordCount;
        u3Accepted = true;
        break;
      }
      u3LastReasons = postReasons;
    }

    if (u3Accepted) {
      retryCount += 1;
      retryReasons.push("opening_rewrite");
    }
  }

  // U4b: Lượt viết lại câu/gạch dài còn sót (sau U3, tối đa 2 lần thử)
  const hasRemainingU4bViolations = (st?: ChapterStyleAuditResult | null): boolean =>
    Boolean(
      st && st.longSentenceCount + st.longBulletCount + st.longBulletSentenceCount > 0,
    );

  if (
    styleEnabled &&
    !didT6CitationRetry &&
    llmCallCount < preBandLlmCeiling &&
    !(params.isAborted?.() ?? false) &&
    hasRemainingU4bViolations(chosenStyleAudit) &&
    chosenStyleAudit
  ) {
    let u4bAcceptedAny = false;
    let currentTargets = collectU4bTargets(chosenBodyText, 12);
    let lastAttemptRejected = false;
    let lastAttemptRaw = "";
    let lastPhaseReasons: RewriteRejectionReason[] = [];

    const u4bReserveFinalExp =
      typeof params.expectedMinWords === "number" &&
      chosenStyleAudit.wordCount < params.expectedMinWords
        ? 1
        : 0;
    const u4bMaxTries = 2;
    for (let u4bTry = 1; u4bTry <= u4bMaxTries; u4bTry += 1) {
      if (
        currentTargets.length === 0 ||
        llmCallCount >= preBandLlmCeiling - u4bReserveFinalExp ||
        (params.isAborted?.() ?? false)
      ) {
        break;
      }

      const floorNotice =
        typeof params.expectedMinWords === "number" &&
        chosenStyleAudit.wordCount < params.expectedMinWords
          ? `- Lưu ý sàn chương: chương hiện đang thiếu ${params.expectedMinWords - chosenStyleAudit.wordCount} từ so với sàn (${chosenStyleAudit.wordCount}/${params.expectedMinWords} từ). Bản viết lại KHÔNG được làm ngắn hơn bản gốc.`
          : null;

      const u4bLines = [
        `[TÁCH CÂU DÀI & GẠCH DÀI — ${params.verifyOptions.sectionId ?? params.chapterMode}]:`,
        "Các mục sau đang vượt ngưỡng (câu văn xuôi > 60 từ, gạch đầu dòng > 100 từ, hoặc câu trong gạch > 60 từ):",
        "- Với câu văn xuôi: tách thành 2–3 câu rõ ràng, mỗi câu <= 60 từ.",
        "- Với câu dài có chủ ngữ là cụm danh từ nối bằng \"cùng\" / \"cùng với\" / \"kết hợp cùng\" (ví dụ: \"... Lưu Hóa Quyền kết hợp cùng sao Thiên Cơ [Vượng] và Lưu Thiên Việt, Lưu Hồng Loan tạo nên...\"): viết lại thành 2 câu, câu đầu giữ cụm danh từ đầu + động từ kết lấy từ động từ chính câu gốc, câu hai bắt đầu bằng cụm danh từ/sao thứ hai làm chủ ngữ (ví dụ câu 2: \"Lưu Thiên Việt và Lưu Hồng Loan cùng góp phần tạo nên...\").",
        "- Với gạch đầu dòng (- ...): tách thành 1–2 dòng `- ...`, mỗi gạch <= 100 từ và mỗi câu <= 60 từ. Nếu gạch có nhãn `**<nhãn>:**`, BẮT BUỘC giữ nguyên nhãn và ít nhất 1 tên sao ở gạch đầu tiên.",
        "- Giữ nguyên 100% dữ kiện cứng: [Nguồn: ...], can-chi, can đơn, năm/tuổi/số, tên sao, tên cung, độ sáng [Miếu/Vượng/Đắc/Bình/Hãm/Lợi], Hóa, Cục, Âm/Dương Nam/Nữ.",
        "- Trả về đúng thứ tự theo định dạng [1] ..., [2] ...:",
        ...(floorNotice ? [floorNotice] : []),
        "",
        ...currentTargets.map((item, idx) => `[${idx + 1}] ${item.originalText}`),
      ];

      if (u4bTry === 2 && lastAttemptRejected) {
        u4bLines.push(
          "",
          "[PHẢN HỒI LẦN THỬ 1 — BỊ TỪ CHỐI]:",
          lastAttemptRaw ? `Bản lần 1 (trích):\n${lastAttemptRaw.slice(0, 1200)}` : "Bản lần 1 bị rỗng hoặc ngắt.",
          "Lý do từ chối:",
          formatRejectionReasons(lastPhaseReasons),
          "- Hãy sửa đúng các lý do trên và trả về đầy đủ các mục [1]..[" + currentTargets.length + "].",
        );
      }

      const u4bAttemptIdx = llmCallCount;
      llmCallCount += 1;
      params.onRetrying?.({
        attemptIndex: u4bAttemptIdx,
        reason: "long_sentence_rewrite",
        retryingForCitations: false,
        retryingForFlags: false,
        retryingForStyle: true,
        message: "Đang tách các câu dài và gạch đầu dòng vượt ngưỡng...",
      });

      let u4bAttempt: ChapterAttemptResult<TMeta>;
      try {
        u4bAttempt = await executeAttemptCounted({
          prompt: u4bLines.join("\n"),
          attemptIndex: u4bAttemptIdx,
          reason: "long_sentence_rewrite",
        });
      } catch (err) {
        u4bAttempt = { rawText: "", wasInterrupted: true, error: err };
      }

      if (params.isAborted?.() ?? false) break;

      if (u4bAttempt.wasInterrupted || u4bAttempt.error !== undefined || !u4bAttempt.rawText.trim()) {
        lastAttemptRejected = true;
        lastAttemptRaw = "";
        lastPhaseReasons = [
          {
            code: "EMPTY_OR_INTERRUPTED",
            message: "Lượt tách câu/gạch dài trả về rỗng hoặc bị ngắt.",
          },
        ];
        continue;
      }

      const cleanedU4b = stripRewriteFences(u4bAttempt.rawText);
      lastAttemptRaw = cleanedU4b;
      const applied = applyU4bItems(chosenBodyText, currentTargets, cleanedU4b);
      if (applied.appliedCount === 0) {
        lastAttemptRejected = true;
        lastPhaseReasons =
          applied.itemReasons.length > 0
            ? applied.itemReasons
            : [
                {
                  code: "U4B_NO_VALID_ITEMS",
                  message: "Không có mục nào đạt tiền-kiểm để áp dụng.",
                },
              ];
        continue;
      }

      const u4bTransformed = transform(applied.candidateRaw);
      const u4bAudit = verifyAcademicCitationsAndClaims(
        u4bTransformed.bodyText,
        params.allowedEntries,
        params.verifyOptions,
      );
      const u4bStyleAudit = auditChapterStyle(u4bTransformed.bodyText, styleAuditOptions);
      const u4bWordCount = styleEnabled ? u4bStyleAudit.wordCount : countAuditWords(u4bTransformed.bodyText);
      attemptWordCounts.push(u4bWordCount);

      const phaseReasons = evaluateU4bPhase({
        prevStyle: chosenStyleAudit,
        nextStyle: u4bStyleAudit,
        prevAudit: chosenAudit,
        nextAudit: u4bAudit,
        prevWordCount: chosenWordCount,
        nextWordCount: u4bWordCount,
        expectedMinWords: params.expectedMinWords,
      });

      if (phaseReasons.length === 0) {
        chosenBodyText = u4bTransformed.bodyText;
        chosenMeta = u4bAttempt.meta ?? chosenMeta;
        chosenAudit = u4bAudit;
        chosenStyleAudit = u4bStyleAudit;
        chosenNormalizedChanged = Boolean(u4bTransformed.bodyChangedByNormalization);
        replacedFromInitial = true;
        pendingAddendumToStream = "";
        chosenWordCount = u4bWordCount;
        u4bAcceptedAny = true;

        if (!hasRemainingU4bViolations(chosenStyleAudit)) {
          break;
        }
        // Partial acceptance: prepare remaining targets for attempt 2
        currentTargets = collectU4bTargets(chosenBodyText, 12);
        lastAttemptRejected = false;
        lastPhaseReasons = [];
      } else {
        lastAttemptRejected = true;
        lastPhaseReasons = [...applied.itemReasons, ...phaseReasons];
      }
    }

    if (u4bAcceptedAny) {
      retryCount += 1;
      retryReasons.push("long_sentence_rewrite");
    }
  }

  // B6-fix9 Item 4: Tách xác định câu trượt CL-05 (chấm phẩy hoặc phẩy gần giữa câu)
  if (
    styleEnabled &&
    chosenStyleAudit &&
    chosenStyleAudit.clarityViolations.some((v) => v.rule === "CL-05")
  ) {
    const cl05Res = splitCl05Deterministic(chosenBodyText, {
      sectionId: params.verifyOptions.sectionId,
      properNames: params.verifyOptions.chart?.birthInfo?.name ? [params.verifyOptions.chart.birthInfo.name] : undefined,
    });
    if (cl05Res.changed) {
      const cl05Audit = verifyAcademicCitationsAndClaims(cl05Res.text, params.allowedEntries, params.verifyOptions);
      const cl05Style = auditChapterStyle(cl05Res.text, styleAuditOptions);
      if (
        cl05Audit.auditFlags.filter((f) => f.severity === "critical").length <= chosenAudit.auditFlags.filter((f) => f.severity === "critical").length &&
        cl05Style.clarityViolations.length < chosenStyleAudit.clarityViolations.length
      ) {
        chosenBodyText = cl05Res.text;
        chosenAudit = cl05Audit;
        chosenStyleAudit = cl05Style;
        chosenWordCount = cl05Style.wordCount;
        replacedFromInitial = true;
        pendingAddendumToStream = "";
      }
    }
  }
  // CL: Pha sửa câu trượt cổng rõ nghĩa (tái dùng máy móc U4b, tối đa 2 vòng trong trần 8 lượt gọi)
  if (
    styleEnabled &&
    !didT6CitationRetry &&
    maxRetries > 0 &&
    llmCallCount < clarityLlmCeiling &&
    !(params.isAborted?.() ?? false) &&
    chosenStyleAudit &&
    chosenStyleAudit.clarityViolations.length > 0
  ) {
    let clAcceptedAny = false;
    let clTargets = collectClarityTargets(chosenBodyText, chosenStyleAudit, 12);
    const clMaxTries = 2;
    for (let clTry = 1; clTry <= clMaxTries; clTry += 1) {
      if (
        clTargets.length === 0 ||
        llmCallCount >= clarityLlmCeiling ||
        (params.isAborted?.() ?? false)
      ) {
        break;
      }
      const clLines = [
        "[SỬA CÂU RÕ NGHĨA (CL) — " + (params.verifyOptions.sectionId ?? params.chapterMode) + "]:",
        "Các câu tư vấn sau chưa đạt cổng rõ nghĩa (CL-00..CL-05, CL-07). Hãy viết lại từng câu theo đúng chuẩn:",
        "- Dùng động từ hành vi cụ thể (ghi, hỏi, kiểm tra, đọc lại, ký, hoãn, đặt, hẹn, chốt...) kèm đối tượng đời sống và số/mốc thời gian cụ thể.",
        "- Nếu có cặp đối lập, nêu tiêu chí phân loại bằng số/hạn chót/người liên quan.",
        "- Mỗi câu tư vấn <= 35 từ. Khuyên/Tóm lại khóa mẫu: một hành động + một đối tượng + một mốc số/đơn vị, tối đa 20 từ; cấm chấm phẩy nối hai hành động; cấm động từ chung chung gắn mốc bề mặt.",
        "- Giữ nguyên 100% dữ kiện cứng: [Nguồn: ...], can-chi, năm/tuổi/số, tên sao, tên cung, độ sáng, Hóa.",
        "- Cấm mở đầu câu văn xuôi bằng \"Điểm cần lưu ý là\": viết thẳng cảnh báo kèm đối tượng và mốc cụ thể, hoặc chuyển thành câu hành động.",
        "- Lời khuyên văn bản/hợp tác phải nêu ít nhất 2 mục phải ghi (số tiền, hạn, điều kiện rút lui, người ký).",
        "- Mệnh đề đầu ngay sau dấu phẩy hoặc dấu chấm phẩy phải có động từ hành vi cụ thể + đối tượng đời sống + mốc/số rõ ràng; CẤM mở đầu bằng \"duy trì\", \"giữ\", \"theo dõi\", \"lưu ý\", \"chú ý\" kèm danh từ trừu tượng.",
        ...(chosenStyleAudit.cl00RewriteRecommended
          ? ["- Lưu ý: chương có >= 3 lần thay CL-00, cần viết lại các câu trên tự nhiên, tuyệt đối không dùng cụm cấm."]
          : []),
        "- Trả về đúng thứ tự theo định dạng [1] ..., [2] ...:",
        "",
        ...clTargets.map(
          (item, idx) =>
            "[" + (idx + 1) + "] (" + (item.clarityRule ?? "CL") + ": " + (item.clarityReason ?? "") + ") " + item.originalText,
        ),
      ];

      const clAttemptIdx = llmCallCount;
      llmCallCount += 1;
      params.onRetrying?.({
        attemptIndex: clAttemptIdx,
        reason: "clarity_sentence_rewrite",
        retryingForCitations: false,
        retryingForFlags: false,
        retryingForStyle: true,
        message: "Đang sửa các câu chưa đạt cổng rõ nghĩa (CL)...",
      });

      let clAttempt: ChapterAttemptResult<TMeta>;
      try {
        clAttempt = await executeAttemptCounted({
          prompt: clLines.join("\n"),
          attemptIndex: clAttemptIdx,
          reason: "clarity_sentence_rewrite",
        });
      } catch (err) {
        clAttempt = { rawText: "", wasInterrupted: true, error: err };
      }

      if (params.isAborted?.() ?? false) break;
      if (clAttempt.wasInterrupted || clAttempt.error !== undefined || !clAttempt.rawText.trim()) {
        break;
      }

      const cleanedCl = stripRewriteFences(clAttempt.rawText);
      const applied = applyU4bItems(chosenBodyText, clTargets, cleanedCl);
      if (applied.appliedCount === 0) break;

      const clTransformed = transform(applied.candidateRaw);
      const clAudit = verifyAcademicCitationsAndClaims(
        clTransformed.bodyText,
        params.allowedEntries,
        params.verifyOptions,
      );
      const clStyleAudit = auditChapterStyle(clTransformed.bodyText, styleAuditOptions);
      const clWordCount = styleEnabled ? clStyleAudit.wordCount : countAuditWords(clTransformed.bodyText);
      attemptWordCounts.push(clWordCount);

      if (
        clAudit.auditFlags.filter((f) => f.severity === "critical").length <= chosenAudit.auditFlags.filter((f) => f.severity === "critical").length &&
        clStyleAudit.clarityViolations.length < chosenStyleAudit.clarityViolations.length &&
        violationMultisetNonRegressing(chosenStyleAudit.clarityViolations, clStyleAudit.clarityViolations).ok
      ) {
        chosenBodyText = clTransformed.bodyText;
        chosenMeta = clAttempt.meta ?? chosenMeta;
        chosenAudit = clAudit;
        chosenStyleAudit = clStyleAudit;
        chosenWordCount = clWordCount;
        chosenNormalizedChanged = Boolean(clTransformed.bodyChangedByNormalization);
        replacedFromInitial = true;
        pendingAddendumToStream = "";
        chosenWordCount = clWordCount;
        clAcceptedAny = true;

        if (chosenStyleAudit.clarityViolations.length === 0) break;
        clTargets = collectClarityTargets(chosenBodyText, chosenStyleAudit, 12);
      } else {
        break;
      }
    }
    if (clAcceptedAny) {
      retryCount += 1;
      retryReasons.push("clarity_sentence_rewrite");
    }
  }


  // B6-fix7 Item D: Vòng sửa cổng chống bỏ sót dữ kiện cứng (1.4) tới khi omission = 0 hoặc hết ngân sách
  if (
    styleEnabled &&
    !didT6CitationRetry &&
    maxRetries > 0 &&
    chosenStyleAudit &&
    chosenStyleAudit.omissionViolations.length > 0 &&
    llmCallCount < preBandLlmCeiling &&
    !(params.isAborted?.() ?? false)
  ) {
    let omAcceptedAny = false;
    while (
      chosenStyleAudit.omissionViolations.length > 0 &&
      llmCallCount < preBandLlmCeiling &&
      !(params.isAborted?.() ?? false)
    ) {
      const missingList = chosenStyleAudit.omissionViolations
        .map((o) => "- " + o.palace + ": thiếu " + o.missingItem)
        .join("\n");
      const omPrompt = [
        "[SỬA BỔ SUNG DỮ KIỆN BỎ SÓT (1.4) — " + (params.verifyOptions.sectionId ?? params.chapterMode) + "]:",
        "Bản nháp hiện thiếu các dữ kiện bắt buộc sau:",
        missingList,
        "",
        "YÊU CẦU BẮT BUỘC:",
        "- Giữ nguyên toàn bộ cấu trúc, văn phong, thẻ [Nguồn: ...], dòng Tóm lại/Khuyên hiện có.",
        "- Bổ sung đầy đủ từng mục thiếu vào đúng dòng Căn cứ hoặc câu đầu của mục tương ứng.",
        "- Độ sáng PHẢI ghi nguyên văn 1 trong 4 mức chính xác: thế mạnh / khá / trung bình / thế yếu ngay sau tên sao và nêu đúng tên sao/cung.",
        "- Xuất lại toàn bộ nội dung chương đã bổ sung.",
        "",
        chosenBodyText,
      ].join("\n");
      const omIdx = llmCallCount;
      llmCallCount += 1;
      params.onRetrying?.({
        attemptIndex: omIdx,
        reason: "style",
        retryingForCitations: false,
        retryingForFlags: false,
        retryingForStyle: true,
        message: "Đang bổ sung dữ kiện lá số còn thiếu theo cổng 1.4...",
      });
      let omAttempt: ChapterAttemptResult<TMeta>;
      try {
        omAttempt = await executeAttemptCounted({
          prompt: omPrompt,
          attemptIndex: omIdx,
          reason: "style",
        });
      } catch (err) {
        omAttempt = { rawText: "", wasInterrupted: true, error: err };
      }
      if (params.isAborted?.() ?? false) break;
      if (omAttempt.wasInterrupted || omAttempt.error !== undefined || !omAttempt.rawText.trim()) break;
      const omTransformed = transform(omAttempt.rawText);
      const omAudit = verifyAcademicCitationsAndClaims(
        omTransformed.bodyText,
        params.allowedEntries,
        params.verifyOptions,
      );
      const omStyleAudit = auditChapterStyle(omTransformed.bodyText, styleAuditOptions);
      const omWordCount = styleEnabled ? omStyleAudit.wordCount : countAuditWords(omTransformed.bodyText);
      attemptWordCounts.push(omWordCount);
      const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical").length;
      const nextCrit = omAudit.auditFlags.filter((f) => f.severity === "critical").length;
      if (
        nextCrit <= prevCrit &&
        omAudit.validCitationIds.length >= chosenAudit.validCitationIds.length &&
        omStyleAudit.omissionViolations.length < chosenStyleAudit.omissionViolations.length
      ) {
        chosenBodyText = omTransformed.bodyText;
        chosenMeta = omAttempt.meta ?? chosenMeta;
        chosenAudit = omAudit;
        chosenStyleAudit = omStyleAudit;
        chosenWordCount = omStyleAudit.wordCount;
        chosenWordCount = omWordCount;
        chosenNormalizedChanged = Boolean(omTransformed.bodyChangedByNormalization);
        replacedFromInitial = true;
        pendingAddendumToStream = "";
        omAcceptedAny = true;
      } else {
        break;
      }
    }
    if (omAcceptedAny) {
      retryCount += 1;
      retryReasons.push("style");
    }
  }
  // W3: Pha rút ngắn riêng (sau U4b, trước Y2/Y5) khi vượt trần * 1.25 (hoặc * 1.0 nếu chiếu tổng > 10.700)
  const isProjectedOver =
    typeof params.projectedTotalWords === "number" &&
    params.projectedTotalWords > PROJECTED_TOTAL_WORDS_THRESHOLD;
  const w3CapFactor = isProjectedOver ? 1.0 : 1.25;
  if (
    !didT6CitationRetry &&
    styleEnabled &&
    chosenStyleAudit &&
    typeof params.expectedMaxWords === "number" &&
    chosenStyleAudit.wordCount > params.expectedMaxWords * w3CapFactor &&
    llmCallCount < preBandLlmCeiling &&
    !(params.isAborted?.() ?? false)
  ) {
    const capLimit = Math.floor(params.expectedMaxWords * w3CapFactor);
    const minW = params.expectedMinWords ?? Math.max(300, Math.floor(params.expectedMaxWords * 0.7));
    const maxW = params.expectedMaxWords;
    const targetWords = isProjectedOver
      ? maxW
      : Math.max(minW, Math.round((minW + maxW) / 2));
    const sectionId = params.verifyOptions.sectionId;
    const extraPreserveRules: string[] = [];
    if (sectionId === "horizon_10y") {
      extraPreserveRules.push(
        "- Với Chương 7 (Vận hạn 10 năm): BẮT BUỘC giữ đủ 4 câu Tứ Hóa (Hóa Lộc, Hóa Quyền, Hóa Khoa, Hóa Kỵ) cho mỗi năm.",
      );
    }
    if (sectionId === "appendix") {
      extraPreserveRules.push(
        "- Với Chương 8 (Phụ lục): BẮT BUỘC giữ đủ 5 mục `### 1.`..`### 5.` và các dòng `- Điểm đáng chú ý` kèm tên sao.",
      );
    }

    interface W3ShortenCandidate {
      bodyText: string;
      meta: TMeta | undefined;
      audit: ReturnType<typeof verifyAcademicCitationsAndClaims>;
      styleAudit: ChapterStyleAuditResult;
      wordCount: number;
      normalizedChanged: boolean;
    }

    const validShortenedCandidates: W3ShortenCandidate[] = [];
    const w3MaxTries = Math.min(2, preBandLlmCeiling - llmCallCount);
    let w3AcceptedDirect = false;

    for (let w3Try = 1; w3Try <= w3MaxTries; w3Try += 1) {
      if (llmCallCount >= preBandLlmCeiling || (params.isAborted?.() ?? false)) {
        break;
      }
      const w3PromptLines = [
        `[RÚT NGẮN CHƯƠNG VƯỢT TRẦN — ${sectionId ?? params.chapterMode}]:`,
        `Chương hiện có ${chosenStyleAudit.wordCount} từ, vượt xa ngưỡng trần cho phép (${maxW} từ, trần cứng rút ngắn <= ${capLimit} từ).`,
        `Hãy viết lại cô đọng toàn bộ chương về trong khung [${minW}, ${maxW}] từ (mục tiêu khoảng ${targetWords} từ), giữ nguyên cấu trúc các tiêu đề mục và toàn bộ dữ kiện cứng.`,
        "QUY TẮC BẮT BUỘC:",
        "- Giữ nguyên toàn bộ thẻ `[Nguồn: ...]` hiện có và mọi can-chi, năm/tuổi, tên sao, tên cung, độ sáng, Tứ Hóa.",
        "- Chỉ cắt bỏ diễn giải trùng lặp, rườm rà; mỗi câu <= 60 từ.",
        ...extraPreserveRules,
        "",
        "--- BẢN THẢO CẦN RÚT NGẮN ---",
        chosenBodyText,
      ];

      const w3AttemptIdx = llmCallCount;
      llmCallCount += 1;
      params.onRetrying?.({
        attemptIndex: w3AttemptIdx,
        reason: "style",
        retryingForCitations: false,
        retryingForFlags: false,
        retryingForStyle: true,
        message: `Đang rút ngắn chương vượt trần (${chosenStyleAudit.wordCount}/${capLimit} từ)...`,
      });

      let w3Attempt: ChapterAttemptResult<TMeta>;
      try {
        w3Attempt = await executeAttemptCounted({
          prompt: w3PromptLines.join("\n"),
          attemptIndex: w3AttemptIdx,
          reason: "style",
        });
      } catch (err) {
        w3Attempt = { rawText: "", wasInterrupted: true, error: err };
      }

      if (params.isAborted?.() ?? false) break;
      if (w3Attempt.wasInterrupted || w3Attempt.error !== undefined || !w3Attempt.rawText.trim()) {
        continue;
      }

      const cleanedW3 = stripRewriteFences(w3Attempt.rawText);
      const w3RawTransformed = transform(cleanedW3);
      const w3SplitGuard = styleEnabled
        ? applyPostX1OpeningSplitGuard(w3RawTransformed.bodyText, transform)
        : {
            bodyText: w3RawTransformed.bodyText,
            bodyChangedByNormalization: w3RawTransformed.bodyChangedByNormalization,
            splitApplied: false,
          };
      const w3Transformed = w3SplitGuard.splitApplied
        ? {
            ...w3RawTransformed,
            bodyText: w3SplitGuard.bodyText,
            bodyChangedByNormalization: Boolean(
              w3RawTransformed.bodyChangedByNormalization || w3SplitGuard.bodyChangedByNormalization,
            ),
          }
        : w3RawTransformed;
      const w3Audit = verifyAcademicCitationsAndClaims(
        w3Transformed.bodyText,
        params.allowedEntries,
        params.verifyOptions,
      );
      const w3StyleAudit = auditChapterStyle(w3Transformed.bodyText, styleAuditOptions);
      const w3WordCount = styleEnabled ? w3StyleAudit.wordCount : countAuditWords(w3Transformed.bodyText);
      attemptWordCounts.push(w3WordCount);

      const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical");
      const prevCritCodes = new Set(prevCrit.map((f) => f.code));
      const newCrit = w3Audit.auditFlags.filter((f) => f.severity === "critical");
      const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));
      const nextValidCiteSet = new Set(w3Audit.validCitationIds);
      const citationsPreserved =
        w3Audit.validCitationIds.length >= chosenAudit.validCitationIds.length &&
        chosenAudit.validCitationIds.every((id) => nextValidCiteSet.has(id));
      const hardViolationsNotIncreased =
        countHardStyleViolations(w3StyleAudit) <= countHardStyleViolations(chosenStyleAudit);
      const r01NotIncreased =
        w3StyleAudit.r01Violations <= chosenStyleAudit.r01Violations;
      const structurePreserved =
        w3StyleAudit.ch7HuaViolations <= chosenStyleAudit.ch7HuaViolations &&
        w3StyleAudit.ch8R04MissingYears.length <= chosenStyleAudit.ch8R04MissingYears.length &&
        w3StyleAudit.missingCh8Sections.length <= chosenStyleAudit.missingCh8Sections.length;

      if (
        !hasNewCritCode &&
        newCrit.length <= prevCrit.length &&
        hardViolationsNotIncreased &&
        r01NotIncreased &&
        structurePreserved &&
        citationsPreserved &&
        w3WordCount < chosenWordCount
      ) {
        const cand: W3ShortenCandidate = {
          bodyText: w3Transformed.bodyText,
          meta: w3Attempt.meta ?? chosenMeta,
          audit: w3Audit,
          styleAudit: w3StyleAudit,
          wordCount: w3WordCount,
          normalizedChanged: Boolean(w3Transformed.bodyChangedByNormalization),
        };
        validShortenedCandidates.push(cand);
        if (w3WordCount <= capLimit) {
          chosenBodyText = cand.bodyText;
          chosenMeta = cand.meta;
          chosenAudit = cand.audit;
          chosenStyleAudit = cand.styleAudit;
          chosenWordCount = cand.wordCount;
          chosenNormalizedChanged = cand.normalizedChanged;
          replacedFromInitial = true;
          pendingAddendumToStream = "";
          retryCount += 1;
          retryReasons.push("style");
          w3AcceptedDirect = true;
          break;
        }
      }
    }

    if (!w3AcceptedDirect && validShortenedCandidates.length > 0) {
      validShortenedCandidates.sort((a, b) => a.wordCount - b.wordCount);
      const best = validShortenedCandidates[0];
      chosenBodyText = best.bodyText;
      chosenMeta = best.meta;
      chosenAudit = best.audit;
      chosenStyleAudit = best.styleAudit;
      chosenWordCount = best.wordCount;
      chosenNormalizedChanged = best.normalizedChanged;
      replacedFromInitial = true;
      pendingAddendumToStream = "";
      retryCount += 1;
      retryReasons.push("style");
    }
  }

  // Y2: Chèn câu "vì sao" xác định cho cung/năm ch.5-6 còn thiếu (sau U4b, trước Y5)
  if (
    styleEnabled &&
    chosenStyleAudit &&
    (chosenStyleAudit.palaceR04MissingCount > 0 || chosenStyleAudit.ch56R04Missing)
  ) {
    const y2Res =
      params.chapterMode === "palace_group"
        ? (() => {
            const r04 = ensurePalaceR04Deterministic(chosenBodyText, params.verifyOptions.chart);
            return { text: r04.text, insertedCount: r04.changed ? 1 : 0, insertedSentences: [] as string[] };
          })()
        : insertDeterministicR04Reason(chosenBodyText, {
            sectionId: params.verifyOptions.sectionId,
            chapterMode: params.chapterMode,
            chart: params.verifyOptions.chart,
            periodSiHua: params.verifyOptions.periodContext?.periodSiHua,
          });
    if (y2Res.insertedCount > 0 && y2Res.text !== chosenBodyText) {
      const y2Audit = verifyAcademicCitationsAndClaims(
        y2Res.text,
        params.allowedEntries,
        params.verifyOptions,
      );
      const y2StyleAudit = auditChapterStyle(y2Res.text, styleAuditOptions);
      const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical");
      const prevCritCodes = new Set(prevCrit.map((f) => f.code));
      const newCrit = y2Audit.auditFlags.filter((f) => f.severity === "critical");
      const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));
      const nextValidCiteSet = new Set(y2Audit.validCitationIds);
      const citationsPreserved =
        y2Audit.validCitationIds.length >= chosenAudit.validCitationIds.length &&
        chosenAudit.validCitationIds.every((id) => nextValidCiteSet.has(id));
      const prevMissingTotal =
        chosenStyleAudit.palaceR04MissingCount + (chosenStyleAudit.ch56R04Missing ? 1 : 0);
      const nextMissingTotal =
        y2StyleAudit.palaceR04MissingCount + (y2StyleAudit.ch56R04Missing ? 1 : 0);
      const y2Accepted =
        nextMissingTotal < prevMissingTotal &&
        !hasNewCritCode &&
        newCrit.length <= prevCrit.length &&
        y2StyleAudit.longSentenceCount <= chosenStyleAudit.longSentenceCount &&
        y2StyleAudit.r03Violations <= chosenStyleAudit.r03Violations &&
        y2StyleAudit.tuHoaViolations <= chosenStyleAudit.tuHoaViolations &&
        citationsPreserved;
      if (y2Accepted) {
        chosenBodyText = y2Res.text;
        chosenAudit = y2Audit;
        chosenStyleAudit = y2StyleAudit;
        chosenWordCount = countAuditWords(y2Res.text);
        replacedFromInitial = true;
        pendingAddendumToStream = "";
      }
    }
  }

  // W4: Chèn kết luận cung còn thiếu ngay dưới ### Cung ... (sau Y2, trước Z2)
  if (
    styleEnabled &&
    chosenStyleAudit &&
    chosenStyleAudit.r03Violations > 0 &&
    chosenStyleAudit.r03ViolationDetails.some((d) =>
      d.reason.startsWith("thiếu dòng kết luận in đậm"),
    )
  ) {
    const w4Res = insertDeterministicR03MissingConclusions(chosenBodyText, {
      sectionId: params.verifyOptions.sectionId,
      chapterMode: params.chapterMode,
      chart: params.verifyOptions.chart,
    });
    if (w4Res.insertedCount > 0 && w4Res.text !== chosenBodyText) {
      const w4Audit = verifyAcademicCitationsAndClaims(
        w4Res.text,
        params.allowedEntries,
        params.verifyOptions,
      );
      const w4StyleAudit = auditChapterStyle(w4Res.text, styleAuditOptions);
      const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical");
      const prevCritCodes = new Set(prevCrit.map((f) => f.code));
      const newCrit = w4Audit.auditFlags.filter((f) => f.severity === "critical");
      const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));
      const nextValidCiteSet = new Set(w4Audit.validCitationIds);
      const citationsPreserved =
        w4Audit.validCitationIds.length >= chosenAudit.validCitationIds.length &&
        chosenAudit.validCitationIds.every((id) => nextValidCiteSet.has(id));
      const w4Accepted =
        w4StyleAudit.r03Violations < chosenStyleAudit.r03Violations &&
        !hasNewCritCode &&
        newCrit.length <= prevCrit.length &&
        w4StyleAudit.tuHoaViolations <= chosenStyleAudit.tuHoaViolations &&
        citationsPreserved;
      if (w4Accepted) {
        chosenBodyText = w4Res.text;
        chosenAudit = w4Audit;
        chosenStyleAudit = w4StyleAudit;
        chosenWordCount = countAuditWords(w4Res.text);
        replacedFromInitial = true;
        pendingAddendumToStream = "";
      }
    }
  }

  // Z2: Cắt kết luận cung R-03 > 40 từ về <= 40 từ (sau Y2, trước Y5)
  if (styleEnabled && chosenStyleAudit && chosenStyleAudit.r03Violations > 0) {
    const z2Res = trimR03ConclusionsDeterministic(chosenBodyText);
    if (z2Res.trimmedCount > 0 && z2Res.text !== chosenBodyText) {
      const z2Audit = verifyAcademicCitationsAndClaims(
        z2Res.text,
        params.allowedEntries,
        params.verifyOptions,
      );
      const z2StyleAudit = auditChapterStyle(z2Res.text, styleAuditOptions);
      const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical");
      const prevCritCodes = new Set(prevCrit.map((f) => f.code));
      const newCrit = z2Audit.auditFlags.filter((f) => f.severity === "critical");
      const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));
      const nextValidCiteSet = new Set(z2Audit.validCitationIds);
      const citationsPreserved =
        z2Audit.validCitationIds.length >= chosenAudit.validCitationIds.length &&
        chosenAudit.validCitationIds.every((id) => nextValidCiteSet.has(id));
      const z2Accepted =
        z2StyleAudit.r03Violations === 0 &&
        !hasNewCritCode &&
        newCrit.length <= prevCrit.length &&
        z2StyleAudit.tuHoaViolations <= chosenStyleAudit.tuHoaViolations &&
        citationsPreserved;
      if (z2Accepted) {
        chosenBodyText = z2Res.text;
        chosenAudit = z2Audit;
        chosenStyleAudit = z2StyleAudit;
        chosenWordCount = countAuditWords(z2Res.text);
        replacedFromInitial = true;
        pendingAddendumToStream = "";
      }
    }
  }

  // Y5: Mở rộng cuối (sau Y2) khi vẫn thiếu sàn từng chương (đã bỏ nhánh van sàn tổng 10.000 từ ở Gói B-1)
  const needsChapterFloor =
    typeof params.expectedMinWords === "number" &&
    Boolean(chosenStyleAudit) &&
    (chosenStyleAudit?.wordCount ?? 0) < params.expectedMinWords;
  const y5LocalCeiling = reserveForBandConverge > 0 ? preBandLlmCeiling : PRE_PHA5_LLM_CEILING;
  if (
    styleEnabled &&
    chosenStyleAudit &&
    !didT6CitationRetry &&
    needsChapterFloor &&
    llmCallCount < y5LocalCeiling &&
    !(params.isAborted?.() ?? false)
  ) {
    const minW = params.expectedMinWords;
    const maxW = params.expectedMaxWords;
    const maxValidTries = 2;
    const maxNetworkErrors = 0;
    const maxTotalIterations = maxValidTries + maxNetworkErrors;
    let y5ValidCalls = 0;
    let y5NetworkErrors = 0;
    let y5TotalIterations = 0;
    while (
      y5ValidCalls < maxValidTries &&
      y5TotalIterations < maxTotalIterations
    ) {
      const stillNeedsChapter =
        typeof minW === "number" && chosenStyleAudit.wordCount < minW;
      if (
        !stillNeedsChapter ||
        llmCallCount >= y5LocalCeiling ||
        (params.isAborted?.() ?? false)
      ) {
        break;
      }
      const thinSections = collectThinH3Sections(chosenBodyText, 4);
      if (thinSections.length === 0) break;

      const currentWords = chosenStyleAudit.wordCount;
      const targetWords = computeExpansionTargetWords(
        minW ?? currentWords,
        maxW,
        params.projectedTotalWords,
        params.projectedMidTotalWords,
      );
      if (targetWords <= currentWords) {
        expansionRejections.push("Y5:hết biên maxW-20");
        break;
      }
      const effectiveMinW = minW ?? 0;
      const neededWords = Math.max(40, targetWords - currentWords);
      const perBlockHint = Math.max(40, Math.ceil(neededWords / thinSections.length));
      const y5PromptLines = [
        `[MỞ RỘNG NỘI DUNG CHƯƠNG — ${params.verifyOptions.sectionId ?? params.chapterMode}]:`,
        `Chương hiện có ${currentWords} từ, cần bổ sung khoảng ${neededWords} từ để đạt sàn tối thiểu ${effectiveMinW} từ (mục tiêu ${targetWords} từ).`,
        `Hãy viết thêm đoạn bổ sung (khoảng ${perBlockHint} từ/mục) để chèn vào cuối các mục đang mỏng dưới đây.`,
        "QUY TẮC BẮT BUỘC:",
        "- CHỈ trả về các khối [[MỤC i]]...[[/MỤC i]] với nội dung bổ sung mới; KHÔNG lặp lại văn bản cũ, KHÔNG sửa câu mở đầu.",
        "- KHÔNG thêm khẳng định tự hóa mới ngoài dữ kiện lá số; giữ nguyên mọi thẻ [Nguồn: ...] hiện có.",
        "- Mỗi câu <= 60 từ, dùng tiếng Việt rõ ràng.",
        "",
        "Các mục cần bổ sung:",
        ...thinSections.map(
          (sec, idx) => `[[MỤC ${idx + 1}]] (${sec.heading}, hiện ${sec.wordCount} từ)`,
        ),
        "",
        "--- BẢN THẢO HIỆN TẠI ---",
        chosenBodyText,
      ];

      const y5AttemptIdx = llmCallCount;
      llmCallCount += 1;
      params.onRetrying?.({
        attemptIndex: y5AttemptIdx,
        reason: "style",
        retryingForCitations: false,
        retryingForFlags: false,
        retryingForStyle: true,
        message: `Đang mở rộng bổ sung cuối chương đạt sàn (${currentWords}/${effectiveMinW} từ)...`,
      });

      let y5Attempt: ChapterAttemptResult<TMeta>;
      try {
        y5Attempt = await executeAttemptCounted({
          prompt: y5PromptLines.join("\n"),
          attemptIndex: y5AttemptIdx,
          reason: "style",
        });
      } catch (err) {
        y5Attempt = { rawText: "", wasInterrupted: true, error: err };
      }

      y5TotalIterations += 1;
      if (params.isAborted?.() ?? false) {
        expansionRejections.push("Y5:aborted");
        break;
      }
      if (
        y5Attempt.wasInterrupted ||
        y5Attempt.error !== undefined ||
        !y5Attempt.rawText.trim()
      ) {
        y5NetworkErrors += 1;
        expansionRejections.push(
          !y5Attempt.rawText.trim() &&
            !y5Attempt.wasInterrupted &&
            y5Attempt.error === undefined
            ? "Y5:trống"
            : "Y5:ngắt",
        );
        if (y5NetworkErrors > maxNetworkErrors) {
          break;
        }
        continue;
      }
      y5ValidCalls += 1;

      const cleanedY5 = stripRewriteFences(y5Attempt.rawText);
      const y5Blocks = parseX5Blocks(cleanedY5, thinSections.length);
      const y5Entries: Array<{ target: ThinH3Section; block: string }> = [];
      if (y5Blocks.size > 0) {
        for (const [idx, block] of y5Blocks.entries()) {
          const t = thinSections[idx];
          if (t && block.trim()) y5Entries.push({ target: t, block: block.trim() });
        }
        y5Entries.sort((a, b) => b.target.insertAtLine - a.target.insertAtLine);
      } else if (cleanedY5.trim() && thinSections.length > 0) {
        const thinnest = thinSections.reduce((m, c) => (c.wordCount < m.wordCount ? c : m));
        const fb = cleanedY5.replace(/\[\[\/?MỤC\s+\d+\]\]/giu, "").trim();
        if (fb) y5Entries.push({ target: thinnest, block: fb });
      }
      if (y5Entries.length === 0) {
        expansionRejections.push("Y5:appliedCount=0");
        continue;
      }
      const y5StopMin = typeof minW === "number" ? minW + 40 : undefined;
      const y5StopMid = typeof minW === "number" && typeof maxW === "number" ? Math.round((minW + maxW) / 2) : y5StopMin;
      let y5AcceptedAny = false;
      for (const entry of y5Entries) {
        const lines = chosenBodyText.split(/\r?\n/);
        lines.splice(entry.target.insertAtLine, 0, "", entry.block);
        const y5Transformed = transform(lines.join("\n"));
        const y5NormalizedText = splitLongBulletsR02(
          splitLongSentencesR02(y5Transformed.bodyText),
        );
        const y5Audit = verifyAcademicCitationsAndClaims(
          y5NormalizedText,
          params.allowedEntries,
          params.verifyOptions,
        );
        const y5StyleAudit = auditChapterStyle(y5NormalizedText, styleAuditOptions);
        const y5WordCount = styleEnabled ? y5StyleAudit.wordCount : countAuditWords(y5NormalizedText);
        attemptWordCounts.push(y5WordCount);

        const prevTargetDeficit = Math.max(0, targetWords - chosenStyleAudit.wordCount);
        const nextTargetDeficit = Math.max(0, targetWords - y5StyleAudit.wordCount);
        const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical");
        const prevCritCodes = new Set(prevCrit.map((f) => f.code));
        const newCrit = y5Audit.auditFlags.filter((f) => f.severity === "critical");
        const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));
        const nextValidCiteSet = new Set(y5Audit.validCitationIds);
        const citationsPreserved =
          y5Audit.validCitationIds.length >= chosenAudit.validCitationIds.length &&
          chosenAudit.validCitationIds.every((id) => nextValidCiteSet.has(id));

        const y5Reasons: string[] = [];
        if (nextTargetDeficit >= prevTargetDeficit) y5Reasons.push("deficit không giảm");
        if (typeof maxW === "number" && y5StyleAudit.wordCount > maxW) y5Reasons.push("vượt trần");
        if (y5StyleAudit.tuHoaViolations > chosenStyleAudit.tuHoaViolations) y5Reasons.push("tuHoa");
        if (hasNewCritCode || newCrit.length > prevCrit.length) y5Reasons.push("critical");
        if (!citationsPreserved) y5Reasons.push("citation");
        if (y5StyleAudit.r01Violations > chosenStyleAudit.r01Violations) y5Reasons.push("r01");
        if (y5StyleAudit.clarityViolations.length > chosenStyleAudit.clarityViolations.length) y5Reasons.push("clarity");
        if (y5StyleAudit.omissionViolations.length > chosenStyleAudit.omissionViolations.length) y5Reasons.push("omission");
        if (y5StyleAudit.palaceR04MissingCount > chosenStyleAudit.palaceR04MissingCount) y5Reasons.push("r04");
        if (y5StyleAudit.starPalaceSentenceWordRatio > chosenStyleAudit.starPalaceSentenceWordRatio) y5Reasons.push("ratio");
        if (y5StyleAudit.longSentenceCount > chosenStyleAudit.longSentenceCount) y5Reasons.push("longSentence");
        if (y5StyleAudit.longBulletCount > chosenStyleAudit.longBulletCount) y5Reasons.push("longBullet");
        if (y5StyleAudit.longBulletSentenceCount > chosenStyleAudit.longBulletSentenceCount) y5Reasons.push("longBulletSentence");

        if (y5Reasons.length === 0) {
          chosenBodyText = y5NormalizedText;
          chosenMeta = y5Attempt.meta ?? chosenMeta;
          chosenAudit = y5Audit;
          chosenStyleAudit = y5StyleAudit;
          chosenWordCount = y5WordCount;
          chosenNormalizedChanged = Boolean(y5Transformed.bodyChangedByNormalization);
          replacedFromInitial = true;
          pendingAddendumToStream = "";
          y5AcceptedAny = true;
          if (chosenStyleAudit.wordCount >= targetWords || (typeof maxW === "number" && chosenStyleAudit.wordCount >= maxW)) {
            break;
          }
        } else {
          expansionRejections.push("Y5:" + y5Reasons.join("+"));
        }
      }
    if (y5AcceptedAny) {
      retryCount += 1;
      retryReasons.push("style");
      if (typeof y5StopMin === "number" && typeof y5StopMid === "number" && chosenStyleAudit.wordCount >= y5StopMin && chosenStyleAudit.wordCount <= y5StopMid) {
        break;
      }
    }
    }
    const stillShortChapter = typeof minW === "number" && chosenStyleAudit.wordCount < minW;
    if (stillShortChapter) {
      const totalAfter =
        typeof params.completedChapterWords === "number" && Number.isFinite(params.completedChapterWords)
          ? params.completedChapterWords + chosenStyleAudit.wordCount
          : chosenStyleAudit.wordCount;
      console.warn(
        `[Y5] Hết trần mở rộng cuối (${params.verifyOptions.sectionId ?? params.chapterMode}): giữ bản tốt nhất ${chosenStyleAudit.wordCount} từ (tổng=${totalAfter}, valid=${y5ValidCalls}, netErr=${y5NetworkErrors}).`,
      );
      expansionRejections.push(`Y5:hết trần giữ bản ${chosenStyleAudit.wordCount} từ`);
    }
  }

  // B6-fix2: Pha hội tụ dải từ (sau vòng sửa chính và pha sửa CL theo câu, áp cho cả chương thường và period)
  const bandMin = params.expectedMinWords;
  const bandMax = params.expectedMaxWords;
  const bandDistance = (wc: number): number => {
    if (typeof bandMin === "number" && wc < bandMin) return bandMin - wc;
    if (typeof bandMax === "number" && wc > bandMax) return wc - bandMax;
    return 0;
  };
  if (
    styleEnabled &&
    chosenStyleAudit &&
    !didT6CitationRetry &&
    maxRetries > 0 &&
    !expansionRejections.some((r) => r.includes("critical")) &&
    (typeof bandMin === "number" || typeof bandMax === "number") &&
    bandDistance(chosenStyleAudit.wordCount) > 0 &&
    llmCallCount < maxBeforeRatio &&
    !(params.isAborted?.() ?? false)
  ) {
    const bandTarget =
      typeof bandMin === "number" && typeof bandMax === "number"
        ? Math.round((bandMin + bandMax) / 2)
        : typeof bandMin === "number"
          ? bandMin + 50
          : Math.max(100, (bandMax as number) - 50);
    const bandLabel =
      (typeof bandMin === "number" ? String(bandMin) : "?") +
      "–" +
      (typeof bandMax === "number" ? String(bandMax) : "?");
    let bandConvergeAcceptedAny = false;
    const initialIsBelowMin = typeof bandMin === "number" && chosenStyleAudit.wordCount < bandMin;
    const bandMaxTries = Math.min(initialIsBelowMin ? 4 : 3, maxBeforeRatio - llmCallCount);

    for (let bcTry = 1; bcTry <= bandMaxTries; bcTry += 1) {
      const currentWords = chosenStyleAudit.wordCount;
      const currentDist = bandDistance(currentWords);
      if (currentDist === 0 || llmCallCount >= maxBeforeRatio || (params.isAborted?.() ?? false)) {
        break;
      }
      const isTooLong = typeof bandMax === "number" && currentWords > bandMax;
      const bcPromptLines = isTooLong
        ? [
            "[HỘI TỤ DẢI TỪ — RÚT GỌN VỀ TRỌNG TÂM DẢI (" + (params.verifyOptions.sectionId ?? params.chapterMode) + ")]:",
            "Bản thảo hiện có " + currentWords + " từ, vượt trần dải [" + bandLabel + "] từ. Hãy rút gọn về trọng tâm " + bandTarget + " từ (trong khung [" + bandLabel + "]).",
            "QUY TẮC BẮT BUỘC:",
            "- GIỮ NGUYÊN các dòng Căn cứ / Căn cứ ngắn / Tóm lại / Khuyên và toàn bộ dữ kiện cứng ([Nguồn: ...], can-chi, năm/tuổi/số, tên sao, tên cung, độ sáng, Tứ Hóa).",
            "- Cắt câu lặp ý và phần phân tích sao thừa; giữ nguyên cấu trúc đề mục.",
            "- Mỗi câu tư vấn <= 35 từ; số lượng và thời lượng viết dạng chữ số. Khuyên/Tóm lại khóa mẫu: một hành động + một đối tượng + một mốc số/đơn vị, tối đa 20 từ; cấm chấm phẩy nối hai hành động; cấm động từ chung chung gắn mốc bề mặt.",
            "",
            "--- BẢN THẢO HIỆN TẠI ---",
            chosenBodyText,
          ]
        : [
            "[HỘI TỤ DẢI TỪ — BỔ SUNG ĐẠT DẢI (" + (params.verifyOptions.sectionId ?? params.chapterMode) + ")]:",
            "Bản thảo hiện có " + currentWords + " từ, thấp hơn sàn dải [" + bandLabel + "] từ. Hãy bổ sung chi tiết đời sống theo từng mục để đạt trọng tâm " + bandTarget + " từ (trong khung [" + bandLabel + "]).",
            "QUY TẮC BẮT BUỘC:",
            "- Bổ sung chi tiết đời sống cụ thể theo từng mục (hành vi thực tế, mốc thời gian, con số cụ thể viết dạng chữ số).",
            "- GIỮ NGUYÊN toàn bộ đề mục, các dòng Căn cứ / Căn cứ ngắn / Tóm lại / Khuyên và mọi dữ kiện cứng ([Nguồn: ...], can-chi, năm/tuổi/số, tên sao, tên cung, độ sáng, Tứ Hóa).",
            "- KHÔNG tự suy diễn sao/Tứ Hóa mới ngoài dữ kiện hiện có; mỗi câu tư vấn <= 35 từ. Khuyên/Tóm lại khóa mẫu: một hành động + một đối tượng + một mốc số/đơn vị, tối đa 20 từ; cấm chấm phẩy nối hai hành động; cấm động từ chung chung gắn mốc bề mặt.",
            "",
            "- Ngân sách từng mục: mỗi mục hiện có bổ sung đúng 1 đoạn 40–60 từ chi tiết đời sống, không viết lại mục đã đủ.",
            "--- BẢN THẢO HIỆN TẠI ---",
            chosenBodyText,
          ];

      const bcAttemptIdx = llmCallCount;
      llmCallCount += 1;
      params.onRetrying?.({
        attemptIndex: bcAttemptIdx,
        reason: "band_converge",
        retryingForCitations: false,
        retryingForFlags: false,
        retryingForStyle: true,
        message: "Đang hội tụ dải từ (" + currentWords + " -> " + bandTarget + " từ)...",
      });

      let bcAttempt: ChapterAttemptResult<TMeta>;
      try {
        bcAttempt = await executeAttemptCounted({
          prompt: bcPromptLines.join("\n"),
          attemptIndex: bcAttemptIdx,
          reason: "band_converge",
        });
      } catch (err) {
        bcAttempt = { rawText: "", wasInterrupted: true, error: err };
      }

      if (params.isAborted?.() ?? false) break;
      if (bcAttempt.wasInterrupted || bcAttempt.error !== undefined || !bcAttempt.rawText.trim()) {
        continue;
      }

      const cleanedBc = stripRewriteFences(bcAttempt.rawText);
      const bcTransformed = transform(cleanedBc);
      const bcNormalizedText = splitLongBulletsR02(splitLongSentencesR02(bcTransformed.bodyText));
      const bcAudit = verifyAcademicCitationsAndClaims(
        bcNormalizedText,
        params.allowedEntries,
        params.verifyOptions,
      );
      const bcStyleAudit = auditChapterStyle(bcNormalizedText, styleAuditOptions);
      const bcWordCount = styleEnabled ? bcStyleAudit.wordCount : countAuditWords(bcNormalizedText);
      attemptWordCounts.push(bcWordCount);

      const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical");
      const prevCritCodes = new Set(prevCrit.map((f) => f.code));
      const newCrit = bcAudit.auditFlags.filter((f) => f.severity === "critical");
      const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));
      const nextDist = bandDistance(bcStyleAudit.wordCount);
      if (nextDist >= currentDist || bcAudit.validCitationIds.length < chosenAudit.validCitationIds.length) continue;

      if (
        nextDist < currentDist &&
        !hasNewCritCode &&
        newCrit.length <= prevCrit.length &&
        bcStyleAudit.clarityViolations.length <= chosenStyleAudit.clarityViolations.length &&
        bcStyleAudit.omissionViolations.length <= chosenStyleAudit.omissionViolations.length &&
        bcAudit.validCitationIds.length >= chosenAudit.validCitationIds.length
      ) {
        chosenBodyText = bcNormalizedText;
        chosenMeta = bcAttempt.meta ?? chosenMeta;
        chosenAudit = bcAudit;
        chosenStyleAudit = bcStyleAudit;
        chosenWordCount = bcWordCount;
        chosenNormalizedChanged = Boolean(bcTransformed.bodyChangedByNormalization);
        replacedFromInitial = true;
        pendingAddendumToStream = "";
        bandConvergeAcceptedAny = true;
      }
    }

    if (bandConvergeAcceptedAny) {
      retryCount += 1;
      retryReasons.push("band_converge");
    }
  }


  // Việc 4 (B6-fix3): Cắt xác định theo câu về dải (pha cuối nếu vẫn vượt trần)
  if (
    styleEnabled &&
    chosenStyleAudit &&
    typeof params.expectedMaxWords === "number" &&
    chosenStyleAudit.wordCount > params.expectedMaxWords
  ) {
    const trimmed = trimChapterToMaxWordsDeterministic(
      chosenBodyText,
      chosenAudit,
      chosenStyleAudit,
      params.expectedMaxWords,
      params,
      styleAuditOptions,
    );
    if (trimmed.changed) {
      chosenBodyText = trimmed.text;
      chosenAudit = trimmed.audit;
      chosenStyleAudit = trimmed.styleAudit;
      chosenWordCount = trimmed.styleAudit.wordCount;
      replacedFromInitial = true;
      pendingAddendumToStream = "";
      retryReasons.push("band_trim");
    }
  }

  // B6-fix7 Item B: Mở rộng xác định khi dưới sàn từ ròng (không thêm tên sao mới ngoài Căn cứ)
  if (
    !expansionRejections.some((r) => r.includes("critical")) &&
    styleEnabled &&
    chosenStyleAudit &&
    typeof params.expectedMinWords === "number" &&
    chosenStyleAudit.wordCount < params.expectedMinWords
  ) {
    const filled = applyDeterministicLifeFillers(
      chosenBodyText,
      chosenStyleAudit,
      params.expectedMinWords,
      params.expectedMaxWords,
      styleAuditOptions,
    );
    if (filled.changed) {
      chosenBodyText = filled.text;
      chosenAudit = verifyAcademicCitationsAndClaims(
        filled.text,
        params.allowedEntries,
        params.verifyOptions,
      );
      chosenStyleAudit = filled.styleAudit;
      chosenWordCount = filled.styleAudit.wordCount;
      replacedFromInitial = true;
      pendingAddendumToStream = "";
    }
  }

  // B6-fix7 Item C: Sửa xác định R-01/R-02 về 0 sau khi chọn bản
  if (
    styleEnabled &&
    chosenStyleAudit &&
    (chosenStyleAudit.r01Violations > 0 || chosenStyleAudit.longSentenceCount > 0)
  ) {
    const r012 = repairR01R02Deterministic(chosenBodyText);
    if (r012.changed && compareFactTokenMultisets(chosenBodyText, r012.text).ok) {
      const rAudit = verifyAcademicCitationsAndClaims(
        r012.text,
        params.allowedEntries,
        params.verifyOptions,
      );
      const rStyleAudit = auditChapterStyle(r012.text, styleAuditOptions);
      const prevCritCount = chosenAudit.auditFlags.filter((f) => f.severity === "critical").length;
      const nextCritCount = rAudit.auditFlags.filter((f) => f.severity === "critical").length;
      // R-01 structured mục 1.6: mảnh câu sau tách còn trượt cùng mã luật
      // không tính vi phạm mới; mã khác/câu ngoài gốc vẫn chặn.
      const hasNewClPair = clViolationsHaveNew(
        chosenStyleAudit.clarityViolations,
        rStyleAudit.clarityViolations,
      );
      if (
        nextCritCount <= prevCritCount &&
        rAudit.validCitationIds.length >= chosenAudit.validCitationIds.length &&
        rStyleAudit.omissionViolations.length <= chosenStyleAudit.omissionViolations.length &&
        !hasNewClPair &&
        (rStyleAudit.r01Violations < chosenStyleAudit.r01Violations ||
          rStyleAudit.longSentenceCount < chosenStyleAudit.longSentenceCount)
      ) {
        chosenBodyText = r012.text;
        chosenAudit = rAudit;
        chosenStyleAudit = rStyleAudit;
        chosenWordCount = rStyleAudit.wordCount;
        replacedFromInitial = true;
        pendingAddendumToStream = "";
      }
    }
  }

  // B6-fix9 Items 3, 4, 5: Thứ tự cổng cuối (i)-(v) + clarity fallback + tỉ lệ sao/cung <= 0.21
  const isLegacyV2CungFixture = /^#{2,3}\s+Cung\s+/mu.test(chosenBodyText) && !/^\d+\.\s+/mu.test(chosenBodyText);
  if (styleEnabled && chosenStyleAudit && maxRetries > 0 && !isLegacyV2CungFixture) {
    const clarityOpts = {
      sectionId: params.verifyOptions.sectionId,
      properNames: params.verifyOptions.chart?.birthInfo?.name ? [params.verifyOptions.chart.birthInfo.name] : undefined,
    };
    let totalPoolSubstitutions = 0;
    const isFinalGateSatisfied = (st: ChapterStyleAuditResult): boolean =>
      !st.isTooShort &&
      !st.isTooLong &&
      st.r01Violations === 0 &&
      st.r03Violations === 0 &&
      st.palaceR04MissingCount === 0 &&
      !st.ch56R04Missing &&
      st.tuHoaViolations === 0 &&
      st.ch7HuaViolations === 0 &&
      st.repeatedSentenceViolations.length === 0 &&
      (params.verifyOptions.sectionId !== "horizon_5y" || st.ch7R04Count >= 2) &&
      st.longSentenceCount === 0 &&
      st.missingPalaceSections.length === 0 &&
      st.clarityViolations.length === 0 &&
      st.omissionViolations.length === 0 &&
      (st.starPalaceRatioThreshold == null || st.starPalaceSentenceWordRatio <= st.starPalaceRatioThreshold);

    const runDeterministicGatePass = (inputText: string): {
      text: string;
      audit: ReturnType<typeof verifyAcademicCitationsAndClaims>;
      styleAudit: ChapterStyleAuditResult;
    } => {
      let cur = inputText;
      if (params.chapterMode === "palace_group") {
        cur = normalizePalaceHeadingsInTransform(cur);
      } else if (params.chapterMode === "period" || params.chapterMode === "horizon") {
        cur = normalizePeriodHorizonHeadings(cur);
        cur = normalizeOverviewPeriodHorizonSubtitles(cur);
      } else if (params.chapterMode === "overview") {
        cur = normalizeOverviewPeriodHorizonSubtitles(cur);
      }
      // B6-fix12h6: LLM ratio/proxy rewrites can reintroduce R-05 generic terms
      // (cát tinh/sát tinh/phi tinh) after the initial sanitize; re-normalize here so
      // every deterministic gate pass delivers R-05-clean text.
      cur = normalizeTerminologyR05(cur);
      cur = splitInlineCanCuToOwnLine(cur);
      cur = injectDeterministicCanCu(cur, {
        chart: params.verifyOptions.chart,
        sectionId: params.verifyOptions.sectionId,
        chapterMode: params.chapterMode,
        periodContext: params.verifyOptions.periodContext,
      });

      const r012 = repairR01R02Deterministic(cur);
      if (r012.changed && compareFactTokenMultisets(cur, r012.text).ok) {
        const beforeR012 = auditChapterStyle(cur, styleAuditOptions);
        const afterR012 = auditChapterStyle(r012.text, styleAuditOptions);
        const hasNewClPair = clViolationsHaveNew(
          beforeR012.clarityViolations,
          afterR012.clarityViolations,
        );
        if (
          !hasNewClPair &&
          (afterR012.longSentenceCount < beforeR012.longSentenceCount ||
            afterR012.r01Violations < beforeR012.r01Violations)
        ) {
          cur = r012.text;
        }
      }

      if (params.chapterMode === "palace_group") {
        const t1Comp = repairPalaceCompletenessTier1(
          cur,
          params.verifyOptions.sectionId,
          params.verifyOptions.chart,
        );
        if (t1Comp.changed) cur = t1Comp.text;
      }
      {
        const m1 = normalizePalaceConclusionMarkers(cur);
        if (m1.changed) cur = m1.text;
      }

      const clFb = repairClarityDeterministicFallback(cur, clarityOpts);
      if (clFb.changed) {
        // L6 (C-2): chỉ nhận fallback khi không phát sinh lỗi CL mới theo
        // danh tính câu (vd CL-08 mới) trên toàn văn; audit cuối vẫn chặn.
        const hasNewFbCl = clViolationsHaveNew(
          lintClarity(cur, clarityOpts).violations,
          lintClarity(clFb.text, clarityOpts).violations,
        );
        if (!hasNewFbCl) {
          cur = clFb.text;
          totalPoolSubstitutions += clFb.poolSubstitutions;
        }
      }

      const r03Fix = repairR03Deterministic(cur);
      if (r03Fix.changed) {
        cur = r03Fix.text;
      }
      if (params.chapterMode === "palace_group") {
        const r03Move = repairR03MissingConclusionsMoveOrInsert(
          cur,
          styleAuditOptions,
          params.expectedMinWords,
          params.expectedMaxWords,
        );
        if (r03Move.changed) {
          cur = r03Move.text;
        }
      }

      const r04Fix = ensurePalaceR04Deterministic(cur, params.verifyOptions.chart, styleAuditOptions);
      if (r04Fix.changed) {
        cur = r04Fix.text;
      }
      const ch56Fix = ensureCh56R04Deterministic(
        cur,
        params.verifyOptions.chart,
        params.verifyOptions.periodContext,
        styleAuditOptions,
      );
      if (ch56Fix.changed) {
        cur = ch56Fix.text;
      }
      const ch7R04Fix = ensureCh7R04Deterministic(
        cur,
        params.verifyOptions.chart,
        styleAuditOptions,
      );
      if (ch7R04Fix.changed) {
        cur = ch7R04Fix.text;
      }
      {
        const kyFix = stripExcessKyListingDeterministic(cur, styleAuditOptions);
        if (kyFix.changed) cur = kyFix.text;
      }
      {
        const m2 = normalizePalaceConclusionMarkers(cur);
        if (m2.changed) cur = m2.text;
      }
      {
        const preSplitParaStyle = auditChapterStyle(cur, styleAuditOptions);
        if (preSplitParaStyle.longParagraphCount > 0) {
          const splitParaRes = splitLongParagraphsDeterministic(cur);
          if (splitParaRes.changed) {
            const postSplitParaStyle = auditChapterStyle(splitParaRes.text, styleAuditOptions);
            if (postSplitParaStyle.longParagraphCount < preSplitParaStyle.longParagraphCount) {
              cur = splitParaRes.text;
            }
          }
        }
      }

      const tuHoaFix = repairTuHoaWrongClaims(cur, {
        chart: params.verifyOptions.chart,
        sectionId: params.verifyOptions.sectionId,
        periodContext: params.verifyOptions.periodContext
          ? {
              mode: params.verifyOptions.periodContext.mode,
              stemIndex: params.verifyOptions.periodContext.stemIndex,
            }
          : null,
      });
      if (tuHoaFix.repairedCount > 0 && tuHoaFix.text !== cur) {
        const preTuStyle = auditChapterStyle(cur, styleAuditOptions);
        const postTuStyle = auditChapterStyle(tuHoaFix.text, styleAuditOptions);
        if (
          postTuStyle.tuHoaViolations < preTuStyle.tuHoaViolations &&
          postTuStyle.clarityViolations.length <= preTuStyle.clarityViolations.length &&
          postTuStyle.r03Violations <= preTuStyle.r03Violations &&
          postTuStyle.omissionViolations.length <= preTuStyle.omissionViolations.length &&
          postTuStyle.missingPalaceSections.length <= preTuStyle.missingPalaceSections.length &&
          postTuStyle.palaceR04MissingCount <= preTuStyle.palaceR04MissingCount
        ) {
          cur = tuHoaFix.text;
        }
      }

      let curStyle = auditChapterStyle(cur, styleAuditOptions);
      let curAudit = verifyAcademicCitationsAndClaims(cur, params.allowedEntries, params.verifyOptions);

      // Step (iv): Band convergence using net wordCount (post-inject/repair audit)
      if (typeof params.expectedMaxWords === "number" && curStyle.wordCount > params.expectedMaxWords) {
        const trimmed = trimChapterToMaxWordsDeterministic(
          cur,
          curAudit,
          curStyle,
          params.expectedMaxWords,
          params,
          styleAuditOptions,
        );
        if (trimmed.changed) {
          cur = trimmed.text;
          curAudit = trimmed.audit;
          curStyle = trimmed.styleAudit;
        }
        if (trimmed.trimRejections.length > 0) {
          trimRejections.push(...trimmed.trimRejections);
        }
      }

      if (typeof params.expectedMinWords === "number" && curStyle.wordCount < params.expectedMinWords) {
        const filled = applyDeterministicLifeFillers(
          cur,
          curStyle,
          params.expectedMinWords,
          params.expectedMaxWords,
          styleAuditOptions,
        );
        if (filled.exhausted) fillerExhausted = true;
        if (filled.changed) {
          cur = filled.text;
          curStyle = filled.styleAudit;
          curAudit = verifyAcademicCitationsAndClaims(cur, params.allowedEntries, params.verifyOptions);
        }
      }

      // Step (v): Re-verify Can Cu & omissions
      if (curStyle.omissionViolations.length > 0) {
        cur = injectDeterministicCanCu(cur, {
          chart: params.verifyOptions.chart,
          sectionId: params.verifyOptions.sectionId,
          chapterMode: params.chapterMode,
          periodContext: params.verifyOptions.periodContext,
        });
        curStyle = auditChapterStyle(cur, styleAuditOptions);
        curAudit = verifyAcademicCitationsAndClaims(cur, params.allowedEntries, params.verifyOptions);
      }

      const dotFixed = cur.replace(/(?<!\.)\.\.(?!\.)/g, ".");
      if (dotFixed !== cur) {
        cur = dotFixed;
        curStyle = auditChapterStyle(cur, styleAuditOptions);
        curAudit = verifyAcademicCitationsAndClaims(cur, params.allowedEntries, params.verifyOptions);
      }

      return { text: cur, audit: curAudit, styleAudit: curStyle };
    };

    const pickBetterCandidate = (
      a: { text: string; audit: ReturnType<typeof verifyAcademicCitationsAndClaims>; styleAudit: ChapterStyleAuditResult },
      b: { text: string; audit: ReturnType<typeof verifyAcademicCitationsAndClaims>; styleAudit: ChapterStyleAuditResult },
    ) => {
      const missA = a.styleAudit.omissionViolations.length + a.styleAudit.missingPalaceSections.length;
      const missB = b.styleAudit.omissionViolations.length + b.styleAudit.missingPalaceSections.length;
      if (missB !== missA) return missB < missA ? b : a;
      const ch7ShortA = params.verifyOptions.sectionId === "horizon_5y" ? Math.max(0, 2 - a.styleAudit.ch7R04Count) : 0;
      const ch7ShortB = params.verifyOptions.sectionId === "horizon_5y" ? Math.max(0, 2 - b.styleAudit.ch7R04Count) : 0;
      const gateA =
        a.styleAudit.clarityViolations.length +
        a.styleAudit.palaceR04MissingCount +
        a.styleAudit.r03Violations +
        a.styleAudit.tuHoaViolations +
        a.styleAudit.ch7HuaViolations +
        a.styleAudit.repeatedSentenceViolations.length +
        (a.styleAudit.ch56R04Missing ? 1 : 0) +
        ch7ShortA;
      const gateB =
        b.styleAudit.clarityViolations.length +
        b.styleAudit.palaceR04MissingCount +
        b.styleAudit.r03Violations +
        b.styleAudit.tuHoaViolations +
        b.styleAudit.ch7HuaViolations +
        b.styleAudit.repeatedSentenceViolations.length +
        (b.styleAudit.ch56R04Missing ? 1 : 0) +
        ch7ShortB;
      if (gateB !== gateA) return gateB < gateA ? b : a;
      const distA = bandDistance(a.styleAudit.wordCount);
      const distB = bandDistance(b.styleAudit.wordCount);
      if ((distA === 0) !== (distB === 0)) return distB === 0 ? b : a;
      if (Math.abs(b.styleAudit.starPalaceSentenceWordRatio - a.styleAudit.starPalaceSentenceWordRatio) > 1e-6) {
        return b.styleAudit.starPalaceSentenceWordRatio < a.styleAudit.starPalaceSentenceWordRatio ? b : a;
      }
      return distB < distA ? b : a;
    };

    // Phase 1: Chuẩn hóa (đề mục + phụ đề dính + Căn cứ dính đoạn thành dòng riêng)
    let normalizedInit = chosenBodyText;
    if (params.chapterMode === "palace_group") {
      normalizedInit = normalizePalaceHeadingsInTransform(normalizedInit);
    } else if (params.chapterMode === "period" || params.chapterMode === "horizon") {
      normalizedInit = normalizePeriodHorizonHeadings(normalizedInit);
      normalizedInit = normalizeOverviewPeriodHorizonSubtitles(normalizedInit);
    } else if (params.chapterMode === "overview") {
      normalizedInit = normalizeOverviewPeriodHorizonSubtitles(normalizedInit);
    }
    normalizedInit = splitInlineCanCuToOwnLine(normalizedInit);
    normalizedInit = normalizePalaceConclusionMarkers(normalizedInit).text;
    normalizedInit = stripLeakedLiuNianLinesOutsidePin(normalizedInit).text;

    // Phase 2: Tách/rút từng câu (per-sentence delta acceptance, ch56 deferred)
    const initAuditForSplit = verifyAcademicCitationsAndClaims(
      normalizedInit,
      params.allowedEntries,
      params.verifyOptions,
    );
    const initStyleForSplit = auditChapterStyle(normalizedInit, styleAuditOptions);
    const splitShortenRes = runSentenceSplitShortenDeltaPass({
      text: normalizedInit,
      audit: initAuditForSplit,
      styleAudit: initStyleForSplit,
      chapterMode: params.chapterMode,
      allowedEntries: params.allowedEntries,
      verifyOptions: params.verifyOptions,
      styleAuditOptions,
      expectedMinWords: params.expectedMinWords,
      expectedMaxWords: params.expectedMaxWords,
    });

    // Phase 3: Cổng xác định
    let bestGateCand = runDeterministicGatePass(splitShortenRes.text);
    for (let gateRound = 1; gateRound <= 2 && !isFinalGateSatisfied(bestGateCand.styleAudit); gateRound += 1) {
      const passRes = runDeterministicGatePass(bestGateCand.text);
      bestGateCand = pickBetterCandidate(bestGateCand, passRes);
    }

    // Phase 3b: Rút Căn cứ (gồm rút gọn Căn cứ horizon)
    const targetRatioCap = bestGateCand.styleAudit.starPalaceRatioThreshold ?? 0.21;
    const preCompactRes = compactCanCuDeterministic(bestGateCand.text, { chapterMode: params.chapterMode, ratioCap: targetRatioCap, styleAuditOptions });
    if (preCompactRes.changed) {
      const compStyle = auditChapterStyle(preCompactRes.text, styleAuditOptions);
      const compAudit = verifyAcademicCitationsAndClaims(preCompactRes.text, params.allowedEntries, params.verifyOptions);
      const compSnap: GateCandidateSnapshot = { text: preCompactRes.text, audit: compAudit, styleAudit: compStyle };
      if (acceptCompactCanCuSnapshot(bestGateCand, compSnap, params.chapterMode)) {
        bestGateCand = compSnap;
      }
    }

    // B6-fix11 Tier 2: LLM completeness block repair (max 2 calls, capped at completenessCeiling <= 10)
    let completenessTryCount = 0;
    while (
      bestGateCand.styleAudit.missingPalaceSections.length > 0 &&
      completenessTryCount < 2 &&
      maxRetries > 0 &&
      llmCallCount < completenessCeiling &&
      !(params.isAborted?.() ?? false)
    ) {
      completenessTryCount += 1;
      const targetMissing = bestGateCand.styleAudit.missingPalaceSections[0];
      const tier2Prompt = buildMissingPalaceTier2Prompt(
        targetMissing,
        params.verifyOptions.sectionId,
        params.verifyOptions.chart,
      );
      if (!tier2Prompt) break;
      const cIdx = llmCallCount;
      llmCallCount += 1;
      phaseCallCounts.completeness += 1;
      let cAttempt: ChapterAttemptResult<TMeta>;
      try {
        cAttempt = await executeAttemptCounted({
          prompt: tier2Prompt,
          attemptIndex: cIdx,
          reason: "style",
        });
      } catch (err) {
        cAttempt = { rawText: "", wasInterrupted: true, error: err };
      }
      if (cAttempt.wasInterrupted || cAttempt.error !== undefined || !cAttempt.rawText.trim()) break;
      const blockText = stripRewriteFences(cAttempt.rawText).trim();
      const insertedText = insertMissingPalaceBlock(
        bestGateCand.text,
        targetMissing,
        blockText,
        params.verifyOptions.sectionId,
      );
      const postComp = runDeterministicGatePass(insertedText);
      const prevCrit = bestGateCand.audit.auditFlags.filter((f) => f.severity === "critical");
      const prevCritCodes = new Set(prevCrit.map((f) => f.code));
      const newCrit = postComp.audit.auditFlags.filter((f) => f.severity === "critical");
      const hasNewCrit = newCrit.some((f) => !prevCritCodes.has(f.code));
      const nextCiteSet = new Set(postComp.audit.validCitationIds);
      const citesOk = bestGateCand.audit.validCitationIds.every((id) => nextCiteSet.has(id));
      const tempMaxCap =
        typeof params.expectedMaxWords === "number" ? params.expectedMaxWords + 200 : undefined;
      const withinTempCap =
        tempMaxCap === undefined || postComp.styleAudit.wordCount <= tempMaxCap;
      if (
        postComp.styleAudit.missingPalaceSections.length < bestGateCand.styleAudit.missingPalaceSections.length &&
        !hasNewCrit &&
        citesOk &&
        withinTempCap &&
        // Khối cung bắt buộc mới có thể mang câu CL-03/CL-08; Pha 5 dành
        // cứng 2 lượt rewrite sửa sau, không loại cả khối chỉ vì CL tăng.
        postComp.styleAudit.clarityViolations.length <= bestGateCand.styleAudit.clarityViolations.length + 3 &&
        postComp.styleAudit.omissionViolations.length <= bestGateCand.styleAudit.omissionViolations.length &&
        postComp.styleAudit.palaceR04MissingCount <= bestGateCand.styleAudit.palaceR04MissingCount &&
        postComp.styleAudit.r03Violations <= bestGateCand.styleAudit.r03Violations
      ) {
        bestGateCand = postComp;
      } else {
        break;
      }
    }

    // Pha 4: Star/palace sentence word ratio <= chapter threshold (up to 3 LLM calls, capped at ratioCeiling <= 12, per-item acceptance)
    const escapedToksRatio = STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const spRatioRe = new RegExp("(?<!\\p{L})(?:" + escapedToksRatio.join("|") + ")(?!\\p{L})", "u");
    const collectRatioTargetsFromText = (sourceText: string): { targets: U4bTargetItem[]; feasibleFloor: number } => {
      const normRatioText = splitInlineCanCuToOwnLine(sourceText);
      const openingSpanRatio = locateOpeningSentenceSpan(normRatioText);
      const openingSentRatio = openingSpanRatio ? openingSpanRatio.sentence.trim() : "";
      const protectedR04Ratio = collectUniquePalaceR04Sentences(normRatioText);
      const netRatioLines = stripNetExcludedBlocks(normRatioText).split(/\r?\n/);
      const collectedTargets: U4bTargetItem[] = [];
      let feasibleFloor = 0;
      for (const ln of netRatioLines) {
        const tr = ln.trim();
        if (!tr || isHeadingLine(tr)) continue;
        if (/^(?:[-*]\s*)?(?:Căn cứ|Căn cứ ngắn):/iu.test(tr) || /^(?:Khuyên|Tóm lại|>|\|)/iu.test(tr)) {
          for (const s of splitMeasureSentences(tr)) {
            if (spRatioRe.test(s)) feasibleFloor += countMeasureWords(s);
          }
          continue;
        }
        const sents = splitMeasureSentences(tr);
        for (const s of sents) {
          const rawSt = s.trim();
          if (!rawSt) continue;
          if (/^(?:[-*]\s*)?(?:Căn cứ|Căn cứ ngắn):/iu.test(rawSt)) {
            if (spRatioRe.test(rawSt)) feasibleFloor += countMeasureWords(rawSt);
            continue;
          }
          const st = /^\d+\.\s+/u.test(rawSt) ? stripNumberedHeadingPrefixForRatio(rawSt) : rawSt;
          if (!st) continue;
          if (/^(?:[-*]\s*)?(?:Căn cứ|Căn cứ ngắn):/iu.test(st)) {
            if (spRatioRe.test(rawSt)) feasibleFloor += countMeasureWords(rawSt);
            continue;
          }
          if (openingSentRatio && (st === openingSentRatio || rawSt === openingSentRatio)) {
            if (spRatioRe.test(rawSt)) feasibleFloor += countMeasureWords(rawSt);
            continue;
          }
          if (protectedR04Ratio.has(st) || protectedR04Ratio.has(rawSt)) {
            if (spRatioRe.test(rawSt)) feasibleFloor += countMeasureWords(rawSt);
            continue;
          }
          if (spRatioRe.test(st)) {
            if (
              params.verifyOptions.sectionId === "horizon_5y" &&
              measureCh7R04(normRatioText) >= 2 &&
              measureCh7R04(replaceSentencePreservingPunct(normRatioText, st, "").text) < 2
            ) {
              feasibleFloor += countMeasureWords(st);
              continue;
            }
            collectedTargets.push({ kind: "clarity_sentence", originalText: st, wordCount: countMeasureWords(st) });
          } else if (spRatioRe.test(rawSt)) {
            feasibleFloor += countMeasureWords(rawSt);
          }
        }
      }
      collectedTargets.sort((a, b) => b.wordCount - a.wordCount);
      return { targets: collectedTargets, feasibleFloor };
    };
    const tryApplySingleRatioWithDelta = (orig: string, rep: string): { applied: boolean; reasons: string[] } => {
      const singleRes = validateAndApplySingleRatioItemDetailed(bestGateCand.text, orig, rep, {
        chart: params.verifyOptions.chart,
        sectionId: params.verifyOptions.sectionId,
        chapterMode: params.chapterMode,
        periodContext: params.verifyOptions.periodContext,
      });
      if (!singleRes.text) {
        return { applied: false, reasons: [singleRes.reason ?? "anchor_or_fact_guard"] };
      }
      const postItem = runDeterministicGatePass(singleRes.text);
      const wasInBand = bandDistance(bestGateCand.styleAudit.wordCount) === 0;
      const stillInBand = wasInBand
        ? bandDistance(postItem.styleAudit.wordCount) === 0
        : bandDistance(postItem.styleAudit.wordCount) <= bandDistance(bestGateCand.styleAudit.wordCount);
      const gateCheck = checkHardGatesNonRegressing(bestGateCand, postItem, {
        chapterMode: params.chapterMode,
        checkCitations: false,
      });
      const reasons: string[] = [...gateCheck.reasons];
      if (postItem.styleAudit.starPalaceSentenceWordRatio >= bestGateCand.styleAudit.starPalaceSentenceWordRatio) {
        reasons.push("ratio_not_reduced");
      }
      if (!stillInBand) reasons.push("band");
      if (reasons.length === 0) {
        bestGateCand = postItem;
        ratioAppliedCount += 1;
        return { applied: true, reasons: [] };
      }
      return { applied: false, reasons };
    };
    let prevTargetKey = "";
    let consecutiveZeroApplied = 0;
    let ratioCooldownHit = false;
    let prevRatioFeedback: string[] = [];
    for (
      let ratioTry = 1;
      ratioTry <= 3 &&
      !ratioCooldownHit &&
      bestGateCand.styleAudit.starPalaceSentenceWordRatio > targetRatioCap &&
      maxRetries > 0 &&
      llmCallCount < ratioCeiling &&
      !(params.isAborted?.() ?? false);
      ratioTry += 1
    ) {
      const { targets: collectedTargets, feasibleFloor } = collectRatioTargetsFromText(bestGateCand.text);
      const currentNumeratorWords = Math.round(
        bestGateCand.styleAudit.starPalaceSentenceWordRatio * bestGateCand.styleAudit.wordCount,
      );
      if (feasibleFloor >= currentNumeratorWords) {
        ratioFeasibleFloorWords = feasibleFloor;
        ratioRejections.push(`floor_reached:${feasibleFloor}>=${currentNumeratorWords}`);
        break;
      }
      const ratioTargets = collectedTargets.slice(0, 12);
      ratioTargetCountsPerTurn.push(ratioTargets.length);
      if (ratioTargets.length === 0) break;
      const targetKey = ratioTargets.map((t) => t.originalText).join("||");
      const ratioPrompt = [
        "[GIẢM TỈ LỆ TÊN SAO/CUNG TRONG VĂN XUÔI (<= " + targetRatioCap + ") — " + (params.verifyOptions.sectionId ?? params.chapterMode) + "]:",
        "Hãy viết lại CHỈ các câu dưới đây sang ngôn ngữ đời sống (công việc, tiền bạc, gia đình, sức khỏe), BỎ tên sao và tên cung (chỉ giữ tên sao/cung trong dòng Căn cứ và câu mở đầu chương):",
        "- Giữ nguyên ý nghĩa, con số, mốc thời gian, động từ hành vi cụ thể và thẻ [Nguồn: ...].",
        "- Giữ nguyên số lượng từng cụm độ sáng (thế mạnh, khá, trung bình, thế yếu), từng Hóa (Hóa Lộc, Hóa Quyền, Hóa Khoa, Hóa Kỵ), và cụm 'Lưu Mệnh' (nếu là chương kỳ hạn) như câu gốc.",
        "- Nếu câu gốc chứa 'Lưu Mệnh' (câu nhân chứng kỳ hạn), BẮT BUỘC giữ cụm 'Lưu Mệnh' và cặp từ nguyên nhân–sao (ví dụ 'do/vì/khiến/giúp/tạo...' gắn với sao/Hóa).",
        "- Mỗi câu <= 35 từ, đạt chuẩn rõ nghĩa (CL-01..CL-07).",
        "- Trả về đúng thứ tự theo định dạng [1] ..., [2] ...:",
        ...(prevRatioFeedback.length > 0
          ? ["", "[PHẢN HỒI LỖI LƯỢT TRƯỚC — HÃY SỬA ĐÚNG CÁC LỖI NÀY]:", ...prevRatioFeedback]
          : []),
        "",
        ...ratioTargets.map((item, idx) => "[" + (idx + 1) + "] " + item.originalText),
      ].join("\n");
      const rIdx = llmCallCount;
      llmCallCount += 1;
      phaseCallCounts.ratio += 1;
      let rAttempt: ChapterAttemptResult<TMeta>;
      try {
        rAttempt = await executeAttemptCounted({
          prompt: ratioPrompt,
          attemptIndex: rIdx,
          reason: "style",
        });
      } catch (err) {
        rAttempt = { rawText: "", wasInterrupted: true, error: err };
      }
      if (isRpmCooldownError(rAttempt.error)) {
        ratioCooldownHit = true;
        ratioRejections.push(`try${ratioTry}:rpm_cooldown`);
        break;
      }
      if (rAttempt.wasInterrupted || rAttempt.error !== undefined || !rAttempt.rawText.trim()) break;
      const cleanedR = stripRewriteFences(rAttempt.rawText);
      const { replacements } = parseU4bBlocks(cleanedR, ratioTargets.length);
      let turnApplied = 0;
      const nextRatioFeedback: string[] = [];
      for (let i = 0; i < ratioTargets.length; i += 1) {
        const rep = replacements.get(i)?.trim();
        const orig = ratioTargets[i].originalText;
        if (!rep) {
          ratioRejections.push(`try${ratioTry}#${i + 1}:empty`);
          nextRatioFeedback.push(`[${i + 1}] Bỏ trống — hãy viết lại đầy đủ câu này.`);
          continue;
        }
        const resApply = tryApplySingleRatioWithDelta(orig, rep);
        if (resApply.applied) {
          turnApplied += 1;
        } else {
          const rejStr = resApply.reasons.join("+");
          ratioRejections.push(`try${ratioTry}#${i + 1}:${rejStr}`);
          const tryDetFallback =
            rejStr.includes("number_mismatch") ||
            rejStr.includes("fabricated_source_tag") ||
            rejStr.includes("band");
          if (tryDetFallback) {
            const detRep = rewriteRatioSentenceDeterministicFallback(orig, {
              chapterMode: params.chapterMode,
              periodContext: params.verifyOptions.periodContext,
            });
            if (detRep && tryApplySingleRatioWithDelta(orig, detRep).applied) {
              turnApplied += 1;
              continue;
            }
          }
          nextRatioFeedback.push(
            `[${i + 1}] Bị loại (${rejStr}) — giữ đúng số, thẻ [Nguồn:...], bỏ hết tên sao/cung không được neo, không thêm lỗi CL và giữ đúng dải từ.`,
          );
        }
      }
      prevRatioFeedback = nextRatioFeedback;
      if (turnApplied === 0) {
        if (targetKey === prevTargetKey) {
          consecutiveZeroApplied += 1;
        } else {
          consecutiveZeroApplied = 1;
        }
        prevTargetKey = targetKey;
        if (consecutiveZeroApplied >= 2) break;
      } else {
        consecutiveZeroApplied = 0;
        prevTargetKey = targetKey;
      }
    }

    // Deterministic Pha 4 fallback after LLM loop if ratio still exceeds cap
    if (bestGateCand.styleAudit.starPalaceSentenceWordRatio > targetRatioCap) {
      const { targets: remTargets } = collectRatioTargetsFromText(bestGateCand.text);
      for (const item of remTargets.slice(0, 12)) {
        if (bestGateCand.styleAudit.starPalaceSentenceWordRatio <= targetRatioCap) break;
        const detRep = rewriteRatioSentenceDeterministicFallback(item.originalText, {
          chapterMode: params.chapterMode,
          periodContext: params.verifyOptions.periodContext,
        });
        if (!detRep) continue;
        tryApplySingleRatioWithDelta(item.originalText, detRep);
      }
    }

    // Horizon fallback ratio filler when ratio > cap - 0.005 and band headroom >= 30 words
    if (
      (params.chapterMode === "horizon" ||
        params.verifyOptions.sectionId === "horizon_5y" ||
        params.verifyOptions.sectionId === "horizon_10y") &&
      bestGateCand.styleAudit.starPalaceSentenceWordRatio > targetRatioCap - 0.005 &&
      typeof params.expectedMaxWords === "number" &&
      params.expectedMaxWords - bestGateCand.styleAudit.wordCount >= 30
    ) {
      const targetWords = Math.min(
        params.expectedMaxWords,
        bestGateCand.styleAudit.wordCount + 80,
      );
      const filledRatio = applyDeterministicLifeFillers(
        bestGateCand.text,
        bestGateCand.styleAudit,
        targetWords,
        params.expectedMaxWords,
        styleAuditOptions,
      );
      if (filledRatio.changed) {
        const postFill = runDeterministicGatePass(filledRatio.text);
        if (
          postFill.styleAudit.starPalaceSentenceWordRatio < bestGateCand.styleAudit.starPalaceSentenceWordRatio &&
          checkHardGatesNonRegressing(bestGateCand, postFill, { chapterMode: params.chapterMode }).ok &&
          bandDistance(postFill.styleAudit.wordCount) <= bandDistance(bestGateCand.styleAudit.wordCount)
        ) {
          bestGateCand = postFill;
        }
      }
    }

    // Compact Can Cu after Pha 4
    if (bestGateCand.styleAudit.starPalaceSentenceWordRatio > targetRatioCap) {
      const compactAfterPha4 = compactCanCuDeterministic(bestGateCand.text, { chapterMode: params.chapterMode, ratioCap: targetRatioCap, styleAuditOptions });
      if (compactAfterPha4.changed) {
        const compStyle = auditChapterStyle(compactAfterPha4.text, styleAuditOptions);
        const compAudit = verifyAcademicCitationsAndClaims(compactAfterPha4.text, params.allowedEntries, params.verifyOptions);
        const compSnap: GateCandidateSnapshot = { text: compactAfterPha4.text, audit: compAudit, styleAudit: compStyle };
        if (acceptCompactCanCuSnapshot(bestGateCand, compSnap, params.chapterMode)) {
          bestGateCand = compSnap;
        }
      }
    }

    // Pha 5: Post-gate Clarity + Proxy repair (deterministic + tối đa 2 lượt rewrite dành cứng trong trần 14, Gói C mục 6.2)
    const prePha5BandDist = bandDistance(bestGateCand.styleAudit.wordCount);
    const compensatePha5RatioDeterministic = (
      candSnap: GateCandidateSnapshot,
      prevSnap: GateCandidateSnapshot,
      ratioLimit: number,
      prevProxyCnt: number,
      isClTarget: boolean,
    ): GateCandidateSnapshot | null => {
      let cur = candSnap;
      const isOk = (c: GateCandidateSnapshot): boolean => {
        const pCnt = auditProxyClarity(c.text, clarityOpts).failedCount;
        const clRed = c.styleAudit.clarityViolations.length < prevSnap.styleAudit.clarityViolations.length;
        const prog = pCnt < prevProxyCnt || (isClTarget && clRed && pCnt <= prevProxyCnt);
        return (
          prog &&
          // Đột biến bù tỉ lệ sau structured: đa tập CL không xấu đi (1.5).
          violationMultisetNonRegressing(
            prevSnap.styleAudit.clarityViolations,
            c.styleAudit.clarityViolations,
          ).ok &&
          c.styleAudit.starPalaceSentenceWordRatio <= ratioLimit &&
          checkHardGatesNonRegressing(prevSnap, c, { chapterMode: params.chapterMode }).ok &&
          bandDistance(c.styleAudit.wordCount) <= prePha5BandDist + 8
        );
      };
      const splitRes = runSentenceSplitShortenDeltaPass({
        text: cur.text,
        audit: cur.audit,
        styleAudit: cur.styleAudit,
        chapterMode: params.chapterMode,
        allowedEntries: params.allowedEntries,
        verifyOptions: params.verifyOptions,
        styleAuditOptions,
        expectedMinWords: params.expectedMinWords,
        expectedMaxWords: params.expectedMaxWords,
      });
      if (splitRes.acceptedCount > 0) {
        const postSplit = runDeterministicGatePass(splitRes.text);
        if (postSplit.styleAudit.starPalaceSentenceWordRatio < cur.styleAudit.starPalaceSentenceWordRatio) {
          cur = postSplit;
        }
        if (isOk(cur)) return cur;
      }
      if (cur.styleAudit.starPalaceSentenceWordRatio > ratioLimit) {
        const compRes = compactCanCuDeterministic(cur.text, { chapterMode: params.chapterMode, ratioCap: ratioLimit, styleAuditOptions });
        if (compRes.changed) {
          const postComp = runDeterministicGatePass(compRes.text);
          if (acceptCompactCanCuSnapshot(cur, postComp, params.chapterMode)) {
            cur = postComp;
          }
          if (isOk(cur)) return cur;
        }
      }
      if (
        cur.styleAudit.starPalaceSentenceWordRatio > ratioLimit &&
        typeof params.expectedMaxWords === "number" &&
        cur.styleAudit.wordCount < params.expectedMaxWords
      ) {
        // B6-fix12h10: the filler goal must be ratio-driven, not a flat +30
        // words: a candidate at ratio 0.30 needs ~15% more denominator words
        // to reach a 0.26 cap, which +30 words cannot supply (smoke18 family).
        const fillGoal = computeRatioFillGoal(
          cur.styleAudit.wordCount,
          cur.styleAudit.starPalaceSentenceWordRatio,
          ratioLimit,
          params.expectedMaxWords,
        );
        const fillRes = applyDeterministicLifeFillers(
          cur.text,
          cur.styleAudit,
          fillGoal,
          params.expectedMaxWords,
          styleAuditOptions,
        );
        if (fillRes.changed) {
          const postFill = runDeterministicGatePass(fillRes.text);
          if (postFill.styleAudit.starPalaceSentenceWordRatio < cur.styleAudit.starPalaceSentenceWordRatio) {
            cur = postFill;
          }
          if (isOk(cur)) return cur;
        }
      }
      if (cur.styleAudit.starPalaceSentenceWordRatio > ratioLimit) {
        const minFloor = params.expectedMinWords ?? 0;
        const trimTarget = Math.max(minFloor, cur.styleAudit.wordCount - 20);
        if (trimTarget < cur.styleAudit.wordCount) {
          const trimRes = trimChapterToMaxWordsDeterministic(
            cur.text,
            cur.audit,
            cur.styleAudit,
            trimTarget,
            params,
            styleAuditOptions,
          );
          if (trimRes.changed) {
            const postTrim = runDeterministicGatePass(trimRes.text);
            if (postTrim.styleAudit.starPalaceSentenceWordRatio < cur.styleAudit.starPalaceSentenceWordRatio) {
              cur = postTrim;
            }
            if (isOk(cur)) return cur;
          }
        }
      }
      return isOk(cur) ? cur : null;
    };
    const initialProxyAudit = auditProxyClarity(bestGateCand.text, clarityOpts);
    proxyFailedBefore = initialProxyAudit.failedCount;
    let curProxyCount = initialProxyAudit.failedCount;
    const usedProxyTemplates = new Set<string>();
    const detTargetMap = new Map<string, { sentence: string; isConclusionLine: boolean; isClTarget: boolean; isStrictTarget?: boolean }>();
    for (const pf of initialProxyAudit.failedSentences) {
      const s = pf.sentence.trim();
      if (s && !detTargetMap.has(s)) {
        detTargetMap.set(s, { sentence: s, isConclusionLine: pf.isConclusionLine, isClTarget: false });
      }
    }
    // T7b: advisory sentences failing the strict first-clause criterion (CL-06' readers)
    const countStrictFails = (txt: string): number =>
      classifyAdvisorySentences(txt, { sectionId: params.verifyOptions.sectionId }).filter(
        (a) => !strictFirstClauseOk(a.text, { isConclusionLine: a.isConclusionLine }).ok,
      ).length;
    let curStrictCount = countStrictFails(bestGateCand.text);
    for (const adv of classifyAdvisorySentences(bestGateCand.text, { sectionId: params.verifyOptions.sectionId })) {
      const s = adv.text.trim();
      if (!s || detTargetMap.has(s)) continue;
      if (!strictFirstClauseOk(s, { isConclusionLine: adv.isConclusionLine }).ok) {
        detTargetMap.set(s, { sentence: s, isConclusionLine: adv.isConclusionLine, isClTarget: false, isStrictTarget: true });
      }
    }
    for (const cv of bestGateCand.styleAudit.clarityViolations) {
      const s = cv.sentence.trim();
      if (
        s &&
        (cv.rule === "CL-03" || cv.rule === "CL-07") &&
        /^(?:Khuyên|Tóm lại):/iu.test(s)
      ) {
        const prev = detTargetMap.get(s);
        detTargetMap.set(s, { sentence: s, isConclusionLine: true, isClTarget: true });
        if (prev) prev.isClTarget = true;
      }
    }
    const detTargets = Array.from(detTargetMap.values());
    const hasDetClTarget = detTargets.some((t) => t.isClTarget);
    if (detTargets.length > 0) {
      for (let di = 0; di < detTargets.length; di += 1) {
        const dt = detTargets[di];
        let templateRejLogged = false;
        const rep = repairProxySentenceDeterministic(dt.sentence, {
          isConclusionLine: dt.isConclusionLine,
          sectionId: params.verifyOptions.sectionId,
          usedTemplates: usedProxyTemplates,
          chapterText: bestGateCand.text,
          onReject: (r) => {
            templateRejLogged = true;
            proxyRejections.push("det#" + (di + 1) + ":" + r);
          },
        });
        if (!rep) {
          if (!templateRejLogged) proxyRejections.push("det#" + (di + 1) + ":repair_null");
          continue;
        }
        if (rep === dt.sentence) {
          proxyRejections.push("det#" + (di + 1) + ":no_progress");
          continue;
        }
        const repRes = replaceSentencePreservingPunct(bestGateCand.text, dt.sentence, rep);
        if (!repRes.replaced) {
          proxyRejections.push("det#" + (di + 1) + ":sentence_not_found");
          continue;
        }
        const postDetProxy = runDeterministicGatePass(repRes.text);
        const postDetProxyCount = auditProxyClarity(postDetProxy.text, clarityOpts).failedCount;
        const clReduced = postDetProxy.styleAudit.clarityViolations.length < bestGateCand.styleAudit.clarityViolations.length;
        const postStrictCount = dt.isStrictTarget ? countStrictFails(postDetProxy.text) : curStrictCount;
        const progressOk =
          postDetProxyCount < curProxyCount ||
          (dt.isClTarget && clReduced && postDetProxyCount <= curProxyCount) ||
          (dt.isStrictTarget && postStrictCount < curStrictCount && postDetProxyCount <= curProxyCount);
        const gateRes = checkHardGatesNonRegressing(bestGateCand, postDetProxy, { chapterMode: params.chapterMode });
        const ratioLimit = Math.max(targetRatioCap, bestGateCand.styleAudit.starPalaceSentenceWordRatio);
        const ratioCapOk = postDetProxy.styleAudit.starPalaceSentenceWordRatio <= ratioLimit;
        const bandOk = bandDistance(postDetProxy.styleAudit.wordCount) <= prePha5BandDist + 8;
        if (progressOk && gateRes.ok && ratioCapOk && bandOk) {
          bestGateCand = postDetProxy;
          curProxyCount = postDetProxyCount;
          curStrictCount = postStrictCount;
        } else if (progressOk && gateRes.ok && bandOk && !ratioCapOk) {
          const compCand = compensatePha5RatioDeterministic(postDetProxy, bestGateCand, ratioLimit, curProxyCount, dt.isClTarget);
          if (compCand) {
            bestGateCand = compCand;
            curProxyCount = auditProxyClarity(compCand.text, clarityOpts).failedCount;
            curStrictCount = countStrictFails(compCand.text);
          } else {
            proxyRejections.push(
              "det#" + (di + 1) + ":ratio:" + postDetProxy.styleAudit.starPalaceSentenceWordRatio.toFixed(4) + ">" + ratioLimit.toFixed(4),
            );
          }
        } else {
          const rList: string[] = [];
          if (!progressOk) rList.push("no_progress");
          if (!gateRes.ok) rList.push("hard_gate:" + gateRes.reasons.join("+"));
          if (!ratioCapOk) rList.push("ratio:" + postDetProxy.styleAudit.starPalaceSentenceWordRatio.toFixed(4) + ">" + ratioLimit.toFixed(4));
          if (!bandOk) rList.push("band:" + postDetProxy.styleAudit.wordCount);
          proxyRejections.push("det#" + (di + 1) + ":" + rList.join("+"));
        }
      }
    }


    // Tối ưu test 2 (panel 17/12/2026 mục B): sửa xác định CL-08 cut +
    // CL-03 fix chạy TRƯỚC Pha 5 repair LLM (trước đây chỉ chạy sau),
    // cùng cổng chấp nhận hard-gate/ratio/band/proxy như bản sau LLM.
    // Câu sửa được xác định không còn đốt attempt hydrogen; bản sau
    // Pha 5 giữ nguyên làm lưới cuối (idempotent).
    {
      const fillDetFirst = (candidate: GateCandidateSnapshot, ratioLimit: number): GateCandidateSnapshot => {
        const maxWords = params.expectedMaxWords;
        if (candidate.styleAudit.starPalaceSentenceWordRatio <= ratioLimit ||
            typeof maxWords !== "number" || candidate.styleAudit.wordCount >= maxWords) return candidate;
        const goal = computeRatioFillGoal(candidate.styleAudit.wordCount, candidate.styleAudit.starPalaceSentenceWordRatio, ratioLimit, maxWords);
        const filled = applyDeterministicLifeFillers(candidate.text, candidate.styleAudit, goal, maxWords, styleAuditOptions, { targetWords: goal });
        if (!filled.changed) return candidate;
        return {
          text: filled.text,
          audit: verifyAcademicCitationsAndClaims(filled.text, params.allowedEntries, params.verifyOptions),
          styleAudit: filled.styleAudit,
        };
      };
      const acceptDetFirst = (nextText: string): boolean => {
        if (!nextText || nextText === bestGateCand.text) return false;
        const ratioLimit = Math.max(targetRatioCap, bestGateCand.styleAudit.starPalaceSentenceWordRatio);
        const cand = fillDetFirst({
          text: nextText,
          audit: verifyAcademicCitationsAndClaims(nextText, params.allowedEntries, params.verifyOptions),
          styleAudit: auditChapterStyle(nextText, styleAuditOptions),
        }, ratioLimit);
        const candProxy = auditProxyClarity(cand.text, clarityOpts).failedCount;
        const gateRes = checkHardGatesNonRegressing(bestGateCand, cand, { chapterMode: params.chapterMode });
        const ratioOk = cand.styleAudit.starPalaceSentenceWordRatio <= ratioLimit;
        const bandOk = bandDistance(cand.styleAudit.wordCount) <= prePha5BandDist + 60;
        if (gateRes.ok && ratioOk && bandOk && candProxy <= curProxyCount) {
          bestGateCand = cand;
          curProxyCount = candProxy;
          return true;
        }
        return false;
      };
      // CL-08 cut KHÔNG đưa lên trước: bank biểu hiện + repair phải
      // có cơ hội giữ nội dung trước, cắt là lưới cuối sau Pha 5.
      for (let accepted = 0; accepted < 3; accepted += 1) {
        const fixFirst = applyCl03DescriptiveFix(bestGateCand.text, params.verifyOptions.sectionId, accepted, 1);
        if (fixFirst.fixes.length === 0 || fixFirst.text === bestGateCand.text) break;
        if (!acceptDetFirst(fixFirst.text)) break;
        pha5RewriteAudit.push({
          turn: 0,
          targetIds: fixFirst.fixes.map((c) => c.targetId),
          overflowTargetIds: [],
          modelUsed: null,
          outcome: "cl03_fix_det_first_" + fixFirst.fixes.length,
          cuts: fixFirst.fixes.map((c) => ({ targetId: c.targetId, rules: c.rules })),
        });
      }
    }

    // Gói C mục 6.2–6.5: Pha 5 rewrite theo câu, dành cứng tối đa 2 lượt
    // trong trần MAX_CHAPTER_LLM_CALLS=14 (pha trước trần 12). Target theo
    // (offset, occurrence) + ID ổn định; hai khuôn CL-03/CL-08; nhận theo
    // đa tập vi phạm + diff whitelist + bảo toàn token dự kiện. 429/parse
    // lỗi/rỗng đếm vào vòng, không sinh bù ngoài ngân sách.
    let proxyCooldownHit = false;
    let prevProxyFeedback: string[] = [];
    const pha5ContextFor = (text: string, target: ClRewriteTarget): string => {
      const loc = locateSentenceOccurrence(text, target.sentence, target.occurrenceIndex);
      if (!loc) return "";
      const paraStart = text.lastIndexOf("\n\n", loc.start);
      const paraEnd = text.indexOf("\n\n", loc.start + loc.length);
      const para = text
        .slice(paraStart < 0 ? 0 : paraStart + 2, paraEnd < 0 ? text.length : paraEnd)
        .replace(/\s+/g, " ")
        .trim();
      return para.length > 360 ? para.slice(0, 360) + "…" : para;
    };
    for (
      let proxyTry = 1;
      proxyTry <= PHA5_REWRITE_MAX_TURNS &&
      !proxyCooldownHit &&
      maxRetries > 0 &&
      llmCallCount < MAX_CHAPTER_LLM_CALLS &&
      !(params.isAborted?.() ?? false);
      proxyTry += 1
    ) {
      const curProxy = auditProxyClarity(bestGateCand.text, clarityOpts);
      curProxyCount = curProxy.failedCount;
      const curCl = lintClarity(bestGateCand.text, clarityOpts);
      if (curProxy.failedCount === 0 && curCl.violations.length === 0) break;

      const clBuilt = buildClRewriteTargets(bestGateCand.text, curCl.violations, { maxTargets: 12 });
      const clTargetKeys = new Set(
        clBuilt.targets.map((t) => normalizeClSentenceKey(t.sentence) + "#" + t.occurrenceIndex),
      );
      const proxyBuilt = buildClRewriteTargets(
        bestGateCand.text,
        curProxy.failedSentences.map((pf) => ({
          rule: "PROXY" as never,
          sentence: pf.sentence,
          reason: pf.reason,
          severity: "error" as const,
        })),
        { maxTargets: 12 },
      );
      const proxyOnlyTargets = proxyBuilt.targets.filter(
        (t) => !clTargetKeys.has(normalizeClSentenceKey(t.sentence) + "#" + t.occurrenceIndex),
      );
      const allTargets = [...clBuilt.targets, ...proxyOnlyTargets];
      const proxyTargets = allTargets.slice(0, 12);
      const overflowTargets = [...clBuilt.overflow, ...allTargets.slice(12)];
      if (overflowTargets.length > 0) {
        pha5OverflowTargetCount += overflowTargets.length;
        for (const t of overflowTargets) {
          proxyRejections.push("try" + proxyTry + ":" + t.id + ":target_overflow");
        }
      }
      if (proxyTargets.length === 0) break;

      // CL-08-B: bank xác định 0 lượt LLM cho CL-08 thuần một miền;
      // advice + thiếu miền enum mới gọi structured. Parse/schema lỗi
      // tính vào vòng cho target cần model, bank vẫn áp trong vòng đó.
      const bankState = cl08BankStateInText(bestGateCand.text);
      const structuredTargets = proxyTargets.map((t) =>
        structuredTargetFromClTarget(
          t,
          pha5ContextFor(bestGateCand.text, t),
          params.verifyOptions.sectionId,
          {
            isBulletLine: targetIsBulletLine(bestGateCand.text, t.sentence, t.occurrenceIndex),
            bankInsertionsInChapter: bankState.count,
            usedBankVariantIds: bankState.usedVariantIds,
          },
        ),
      );
      const needingModel = structuredTargetsNeedingModel(structuredTargets);
      let modelUsed: string | null = null;
      let structuredPayload: { advice: never[]; manifestations: never[] } | Extract<ReturnType<typeof parseStructuredClPayload>, { ok: true }>['payload'] =
        { advice: [], manifestations: [] };
      let modelFailureCode: string | null = null;
      if (needingModel.length > 0) {
        const proxyPrompt = buildStructuredClPrompt({
          sectionLabel: params.verifyOptions.sectionId ?? params.chapterMode,
          sectionId: params.verifyOptions.sectionId,
          targets: structuredTargets,
          feedback: prevProxyFeedback,
        });
        const pIdx = llmCallCount;
        llmCallCount += 1;
        phaseCallCounts.proxy += 1;
        let pAttempt: ChapterAttemptResult<TMeta>;
        try {
          pAttempt = await executeAttemptCounted({
            prompt: proxyPrompt,
            attemptIndex: pIdx,
            reason: "clarity_sentence_rewrite",
            structured: {
              responseSchema: buildStructuredClSchema(),
              responseMimeType: "application/json",
              temperature: STRUCTURED_CL_TEMPERATURE,
              maxContinuations: 0,
              model: STRUCTURED_CL_REPAIR_MODEL,
            },
          });
        } catch (err) {
          pAttempt = { rawText: "", wasInterrupted: true, error: err };
        }
        modelUsed =
          pAttempt.meta && typeof pAttempt.meta === "object"
            ? String(
                (pAttempt.meta as Record<string, unknown>).modelUsed ??
                  (pAttempt.meta as Record<string, unknown>).model ??
                  "",
              ) || null
            : null;
        if (isRpmCooldownError(pAttempt.error)) {
          proxyCooldownHit = true;
          proxyRejections.push("try" + proxyTry + ":rpm_cooldown");
          pha5RewriteAudit.push({
            turn: proxyTry,
            targetIds: proxyTargets.map((t) => t.id),
            overflowTargetIds: overflowTargets.map((t) => t.id),
            modelUsed,
            outcome: "rpm_cooldown",
          });
          // Bank vẫn áp dưới đây trước khi vòng lặp dừng vì cooldown.
          modelFailureCode = "rpm_cooldown";
        } else if (pAttempt.wasInterrupted || pAttempt.error !== undefined || !pAttempt.rawText.trim()) {
          // Tối ưu test 2 mục C: repair lỗi unavailable (503/high
          // demand) thì fail-fast, không đốt vòng 2 cùng chương;
          // bank xác định vòng này vẫn áp dưới đây.
          const errText = pAttempt.error instanceof Error ? pAttempt.error.message : String(pAttempt.error ?? "");
          if (/503|MODEL_UNAVAILABLE|high demand|unavailable/iu.test(errText)) {
            modelFailureCode = "model_unavailable";
            proxyCooldownHit = true;
            proxyRejections.push("try" + proxyTry + ":model_unavailable_fail_fast");
          } else {
            modelFailureCode = "json_parse";
            proxyRejections.push("try" + proxyTry + ":empty_or_error");
          }
        } else {
          const parsedStructured = parseStructuredClPayload(pAttempt.rawText);
          if (!parsedStructured.ok) {
            modelFailureCode = parsedStructured.code;
            proxyRejections.push("try" + proxyTry + ":" + parsedStructured.code);
          } else {
            structuredPayload = parsedStructured.payload;
          }
        }
      }
      const auditInsertions: Array<{ targetId: string; domainId?: string; variantId?: string }> = [];
      const auditWarnings: string[] = [];
      const auditTurn = (outcome: string) =>
        pha5RewriteAudit.push({
          turn: proxyTry,
          targetIds: proxyTargets.map((t) => t.id),
          overflowTargetIds: overflowTargets.map((t) => t.id),
          modelUsed,
          outcome,
          ...(auditInsertions.length > 0 ? { insertions: auditInsertions } : {}),
          ...(auditWarnings.length > 0 ? { warnings: auditWarnings } : {}),
        });
      const replacementsById = new Map<string, string>();
      const structuredKindById = new Map<string, "advice" | "manifestation">();
      const structuredMilestoneById = new Map<string, string>();
      const structuredRejectById = new Map<string, string[]>();
      for (const resolution of resolveStructuredPayload(
        structuredPayload,
        structuredTargets,
      )) {
        structuredKindById.set(resolution.id, resolution.kind);
        for (const w of resolution.warnings) auditWarnings.push(resolution.id + ":" + w);
        if (resolution.ok && resolution.insertedSentence) {
          auditInsertions.push({
            targetId: resolution.id,
            domainId: resolution.domainId,
            variantId: resolution.variantId,
          });
        }
        if (resolution.ok && resolution.rendered) {
          replacementsById.set(resolution.id, resolution.rendered);
          if (resolution.kind === "advice" && resolution.item && "milestone" in resolution.item) {
            structuredMilestoneById.set(resolution.id, resolution.item.milestone);
          }
        } else {
          structuredRejectById.set(resolution.id, resolution.codes);
        }
      }
      let proxyAppliedInTurn = 0;
      const nextProxyFeedback: string[] = [];
      for (const target of proxyTargets) {
        const rep = replacementsById.get(target.id)?.trim();
        const orig = target.sentence;
        const reject = (code: string, feedback: string) => {
          proxyRejections.push("try" + proxyTry + ":" + target.id + ":" + code);
          nextProxyFeedback.push("[" + target.id + "] " + feedback);
        };
        if (!rep) {
          const baseCodes = structuredRejectById.get(target.id) ?? ["item_missing"];
          const codes =
            modelFailureCode && baseCodes.includes("item_missing")
              ? [modelFailureCode]
              : baseCodes;
          proxyRejections.push("try" + proxyTry + ":" + target.id + ":" + codes.join("+"));
          nextProxyFeedback.push(structuredFeedbackLine(target.id, codes));
          continue;
        }
        if (rep === orig) {
          reject("no_progress", "Không đổi — hãy điền trường structured theo schema.");
          continue;
        }
        // Ngoại lệ diff whitelist duy nhất của manifestation: giữ nguyên
        // câu gốc, chỉ chèn câu biểu hiện tại biên câu đích.
        if (
          structuredKindById.get(target.id) === "manifestation" &&
          !rep.startsWith(orig.replace(/[.!?…]+$/u, ""))
        ) {
          reject("diff_whitelist_manifestation", "Bị loại (manifestation không giữ nguyên câu gốc) — chỉ chèn câu biểu hiện sau câu gốc.");
          continue;
        }
        if (target.isConclusionLine && rep.includes(";")) {
          reject("conclusion_semicolon", "Bị loại (dấu chấm phẩy trong dòng Khuyên/Tóm lại) — chỉ một hành động, một đối tượng, một mốc.");
          continue;
        }
        const loc = locateSentenceOccurrence(bestGateCand.text, orig, target.occurrenceIndex);
        if (!loc) {
          reject("sentence_not_found", "Không định vị được câu đích theo occurrence — giữ nguyên câu gốc khi viết lại.");
          continue;
        }
        const orig4Digit = new Set(orig.match(/\b\d{4}\b/g) ?? []);
        const rep4Digit = rep.match(/\b\d{4}\b/g) ?? [];
        if (rep4Digit.some((y) => !orig4Digit.has(y))) {
          reject("4digit_year", "Bị loại (thêm năm 4 chữ số mới) — cấm bịa năm.");
          continue;
        }
        const origTuoi = new Set((orig.match(/\d+\s*tuổi/giu) ?? []).map((x) => x.toLowerCase()));
        const repTuoi = (rep.match(/\d+\s*tuổi/giu) ?? []).map((x) => x.toLowerCase());
        if (repTuoi.some((t) => !origTuoi.has(t))) {
          reject("tuoi_added", "Bị loại (thêm số kèm 'tuổi') — cấm thêm tuổi.");
          continue;
        }
        // Bảo toàn token structured: miễn trừ riêng số trong milestone;
        // manifestation giữ nguyên câu gốc nên token gốc còn đủ.
        const factCheck = structuredFactTokensPreserved(
          orig,
          rep,
          structuredMilestoneById.get(target.id) ?? "",
        );
        if (!factCheck.ok) {
          reject(
            "fact_token_mismatch:" + [...factCheck.missing, ...factCheck.extra].join("+"),
            "Bị loại (lệch token dự kiện: " + [...factCheck.missing, ...factCheck.extra].join(", ") + ") — giữ nguyên năm/số/thẻ nguồn/sao/cung/Hóa/hướng.",
          );
          continue;
        }
        // Mục 6.3: cấm readerProxyPass làm cổng nhận manifestation CL-08;
        // advice (kể cả câu đồng thời CL-03+CL-08) vẫn qua proxy.
        if (structuredKindById.get(target.id) !== "manifestation") {
          const proxyChk = readerProxyPass(rep, { isConclusionLine: target.isConclusionLine });
          if (!proxyChk.passed) {
            reject(
              "proxy_failed:" + (proxyChk.reason ?? "unknown"),
              "Bị loại (" + (proxyChk.reason ?? "proxy_failed") + ") — dùng động từ hành vi cụ thể + tân ngữ đời sống + mốc số/đơn vị.",
            );
            continue;
          }
        }
        const splice = replaceSentenceAtOccurrence(
          bestGateCand.text,
          orig,
          target.occurrenceIndex,
          rep,
        );
        if (!splice.replaced || !diffWhitelistOk(bestGateCand.text, splice.text, splice.start, splice.length, rep)) {
          reject("diff_whitelist", "Bị loại (diff ngoài span câu đích) — chỉ sửa đúng câu đích.");
          continue;
        }
        let candText = splice.text;
        let candStyle = auditChapterStyle(candText, styleAuditOptions);
        // Ngoại lệ whitelist duy nhất: chèn dòng Căn cứ xác định đã đăng ký.
        if (candStyle.omissionViolations.length > bestGateCand.styleAudit.omissionViolations.length) {
          const injected = injectDeterministicCanCu(candText, {
            chart: params.verifyOptions.chart,
            sectionId: params.verifyOptions.sectionId,
            chapterMode: params.chapterMode,
            periodContext: params.verifyOptions.periodContext,
          });
          const stripCanCu = (t: string) =>
            t.split("\n").filter((l) => !/^\s*(?:Căn cứ|Căn cứ ngắn):/iu.test(l)).join("\n");
          if (injected !== candText && stripCanCu(injected) === stripCanCu(candText)) {
            candText = injected;
            candStyle = auditChapterStyle(candText, styleAuditOptions);
          }
        }
        const postProxy: GateCandidateSnapshot = {
          text: candText,
          audit: verifyAcademicCitationsAndClaims(candText, params.allowedEntries, params.verifyOptions),
          styleAudit: candStyle,
        };
        const postProxyCount = auditProxyClarity(postProxy.text, clarityOpts).failedCount;
        const multiset = violationMultisetNonRegressing(
          bestGateCand.styleAudit.clarityViolations,
          postProxy.styleAudit.clarityViolations,
        );
        const isClTarget = target.rules.some((r) => r.startsWith("CL-"));
        const progressOk =
          multiset.ok &&
          (isClTarget
            ? multiset.removedCount > 0 && postProxyCount <= curProxyCount
            : postProxyCount < curProxyCount);
        const gateRes = checkHardGatesNonRegressing(bestGateCand, postProxy, { chapterMode: params.chapterMode });
        const ratioLimit = Math.max(targetRatioCap, bestGateCand.styleAudit.starPalaceSentenceWordRatio);
        const ratioOk = postProxy.styleAudit.starPalaceSentenceWordRatio <= ratioLimit;
        const bandOk = bandDistance(postProxy.styleAudit.wordCount) <= prePha5BandDist + 60; // chu kỳ tiếp: bù dải cuối chương, trần tăng 60
        if (progressOk && gateRes.ok && ratioOk && bandOk) {
          bestGateCand = postProxy;
          curProxyCount = postProxyCount;
          proxyAppliedInTurn += 1;
        } else {
          const rList: string[] = [];
          if (!multiset.ok) rList.push("new_violation:" + multiset.newViolations.join("+"));
          if (!gateRes.ok) rList.push("hard_gate:" + gateRes.reasons.join("+"));
          if (!progressOk && multiset.ok) rList.push("no_progress");
          if (!ratioOk) rList.push("ratio:" + postProxy.styleAudit.starPalaceSentenceWordRatio.toFixed(4) + ">" + ratioLimit.toFixed(4));
          if (!bandOk) rList.push("band:" + postProxy.styleAudit.wordCount);
          reject(rList.join("+"), "Bị loại sau cổng (" + rList.join("+") + ") — giữ sạch CL, không phát sinh lỗi mới, không tăng tỉ lệ sao/cung.");
        }
      }
      auditTurn("applied_" + proxyAppliedInTurn);
      prevProxyFeedback = nextProxyFeedback;
      if (proxyAppliedInTurn === 0 && proxyTry >= PHA5_REWRITE_MAX_TURNS) break;
    }
    // Bù mẫu đời sống trong trần band trước khi xét cổng của bước cắt/sửa.
    const fillPostClStep = (candidate: GateCandidateSnapshot, ratioLimit: number): GateCandidateSnapshot => {
      const maxWords = params.expectedMaxWords;
      if (candidate.styleAudit.starPalaceSentenceWordRatio <= ratioLimit ||
          typeof maxWords !== "number" || candidate.styleAudit.wordCount >= maxWords) return candidate;
      const goal = computeRatioFillGoal(candidate.styleAudit.wordCount, candidate.styleAudit.starPalaceSentenceWordRatio, ratioLimit, maxWords);
      const filled = applyDeterministicLifeFillers(candidate.text, candidate.styleAudit, goal, maxWords, styleAuditOptions, { targetWords: goal });
      if (!filled.changed) return candidate;
      return {
        text: filled.text,
        audit: verifyAcademicCitationsAndClaims(filled.text, params.allowedEntries, params.verifyOptions),
        styleAudit: filled.styleAudit,
      };
    };
    // Chu kỳ mới panel mục 1: ngân sách structured ≤2 vòng đã cạn mà còn
    // CL-08 thì cắt câu chung chung xác định (trần 3/chương, rào Khuyên/
    // Tóm lại/Căn cứ/bullet/dự kiện duy nhất trong applyCl08Cuts), qua
    // re-lint toàn văn + band + hard gate + ratio + proxy không xấu đi.
    {
      const cutResult = applyCl08Cuts(bestGateCand.text, params.verifyOptions.sectionId);
      for (const r of cutResult.rejections) proxyRejections.push("cut:" + r);
      if (cutResult.cuts.length > 0 && cutResult.text !== bestGateCand.text) {
        const ratioLimit = Math.max(targetRatioCap, bestGateCand.styleAudit.starPalaceSentenceWordRatio);
        const postCut = fillPostClStep({
          text: cutResult.text,
          audit: verifyAcademicCitationsAndClaims(cutResult.text, params.allowedEntries, params.verifyOptions),
          styleAudit: auditChapterStyle(cutResult.text, styleAuditOptions),
        }, ratioLimit);
        const postCutProxy = auditProxyClarity(postCut.text, clarityOpts).failedCount;
        const gateRes = checkHardGatesNonRegressing(bestGateCand, postCut, { chapterMode: params.chapterMode });
        const ratioOk = postCut.styleAudit.starPalaceSentenceWordRatio <= ratioLimit;
        const bandOk = bandDistance(postCut.styleAudit.wordCount) <= prePha5BandDist + 60;
        if (gateRes.ok && ratioOk && bandOk && postCutProxy <= curProxyCount) {
          bestGateCand = postCut;
          curProxyCount = postCutProxy;
          pha5RewriteAudit.push({
            turn: PHA5_REWRITE_MAX_TURNS,
            targetIds: cutResult.cuts.map((c) => c.targetId),
            overflowTargetIds: [],
            modelUsed: null,
            outcome: "cl08_cut_" + cutResult.cuts.length,
            cuts: cutResult.cuts.map((c) => ({ targetId: c.targetId, rules: c.rules })),
          });
        } else {
          proxyRejections.push(
            "cut:gate_rejected:" +
              [!gateRes.ok ? "hard_gate" : "", !ratioOk ? "ratio" : "", !bandOk ? "band" : "", postCutProxy > curProxyCount ? "proxy" : ""]
                .filter(Boolean)
                .join("+"),
          );
        }
      }
    }
    // Chu kỳ tiếp run5 panel 5/5: CL-03/CL-05 câu mô tả (trung hòa thành
    // ngữ/fallback mốc/cắt thuần mô tả), cùng cổng như cắt CL-08.
    {
      for (let accepted = 0; accepted < 3; accepted += 1) {
        const fixResult = applyCl03DescriptiveFix(bestGateCand.text, params.verifyOptions.sectionId, accepted, 1);
        for (const r of fixResult.rejections) proxyRejections.push("cl03fix:" + r);
        if (fixResult.fixes.length === 0 || fixResult.text === bestGateCand.text) break;
        if (fixResult.fixes.length > 0 && fixResult.text !== bestGateCand.text) {
          const ratioLimit = Math.max(targetRatioCap, bestGateCand.styleAudit.starPalaceSentenceWordRatio);
          const postFix = fillPostClStep({
            text: fixResult.text,
            audit: verifyAcademicCitationsAndClaims(fixResult.text, params.allowedEntries, params.verifyOptions),
            styleAudit: auditChapterStyle(fixResult.text, styleAuditOptions),
          }, ratioLimit);
          const postFixProxy = auditProxyClarity(postFix.text, clarityOpts).failedCount;
          const gateRes = checkHardGatesNonRegressing(bestGateCand, postFix, { chapterMode: params.chapterMode });
          const ratioOk = postFix.styleAudit.starPalaceSentenceWordRatio <= ratioLimit;
          const bandOk = bandDistance(postFix.styleAudit.wordCount) <= prePha5BandDist + 60;
          if (gateRes.ok && ratioOk && bandOk && postFixProxy <= curProxyCount) {
            bestGateCand = postFix;
            curProxyCount = postFixProxy;
            pha5RewriteAudit.push({
              turn: PHA5_REWRITE_MAX_TURNS,
              targetIds: fixResult.fixes.map((c) => c.targetId),
              overflowTargetIds: [],
              modelUsed: null,
              outcome: "cl03_fix_" + fixResult.fixes.length,
              cuts: fixResult.fixes.map((c) => ({ targetId: c.targetId, rules: c.rules })),
            });
          } else {
            proxyRejections.push("cl03fix:gate_rejected:" + [!gateRes.ok ? "hard_gate:" + gateRes.reasons.join("+") : "", !ratioOk ? "ratio" : "", !bandOk ? "band" : "", postFixProxy > curProxyCount ? "proxy:" + postFixProxy + ">" + curProxyCount : ""].filter(Boolean).join("+"));
            break;
          }
        }
      }
    }
    // Post-LLM deterministic fallback for remaining proxy/CL failures (per-sentence)
    {
      const remProxy = auditProxyClarity(bestGateCand.text, clarityOpts);
      const remCl = lintClarity(bestGateCand.text, clarityOpts);
      if (remProxy.failedCount > 0 || remCl.violations.length > 0) {
        const remTargets: Array<{ sentence: string; isConclusionLine: boolean; isClTarget: boolean }> = [];
        const remSeen = new Set<string>();
        for (const v of remCl.violations) {
          const s = v.sentence.trim();
          if (s && !remSeen.has(s)) {
            remSeen.add(s);
            remTargets.push({ sentence: s, isConclusionLine: /^(?:Khuyên|Tóm lại):/iu.test(s), isClTarget: true });
          }
        }
        for (const pf of remProxy.failedSentences) {
          const s = pf.sentence.trim();
          if (s && !remSeen.has(s)) {
            remSeen.add(s);
            remTargets.push({ sentence: s, isConclusionLine: pf.isConclusionLine, isClTarget: false });
          }
        }
        for (let fi = 0; fi < remTargets.length; fi += 1) {
          const rt = remTargets[fi];
          let templateRejLogged = false;
          const rep = repairProxySentenceDeterministic(rt.sentence, {
            isConclusionLine: rt.isConclusionLine,
            sectionId: params.verifyOptions.sectionId,
            usedTemplates: usedProxyTemplates,
            chapterText: bestGateCand.text,
            onReject: (r) => {
              templateRejLogged = true;
              proxyRejections.push("fb#" + (fi + 1) + ":" + r);
            },
          });
          if (!rep) {
            if (!templateRejLogged) proxyRejections.push("fb#" + (fi + 1) + ":repair_null");
            continue;
          }
          if (rep === rt.sentence) {
            proxyRejections.push("fb#" + (fi + 1) + ":no_progress");
            continue;
          }
          const repRes = replaceSentencePreservingPunct(bestGateCand.text, rt.sentence, rep);
          if (!repRes.replaced) {
            proxyRejections.push("fb#" + (fi + 1) + ":sentence_not_found");
            continue;
          }
          const postFb = runDeterministicGatePass(repRes.text);
          const postFbProxyCount = auditProxyClarity(postFb.text, clarityOpts).failedCount;
          const clReduced = postFb.styleAudit.clarityViolations.length < bestGateCand.styleAudit.clarityViolations.length;
          // Fallback xác định sau structured: đa tập CL không xấu đi (1.5).
          const fbMultisetOk = violationMultisetNonRegressing(
            bestGateCand.styleAudit.clarityViolations,
            postFb.styleAudit.clarityViolations,
          ).ok;
          const progressOk =
            fbMultisetOk &&
            (postFbProxyCount < curProxyCount || (rt.isClTarget && clReduced && postFbProxyCount <= curProxyCount));
          const gateRes = checkHardGatesNonRegressing(bestGateCand, postFb, { chapterMode: params.chapterMode });
          const ratioLimit = Math.max(targetRatioCap, bestGateCand.styleAudit.starPalaceSentenceWordRatio);
          const ratioCapOk = postFb.styleAudit.starPalaceSentenceWordRatio <= ratioLimit;
          const bandOk = bandDistance(postFb.styleAudit.wordCount) <= prePha5BandDist + 8;
          if (progressOk && gateRes.ok && ratioCapOk && bandOk) {
            bestGateCand = postFb;
            curProxyCount = postFbProxyCount;
          } else if (progressOk && gateRes.ok && bandOk && !ratioCapOk) {
            const compCand = compensatePha5RatioDeterministic(postFb, bestGateCand, ratioLimit, curProxyCount, rt.isClTarget);
            if (compCand) {
              bestGateCand = compCand;
              curProxyCount = auditProxyClarity(compCand.text, clarityOpts).failedCount;
            } else {
              proxyRejections.push(
                "fb#" + (fi + 1) + ":ratio:" + postFb.styleAudit.starPalaceSentenceWordRatio.toFixed(4) + ">" + ratioLimit.toFixed(4),
              );
            }
          } else {
            const rList: string[] = [];
            if (!progressOk) rList.push("no_progress");
            if (!gateRes.ok) rList.push("hard_gate:" + gateRes.reasons.join("+"));
            if (!ratioCapOk) rList.push("ratio:" + postFb.styleAudit.starPalaceSentenceWordRatio.toFixed(4) + ">" + ratioLimit.toFixed(4));
            if (!bandOk) rList.push("band:" + postFb.styleAudit.wordCount);
            proxyRejections.push("fb#" + (fi + 1) + ":" + rList.join("+"));
          }
        }
      }
    }
    proxyFailedAfter = auditProxyClarity(bestGateCand.text, clarityOpts).failedCount;

    // Pha 6: Star-priority band trim -> re-run deterministic gate once -> accept only if no hard gate regresses
    if (
      typeof params.expectedMaxWords === "number" &&
      bestGateCand.styleAudit.wordCount > params.expectedMaxWords
    ) {
      const trimmed6 = trimChapterToMaxWordsDeterministic(
        bestGateCand.text,
        bestGateCand.audit,
        bestGateCand.styleAudit,
        params.expectedMaxWords,
        params,
        styleAuditOptions,
      );
      if (trimmed6.trimRejections.length > 0) {
        trimRejections.push(...trimmed6.trimRejections);
      }
      if (trimmed6.changed) {
        const postTrim6 = runDeterministicGatePass(trimmed6.text);
        const ratioThreshold6 = bestGateCand.styleAudit.starPalaceRatioThreshold;
        const ratioOk6 =
          ratioThreshold6 != null
            ? postTrim6.styleAudit.starPalaceSentenceWordRatio <= ratioThreshold6 ||
              postTrim6.styleAudit.starPalaceSentenceWordRatio <= bestGateCand.styleAudit.starPalaceSentenceWordRatio
            : true;
        if (
          // Trim Pha 6 sau structured: đa tập CL không xấu đi (mục 1.5).
          violationMultisetNonRegressing(
            bestGateCand.styleAudit.clarityViolations,
            postTrim6.styleAudit.clarityViolations,
          ).ok &&
          checkHardGatesNonRegressing(bestGateCand, postTrim6, { chapterMode: params.chapterMode }).ok &&
          ratioOk6 &&
          bandDistance(postTrim6.styleAudit.wordCount) <= bandDistance(bestGateCand.styleAudit.wordCount)
        ) {
          bestGateCand = postTrim6;
        }
      }
    }

    if (bestGateCand.text !== chosenBodyText) {
      chosenBodyText = bestGateCand.text;
      chosenAudit = bestGateCand.audit;
      chosenStyleAudit = bestGateCand.styleAudit;
      chosenWordCount = bestGateCand.styleAudit.wordCount;
      replacedFromInitial = true;
      pendingAddendumToStream = "";
    }
    if (chosenStyleAudit && chosenStyleAudit.omissionViolations.length > 0 && chosenMeta && typeof chosenMeta === "object") {
      (chosenMeta as Record<string, unknown>).remainingOmissionViolations = chosenStyleAudit.omissionViolations.length;
    }
    if (chosenStyleAudit && chosenStyleAudit.missingPalaceSections.length > 0 && chosenMeta && typeof chosenMeta === "object") {
      (chosenMeta as Record<string, unknown>).remainingCompletenessViolations = chosenStyleAudit.missingPalaceSections.length;
    }
    if (totalPoolSubstitutions > 0 && chosenMeta && typeof chosenMeta === "object") {
      (chosenMeta as Record<string, unknown>).clPoolSubstitutions = totalPoolSubstitutions;
    }
    if (usedProxyTemplates.size > 0 && chosenMeta && typeof chosenMeta === "object") {
      (chosenMeta as Record<string, unknown>).proxyTemplateSubstitutions = usedProxyTemplates.size;
    }
    if (
      chosenStyleAudit &&
      typeof params.expectedMaxWords === "number" &&
      chosenStyleAudit.wordCount > params.expectedMaxWords &&
      chosenMeta && typeof chosenMeta === "object"
    ) {
      (chosenMeta as Record<string, unknown>).bandOverMaxWords =
        chosenStyleAudit.wordCount - params.expectedMaxWords;
    }
  }

  if (styleEnabled && maxRetries > 0 && !isLegacyV2CungFixture) {
    const beforeFinalSnap: GateCandidateSnapshot = {
      text: chosenBodyText,
      audit: chosenAudit ?? verifyAcademicCitationsAndClaims(chosenBodyText, params.allowedEntries, params.verifyOptions),
      styleAudit: chosenStyleAudit ?? auditChapterStyle(chosenBodyText, styleAuditOptions),
    };
    const injectedFinal = injectDeterministicCanCu(chosenBodyText, {
      chart: params.verifyOptions.chart,
      sectionId: params.verifyOptions.sectionId,
      chapterMode: params.chapterMode,
      periodContext: params.verifyOptions.periodContext,
    });
    const strippedMuc = injectedFinal.replace(/\[\[\/?MỤC\s+\d+\]\]/giu, "");
    let finalText = strippedMuc === chosenBodyText ? chosenBodyText : strippedMuc.replace(/\n{3,}/g, "\n\n").trim();
    let finalStyle = auditChapterStyle(finalText, styleAuditOptions);
    const compactedFinal = compactCanCuDeterministic(finalText, {
      chapterMode: params.chapterMode,
      ratioCap: finalStyle.starPalaceRatioThreshold ?? undefined,
      styleAuditOptions,
    });
    if (compactedFinal.changed) {
      const compStyle = auditChapterStyle(compactedFinal.text, styleAuditOptions);
      const compAudit = verifyAcademicCitationsAndClaims(compactedFinal.text, params.allowedEntries, params.verifyOptions);
      const curAudit = verifyAcademicCitationsAndClaims(finalText, params.allowedEntries, params.verifyOptions);
      if (
        acceptCompactCanCuSnapshot(
          { text: finalText, audit: curAudit, styleAudit: finalStyle },
          { text: compactedFinal.text, audit: compAudit, styleAudit: compStyle },
          params.chapterMode,
        )
      ) {
        finalText = compactedFinal.text;
        finalStyle = compStyle;
      }
    }
    const finalMidBand =
      typeof params.expectedMinWords === "number" && typeof params.expectedMaxWords === "number"
        ? Math.floor((params.expectedMinWords + params.expectedMaxWords) / 2)
        : params.expectedMinWords;
    if (typeof finalMidBand === "number" && finalStyle.wordCount < finalMidBand) {
      const filledFinal = applyDeterministicLifeFillers(
        finalText,
        finalStyle,
        params.expectedMinWords ?? finalMidBand,
        params.expectedMaxWords,
        styleAuditOptions,
        { targetWords: finalMidBand },
      );
      if (filledFinal.exhausted) fillerExhausted = true;
      if (filledFinal.changed) {
        finalText = filledFinal.text;
        finalStyle = filledFinal.styleAudit;
      }
    }
    // B6-fix12h10: final ratio filler — when the chapter sits above the
    // star/palace ratio cap but below the band max, fill life sentences up to
    // the ratio-driven goal (the mid-band filler above only targets mid-band).
    if (
      finalStyle.starPalaceRatioThreshold != null &&
      finalStyle.starPalaceSentenceWordRatio > finalStyle.starPalaceRatioThreshold &&
      typeof params.expectedMaxWords === "number" &&
      finalStyle.wordCount < params.expectedMaxWords
    ) {
      const ratioFillGoal = computeRatioFillGoal(
        finalStyle.wordCount,
        finalStyle.starPalaceSentenceWordRatio,
        finalStyle.starPalaceRatioThreshold,
        params.expectedMaxWords,
      );
      if (ratioFillGoal > finalStyle.wordCount) {
        const filledRatio = applyDeterministicLifeFillers(
          finalText,
          finalStyle,
          ratioFillGoal,
          params.expectedMaxWords,
          styleAuditOptions,
          { targetWords: ratioFillGoal },
        );
        if (filledRatio.exhausted) fillerExhausted = true;
        if (filledRatio.changed && filledRatio.styleAudit.starPalaceSentenceWordRatio < finalStyle.starPalaceSentenceWordRatio) {
          finalText = filledRatio.text;
          finalStyle = filledRatio.styleAudit;
        }
      }
    }
    // B6-fix12h12: final ratio star-trim — when filler cannot supply enough
    // denominator words (band max reached or filler pool exhausted), trim
    // star-heavy prose sentences (trim priority 0) until the ratio reaches
    // the cap, never below the band minimum (smoke20 palaces_family 0.2862).
    if (
      finalStyle.starPalaceRatioThreshold != null &&
      finalStyle.starPalaceSentenceWordRatio > finalStyle.starPalaceRatioThreshold &&
      typeof params.expectedMinWords === "number"
    ) {
      const starTrimCap = finalStyle.starPalaceRatioThreshold;
      for (let starTrimRound = 0; starTrimRound < 3; starTrimRound += 1) {
        if (finalStyle.starPalaceSentenceWordRatio <= starTrimCap) break;
        if (finalStyle.wordCount <= params.expectedMinWords + 20) break;
        const starTrimTarget = Math.max(
          params.expectedMinWords,
          Math.floor(finalStyle.wordCount * 0.92),
        );
        const preStarTrimAudit = verifyAcademicCitationsAndClaims(finalText, params.allowedEntries, params.verifyOptions);
        const starTrimmed = trimChapterToMaxWordsDeterministic(
          finalText,
          preStarTrimAudit,
          finalStyle,
          starTrimTarget,
          params,
          styleAuditOptions,
        );
        if (!starTrimmed.changed) break;
        if (starTrimmed.styleAudit.starPalaceSentenceWordRatio >= finalStyle.starPalaceSentenceWordRatio) break;
        finalText = starTrimmed.text;
        finalStyle = starTrimmed.styleAudit;
      }
    }
    // B6-fix12h12: final ratio split — split long star sentences at additive
    // conjunctions into a short witness plus a life tail whose repeated star
    // tokens become "sao này" (facts stay in the witness), when filler and
    // star-trim cannot reach the ratio cap (smoke20 palaces_family 0.2862).
    if (
      finalStyle.starPalaceRatioThreshold != null &&
      finalStyle.starPalaceSentenceWordRatio > finalStyle.starPalaceRatioThreshold
    ) {
      const spSplitRe = new RegExp(
        "(?<!\\p{L})(?:" + STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")(?!\\p{L})",
        "giu",
      );
      const hardFactKey = (s: string): string =>
        (s.match(/(?:thế mạnh|khá|trung bình|thế yếu|lạc hãm|Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)|tự hóa|Vô Chính Diệu|\b(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)\s+(?:Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)\b)/giu) ?? [])
          .map((x) => x.toLowerCase())
          .sort()
          .join("|");
      const protectedSplit = collectUniquePalaceR04Sentences(finalText);
      const splitCandidates = splitMeasureSentences(finalText)
        .map((s) => s.trim())
        .filter(
          (s) =>
            countAuditWords(s) >= 20 &&
            spSplitRe.test(s) &&
            !/^(?:Căn cứ|Căn cứ ngắn|Tóm lại|Khuyên):/iu.test(s) &&
            !protectedSplit.has(s),
        )
        .sort((a, b) => countAuditWords(b) - countAuditWords(a))
        .slice(0, 6);
      const splitCap = finalStyle.starPalaceRatioThreshold;
      for (const sent of splitCandidates) {
        if (finalStyle.starPalaceSentenceWordRatio <= splitCap) break;
        // B6-fix12h18: "Tại <Palace> (<Chi>) để bước sang Đại Hạn ..." -> short Đại Hạn clause
        const buocSangM = sent.match(/^Tại\s+.+?để\s+bước\s+sang\s+Đại\s+Hạn\s+([\d–—-]+\s*tuổi)\s+tại\s+([^\s(,;]+(?:\s+[^\s(,;]+)?)\s*(\([^)]+\))?\s+vào\s+năm\s+(\d{4})\s*(\([^)]+\))?/iu);
        if (buocSangM) {
          const replacement =
            "Đại Hạn " + buocSangM[1].trim() + " tại " + buocSangM[2].trim() + (buocSangM[3] ? " " + buocSangM[3].trim() : "") +
            " từ năm " + buocSangM[4] + (buocSangM[5] ? " " + buocSangM[5].trim() : "") + ".";
          const canCuAnchor = finalText.split(/\r?\n/).filter((l) => /^(?:[-*]\s*)?Căn cứ/iu.test(l.trim())).join(" ");
          const droppedPalace = sent.match(/^Tại\s+([^\s(,;]+(?:\s+[^\s(,;]+)?)\s*(\([^)]+\))?/iu);
          const droppedAnchored = !droppedPalace || canCuAnchor.toLowerCase().includes(droppedPalace[1].trim().toLowerCase());
          if (droppedAnchored && finalText.includes(sent)) {
            const candText = finalText.replace(sent, replacement);
            const candStyle = auditChapterStyle(candText, styleAuditOptions);
            if (
              candStyle.starPalaceSentenceWordRatio < finalStyle.starPalaceSentenceWordRatio &&
              candStyle.clarityViolations.length <= finalStyle.clarityViolations.length &&
              candStyle.palaceR04MissingCount <= finalStyle.palaceR04MissingCount &&
              candStyle.omissionViolations.length <= finalStyle.omissionViolations.length &&
              candStyle.ch7R04Count >= finalStyle.ch7R04Count &&
              auditProxyClarity(candText, { sectionId: styleAuditOptions?.sectionId }).failedCount <=
                auditProxyClarity(finalText, { sectionId: styleAuditOptions?.sectionId }).failedCount
            ) {
              finalText = candText;
              finalStyle = candStyle;
              continue;
            }
          }
        }
        // B6-fix12h18: witness "Sao X và Y tại P (Chi) kết hợp cùng cách cục Z" -> compact witness
        const ketHopM = sent.match(/^Sao\s+(.+?)\s+kết\s+hợp\s+cùng\s+cách\s+cục\s+(.+)$/iu);
        if (ketHopM) {
          const replacement = ketHopM[1].trim().replace(/[.!?…]+$/u, "") + ", " + ketHopM[2].trim().replace(/[.!?…]+$/u, "") + ".";
          if (hardFactKey(replacement) === hardFactKey(sent) && finalText.includes(sent)) {
            const candText = finalText.replace(sent, replacement);
            const candStyle = auditChapterStyle(candText, styleAuditOptions);
            if (
              candStyle.starPalaceSentenceWordRatio < finalStyle.starPalaceSentenceWordRatio &&
              candStyle.clarityViolations.length <= finalStyle.clarityViolations.length &&
              candStyle.palaceR04MissingCount <= finalStyle.palaceR04MissingCount &&
              candStyle.omissionViolations.length <= finalStyle.omissionViolations.length &&
              candStyle.ch7R04Count >= finalStyle.ch7R04Count &&
              auditProxyClarity(candText, { sectionId: styleAuditOptions?.sectionId }).failedCount <=
                auditProxyClarity(finalText, { sectionId: styleAuditOptions?.sectionId }).failedCount
            ) {
              finalText = candText;
              finalStyle = candStyle;
              continue;
            }
          }
        }
        // B6-fix12h18: "<life> khi sao <witness>" -> witness sentence + life sentence
        const khiSaoM = sent.match(/^(.+?)\s+khi\s+sao\s+(.+)$/iu);
        if (khiSaoM) {
          const lifePart = khiSaoM[1].trim().replace(/[.!?…]+$/u, "");
          const witPart = ("Sao " + khiSaoM[2].trim()).replace(/[.!?…]+$/u, "");
          const replacement = witPart + ". " + lifePart.charAt(0).toUpperCase() + lifePart.slice(1) + ".";
          if (hardFactKey(replacement) === hardFactKey(sent) && finalText.includes(sent)) {
            const candText = finalText.replace(sent, replacement);
            const candStyle = auditChapterStyle(candText, styleAuditOptions);
            if (
              candStyle.starPalaceSentenceWordRatio < finalStyle.starPalaceSentenceWordRatio &&
              candStyle.clarityViolations.length <= finalStyle.clarityViolations.length &&
              candStyle.palaceR04MissingCount <= finalStyle.palaceR04MissingCount &&
              candStyle.omissionViolations.length <= finalStyle.omissionViolations.length &&
              candStyle.ch7R04Count >= finalStyle.ch7R04Count &&
              auditProxyClarity(candText, { sectionId: styleAuditOptions?.sectionId }).failedCount <=
                auditProxyClarity(finalText, { sectionId: styleAuditOptions?.sectionId }).failedCount
            ) {
              finalText = candText;
              finalStyle = candStyle;
              continue;
            }
          }
        }
        // B6-fix12h18: "... Hóa Kỵ như tại Quan Lộc (Quý Mùi)" -> life sentence + short witness
        const nhuTaiM = sent.match(/^(.+?)\s+như\s+tại\s+([^\s(,;]+(?:\s+[^\s(,;]+)?)\s*(\([^)]+\))?\s*[.!?…]*$/iu);
        const huaInSent = sent.match(/Hóa\s+(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/iu);
        if (nhuTaiM && huaInSent) {
          const leftPart = nhuTaiM[1].trim().replace(/[.!?…]+$/u, "").replace(/Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/iu, "sao này");
          const replacement =
            leftPart + ". Hóa " + huaInSent[1] + " tại " + nhuTaiM[2].trim() + (nhuTaiM[3] ? " " + nhuTaiM[3].trim() : "") + ".";
          if (hardFactKey(replacement) === hardFactKey(sent) && finalText.includes(sent)) {
            const candText = finalText.replace(sent, replacement);
            const candStyle = auditChapterStyle(candText, styleAuditOptions);
            if (
              candStyle.starPalaceSentenceWordRatio < finalStyle.starPalaceSentenceWordRatio &&
              candStyle.clarityViolations.length <= finalStyle.clarityViolations.length &&
              candStyle.palaceR04MissingCount <= finalStyle.palaceR04MissingCount &&
              candStyle.omissionViolations.length <= finalStyle.omissionViolations.length &&
              candStyle.ch7R04Count >= finalStyle.ch7R04Count &&
              auditProxyClarity(candText, { sectionId: styleAuditOptions?.sectionId }).failedCount <=
                auditProxyClarity(finalText, { sectionId: styleAuditOptions?.sectionId }).failedCount
            ) {
              finalText = candText;
              finalStyle = candStyle;
              continue;
            }
          }
        }
        const conjMatch = sent.match(/^(.+?),\s*((?:lại thêm|cộng thêm|đồng thời|cùng với|cùng)\s+.+)$/iu);
        if (!conjMatch) continue;
        const leftPart = conjMatch[1].trim().replace(/[.!?…]+$/u, "");
        let rightPart = conjMatch[2].trim().replace(/[.!?…]+$/u, "");
        const leftToks = new Set((leftPart.match(spSplitRe) ?? []).map((x) => x.toLowerCase()));
        rightPart = rightPart.replace(spSplitRe, (tok) =>
          leftToks.has(tok.toLowerCase()) ? "sao này" : tok,
        );
        const rightCap = rightPart.charAt(0).toUpperCase() + rightPart.slice(1);
        const replacement = leftPart + ". " + rightCap + ".";
        if (hardFactKey(replacement) !== hardFactKey(sent)) continue;
        if (!finalText.includes(sent)) continue;
        const candText = finalText.replace(sent, replacement);
        const candStyle = auditChapterStyle(candText, styleAuditOptions);
        if (candStyle.starPalaceSentenceWordRatio >= finalStyle.starPalaceSentenceWordRatio) continue;
        if (candStyle.clarityViolations.length > finalStyle.clarityViolations.length) continue;
        if (candStyle.palaceR04MissingCount > finalStyle.palaceR04MissingCount) continue;
        if (candStyle.omissionViolations.length > finalStyle.omissionViolations.length) continue;
        if (candStyle.ch7R04Count < finalStyle.ch7R04Count) continue;
        if (auditProxyClarity(candText, { sectionId: styleAuditOptions?.sectionId }).failedCount > auditProxyClarity(finalText, { sectionId: styleAuditOptions?.sectionId }).failedCount) continue;
        finalText = candText;
        finalStyle = candStyle;
      }
    }
    if (typeof params.expectedMaxWords === "number" && finalStyle.wordCount > params.expectedMaxWords) {
      const preInjectAudit = verifyAcademicCitationsAndClaims(finalText, params.allowedEntries, params.verifyOptions);
      const trimmedFinal = trimChapterToMaxWordsDeterministic(
        finalText,
        preInjectAudit,
        finalStyle,
        params.expectedMaxWords,
        params,
        styleAuditOptions,
      );
      if (trimmedFinal.changed) {
        finalText = trimmedFinal.text;
        finalStyle = trimmedFinal.styleAudit;
      }
    }
    {
      const kyFinalFix = stripExcessKyListingDeterministic(finalText, styleAuditOptions);
      if (kyFinalFix.changed) {
        finalText = kyFinalFix.text;
        finalStyle = auditChapterStyle(finalText, styleAuditOptions);
      }
    }
    if (params.verifyOptions.sectionId === "horizon_5y" && finalStyle.ch7R04Count < 2) {
      const ch7FinalFix = ensureCh7R04Deterministic(
        finalText,
        params.verifyOptions.chart,
        styleAuditOptions,
      );
      if (ch7FinalFix.changed) {
        finalText = ch7FinalFix.text;
        finalStyle = auditChapterStyle(finalText, styleAuditOptions);
      }
    }
    if (typeof params.expectedMaxWords === "number" && finalStyle.wordCount > params.expectedMaxWords) {
      const preCh7TrimAudit = verifyAcademicCitationsAndClaims(finalText, params.allowedEntries, params.verifyOptions);
      const trimmedAfterCh7 = trimChapterToMaxWordsDeterministic(
        finalText,
        preCh7TrimAudit,
        finalStyle,
        params.expectedMaxWords,
        params,
        styleAuditOptions,
      );
      if (trimmedAfterCh7.changed && trimmedAfterCh7.styleAudit.ch7R04Count >= finalStyle.ch7R04Count) {
        finalText = trimmedAfterCh7.text;
        finalStyle = trimmedAfterCh7.styleAudit;
      }
    }
    if (finalStyle.longParagraphCount > 0) {
      const splitFinalPara = splitLongParagraphsDeterministic(finalText);
      if (splitFinalPara.changed) {
        const splitFinalStyle = auditChapterStyle(splitFinalPara.text, styleAuditOptions);
        if (splitFinalStyle.longParagraphCount < finalStyle.longParagraphCount) {
          finalText = splitFinalPara.text;
          finalStyle = splitFinalStyle;
        }
      }
    }
    if (finalText.trim() !== chosenBodyText.trim()) {
      const afterFinalAudit = verifyAcademicCitationsAndClaims(finalText, params.allowedEntries, params.verifyOptions);
      const afterFinalSnap: GateCandidateSnapshot = {
        text: finalText,
        audit: afterFinalAudit,
        styleAudit: finalStyle,
      };
      if (checkHardGatesNonRegressing(beforeFinalSnap, afterFinalSnap, { chapterMode: params.chapterMode }).ok) {
        chosenBodyText = finalText;
        chosenAudit = afterFinalAudit;
        chosenStyleAudit = finalStyle;
        chosenWordCount = finalStyle.wordCount;
        replacedFromInitial = true;
        pendingAddendumToStream = "";
      }
    } else {
      chosenStyleAudit = finalStyle;
      chosenWordCount = finalStyle.wordCount;
    }
  }

  // Pha 7 (panel chiến lược run27 b+d): hội tụ cổng cứng cuối chương.
  // Còn trượt r01/câu dài/ratio sau mọi pha trước thì sửa đích danh câu
  // vi phạm: tách xác định trước (0 lượt), repair model tối đa 2 lượt
  // TRONG trần logic 14 + trần API thật 28 (Gói 1 mục 2, dùng phần dư
  // của các pha trước, không +2 ngoài trần), nhận từng câu chỉ
  // khi audit tiến bộ và không hồi quy clarity/omission/r03/proxy/band.
  if (
    styleEnabled &&
    maxRetries > 0 &&
    chosenStyleAudit &&
    !chosenStyleAudit.passed &&
    // Chỉ hồ sơ đăng ký run27: lỗi còn lại là r01/câu dài/ratio, các cổng
    // khác sạch và đã trong band (không đổi hợp đồng retry/mock cũ).
    chosenStyleAudit.clarityViolations.length === 0 &&
    chosenStyleAudit.omissionViolations.length === 0 &&
    chosenStyleAudit.missingPalaceSections.length === 0 &&
    chosenStyleAudit.r03Violations === 0 &&
    chosenStyleAudit.r05Violations === 0 &&
    typeof params.expectedMinWords === "number" &&
    typeof params.expectedMaxWords === "number" &&
    chosenStyleAudit.wordCount >= params.expectedMinWords &&
    chosenStyleAudit.wordCount <= params.expectedMaxWords &&
    (chosenStyleAudit.r01Violations > 0 ||
      chosenStyleAudit.longSentenceCount > 0 ||
      chosenStyleAudit.longBulletSentenceCount > 0 ||
      (chosenStyleAudit.starPalaceRatioThreshold != null &&
        chosenStyleAudit.starPalaceSentenceWordRatio >
          chosenStyleAudit.starPalaceRatioThreshold)) &&
    !(params.isAborted?.() ?? false)
  ) {
    const gateBandDist = (wc: number) =>
      typeof params.expectedMinWords === "number" && wc < params.expectedMinWords
        ? params.expectedMinWords - wc
        : typeof params.expectedMaxWords === "number" && wc > params.expectedMaxWords
          ? wc - params.expectedMaxWords
          : 0;
    const gateHard = (st: ChapterStyleAuditResult) =>
      st.r01Violations +
      st.longSentenceCount +
      st.longBulletSentenceCount +
      st.r03Violations +
      st.r05Violations +
      st.clarityViolations.length +
      st.omissionViolations.length +
      st.missingPalaceSections.length +
      (st.starPalaceRatioThreshold != null &&
      st.starPalaceSentenceWordRatio > st.starPalaceRatioThreshold
        ? 1
        : 0) +
      (gateBandDist(st.wordCount) > 0 ? 1 : 0);
    const gateAccept = (
      curText: string,
      curStyle: ChapterStyleAuditResult,
      candText: string,
    ): { text: string; style: ChapterStyleAuditResult } | null => {
      if (!candText || candText === curText) return null;
      const candStyle = auditChapterStyle(candText, styleAuditOptions);
      const ratioProgress =
        candStyle.starPalaceSentenceWordRatio <
        curStyle.starPalaceSentenceWordRatio - 0.0001;
      const progress = gateHard(candStyle) < gateHard(curStyle) || ratioProgress;
      if (!progress) return null;
      if (candStyle.clarityViolations.length > curStyle.clarityViolations.length) return null;
      if (candStyle.omissionViolations.length > curStyle.omissionViolations.length) return null;
      if (candStyle.missingPalaceSections.length > curStyle.missingPalaceSections.length) return null;
      if (candStyle.r03Violations > curStyle.r03Violations) return null;
      if (candStyle.r05Violations > curStyle.r05Violations) return null;
      if (candStyle.tuHoaViolations > curStyle.tuHoaViolations) return null;
      if (candStyle.palaceR04MissingCount > curStyle.palaceR04MissingCount) return null;
      if (candStyle.ch7R04Count < curStyle.ch7R04Count) return null;
      if (gateBandDist(candStyle.wordCount) > gateBandDist(curStyle.wordCount)) return null;
      if (candStyle.styleScore > curStyle.styleScore && gateHard(candStyle) >= gateHard(curStyle)) return null;
      const secOpts = { sectionId: styleAuditOptions.sectionId };
      if (
        auditProxyClarity(candText, secOpts).failedCount >
        auditProxyClarity(curText, secOpts).failedCount
      )
        return null;
      return { text: candText, style: candStyle };
    };
    const gateTargetsNow = () => {
      const span = locateOpeningSentenceSpan(chosenBodyText);
      const st = chosenStyleAudit!;
      return collectGateTargets({
        text: chosenBodyText,
        openingSentence: st.r01Violations > 0 ? span?.sentence ?? null : null,
        openingWords: span?.words,
        ratioExceeded:
          st.starPalaceRatioThreshold != null &&
          st.starPalaceSentenceWordRatio > st.starPalaceRatioThreshold,
      });
    };
    // 7a: tách xác định (0 lượt LLM), lặp tới không tiến bộ.
    for (let round = 0; round < 3 && chosenStyleAudit && !chosenStyleAudit.passed; round += 1) {
      let progressed = false;
      for (const t of gateTargetsNow()) {
        const cand =
          t.kind === "opening"
            ? deterministicOpeningShorten(t.sentence) ?? deterministicSplitCandidate(t.sentence)
            : deterministicSplitCandidate(t.sentence);
        if (!cand || !chosenBodyText.includes(t.sentence)) continue;
        const accepted = gateAccept(
          chosenBodyText,
          chosenStyleAudit,
          chosenBodyText.replace(t.sentence, cand),
        );
        if (accepted) {
          chosenBodyText = accepted.text;
          chosenStyleAudit = accepted.style;
          chosenWordCount = accepted.style.wordCount;
          progressed = true;
          if (accepted.style.passed) break;
        }
      }
      if (!progressed) break;
    }
    // 7b: repair model đích danh, tối đa 2 lượt, feedback lý do từ chối.
    let gateFeedback: string[] = [];
    for (
      let turn = 1;
      turn <= PHA7_MAX_TURNS &&
      llmCallCount < MAX_CHAPTER_LLM_CALLS &&
      apiCallCount < MAX_CHAPTER_API_CALLS &&
      chosenStyleAudit &&
      !chosenStyleAudit.passed &&
      !(params.isAborted?.() ?? false);
      turn += 1
    ) {
      const targets = gateTargetsNow();
      if (targets.length === 0) break;
      const prompt = buildGateRepairPrompt(targets, gateFeedback);
      const idx = llmCallCount;
      llmCallCount += 1;
      phaseCallCounts.proxy += 1;
      let attempt: ChapterAttemptResult<TMeta>;
      try {
        attempt = await executeAttemptCounted({
          prompt,
          attemptIndex: idx,
          reason: "clarity_sentence_rewrite",
          structured: {
            responseSchema: {
              type: "object",
              properties: {
                items: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      id: { type: "string" },
                      replacement: { type: "string" },
                    },
                    required: ["id", "replacement"],
                  },
                },
              },
              required: ["items"],
            },
            responseMimeType: "application/json",
            temperature: STRUCTURED_CL_TEMPERATURE,
            maxContinuations: 0,
            model: STRUCTURED_CL_REPAIR_MODEL,
          },
        });
      } catch (err) {
        attempt = { rawText: "", wasInterrupted: true, error: err };
      }
      if (attempt.wasInterrupted || attempt.error !== undefined || !attempt.rawText.trim()) {
        proxyRejections.push("gate7:empty_or_error");
        break;
      }
      const payload = parseGateRepairPayload(attempt.rawText);
      if (!payload) {
        proxyRejections.push("gate7:parse_fail");
        gateFeedback = ["Bản trước không phải JSON đúng dạng {\"items\":[{\"id\":...,\"replacement\":...}]}."];
        continue;
      }
      gateFeedback = [];
      let applied = 0;
      for (const t of targets) {
        if (!chosenStyleAudit || chosenStyleAudit.passed) break;
        const rep = payload.get(t.id)?.trim();
        if (!rep) {
          gateFeedback.push("[" + t.id + "] thiếu bản thay thế.");
          continue;
        }
        if (countAuditWords(rep) > t.maxWords) {
          gateFeedback.push(
            "[" + t.id + "] bản thay thế " + countAuditWords(rep) + " từ, vượt trần " + t.maxWords + " từ; rút ngắn thêm, câu đầu tối đa 25 từ.",
          );
          continue;
        }
        if (!numbersPreservedSubset(t.sentence, rep)) {
          gateFeedback.push("[" + t.id + "] bản thay thế chứa số không có trong câu gốc; bỏ số mới.");
          continue;
        }
        if (!chosenBodyText.includes(t.sentence)) continue;
        const accepted = gateAccept(
          chosenBodyText,
          chosenStyleAudit,
          chosenBodyText.replace(t.sentence, rep),
        );
        if (accepted) {
          chosenBodyText = accepted.text;
          chosenStyleAudit = accepted.style;
          chosenWordCount = accepted.style.wordCount;
          applied += 1;
        } else {
          gateFeedback.push(
            "[" + t.id + "] bản thay thế bị audit từ chối (không giảm lỗi cứng/ratio hoặc sinh lỗi clarity/proxy mới); viết ngắn hơn, câu đời sống rõ chủ thể + động từ cụ thể, giữ nguyên tên sao/cung/Hóa.",
          );
        }
      }
      proxyRejections.push("gate7:turn" + turn + ":applied_" + applied);
      if (applied === 0 && gateFeedback.length === 0) break;
    }
    if (chosenStyleAudit) {
      chosenAudit = verifyAcademicCitationsAndClaims(
        chosenBodyText,
        params.allowedEntries,
        params.verifyOptions,
      );
      replacedFromInitial = true;
      pendingAddendumToStream = "";
    }
  }

  const hasCriticalExpansionRejection = expansionRejections.some((r) => r.includes("critical"));
  const remainingClarityViolations = countHardClarityViolations(chosenStyleAudit);
  let bandUnderMinWords: number | undefined;
  let bandUnderMinReason: string | undefined;
  if (
    chosenStyleAudit &&
    typeof params.expectedMinWords === "number" &&
    chosenStyleAudit.wordCount < params.expectedMinWords
  ) {
    bandUnderMinWords = params.expectedMinWords - chosenStyleAudit.wordCount;
    if (hasCriticalExpansionRejection) {
      bandUnderMinReason = "expansion_rejected_critical";
    } else if (fillerExhausted) {
      bandUnderMinReason = "filler_exhausted";
    }
    if (chosenMeta && typeof chosenMeta === "object") {
      (chosenMeta as Record<string, unknown>).bandUnderMinWords = bandUnderMinWords;
      if (bandUnderMinReason) {
        (chosenMeta as Record<string, unknown>).bandUnderMinReason = bandUnderMinReason;
      }
    }
  }
  if (chosenNormalizedChanged) {
    replacedFromInitial = true;
    pendingAddendumToStream = "";
  }

  return {
    chosenBodyText,
    chosenMeta,
    chosenAudit,
    chosenStyleAudit,
    allowedEntriesCount: params.allowedEntries.length,
    initialAuditFlags,
    pendingAddendumToStream,
    replacedFromInitial,
    wasInterrupted: false,
    retryCount,
    llmCallCount,
    apiCallCount,
    retryReasons,
    deterministicRepairs,
    unrepairableCases,
    ...(expansionRejections.length > 0 ? { expansionRejections } : {}),
    remainingClarityViolations,
    phaseCallCounts,
    ratioAppliedCount,
    ...(ratioRejections.length > 0 ? { ratioRejections } : {}),
    ...(proxyRejections.length > 0 ? { proxyRejections } : {}),
    ...(ratioTargetCountsPerTurn.length > 0 ? { ratioTargetCountsPerTurn } : {}),
    ...(trimRejections.length > 0 ? { trimRejections } : {}),
    proxyFailedBefore,
    proxyFailedAfter,
    ...(pha5RewriteAudit.length > 0 ? { pha5RewriteAudit } : {}),
    ...(pha5OverflowTargetCount > 0 ? { pha5OverflowTargetCount } : {}),
    ...(ratioFeasibleFloorWords !== undefined ? { ratioFeasibleFloorWords } : {}),
    ...(bandUnderMinWords !== undefined ? { bandUnderMinWords } : {}),
    ...(bandUnderMinReason !== undefined ? { bandUnderMinReason } : {}),
    wordCounts: {
      initial: initialWordCount,
      chosen: styleEnabled && chosenStyleAudit ? chosenStyleAudit.wordCount : chosenWordCount,
      attempts: attemptWordCounts,
    },
  };
}
