import type { SiHua, ZiweiChart } from "../../src/lib/ziwei/types.ts";
import { detectSelfSihua, getSiHuaByStem, getYearStemIndex } from "../../src/lib/ziwei/sihua.ts";
import { VI_BRANCHES, VI_STEMS, translateBrightness, translatePalaceName, translateSiHua, translateStarName } from "../../src/lib/ziwei/vi-i18n.ts";
import { BRIGHTNESS_9_TO_4, type BrightnessLevel9Vi } from "../../src/lib/dossier-v3/brightness-map.ts";
import { CL_ACTION_VERBS } from "../../src/lib/dossier-v3/cl-dictionaries.ts";
import {
  lintClarity,
  type Cl00ReplacementLog,
  type ClarityRuleId,
  type ClarityViolation,
} from "./clarity-gate.ts";
import type { PeriodSiHuaImpact } from "../../src/lib/ziwei/yunxian-context.ts";
import {
  ALL_PALACE_NAMES,
  CH8_STAR_RE,
  CH8_STAR_SOURCE,
  PALACE_TO_CHAPTER,
  SECTION_EXPECTED_PALACES,
  canTransformNoiClause,
  resolveDaXianKyTargets,
} from "../../src/lib/ziwei/chapter-normalize.ts";
export { resolveDaXianKyTargets };
import { countAuditWords } from "./verifier.ts";
import { DOSSIER_V3_TOTAL_MAX_WORDS, DOSSIER_V3_TOTAL_MIN_WORDS } from "../../src/lib/dossier-v3/word-bands.ts";
import {
  STAR_PALACE_TOKENS_VI,
  countWords as countMeasureWords,
  splitSentences as splitMeasureSentences,
} from "../../src/lib/dossier-v3/measure-spec.ts";
import { DOSSIER_PALACE_GROUPS, getDossierDynamicYears } from "../../src/lib/ziwei/dossier-context.ts";

export const CHAPTER_MAP_EXPECTED_PALACES: Record<string, readonly string[]> = Object.fromEntries(
  Object.values(DOSSIER_PALACE_GROUPS).map((group) => [
    group.sectionId,
    group.palaceKeys.map((pk) => translatePalaceName(pk)),
  ]),
);

export const PROJECTED_TOTAL_WORDS_THRESHOLD = DOSSIER_V3_TOTAL_MAX_WORDS;
export const PROJECTED_FLOOR_WORDS_THRESHOLD = DOSSIER_V3_TOTAL_MIN_WORDS;

const STAR_PALACE_SENTENCE_RE = new RegExp(
  "(?<!\\p{L})(?:" +
    STAR_PALACE_TOKENS_VI.map((t) => t.replace(/[.*+?^()|[\]\\{}]/g, "\\&")).join("|") +
    ")(?!\\p{L})",
  "u",
);

export const STAR_PALACE_RATIO_THRESHOLDS: Record<string, number> = {
  quick_conclusion: 0.37,
  chapter_overview: 0.45,
  palaces_core: 0.36,
  palaces_family: 0.26,
  palaces_social_health: 0.30,
  year_current: 0.26,
  year_next: 0.19,
  horizon_5y: 0.16,
  horizon_10y: 0.16,
};

export function resolveStarPalaceRatioThreshold(
  sectionId?: string,
  chapterMode?: string,
): number | null {
  if (!sectionId) return null;
  if (sectionId in STAR_PALACE_RATIO_THRESHOLDS) {
    return STAR_PALACE_RATIO_THRESHOLDS[sectionId];
  }
  const yearMatch = /^year_(\d{4})$/.exec(sectionId);
  if (yearMatch) {
    const year = Number(yearMatch[1]);
    const dyn = getDossierDynamicYears();
    return year <= dyn.currentYear
      ? STAR_PALACE_RATIO_THRESHOLDS.year_current
      : STAR_PALACE_RATIO_THRESHOLDS.year_next;
  }
  if (chapterMode === "period") {
    return STAR_PALACE_RATIO_THRESHOLDS.year_current;
  }
  return null;
}

export function stripNetExcludedBlocks(text: string): string {
  const lines = text.split(/\r?\n/);
  const keptLines: string[] = [];
  let inPinBlock = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^>\s*📌\s*\*\*\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(trimmed)) {
      inPinBlock = true;
      continue;
    }
    if (/^\*\s*Lưu ý(?:\s|:|$)/iu.test(trimmed)) {
      break;
    }
    if (inPinBlock) {
      if (/^##\s+/u.test(trimmed)) {
        inPinBlock = false;
      } else {
        continue;
      }
    }
    keptLines.push(line);
  }
  return keptLines.join("\n");
}

export function measureStarPalaceSentenceWordRatio(
  text: string,
  wordCount: number,
): number {
  if (!text || wordCount <= 0) return 0;
  let starPalaceWords = 0;
  const netText = stripNetExcludedBlocks(text);
  const sentences = splitMeasureSentences(netText);
  for (const sent of sentences) {
    if (STAR_PALACE_SENTENCE_RE.test(sent)) {
      starPalaceWords += countMeasureWords(sent);
    }
  }
  return Number((starPalaceWords / wordCount).toFixed(4));
}
export function measureStarPalaceRatioBreakdown(
  text: string,
  gateDenominatorWords: number,
  gateRatio: number,
): {
  gateRatio: number;
  infoRatio: number;
  proseStarWords: number;
  canCuStarWords: number;
  leakedPinStarWords: number;
  gateDenominatorWords: number;
  infoDenominatorWords: number;
} {
  if (!text) {
    return {
      gateRatio,
      infoRatio: 0,
      proseStarWords: 0,
      canCuStarWords: 0,
      leakedPinStarWords: 0,
      gateDenominatorWords,
      infoDenominatorWords: 0,
    };
  }
  const netText = stripNetExcludedBlocks(text);
  let proseStarWords = 0;
  let canCuStarWords = 0;
  let leakedPinStarWords = 0;
  const proseLines: string[] = [];
  const canCuLines: string[] = [];
  const leakedPinLines: string[] = [];
  for (const line of netText.split(/\r?\n/)) {
    const t = line.trim();
    if (/^(?:>\s*)?📌/u.test(t) || /Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(t)) {
      leakedPinLines.push(line);
    } else if (/^(?:[-*]\s*)?Căn cứ(?:\s+ngắn)?:/iu.test(t)) {
      canCuLines.push(line);
    } else {
      proseLines.push(line);
    }
  }
  for (const s of splitMeasureSentences(proseLines.join("\n"))) {
    if (STAR_PALACE_SENTENCE_RE.test(s)) proseStarWords += countMeasureWords(s);
  }
  for (const s of splitMeasureSentences(canCuLines.join("\n"))) {
    if (STAR_PALACE_SENTENCE_RE.test(s)) canCuStarWords += countMeasureWords(s);
  }
  for (const s of splitMeasureSentences(leakedPinLines.join("\n"))) {
    if (STAR_PALACE_SENTENCE_RE.test(s)) leakedPinStarWords += countMeasureWords(s);
  }
  const withoutLuuY: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\*\s*Lưu ý(?:\s|:|$)/iu.test(line.trim())) break;
    withoutLuuY.push(line);
  }
  const infoText = withoutLuuY.join("\n");
  const infoDenominatorWords = countAuditWords(infoText);
  let infoStarWords = 0;
  for (const s of splitMeasureSentences(infoText)) {
    if (STAR_PALACE_SENTENCE_RE.test(s)) infoStarWords += countMeasureWords(s);
  }
  const infoRatio =
    infoDenominatorWords > 0
      ? Number((infoStarWords / infoDenominatorWords).toFixed(4))
      : 0;
  return {
    gateRatio,
    infoRatio,
    proseStarWords,
    canCuStarWords,
    leakedPinStarWords,
    gateDenominatorWords,
    infoDenominatorWords,
  };
}

export interface ChapterStyleAuditOptions {
  sectionId?: string;
  chapterMode?: string;
  expectedMinWords?: number;
  expectedMaxWords?: number;
  projectedTotalWords?: number;
  chart?: ZiweiChart;
  /** 5 năm kỳ vọng ở §3 ch.8 (mặc định suy từ chart: [2031..2035] tương ứng nửa sau thập kỷ 2026–2035). */
  expectedHorizon10yYears?: number[];
  /** Cờ test mutation: tắt từng quy tắc CL (CL-00..CL-08). */
  disabledClarityRules?: Set<ClarityRuleId>;
  /** Cờ test mutation: tắt cổng chống bỏ sót dữ kiện cứng 1.4. */
  disableOmissionGate?: boolean;
}

export interface OmissionViolationDetail {
  palace: string;
  missingItem: string;
}

export interface Ch8ChecklistViolationDetail {
  item: string;
  reason: string;
}

export interface R05MatchDetail {
  term: string;
  preview: string;
}

export interface R03ViolationDetail {
  palace: string;
  reason: string;
}

export interface KyLabelViolationDetail {
  linePreview: string;
  reason: string;
}

export interface RepeatedSentenceDetail {
  sentence: string;
  count: number;
}

export interface TuHoaViolationDetail {
  sentencePreview: string;
  starName: string;
  hua: string;
  reason: string;
}

export interface ChapterStyleAuditResult {
  openingWordCount: number;
  openingPreview: string;
  r01Violations: number;
  maxSentenceWords: number;
  longSentenceCount: number;
  longSentencePreviews: string[];
  longBulletCount: number;
  longBulletSentenceCount: number;
  maxBulletWords: number;
  longBulletPreviews: string[];
  maxParagraphWords: number;
  longParagraphCount: number;
  r03Violations: number;
  r03ViolationDetails: R03ViolationDetail[];
  r05Violations: number;
  r05Matches: R05MatchDetail[];
  missingCh8Sections: number[];
  wordCount: number;
  isTooShort: boolean;
  isTooLong: boolean;
  bracketTagCount: number;
  kyLinesS3: string[];
  allowedKyLines: number;
  kyLabelViolations: KyLabelViolationDetail[];
  tuHoaViolations: number;
  tuHoaViolationDetails: TuHoaViolationDetail[];
  tuHoaEllipticalCount?: number;
  ch7HuaViolations: number;
  ch7HuaViolationDetails: Ch7HuaViolationDetail[];
  ch7TableYears: number[];
  ch7R04Count: number;
  repeatedSentenceViolations: RepeatedSentenceDetail[];
  ch8R04PassedCount: number;
  ch8R04ExpectedCount: number;
  ch8R04MissingYears: number[];
  palaceR04MissingCount: number;
  palaceR04MissingPalaces: string[];
  ch56R04Missing: boolean;
  clarityViolations: ClarityViolation[];
  clarityWarnings: ClarityViolation[];
  cl00ReplacementCount: number;
  cl00Logs: Cl00ReplacementLog[];
  cl00RewriteRecommended: boolean;
  omissionViolations: OmissionViolationDetail[];
  missingPalaceSections: string[];
  starPalaceRatioBreakdown?: {
    gateRatio: number;
    infoRatio: number;
    proseStarWords: number;
    canCuStarWords: number;
    leakedPinStarWords: number;
    gateDenominatorWords: number;
    infoDenominatorWords: number;
  };
  ch8ChecklistViolations: Ch8ChecklistViolationDetail[];
  starPalaceSentenceWordRatio: number;
  starPalaceRatioThreshold: number | null;
  styleScore: number;
  passed: boolean;
}

export interface Ch7HuaViolationDetail {
  year: number;
  hua: string;
  count: number;
  wordCount: number;
  otherHuas: string[];
}

const CH1_TO_6_SECTIONS = new Set([
  "quick_conclusion",
  "chapter_overview",
  "palaces_core",
  "palaces_family",
  "palaces_social_health",
  "year_2026",
  "year_2027",
]);

/**
 * C4 (Gói 4): Bộ đếm dòng Kỳ chuẩn duy nhất theo luật S3 (gap_supplement.py:66-78).
 */
export function extractKyLinesS3(text: string): string[] {
  const result: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(">")) continue;
    const hasFourSiHua =
      line.includes("Hóa Lộc") &&
      line.includes("Hóa Quyền") &&
      line.includes("Hóa Khoa") &&
      line.includes("Hóa Kỵ");
    const hasDaXian =
      line.includes("Đại Hạn") ||
      line.includes("đại hạn") ||
      line.includes("Đại hạn");
    const isExcluded =
      line.includes("tiên thiên") ||
      line.includes("bản mệnh") ||
      line.includes("Tứ Hóa tiên thiên");
    if (hasFourSiHua && hasDaXian && !isExcluded) {
      result.push(line);
    }
  }
  return result;
}

function getAllowedKyLinesForSection(
  sectionId?: string,
  chart?: ZiweiChart,
): number {
  if (!sectionId || !CH1_TO_6_SECTIONS.has(sectionId)) return 999;
  if (sectionId === "quick_conclusion" || sectionId === "chapter_overview") return 0;
  if (sectionId === "year_2026" || sectionId === "year_2027") return 0;
  const sectionToChapter: Record<string, number> = {
    palaces_core: 2,
    palaces_family: 3,
    palaces_social_health: 4,
  };
  const ch = sectionToChapter[sectionId];
  const targets = resolveDaXianKyTargets(chart);
  let allowed = 0;
  if (targets.currentChapter !== null && ch === targets.currentChapter) {
    allowed += 1;
  }
  if (targets.nextChapter !== null && ch === targets.nextChapter) {
    allowed += 1;
  }
  return allowed;
}

const PALACE_NAME_ALT = [...ALL_PALACE_NAMES]
  .sort((a, b) => b.length - a.length)
  .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");

const KY_GOVERNING_PALACE_RE = new RegExp(
  `(?:đóng[^\\n,;]*?tại\\s+(?:cung\\s+)?|chuyển\\s+dịch\\s+vào\\s+cung\\s+|(?:đóng|tọa|ở|tại)\\s+(?:tại\\s+)?(?:cung\\s+)?)(${PALACE_NAME_ALT})(?!\\p{L})`,
  "iu",
);

export function extractKySentencesForLabelAudit(text: string): string[] {
  const result: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(">") || line.startsWith("|")) continue;
    const sents = line.split(/(?<=[.!?…])\s+/u).filter(Boolean);
    for (const sent of sents) {
      const hasAge = /\d{1,3}\s*[–-]\s*\d{1,3}\s*tuổi/u.test(sent);
      if (!hasAge) continue;
      const hasDaXianOrLabel =
        /đại\s+hạn/iu.test(sent) || /hiện\s+tại|kế\s+tiếp/iu.test(sent);
      if (hasDaXianOrLabel) {
        result.push(sent.trim());
      }
    }
  }
  return result;
}

function normalizePalaceAlias(name: string): string {
  const n = name.trim();
  if (n === "Mệnh") return "Mệnh Cung";
  if (n === "Nô Bộc") return "Giao Hữu";
  return n;
}

function measureKyLabelViolations(
  kyLines: string[],
  chart?: ZiweiChart,
  s3LineSet?: Set<string>,
): KyLabelViolationDetail[] {
  if (kyLines.length === 0 || !chart) return [];
  const targets = resolveDaXianKyTargets(chart);
  if (!targets.currentAgeRange && !targets.nextAgeRange && !targets.currentPalaceVi && !targets.nextPalaceVi) {
    return [];
  }
  const violations: KyLabelViolationDetail[] = [];
  const curPalaceNorm = targets.currentPalaceVi ? normalizePalaceAlias(targets.currentPalaceVi) : null;
  const nextPalaceNorm = targets.nextPalaceVi ? normalizePalaceAlias(targets.nextPalaceVi) : null;

  for (const line of kyLines) {
    const isS3Line = s3LineSet ? s3LineSet.has(line) : true;
    const clauses = line.split(/[;,]/u).map((c) => c.trim()).filter(Boolean);
    let lineFlagged = false;

    for (const clause of clauses) {
      const ageMatch = clause.match(/(\d{1,3})\s*[–-]\s*(\d{1,3})\s*tuổi/u);
      const extractedAge = ageMatch ? `${ageMatch[1]}–${ageMatch[2]}` : null;
      const palaceMatch = clause.match(KY_GOVERNING_PALACE_RE);
      const extractedPalace = palaceMatch ? normalizePalaceAlias(palaceMatch[1]) : null;

      const hasCurrentLabel = /hiện\s+tại/iu.test(clause);
      const hasNextLabel = /kế\s+tiếp/iu.test(clause);

      if (hasCurrentLabel && !hasNextLabel) {
        if (extractedAge && targets.nextAgeRange && extractedAge === targets.nextAgeRange && extractedAge !== targets.currentAgeRange) {
          violations.push({
            linePreview: line.slice(0, 90),
            reason: `Ghi nhãn "hiện tại" nhưng khoảng tuổi (${extractedAge}) là của Đại Hạn kế tiếp (hiện tại là ${targets.currentAgeRange ?? "không rõ"})`,
          });
          lineFlagged = true;
          break;
        }
        if (extractedPalace && nextPalaceNorm && extractedPalace === nextPalaceNorm && extractedPalace !== curPalaceNorm) {
          violations.push({
            linePreview: line.slice(0, 90),
            reason: `Ghi nhãn "hiện tại" nhưng cung chủ quản (${extractedPalace}) là của Đại Hạn kế tiếp`,
          });
          lineFlagged = true;
          break;
        }
        if (
          extractedAge &&
          (targets.currentAgeRange || targets.nextAgeRange) &&
          extractedAge !== targets.currentAgeRange &&
          extractedAge !== targets.nextAgeRange
        ) {
          violations.push({
            linePreview: line.slice(0, 90),
            reason: `Khoảng tuổi (${extractedAge}) không khớp Đại Hạn hiện tại (${targets.currentAgeRange ?? "?"}) hay kế tiếp (${targets.nextAgeRange ?? "?"})`,
          });
          lineFlagged = true;
          break;
        }
      }

      if (hasNextLabel && !hasCurrentLabel) {
        if (extractedAge && targets.currentAgeRange && extractedAge === targets.currentAgeRange && extractedAge !== targets.nextAgeRange) {
          violations.push({
            linePreview: line.slice(0, 90),
            reason: `Ghi nhãn "kế tiếp" nhưng khoảng tuổi (${extractedAge}) là của Đại Hạn hiện tại (kế tiếp là ${targets.nextAgeRange ?? "không rõ"})`,
          });
          lineFlagged = true;
          break;
        }
        if (extractedPalace && curPalaceNorm && extractedPalace === curPalaceNorm && extractedPalace !== nextPalaceNorm) {
          violations.push({
            linePreview: line.slice(0, 90),
            reason: `Ghi nhãn "kế tiếp" nhưng cung chủ quản (${extractedPalace}) là của Đại Hạn hiện tại`,
          });
          lineFlagged = true;
          break;
        }
        if (
          extractedAge &&
          (targets.currentAgeRange || targets.nextAgeRange) &&
          extractedAge !== targets.currentAgeRange &&
          extractedAge !== targets.nextAgeRange
        ) {
          violations.push({
            linePreview: line.slice(0, 90),
            reason: `Khoảng tuổi (${extractedAge}) không khớp Đại Hạn hiện tại (${targets.currentAgeRange ?? "?"}) hay kế tiếp (${targets.nextAgeRange ?? "?"})`,
          });
          lineFlagged = true;
          break;
        }
      }
    }

    if (!lineFlagged && isS3Line) {
      const ageMatch = line.match(/(\d{1,3})\s*[–-]\s*(\d{1,3})\s*tuổi/u);
      const extractedAge = ageMatch ? `${ageMatch[1]}–${ageMatch[2]}` : null;
      if (
        extractedAge &&
        (targets.currentAgeRange || targets.nextAgeRange) &&
        extractedAge !== targets.currentAgeRange &&
        extractedAge !== targets.nextAgeRange
      ) {
        violations.push({
          linePreview: line.slice(0, 90),
          reason: `Khoảng tuổi (${extractedAge}) không khớp Đại Hạn hiện tại (${targets.currentAgeRange ?? "?"}) hay kế tiếp (${targets.nextAgeRange ?? "?"})`,
        });
      }
    }
  }

  return violations;
}

