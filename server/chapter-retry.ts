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
  splitLongBulletsR02,
  splitLongSentencesR02,
  stripSelfHuaGlossOutsideBrackets,
} from "../src/lib/ziwei/chapter-normalize.ts";
import type { ZiweiChart } from "../src/lib/ziwei/types.ts";
import { CN_TO_VI_STAR, translatePalaceName, translateStarName } from "../src/lib/ziwei/vi-i18n.ts";
import { injectDeterministicCanCu } from "../src/lib/dossier-v3/can-cu-builder.ts";
import { repairClarityDeterministicFallback, splitCl05Deterministic } from "../src/lib/dossier-v3/cl-repair.ts";
import { STAR_PALACE_TOKENS_VI, splitSentences as splitMeasureSentences } from "../src/lib/dossier-v3/measure-spec.ts";
import {
  PROJECTED_FLOOR_WORDS_THRESHOLD,
  PROJECTED_TOTAL_WORDS_THRESHOLD,
  auditChapterStyle,
  buildStyleRetryAddendum,
  extractLongBulletTargets,
  isR04CausalStarSentence,
  measurePalaceR04Missing,
  extractLongSentencesOver60,
  isBadOpeningSentenceText,
  insertDeterministicR03MissingConclusions,
  insertDeterministicR04Reason,
  isGateBadOpeningPrefix,
  locateOpeningSentenceSpan,
  repairTuHoaWrongClaims,
  trimR03ConclusionsDeterministic,
  replaceOpeningSentenceSpan,
  trySplitOpeningSentenceDeterministic,
  repairR01R02Deterministic,
  type ChapterStyleAuditResult,
} from "./knowledge-base/style-audit.ts";

export const MAX_CHAPTER_LLM_CALLS = 10;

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
  retryReasons: ChapterRetryReason[];
  deterministicRepairs: DeterministicRepairRecord[];
  unrepairableCases: UnrepairableCriticalCase[];
  expansionRejections?: string[];
  remainingClarityViolations?: number;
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
  if (!splitRes.changed) {
    return { bodyText, splitApplied: false };
  }
  if (!compareFactTokenMultisets(bodyText, splitRes.text).ok) {
    return { bodyText, splitApplied: false };
  }
  const normalized = normalizeFn(splitRes.text);
  if (!compareFactTokenMultisets(bodyText, normalized.bodyText).ok) {
    return { bodyText, splitApplied: false };
  }
  return {
    bodyText: normalized.bodyText,
    bodyChangedByNormalization: normalized.bodyChangedByNormalization,
    splitApplied: true,
  };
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

