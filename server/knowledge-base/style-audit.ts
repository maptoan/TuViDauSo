import type { ZiweiChart } from "../../src/lib/ziwei/types.ts";
import { translatePalaceName } from "../../src/lib/ziwei/vi-i18n.ts";
import { countAuditWords } from "./verifier.ts";

export interface ChapterStyleAuditOptions {
  sectionId?: string;
  chapterMode?: string;
  expectedMinWords?: number;
  expectedMaxWords?: number;
  chart?: ZiweiChart;
}

export interface ChapterStyleAuditResult {
  openingWordCount: number;
  r01Violations: number;
  maxSentenceWords: number;
  longSentenceCount: number;
  maxParagraphWords: number;
  longParagraphCount: number;
  r03Violations: number;
  missingCh8Sections: number[];
  wordCount: number;
  isTooShort: boolean;
  isTooLong: boolean;
  bracketTagCount: number;
  kyLinesS3: string[];
  allowedKyLines: number;
  styleScore: number;
  passed: boolean;
}

const CH1_TO_6_SECTIONS = new Set([
  "chapter_overview",
  "palaces_core",
  "palaces_family",
  "palaces_social_health",
  "year_2026",
  "year_2027",
]);

const PALACE_TO_CHAPTER: Record<string, number> = {
  "Mệnh": 2,
  "Quan Lộc": 2,
  "Tài Bạch": 2,
  "Thiên Di": 2,
  "Phu Thê": 3,
  "Tử Nữ": 3,
  "Điền Trạch": 3,
  "Phúc Đức": 3,
  "Phụ Mẫu": 4,
  "Huynh Đệ": 4,
  "Giao Hữu": 4,
  "Tật Ách": 4,
};

/**
 * C4 (Gói 4): Bộ đếm dòng Kỳ chuẩn duy nhất theo luật S3 (gap_supplement.py:66-78).
 * Rủi ro đã biết của bộ lọc S3:
 * - Điều kiện loại "bản mệnh" có thể loại nhầm dòng Kỳ thật nếu dòng đó có nhắc "Bản Mệnh Hóa...".
 * - Kiểm tra mức dòng có thể đếm thừa câu văn xuôi dài vô tình đủ 4 Hóa + "Đại Hạn",
 *   hoặc đếm thiếu nếu 4 Hóa được tách qua nhiều dòng.
 */
export function extractKyLinesS3(text: string): string[] {
  const result: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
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

function resolveDaXianKyTargets(chart?: ZiweiChart): {
  currentPalaceVi: string | null;
  currentChapter: number | null;
  nextPalaceVi: string | null;
  nextChapter: number | null;
} {
  if (!chart || !Array.isArray(chart.daXians) || chart.daXians.length === 0) {
    return {
      currentPalaceVi: null,
      currentChapter: null,
      nextPalaceVi: null,
      nextChapter: null,
    };
  }
  const idx =
    typeof chart.currentDaXianIndex === "number" &&
    chart.currentDaXianIndex >= 0 &&
    chart.currentDaXianIndex < chart.daXians.length
      ? chart.currentDaXianIndex
      : -1;
  const cur = idx >= 0 ? chart.daXians[idx] : null;
  const nxt = idx >= 0 && idx + 1 < chart.daXians.length ? chart.daXians[idx + 1] : null;
  const currentPalaceVi = cur ? translatePalaceName(cur.palaceName) : null;
  const nextPalaceVi = nxt ? translatePalaceName(nxt.palaceName) : null;
  return {
    currentPalaceVi,
    currentChapter: currentPalaceVi ? (PALACE_TO_CHAPTER[currentPalaceVi] ?? null) : null,
    nextPalaceVi,
    nextChapter: nextPalaceVi ? (PALACE_TO_CHAPTER[nextPalaceVi] ?? null) : null,
  };
}

function getAllowedKyLinesForSection(
  sectionId?: string,
  chart?: ZiweiChart,
): number {
  if (!sectionId || !CH1_TO_6_SECTIONS.has(sectionId)) return 999;
  if (sectionId === "chapter_overview") return 1;
  if (sectionId === "year_2026" || sectionId === "year_2027") return 0;
  const sectionToChapter: Record<string, number> = {
    palaces_core: 2,
    palaces_family: 3,
    palaces_social_health: 4,
  };
  const ch = sectionToChapter[sectionId];
  const targets = resolveDaXianKyTargets(chart);
  if (targets.nextChapter !== null && ch === targets.nextChapter) {
    return 1;
  }
  return 0;
}

function isNonProseLine(trimmed: string): boolean {
  if (!trimmed) return true;
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("|") ||
    trimmed.startsWith("- ") ||
    trimmed.startsWith("* ") ||
    trimmed === "---" ||
    /^\d+\.\s+\*\*/.test(trimmed)
  ) {
    return true;
  }
  return false;
}