function isBulletLine(trimmed: string): boolean {
  return (
    trimmed.startsWith("- ") ||
    trimmed.startsWith("* ") ||
    /^\d+\.\s+\*\*/.test(trimmed)
  );
}

function isNonProseLine(trimmed: string): boolean {
  if (!trimmed) return true;
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("|") ||
    trimmed.startsWith(">") ||
    trimmed.startsWith("- ") ||
    trimmed.startsWith("* ") ||
    trimmed === "---" ||
    trimmed === "***" ||
    trimmed === "___" ||
    /^\d+\.\s+\*\*/.test(trimmed)
  ) {
    return true;
  }
  return false;
}

function isStandaloneAnchorLine(trimmed: string): boolean {
  return trimmed === "***" || trimmed === "---" || trimmed === "___";
}

export interface OpeningSentenceSpan {
  lineIndex: number;
  leadQuestionPrefix: string;
  sentence: string;
  restOfLine: string;
  words: number;
  preview: string;
}

function isBoldSubheadingOnly(s: string): boolean {
  if (!(s.startsWith("**") && s.endsWith("**"))) return false;
  const inner = s.slice(2, -2).trim();
  if (!inner) return true;
  if (/^(?:\d+|[IVXLCDM]+|[A-Z])\.\s+/u.test(inner)) return true;
  const hasEndPunct = /[.!?…]$/.test(inner);
  const wc = countAuditWords(inner.replace(/[.!?…]+$/, "").trim());
  return !(hasEndPunct && wc > 5);
}

export function locateOpeningSentenceSpan(text: string): OpeningSentenceSpan | null {
  const lines = text.split(/\r?\n/);
  let lineIndex = -1;
  let firstProse = "";
  for (let i = 0; i < lines.length; i += 1) {
    const s = lines[i].trim();
    if (
      !s ||
      s.startsWith("#") ||
      /^\d+\.\s*Cung\s+/iu.test(s) ||
      s.startsWith("Đọc trong") ||
      isBoldSubheadingOnly(s) ||
      s.startsWith("|") ||
      s.startsWith("- ") ||
      s.startsWith("* ") ||
      s === "---" ||
      s === "***" ||
      s === "___"
    ) {
      continue;
    }
    lineIndex = i;
    firstProse = s;
    break;
  }
  if (lineIndex === -1 || !firstProse) return null;

  const leadMatch = firstProse.match(/^([^.!?]+\?\s+)(.+)$/);
  let leadQuestionPrefix = "";
  let targetBody = firstProse;
  if (leadMatch && countAuditWords(leadMatch[1].replace(/\?\s*$/, "")) <= 2) {
    leadQuestionPrefix = leadMatch[1];
    targetBody = leadMatch[2];
  }

  const endMatch = targetBody.match(/[.!?]+/);
  const sentence = endMatch && endMatch.index !== undefined
    ? targetBody.slice(0, endMatch.index + endMatch[0].length).trim()
    : targetBody.trim();
  const restOfLine = endMatch && endMatch.index !== undefined
    ? targetBody.slice(endMatch.index + endMatch[0].length)
    : "";

  const sentenceNoPunct = sentence.replace(/[.!?]+$/, "").trim();
  return {
    lineIndex,
    leadQuestionPrefix,
    sentence,
    restOfLine,
    words: countAuditWords(sentenceNoPunct),
    preview: sentenceNoPunct.slice(0, 90),
  };
}

export function isBadOpeningSentenceText(sentence: string): boolean {
  const first30 = sentence.trim().split(/\s+/u).slice(0, 30).join(" ");
  if (!first30) return false;
  return /^(?:Trong\s+Tử\s+Vi(?:\s+Đẩu\s+Số)?\s*,\s*)?[^,.!?]{1,60}\s+(?:là|được\s+định\s+nghĩa(?:\s+là)?)(?!\p{L})/iu.test(
    first30,
  );
}

export function isGateBadOpeningPrefix(sentence: string): boolean {
  const first40 = sentence.trim().slice(0, 40);
  if (!first40) return false;
  return /(?:Xét về|Về mặt|Nhìn chung)/u.test(first40);
}

export function replaceOpeningSentenceSpan(text: string, replacement: string): string {
  const span = locateOpeningSentenceSpan(text);
  if (!span) return text;
  const lines = text.split(/\r?\n/);
  const cleanRep = replacement.trim();
  const sep = span.restOfLine && span.restOfLine.trim() !== "**" && !/^\s/.test(span.restOfLine) ? " " : "";
  lines[span.lineIndex] = `${span.leadQuestionPrefix}${cleanRep}${sep}${span.restOfLine}`.trimEnd();
  return lines.join("\n");
}

const X1_PREDICATE_RE =
  /(?<!\p{L})(?:là|có|mang|giúp|tạo|khiến|gặp|chứa|tọa thủ|tọa|đóng tại|đóng|đặt|hội tụ|hội|xung|chiếu|nhập|gánh|chịu|nằm|xuất hiện|hình thành|đòi hỏi|thường|sẽ|đã|được|thể hiện|phản ánh|thúc đẩy|mở ra|đem lại|dẫn đến|làm|giữ|bảo|sinh|khắc|vướng|trải|bước|chuyển|hóa|tác động|ảnh hưởng|hỗ trợ|nhắc nhở|yêu cầu|tập trung|gây ra|mở|khởi|định hình|quyết định|chi phối|tăng|giảm|đẩy|kích hoạt|phát huy|bộc lộ|nhấn mạnh|vô chính diệu|an tại|mượn sao|mượn)(?!\p{L})/iu;

const X1_TIER_C_RESCUE_RE =
  /^(?:kết hợp(?:\s+(?:cùng|với))?|cùng với|bao gồm)(?!\p{L})/iu;

const X1_TIER_C_EXCLUDE_RE =
  /^(?:kết hợp|cùng với|cùng|bao gồm|gồm|tức là|tức|như|qua đó|từ đó|trong đó|nhằm|để)(?!\p{L})/iu;

// Thất Sát vắng trong CH8_STAR_SOURCE dùng chung; bổ sung cục bộ cho tách
// mở đầu R-01 (ca ch.6 run3) mà không đổi regex sao ở nơi khác.
const X1_STAR_SOURCE = `(?:${CH8_STAR_SOURCE}|Thất Sát)`;
const X1_TIER_A_STAR_RE = new RegExp(
  `^(?:sao\\s+)?(?:${X1_STAR_SOURCE})(?!\\p{L})`,
  "iu",
);

const X1_LEFT_END_STAR_RE = new RegExp(
  `(?<!\\p{L})(?:${X1_STAR_SOURCE})(?:\\s*\\[[^\\]]+\\])?$`,
  "iu",
);

const X1_TIER_A_SUBJECT_RE =
  /^(?:cung\s+[\p{L}\s]{1,20}|bản cung|bản chất|đương số|bản mệnh|mệnh chủ|chính tinh|phụ tinh|vận hạn|đại hạn|lưu niên|giai đoạn|năm\s+\d{4}|chương này|tình hình|sự kết hợp|cấu trúc|bố cục|trọng tâm|xu hướng|nền tảng|trục)(?!\p{L})/iu;

const X1_DUONG_SO_VERB_RE =
  /^(?:lại\s+(?:thêm|gặp)|chịu|hạn\s+chế|tránh|ưu\s+tiên|hướng\s+tới|giúp\s+ích)(?!\p{L})/iu;

const X1_DUONG_SO_HUMAN_VERB_RE =
  /^(?:chịu|hạn\s+chế|tránh|ưu\s+tiên|hướng\s+tới|giúp\s+ích)(?!\p{L})/iu;

const X1_TIER_B_VERB_RE =
  /^(?:là|có|mang|giúp|tạo|khiến|gặp|chứa|tọa|đóng|hội|xung|chiếu|nhập|gánh|chịu|nằm|xuất hiện|hình thành|thể hiện|phản ánh|thúc đẩy|mở ra|đem lại|dẫn đến|làm|giữ|tác động|ảnh hưởng|hỗ trợ|yêu cầu|tập trung|gây ra|mở|khởi|định hình|quyết định|chi phối|tăng|giảm|đẩy|kích hoạt|phát huy|bộc lộ|nhấn mạnh|mượn)(?!\p{L})/iu;

const X1_DIEU_NAY_VERB_RE = /^(?:đòi\s+hỏi|đánh\s+dấu)(?!\p{L})/iu;

const X1_CHI_PHOI_PREP_RE =
  /^dưới\s+sự\s+(?:chi\s+phối|tác\s+động|ảnh\s+hưởng)\s+của(?!\p{L})/iu;

const X1_TIER_B_PREP_RE = /^(?:tại|ở)(?!\p{L})/iu;

const X1_LEFT_PALACE_SUBJECT_RE = new RegExp(
  `(?:^|[,\\s])cung\\s+(?:${PALACE_NAME_ALT}|lưu\\s+[\\p{L}\\s]{1,20})(?!\\p{L})`,
  "iu",
);

const X1_CUNG_NAY_VERB_RE = new RegExp(
  `^(?:thủ\\s+(?:chính\\s+tinh|phụ\\s+tinh|sao\\b|${CH8_STAR_SOURCE})|lại\\s+(?:gặp|thêm|có|mang|chịu|đóng|hóa)|hội|gặp\\s+(?:sao\\b|phụ\\s+tinh|chính\\s+tinh|${CH8_STAR_SOURCE})|đóng\\s+vai\\s+trò|chịu|báo\\s+hiệu|thể\\s+hiện|phản\\s+ánh|cho\\s+thấy|gợi\\s+mở|tạo\\s+nên|mang\\s+lại)(?!\\p{L})`,
  "iu",
);

const X1_KHI_FORBIDDEN_PREV_RE = /^(?:sau|trong|trước|đến|từ|mỗi|ngay)$/iu;

export interface DeterministicOpeningSplitResult {
  text: string;
  changed: boolean;
  insertedDieuNay: boolean;
  insertedCungNay: boolean;
  insertedDuongSo: boolean;
  insertedTimePrefixWords: number;
  droppedConjunctionWords: number;
  leftWords: number;
  rightWords: number;
}

const R01_SUBORD_OR_PREP_LEAD_RE =
  /^(?:nhờ|do|vì|bởi|nếu|khi|tuy|dù|mặc\s+dù|để|nhằm|tại|trong|trên|theo|qua|với|cùng|của|nơi|mà|sau\s+khi|trước\s+khi)(?!\p{L})/iu;
