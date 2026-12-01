import type { ZiweiChart } from "../../src/lib/ziwei/types.ts";
import { translatePalaceName } from "../../src/lib/ziwei/vi-i18n.ts";
import { countAuditWords } from "./verifier.ts";

export interface ChapterStyleAuditOptions {
  sectionId?: string;
  chapterMode?: string;
  expectedMinWords?: number;
  expectedMaxWords?: number;
  chart?: ZiweiChart;
  /** 5 năm kỳ vọng ở §3 ch.8 (mặc định suy từ chart: [2031..2035] tương ứng nửa sau thập kỷ 2026–2035). */
  expectedHorizon10yYears?: number[];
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
  ch7HuaViolations: number;
  ch7HuaViolationDetails: Ch7HuaViolationDetail[];
  ch7TableYears: number[];
  ch8R04PassedCount: number;
  ch8R04ExpectedCount: number;
  ch8R04MissingYears: number[];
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
  if (sectionId === "chapter_overview") return 0;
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

function isNonProseLine(trimmed: string): boolean {
  if (!trimmed) return true;
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("|") ||
    trimmed.startsWith(">") ||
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

const CH7_HUA_TERMS = ["Hóa Lộc", "Hóa Quyền", "Hóa Khoa", "Hóa Kỵ"] as const;

function countNetChapterWords(text: string): number {
  const lines = text.split(/\r?\n/);
  const keptLines: string[] = [];
  let inPinBlock = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^>\s*📌\s*\*\*\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn/iu.test(trimmed)) {
      inPinBlock = true;
      continue;
    }
    if (inPinBlock) {
      if (trimmed.startsWith(">")) continue;
      inPinBlock = false;
    }
    if (/^\*Lưu ý: Nội dung tham khảo[^\n]*\*$/iu.test(trimmed)) {
      continue;
    }
    keptLines.push(line);
  }
  const stripped = keptLines
    .join("\n")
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
  const blockRe = /^#### Năm (\d{4})\b[\s\S]*?(?=^#### |^### |(?![\s\S]))/gm;
  for (const m of text.matchAll(blockRe)) {
    const year = Number(m[1]);
    const seg = m[0];
    const lines = seg.split(/\r?\n/);
    if (lines.some((ln) => ln.trim().startsWith("|"))) {
      tableYears.push(year);
    }
    const proseLines = lines
      .map((ln) => ln.trim())
      .filter(
        (ln) =>
          Boolean(ln) &&
          !ln.startsWith("#") &&
          !ln.startsWith("-") &&
          !ln.startsWith("•") &&
          !ln.startsWith("*") &&
          !ln.startsWith("|"),
      );
    const sents = proseLines
      .join(" ")
      .split(/[.!?]+/)
      .map((st) => st.trim())
      .filter(Boolean);
    for (const h of CH7_HUA_TERMS) {
      const matched = sents.filter((st) => st.includes(h));
      const firstWords =
        matched.length > 0 ? countAuditWords(stripSourceTagsForCh7(matched[0])) : 0;
      const otherHuas =
        matched.length > 0
          ? CH7_HUA_TERMS.filter((o) => o !== h && matched[0].includes(o))
          : [];
      const ok = matched.length === 1 && firstWords <= 40 && otherHuas.length === 0;
      if (!ok) {
        details.push({
          year,
          hua: h,
          count: matched.length,
          wordCount: firstWords,
          otherHuas: [...otherHuas],
        });
      }
    }
  }
  return { details, tableYears };
}

// Port danh sách tên sao từ verify_gates_190.py (R-04 ch.8)
const CH8_STAR_RE = new RegExp(
  "(Thiên (?:Cơ|Đồng|Lương|Phủ|Tướng|Việt|Khôi|Mã|Hình|Không|Hư|Sứ|Nguyệt|Tài|Thương)|" +
    "Thái (?:Âm|Dương)|Vũ Khúc|Tử Vi|Tham Lang|Liêm Trinh|Phá Quân|Cự Môn|" +
    "Văn (?:Xương|Khúc)|Tả Phù|Hữu Bật|Kình Dương|Đà La|Linh Tinh|Hỏa Tinh|" +
    "Địa (?:Không|Kiếp)|Long Trì|Giải Thần|Thiên (?:Khốc|Phúc)|Đài Phụ|Long Đức|" +
    "Phó (?:Tuần|Triệt)|Triệt Không|Tuần Không|Hoa Cái|Tam Đài|Bát Tọa|Phong Cáo|" +
    "Phi Liêm|Phá Toái)",
);

function resolveExpectedHorizon10yYears(options?: ChapterStyleAuditOptions): number[] {
  if (Array.isArray(options?.expectedHorizon10yYears)) {
    return options.expectedHorizon10yYears;
  }
  if (!options?.chart) return [];
  // Công thức: horizon_10y trong dossier-context.ts dùng khung 2026–2035;
  // nửa sau thập kỷ là 5 năm [startYear + 5 .. startYear + 9] = [2031..2035].
  return [2031, 2032, 2033, 2034, 2035];
}

function measureCh8R04(
  text: string,
  expectedYears: number[],
): { passedCount: number; expectedCount: number; missingYears: number[] } {
  if (expectedYears.length === 0) {
    return { passedCount: 0, expectedCount: 0, missingYears: [] };
  }
  // Phạm vi kiểm tra giới hạn ở §3 ch.8 (hoặc toàn văn bản nếu không tìm thấy tiêu đề §3)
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

  const ch7Hua =
    options?.sectionId === "horizon_5y"
      ? measureCh7HuaViolations(normalized)
      : { details: [], tableYears: [] };
  const ch7HuaViolations = ch7Hua.details.length;

  const expectedCh8Years =
    options?.sectionId === "horizon_10y" ? resolveExpectedHorizon10yYears(options) : [];
  const ch8R04 = measureCh8R04(normalized, expectedCh8Years);
  const ch8R04MinRequired =
    ch8R04.expectedCount > 0 ? Math.ceil(ch8R04.expectedCount * 0.8) : 0;
  const ch8R04Failed =
    ch8R04.expectedCount > 0 && ch8R04.passedCount < ch8R04MinRequired;
  const ch8R04Violations = ch8R04Failed ? ch8R04.missingYears.length : 0;

  const shortDeficit =
    isTooShort && typeof options?.expectedMinWords === "number"
      ? options.expectedMinWords - wordCount
      : 0;
  const shortPenalty = shortDeficit === 0 ? 0 : shortDeficit <= 50 ? 3 : 5;

  const styleScore =
    missingCh8Sections.length * 10 +
    extraKyLines * 5 +
    shortPenalty +
    ch7HuaViolations * 3 +
    ch7Hua.tableYears.length * 3 +
    ch8R04Violations * 3 +
    (longSentenceCount + longParagraphCount) * 3 +
    (r01Violations + r03Violations) * 2;

  const passed =
    r01Violations === 0 &&
    r03Violations === 0 &&
    extraKyLines === 0 &&
    !isTooShort &&
    ch7HuaViolations === 0 &&
    ch7Hua.tableYears.length === 0 &&
    !ch8R04Failed &&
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
    ch7HuaViolations,
    ch7HuaViolationDetails: ch7Hua.details,
    ch7TableYears: ch7Hua.tableYears,
    ch8R04PassedCount: ch8R04.passedCount,
    ch8R04ExpectedCount: ch8R04.expectedCount,
    ch8R04MissingYears: ch8R04.missingYears,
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
