import type { ZiweiChart } from "./types.ts";
import { formatCanonicalPalaceHeading } from "./dossier-context.ts";
import { enforceCanonicalPalaceGroupHeadings } from "./text-sanitizer.ts";
import { translatePalaceName } from "./vi-i18n.ts";

export interface NormalizeChapterBodyOptions {
  sectionId?: string;
  chapterMode?: string;
  chart?: ZiweiChart;
}

export const PALACE_TO_CHAPTER: Record<string, number> = {
  "Mệnh": 2,
  "Mệnh Cung": 2,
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

export const SECTION_EXPECTED_PALACES: Record<string, readonly string[]> = {
  palaces_core: ["Mệnh Cung", "Mệnh", "Quan Lộc", "Tài Bạch", "Thiên Di"],
  palaces_family: ["Phu Thê", "Tử Nữ", "Điền Trạch", "Phúc Đức"],
  palaces_social_health: ["Phụ Mẫu", "Huynh Đệ", "Giao Hữu", "Tật Ách"],
};

export const ALL_PALACE_NAMES = [
  "Mệnh Cung",
  "Mệnh",
  "Phụ Mẫu",
  "Phúc Đức",
  "Điền Trạch",
  "Quan Lộc",
  "Giao Hữu",
  "Nô Bộc",
  "Thiên Di",
  "Tật Ách",
  "Tài Bạch",
  "Tử Nữ",
  "Phu Thê",
  "Huynh Đệ",
] as const;

export const CH8_STAR_SOURCE =
  "(?:Thiên (?:Cơ|Đồng|Lương|Phủ|Tướng|Việt|Khôi|Mã|Hình|Không|Hư|Sứ|Nguyệt|Tài|Thương)|" +
  "Thái (?:Âm|Dương)|Vũ Khúc|Tử Vi|Tham Lang|Liêm Trinh|Phá Quân|Cự Môn|" +
  "Văn (?:Xương|Khúc)|Tả Phù|Hữu Bật|Kình Dương|Đà La|Linh Tinh|Hỏa Tinh|" +
  "Địa (?:Không|Kiếp)|Long Trì|Giải Thần|Thiên (?:Khốc|Phúc)|Đài Phụ|Long Đức|" +
  "Phó (?:Tuần|Triệt)|Triệt Không|Tuần Không|Hoa Cái|Tam Đài|Bát Tọa|Phong Cáo|" +
  "Phi Liêm|Phá Toái)";

export const CH8_STAR_RE = new RegExp(CH8_STAR_SOURCE);

const PALACE_GROUP_SECTIONS = new Set([
  "palaces_core",
  "palaces_family",
  "palaces_social_health",
]);

function isPalaceGroupMode(options?: NormalizeChapterBodyOptions): boolean {
  if (options?.chapterMode === "palace_group") return true;
  if (options?.sectionId && PALACE_GROUP_SECTIONS.has(options.sectionId)) return true;
  return false;
}

function resolvePalaceCanonicalName(rawName: string): string {
  const n = rawName.trim();
  if (n === "Mệnh") return "Mệnh Cung";
  if (n === "Nô Bộc") return "Giao Hữu";
  return n;
}

function findChartPalaceByViName(chart: ZiweiChart, nameVi: string) {
  const target = resolvePalaceCanonicalName(nameVi).toLowerCase();
  return chart.palaces.find((p) => {
    const pName = translatePalaceName(p.name);
    return pName && pName.toLowerCase() === target;
  });
}

function isBlockBoundaryLine(trimmed: string): boolean {
  return trimmed === "***" || trimmed.startsWith("### ") || trimmed === "###";
}

function isLeadingChapterMetaLine(trimmed: string): boolean {
  return (
    !trimmed ||
    trimmed.startsWith("## ") ||
    trimmed === "---" ||
    /^Đọc trong\s+\d+\s+phút/iu.test(trimmed)
  );
}

/**
 * T4: Sắp xếp khối cung thiếu tiêu đề `### Cung ...` khi:
 * - Dòng văn xuôi đầu khối khớp `^Cung <CungKỳVọng>\b`
 * - Có dòng in đậm thuần bắt đầu `**Cung <CùngCung>` trong 3 dòng không trống đầu khối.
 */
function reorderPalaceGroupBlocks(
  text: string,
  options?: NormalizeChapterBodyOptions,
): string {
  const chart = options?.chart;
  if (!chart?.palaces?.length) return text;

  const expectedList =
    options?.sectionId && SECTION_EXPECTED_PALACES[options.sectionId]
      ? SECTION_EXPECTED_PALACES[options.sectionId]
      : ALL_PALACE_NAMES;
  const sortedExpected = [...expectedList].sort((a, b) => b.length - a.length);
  const expectedPattern = sortedExpected
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const firstProseRe = new RegExp(`^Cung\\s+(${expectedPattern})(?!\\p{L})`, "u");

  const lines = text.split("\n");
  const blocks: string[][] = [];
  let current: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (isBlockBoundaryLine(trimmed)) {
      if (current.length > 0) {
        blocks.push(current);
        current = [];
      }
      blocks.push([line]);
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    blocks.push(current);
  }

  const outLines: string[] = [];
  for (const block of blocks) {
    if (block.length === 1 && isBlockBoundaryLine(block[0].trim())) {
      outLines.push(block[0]);
      continue;
    }

    // Tìm dòng không trống đầu tiên sau các dòng tiêu đề chương / metadata đầu chương
    const nonBlankIndices: number[] = [];
    for (let i = 0; i < block.length; i += 1) {
      const t = block[i].trim();
      if (!t) continue;
      if (nonBlankIndices.length === 0 && isLeadingChapterMetaLine(t)) {
        continue;
      }
      nonBlankIndices.push(i);
    }

    if (nonBlankIndices.length < 2) {
      outLines.push(...block);
      continue;
    }

    const firstIdx = nonBlankIndices[0];
    const firstTrimmed = block[firstIdx].trim();
    const proseMatch = firstTrimmed.match(firstProseRe);
    if (!proseMatch) {
      outLines.push(...block);
      continue;
    }

    const matchedPalace = proseMatch[1];
    const canonicalPalace = resolvePalaceCanonicalName(matchedPalace);
    const samePalaceAliases =
      canonicalPalace === "Mệnh Cung" ? ["Mệnh Cung", "Mệnh"] : [matchedPalace];
    const boldPrefixRe = new RegExp(
      `^\\*\\*Cung\\s+(?:${samePalaceAliases.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?!\\p{L}).*\\*\\*$`,
      "u",
    );

    let boldIdx = -1;
    const checkLimit = Math.min(3, nonBlankIndices.length);
    for (let k = 1; k < checkLimit; k += 1) {
      const idx = nonBlankIndices[k];
      if (boldPrefixRe.test(block[idx].trim())) {
        boldIdx = idx;
        break;
      }
    }

    if (boldIdx === -1) {
      outLines.push(...block);
      continue;
    }

    const palaceObj = findChartPalaceByViName(chart, canonicalPalace);
    if (!palaceObj) {
      outLines.push(...block);
      continue;
    }

    const heading = formatCanonicalPalaceHeading(palaceObj, {
      chart,
      onlyCurrentAndNextDaXian: true,
    });
    const boldLine = block[boldIdx].trim();

    const rebuilt: string[] = [];
    for (let i = 0; i < block.length; i += 1) {
      if (i === firstIdx) {
        rebuilt.push(heading);
        rebuilt.push(boldLine);
        rebuilt.push("");
        rebuilt.push(block[i]);
      } else if (i === boldIdx) {
        // Bỏ qua dòng trống liền trước hoặc liền sau dòng in đậm đã di chuyển để tránh 2 dòng trống liên tiếp
        if (rebuilt.length > 0 && rebuilt[rebuilt.length - 1] === "") {
          rebuilt.pop();
        }
      } else {
        rebuilt.push(block[i]);
      }
    }
    outLines.push(...rebuilt);
  }

  return outLines.join("\n");
}

/**
 * T4: Gộp kết luận 2 dòng chỉ tại vị trí R-03 (dòng không trống đầu tiên sau `### Cung ...`).
 */
function mergeTwoLinePalaceConclusions(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    out.push(line);
    if (/^###\s+Cung\s+/u.test(line.trim())) {
      let j = i + 1;
      while (j < lines.length && lines[j].trim() === "") {
        out.push(lines[j]);
        j += 1;
      }
      if (
        j + 1 < lines.length &&
        /^\*\*[^*]*$/u.test(lines[j].trim()) &&
        lines[j + 1].includes("**")
      ) {
        out.push(`${lines[j].trimEnd()} ${lines[j + 1].trimStart()}`);
        i = j + 2;
        continue;
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return out.join("\n");
}

function isAtSentenceStart(text: string, offset: number): boolean {
  const before = text.slice(0, offset);
  const lastNewline = before.lastIndexOf("\n");
  const linePrefix = before.slice(lastNewline + 1);
  if (/^(?:[#>*-]|\d+\.)*\s*(?:\*\*)?\s*$/u.test(linePrefix)) {
    return true;
  }
  if (/[.!?…]\s*(?:\*\*|"|\(|\[)?\s*$/u.test(before)) {
    return true;
  }
  return false;
}

function replaceWithSentenceCase(
  text: string,
  regex: RegExp,
  lowerRepl: string,
  upperRepl: string,
): string {
  return text.replace(regex, (_match, ...args) => {
    const offset = args[args.length - 2] as number;
    return isAtSentenceStart(text, offset) ? upperRepl : lowerRepl;
  });
}

/**
 * T2: Thay thế xác định thuật ngữ R-05 (cát tinh -> sao tốt, sát tinh -> sao xấu,
 * tự hóa dạng trần -> tự phát động; giữ nguyên dạng chuẩn "tự hóa Lộc/Quyền/Khoa/Kỵ").
 */
export function normalizeTerminologyR05(text: string): string {
  let out = text;
  out = replaceWithSentenceCase(
    out,
    /(?<!\p{L})cát tinh(?!\p{L})/giu,
    "sao tốt",
    "Sao tốt",
  );
  out = replaceWithSentenceCase(
    out,
    /(?<!\p{L})sát tinh(?!\p{L})/giu,
    "sao xấu",
    "Sao xấu",
  );
  out = replaceWithSentenceCase(
    out,
    /(?<!\p{L})tự hóa(?!\p{L})(?!\s+giải)(?!\s+(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L}))/giu,
    "tự phát động",
    "Tự phát động",
  );
  return out;
}

const HUA_TERM_RE = /Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/u;
const BAN_MENH_HUA_TAG_RE = /Bản\s*mệnh\s+Hóa\s+(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/iu;
const PALACE_NAME_IN_PAREN_RE = new RegExp(
  `(?<!\\p{L})(?:${ALL_PALACE_NAMES.join("|")}|Cung)(?!\\p{L})`,
  "u",
);
const CAN_CHI_IN_PAREN_RE =
  /(?<!\p{L})(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý|Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)(?!\p{L})/u;
const LUU_IN_PAREN_RE = /(?<!\p{L})Lưu(?!\p{L})/u;

function isYearBlockProseLine(trimmed: string): boolean {
  return (
    Boolean(trimmed) &&
    !trimmed.startsWith("#") &&
    !trimmed.startsWith("-") &&
    !trimmed.startsWith("•") &&
    !trimmed.startsWith("*") &&
    !trimmed.startsWith("|")
  );
}

function cleanProseSpacing(s: string): string {
  return s
    .replace(/\(\s*\)/g, "")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/ {2,}/g, " ")
    .trim();
}

function processSingleYearBlock(block: string): string {
  const lines = block.split("\n");
  const hasExistingBullet = lines.some((ln) =>
    ln.trim().startsWith("- **Bản mệnh Hóa của sao năm**:"),
  );
  const extractedBullets: string[] = [];

  // Bước 1: Gỡ thẻ [...] và (...) chứa thuật ngữ Hóa trên các dòng văn xuôi
  const step1Lines = lines.map((line) => {
    const trimmed = line.trim();
    if (!isYearBlockProseLine(trimmed)) return line;

    // Tách câu theo dấu chấm/hỏi/chấm than (không tách giữa chữ số) để lấy tên sao của câu chứa thẻ
    const parts = line.split(/(?<=[.!?])\s+/u);
    const cleanedParts = parts.map((sent) => {
      const starMatch = sent.match(
        new RegExp(
          `(${CH8_STAR_SOURCE})(?:\\s*\\[[^\\]]*\\])?\\s+Hóa\\s+(?:Lộc|Quyền|Khoa|Kỵ)`,
          "u",
        ),
      );
      const sentStar = starMatch ? starMatch[1] : null;

      let s = sent.replace(/\[([^\]]+)\]/gu, (full, inner: string) => {
        if (/^Nguồn:/iu.test(inner.trim())) return full;
        if (!HUA_TERM_RE.test(inner)) return full;
        const bmMatch = inner.match(BAN_MENH_HUA_TAG_RE);
        if (bmMatch) {
          const hua = bmMatch[1];
          extractedBullets.push(
            sentStar ? `${sentStar} (Hóa ${hua})` : `Bản mệnh Hóa ${hua}`,
          );
        }
        return "";
      });

      // Gỡ ngoặc tròn lặp từ trong ra ngoài trên mẫu \([^()]*\)
      let changed = true;
      while (changed) {
        changed = false;
        s = s.replace(/\(([^()]*)\)/gu, (full, inner: string) => {
          if (
            HUA_TERM_RE.test(inner) &&
            !PALACE_NAME_IN_PAREN_RE.test(inner) &&
            !CAN_CHI_IN_PAREN_RE.test(inner) &&
            !LUU_IN_PAREN_RE.test(inner)
          ) {
            changed = true;
            const bmMatch = inner.match(BAN_MENH_HUA_TAG_RE);
            if (bmMatch) {
              const hua = bmMatch[1];
              extractedBullets.push(
                sentStar ? `${sentStar} (Hóa ${hua})` : `Bản mệnh Hóa ${hua}`,
              );
            }
            return "";
          }
          return full;
        });
      }

      return cleanProseSpacing(s);
    });

    return cleanedParts.filter(Boolean).join(" ");
  });

  // Bước 2: Trung hoà câu lý giải không phải câu mẫu
  interface SentRef {
    lineIdx: number;
    sentIdx: number;
    text: string;
  }
  const lineSentences: string[][] = step1Lines.map((ln) => {
    if (!isYearBlockProseLine(ln.trim())) return [];
    return ln.split(/(?<=[.!?])\s+/u).filter(Boolean);
  });

  const allSents: SentRef[] = [];
  lineSentences.forEach((sents, lineIdx) => {
    sents.forEach((text, sentIdx) => {
      allSents.push({ lineIdx, sentIdx, text });
    });
  });

  const huas = ["Lộc", "Quyền", "Khoa", "Kỵ"] as const;
  const templateIndexByHua = new Map<string, number>();

  for (const x of huas) {
    const huaLabel = `Hóa ${x}`;
    let foundIdx = allSents.findIndex(
      (s) => s.text.includes(huaLabel) && /trùng\s+bản\s+mệnh/iu.test(s.text),
    );
    if (foundIdx === -1) {
      const fallbackRe = new RegExp(
        `${CH8_STAR_SOURCE}(?:\\s*\\[[^\\]]*\\])?\\s+Hóa\\s+${x}\\s+tại\\s+(?:Cung\\s+)?Lưu`,
        "u",
      );
      foundIdx = allSents.findIndex((s) => fallbackRe.test(s.text));
    }
    if (foundIdx !== -1) {
      templateIndexByHua.set(x, foundIdx);
    }
  }

  for (let globalIdx = 0; globalIdx < allSents.length; globalIdx += 1) {
    const ref = allSents[globalIdx];
    let updated = ref.text;
    for (const x of huas) {
      const tmplIdx = templateIndexByHua.get(x);
      if (tmplIdx === undefined || tmplIdx === globalIdx) continue;
      const neutralizeRe = new RegExp(
        `(${CH8_STAR_SOURCE})(\\s*\\[[^\\]]*\\])?\\s+Hóa\\s+${x}(?!\\p{L})`,
        "gu",
      );
      updated = updated.replace(neutralizeRe, "$1$2");
    }
    lineSentences[ref.lineIdx][ref.sentIdx] = cleanProseSpacing(updated);
  }

  const finalLines = step1Lines.map((ln, idx) => {
    if (!isYearBlockProseLine(ln.trim())) return ln;
    return lineSentences[idx].filter(Boolean).join(" ");
  });

  if (extractedBullets.length > 0 && !hasExistingBullet) {
    let insertAt = finalLines.length;
    while (insertAt > 0 && finalLines[insertAt - 1].trim() === "") {
      insertAt -= 1;
    }
    finalLines.splice(
      insertAt,
      0,
      `- **Bản mệnh Hóa của sao năm**: ${extractedBullets.join("; ")}`,
    );
  }

  return finalLines.join("\n");
}

/**
 * T1: Chuẩn hoá khối `#### Năm YYYY` trong `horizon_5y`.
 */
function normalizeHorizon5yYearBlocks(text: string): string {
  const blockRe = /^#### Năm \d{4}\b[\s\S]*?(?=^#### |^### |(?![\s\S]))/gm;
  return text.replace(blockRe, (block) => processSingleYearBlock(block));
}

function countWordsSimple(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/u).length;
}

function isR02ParagraphBreakLine(trimmed: string, rawLine: string): boolean {
  if (!trimmed) return true;
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("|") ||
    trimmed.startsWith("- ") ||
    rawLine.startsWith("  - ") ||
    /^\d+\.\s+\*\*/.test(trimmed) ||
    trimmed === "---" ||
    trimmed === "***" ||
    trimmed === "___"
  ) {
    return true;
  }
  return false;
}

function isStandaloneAnchorLine(trimmed: string): boolean {
  return trimmed === "***" || trimmed === "---" || trimmed === "___";
}

/**
 * Tách một đoạn văn xuôi thành các câu theo `[.!?…]+`, giữ chặn số (`1.100`).
 */
function splitProseIntoSentencesR02(paragraph: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  const re = /[.!?…]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(paragraph)) !== null) {
    const endIdx = m.index + m[0].length;
    const prevChar = m.index > 0 ? paragraph[m.index - 1] : "";
    const nextChar = endIdx < paragraph.length ? paragraph[endIdx] : "";
    // Chặn số: không ngắt giữa chữ số + "." + chữ số (vd 1.100)
    if (m[0] === "." && /\d/.test(prevChar) && /\d/.test(nextChar)) {
      continue;
    }
    const piece = paragraph.slice(start, endIdx).trim();
    if (piece) {
      sentences.push(piece);
    }
    start = endIdx;
  }
  const tail = paragraph.slice(start).trim();
  if (tail) {
    sentences.push(tail);
  }
  return sentences;
}