const R01_SUBJECT_LEAD_RE = new RegExp(
  "^(?:" +
    "đương\\s+số|người|bạn|gia\\s+đình|cha\\s+mẹ|vợ\\s+chồng|con\\s+cái|" +
    "tài\\s+chính|công\\s+việc|sự\\s+nghiệp|sức\\s+khỏe|quan\\s+hệ|" +
    "vận\\s+trình|giai\\s+đoạn|năm|đại\\s+hạn|lưu\\s+niên|thời\\s+điểm|" +
    "điều\\s+này|việc\\s+này|cách\\s+cục|bố\\s+cục|nền\\s+tảng|xu\\s+hướng|" +
    "cung\\s+|" +
    STAR_PALACE_TOKENS_VI.map((t) => t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") +
  ")(?!\\p{L})",
  "iu",
);

const R01_HUMAN_VERB_LEAD_RE =
  /^(?:duy\s+trì|mở\s+rộng|phát\s+triển|quản\s+lý|xây\s+dựng|nâng\s+cao|cải\s+thiện|mang|giúp|tạo|khiến|đem\s+lại|dẫn\s+đến|thúc\s+đẩy|yêu\s+cầu|tập\s+trung|gây\s+ra|mở\s+ra|định\s+hình|quyết\s+định|chi\s+phối|tăng|giảm|đẩy|kích\s+hoạt|phát\s+huy|bộc\s+lộ|nhấn\s+mạnh)(?!\p{L})/iu;

function isPredicateVerbLeadByExclusion(clause: string): boolean {
  const tr = clause.trim();
  if (!tr) return false;
  if (R01_SUBORD_OR_PREP_LEAD_RE.test(tr)) return false;
  if (R01_SUBJECT_LEAD_RE.test(tr)) return false;
  return R01_HUMAN_VERB_LEAD_RE.test(tr);
}

export function trySplitOpeningSentenceDeterministic(
  text: string,
): DeterministicOpeningSplitResult {
  const span = locateOpeningSentenceSpan(text);
  if (!span || span.words <= 30) {
    return { text, changed: false, insertedDieuNay: false, insertedCungNay: false, insertedDuongSo: false, insertedTimePrefixWords: 0, droppedConjunctionWords: 0, leftWords: span?.words ?? 0, rightWords: 0 };
  }

  const rawSent = span.sentence.trim();
  const isBoldWrapped = rawSent.startsWith("**") && span.restOfLine.trim() === "**";
  const unwrappedSent = isBoldWrapped ? rawSent.slice(2).trimStart() : rawSent;
  const endPunctMatch = unwrappedSent.match(/([.!?…]+)$/u);
  const endPunct = endPunctMatch ? endPunctMatch[1] : ".";
  const sentNoPunct = endPunctMatch
    ? unwrappedSent.slice(0, unwrappedSent.length - endPunct.length).trim()
    : unwrappedSent;

  const origBad = isBadOpeningSentenceText(rawSent);
  const candidates: Array<{
    score: number;
    leftDist: number;
    newLeft: string;
    newRight: string;
    insertedDieuNay: boolean;
    insertedCungNay: boolean;
    insertedDuongSo: boolean;
    insertedTimePrefixWords: number;
    droppedConjunctionWords: number;
    leftWords: number;
    rightWords: number;
  }> = [];

  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < sentNoPunct.length; i += 1) {
    const ch = sentNoPunct[i];
    if (ch === "(") {
      parenDepth += 1;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth -= 1;
      continue;
    }
    if (ch === "[") {
      bracketDepth += 1;
      continue;
    }
    if (ch === "]") {
      if (bracketDepth > 0) bracketDepth -= 1;
      continue;
    }
    if (parenDepth > 0 || bracketDepth > 0) {
      continue;
    }
    const isComma = ch === "," && i + 1 < sentNoPunct.length && /\s/.test(sentNoPunct[i + 1]);
    const isKhi =
      !isComma &&
      /\s/.test(ch) &&
      /^khi\s+/iu.test(sentNoPunct.slice(i + 1));
    if (!isComma && !isKhi) {
      continue;
    }
    if (isKhi) {
      const prevW = sentNoPunct.slice(0, i).trimEnd().match(/([\p{L}\d]+)$/u);
      if (prevW && X1_KHI_FORBIDDEN_PREV_RE.test(prevW[1])) {
        continue;
      }
    }

    const rawLeft = sentNoPunct.slice(0, i).trim();
    const rawRight = isComma
      ? sentNoPunct.slice(i + 1).trim()
      : sentNoPunct.slice(i + 1).replace(/^khi\s+/iu, "").trim();
    if (!rawLeft || !rawRight) continue;

    if (/^(?:Tuy nhiên,\s*)?(?:nếu|dù|mặc dù|tuy(?!\s+nhiên))(?!\p{L})/iu.test(rawLeft)) {
      continue;
    }
    const noiMatch = isComma ? rawRight.match(/^nơi(?:\s+mà)?\s+(.*)$/iu) : null;
    const isTierA =
      !noiMatch &&
      (X1_TIER_A_STAR_RE.test(rawRight) ||
        X1_TIER_A_SUBJECT_RE.test(rawRight) ||
        (isKhi && /^năm(?!\p{L})/iu.test(rawRight))) &&
      X1_PREDICATE_RE.test(rawRight);

    let effectiveLeft = rawLeft;
    let droppedConjunctionWords = 0;
    const causalMatch = effectiveLeft.match(/^(?:Xét\s+vì|Vì|Do|Bởi\s+vì)\s+/iu);
    const isCungNayRight =
      !isKhi &&
      (X1_CUNG_NAY_VERB_RE.test(rawRight) || X1_TIER_C_RESCUE_RE.test(rawRight));
    if (causalMatch && (isTierA || isCungNayRight)) {
      const stripped = effectiveLeft.slice(causalMatch[0].length).trimStart();
      if (stripped) {
        effectiveLeft = stripped.charAt(0).toUpperCase() + stripped.slice(1);
        droppedConjunctionWords = countAuditWords(causalMatch[0]);
      }
    }
    const leftWords = countAuditWords(effectiveLeft);
    if (leftWords < 8 || leftWords > 30) continue;
    if (!X1_PREDICATE_RE.test(effectiveLeft)) continue;
    // Liệt kê sao nối tiếp (ca mở đầu ch.6 run3: «…với Liêm Trinh [Lợi],
    // Thất Sát [Miếu] cùng Lưu Kình Dương…, khiến đương số…»): tách tại
    // dấu phẩy liệt kê được phép khi vế phải chứa mệnh đề hệ quả đứng
    // được một mình; liệt kê thuần không vị ngữ vẫn bị chặn như cũ.
    if (
      X1_LEFT_END_STAR_RE.test(effectiveLeft) &&
      X1_TIER_A_STAR_RE.test(rawRight) &&
      !/(?<!\p{L})(?:khiến|giúp|tạo nên|mang lại|dẫn đến)(?!\p{L})/iu.test(rawRight)
    ) {
      continue;
    }

    const canRescueTierC =
      !isKhi &&
      X1_TIER_C_RESCUE_RE.test(rawRight) &&
      X1_LEFT_PALACE_SUBJECT_RE.test(effectiveLeft);
    if (!noiMatch && !canRescueTierC && X1_TIER_C_EXCLUDE_RE.test(rawRight)) continue;

    if (isKhi) {
      droppedConjunctionWords += 1;
    }
    let score = 0;
    let insertedDieuNay = false;
    let insertedCungNay = false;
    let insertedDuongSo = false;
    let formattedRight = "";

    const canInsertDieuNay =
      !/^(?:khi|nếu|để|nhằm|vì|do|bởi\s+vì|dù|mặc\s+dù)(?!\p{L})/iu.test(effectiveLeft) &&
      !/^(?:lại\s+thêm|lại\s+gặp)(?!\p{L})/iu.test(rawRight);

    const hasDuongSoAny = /(?<!\p{L})đương số(?!\p{L})/iu.test(effectiveLeft);
    const hasDuongSoSubject = /(?<!\p{L})đương số(?!\p{L})/iu.test(
      effectiveLeft.replace(/của\s+đương\s+số/giu, ""),
    );
    const canInsertDuongSo =
      !isKhi &&
      X1_DUONG_SO_VERB_RE.test(rawRight) &&
      (X1_DUONG_SO_HUMAN_VERB_RE.test(rawRight)
        ? hasDuongSoAny
        : hasDuongSoSubject || (!X1_LEFT_PALACE_SUBJECT_RE.test(effectiveLeft) && hasDuongSoAny));

    if (noiMatch) {
      const afterNoi = noiMatch[1].trim();
      if (!canTransformNoiClause(effectiveLeft, afterNoi)) continue;
      score = 2;
      formattedRight = `Tại cung này, ${afterNoi}`;
    } else if (isTierA) {
      score = 3;
      formattedRight = rawRight.charAt(0).toUpperCase() + rawRight.slice(1);
    } else if (isKhi) {
      continue;
    } else if (canInsertDuongSo) {
      score = 2;
      insertedDuongSo = true;
      formattedRight = `Đương số ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
    } else if (canRescueTierC) {
      score = 2;
      insertedCungNay = true;
      formattedRight = `Cung này ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
    } else if (
      canInsertDieuNay &&
      X1_TIER_B_PREP_RE.test(rawRight) &&
      !X1_PREDICATE_RE.test(rawRight)
    ) {
      score = 2;
      insertedDieuNay = true;
      formattedRight = `Điều này ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
    } else if (
      X1_CUNG_NAY_VERB_RE.test(rawRight) &&
      X1_LEFT_PALACE_SUBJECT_RE.test(effectiveLeft)
    ) {
      score = 2;
      insertedCungNay = true;
      formattedRight = `Cung này ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
    } else if (!isKhi && /^biểu\s+thị(?!\p{L})/iu.test(rawRight)) {
      if (X1_LEFT_PALACE_SUBJECT_RE.test(effectiveLeft)) {
        score = 2;
        insertedCungNay = true;
        formattedRight = `Cung này ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
      } else if (canInsertDieuNay) {
        score = 2;
        insertedDieuNay = true;
        formattedRight = `Điều này ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
      } else {
        continue;
      }
    } else if (!isKhi && canInsertDieuNay && X1_DIEU_NAY_VERB_RE.test(rawRight)) {
      score = 2;
      insertedDieuNay = true;
      formattedRight = `Điều này ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
    } else if (!isKhi && canInsertDieuNay && X1_CHI_PHOI_PREP_RE.test(rawRight)) {
      score = 2;
      insertedDieuNay = true;
      formattedRight = `Điều này diễn ra ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
    } else if (!isKhi && isPredicateVerbLeadByExclusion(rawRight)) {
      score = 2;
      insertedDuongSo = true;
      formattedRight = `Đương số ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
    } else if (X1_TIER_B_VERB_RE.test(rawRight)) {
      score = 2;
      formattedRight = rawRight.charAt(0).toUpperCase() + rawRight.slice(1);
    } else {
      continue;
    }

    const rightWords = countAuditWords(formattedRight);
    if (rightWords < 5 || rightWords > 60) continue;

    const newLeft = `${effectiveLeft.replace(/[,;:\s]+$/u, "")}.`;
    const effectiveOrigBad =
      origBad || (droppedConjunctionWords > 0 && isBadOpeningSentenceText(effectiveLeft));
    if (!effectiveOrigBad && isBadOpeningSentenceText(newLeft)) {
      continue;
    }

    const newRight = `${formattedRight.replace(/[.!?…]+$/u, "")}${endPunct}`;
    candidates.push({
      score,
      leftDist: Math.abs(leftWords - 20),
      newLeft,
      newRight,
      insertedDieuNay,
      insertedCungNay,
      insertedDuongSo,
      insertedTimePrefixWords: 0,
      droppedConjunctionWords,
      leftWords,
      rightWords,
    });
  }

  {
    let vParen = 0;
    let vBracket = 0;
    for (let i = 0; i < sentNoPunct.length - 4; i += 1) {
      const ch = sentNoPunct[i];
      if (ch === "(") { vParen += 1; continue; }
      if (ch === ")" && vParen > 0) { vParen -= 1; continue; }
      if (ch === "[") { vBracket += 1; continue; }
      if (ch === "]" && vBracket > 0) { vBracket -= 1; continue; }
      if (vParen > 0 || vBracket > 0) continue;
      if (!/^\s+và\s+/iu.test(sentNoPunct.slice(i))) continue;
      const vaMatch = sentNoPunct.slice(i).match(/^\s+và\s+/iu);
      if (!vaMatch) continue;
      const rawLeft = sentNoPunct.slice(0, i).replace(/[,;:\s]+$/u, "").trim();
      const rawRight = sentNoPunct.slice(i + vaMatch[0].length).trim();
      const leftWords = countAuditWords(rawLeft);
      const rawRightWords = countAuditWords(rawRight);
      if (leftWords < 8 || leftWords > 30 || rawRightWords < 6) continue;
      if (!X1_PREDICATE_RE.test(rawLeft)) continue;
      if (!isPredicateVerbLeadByExclusion(rawRight)) continue;
      const formattedRight = `Đương số ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
      const rightWords = countAuditWords(formattedRight);
      if (rightWords > 30) continue;
      const newLeft = `${rawLeft}.`;
      if (!origBad && isBadOpeningSentenceText(newLeft)) continue;
      const newRight = `${formattedRight.replace(/[.!?…]+$/u, "")}${endPunct}`;
      candidates.push({
        score: 1,
        leftDist: Math.abs(leftWords - 20),
        newLeft,
        newRight,
        insertedDieuNay: false,
        insertedCungNay: false,
        insertedDuongSo: true,
        insertedTimePrefixWords: 0,
        droppedConjunctionWords: 1,
        leftWords,
        rightWords,
      });
    }
  }

  if (candidates.length === 0) {
    let pDepth = 0;
    let bDepth = 0;
    for (let i = 0; i < sentNoPunct.length; i += 1) {
      const ch = sentNoPunct[i];
      if (ch === "(") {
        pDepth += 1;
        continue;
      }
      if (ch === ")") {
        if (pDepth > 0) pDepth -= 1;
        continue;
      }
      if (ch === "[") {
        bDepth += 1;
        continue;
      }
      if (ch === "]") {
        if (bDepth > 0) bDepth -= 1;
        continue;
      }
      if (pDepth > 0 || bDepth > 0 || !/\s/.test(ch)) continue;
      const tail = sentNoPunct.slice(i + 1);
      const isVaoNam = /^vào\s+năm\s+\d{4}(?!\d)/iu.test(tail);
      const isChiPhoiPrep = X1_CHI_PHOI_PREP_RE.test(tail);
      const isResultVerb = isBoldWrapped && /^(?:cho\s+thấy|tạo\s+nên|tạo\s+thành|tạo\s+ra|đòi\s+hỏi|dẫn\s+đến|mang\s+lại|gây\s+ra)(?!\p{L})/iu.test(tail);
      if (!isVaoNam && !isChiPhoiPrep && !isResultVerb) continue;
      if (isChiPhoiPrep) {
        const rawLeft = sentNoPunct.slice(0, i).trim();
        const rawRight = tail.trim();
        const leftWords = countAuditWords(rawLeft);
        if (leftWords < 8 || leftWords > 30) continue;
        if (!X1_PREDICATE_RE.test(rawLeft)) continue;
        if (/^(?:khi|nếu|để|nhằm|vì|do|bởi\s+vì|dù|mặc\s+dù)(?!\p{L})/iu.test(rawLeft)) continue;
        const formattedRight = `Điều này diễn ra ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
        const rightWords = countAuditWords(formattedRight);
        if (rightWords < 5 || rightWords > 60) continue;
        const newLeft = `${rawLeft.replace(/[,;:\s]+$/u, "")}.`;
        if (!origBad && isBadOpeningSentenceText(newLeft)) continue;
        const newRight = `${formattedRight.replace(/[.!?…]+$/u, "")}${endPunct}`;
        candidates.push({
          score: 1,
          leftDist: Math.abs(leftWords - 20),
          newLeft,
          newRight,
          insertedDieuNay: true,
          insertedCungNay: false,
          insertedDuongSo: false,
          insertedTimePrefixWords: 0,
          droppedConjunctionWords: 0,
          leftWords,
          rightWords,
        });
        continue;
      }
      if (isResultVerb) {
        const rawLeft = sentNoPunct.slice(0, i).trim();
        const rawRight = tail.trim();
        const leftWords = countAuditWords(rawLeft);
        if (leftWords < 12 || leftWords > 30) continue;
        if (!X1_PREDICATE_RE.test(rawLeft)) continue;
        const formattedRight = `Điều này ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
        const rightWords = countAuditWords(formattedRight);
        if (rightWords < 6 || rightWords > 60) continue;
        const newLeft = `${rawLeft.replace(/[,;:\s]+$/u, "")}.`;
        if (!origBad && isBadOpeningSentenceText(newLeft)) continue;
        const newRight = `${formattedRight.replace(/[.!?…]+$/u, "")}${endPunct}`;
        candidates.push({
          score: 1,
          leftDist: Math.abs(leftWords - 20),
          newLeft,
          newRight,
          insertedDieuNay: true,
          insertedCungNay: false,
          insertedDuongSo: false,
          insertedTimePrefixWords: 0,
          droppedConjunctionWords: 0,
          leftWords,
          rightWords,
        });
        continue;
      }
      const rawLeft = sentNoPunct.slice(0, i).trim();
      const rawRight = sentNoPunct.slice(i + 1).trim();
      const leftWords = countAuditWords(rawLeft);
      if (leftWords < 8 || leftWords > 30) continue;
      if (!X1_PREDICATE_RE.test(rawLeft)) continue;
      const formattedRight = `Bước chuyển này diễn ra ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
      const rightWords = countAuditWords(formattedRight);
      if (rightWords < 5 || rightWords > 60) continue;
      const newLeft = `${rawLeft.replace(/[,;:\s]+$/u, "")}.`;
      if (!origBad && isBadOpeningSentenceText(newLeft)) continue;
      const newRight = `${formattedRight.replace(/[.!?…]+$/u, "")}${endPunct}`;
      candidates.push({
        score: 1,
        leftDist: Math.abs(leftWords - 20),
        newLeft,
        newRight,
        insertedDieuNay: false,
        insertedCungNay: false,
        insertedDuongSo: false,
        insertedTimePrefixWords: 5,
        droppedConjunctionWords: 0,
        leftWords,
        rightWords,
      });
    }
  }

  if (candidates.length === 0) {
    return { text, changed: false, insertedDieuNay: false, insertedCungNay: false, insertedDuongSo: false, insertedTimePrefixWords: 0, droppedConjunctionWords: 0, leftWords: span.words, rightWords: 0 };
  }

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      (b.insertedDuongSo ? 1 : 0) - (a.insertedDuongSo ? 1 : 0) ||
      a.leftDist - b.leftDist,
  );
  const best = candidates[0];
  const combined = `${best.newLeft} ${best.newRight}`;
  const nextText = replaceOpeningSentenceSpan(text, isBoldWrapped ? `**${combined}` : combined);
  return {
    text: nextText,
    changed: nextText !== text,
    insertedDieuNay: best.insertedDieuNay,
    insertedCungNay: best.insertedCungNay,
    insertedDuongSo: best.insertedDuongSo,
    insertedTimePrefixWords: best.insertedTimePrefixWords,
    droppedConjunctionWords: best.droppedConjunctionWords,
    leftWords: best.leftWords,
    rightWords: best.rightWords,
  };
}

function splitSentenceAtBoundary(sentence: string, maxWords: number, depth = 0): string[] {
  const trimmed = sentence.trim();
  if (!trimmed || depth >= 4 || countAuditWords(trimmed) <= maxWords) {
    return trimmed ? [trimmed] : [];
  }
  const endPunctMatch = trimmed.match(/([.!?…]+)$/u);
  const endPunct = endPunctMatch ? endPunctMatch[1] : ".";
  const body = endPunctMatch ? trimmed.slice(0, trimmed.length - endPunct.length).trim() : trimmed;
  const totalWords = countAuditWords(body);
  const targetLeft = Math.min(maxWords - 4, Math.max(8, Math.round(totalWords / 2)));

  const candidates: Array<{ tier: number; dist: number; left: string; right: string }> = [];
  let pDepth = 0;
  let bDepth = 0;
  const conjList = ["nhưng ", "nên ", "vì ", "còn ", "đồng thời ", "tuy nhiên ", "qua đó ", "giúp ", "khiến ", "tạo nên ", "cùng "];

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "(") { pDepth += 1; continue; }
    if (ch === ")") { if (pDepth > 0) pDepth -= 1; continue; }
    if (ch === "[") { bDepth += 1; continue; }
    if (ch === "]") { if (bDepth > 0) bDepth -= 1; continue; }
    if (pDepth > 0 || bDepth > 0) continue;

    let tier = 0;
    let rawLeft = "";
    let rawRight = "";
    if (ch === ";" && i + 1 < body.length && /\s/.test(body[i + 1])) {
      tier = 1;
      rawLeft = body.slice(0, i).trim();
      rawRight = body.slice(i + 1).trim();
    } else if (ch === "," && i + 1 < body.length && /\s/.test(body[i + 1])) {
      tier = 2;
      rawLeft = body.slice(0, i).trim();
      rawRight = body.slice(i + 1).trim();
    } else if (/\s/.test(ch)) {
      const tailLower = body.slice(i + 1).toLowerCase();
      if (conjList.some((c) => tailLower.startsWith(c))) {
        tier = 3;
        rawLeft = body.slice(0, i).trim();
        // B6-fix12h19: "cùng" splits drop the conjunction so the right
        // sentence stands alone ("Sự biến động đòi hỏi ..." live18 Saint core)
        rawRight = tailLower.startsWith("cùng ")
          ? body.slice(i + 1).trim().slice(5).trim()
          : body.slice(i + 1).trim();
      } else if (tailLower.startsWith("do ")) {
        // B6-fix12h8: causal "do ..." tail with no comma/conjunction boundary
        // (smoke16 palaces_family opening, 34 words): split and give the tail a
        // grammatical head so the opening sentence drops under the R-01 cap.
        tier = 4;
        rawLeft = body.slice(0, i).trim();
        rawRight = "Điều này đến từ " + body.slice(i + 1).trim().slice(3).trim();
      }
    }
    if (tier === 0 || !rawLeft || !rawRight) continue;
    const lw = countAuditWords(rawLeft);
    const rw = countAuditWords(rawRight);
    if (lw < 5 || rw < 4) continue;
    const overPenalty = lw > maxWords ? 100 : 0;
    candidates.push({ tier, dist: overPenalty + Math.abs(lw - targetLeft), left: rawLeft, right: rawRight });
  }

  if (candidates.length === 0) {
    return [trimmed];
  }
  candidates.sort((a, b) => a.tier - b.tier || a.dist - b.dist);
  const best = candidates[0];
  const leftSent = best.left.replace(/[,;:\s]+$/u, "") + ".";
  const rightSent = best.right.charAt(0).toUpperCase() + best.right.slice(1) + endPunct;
  return [
    ...splitSentenceAtBoundary(leftSent, maxWords, depth + 1),
    ...splitSentenceAtBoundary(rightSent, maxWords, depth + 1),
  ];
}

export function repairR01R02Deterministic(text: string): {
  text: string;
  changed: boolean;
  r01Fixed: boolean;
  r02SplitCount: number;
} {
  let current = (text || "").normalize("NFC");
  let r01Fixed = false;
  let r02SplitCount = 0;

  if (measureOpeningSentence(current).words > 30) {
    const x1 = trySplitOpeningSentenceDeterministic(current);
    if (x1.changed) {
      current = x1.text;
      r01Fixed = true;
    }
    if (measureOpeningSentence(current).words > 30) {
      const span = locateOpeningSentenceSpan(current);
      if (span) {
        const parts = splitSentenceAtBoundary(span.sentence, 30);
        if (parts.length > 1) {
          const next = replaceOpeningSentenceSpan(current, parts.join(" "));
          if (measureOpeningSentence(next).words <= measureOpeningSentence(current).words) {
            current = next;
            r01Fixed = true;
          }
        }
      }
    }
  }

  const rawLines = current.split(/\r?\n/);
  const outLines: string[] = [];
  let pendingHeadingWords = 0;
  for (const rawLine of rawLines) {
    const s = rawLine.trim();
    if (!s) {
      outLines.push(rawLine);
      continue;
    }
    if (isNonProseLine(s) || isStandaloneAnchorLine(s) || /^(?:[-*]\s*)?(?:Căn cứ|Căn cứ ngắn):/iu.test(s)) {
      if (/^#{1,6}\s+/u.test(s) && !/[.!?…]$/u.test(s)) {
        pendingHeadingWords = countAuditWords(s.replace(/^#{1,6}\s+/, ""));
      } else {
        pendingHeadingWords = 0;
      }
      outLines.push(rawLine);
      continue;
    }
    if (/^\d+\.\s+[^.!?\n]{2,80}$/u.test(s) && !/\[Nguồn:/iu.test(s) && !/[.!?…]$/u.test(s)) {
      pendingHeadingWords = countAuditWords(s.replace(/^(?:#{1,6}\s+|\d+\.\s+)/u, ""));
      outLines.push(rawLine);
      continue;
    }
    if (/^(?:Khuyên|Tóm lại):/iu.test(s)) {
      pendingHeadingWords = 0;
      if (countAuditWords(s) > 60) {
        const semiParts: string[] = [];
        let pD = 0;
        let bD = 0;
        let last = 0;
        for (let i = 0; i < rawLine.length; i += 1) {
          const ch = rawLine[i];
          if (ch === "(") { pD += 1; continue; }
          if (ch === ")") { if (pD > 0) pD -= 1; continue; }
          if (ch === "[") { bD += 1; continue; }
          if (ch === "]") { if (bD > 0) bD -= 1; continue; }
          if (pD === 0 && bD === 0 && ch === ";" && i + 1 < rawLine.length && /\s/.test(rawLine[i + 1])) {
            semiParts.push(rawLine.slice(last, i).trimEnd());
            last = i + 1;
          }
        }
        semiParts.push(rawLine.slice(last).trimStart());
        if (semiParts.length > 1) {
          const joined = semiParts
            .map((pt, idx) => {
              const t = pt.trim();
              if (!t) return "";
              if (idx === 0) return t.replace(/[;,\s]+$/u, "") + ".";
              const cap = t.charAt(0).toUpperCase() + t.slice(1);
              return idx < semiParts.length - 1 ? cap.replace(/[;,\s]+$/u, "") + "." : cap;
            })
            .filter(Boolean)
            .join(" ");
          outLines.push(joined);
          r02SplitCount += semiParts.length - 1;
          continue;
        }
      }
      outLines.push(rawLine);
      continue;
    }
    const maskedTags: string[] = [];
    const safe = rawLine
      .replace(/\[Nguồn:[^\]]*\]/giu, (m) => {
        const idx = maskedTags.length;
        maskedTags.push(m);
        return "\uE002R02TAG_" + idx + "\uE003";
      })
      .replace(/(\d)\.(\d)/g, "\uE004R02DEC_$1_$2\uE005");
    const sents = safe.split(/(?<=[.!?…])\s+/);
    const rebuilt: string[] = [];
    let lineChanged = false;
    for (let segIdx = 0; segIdx < sents.length; segIdx += 1) {
      const seg = sents[segIdx];
      const restored = seg
        .replace(/\uE004R02DEC_(\d)_(\d)\uE005/g, (_m, a, b) => a + "." + b)
        .replace(/\uE002R02TAG_(\d+)\uE003/g, (_m, idx) => maskedTags[Number(idx)] ?? "");
      const effMax = segIdx === 0 && pendingHeadingWords > 0 ? Math.max(20, 60 - pendingHeadingWords) : 60;
      if (segIdx === 0) pendingHeadingWords = 0;
      if (countAuditWords(restored) > effMax) {
        const parts = splitSentenceAtBoundary(restored, effMax);
        if (parts.length > 1) {
          rebuilt.push(parts.join(" "));
          r02SplitCount += parts.length - 1;
          lineChanged = true;
          continue;
        }
      }
      rebuilt.push(restored);
    }
    outLines.push(lineChanged ? rebuilt.join(" ") : rawLine);
  }
  current = outLines.join("\n");
  return { text: current, changed: current !== (text || "").normalize("NFC"), r01Fixed, r02SplitCount };
}

function measureOpeningSentence(text: string): { words: number; preview: string } {
  const span = locateOpeningSentenceSpan(text);
  if (!span) return { words: 0, preview: "" };
  return { words: span.words, preview: span.preview };
}

const CH7_HUA_TERMS = ["Hóa Lộc", "Hóa Quyền", "Hóa Khoa", "Hóa Kỵ"] as const;

function countNetChapterWords(text: string): number {
  const stripped = stripNetExcludedBlocks(text)
    .replace(/`(\[Nguồn:[^\]]*\])`/giu, "$1")
    .replace(/\[Nguồn:[^\]]*\]/giu, " ")
    .replace(/\[(?:Tứ Hóa|Tự Hóa|Phi Tinh)[^\]]*\]/giu, " ")
    .replace(/\s+([.,;:!?])/g, "$1");
  return countAuditWords(stripped);
}

function stripSourceTagsForCh7(text: string): string {
  return text.replace(/\[Nguồn:[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
}

function measureCh7HuaViolations(text: string): {
  details: Ch7HuaViolationDetail[];
  tableYears: number[];
} {
  const details: Ch7HuaViolationDetail[] = [];
  const tableYears: number[] = [];
  // v3 (Gói B): nhận diện năm theo đề mục mới (năm +2..+9), bỏ yêu cầu #### Năm và bỏ cổng 4 Hóa thân bài
  const blockRe = /^(?:#{2,4}\s*)?(?:\d+\.\s*)?Năm\s+(\d{4})\b[\s\S]*?(?=^(?:#{2,4}\s*)?(?:\d+\.\s*)?Năm\s+\d{4}\b|^##\s|(?![\s\S]))/gmu;
  for (const m of text.matchAll(blockRe)) {
    const year = Number(m[1]);
    const seg = m[0];
    const lines = seg.split(/\r?\n/);
    if (lines.some((ln) => ln.trim().startsWith("|"))) {
      tableYears.push(year);
    }
  }
  return { details, tableYears };
}

const PALACE_RE_CASE_SENSITIVE = new RegExp(`(?:${PALACE_NAME_ALT})`, "u");

/**
 * T7: Đo R-04 ch.7 sao đúng script cổng (mục 3. / Điểm rơi và mục 4. / Chiến lược).
 */
export function measureCh7R04(text: string): number {
  const s3Match = text.match(
    /^###\s*[^\n]*(?:3\.|Điểm rơi)[^\n]*\n([\s\S]*?)(?=^###\s|^##\s|(?![\s\S]))/imu,
  );
  const s4Match = text.match(
    /^###\s*[^\n]*(?:4\.|Chiến lược)[^\n]*\n([\s\S]*?)(?=^###\s|^##\s|(?![\s\S]))/imu,
  );
  const yearBlocks = Array.from(
    text.matchAll(/^(?:#{2,4}\s*)?(?:\d+\.\s*)?Năm\s+\d{4}\b[^\n]*\n([\s\S]*?)(?=^(?:#{2,4}\s*)?(?:\d+\.\s*)?Năm\s+\d{4}\b|^##\s|(?![\s\S]))/gmu),
  ).map((m) => m[1] ?? "");
  const scopes = [s3Match?.[1] ?? "", s4Match?.[1] ?? "", ...yearBlocks].filter(Boolean);
  let count = 0;
  for (const scope of scopes) {
    const sents = scope
      .split(/[.!?]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const sent of sents) {
      if (CH8_STAR_RE.test(sent) && PALACE_RE_CASE_SENSITIVE.test(sent)) {
        count += 1;
      }
    }
  }
  return count;
}

const R05_PATTERNS: ReadonlyArray<{ term: string; re: RegExp }> = [
  { term: "phi tinh", re: /(?<!\p{L})(?<!thị )phi tinh(?!\p{L})/giu },
  {
    term: "tự hóa",
    re: /(?<!\p{L})tự hóa(?!\p{L})(?!\s+giải)(?!\s+(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L}))/giu,
  },
  { term: "cát tinh", re: /(?<!\p{L})cát tinh(?!\p{L})/giu },
  { term: "sát tinh", re: /(?<!\p{L})sát tinh(?!\p{L})/giu },
];

function measureR05Violations(text: string): R05MatchDetail[] {
  const matches: R05MatchDetail[] = [];
  for (const { term, re } of R05_PATTERNS) {
    for (const m of text.matchAll(re)) {
      const idx = m.index ?? 0;
      const start = Math.max(0, idx - 30);
      const end = Math.min(text.length, idx + m[0].length + 50);
      const preview = text.slice(start, end).replace(/\s+/g, " ").trim().slice(0, 90);
      matches.push({ term, preview });
    }
  }
  return matches;
}

export function extractNumberedPalaceSections(normalized: string): Array<{
  palaceRaw: string;
  palaceNorm: string;
  body: string;
  headingLine: string;
}> {
  const headingRe = /^(?:\*{2,}\s*)?(?:#{2,3}\s*)?(?:\d+\.\s*(?:N\.\s*)?|N\.\s*)Cung\s+([^\n:(]+)(?:[^\n]*)/gmu;
  const matches = Array.from(normalized.matchAll(headingRe));
  const out: Array<{ palaceRaw: string; palaceNorm: string; body: string; headingLine: string }> = [];
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const start = m.index ?? 0;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? normalized.length) : normalized.length;
    const rawHeadingPart = (m[1] ?? "").trim();
    const knownPalaces = [
      "Mệnh Cung", "Phụ Mẫu", "Phúc Đức", "Điền Trạch", "Quan Lộc", "Giao Hữu",
      "Thiên Di", "Tật Ách", "Tài Bạch", "Tử Nữ", "Phu Thê", "Huynh Đệ",
      "Nô Bộc", "Mệnh",
    ].sort((a, b) => b.length - a.length);
    const matchedPalaces: Array<{ raw: string; norm: string }> = [];
    const seenNorms = new Set<string>();
    let remaining = rawHeadingPart;
    for (const kp of knownPalaces) {
      const kpRe = new RegExp("(?<!\\p{L})" + kp + "(?!\\p{L})", "iu");
      if (kpRe.test(remaining)) {
        const norm = normalizePalaceAlias(kp);
        if (!seenNorms.has(norm)) {
          seenNorms.add(norm);
          matchedPalaces.push({ raw: kp, norm });
        }
        remaining = remaining.replace(kpRe, " ");
      }
    }
    const body = normalized.slice(start, end);
    if (matchedPalaces.length > 0) {
      for (const mp of matchedPalaces) {
        out.push({ palaceRaw: mp.raw, palaceNorm: mp.norm, body, headingLine: m[0] });
      }
    } else {
      const palaceRaw = rawHeadingPart.replace(/\*{2,}/g, "").trim();
      const palaceNorm = normalizePalaceAlias(palaceRaw);
      out.push({ palaceRaw, palaceNorm, body, headingLine: m[0] });
    }
  }
  return out;
}

// Điền Trạch is nested inside the Tài Bạch section by prompt design; the nesting may be
// declared in the heading line or in the subtitle paragraph right under it (heading
// normalization moves the subtitle off the heading line).
export function taiBachDeclaresDienTrach(sec: { headingLine: string; body: string }): boolean {
  if (/(?:và|kèm)\s+Điền\s+Trạch/iu.test(sec.headingLine)) return true;
  const bodyLines = sec.body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const firstPara = bodyLines.slice(1, 3).join(" ");
  return /Điền\s+Trạch\s*\([^)]+\)\s*:/iu.test(firstPara);
}

function measureR03Violations(
  normalized: string,
  sectionId?: string,
): { count: number; details: R03ViolationDetail[] } {
  const sections = extractNumberedPalaceSections(normalized);
  const details: R03ViolationDetail[] = [];

  for (const sec of sections) {
    const lines = sec.body.split(/\r?\n/).map((l) => l.trim());
    const conclusionLines = lines.filter((l) => /^(?:[-*]\s*)?(?:Tóm lại|Khuyên):/iu.test(l));
    for (const cl of conclusionLines) {
      const bodyAfterPrefix = cl.replace(/^(?:[-*]\s*)?(?:Tóm lại|Khuyên):\s*/iu, "").trim();
      const wc = countAuditWords(bodyAfterPrefix);
      if (wc > 40) {
        details.push({
          palace: sec.palaceRaw,
          reason: "dòng Tóm lại/Khuyên dài " + wc + " từ (> 40)",
        });
      }
    }
  }

  // Kiem tra cac dong Tom lai/Khuyen ngoai de muc cung (vd: QC hoac chuong 5-6)
  if (sections.length === 0) {
    for (const rawLine of normalized.split(/\r?\n/)) {
      const cl = rawLine.trim();
      if (/^(?:[-*]\s*)?(?:Tóm lại|Khuyên):/iu.test(cl)) {
        const bodyAfterPrefix = cl.replace(/^(?:[-*]\s*)?(?:Tóm lại|Khuyên):\s*/iu, "").trim();
        const wc = countAuditWords(bodyAfterPrefix);
        if (wc > 40) {
          details.push({
            palace: sectionId ?? "chapter",
            reason: "dòng Tóm lại/Khuyên dài " + wc + " từ (> 40)",
          });
        }
      }
    }
  }
  const expectedRaw =
    sectionId && CHAPTER_MAP_EXPECTED_PALACES[sectionId]
      ? CHAPTER_MAP_EXPECTED_PALACES[sectionId]
      : null;

  if (sections.length === 0 && /^### Cung /mu.test(normalized)) {
    const legacyHeadingRe = /^### (Cung [^\n]+)\n(?:\n)?(\*\*.+?\*\*)/gmu;
    const legacyHeadingOnlyRe = /^### (Cung [^\n]+)/gmu;
    if (!expectedRaw) {
      for (const m of normalized.matchAll(legacyHeadingRe)) {
        const conclusion = m[2].replace(/\*/g, "");
        const wc = countAuditWords(conclusion);
        if (wc > 40) {
          details.push({ palace: m[1], reason: "kết luận dài " + wc + " từ (> 40)" });
        }
      }
      return { count: details.length, details };
    }
    const distinctExpected = Array.from(new Set(expectedRaw.map((x) => normalizePalaceAlias(x))));
    const foundConclusionByPalace = new Map<string, number>();
    const foundHeadingPalaces = new Set<string>();
    for (const m of normalized.matchAll(legacyHeadingOnlyRe)) {
      const between = m[1].replace(/^Cung\s+/u, "").split("(")[0]?.trim() ?? "";
      const norm = normalizePalaceAlias(between);
      if (norm) foundHeadingPalaces.add(norm);
    }
    for (const m of normalized.matchAll(legacyHeadingRe)) {
      const between = m[1].replace(/^Cung\s+/u, "").split("(")[0]?.trim() ?? "";
      const norm = normalizePalaceAlias(between);
      const conclusion = m[2].replace(/\*/g, "");
      const wc = countAuditWords(conclusion);
      if (norm && !foundConclusionByPalace.has(norm)) {
        foundConclusionByPalace.set(norm, wc);
      }
    }
    for (const palace of distinctExpected) {
        if (palace === "Điền Trạch" && foundHeadingPalaces.has("Tài Bạch")) continue;
        if (palace === "Giao Hữu" && foundHeadingPalaces.has("Huynh Đệ")) continue;
      if (!foundHeadingPalaces.has(palace)) {
        details.push({ palace, reason: "thiếu tiêu đề ### Cung" });
        continue;
      }
      const wc = foundConclusionByPalace.get(palace);
      if (wc === undefined) {
        details.push({
          palace,
          reason: "thiếu dòng kết luận in đậm 1 dòng ngay dưới tiêu đề",
        });
        continue;
      }
      if (wc > 40) {
        details.push({ palace, reason: "kết luận dài " + wc + " từ (> 40)" });
      }
    }
    return { count: details.length, details };
  }

  if (expectedRaw && sections.length > 0) {
    const distinctExpected = Array.from(new Set(expectedRaw.map((x) => normalizePalaceAlias(x))));
    for (const palace of distinctExpected) {
      const sec =
        sections.find((item) => item.palaceNorm === palace) ??
        (palace === "Điền Trạch"
          ? sections.find(
              (item) => item.palaceNorm === "Tài Bạch" && taiBachDeclaresDienTrach(item),
            )
          : undefined);
      if (!sec) {
        details.push({ palace, reason: "thiếu đề mục đánh số Cung " + palace });
        continue;
      }
      const hasSummaryOrAdvice = sec.body
        .split(/\r?\n/)
        .some((l) => /^(?:[-*]\s*)?(?:Tóm lại|Khuyên):/iu.test(l.trim()));
      if (!hasSummaryOrAdvice) {
        details.push({
          palace,
          reason: "thiếu dòng Tóm lại:/Khuyên: trong mục cung",
        });
      }
    }
  }

  return { count: details.length, details };
}

const R03_DANGLING_TAIL_RE =
  /(?:^|\s)(?:và|cùng|từ|với|trong|để|nhằm|hoặc|hay|nhưng|mà|nên|tại|ở|về|cho|của)$/iu;

function hasBalancedDelimiters(text: string): boolean {
  let pd = 0;
  let bd = 0;
  for (const ch of text) {
    if (ch === "(") pd += 1;
    else if (ch === ")") {
      pd -= 1;
      if (pd < 0) return false;
    } else if (ch === "[") bd += 1;
    else if (ch === "]") {
      bd -= 1;
      if (bd < 0) return false;
    }
  }
  return pd === 0 && bd === 0;
}

/** @deprecated Giữ tương thích ngược; R-03 mới dùng đề mục đánh số N. Cung X và Tóm lại:/Khuyên:. */
export function trimR03ConclusionsDeterministic(text: string): {
  text: string;
  trimmedCount: number;
} {
  if (!text) return { text, trimmedCount: 0 };
  const lines = text.split("\n");
  let trimmedCount = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^###\s+Cung\s+/u.test(lines[i].trim())) continue;
    let j = i + 1;
    if (j < lines.length && lines[j].trim() === "") j += 1;
    if (j >= lines.length) continue;
    const rawLine = lines[j];
    const trimmed = rawLine.trim();
    const boldMatch = trimmed.match(/^\*\*(.+?)\*\*$/u);
    if (!boldMatch) continue;
    const innerOrig = boldMatch[1].trim();
    if (countAuditWords(innerOrig) <= 40) continue;

    let cur = innerOrig.replace(/[.!?…]+$/u, "").trim();
    let ok = false;
    while (countAuditWords(cur) > 40) {
      let pd = 0;
      let bd = 0;
      let lastSplit = -1;
      for (let k = 0; k < cur.length; k += 1) {
        const ch = cur[k];
        if (ch === "(") pd += 1;
        else if (ch === ")" && pd > 0) pd -= 1;
        else if (ch === "[") bd += 1;
        else if (ch === "]" && bd > 0) bd -= 1;
        else if ((ch === "," || ch === ";") && pd === 0 && bd === 0) {
          lastSplit = k;
        }
      }
      if (lastSplit <= 0) {
        let pd2 = 0;
        let bd2 = 0;
        for (let k = 0; k < cur.length; k += 1) {
          const ch = cur[k];
          if (ch === "(") pd2 += 1;
          else if (ch === ")" && pd2 > 0) pd2 -= 1;
          else if (ch === "[") bd2 += 1;
          else if (ch === "]" && bd2 > 0) bd2 -= 1;
          else if (pd2 === 0 && bd2 === 0 && /\s/.test(ch)) {
            if (/^(?:nhưng|mà|song)\s+/iu.test(cur.slice(k + 1))) {
              lastSplit = k;
            }
          }
        }
      }
      if (lastSplit <= 0) break;
      const candidate = cur.slice(0, lastSplit).trim();
      if (!candidate || !hasBalancedDelimiters(candidate)) break;
      if (countAuditWords(candidate) < 12) break;
      if (!X1_PREDICATE_RE.test(candidate)) break;
      const cleanTail = candidate.replace(/[,;:\s.!?…]+$/u, "");
      if (R03_DANGLING_TAIL_RE.test(cleanTail)) break;
      cur = cleanTail;
      if (countAuditWords(cur) <= 40) {
        ok = true;
        break;
      }
    }
    if (ok) {
      const indent = rawLine.slice(0, rawLine.length - rawLine.trimStart().length);
      lines[j] = `${indent}**${cur}.**`;
      trimmedCount += 1;
    }
  }
  return {
    text: trimmedCount > 0 ? lines.join("\n") : text,
    trimmedCount,
  };
}

function measureRepeatedSentences(proseSentences: string[]): RepeatedSentenceDetail[] {
  const counts = new Map<string, number>();
  for (const sent of proseSentences) {
    const cleaned = sent.replace(/\s+/g, " ").trim();
    if (countAuditWords(cleaned) < 8) continue;
    counts.set(cleaned, (counts.get(cleaned) ?? 0) + 1);
  }
  const result: RepeatedSentenceDetail[] = [];
  for (const [sentence, count] of counts.entries()) {
    if (count >= 3) {
      result.push({ sentence: sentence.slice(0, 90), count });
    }
  }
  return result;
}

function resolveExpectedHorizon10yYears(options?: ChapterStyleAuditOptions): number[] {
  if (Array.isArray(options?.expectedHorizon10yYears)) {
    return options.expectedHorizon10yYears;
  }
  if (!options?.chart) return [];
  return [2031, 2032, 2033, 2034, 2035];
}

function measureCh8R04(
  text: string,
  expectedYears: number[],
): { passedCount: number; expectedCount: number; missingYears: number[] } {
  if (expectedYears.length === 0) {
    return { passedCount: 0, expectedCount: 0, missingYears: [] };
  }
  const s3Match = text.match(/^###\s*3\.[^\n]*\n([\s\S]*?)(?=^###\s|^##\s|(?![\s\S]))/m);
  const scopeText = s3Match ? s3Match[1] : text;
  let passedCount = 0;
  const missingYears: number[] = [];
  for (const y of expectedYears) {
    const yearRe = new RegExp(
      `^#{3,4}\\s*(?:\\d+\\.\\s*)?Năm ${y}\\b[\\s\\S]*?(?=^#{2,4}\\s|(?![\\s\\S]))`,
      "m",
    );
    const ym = scopeText.match(yearRe);
    const block = ym ? ym[0] : "";
    const noteM = block.match(/^[-*]\s*(?:\*\*)?Điểm đáng chú ý[^\n]*/m);
    const ok = Boolean(noteM && CH8_STAR_RE.test(noteM[0]));
    if (ok) {
      passedCount += 1;
    } else {
      missingYears.push(y);
    }
  }
  return { passedCount, expectedCount: expectedYears.length, missingYears };
}