function collectClarityTargets(
  bodyText: string,
  styleAudit: ChapterStyleAuditResult,
  maxItems = 12,
): U4bTargetItem[] {
  const seen = new Set<string>();
  const targets: U4bTargetItem[] = [];
  for (const v of styleAudit.clarityViolations) {
    if (seen.has(v.sentence)) continue;
    if (!bodyText.includes(v.sentence)) continue;
    seen.add(v.sentence);
    targets.push({
      kind: "clarity_sentence",
      originalText: v.sentence,
      wordCount: countAuditWords(v.sentence),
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

function collectUniquePalaceR04Sentences(text: string): Set<string> {
  const protectedSet = new Set<string>();
  const sections = text.split(/^(?=(?:#{2,3}\s*)?\d+\.\s*Cung\s+|###\s+Cung\s+)/mu);
  for (const sec of sections) {
    const sents = splitMeasureSentences(sec);
    const matched = sents.filter((s) => isR04CausalStarSentence(s));
    if (matched.length === 1) {
      protectedSet.add(matched[0].trim());
    }
  }
  return protectedSet;
}

function repairR03Deterministic(text: string): { text: string; changed: boolean } {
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
      if (sents.length <= 1) continue;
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

const PALACE_R04_LIFE_CLAUSE: Record<string, string> = {
  "mệnh cung": "bản mệnh hình thành khí chất cốt lõi và cách ứng xử chủ đạo trong công việc lẫn đời sống",
  "phụ mẫu": "nền tảng gia phong và mối quan hệ với bậc trưởng thượng có ảnh hưởng rõ đến lựa chọn cá nhân",
  "phúc đức": "đời sống tinh thần và nền nếp dòng họ tạo điểm tựa giúp đương số giữ sự an định nội tâm",
  "điền trạch": "chuyện nhà cửa, nơi an cư và tích lũy tài sản cố định mang dấu ấn riêng của cung này",
  "quan lộc": "con đường công danh, trách nhiệm nghề nghiệp và cách xử lý mục tiêu công việc mang nét đặc trưng",
  "giao hữu": "mạng lưới bạn bè, đồng nghiệp và đối tác hợp tác xung quanh tác động trực tiếp đến nhịp tiến triển",
  "thiên di": "môi trường bên ngoài, cơ hội đi lại và cách thích nghi xã hội định hình bước chuyển của đương số",
  "tật ách": "nhịp sinh hoạt, sức bền thể chất và phản ứng trước áp lực cần được theo dõi đều đặn",
  "tài bạch": "dòng tiền, thói quen quản lý thu chi và cách tạo nguồn thu mang sắc thái riêng biệt",
  "tử nữ": "chuyện con cái, thế hệ kế cận và các dự án tâm huyết đòi hỏi sự kiên nhẫn vun bồi",
  "phu thê": "đời sống hôn nhân, sự đồng hành và cách trao đổi giữa hai người tạo nên nhịp chung",
  "huynh đệ": "mối liên kết với anh chị em và cộng sự thân cận giữ vai trò quan trọng trong việc chia sẻ gánh vác",
};

function normalizePalaceKeyForR04(name: string): string {
  const clean = name.replace(/\s*(?:\([^)]*\)|\[[^\]]*\])/g, "").trim().toLowerCase();
  if (clean === "mệnh" || clean === "mệnh cung") return "mệnh cung";
  if (clean === "nô bộc" || clean === "giao hữu") return "giao hữu";
  return clean;
}

function ensurePalaceR04Deterministic(
  text: string,
  chart?: ZiweiChart,
): { text: string; changed: boolean } {
  if (!chart) return { text, changed: false };
  const missing = measurePalaceR04Missing(text);
  if (missing.length === 0) return { text, changed: false };
  let cur = text;
  let changed = false;
  for (const label of missing) {
    const normKey = normalizePalaceKeyForR04(label);
    const clause = PALACE_R04_LIFE_CLAUSE[normKey];
    if (!clause) continue;
    const palaceObj = chart.palaces.find(
      (pl) => normalizePalaceKeyForR04(translatePalaceName(pl.name)) === normKey,
    );
    if (!palaceObj) continue;
    const majors = palaceObj.stars.filter((st) => st.type === "major");
    let starVi = "";
    if (majors.length > 0) {
      starVi = translateStarName(majors[0].name);
    } else if (palaceObj.borrowedStars && palaceObj.borrowedStars.length > 0) {
      starVi = translateStarName(palaceObj.borrowedStars[0]);
    } else if (palaceObj.stars.length > 0) {
      starVi = translateStarName(palaceObj.stars[0].name);
    }
    if (!starVi) continue;
    const sampleSent = "Do " + starVi + " tọa thủ, " + clause + ".";
    const lines = cur.split(/\r?\n/);
    const cleanLabel = label.replace(/\s*(?:\([^)]*\)|\[[^\]]*\])/g, "").trim();
    const headingRe = new RegExp("^(?:#{2,3}\\s*)?(?:\\d+\\.\\s*)?Cung\\s+" + cleanLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "iu");
    const hIdx = lines.findIndex((l) => headingRe.test(l.trim()));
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
      if (/^(?:\*\*.*\*\*|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|>|\||\*Lưu ý:|[-*•]\s)/iu.test(tr)) continue;
      const sents = splitMeasureSentences(tr);
      if (sents.length >= 1) {
        sents.splice(1, 0, sampleSent);
        lines[i] = sents.join(" ");
        inserted = true;
        break;
      }
    }
    if (!inserted) {
      lines.splice(hIdx + 1, 0, sampleSent);
    }
    cur = lines.join("\n");
    changed = true;
  }
  return { text: cur, changed };
}

function splitStarCausalSentencesDeterministic(text: string): { text: string; changed: boolean } {
  const escapedToks = STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const spRe = new RegExp("(?<!\\p{L})(?:" + escapedToks.join("|") + ")(?!\\p{L})", "iu");
  const lines = text.split(/\r?\n/);
  let changed = false;
  for (let li = 0; li < lines.length; li += 1) {
    const tr = lines[li].trim();
    if (!tr) continue;
    if (/^(?:#{1,6}\s|\d+\.\s|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*Lưu ý:|>|\|)/iu.test(tr)) continue;
    const sents = splitMeasureSentences(tr);
    const outSents: string[] = [];
    for (const s of sents) {
      if (spRe.test(s) && countAuditWords(s) > 18) {
        const bm = s.match(/^(.*?)(?:,\s*(nên|vì|do)|;)\s+(.+)$/iu);
        if (bm && bm[1].trim().length >= 6 && bm[3].trim().length >= 6) {
          const left = bm[1].trim().replace(/[.!?…]+$/u, "") + ".";
          const conn = bm[2] ? bm[2].trim().toLowerCase() : "";
          const rawRight = bm[3].trim();
          const rightCap = conn
            ? conn.charAt(0).toUpperCase() + conn.slice(1) + " " + rawRight
            : rawRight.charAt(0).toUpperCase() + rawRight.slice(1);
          outSents.push(left, rightCap);
          changed = true;
          continue;
        }
      }
      outSents.push(s);
    }
    if (changed) {
      lines[li] = outSents.join(" ");
    }
  }
  return { text: changed ? lines.join("\n") : text, changed };
}

function applyRatioU4bItems(
  bodyText: string,
  targets: U4bTargetItem[],
  cleanedOutput: string,
): { candidateRaw: string; appliedCount: number } {
  const { replacements } = parseU4bBlocks(cleanedOutput, targets.length);
  if (replacements.size === 0) return { candidateRaw: bodyText, appliedCount: 0 };
  const escapedToks = STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const spGlobalRe = new RegExp("(?<!\\p{L})(?:" + escapedToks.join("|") + ")(?!\\p{L})", "giu");
  const sections = bodyText.split(/^(?=(?:#{2,3}\s*)?\d+\.\s*Cung\s+|###\s+Cung\s+)/mu);
  let cur = bodyText;
  let appliedCount = 0;
  for (let i = 0; i < targets.length; i += 1) {
    const rep = replacements.get(i)?.trim();
    const orig = targets[i].originalText;
    if (!rep || rep === orig || !cur.includes(orig)) continue;
    const origNums = (orig.match(/\d+(?:[.,]\d+)?/g) ?? []).sort();
    const repNums = (rep.match(/\d+(?:[.,]\d+)?/g) ?? []).sort();
    if (origNums.join("|") !== repNums.join("|")) continue;
    const origTags = (orig.match(/\[Nguồn:[^\]]*\]/giu) ?? []).sort();
    const repTags = (rep.match(/\[Nguồn:[^\]]*\]/giu) ?? []).sort();
    if (origTags.join("|") !== repTags.join("|")) continue;
    const origHuas = (orig.match(/Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)/giu) ?? []).map((x) => x.toLowerCase()).sort();
    const repHuas = (rep.match(/Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)/giu) ?? []).map((x) => x.toLowerCase()).sort();
    if (origHuas.join("|") !== repHuas.join("|")) continue;
    const origBright = (orig.match(/(?:thế mạnh|khá|trung bình|thế yếu)/giu) ?? []).map((x) => x.toLowerCase()).sort();
    const repBright = (rep.match(/(?:thế mạnh|khá|trung bình|thế yếu)/giu) ?? []).map((x) => x.toLowerCase()).sort();
    if (origBright.join("|") !== repBright.join("|")) continue;
    const sec = sections.find((s) => s.includes(orig)) ?? cur;
    const secAnchorText = sec
      .split(/\r?\n/)
      .filter((l) => /^(?:Căn cứ|Căn cứ ngắn):/iu.test(l.trim()) || isR04CausalStarSentence(l))
      .join(" ");
    const origSp = Array.from(new Set((orig.match(spGlobalRe) ?? []).map((x) => x.toLowerCase())));
    const repSpSet = new Set((rep.match(spGlobalRe) ?? []).map((x) => x.toLowerCase()));
    const droppedAllAnchored = origSp.every(
      (tok) => repSpSet.has(tok) || new RegExp("(?<!\\p{L})" + tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\p{L})", "iu").test(secAnchorText),
    );
    if (!droppedAllAnchored) continue;
    cur = cur.replace(orig, rep);
    appliedCount += 1;
  }
  return { candidateRaw: cur, appliedCount };
}

function applyDeterministicLifeFillers(
  inputText: string,
  inputStyle: ChapterStyleAuditResult,
  expectedMinWords: number,
  expectedMaxWords: number | undefined,
  styleAuditOptions: Parameters<typeof auditChapterStyle>[1],
): { text: string; styleAudit: ChapterStyleAuditResult; changed: boolean } {
  const lifeFillers = [
    "Hàng tuần, đương số dành 15 phút ghi lại 3 khoản thu chi lớn nhất và đối chiếu với kế hoạch tháng trước ngày 25.",
    "Trong công việc, đương số lập bảng việc cần hoàn thành theo tuần, ghi rõ người phối hợp và mốc bàn giao trước khi nhận thêm nhiệm vụ mới.",
    "Về sức khỏe và nhịp sinh hoạt, đương số duy trì giờ ngủ cố định trước 23 giờ và đi bộ 20 phút mỗi ngày để giữ thể lực ổn định.",
    "Khi trao đổi việc quan trọng với gia đình hoặc đối tác, đương số xác nhận lại lịch hẹn và trách nhiệm từng bên bằng tin nhắn rõ ràng trong ngày.",
    "Trước mỗi quyết định tài chính lớn hơn 10 triệu đồng, đương số đặt mốc kiểm tra lại dòng tiền sau 48 giờ và ghi rõ điều kiện dừng khi có biến động.",
    "Mỗi tháng một lần, đương số rà soát toàn bộ hợp đồng đang chạy, kiểm tra hạn thanh toán và lưu biên bản đối chiếu vào sổ theo dõi riêng.",
  ];
  let cur = inputText;
  let curStyle = inputStyle;
  let changed = false;
  for (const filler of lifeFillers) {
    if (curStyle.wordCount >= expectedMinWords) break;
    if (cur.includes(filler)) continue;
    const lines = cur.split(/\r?\n/);
    let insertIdx = lines.length;
    for (let li = 0; li < lines.length; li += 1) {
      const tr = lines[li].trim();
      if (/^##\s*Phụ lục\s+B[1-4]\b/iu.test(tr) || /^\*\s*Lưu ý(?:\s|:|$)/iu.test(tr)) {
        insertIdx = li;
        break;
      }
    }
    lines.splice(insertIdx, 0, "", filler);
    const candText = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    const candStyle = auditChapterStyle(candText, styleAuditOptions);
    if (
      candStyle.wordCount > curStyle.wordCount &&
      (typeof expectedMaxWords !== "number" || candStyle.wordCount <= expectedMaxWords) &&
      candStyle.clarityViolations.length <= curStyle.clarityViolations.length &&
      candStyle.omissionViolations.length <= curStyle.omissionViolations.length
    ) {
      cur = candText;
      curStyle = candStyle;
      changed = true;
    }
  }
  return { text: cur, styleAudit: curStyle, changed };
}

function trimChapterToMaxWordsDeterministic<TMeta>(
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
} {
  const openingSpan = locateOpeningSentenceSpan(inputText);
  const openingSentNorm = openingSpan ? openingSpan.sentence.trim() : "";
  const protectedR04 = collectUniquePalaceR04Sentences(inputText);
  const rawLines = inputText.split(/\r?\n/);
  const linePrefixes: string[] = [];
  const lineSentences: Array<string[] | null> = [];
  const candidates: Array<{ lineIdx: number; sentIdx: number; words: number; priority: number }> = [];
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
        (/^\d+\.\s+/.test(trimmed) && trimmed.split(/\s+/).length <= 10 && ![".", "!", "?", "…"].includes(trimmed.slice(-1))) ||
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
    for (let si = 0; si < sents.length; si += 1) {
      const s = sents[si];
      if (openingSentNorm && s === openingSentNorm) continue;
      if (protectedR04.has(s.trim())) continue;
      if (/\[Nguồn:/iu.test(s)) continue;
      const hasHardFact =
        /(?:thế mạnh|khá|trung bình|thế yếu|Hóa Lộc|Hóa Quyền|Hóa Khoa|Hóa Kỵ|tự hóa|mượn sao|Vô Chính Diệu)/iu.test(s) ||
        /\b(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)\s+(?:Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)\b/u.test(s);
      if (hasHardFact) continue;
      const wc = countAuditWords(s);
      if (wc < 2) continue;
      candidates.push({ lineIdx: li, sentIdx: si, words: wc, priority: /\d/.test(s) ? 1 : 0 });
    }
  }
  candidates.sort((a, b) => (a.priority - b.priority) || (b.words - a.words));
  const removedKeys = new Set<string>();
  let trimText = inputText;
  let trimAudit = inputAudit;
  let trimStyleAudit = inputStyle;
  let trimmedCount = 0;
  for (const cand of candidates) {
    if (trimStyleAudit.wordCount <= trimMaxW) break;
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
    const ok =
      !hasNewCritCode &&
      newCrit.length <= prevCrit.length &&
      candStyleAudit.clarityViolations.length <= trimStyleAudit.clarityViolations.length &&
      candStyleAudit.omissionViolations.length <= trimStyleAudit.omissionViolations.length &&
      candStyleAudit.palaceR04MissingCount <= trimStyleAudit.palaceR04MissingCount &&
      (!candStyleAudit.ch56R04Missing || trimStyleAudit.ch56R04Missing) &&
      candStyleAudit.tuHoaViolations <= trimStyleAudit.tuHoaViolations &&
      candStyleAudit.starPalaceSentenceWordRatio <= trimStyleAudit.starPalaceSentenceWordRatio &&
      candAudit.validCitationIds.length >= trimAudit.validCitationIds.length &&
      candStyleAudit.ch7HuaViolations <= trimStyleAudit.ch7HuaViolations &&
      candStyleAudit.missingCh8Sections.length <= trimStyleAudit.missingCh8Sections.length &&
      candStyleAudit.wordCount < trimStyleAudit.wordCount;
    if (ok) {
      trimText = candText;
      trimAudit = candAudit;
      trimStyleAudit = candStyleAudit;
      trimmedCount += 1;
    } else {
      removedKeys.delete(candKey);
    }
  }
  return {
    text: trimText,
    audit: trimAudit,
    styleAudit: trimStyleAudit,
    changed: trimmedCount > 0 && trimStyleAudit.wordCount < inputStyle.wordCount,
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
    const repaired = repairTuHoaWrongClaims(base.bodyText, {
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
  const initialAttempt = params.initialAttempt
    ? ((llmCallCount = 1), params.initialAttempt)
    : ((llmCallCount = 1),
      await params.executeAttempt({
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
  const reserveForBandConverge = styleEnabled && (typeof params.expectedMinWords === "number" || typeof params.expectedMaxWords === "number") ? 3 : 0;
  const reserveForClarity = styleEnabled ? 2 : 0;
  const reserveForRatio = styleEnabled && chosenStyleAudit && chosenStyleAudit.starPalaceRatioThreshold != null && chosenStyleAudit.starPalaceSentenceWordRatio > chosenStyleAudit.starPalaceRatioThreshold ? 2 : 0;
  const maxBeforeRatio = Math.max(1, MAX_CHAPTER_LLM_CALLS - reserveForRatio);
  const clarityLlmCeiling = Math.max(1, Math.min(maxBeforeRatio, MAX_CHAPTER_LLM_CALLS - reserveForBandConverge));
  const preBandLlmCeiling = Math.max(1, MAX_CHAPTER_LLM_CALLS - reserveForBandConverge - reserveForClarity);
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
          insertDeterministicR04Reason(chosenBodyText, {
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
      retryAttempt = await params.executeAttempt({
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
      citeAttempt = await params.executeAttempt({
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
          expAttempt = await params.executeAttempt({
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
        u3Attempt = await params.executeAttempt({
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
        u4bAttempt = await params.executeAttempt({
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
        "- Mỗi câu tư vấn <= 35 từ (mỗi vế sau ; <= 25 từ; dòng Khuyên <= 20 từ/vế).",
        "- Giữ nguyên 100% dữ kiện cứng: [Nguồn: ...], can-chi, năm/tuổi/số, tên sao, tên cung, độ sáng, Hóa.",
        "- Cấm mở đầu câu văn xuôi bằng \"Điểm cần lưu ý là\": viết thẳng cảnh báo kèm đối tượng và mốc cụ thể, hoặc chuyển thành câu hành động.",
        "- Lời khuyên văn bản/hợp tác phải nêu ít nhất 2 mục phải ghi (số tiền, hạn, điều kiện rút lui, người ký).",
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
        clAttempt = await params.executeAttempt({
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
        clStyleAudit.clarityViolations.length < chosenStyleAudit.clarityViolations.length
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
        omAttempt = await params.executeAttempt({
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
        w3Attempt = await params.executeAttempt({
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
    const y2Res = insertDeterministicR04Reason(chosenBodyText, {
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
  const y5LocalCeiling = reserveForBandConverge > 0 ? preBandLlmCeiling : MAX_CHAPTER_LLM_CALLS + 1;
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
        y5Attempt = await params.executeAttempt({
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
            "- Mỗi câu tư vấn <= 35 từ (mỗi vế dòng Khuyên <= 20 từ); số lượng và thời lượng viết dạng chữ số.",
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
            "- KHÔNG tự suy diễn sao/Tứ Hóa mới ngoài dữ kiện hiện có; mỗi câu tư vấn <= 35 từ (mỗi vế dòng Khuyên <= 20 từ).",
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
        bcAttempt = await params.executeAttempt({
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
      if (
        nextCritCount <= prevCritCount &&
        rAudit.validCitationIds.length >= chosenAudit.validCitationIds.length &&
        rStyleAudit.omissionViolations.length <= chosenStyleAudit.omissionViolations.length &&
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
      st.longSentenceCount === 0 &&
      st.clarityViolations.length === 0 &&
      st.omissionViolations.length === 0 &&
      (st.starPalaceRatioThreshold == null || st.starPalaceSentenceWordRatio <= st.starPalaceRatioThreshold);

    const runDeterministicGatePass = (inputText: string): {
      text: string;
      audit: ReturnType<typeof verifyAcademicCitationsAndClaims>;
      styleAudit: ChapterStyleAuditResult;
    } => {
      let cur = injectDeterministicCanCu(inputText, {
        chart: params.verifyOptions.chart,
        sectionId: params.verifyOptions.sectionId,
        chapterMode: params.chapterMode,
        periodContext: params.verifyOptions.periodContext,
      });

      const r012 = repairR01R02Deterministic(cur);
      if (r012.changed && compareFactTokenMultisets(cur, r012.text).ok) {
        cur = r012.text;
      }

      const clFb = repairClarityDeterministicFallback(cur, clarityOpts);
      if (clFb.changed) {
      if (clFb.changed) {
        cur = clFb.text;
        totalPoolSubstitutions += clFb.poolSubstitutions;
      }
      }

      const r03Fix = repairR03Deterministic(cur);
      if (r03Fix.changed) {
        cur = r03Fix.text;
      }

      const r04Fix = ensurePalaceR04Deterministic(cur, params.verifyOptions.chart);
      if (r04Fix.changed) {
        const r04Audit = auditChapterStyle(r04Fix.text, styleAuditOptions);
        const preR04Audit = auditChapterStyle(cur, styleAuditOptions);
        if (r04Audit.palaceR04MissingCount < preR04Audit.palaceR04MissingCount) {
          cur = r04Fix.text;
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
      }

      if (typeof params.expectedMinWords === "number" && curStyle.wordCount < params.expectedMinWords) {
        const filled = applyDeterministicLifeFillers(
          cur,
          curStyle,
          params.expectedMinWords,
          params.expectedMaxWords,
          styleAuditOptions,
        );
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

      return { text: cur, audit: curAudit, styleAudit: curStyle };
    };

    const pickBetterCandidate = (
      a: { text: string; audit: ReturnType<typeof verifyAcademicCitationsAndClaims>; styleAudit: ChapterStyleAuditResult },
      b: { text: string; audit: ReturnType<typeof verifyAcademicCitationsAndClaims>; styleAudit: ChapterStyleAuditResult },
    ) => {
      // Priority: (1) omissions, (2) clarity, (3) R-04, (4) star/palace ratio, (5) net band distance
      if (b.styleAudit.omissionViolations.length !== a.styleAudit.omissionViolations.length) {
        return b.styleAudit.omissionViolations.length < a.styleAudit.omissionViolations.length ? b : a;
      }
      if (b.styleAudit.clarityViolations.length !== a.styleAudit.clarityViolations.length) {
        return b.styleAudit.clarityViolations.length < a.styleAudit.clarityViolations.length ? b : a;
      }
      if (b.styleAudit.palaceR04MissingCount !== a.styleAudit.palaceR04MissingCount) {
        return b.styleAudit.palaceR04MissingCount < a.styleAudit.palaceR04MissingCount ? b : a;
      }
      if (Math.abs(b.styleAudit.starPalaceSentenceWordRatio - a.styleAudit.starPalaceSentenceWordRatio) > 1e-6) {
        return b.styleAudit.starPalaceSentenceWordRatio < a.styleAudit.starPalaceSentenceWordRatio ? b : a;
      }
      const distA = bandDistance(a.styleAudit.wordCount);
      const distB = bandDistance(b.styleAudit.wordCount);
      return distB < distA ? b : a;
    };

    let bestGateCand = runDeterministicGatePass(chosenBodyText);
    for (let gateRound = 1; gateRound <= 2 && !isFinalGateSatisfied(bestGateCand.styleAudit); gateRound += 1) {
      const passRes = runDeterministicGatePass(bestGateCand.text);
      bestGateCand = pickBetterCandidate(bestGateCand, passRes);
    }

    // B6-fix10: Deterministic split of long causal star sentences before LLM ratio pass
    const targetRatioCap = bestGateCand.styleAudit.starPalaceRatioThreshold ?? 0.21;
    if (bestGateCand.styleAudit.starPalaceSentenceWordRatio > targetRatioCap) {
      const splitRes = splitStarCausalSentencesDeterministic(bestGateCand.text);
      if (splitRes.changed) {
        const splitStyle = auditChapterStyle(splitRes.text, styleAuditOptions);
        const splitAudit = verifyAcademicCitationsAndClaims(splitRes.text, params.allowedEntries, params.verifyOptions);
        if (
          splitStyle.starPalaceSentenceWordRatio <= bestGateCand.styleAudit.starPalaceSentenceWordRatio &&
          splitStyle.omissionViolations.length <= bestGateCand.styleAudit.omissionViolations.length &&
          splitStyle.clarityViolations.length <= bestGateCand.styleAudit.clarityViolations.length &&
          splitStyle.palaceR04MissingCount <= bestGateCand.styleAudit.palaceR04MissingCount
        ) {
          bestGateCand = { text: splitRes.text, audit: splitAudit, styleAudit: splitStyle };
        }
      }
    }

    // Item 5: Star/palace sentence word ratio <= chapter threshold (up to 2 LLM calls)
    for (
      let ratioTry = 1;
      ratioTry <= 2 &&
      bestGateCand.styleAudit.starPalaceSentenceWordRatio > targetRatioCap &&
      maxRetries > 0 &&
      llmCallCount < MAX_CHAPTER_LLM_CALLS &&
      !(params.isAborted?.() ?? false);
      ratioTry += 1
    ) {
      const escapedToks = STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      const spRe = new RegExp("(?<!\\p{L})(?:" + escapedToks.join("|") + ")(?!\\p{L})", "iu");
      const rawLines = bestGateCand.text.split(/\r?\n/);
      const ratioTargets: U4bTargetItem[] = [];
      let seenHeading = false;
      let isFirstProseSentInSec = true;
      for (const ln of rawLines) {
        const tr = ln.trim();
        if (!tr) continue;
        if (/^(?:#{1,6}\s|\d+\.\s+)/u.test(tr)) {
          seenHeading = true;
          isFirstProseSentInSec = true;
          continue;
        }
        if (/^(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|\*Lưu ý:|>|\|)/iu.test(tr)) continue;
        const sents = splitMeasureSentences(tr);
        for (const s of sents) {
          if (seenHeading && isFirstProseSentInSec) {
            isFirstProseSentInSec = false;
            continue;
          }
          isFirstProseSentInSec = false;
          if (spRe.test(s)) {
            ratioTargets.push({ kind: "clarity_sentence", originalText: s, wordCount: countAuditWords(s) });
            if (ratioTargets.length >= 12) break;
          }
        }
        if (ratioTargets.length >= 12) break;
      }
      if (ratioTargets.length === 0) break;
      const ratioPrompt = [
        "[GIẢM TỈ LỆ TÊN SAO/CUNG TRONG VĂN XUÔI (<= " + targetRatioCap + ") — " + (params.verifyOptions.sectionId ?? params.chapterMode) + "]:",
        "Hãy viết lại CHỈ các câu dưới đây sang ngôn ngữ đời sống (công việc, tiền bạc, gia đình, sức khỏe), BỎ tên sao và tên cung (chỉ giữ tên sao/cung trong dòng Căn cứ và câu đầu mục):",
        "- Giữ nguyên ý nghĩa, con số, mốc thời gian, động từ hành vi cụ thể và thẻ [Nguồn: ...].",
        "- Mỗi câu <= 35 từ, đạt chuẩn rõ nghĩa (CL-01..CL-07).",
        "- Trả về đúng thứ tự theo định dạng [1] ..., [2] ...:",
        "",
        ...ratioTargets.map((item, idx) => "[" + (idx + 1) + "] " + item.originalText),
      ].join("\n");
      const rIdx = llmCallCount;
      llmCallCount += 1;
      let rAttempt: ChapterAttemptResult<TMeta>;
      try {
        rAttempt = await params.executeAttempt({
          prompt: ratioPrompt,
          attemptIndex: rIdx,
          reason: "style",
        });
      } catch (err) {
        rAttempt = { rawText: "", wasInterrupted: true, error: err };
      }
      if (rAttempt.wasInterrupted || rAttempt.error !== undefined || !rAttempt.rawText.trim()) break;
      const cleanedR = stripRewriteFences(rAttempt.rawText);
      const appliedR = applyRatioU4bItems(bestGateCand.text, ratioTargets, cleanedR);
      if (appliedR.appliedCount === 0) continue;
      const postRatio = runDeterministicGatePass(appliedR.candidateRaw);
      const wasInBand = bandDistance(bestGateCand.styleAudit.wordCount) === 0;
      const stillInBand = wasInBand
        ? bandDistance(postRatio.styleAudit.wordCount) === 0
        : bandDistance(postRatio.styleAudit.wordCount) <= bandDistance(bestGateCand.styleAudit.wordCount);
      if (
        postRatio.styleAudit.starPalaceSentenceWordRatio < bestGateCand.styleAudit.starPalaceSentenceWordRatio &&
        postRatio.styleAudit.omissionViolations.length <= bestGateCand.styleAudit.omissionViolations.length &&
        postRatio.styleAudit.clarityViolations.length <= bestGateCand.styleAudit.clarityViolations.length &&
        postRatio.styleAudit.palaceR04MissingCount <= bestGateCand.styleAudit.palaceR04MissingCount &&
        stillInBand
      ) {
        bestGateCand = postRatio;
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
    if (totalPoolSubstitutions > 0 && chosenMeta && typeof chosenMeta === "object") {
      (chosenMeta as Record<string, unknown>).clPoolSubstitutions = totalPoolSubstitutions;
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
    const injectedFinal = injectDeterministicCanCu(chosenBodyText, {
      chart: params.verifyOptions.chart,
      sectionId: params.verifyOptions.sectionId,
      chapterMode: params.chapterMode,
      periodContext: params.verifyOptions.periodContext,
    });
    const strippedMuc = injectedFinal.replace(/\[\[\/?MỤC\s+\d+\]\]/giu, "");
    let finalText = strippedMuc === chosenBodyText ? chosenBodyText : strippedMuc.replace(/\n{3,}/g, "\n\n").trim();
    let finalStyle = auditChapterStyle(finalText, styleAuditOptions);
    if (typeof params.expectedMinWords === "number" && finalStyle.wordCount < params.expectedMinWords) {
      const filledFinal = applyDeterministicLifeFillers(
        finalText,
        finalStyle,
        params.expectedMinWords,
        params.expectedMaxWords,
        styleAuditOptions,
      );
      if (filledFinal.changed) {
        finalText = filledFinal.text;
        finalStyle = filledFinal.styleAudit;
      }
    }
    if (finalText.trim() !== chosenBodyText.trim()) {
      chosenBodyText = finalText;
      chosenAudit = verifyAcademicCitationsAndClaims(finalText, params.allowedEntries, params.verifyOptions);
      replacedFromInitial = true;
      pendingAddendumToStream = "";
    }
    chosenStyleAudit = finalStyle;
    chosenWordCount = finalStyle.wordCount;
  }

  const hasCriticalExpansionRejection = expansionRejections.some((r) => r.includes("critical"));
  const remainingClarityViolations = countHardClarityViolations(chosenStyleAudit);
  if (
    chosenStyleAudit &&
    typeof params.expectedMinWords === "number" &&
    chosenStyleAudit.wordCount < params.expectedMinWords &&
    chosenMeta &&
    typeof chosenMeta === "object"
  ) {
    (chosenMeta as Record<string, unknown>).bandUnderMinWords =
      params.expectedMinWords - chosenStyleAudit.wordCount;
    if (hasCriticalExpansionRejection) {
      (chosenMeta as Record<string, unknown>).bandUnderMinReason =
        "expansion_rejected_critical";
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
    retryReasons,
    deterministicRepairs,
    unrepairableCases,
    ...(expansionRejections.length > 0 ? { expansionRejections } : {}),
    remainingClarityViolations,
    wordCounts: {
      initial: initialWordCount,
      chosen: styleEnabled && chosenStyleAudit ? chosenStyleAudit.wordCount : chosenWordCount,
      attempts: attemptWordCounts,
    },
  };
}