function splitSingleLongParagraph(
  paraLines: string[],
  anchorWordOffset: number,
): string[] {
  const joined = paraLines.map((l) => l.trim()).join(" ");
  const totalWords = countWordsSimple(joined) + anchorWordOffset;
  if (totalWords <= 120) {
    return paraLines;
  }

  const sents = splitProseIntoSentencesR02(joined);
  if (sents.length <= 1) {
    return paraLines;
  }

  const chunks: string[][] = [];
  let cur: string[] = [];
  let curWords = anchorWordOffset;

  for (let i = 0; i < sents.length; i += 1) {
    const s = sents[i];
    const sw = countWordsSimple(s);
    const hasCitation = /\[Nguồn:/iu.test(s);

    if (cur.length === 0) {
      cur.push(s);
      curWords += sw;
      continue;
    }

    if (curWords + sw <= 120) {
      cur.push(s);
      curWords += sw;
      continue;
    }

    // Vượt 120 từ
    if (hasCitation) {
      // Keo trích dẫn: không ngắt ngay trước câu chứa [Nguồn:]
      if (cur.length >= 2) {
        const prev = cur.pop()!;
        chunks.push(cur);
        cur = [prev, s];
        curWords = countWordsSimple(prev) + sw;
      } else {
        cur.push(s);
        curWords += sw;
      }
    } else {
      chunks.push(cur);
      cur = [s];
      curWords = sw;
    }
  }
  if (cur.length > 0) {
    chunks.push(cur);
  }

  if (chunks.length <= 1) {
    return paraLines;
  }

  const result: string[] = [];
  chunks.forEach((chunk, idx) => {
    if (idx > 0) result.push("");
    result.push(chunk.join(" "));
  });
  return result;
}

/**
 * T3: Tách đoạn dài > 120 từ theo định nghĩa R-02.
 */
function splitLongParagraphsR02(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let paraLines: string[] = [];
  let anchorOffsetForNextPara = 0;

  const flushPara = () => {
    if (paraLines.length === 0) return;
    out.push(...splitSingleLongParagraph(paraLines, anchorOffsetForNextPara));
    paraLines = [];
    anchorOffsetForNextPara = 0;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (isStandaloneAnchorLine(trimmed)) {
      flushPara();
      if (out.length > 0 && out[out.length - 1].trim() !== "") {
        out.push("");
      }
      out.push(raw);
      anchorOffsetForNextPara = 1;
      continue;
    }

    if (isR02ParagraphBreakLine(trimmed, raw)) {
      flushPara();
      out.push(raw);
      if (!trimmed) {
        // Giữ anchorOffsetForNextPara nếu dòng trống ngay sau mỏ neo
      } else {
        anchorOffsetForNextPara = 0;
      }
      continue;
    }

    paraLines.push(raw);
  }
  flushPara();

  return out.join("\n");
}

/**
 * Hàm thuần chuẩn hoá thân bài chương theo thứ tự:
 * 1. Canonicalizer tiêu đề cung (nhóm cung)
 * 2. T4 sắp xếp khối cung (nhóm cung)
 * 3. T4 gộp kết luận 2 dòng (nhóm cung)
 * 4. T2 thay thuật ngữ R-05
 * 5. T1 khối năm (horizon_5y)
 * 6. T3 tách đoạn R-02
 */
export function normalizeChapterBody(
  text: string,
  options?: NormalizeChapterBodyOptions,
): string {
  if (!text) return text;
  let result = text;
  const isPalaceGroup = isPalaceGroupMode(options);

  if (isPalaceGroup && options?.chart) {
    result = enforceCanonicalPalaceGroupHeadings(result, options.chart);
    result = reorderPalaceGroupBlocks(result, options);
  }
  if (isPalaceGroup) {
    result = mergeTwoLinePalaceConclusions(result);
  }

  result = normalizeTerminologyR05(result);

  if (options?.sectionId === "horizon_5y") {
    result = normalizeHorizon5yYearBlocks(result);
  }

  result = splitLongParagraphsR02(result);

  return result;
}