function measureMissingCh8Sections(text: string): number[] {
  const matches = Array.from(text.matchAll(/^###\s*([1-5])\./gmu)).map((m) =>
    Number(m[1]),
  );
  const missing: number[] = [];
  let cursor = 0;
  for (let expected = 1; expected <= 5; expected += 1) {
    const foundIdx = matches.indexOf(expected, cursor);
    if (foundIdx === -1) {
      missing.push(expected);
    } else {
      cursor = foundIdx + 1;
    }
  }
  return missing;
}

const GATE_R04_STAR_SOURCE =
  "Thiên (?:Cơ|Đồng|Lương|Phủ|Tướng|Việt|Khôi|Mã|Hình|Không|Hư|Sứ|Nguyệt|Tài|Thương)|" +
  "Thái (?:Âm|Dương)|Vũ Khúc|Tử Vi|Tham Lang|Liêm Trinh|Phá Quân|Thất Sát|Cự Môn|" +
  "Lộc Tồn|Văn (?:Xương|Khúc)|Tả Phù|Hữu Bật|Kình Dương|Đà La|Linh Tinh|Hỏa Tinh|" +
  "Địa (?:Không|Kiếp)|Long Trì|Giải Thần|Thiên (?:Khốc|Phúc)|Đài Phụ|Long Đức|" +
  "Phó (?:Tuần|Triệt)|Triệt Không|Tuần Không|Hoa Cái|Tam Đài|Bát Tọa|Phong Cáo|" +
  "Phi Liêm|Phá Toái";

const GATE_R04_CAUSE_SOURCE = "(?<!\\p{L})(?:vì|nhờ|do|nên|khiến)(?!\\p{L})";
const GATE_R04_STAR_BOUNDED = `(?<!\\p{L})(?:${GATE_R04_STAR_SOURCE})(?!\\p{L})`;
export const GATE_R04_STAR_RE = new RegExp(GATE_R04_STAR_BOUNDED, "iu");
const GATE_R04_CAUSE_THEN_STAR_RE = new RegExp(
  `${GATE_R04_CAUSE_SOURCE}[^.!?]*${GATE_R04_STAR_BOUNDED}`,
  "iu",
);
const GATE_R04_STAR_THEN_CAUSE_RE = new RegExp(
  `${GATE_R04_STAR_BOUNDED}[^.!?]*${GATE_R04_CAUSE_SOURCE}`,
  "iu",
);
export function isR04CausalStarSentence(text: string): boolean {
  return GATE_R04_CAUSE_THEN_STAR_RE.test(text) || GATE_R04_STAR_THEN_CAUSE_RE.test(text);
}

export function measurePalaceR04Missing(text: string): string[] {
  const numbered = extractNumberedPalaceSections(text);
  const missing: string[] = [];
  if (numbered.length > 0) {
    for (const sec of numbered) {
      const has =
        GATE_R04_CAUSE_THEN_STAR_RE.test(sec.body) || GATE_R04_STAR_THEN_CAUSE_RE.test(sec.body);
      if (!has) {
        missing.push(sec.palaceRaw);
      }
    }
    return missing;
  }
  const parts = text.split(/^### Cung /mu).slice(1);
  for (const rawSec of parts) {
    const capMatch = rawSec.match(/^#{2,3} /m);
    const sec =
      capMatch && capMatch.index !== undefined ? rawSec.slice(0, capMatch.index) : rawSec;
    const name = sec.split(/\r?\n/, 1)[0].trim();
    const has =
      GATE_R04_CAUSE_THEN_STAR_RE.test(sec) || GATE_R04_STAR_THEN_CAUSE_RE.test(sec);
    if (!has) {
      missing.push(name);
    }
  }
  return missing;
}

export function extractProseLinesForCompleteness(
  body: string,
  excludedSentences?: ReadonlySet<string>,
): string {
  const out: string[] = [];
  for (const rawLine of (body || "").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^(?:#{1,3}\s|\d+\.\s*Cung\s)/iu.test(trimmed)) continue;
    if (/^(?:[-*]\s*)?Căn cứ:/iu.test(trimmed)) continue;
    let cleaned = trimmed;
    if (excludedSentences && excludedSentences.size > 0) {
      for (const ex of excludedSentences) {
        if (ex && cleaned.includes(ex)) {
          cleaned = cleaned.split(ex).join(" ");
        }
      }
    }
    if (cleaned.trim()) out.push(cleaned.trim());
  }
  return out.join("\n");
}

export function hasPalaceProseCoverage(
  body: string,
  palaceName: string,
  excludedSentences?: ReadonlySet<string>,
): boolean {
  const prose = extractProseLinesForCompleteness(body, excludedSentences);
  if (!prose) return false;
  const escaped = palaceName.replace(/[.*+?^()|[\]\\{}]/g, "\\$&");
  const re = new RegExp("(?<!\\p{L})" + escaped + "(?!\\p{L})", "iu");
  return re.test(prose);
}

export function measurePalaceCompleteness(
  text: string,
  sectionId?: string,
): string[] {
  if (!sectionId) return [];
  const expectedPalaces = CHAPTER_MAP_EXPECTED_PALACES[sectionId];
  if (!expectedPalaces || expectedPalaces.length === 0) return [];
  const nfc = (text || "").normalize("NFC");
  const numbered = extractNumberedPalaceSections(nfc);
  const missing: string[] = [];
  if (numbered.length === 0) {
    const legacyPalaces = new Set<string>();
    for (const m of nfc.matchAll(/^### (Cung [^\n]+)/gmu)) {
      const between = m[1].replace(/^Cung\s+/u, "").split("(")[0]?.trim() ?? "";
      const norm = normalizePalaceAlias(between);
      if (norm) legacyPalaces.add(norm);
    }
    if (legacyPalaces.size > 0) {
      for (const palaceLabel of expectedPalaces) {
        const normTarget = normalizePalaceAlias(palaceLabel);
        if (legacyPalaces.has(normTarget)) continue;
        if (normTarget === "Điền Trạch" && legacyPalaces.has("Tài Bạch")) continue;
        if (normTarget === "Giao Hữu" && legacyPalaces.has("Huynh Đệ")) continue;
        missing.push(palaceLabel);
      }
      return missing;
    }
  }
  for (const palaceLabel of expectedPalaces) {
    const normTarget = normalizePalaceAlias(palaceLabel);
    const hasHeading = numbered.some((sec) => sec.palaceNorm === normTarget);
    if (hasHeading) continue;
    if (normTarget === "Điền Trạch") {
      // Điền Trạch is nested inside the Tài Bạch section by prompt design; the nesting
      // may be declared in the heading line or in the subtitle paragraph right under it
      // (heading normalization moves the subtitle off the heading line).
      const taiBachHasDien = numbered.some(
        (sec) => sec.palaceNorm === "Tài Bạch" && taiBachDeclaresDienTrach(sec),
      );
      if (taiBachHasDien) continue;
    }
    missing.push(palaceLabel);
  }
  return missing;
}
export function measurePalaceOmissions(
  text: string,
  sectionId?: string,
  chart?: ZiweiChart,
): OmissionViolationDetail[] {
  if (!chart || !sectionId) return [];
  const expectedPalaces = (sectionId === "chapter_overview" ? ["Mệnh Cung"] : CHAPTER_MAP_EXPECTED_PALACES[sectionId]);
  if (!expectedPalaces || expectedPalaces.length === 0) return [];

  const nfc = (text || "").normalize("NFC");
  const numbered = extractNumberedPalaceSections(nfc);
  const violations: OmissionViolationDetail[] = [];

  for (const palaceLabel of expectedPalaces) {
    const normTarget = normalizePalaceAlias(palaceLabel);
    const palaceObj = chart.palaces.find(
      (pl) => normalizePalaceAlias(translatePalaceName(pl.name)) === normTarget,
    );
    if (!palaceObj) continue;

    let matchedSec = numbered.find((sec) => sec.palaceNorm === normTarget);
    if (!matchedSec && normTarget === "Điền Trạch") {
      matchedSec = numbered.find((sec) => sec.palaceNorm === "Tài Bạch");
    } else if (!matchedSec && normTarget === "Giao Hữu") {
      matchedSec = numbered.find((sec) => sec.palaceNorm === "Huynh Đệ");
    }
    const scopeText = matchedSec ? matchedSec.body : nfc;

    const canChi = VI_STEMS[palaceObj.stem] + " " + VI_BRANCHES[palaceObj.branch];
    if (canChi && !scopeText.includes(canChi)) {
      violations.push({
        palace: palaceLabel,
        missingItem: "Can Chi cung (" + canChi + ")",
      });
    }

    const majorStars = palaceObj.stars.filter((st) => st.type === "major");
    if (majorStars.length === 0) {
      if (!/(?:mượn sao|vô chính diệu|đối cung)/iu.test(scopeText)) {
        violations.push({
          palace: palaceLabel,
          missingItem: "Ghi chú mượn sao (Vô Chính Diệu)",
        });
      }
    } else {
      for (const st of majorStars) {
        const starVi = translateStarName(st.name);
        if (starVi && !scopeText.includes(starVi)) {
          violations.push({
            palace: palaceLabel,
            missingItem: "Chính tinh " + starVi,
          });
        }
        if (st.brightnessRaw) {
          const b9 = translateBrightness(st.brightnessRaw) as BrightnessLevel9Vi;
          const b4 = BRIGHTNESS_9_TO_4[b9];
          if (b4 && !scopeText.toLowerCase().includes(b4.toLowerCase())) {
            violations.push({
              palace: palaceLabel,
              missingItem: "Độ sáng 4 mức (" + b4 + ") cho " + starVi,
            });
          }
        }
        if (st.siHua) {
          const huaVi = translateSiHua(st.siHua);
          if (huaVi && !scopeText.includes(huaVi)) {
            violations.push({
              palace: palaceLabel,
              missingItem: "Nhãn Hóa bản mệnh (" + huaVi + ") cho " + starVi,
            });
          }
        }
      }
    }

    const selfSihuas = detectSelfSihua(palaceObj);
    if (selfSihuas.length > 0 && !/tự hóa/iu.test(scopeText)) {
      violations.push({
        palace: palaceLabel,
        missingItem: "Tự hóa cung (" + selfSihuas.map((x) => translateSiHua(x.siHua)).join(", ") + ")",
      });
    }
  }

  return violations;
}

export function measureCh8ChecklistViolations(text: string): Ch8ChecklistViolationDetail[] {
  const nfc = (text || "").normalize("NFC");
  const lines = nfc.split(/\r?\n/);
  const out: Ch8ChecklistViolationDetail[] = [];
  for (const raw of lines) {
    const s = raw.trim();
    if (!/^(?:[-*•]|\d+\.)\s+/.test(s)) continue;
    const body = s.replace(/^(?:[-*•]|\d+\.)\s+/, "").trim();
    if (!body) continue;
    const hasAction = CL_ACTION_VERBS.some((v) =>
      new RegExp("(?<!\\p{L})" + v + "(?!\\p{L})", "iu").test(body),
    );
    if (!hasAction) {
      out.push({
        item: body.slice(0, 90),
        reason: "Mục checklist thiếu động từ hành động cụ thể theo CL-03",
      });
    }
  }
  return out;
}

export function auditChapterStyle(
  text: string,
  options?: ChapterStyleAuditOptions,
): ChapterStyleAuditResult {
  const normalized = (text || "").normalize("NFC");
  const lines = normalized.split(/\r?\n/);

  const opening = measureOpeningSentence(normalized);
  const openingWordCount = opening.words;
  const openingPreview = opening.preview;
  const r01Violations = openingWordCount > 30 ? 1 : 0;

  const proseLines: string[] = [];
  const paragraphs: Array<{ text: string; anchorOffset: number }> = [];
  let currentPara: string[] = [];
  let pendingAnchorOffset = 0;

  let longBulletCount = 0;
  let longBulletSentenceCount = 0;
  let maxBulletWords = 0;
  const longBulletPreviews: string[] = [];

  for (const raw of lines) {
    const s = raw.trim();
    if (isBulletLine(s)) {
      const bw = countAuditWords(s);
      if (bw > maxBulletWords) maxBulletWords = bw;
      if (bw > 100) {
        longBulletCount += 1;
        if (longBulletPreviews.length < 3) {
          longBulletPreviews.push(s.slice(0, 90));
        }
      }
      const bulletBody = s.replace(/^(?:[-*]|\d+\.)\s+/, "");
      const bulletSents = bulletBody
        .replace(/(\d)\.(\d)/g, "$1\u0000$2")
        .split(/[.!?…]+/)
        .map((x) => x.replace(/\u0000/g, ".").trim())
        .filter(Boolean);
      for (const bs of bulletSents) {
        if (countAuditWords(bs) > 60) {
          longBulletSentenceCount += 1;
        }
      }
    }
    if (isStandaloneAnchorLine(s)) {
      if (currentPara.length > 0) {
        paragraphs.push({ text: currentPara.join(" "), anchorOffset: pendingAnchorOffset });
        currentPara = [];
        pendingAnchorOffset = 0;
      }
      pendingAnchorOffset = 1;
      continue;
    }
    if (!s || isNonProseLine(s)) {
      if (currentPara.length > 0) {
        paragraphs.push({ text: currentPara.join(" "), anchorOffset: pendingAnchorOffset });
        currentPara = [];
        pendingAnchorOffset = 0;
      }
      if (s) pendingAnchorOffset = 0;
      continue;
    }
    proseLines.push(s.endsWith(":") && !s.endsWith(":]") ? `${s.slice(0, -1)}.` : s);
    currentPara.push(s);
  }
  if (currentPara.length > 0) {
    paragraphs.push({ text: currentPara.join(" "), anchorOffset: pendingAnchorOffset });
  }

  const prose = proseLines.join(" ");
  const sentences = prose
    .replace(/(\d)\.(\d)/g, "$1\u0000$2")
    .split(/[.!?…]+/)
    .map((x) => x.replace(/\u0000/g, ".").trim())
    .filter(Boolean);

  let maxSentenceWords = 0;
  let longSentenceCount = 0;
  const longSentencePreviews: string[] = [];
  for (const sent of sentences) {
    const wc = countAuditWords(sent);
    if (wc > maxSentenceWords) maxSentenceWords = wc;
    if (wc > 60) {
      longSentenceCount += 1;
      if (longSentencePreviews.length < 3) {
        longSentencePreviews.push(sent.slice(0, 90));
      }
    }
  }

  let maxParagraphWords = 0;
  let longParagraphCount = 0;
  for (const para of paragraphs) {
    const wc = countAuditWords(para.text) + para.anchorOffset;
    if (wc > maxParagraphWords) maxParagraphWords = wc;
    if (wc > 120) longParagraphCount += 1;
  }

  const r03 = measureR03Violations(normalized, options?.sectionId);
  const r03Violations = r03.count;
  const r03ViolationDetails = r03.details;

  const r05Matches = measureR05Violations(normalized);
  const r05Violations = r05Matches.length;

  const missingCh8Sections: number[] = [];

  const wordCount = countNetChapterWords(normalized);
  const isTooShort =
    typeof options?.expectedMinWords === "number" && wordCount < options.expectedMinWords;
  const isTooLong =
    typeof options?.expectedMaxWords === "number" && wordCount > options.expectedMaxWords;
  const bracketTagCount = (normalized.match(/\[[^\]]+\]/g) ?? []).length;

  const isCh1To6 = Boolean(options?.sectionId && CH1_TO_6_SECTIONS.has(options.sectionId));
  const kyLinesS3 = isCh1To6 ? extractKyLinesS3(normalized) : [];
  const allowedKyLines = getAllowedKyLinesForSection(options?.sectionId, options?.chart);
  const extraKyLines = Math.max(0, kyLinesS3.length - allowedKyLines);
  const kySentenceCandidates = isCh1To6
    ? extractKySentencesForLabelAudit(normalized)
    : [];
  const kyS3Set = new Set(kyLinesS3);
  const kyLabelUnion = Array.from(new Set([...kyLinesS3, ...kySentenceCandidates]));
  const kyLabelViolations = isCh1To6
    ? measureKyLabelViolations(kyLabelUnion, options?.chart, kyS3Set)
    : [];

  const tuHoaClaimsAll = options?.chart ? findTuHoaClaims(normalized, options.chart) : [];
  const tuHoaEllipticalCount = tuHoaClaimsAll.filter((c) => c.isEllipticalOmittedStar).length;
  const tuHoaViolationDetails = measureTuHoaViolations(normalized, options?.chart);
  const tuHoaViolations = tuHoaViolationDetails.length;

  const isHorizon5y = options?.sectionId === "horizon_5y";
  const ch7Hua = isHorizon5y
    ? measureCh7HuaViolations(normalized)
    : { details: [], tableYears: [] };
  const ch7HuaViolations = ch7Hua.details.length;
  const ch7R04Count = isHorizon5y ? measureCh7R04(normalized) : 0;
  const ch7R04Failed = isHorizon5y && ch7R04Count < 2;
  const repeatedSentenceViolations = isHorizon5y
    ? measureRepeatedSentences(sentences)
    : [];

  const ch8R04 = { passedCount: 0, expectedCount: 0, missingYears: [] as number[] };
  const ch8R04Failed = false;
  const ch8R04Violations = 0;

  const clarityResult = lintClarity(normalized, {
    sectionId: options?.sectionId,
    properNames: options?.chart?.birthInfo?.name ? [options.chart.birthInfo.name] : undefined,
    disabledRules: options?.disabledClarityRules,
  });
  const clarityViolations = clarityResult.violations;
  const clarityWarnings = clarityResult.warnings;
  const cl00ReplacementCount = clarityResult.cl00Count;
  const cl00Logs = clarityResult.cl00Logs;
  const cl00RewriteRecommended = clarityResult.cl00RewriteRecommended;

  const omissionViolations = options?.disableOmissionGate
    ? []
    : measurePalaceOmissions(normalized, options?.sectionId, options?.chart);

  const ch8ChecklistViolations =
    options?.sectionId === "horizon_10y" ? measureCh8ChecklistViolations(normalized) : [];

  const isPalaceGroup =
    options?.chapterMode === "palace_group" ||
    options?.sectionId === "palaces_core" ||
    options?.sectionId === "palaces_family" ||
    options?.sectionId === "palaces_social_health";
  const palaceR04MissingPalaces = isPalaceGroup ? measurePalaceR04Missing(normalized) : [];
  const palaceR04MissingCount = palaceR04MissingPalaces.length;
  const isCh56Year =
    options?.sectionId === "year_2026" || options?.sectionId === "year_2027";
  const ch56R04Missing = isCh56Year
    ? !(GATE_R04_CAUSE_THEN_STAR_RE.test(normalized) || GATE_R04_STAR_THEN_CAUSE_RE.test(normalized))
    : false;

  const shortDeficit =
    isTooShort && typeof options?.expectedMinWords === "number"
      ? options.expectedMinWords - wordCount
      : 0;
  const shortPenalty =
    shortDeficit === 0 ? 0 : Math.min(10, Math.ceil(shortDeficit / 50));
  const overExcess =
    isTooLong && typeof options?.expectedMaxWords === "number"
      ? wordCount - options.expectedMaxWords
      : 0;
  const overPenaltyBase =
    overExcess === 0 ? 0 : Math.min(3, Math.ceil(overExcess / 150));
  const isProjectedOver =
    typeof options?.projectedTotalWords === "number" &&
    options.projectedTotalWords > PROJECTED_TOTAL_WORDS_THRESHOLD;
  const softCapFactor = isProjectedOver ? 1.0 : 1.25;
  const isHeavyOverSoftValve =
    typeof options?.expectedMaxWords === "number" &&
    wordCount > options.expectedMaxWords * softCapFactor;
  const overPenalty = isHeavyOverSoftValve
    ? Math.min(
        10,
        overPenaltyBase * 2 +
          Math.ceil((wordCount - options.expectedMaxWords! * softCapFactor) / 250),
      )
    : overPenaltyBase;

  const r05Penalty = Math.min(12, r05Violations * 3);
  const ch7R04Penalty = ch7R04Failed ? 3 : 0;

  const starPalaceSentenceWordRatio = measureStarPalaceSentenceWordRatio(
    normalized,
    wordCount,
  );
  const starPalaceRatioThreshold = resolveStarPalaceRatioThreshold(
    options?.sectionId,
    options?.chapterMode,
  );
  const starPalaceRatioExceeded =
    starPalaceRatioThreshold !== null &&
    starPalaceSentenceWordRatio > starPalaceRatioThreshold;
  const starPalaceRatioPenalty = starPalaceRatioExceeded
    ? Math.ceil((starPalaceSentenceWordRatio - starPalaceRatioThreshold!) * 20)
    : 0;
  const missingPalaceSections = measurePalaceCompleteness(normalized, options?.sectionId);
  const starPalaceRatioBreakdown = measureStarPalaceRatioBreakdown(normalized, wordCount, starPalaceSentenceWordRatio);
  const styleScore =
    missingCh8Sections.length * 10 +
    kyLabelViolations.length * 5 +
    tuHoaViolations * 3 +
    shortPenalty +
    overPenalty +
    r05Penalty +
    ch7HuaViolations * 3 +
    ch7Hua.tableYears.length * 3 +
    ch7R04Penalty +
    repeatedSentenceViolations.length * 3 +
    ch8R04Violations * 3 +
    palaceR04MissingCount * 4 +
    (ch56R04Missing ? 4 : 0) +
    (longSentenceCount + longBulletCount + longParagraphCount) * 3 +
    (r01Violations + r03Violations) * 2 +
    clarityViolations.length * 3 +
    omissionViolations.length * 4 + missingPalaceSections.length * 4 +
    ch8ChecklistViolations.length * 2 + starPalaceRatioPenalty;

  const passed =
    r01Violations === 0 &&
    r03Violations === 0 &&
    r05Violations === 0 &&
    extraKyLines === 0 &&
    kyLabelViolations.length === 0 &&
    tuHoaViolations === 0 &&
    longSentenceCount === 0 &&
    longBulletCount === 0 &&
    !isTooShort &&
    !isTooLong &&
    ch7HuaViolations === 0 &&
    ch7Hua.tableYears.length === 0 &&
    !ch7R04Failed &&
    repeatedSentenceViolations.length === 0 &&
    !ch8R04Failed &&
    palaceR04MissingCount === 0 &&
    !ch56R04Missing &&
    clarityViolations.length === 0 &&
    omissionViolations.length === 0 && missingPalaceSections.length === 0 &&
    !starPalaceRatioExceeded &&
    ch8ChecklistViolations.length === 0 &&
    styleScore <= 3;

  return {
    openingWordCount,
    openingPreview,
    r01Violations,
    maxSentenceWords,
    longSentenceCount,
    longSentencePreviews,
    longBulletCount,
    longBulletSentenceCount,
    maxBulletWords,
    longBulletPreviews,
    maxParagraphWords,
    longParagraphCount,
    r03Violations,
    r03ViolationDetails,
    r05Violations,
    r05Matches,
    missingCh8Sections,
    wordCount,
    isTooShort,
    isTooLong,
    bracketTagCount,
    kyLinesS3,
    allowedKyLines,
    kyLabelViolations,
    tuHoaViolations,
    tuHoaViolationDetails,
    tuHoaEllipticalCount,
    ch7HuaViolations,
    ch7HuaViolationDetails: ch7Hua.details,
    ch7TableYears: ch7Hua.tableYears,
    ch7R04Count,
    repeatedSentenceViolations,
    ch8R04PassedCount: ch8R04.passedCount,
    ch8R04ExpectedCount: ch8R04.expectedCount,
    ch8R04MissingYears: ch8R04.missingYears,
    palaceR04MissingCount,
    palaceR04MissingPalaces,
    ch56R04Missing,
    clarityViolations,
    clarityWarnings,
    cl00ReplacementCount,
    cl00Logs,
    cl00RewriteRecommended,
    omissionViolations,
    missingPalaceSections,
    starPalaceRatioBreakdown,
    ch8ChecklistViolations,
    starPalaceSentenceWordRatio,
    starPalaceRatioThreshold,
    styleScore,
    passed,
  };
}

export function buildStyleRetryAddendum(
  audit: ChapterStyleAuditResult,
  options?: ChapterStyleAuditOptions,
): string {
  const issues: string[] = [];
  if (audit.cl00RewriteRecommended) {
    issues.push(
      "- Chương có " + audit.cl00ReplacementCount + " cụm cần chuẩn hóa CL-00 (>= 3): viết lại toàn chương bằng ngôn ngữ đời sống rõ nghĩa, không dùng cụm cấm.",
    );
  }
  if (audit.clarityViolations.length > 0) {
    const sampleCl = audit.clarityViolations
      .slice(0, 5)
      .map((v) => "[" + v.rule + "] \"" + v.sentence.slice(0, 70) + "...\" -> " + v.reason)
      .join("; ");
    issues.push(
      "- Có " + audit.clarityViolations.length + " câu trượt cổng rõ nghĩa (CL): " + sampleCl + ". Sửa từng câu theo hành động cụ thể, đối tượng đời sống và mốc/số rõ ràng.",
    );
  }
  if (audit.omissionViolations.length > 0) {
    const allOm = audit.omissionViolations
      .map((o) => o.palace + ": thiếu " + o.missingItem)
      .join("; ");
    issues.push(
      "- Cổng chống bỏ sót dữ kiện cứng (1.4) phát hiện thiếu (" + audit.omissionViolations.length + " mục): " + allOm + ". Bổ sung đầy đủ nguyên văn từng mục thiếu vào thân bài hoặc dòng Căn cứ: ghi chính xác từ độ sáng 4 mức (thế mạnh / khá / trung bình / thế yếu) ngay sau tên sao và nêu đúng tên sao/cung; Can Chi ghi trong tiêu đề mục dạng Cung X (Can Chi).",
    );
  if (audit.missingPalaceSections.length > 0) {
    issues.push(
      "- Thiếu đề mục cung bắt buộc theo chapter-map (" + audit.missingPalaceSections.length + " cung): " + audit.missingPalaceSections.join(", ") + ". Bổ sung đầy đủ đề mục đánh số thứ tự (1., 2., ...) Cung <Tên Cung> (<Can Chi>) kèm phân tích và dòng Tóm lại:/Khuyên:.",
    );
  }
  }
  if (audit.ch8ChecklistViolations.length > 0) {
    issues.push(
      "- Có " + audit.ch8ChecklistViolations.length + " mục checklist chương 8 thiếu động từ hành động cụ thể theo CL-03.",
    );
  }
  if (audit.r01Violations > 0) {
    const previewNote = audit.openingPreview
      ? ` (đoạn đầu: "${audit.openingPreview}...")`
      : "";
    issues.push(
      `- Câu mở đầu chương đang dài ${audit.openingWordCount} từ (> 30 từ)${previewNote}: rút ngắn câu mở đầu xuống ≤ 25 từ, mở bằng kết luận.`,
    );
  }
  if (audit.longSentenceCount > 0) {
    const previews =
      audit.longSentencePreviews.length > 0
        ? ` — ví dụ: ${audit.longSentencePreviews.map((p) => `"${p}..."`).join("; ")}`
        : "";
    issues.push(
      `- Có ${audit.longSentenceCount} câu vượt 60 từ (dài nhất ${audit.maxSentenceWords} từ)${previews}: tách các câu dài thành câu ngắn ≤ 60 từ.`,
    );
  }
  if (audit.longBulletCount > 0) {
    const previews =
      audit.longBulletPreviews.length > 0
        ? ` — ví dụ: ${audit.longBulletPreviews.map((p) => `"${p}..."`).join("; ")}`
        : "";
    issues.push(
      `- Có ${audit.longBulletCount} gạch đầu dòng vượt 100 từ (dài nhất ${audit.maxBulletWords} từ)${previews}: tách thành các gạch ngắn ≤ 100 từ, mỗi câu ≤ 60 từ.`,
    );
  } else if (audit.longBulletSentenceCount > 0) {
    issues.push(
      `- Có ${audit.longBulletSentenceCount} câu trong gạch đầu dòng vượt 60 từ: tách các câu dài trong gạch thành câu ngắn ≤ 60 từ.`,
    );
  }
  if (audit.longParagraphCount > 0) {
    issues.push(
      `- Có ${audit.longParagraphCount} đoạn văn xuôi vượt 120 từ (dài nhất ${audit.maxParagraphWords} từ): tách thành các đoạn ngắn ≤ 120 từ.`,
    );
  }
  if (audit.r03Violations > 0) {
    const detailStr =
      audit.r03ViolationDetails.length > 0
        ? ` (${audit.r03ViolationDetails.map((d) => `${d.palace}: ${d.reason}`).join("; ")})`
        : "";
    issues.push(
      `- Có ${audit.r03Violations} cung vi phạm R-03${detailStr}: mỗi cung phải có tiêu đề \`### Cung <Tên Cung> (<Can Chi>)\` và đúng 1 dòng kết luận in đậm ≤ 40 từ ngay dưới tiêu đề.`,
    );
  }
  if (audit.ch56R04Missing) {
    issues.push(
      `- Chương thiếu câu "vì sao" nêu tên sao + từ nguyên nhân (vì/nhờ/do/nên/khiến) trong cùng một câu.`,
    );
  }
  if (audit.palaceR04MissingCount > 0) {
    const palaceDetails = audit.palaceR04MissingPalaces.map((palaceLabel) => {
      const baseName = palaceLabel
        .replace(/^Cung\s+/iu, "")
        .replace(/\s*\([^)]*\)\s*$/u, "")
        .trim()
        .toLowerCase();
      const matchedPalace = options?.chart?.palaces?.find((pal) => {
        const viName = translatePalaceName(pal.name).toLowerCase();
        return viName === baseName || (baseName === "mệnh" && viName === "mệnh cung");
      });
      if (!matchedPalace) return palaceLabel;
      const stars = (matchedPalace.stars ?? [])
        .map((st) => translateStarName(st.name, false))
        .filter(Boolean);
      const uniqueStars = Array.from(new Set(stars)).slice(0, 10);
      return uniqueStars.length > 0
        ? `${palaceLabel} (sao thật tại cung: ${uniqueStars.join(", ")})`
        : palaceLabel;
    });
    issues.push(
      `- Có ${audit.palaceR04MissingCount} cung thiếu câu "vì sao" nêu tên sao + từ nguyên nhân (vì/nhờ/do/nên/khiến) trong cùng một câu: ${palaceDetails.join("; ")}. CHỈ dùng sao thực sự đóng tại chính cung đó theo danh sách sao trên, không mượn sao từ cung khác.`,
    );
  }
  if (audit.r05Violations > 0) {
    const r05List = audit.r05Matches
      .slice(0, 4)
      .map((m) => `${m.term} ("${m.preview}")`)
      .join("; ");
    issues.push(
      `- Còn ${audit.r05Violations} thuật ngữ cấm R-05 (${r05List}): thay "cát tinh/sát tinh" bằng "sao tốt/sao xấu"; bỏ "phi tinh"; "tự hóa" chỉ dùng dạng chuẩn (<Sao> tự hóa <Hóa>) hoặc đổi sang "tự phát động".`,
    );
  }
  if (
    audit.ch8R04ExpectedCount > 0 &&
    audit.ch8R04PassedCount < Math.ceil(audit.ch8R04ExpectedCount * 0.8)
  ) {
    issues.push(
      `- Chương 8 thiếu gạch "- **Điểm đáng chú ý:** <tên sao> …" ở các năm (${audit.ch8R04MissingYears.join(", ")}): mỗi khối năm §3 phải có tiêu đề \`#### Năm YYYY (X tuổi)\` và đúng 1 gạch \`- **Điểm đáng chú ý:** <tên sao> …\` (đạt tối thiểu ${Math.ceil(audit.ch8R04ExpectedCount * 0.8)}/${audit.ch8R04ExpectedCount} năm).`,
    );
  }
  if (audit.missingCh8Sections.length > 0) {
    issues.push(
      `- Chương 8 thiếu đề mục ${audit.missingCh8Sections.map((n) => `### ${n}.`).join(", ")}: viết đủ 5 đề mục từ ### 1. đến ### 5. theo đúng thứ tự.`,
    );
  }
  if (audit.bracketTagCount > 120) {
    issues.push(
      `- Tổng số nhãn [...] quá nhiều (${audit.bracketTagCount} > 120): bỏ toàn bộ nhãn [...] trong văn xuôi, chỉ giữ nhãn độ sáng đầu tiên của mỗi sao.`,
    );
  }
  if (audit.kyLinesS3.length > audit.allowedKyLines) {
    const targets = resolveDaXianKyTargets(options?.chart);
    const curDesc =
      targets.currentPalaceVi && targets.currentChapter
        ? `${targets.currentPalaceVi}, ch.${targets.currentChapter}`
        : "đúng chương cung Đại Hạn hiện tại";
    const nextDesc =
      targets.nextPalaceVi && targets.nextChapter
        ? `${targets.nextPalaceVi}, ch.${targets.nextChapter}`
        : "đúng chương cung Đại Hạn kế tiếp";
    const extraPreviews = audit.kyLinesS3
      .slice(audit.allowedKyLines)
      .map((ln) => `"${ln.slice(0, 90)}..."`)
      .join("; ");
    issues.push(
      `- Chương này có ${audit.kyLinesS3.length} dòng Kỳ đủ 4 Hóa Đại Hạn (vượt mức cho phép ${audit.allowedKyLines}): chỉ giữ dòng Kỳ Đại Hạn hiện tại ở đúng chương cung Đại Hạn hiện tại (${curDesc}) và dòng Kỳ Đại Hạn kế tiếp ở đúng chương cung Đại Hạn kế tiếp (${nextDesc}); KHÔNG viết dòng Kỳ ở ch.1 §3 hay các chương khác (cần bỏ: ${extraPreviews}).`,
    );
  }
  if (audit.tuHoaViolations > 0) {
    const first = audit.tuHoaViolationDetails[0];
    const hint = first
      ? ` (${first.starName} tự hóa ${first.hua}: "${first.sentencePreview}...")`
      : "";
    issues.push(
      `- Phát hiện ${audit.tuHoaViolations} khẳng định "tự hóa" không khớp can cung chứa sao${hint}: chỉ dùng "tự hóa <Hóa>" khi chính can cung chứa sao hóa ra sao đó; nếu Hóa khớp can Đại Hạn/Lưu Niên thì ghi rõ "Hóa <Hóa> theo can Đại Hạn/Lưu Niên".`,
    );
  }
  if ((audit.tuHoaEllipticalCount ?? 0) > 0) {
    issues.push(
      `- Có ${audit.tuHoaEllipticalCount} cụm lược sao ("việc/sự tự hóa ...") chưa nêu rõ tên sao đi kèm: luôn viết rõ tên sao ngay trước cụm "tự hóa <Hóa>" (ví dụ "Vũ Khúc tự hóa Kỵ").`,
    );
  }
  if (audit.kyLabelViolations.length > 0) {
    const targets = resolveDaXianKyTargets(options?.chart);
    const curInfo = `${targets.currentPalaceVi ?? "?"} (${targets.currentAgeRange ?? "?"} tuổi)`;
    const nextInfo = `${targets.nextPalaceVi ?? "?"} (${targets.nextAgeRange ?? "?"} tuổi)`;
    const reasons = audit.kyLabelViolations.map((v) => v.reason).join("; ");
    issues.push(
      `- Sai nhãn hoặc khoảng tuổi dòng Kỳ Đại Hạn (${reasons}): Đại Hạn hiện tại đúng là ${curInfo}, Đại Hạn kế tiếp đúng là ${nextInfo}.`,
    );
  }
  if (audit.ch7TableYears.length > 0) {
    issues.push(
      `- Khối năm ch.7 (${audit.ch7TableYears.join(", ")}) có bảng "| ... |": bỏ hoàn toàn bảng liệt kê trong các khối #### Năm YYYY, viết bằng văn xuôi.`,
    );
  }
  if (audit.ch7HuaViolationDetails.length > 0) {
    const descList = audit.ch7HuaViolationDetails.map((d) => {
      const reasons: string[] = [];
      if (d.count !== 1) reasons.push(`số câu chứa ${d.hua} = ${d.count} (cần đúng 1 câu)`);
      if (d.wordCount > 40) reasons.push(`độ dài ${d.wordCount} từ (> 40 từ)`);
      if (d.otherHuas.length > 0) reasons.push(`chứa Hóa khác (${d.otherHuas.join(", ")})`);
      return `Năm ${d.year} · ${d.hua}: ${reasons.join("; ")}`;
    });
    issues.push(
      `- Vi phạm luật 4 câu Hóa khối năm ch.7 (${descList.join(" | ")}): mỗi khối năm viết đủ 4 câu Hóa thành 2 đoạn (mỗi đoạn 2 câu, cách nhau bằng dòng trống, mỗi đoạn ≤ 120 từ), mỗi câu đúng 1 Hóa và ≤ 40 từ; CẤM nhắc Hóa khác trong mỗi câu Hóa kể cả trong ngoặc "(trùng …)" (trong ngoặc chỉ nêu tên cung); câu lý giải cuối khối viết thành đoạn riêng và KHÔNG nhắc lại tên Hóa nào.`,
    );
  }
  if (options?.sectionId === "horizon_5y" && audit.ch7R04Count < 2) {
    issues.push(
      `- Mục 3 và mục 4 ch.7 mới có ${audit.ch7R04Count} câu nêu đủ tên sao + tên cung (cần tối thiểu 2): mỗi mục §3 và §4 phải có ít nhất 1 câu nêu rõ tên sao + tên cung cụ thể.`,
    );
  }
  if (audit.repeatedSentenceViolations.length > 0) {
    const repDesc = audit.repeatedSentenceViolations
      .map((r) => `"${r.sentence}..." (${r.count} lần)`)
      .join("; ");
    issues.push(
      `- Có câu văn xuôi lặp nguyên văn ≥ 3 lần (${repDesc}): diễn đạt đa dạng theo dữ kiện từng năm, cấm lặp boilerplate.`,
    );
  }
  if (
    audit.isTooShort &&
    typeof options?.expectedMinWords === "number" &&
    typeof options?.expectedMaxWords === "number"
  ) {
    let guidance = "";
    if (audit.isTooShort) {
      const deficit = options.expectedMinWords - audit.wordCount;
      let sectionHint = "";
      if (options.sectionId === "horizon_5y") {
        sectionHint = "Mở rộng mục 3 và mục 4 bằng câu nêu tên sao và cung, CẤM đệm vào khối năm.";
      } else if (
        options.chapterMode === "palace_group" ||
        (options.sectionId && options.sectionId.startsWith("palaces_"))
      ) {
        sectionHint = "Thêm câu giải thích vì-sao (sao + cung + tam phương) cho từng cung.";
      } else if (options.sectionId === "chapter_overview") {
        sectionHint = "Mở rộng mục 2 và mục 4.";
      } else if (options.chapterMode === "period") {
        sectionHint = "Mở rộng phân tích phần Tam Phương Tứ Chính.";
      }
      guidance = ` (thiếu ${deficit} từ). ${sectionHint}`;
    }
    issues.push(
      `- Độ dài chương hiện tại ${audit.wordCount} từ, cần điều chỉnh về khoảng ${options.expectedMinWords}–${options.expectedMaxWords} từ${guidance}`,
    );
  }
  if (audit.isTooLong && typeof options?.expectedMaxWords === "number") {
    issues.push(
      "- Độ dài chương hiện tại " +
        audit.wordCount +
        " từ, vượt trần " +
        options.expectedMaxWords +
        " từ: rút gọn xuống không vượt trần, ưu tiên cắt câu lặp và phân tích sao thừa, giữ đủ dữ kiện cứng 1.4, dòng Căn cứ và dòng Tóm lại/Khuyên.",
    );
  }
  if (
    audit.starPalaceRatioThreshold !== null &&
    audit.starPalaceSentenceWordRatio > audit.starPalaceRatioThreshold
  ) {
    issues.push(
      "- Tỉ lệ câu chứa tên sao/cung hiện tại " +
        audit.starPalaceSentenceWordRatio.toFixed(2) +
        " vượt ngưỡng " +
        audit.starPalaceRatioThreshold.toFixed(2) +
        ": chuyển nhắc tên sao/cung trong văn xuôi vào dòng Căn cứ, văn xuôi chỉ giữ luận giải đời sống và tối đa 1 câu vì-sao mỗi mục.",
    );
  }
  if (issues.length === 0) return "";
  return `\n\n[YÊU CẦU SỬA VĂN PHONG & CẤU TRÚC — BẮT BUỘC]:\n${issues.join("\n")}`;
}


const HUA_KEY_TO_VI: Record<SiHua, string> = {
  禄: "Lộc",
  权: "Quyền",
  科: "Khoa",
  忌: "Kỵ",
};

function buildPhysicalStarSelfHuaMap(chart: ZiweiChart): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const palace of chart.palaces) {
    const sh = getSiHuaByStem(palace.stem);
    const starNames = new Set(
      palace.stars.map((st) => translateStarName(st.name, false).toLowerCase()),
    );
    for (const [k, rawStar] of Object.entries(sh) as [SiHua, string][]) {
      const viStar = translateStarName(rawStar, false).toLowerCase();
      if (!viStar || !starNames.has(viStar)) continue;
      let set = map.get(viStar);
      if (!set) {
        set = new Set<string>();
        map.set(viStar, set);
      }
      set.add(HUA_KEY_TO_VI[k]);
    }
  }
  return map;
}

export interface TuHoaClaim {
  lineIndex: number;
  sentence: string;
  matchedText: string;
  matchStartInSent: number;
  matchEndInSent: number;
  hua: string;
  candidates: string[];
  isSelfHuaViolation: boolean;
  violationReason: string;
  inYearBlock: boolean;
  currentYearHeading: number | null;
  isEllipticalOmittedStar?: boolean;
}

export function findTuHoaClaims(
  text: string,
  chart?: ZiweiChart,
): TuHoaClaim[] {
  if (!chart || !Array.isArray(chart.palaces)) return [];
  const selfHuaMap = buildPhysicalStarSelfHuaMap(chart);
  const claims: TuHoaClaim[] = [];

  const starRe = new RegExp(`(?<!\\p{L})(${CH8_STAR_SOURCE})(?!\\p{L})`, "giu");
  const tuHoaRe =
    /tự\s+(?:hóa|phát\s+động\s+Hóa|phát\s+động)\s+(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/giu;
  const ofStarRe = new RegExp(`^\\s+của\\s+(?:sao\\s+)?(${CH8_STAR_SOURCE})(?!\\p{L})`, "iu");

  const immediateStarGroupRe = new RegExp(
    `((?:sao\\s+)?(?:${CH8_STAR_SOURCE})(?:\\s*\\[[^\\]]+\\])?(?:\\s*(?:,|và|cùng|cùng\\s+với)\\s*(?:sao\\s+)?(?:${CH8_STAR_SOURCE})(?:\\s*\\[[^\\]]+\\])?)*)(?:\\s+(?:cùng|đồng\\s+thời|cũng|lại|có\\s+thể|dễ))?\\s*$`,
    "iu",
  );
  const ellipticalRe =
    /(?:^|[\s,;:(])(?:việc|sự|hiện\s+tượng|tình\s+trạng|xu\s+hướng|dấu\s+hiệu|nguy\s+cơ)(?:\s+(?:bị|dễ|lại|tiếp\s+tục))?\s*$/iu;
  const ofStarClauseRe = new RegExp(
    `của\\s+(?:sao\\s+)?(?:${CH8_STAR_SOURCE})(?!\\p{L})`,
    "giu",
  );

  const lines = text.split(/\r?\n/);
  let inYearBlock = false;
  let currentYearHeading: number | null = null;
  let prevSentClaims: TuHoaClaim[] = [];

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const trimmed = lines[lineIndex].trim();
    const yearHeadingMatch = trimmed.match(/^#{2,4}\s*Năm\s+(20\d{2})\b/iu);
    if (yearHeadingMatch) {
      inYearBlock = true;
      currentYearHeading = Number(yearHeadingMatch[1]);
      prevSentClaims = [];
      continue;
    }
    if (/^#{1,3}\s+/.test(trimmed)) {
      inYearBlock = false;
      currentYearHeading = null;
      prevSentClaims = [];
      continue;
    }
    if (
      !trimmed ||
      trimmed.startsWith("#") ||
      trimmed.startsWith("|") ||
      trimmed.startsWith(">") ||
      trimmed === "---" ||
      trimmed === "***" ||
      trimmed === "___" ||
      /^\d+\.\s+\*\*/.test(trimmed)
    ) {
      if (trimmed.startsWith("#") || trimmed === "---" || trimmed === "***" || trimmed === "___") {
        prevSentClaims = [];
      }
      continue;
    }
    if (
      /^\*?Lưu ý:/iu.test(trimmed) ||
      /^[-*]\s*\*?\*?Lưu ý:/iu.test(trimmed) ||
      /^[-*]\s*\*\*Bản mệnh Hóa của sao năm\*\*/iu.test(trimmed)
    ) {
      continue;
    }
    const bulletYearMatch = trimmed.match(/^[-*]\s*(?:\*\*)?Năm\s+(20\d{2})\b/iu);
    const effectiveYearHeading = bulletYearMatch
      ? Number(bulletYearMatch[1])
      : currentYearHeading;
    const sents = trimmed.split(/(?<=[.!?…])\s+/u).filter(Boolean);
    for (const sent of sents) {
      const currentSentClaims: TuHoaClaim[] = [];
      tuHoaRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = tuHoaRe.exec(sent)) !== null) {
        const huaRaw = m[1];
        const hua =
          huaRaw.toLowerCase() === "kỵ"
            ? "Kỵ"
            : huaRaw.charAt(0).toUpperCase() + huaRaw.slice(1).toLowerCase();
        const after = sent.slice(m.index + m[0].length);
        const ofMatch = after.match(ofStarRe);
        const before = sent.slice(0, m.index);
        const immediateMatch = before.match(immediateStarGroupRe);
        let candidates: string[] = [];
        let isEllipticalOmittedStar = false;
        if (ofMatch) {
          candidates = [ofMatch[1]];
        } else if (immediateMatch) {
          const matches = Array.from(immediateMatch[1].matchAll(starRe), (sm) => sm[1]);
          candidates = Array.from(new Set(matches.map((x) => x.trim())));
        } else if (ellipticalRe.test(before)) {
          const pool = [...currentSentClaims, ...prevSentClaims];
          let resolved: string[] | null = null;
          for (let k = pool.length - 1; k >= 0; k -= 1) {
            if (pool[k].hua === hua && pool[k].candidates.length > 0) {
              resolved = [...pool[k].candidates];
              break;
            }
          }
          if (resolved) {
            candidates = resolved;
          } else {
            isEllipticalOmittedStar = true;
          }
        } else {
          const clauseStart = Math.max(before.lastIndexOf(","), before.lastIndexOf(";"));
          const clauseBefore = clauseStart >= 0 ? before.slice(clauseStart + 1) : before;
          const clauseCleaned = clauseBefore.replace(ofStarClauseRe, "");
          const matches = Array.from(clauseCleaned.matchAll(starRe), (sm) => sm[1]);
          if (matches.length > 0) {
            candidates = Array.from(new Set(matches.map((x) => x.trim())));
          }
        }

        let isSelfHuaViolation = false;
        let violationReason = "";
        if (candidates.length === 0) {
          const emptyClaim: TuHoaClaim = {
            lineIndex,
            sentence: sent,
            matchedText: m[0],
            matchStartInSent: m.index,
            matchEndInSent: m.index + m[0].length,
            hua,
            candidates: [],
            isSelfHuaViolation: false,
            violationReason: "",
            inYearBlock,
            currentYearHeading: effectiveYearHeading,
            isEllipticalOmittedStar,
          };
          claims.push(emptyClaim);
          currentSentClaims.push(emptyClaim);
          continue;
        }
        if (candidates.length === 1) {
          const star = candidates[0];
          const allowed = selfHuaMap.get(star.toLowerCase());
          if (!allowed || !allowed.has(hua)) {
            isSelfHuaViolation = true;
            violationReason = `Sao ${star} không nhận Hóa ${hua} từ can của cung chứa sao trong lá số`;
          }
        } else {
          const results = candidates.map((star) =>
            Boolean(selfHuaMap.get(star.toLowerCase())?.has(hua)),
          );
          const anyTrue = results.some(Boolean);
          const anyFalse = results.some((r) => !r);
          if (!anyTrue && anyFalse) {
            isSelfHuaViolation = true;
            violationReason = `Không sao ứng viên nào (${candidates.join(", ")}) nhận Hóa ${hua} từ can cung chứa sao`;
          }
        }

        const claimObj: TuHoaClaim = {
          lineIndex,
          sentence: sent,
          matchedText: m[0],
          matchStartInSent: m.index,
          matchEndInSent: m.index + m[0].length,
          hua,
          candidates,
          isSelfHuaViolation,
          violationReason,
          inYearBlock,
          currentYearHeading: effectiveYearHeading,
        };
        claims.push(claimObj);
        currentSentClaims.push(claimObj);
      }
      prevSentClaims = currentSentClaims;
    }
  }
  return claims;
}

export function measureTuHoaViolations(
  text: string,
  chart?: ZiweiChart,
): TuHoaViolationDetail[] {
  return findTuHoaClaims(text, chart)
    .filter((c) => c.isSelfHuaViolation)
    .map((c) => ({
      sentencePreview: c.sentence.slice(0, 90),
      starName: c.candidates.length === 1 ? c.candidates[0] : c.candidates.join("/"),
      hua: c.hua,
      reason: c.violationReason,
    }));
}

const VI_HUA_TO_KEY: Record<string, SiHua> = {
  "Lộc": "禄",
  "Quyền": "权",
  "Khoa": "科",
  "Kỵ": "忌",
};

function stemGivesHuaToStar(
  stemIndex: number | null,
  starVi: string,
  huaVi: string,
): boolean {
  if (stemIndex === null || stemIndex < 0 || stemIndex > 9) return false;
  const key = VI_HUA_TO_KEY[huaVi];
  if (!key) return false;
  const rawStar = getSiHuaByStem(stemIndex)[key];
  if (!rawStar) return false;
  return translateStarName(rawStar, false).toLowerCase() === starVi.toLowerCase();
}

function resolveLiuNianStemForClaim(
  claim: TuHoaClaim,
  options?: {
    sectionId?: string;
    periodContext?: { mode?: "dahan" | "liunian"; stemIndex?: number } | null;
  },
): number | null {
  if (
    options?.periodContext?.mode === "liunian" &&
    typeof options.periodContext.stemIndex === "number"
  ) {
    return options.periodContext.stemIndex;
  }
  if (claim.currentYearHeading !== null) {
    return getYearStemIndex(claim.currentYearHeading);
  }
  const sentYear = claim.sentence.match(/\b(20\d{2})\b/u);
  if (sentYear) {
    return getYearStemIndex(Number(sentYear[1]));
  }
  if (options?.sectionId === "year_2026") return getYearStemIndex(2026);
  if (options?.sectionId === "year_2027") return getYearStemIndex(2027);
  return null;
}

function resolveDaXianStemForClaim(
  claim: TuHoaClaim,
  chart: ZiweiChart,
  options?: {
    periodContext?: { mode?: "dahan" | "liunian"; stemIndex?: number } | null;
  },
): number | null {
  const ageMatch = claim.sentence.match(/(\d{1,3})\s*[–-]\s*(\d{1,3})\s*tuổi/u);
  if (ageMatch && Array.isArray(chart.daXians)) {
    const sAge = Number(ageMatch[1]);
    const eAge = Number(ageMatch[2]);
    const matchedDx = chart.daXians.find(
      (dx) => dx.startAge === sAge && dx.endAge === eAge,
    );
    if (matchedDx) {
      const pal = chart.palaces.find((p) => p.branch === matchedDx.palaceBranch);
      if (pal && typeof pal.stem === "number") return pal.stem;
    }
  }
  if (
    typeof chart.currentDaXianIndex === "number" &&
    Array.isArray(chart.daXians) &&
    chart.daXians[chart.currentDaXianIndex]
  ) {
    const curDx = chart.daXians[chart.currentDaXianIndex];
    const pal = chart.palaces.find((p) => p.branch === curDx.palaceBranch);
    if (pal && typeof pal.stem === "number") return pal.stem;
  }
  if (
    options?.periodContext?.mode === "dahan" &&
    typeof options.periodContext.stemIndex === "number"
  ) {
    return options.periodContext.stemIndex;
  }
  return null;
}

function escapeRegExpSimple(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function repairTuHoaWrongClaims(
  text: string,
  options?: {
    chart?: ZiweiChart;
    sectionId?: string;
    periodContext?: { mode?: "dahan" | "liunian"; stemIndex?: number } | null;
  },
): { text: string; repairedCount: number } {
  const chart = options?.chart;
  if (!text || !chart || !Array.isArray(chart.palaces)) {
    return { text, repairedCount: 0 };
  }
  const claims = findTuHoaClaims(text, chart).filter(
    (c) =>
      c.isSelfHuaViolation &&
      c.candidates.length >= 1 &&
      !(options?.sectionId === "horizon_5y" && c.inYearBlock),
  );
  if (claims.length === 0) {
    return { text, repairedCount: 0 };
  }

  const selfHuaMap = buildPhysicalStarSelfHuaMap(chart);
  const palaceToStars = new Map<string, Set<string>>();
  for (const palace of chart.palaces) {
    const pName = translatePalaceName(palace.name).toLowerCase();
    const sSet = new Set(
      palace.stars.map((st) => translateStarName(st.name, false).toLowerCase()),
    );
    palaceToStars.set(pName, sSet);
  }
  const palaceNamesSorted = Array.from(palaceToStars.keys()).sort((a, b) => b.length - a.length);
  const detectPalaceInText = (t: string): string | null => {
    const low = t.toLowerCase();
    for (const pn of palaceNamesSorted) {
      const esc = escapeRegExpSimple(pn);
      if (new RegExp("(?<!\\p{L})" + esc + "(?!\\p{L})", "iu").test(low)) {
        return pn;
      }
    }
    return null;
  };
  const starListRe = new RegExp("(?<!\\p{L})(" + CH8_STAR_SOURCE + ")(?!\\p{L})", "giu");
  const adjStarRe = new RegExp("(?:sao\\s+)?(" + CH8_STAR_SOURCE + ")\\s*" + String.fromCharCode(36), "iu");

  const lines = text.split(/\r?\n/);
  const claimsByLine = new Map<number, TuHoaClaim[]>();
  for (const c of claims) {
    const arr = claimsByLine.get(c.lineIndex) ?? [];
    arr.push(c);
    claimsByLine.set(c.lineIndex, arr);
  }

  let repairedCount = 0;
  for (const [lineIdx, lineClaims] of claimsByLine.entries()) {
    let lineText = lines[lineIdx];
    // Group by sentence, process each unique sentence
    const bySent = new Map<string, TuHoaClaim[]>();
    for (const c of lineClaims) {
      const arr = bySent.get(c.sentence) ?? [];
      arr.push(c);
      bySent.set(c.sentence, arr);
    }

    for (const [sent, sentClaims] of bySent.entries()) {
      let newSent = sent;
      // Apply from right to left so offsets stay valid
      const sorted = [...sentClaims].sort(
        (a, b) => b.matchStartInSent - a.matchStartInSent,
      );
      for (const claim of sorted) {
        const star = claim.candidates[0];
        const lnStem = claim.candidates.length === 1 ? resolveLiuNianStemForClaim(claim, options) : null;
        const dxStem = claim.candidates.length === 1 ? resolveDaXianStemForClaim(claim, chart, options) : null;
        const lnMatch = claim.candidates.length === 1 ? stemGivesHuaToStar(lnStem, star, claim.hua) : false;
        const dxMatch = claim.candidates.length === 1 ? stemGivesHuaToStar(dxStem, star, claim.hua) : false;

        let label: "Đại Hạn" | "Lưu Niên" | null = null;
        if (dxMatch && !lnMatch) {
          label = "Đại Hạn";
        } else if (lnMatch && !dxMatch) {
          label = "Lưu Niên";
        } else if (dxMatch && lnMatch) {
          const hasYearCtx =
            claim.currentYearHeading !== null ||
            /Lưu\s+Niên|\b20\d{2}\b/iu.test(claim.sentence) ||
            options?.sectionId === "year_2026" ||
            options?.sectionId === "year_2027";
          if (hasYearCtx) {
            label = "Lưu Niên";
          } else if (/Đại\s+Hạn/iu.test(claim.sentence)) {
            label = "Đại Hạn";
          }
        }
        if (!label) {
          let targetPalace = detectPalaceInText(newSent);
          if (!targetPalace) {
            for (let k = lineIdx - 1; k >= 0; k -= 1) {
              const lnTrim = lines[k].trim();
              if (/^(?:#{1,4}\s+|\d+\.\s+|\*\*\d+\.)/u.test(lnTrim)) {
                const dp = detectPalaceInText(lnTrim);
                if (dp) {
                  targetPalace = dp;
                  break;
                }
              }
            }
          }
          const seenStarLow = new Set<string>();
          const trueStars: string[] = [];
          starListRe.lastIndex = 0;
          let sm: RegExpExecArray | null;
          while ((sm = starListRe.exec(newSent)) !== null) {
            const stName = sm[1].trim();
            const stLow = stName.toLowerCase();
            if (seenStarLow.has(stLow)) continue;
            seenStarLow.add(stLow);
            if (!selfHuaMap.get(stLow)?.has(claim.hua)) continue;
            if (targetPalace && !palaceToStars.get(targetPalace)?.has(stLow)) continue;
            trueStars.push(stName);
          }
          if (trueStars.length === 1) {
            const trueStar = trueStars[0];
            const beforeClaim = newSent.slice(0, claim.matchStartInSent);
            const adjM = adjStarRe.exec(beforeClaim);
            const adjStarName = adjM?.[1]?.trim() ?? "";
            if (adjM && adjStarName && adjStarName.toLowerCase() !== trueStar.toLowerCase()) {
              const saoPrefix = /^sao\s+/iu.test(adjM[0]) ? "sao " : "";
              newSent = newSent.slice(0, adjM.index) + saoPrefix + trueStar + " tự hóa " + claim.hua + newSent.slice(claim.matchEndInSent);
              repairedCount += 1;
              continue;
            }
            if (!adjM || !adjStarName) {
              newSent = beforeClaim + trueStar + " tự hóa " + claim.hua + newSent.slice(claim.matchEndInSent);
              repairedCount += 1;
              continue;
            }
          }
          if (!/^tự\s+hóa\s+/iu.test(claim.matchedText)) {
            const tuPrefix = claim.matchedText.startsWith("T") ? "Tự" : "tự";
            newSent = `${newSent.slice(0, claim.matchStartInSent)}${tuPrefix} hóa ${claim.hua}${newSent.slice(claim.matchEndInSent)}`;
            repairedCount += 1;
          }
          continue;
        }

        const replacement = `Hóa ${claim.hua} theo can ${label}`;
        const before = newSent.slice(0, claim.matchStartInSent);
        const after = newSent.slice(claim.matchEndInSent);
        const punctMatch = after.match(/([.!?…]+)$/u);
        const trailingPunct = punctMatch ? punctMatch[1] : "";
        const afterBody = punctMatch
          ? after.slice(0, after.length - trailingPunct.length)
          : after;

        const starRe = new RegExp(`(?<!\\p{L})${escapeRegExpSimple(star)}(?!\\p{L})`, "iu");
        const huaRe = new RegExp(`(?<!\\p{L})${escapeRegExpSimple(claim.hua)}(?!\\p{L})`, "iu");
        const labelRe = new RegExp(`(?<!\\p{L})${escapeRegExpSimple(label)}(?!\\p{L})`, "iu");

        const isFallbackClause =
          /^\s*(?:hoặc|hay)\s+[^,;.!?…]+(?:\s*\([^()]*\))?\s*$/iu.test(afterBody) &&
          starRe.test(afterBody) &&
          huaRe.test(afterBody) &&
          labelRe.test(afterBody);

        if (isFallbackClause) {
          newSent = `${before}${replacement}${trailingPunct}`;
        } else {
          newSent = `${before}${replacement}${after}`;
        }
        repairedCount += 1;
      }
      if (newSent !== sent) {
        lineText = lineText.replace(sent, newSent);
      }
    }
    lines[lineIdx] = lineText;
  }

  return { text: lines.join("\n"), repairedCount };
}

export function extractLongSentencesOver60(
  text: string,
): { sentence: string; wordCount: number }[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  const lines = normalized.split("\n");
  const paragraphs: string[] = [];
  let buf: string[] = [];
  const flush = () => {
    if (buf.length === 0) return;
    paragraphs.push(buf.join(" "));
    buf = [];
  };
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (isNonProseLine(trimmed)) {
      flush();
    } else {
      buf.push(trimmed);
    }
  }
  flush();

  const result: { sentence: string; wordCount: number }[] = [];
  for (const para of paragraphs) {
    const sents = para.split(/(?<=[.!?…])\s+/u).filter(Boolean);
    for (const sent of sents) {
      const wc = countAuditWords(sent);
      if (wc > 60) {
        result.push({ sentence: sent, wordCount: wc });
      }
    }
  }
  return result;
}

export interface LongBulletTarget {
  lineIndex: number;
  text: string;
  wordCount: number;
  kind: "long_bullet" | "long_bullet_sentence";
}

export function extractLongBulletTargets(text: string): LongBulletTarget[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const targets: LongBulletTarget[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const s = lines[lineIndex].trim();
    if (!isBulletLine(s)) continue;
    const bw = countAuditWords(s);
    if (bw > 100) {
      targets.push({ lineIndex, text: s, wordCount: bw, kind: "long_bullet" });
      continue;
    }
    const bulletBody = s.replace(/^(?:[-*]|\d+\.)\s+/, "");
    const bulletSents = bulletBody
      .replace(/(\d)\.(\d)/g, "$1\u0000$2")
      .split(/[.!?…]+/)
      .map((x) => x.replace(/\u0000/g, ".").trim())
      .filter(Boolean);
    if (bulletSents.some((bs) => countAuditWords(bs) > 60)) {
      targets.push({ lineIndex, text: s, wordCount: bw, kind: "long_bullet_sentence" });
    }
  }
  return targets;
}


const Y2_BRIGHTNESS_RANK: Record<string, number> = {
  "Miếu": 9,
  "Vượng": 8,
  "Đắc": 7,
  "Lợi": 6,
  "Bình": 5,
  "Bất": 4,
  "Nhàn": 3,
  "Hãm": 2,
  "Địa": 1,
};

const Y2_BRIGHTNESS_PHRASES: Record<string, string> = {
  "Miếu": "phát huy mạnh mẽ năng lực cốt lõi",
  "Vượng": "được trợ lực dồi dào để phát triển ổn định",
  "Đắc": "có thế đứng thuận lợi để triển khai công việc",
  "Lợi": "dễ nắm bắt cơ hội khi giữ được nhịp độ đều đặn",
  "Bình": "vận hành ở mức trung hòa, cần chủ động tạo đà và giữ cân bằng",
  "Bất": "dễ gặp trở ngại nhỏ nếu thiếu sự chuẩn bị kỹ lưỡng",
  "Nhàn": "thiên về trạng thái ổn định chậm rãi, cần thêm động lực thúc đẩy",
  "Hãm": "dễ chịu áp lực và biến động nên cần thận trọng khi hành động",
  "Địa": "đòi hỏi sự kiên trì và kiểm soát rủi ro chặt chẽ",
};

const Y2_SIHUA_YEAR_PHRASES: Record<string, string> = {
  "禄": "tạo động lực mở rộng cơ hội công việc và nguồn thu nhập",
  "权": "thúc đẩy quyền chủ động trong công việc, giúp đương số chốt hạn chót và người phụ trách rõ ràng",
  "科": "giúp giữ nhịp ổn định nhờ uy tín và sự hỗ trợ của đồng nghiệp trong công việc",
  "忌": "đòi hỏi sự thận trọng với giấy tờ, hợp đồng và chi tiêu, kiểm soát rủi ro chặt chẽ",
};

function findPalaceInChartForY2(chart: ZiweiChart, headingLabel: string) {
  const cleanName = headingLabel.replace(/\s*(?:\([^)]*\)|\[[^\]]*\])/g, "").trim();
  const norm = (v: string) => {
    const t = v.trim();
    if (t === "Mệnh" || t === "Mệnh Cung") return "mệnh cung";
    if (t === "Nô Bộc" || t === "Giao Hữu") return "giao hữu";
    return t.toLowerCase();
  };
  const target = norm(cleanName);
  return chart.palaces.find((p) => norm(translatePalaceName(p.name)) === target);
}