function measureOpeningSentenceWords(text: string): number {
  const lines = text.split(/\r?\n/);
  let firstProse = "";
  for (const raw of lines) {
    const s = raw.trim();
    if (
      !s ||
      s.startsWith("#") ||
      s.startsWith("Đọc trong") ||
      (s.startsWith("**") && s.endsWith("**")) ||
      s.startsWith("|") ||
      s.startsWith("- ") ||
      s.startsWith("* ") ||
      s === "---"
    ) {
      continue;
    }
    firstProse = s;
    break;
  }
  if (!firstProse) return 0;

  // Spec port TS: bỏ qua mảnh dẫn chỉ có 1–2 từ + dấu ? (vd "Vì sao? ...")
  const leadMatch = firstProse.match(/^([^.!?]+)\?\s+(.+)$/);
  if (leadMatch && countAuditWords(leadMatch[1]) <= 2) {
    const nextSent = leadMatch[2].split(/[.!?]+/)[0] ?? "";
    return countAuditWords(nextSent);
  }

  const firstSent = firstProse.split(/[.!?]+/)[0] ?? "";
  return countAuditWords(firstSent);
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

export function auditChapterStyle(
  text: string,
  options?: ChapterStyleAuditOptions,
): ChapterStyleAuditResult {
  const normalized = (text || "").normalize("NFC");
  const lines = normalized.split(/\r?\n/);

  const openingWordCount = measureOpeningSentenceWords(normalized);
  const r01Violations = openingWordCount > 30 ? 1 : 0;

  const proseLines: string[] = [];
  const paragraphs: string[] = [];
  let currentPara: string[] = [];

  for (const raw of lines) {
    const s = raw.trim();
    if (!s || isNonProseLine(s)) {
      if (currentPara.length > 0) {
        paragraphs.push(currentPara.join(" "));
        currentPara = [];
      }
      continue;
    }
    proseLines.push(s);
    currentPara.push(s);
  }
  if (currentPara.length > 0) {
    paragraphs.push(currentPara.join(" "));
  }

  const prose = proseLines.join(" ");
  const sentences = prose
    .split(/[.!?…]+/)
    .map((x) => x.trim())
    .filter(Boolean);

  let maxSentenceWords = 0;
  let longSentenceCount = 0;
  for (const sent of sentences) {
    const wc = countAuditWords(sent);
    if (wc > maxSentenceWords) maxSentenceWords = wc;
    if (wc > 60) longSentenceCount += 1;
  }

  let maxParagraphWords = 0;
  let longParagraphCount = 0;
  for (const para of paragraphs) {
    const wc = countAuditWords(para);
    if (wc > maxParagraphWords) maxParagraphWords = wc;
    if (wc > 120) longParagraphCount += 1;
  }

  let r03Violations = 0;
  for (const m of normalized.matchAll(/^### (Cung [^\n]+)\n(?:\n)?(\*\*.+?\*\*)/gmu)) {
    const conclusion = m[2].replace(/\*/g, "");
    if (countAuditWords(conclusion) > 40) {
      r03Violations += 1;
    }
  }

  const missingCh8Sections =
    options?.sectionId === "horizon_10y" ? measureMissingCh8Sections(normalized) : [];

  const wordCount = countAuditWords(normalized);
  const isTooShort =
    typeof options?.expectedMinWords === "number" && wordCount < options.expectedMinWords;
  const isTooLong =
    typeof options?.expectedMaxWords === "number" && wordCount > options.expectedMaxWords;
  const bracketTagCount = (normalized.match(/\[[^\]]+\]/g) ?? []).length;

  const isCh1To6 = Boolean(options?.sectionId && CH1_TO_6_SECTIONS.has(options.sectionId));
  const kyLinesS3 = isCh1To6 ? extractKyLinesS3(normalized) : [];
  const allowedKyLines = getAllowedKyLinesForSection(options?.sectionId, options?.chart);
  const extraKyLines = Math.max(0, kyLinesS3.length - allowedKyLines);

  const styleScore =
    missingCh8Sections.length * 10 +
    extraKyLines * 5 +
    (longSentenceCount + longParagraphCount) * 3 +
    (r01Violations + r03Violations) * 2;

  const passed =
    r01Violations === 0 &&
    r03Violations === 0 &&
    extraKyLines === 0 &&
    styleScore <= 3;

  return {
    openingWordCount,
    r01Violations,
    maxSentenceWords,
    longSentenceCount,
    maxParagraphWords,
    longParagraphCount,
    r03Violations,
    missingCh8Sections,
    wordCount,
    isTooShort,
    isTooLong,
    bracketTagCount,
    kyLinesS3,
    allowedKyLines,
    styleScore,
    passed,
  };
}

export function buildStyleRetryAddendum(
  audit: ChapterStyleAuditResult,
  options?: ChapterStyleAuditOptions,
): string {
  const issues: string[] = [];
  if (audit.r01Violations > 0) {
    issues.push(
      `- Câu mở đầu chương đang dài ${audit.openingWordCount} từ (> 30 từ): rút ngắn câu mở đầu xuống ≤ 30 từ, đi thẳng kết luận.`,
    );
  }
  if (audit.longSentenceCount > 0) {
    issues.push(
      `- Có ${audit.longSentenceCount} câu vượt 60 từ (dài nhất ${audit.maxSentenceWords} từ): tách các câu dài thành câu ngắn ≤ 60 từ.`,
    );
  }
  if (audit.longParagraphCount > 0) {
    issues.push(
      `- Có ${audit.longParagraphCount} đoạn văn xuôi vượt 120 từ (dài nhất ${audit.maxParagraphWords} từ): tách thành các đoạn ngắn ≤ 120 từ.`,
    );
  }
  if (audit.r03Violations > 0) {
    issues.push(
      `- Có ${audit.r03Violations} dòng kết luận in đậm ngay dưới tiêu đề cung vượt 40 từ: rút gọn mỗi dòng kết luận cung xuống ≤ 40 từ.`,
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
    const nextDesc =
      targets.nextPalaceVi && targets.nextChapter
        ? `${targets.nextPalaceVi}, ch.${targets.nextChapter}`
        : "đúng cung Đại Hạn kế tiếp";
    const extraPreviews = audit.kyLinesS3
      .slice(audit.allowedKyLines)
      .map((ln) => `"${ln.slice(0, 90)}..."`)
      .join("; ");
    issues.push(
      `- Chương này có ${audit.kyLinesS3.length} dòng Kỳ đủ 4 Hóa Đại Hạn (vượt mức cho phép ${audit.allowedKyLines}): chỉ giữ dòng Kỳ hiện tại ở ch.1 §3, và dòng Kỳ kế tiếp chỉ viết 1 lần ở đúng cung Đại Hạn kế tiếp (${nextDesc}); bỏ mọi lần lặp khác trong ch.1–6 (cần bỏ: ${extraPreviews}).`,
    );
  }
  if (
    (audit.isTooShort || audit.isTooLong) &&
    typeof options?.expectedMinWords === "number" &&
    typeof options?.expectedMaxWords === "number"
  ) {
    issues.push(
      `- Độ dài chương hiện tại ${audit.wordCount} từ, cần điều chỉnh về khoảng ${options.expectedMinWords}–${options.expectedMaxWords} từ.`,
    );
  }
  if (issues.length === 0) return "";
  return `\n\n[YÊU CẦU SỬA VĂN PHONG & CẤU TRÚC — BẮT BUỘC]:\n${issues.join("\n")}`;
}