function buildPalaceY2Sentence(chart: ZiweiChart, headingLabel: string): string | null {
  const palace = findPalaceInChartForY2(chart, headingLabel);
  if (!palace) return null;
  const palaceDisplay = headingLabel.replace(/\s*(?:\([^)]*\)|\[[^\]]*\])/g, "").trim() || translatePalaceName(palace.name);
  const majors = palace.stars.filter((st) => st.type === "major");
  if (majors.length > 0) {
    const sorted = [...majors].sort((a, b) => {
      const ba = translateBrightness(a.brightnessRaw) || "Bình";
      const bb = translateBrightness(b.brightnessRaw) || "Bình";
      return (Y2_BRIGHTNESS_RANK[bb] ?? 0) - (Y2_BRIGHTNESS_RANK[ba] ?? 0);
    });
    const best = sorted[0];
    const starVi = translateStarName(best.name);
    const brightVi = translateBrightness(best.brightnessRaw) || "Bình";
    const phrase =
      Y2_BRIGHTNESS_PHRASES[brightVi] ?? "tạo nên sắc thái vận hành đặc trưng cần lưu tâm";
    return `Vì ${starVi} tọa thủ tại cung ${palaceDisplay} ở thế ${brightVi}, cung này ${phrase}.`;
  }
  const borrowedVi = (palace.borrowedStars ?? [])
    .map((s) => translateStarName(s))
    .filter((s) => GATE_R04_STAR_RE.test(s));
  if (borrowedVi.length > 0) {
    const oppRaw = palace.borrowedFromName ? translatePalaceName(palace.borrowedFromName) : "đối cung";
    const oppVi = oppRaw === "Mệnh Cung" ? "Mệnh" : oppRaw;
    return `Vì cung ${palaceDisplay} vô chính diệu nên mượn ${borrowedVi.join(" và ")} từ cung ${oppVi}, cung này tiếp nhận ảnh hưởng từ đối cung để định hình cục diện.`;
  }
  const fallbackStar = palace.stars
    .map((st) => translateStarName(st.name))
    .find((name) => GATE_R04_STAR_RE.test(name));
  if (fallbackStar) {
    return `Vì ${fallbackStar} hiện diện tại cung ${palaceDisplay}, cung này vận hành ở mức trung hòa, cần chủ động tạo đà và giữ cân bằng.`;
  }
  return null;
}

function buildYearY2Sentence(
  sectionId: string,
  periodSiHua?: readonly PeriodSiHuaImpact[],
): string | null {
  if (!periodSiHua || periodSiHua.length === 0) return null;
  const yearLabel = sectionId === "year_2026" ? "2026" : "2027";
  const preferredOrder = ["禄", "权", "科", "忌"];
  let picked: PeriodSiHuaImpact | undefined;
  for (const key of preferredOrder) {
    picked = periodSiHua.find(
      (sh) => sh.mutagenKey === key && GATE_R04_STAR_RE.test(sh.starNameVi),
    );
    if (picked) break;
  }
  if (!picked) return null;
  const stemPart = picked.periodStemVi ? ` can ${picked.periodStemVi}` : "";
  const phrase =
    Y2_SIHUA_YEAR_PHRASES[picked.mutagenKey] ??
    "tạo nên chuyển biến rõ nét cần theo dõi sát sao";
  return `Vì ${picked.starNameVi} ${picked.mutagenVi}${stemPart} nhập ${picked.periodPalaceRoleVi} trùng ${picked.natalPalaceNameVi}, năm ${yearLabel} ${phrase}.`;
}

function appendSentenceToFirstProseParagraph(
  lines: string[],
  startIdx: number,
  endExclusive: number,
  sentence: string,
): string[] {
  const out = [...lines];
  let firstProseStart = -1;
  let firstProseEnd = -1;
  let lastBoldOrHeadingIdx = startIdx;

  for (let i = startIdx; i < endExclusive; i += 1) {
    const t = out[i].trim();
    if (!t) {
      if (firstProseStart !== -1) break;
      continue;
    }
    if (/^\*\*.*\*\*$/u.test(t) || t.startsWith("#") || t === "---") {
      if (firstProseStart === -1) {
        lastBoldOrHeadingIdx = i;
        continue;
      }
      break;
    }
    if (isNonProseLine(t) || isBulletLine(t) || isStandaloneAnchorLine(t)) {
      if (firstProseStart !== -1) break;
      continue;
    }
    if (firstProseStart === -1) firstProseStart = i;
    firstProseEnd = i;
  }

  if (firstProseEnd !== -1) {
    const paraText = out.slice(firstProseStart, firstProseEnd + 1).join(" ");
    const combinedWords = countAuditWords(`${paraText} ${sentence}`);
    if (combinedWords <= 120) {
      out[firstProseEnd] = `${out[firstProseEnd].trimEnd()} ${sentence}`;
    } else {
      out.splice(firstProseEnd + 1, 0, "", sentence);
    }
    return out;
  }

  out.splice(lastBoldOrHeadingIdx + 1, 0, "", sentence);
  return out;
}

export function insertDeterministicR04Reason(
  text: string,
  options: {
    sectionId?: string;
    chapterMode?: string;
    chart?: ZiweiChart;
    periodSiHua?: readonly PeriodSiHuaImpact[];
  },
): { text: string; insertedCount: number; insertedSentences: string[] } {
  const normalized = (text || "").normalize("NFC");
  const isCh56Year =
    options.sectionId === "year_2026" || options.sectionId === "year_2027";

  let current = normalized;
  let insertedCount = 0;
  const insertedSentences: string[] = [];

  if (isCh56Year && options.sectionId) {
    const has =
      GATE_R04_CAUSE_THEN_STAR_RE.test(current) || GATE_R04_STAR_THEN_CAUSE_RE.test(current);
    if (!has) {
      const sentence = buildYearY2Sentence(options.sectionId, options.periodSiHua);
      if (sentence) {
        const lines = current.split(/\r?\n/);
        const nextLines = appendSentenceToFirstProseParagraph(lines, 0, lines.length, sentence);
        current = nextLines.join("\n");
        insertedCount += 1;
        insertedSentences.push(sentence);
      }
    }
  }

  return { text: current, insertedCount, insertedSentences };
}
const W4_BRIGHTNESS_CONSEQUENCES: Record<string, string> = {
  "Miếu": "mở ra nền tảng vững chắc và thuận lợi rõ nét",
  "Vượng": "tạo đà phát triển mạnh mẽ và chủ động",
  "Đắc": "duy trì thế ổn định và khả năng ứng biến tốt",
  "Lợi": "hỗ trợ khả năng thích nghi và xoay xở linh hoạt",
  "Bình": "vận hành ở nhịp độ cân bằng và cần sự kiên trì",
  "Bất": "đòi hỏi sự tiết chế và cẩn trọng trước biến động",
  "Hãm": "đặt ra nhiều thử thách cần bản lĩnh hóa giải",
};

function buildPalaceW4Conclusion(chart: ZiweiChart, headingLabel: string): string | null {
  const palace = findPalaceInChartForY2(chart, headingLabel);
  if (!palace) return null;
  const palaceDisplay =
    headingLabel.replace(/\s*(?:\([^)]*\)|\[[^\]]*\])/g, "").trim() ||
    translatePalaceName(palace.name);
  const majors = palace.stars.filter((st) => st.type === "major");
  if (majors.length > 0) {
    const sorted = [...majors].sort((a, b) => {
      const ba = translateBrightness(a.brightnessRaw) || "Bình";
      const bb = translateBrightness(b.brightnessRaw) || "Bình";
      return (Y2_BRIGHTNESS_RANK[bb] ?? 0) - (Y2_BRIGHTNESS_RANK[ba] ?? 0);
    });
    const best = sorted[0];
    const starVi = translateStarName(best.name);
    const brightVi = translateBrightness(best.brightnessRaw) || "Bình";
    const consequence =
      W4_BRIGHTNESS_CONSEQUENCES[brightVi] ?? "vận hành theo sắc thái đặc trưng cần lưu tâm";
    return `Cung ${palaceDisplay} tọa thủ ${starVi} [${brightVi}], ${consequence}.`;
  }
  const borrowedVi = (palace.borrowedStars ?? [])
    .map((st) => translateStarName(st))
    .filter(Boolean);
  if (borrowedVi.length > 0) {
    const oppRaw = palace.borrowedFromName
      ? translatePalaceName(palace.borrowedFromName)
      : "đối cung";
    const oppVi = oppRaw === "Mệnh Cung" ? "Mệnh" : oppRaw;
    return `Cung ${palaceDisplay} mượn ${borrowedVi.slice(0, 2).join(" và ")} từ cung ${oppVi}, tiếp nhận khí lực đối cung để định hình cục diện.`;
  }
  const fallbackStar = palace.stars
    .map((st) => translateStarName(st.name))
    .find(Boolean);
  if (fallbackStar) {
    return `Cung ${palaceDisplay} có ${fallbackStar} hiện diện, vận hành ở mức trung hòa và cần chủ động tạo đà.`;
  }
  return null;
}

function palaceBlockHasBoldConclusion(blockLines: readonly string[]): boolean {
  let inBold = false;
  for (const ln of blockLines) {
    const t = ln.trim();
    if (!t) continue;
    if (/^[-*]\s+/.test(t) || /^\d+\.\s+/.test(t)) continue;
    if (/^\*\*.*\*\*$/u.test(t) && t.length > 4) return true;
    if (t.startsWith("**")) {
      inBold = true;
      continue;
    }
    if (inBold && t.endsWith("**")) return true;
  }
  return false;
}

/** @deprecated Giữ tương thích ngược; R-03 mới dùng đề mục đánh số N. Cung X và Tóm lại:/Khuyên:. */
export function insertDeterministicR03MissingConclusions(
  text: string,
  options: {
    sectionId?: string;
    chapterMode?: string;
    chart?: ZiweiChart;
  },
): { text: string; insertedCount: number; insertedConclusions: string[] } {
  const normalized = (text || "").normalize("NFC");
  if (!options.chart) {
    return { text: normalized, insertedCount: 0, insertedConclusions: [] };
  }
  const r03 = measureR03Violations(normalized, options.sectionId);
  const missingPalaces = r03.details
    .filter((d) => d.reason.startsWith("thiếu dòng kết luận in đậm"))
    .map((d) => d.palace);
  if (missingPalaces.length === 0) {
    return { text: normalized, insertedCount: 0, insertedConclusions: [] };
  }

  let lines = normalized.split(/\r?\n/);
  let insertedCount = 0;
  const insertedConclusions: string[] = [];

  for (const targetPalace of missingPalaces) {
    const normTarget = normalizePalaceAlias(targetPalace);
    const headingIdx = lines.findIndex((ln) => {
      const m = ln.trim().match(/^###\s+Cung\s+([^\n]+)/u);
      if (!m) return false;
      const between = m[1].split("(")[0]?.trim() ?? "";
      return normalizePalaceAlias(between) === normTarget;
    });
    if (headingIdx === -1) continue;
    let endIdx = lines.length;
    for (let j = headingIdx + 1; j < lines.length; j += 1) {
      if (/^#{2,3}\s/.test(lines[j].trim())) {
        endIdx = j;
        break;
      }
    }
    if (palaceBlockHasBoldConclusion(lines.slice(headingIdx + 1, endIdx))) {
      continue;
    }
    const headingLabel = lines[headingIdx].trim().replace(/^###\s+Cung\s+/u, "");
    const sentence = buildPalaceW4Conclusion(options.chart, headingLabel);
    if (!sentence || countAuditWords(sentence) > 40) continue;
    const boldLine = `**${sentence}**`;
    lines.splice(headingIdx + 1, 0, boldLine);
    insertedCount += 1;
    insertedConclusions.push(boldLine);
  }

  return {
    text: lines.join("\n"),
    insertedCount,
    insertedConclusions,
  };
}
