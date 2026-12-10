import {
  CL_MODAL_VERBS,
  CL_ACTION_VERBS,
  CL_ABSTRACT_ATTITUDE_VERBS,
  CL_ABSTRACT_NOUNS,
  CL_LIFE_DOMAIN_NOUNS,
  CL_OPPOSITION_PAIRS,
  CL_QUANTITY_WORDS,
  CL_COMPARISON_WORDS,
  CL08_METAPHORS,
  CL01_OPENING_FRAMES,
  CL02_DEFINITION_EXCLUSIONS,
  CL00_REPLACEMENTS,
  type Cl00ReplacementEntry,
} from "../../src/lib/dossier-v3/cl-dictionaries.ts";
import { countAuditWords } from "./verifier.ts";
import { DOSSIER_V3_CHAPTER_MAP } from "../../src/lib/dossier-v3/chapter-map.ts";
import { STAR_PALACE_TOKENS_VI } from "../../src/lib/dossier-v3/measure-spec.ts";

const CAN_CU_LABEL_RE = /^(?:[-*•]\s*)?(?:\*\*)?Căn cứ(?:\s+ngắn)?(?:\*\*)?:/iu;
const CAN_CU_META_WORDS = [
  "sao", "cung", "thế mạnh", "khá", "trung bình", "thế yếu",
  "miếu", "vượng", "đắc", "bình", "hãm",
  "hóa lộc", "hóa quyền", "hóa khoa", "hóa kỵ", "tự hóa", "lưu hóa",
  "lộc", "quyền", "khoa", "kỵ", "bản mệnh", "đại vận", "tiểu hạn", "lưu niên",
  "đồng cung", "tam hợp", "xung chiếu", "giáp", "hội", "chiếu",
  "tại", "ở", "gặp", "cùng", "và", "với", "của", "độ sáng",
  "chính tinh", "phụ tinh", "bộ sao", "cụm sao",
  "chính tinh", "phụ tinh", "bộ sao", "cụm sao", "lưu", "về",
];

function isStarPalaceListingOnly(text: string): boolean {
  const nfc = text.normalize("NFC").trim();
  if (!nfc) return false;
  if (CAN_CU_LABEL_RE.test(nfc)) return true;
  const hasStarOrPalace = STAR_PALACE_TOKENS_VI.some((tok) => hasWordMatch(nfc, tok));
  if (!hasStarOrPalace) return false;
  let stripped = nfc
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ");
  for (const tok of STAR_PALACE_TOKENS_VI) {
    stripped = stripped.replace(buildWordBoundRegex(escapeRegExpSafe(tok.normalize("NFC")), "giu"), " ");
  }
  for (const meta of CAN_CU_META_WORDS) {
    stripped = stripped.replace(buildWordBoundRegex(escapeRegExpSafe(meta.normalize("NFC")), "giu"), " ");
  }
  stripped = stripped.replace(/[\d.,;:!?…\-–—•*()/]+/g, " ").trim();
  const leftoverWords = stripped ? stripped.split(/\s+/u).filter(Boolean) : [];
  return leftoverWords.length <= 2;
}

export type ClarityRuleId =
  | "CL-00"
  | "CL-01"
  | "CL-02"
  | "CL-03"
  | "CL-04"
  | "CL-05"
  | "CL-07"
  | "CL-08";

export interface ClarityViolation {
  rule: ClarityRuleId;
  sentence: string;
  reason: string;
  severity: "error" | "warning";
}

export interface AdvisorySentence {
  text: string;
  index: number;
  isConclusionLine: boolean;
  reason: "section_or_prefix" | "modal" | "action_verb";
  excludeFromCl02: boolean;
}

export interface Cl00ReplacementLog {
  id: string;
  matched: string;
  replacedWith: string;
  reason: string;
}

export interface Cl00NormalizeResult {
  text: string;
  replacementCount: number;
  logs: Cl00ReplacementLog[];
  idempotent: boolean;
  rewriteRecommended: boolean;
}

export interface ClarityLintOptions {
  sectionId?: string;
  properNames?: string[];
  disabledRules?: Set<ClarityRuleId>;
}

export interface ClarityLintResult {
  normalizedText: string;
  cl00Count: number;
  cl00Logs: Cl00ReplacementLog[];
  cl00Idempotent: boolean;
  cl00RewriteRecommended: boolean;
  advisorySentences: AdvisorySentence[];
  violations: ClarityViolation[];
  warnings: ClarityViolation[];
  passed: boolean;
}

const DOLLAR_SIGN = String.fromCharCode(36);


function escapeRegExpSafe(s: string): string {
  const specials = new Set([".", "*", "+", "?", "^", "(", ")", "{", "}", "|", "[", "]", "\\"]);
  let out = "";
  for (const ch of s) {
    out += specials.has(ch) ? "\\" + ch : ch;
  }
  return out;
}

function buildWordBoundRegex(pattern: string, flags: string): RegExp {
  return new RegExp("(?<!\\p{L})(?:" + pattern + ")(?!\\p{L})", flags);
}

function hasWordMatch(text: string, phrase: string): boolean {
  const re = buildWordBoundRegex(escapeRegExpSafe(phrase.normalize("NFC")), "iu");
  return re.test(text);
}

const PROTECTED_TECH_TOKENS: readonly string[] = [
  "Hóa Lộc",
  "Hóa Quyền",
  "Hóa Khoa",
  "Hóa Kỵ",
  "tự hóa",
  "phi tinh",
  "Vô Chính Diệu",
  "Tử Vi",
  "Cung Mệnh",
];

export function validateCl00Table(entries: readonly Cl00ReplacementEntry[] = CL00_REPLACEMENTS): void {
  const placeholder1 = DOLLAR_SIGN + "1";
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    const cleanRep = e.replacement.split(placeholder1).join("").normalize("NFC").trim();
    for (const tok of PROTECTED_TECH_TOKENS) {
      if (hasWordMatch(cleanRep, tok)) {
        throw new Error("CL00 invalid replacement contains protected token: " + e.id + " -> " + tok);
      }
    }
    for (let j = 0; j < entries.length; j += 1) {
      const other = entries[j];
      if (other.matchType === "literal" && hasWordMatch(cleanRep, other.forbidden)) {
        throw new Error("CL00 cycle/forbidden overlap: " + e.id + " -> " + other.id);
      }
      if (other.id === "CL00-01" && /điểm cần canh/iu.test(cleanRep)) {
        throw new Error("CL00 cycle/forbidden overlap: " + e.id + " -> " + other.id);
      }
      if (other.id === "CL00-02" && /(lo nghĩ|suy nghĩ|nghĩ)\s+quá tay/iu.test(cleanRep)) {
        throw new Error("CL00 cycle/forbidden overlap: " + e.id + " -> " + other.id);
      }
    }
  }
}

validateCl00Table();

const STEMS_10 = "Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý";
const BRANCHES_12 = "Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi";
const CAN_CHI_RE = new RegExp(
  "(?<!\\p{L})(?:" + STEMS_10 + ")\\s+(?:" + BRANCHES_12 + ")(?!\\p{L})",
  "gu",
);

interface MaskedTextResult {
  masked: string;
  restore: (s: string) => string;
}

function maskProtectedRegions(nfcText: string, properNames?: string[]): MaskedTextResult {
  const tokens: string[] = [];
  let work = nfcText;

  const maskPattern = (re: RegExp) => {
    work = work.replace(re, (m) => {
      const idx = tokens.length;
      tokens.push(m);
      return "\uE000CLMASK_" + idx + "\uE001";
    });
  };

  // 1. Phụ lục B1-B4 (nếu có trong văn bản)
  maskPattern(/^##\s*Phụ lục\s+B[1-4]\b[\s\S]*/gmu);
  // 2. Thẻ [Nguồn: ...]
  maskPattern(/\[Nguồn:[^\]]*\]/giu);
  // 3. Đoạn từ "Cổ thư viết:" tới hết câu
  maskPattern(/Cổ thư viết:[^\n.!?]*(?:[.!?]|(?=\r?\n|(?![\s\S])))/giu);
  // 4. Đoạn trong ngoặc kép
  maskPattern(/"[^"\n]*"/gu);
  maskPattern(/“[^”\n]*”/gu);
  maskPattern(/‘[^’\n]*’/gu);
  // 5. Tiêu đề chương/cung
  maskPattern(/^#{1,6}\s+[^\n]*/gmu);
  maskPattern(/^\d+\.\s*Cung\s+[^\n]*/gmu);
  // 6. Dòng Căn cứ / Căn cứ ngắn
  maskPattern(/^(?:Căn cứ|Căn cứ ngắn):[^\n]*/gmu);
  // 7. Can Chi
  maskPattern(/^(?:Căn cứ|Căn cứ ngắn):[ \t]*\r?\n(?:[^\r\n]+\r?\n?)*/gmu);
  maskPattern(CAN_CHI_RE);
  // 8. Tên riêng đương số/địa danh
  if (properNames && properNames.length > 0) {
    const sortedNames = [...properNames].filter((n) => n.trim().length > 1).sort((a, b) => b.length - a.length);
    for (const name of sortedNames) {
      maskPattern(buildWordBoundRegex(escapeRegExpSafe(name.normalize("NFC")), "gu"));
    }
  }

  const restore = (s: string): string =>
    s.replace(/\uE000CLMASK_(\d+)\uE001/g, (_m, idxStr) => tokens[Number(idxStr)] ?? "");

  return { masked: work, restore };
}

function applyEntryPattern(
  input: string,
  patternStr: string,
  replacementTemplate: string,
  matchType: Cl00ReplacementEntry["matchType"],
  id: string,
  reason: string,
  logs: Cl00ReplacementLog[],
): string {
  const normPattern = patternStr.normalize("NFC").replace(/\\b/g, "(?!\\p{L})");
  const rawPat = matchType === "literal" ? escapeRegExpSafe(normPattern) : normPattern;
  const re = buildWordBoundRegex(rawPat, "gu");
  const placeholder1 = DOLLAR_SIGN + "1";
  return input.replace(re, (fullMatch, p1) => {
    const out =
      typeof p1 === "string" && replacementTemplate.includes(placeholder1)
        ? replacementTemplate.split(placeholder1).join(p1)
        : replacementTemplate;
    logs.push({
      id,
      matched: fullMatch,
      replacedWith: out,
      reason,
    });
    return out;
  });
}

function runCl00Pass(
  nfcText: string,
  properNames?: string[],
): { text: string; logs: Cl00ReplacementLog[] } {
  const { masked, restore } = maskProtectedRegions(nfcText, properNames);
  let current = masked;
  const logs: Cl00ReplacementLog[] = [];

  const sorted = [...CL00_REPLACEMENTS].sort((a, b) => b.forbidden.length - a.forbidden.length);
  for (const entry of sorted) {
    if (entry.capitalizedVariant) {
      current = applyEntryPattern(
        current,
        entry.capitalizedVariant.pattern,
        entry.capitalizedVariant.replacement,
        entry.matchType,
        entry.id,
        entry.reason,
        logs,
      );
    }
    current = applyEntryPattern(
      current,
      entry.forbidden,
      entry.replacement,
      entry.matchType,
      entry.id,
      entry.reason,
      logs,
    );
  }

  return { text: restore(current), logs };
}

export function applyCl00Normalize(
  text: string,
  options?: { properNames?: string[]; disabledRules?: Set<ClarityRuleId> },
): Cl00NormalizeResult {
  const nfc = (text || "").normalize("NFC");
  if (options?.disabledRules?.has("CL-00")) {
    return {
      text: nfc,
      replacementCount: 0,
      logs: [],
      idempotent: true,
      rewriteRecommended: false,
    };
  }
  const pass1 = runCl00Pass(nfc, options?.properNames);
  const pass2 = runCl00Pass(pass1.text, options?.properNames);
  return {
    text: pass1.text,
    replacementCount: pass1.logs.length,
    logs: pass1.logs,
    idempotent: pass2.logs.length === 0,
    rewriteRecommended: pass1.logs.length >= 3,
  };
}

interface ExtractedSentence {
  text: string;
  lineText: string;
  isConclusionLine: boolean;
  isKhuyenLine: boolean;
}

function stripNumberedHeadingPrefix(sent: string): string {
  const m = /^\d+\.\s+([^:\n]+):(?:\s*(.*))?$/su.exec(sent.trim());
  if (!m) return sent;
  const titleWords = m[1].trim().split(/\s+/).filter(Boolean);
  if (titleWords.length === 0 || titleWords.length > 8) return sent;
  return (m[2] ?? "").trim();
}

const STANDARD_HEADING_TITLES: string[] = Array.from(
  new Set([
    "Chủ Đề Kỳ Hạn",
    "Điểm Thuận Lợi & Động Lực Đời Sống",
    "Điểm Cần Lưu Ý & Trục Xung Chiếu",
    "Khuyến Nghị Hành Động Cụ Thể",
    ...DOSSIER_V3_CHAPTER_MAP.flatMap((c) =>
      c.title.includes("…") ? [c.title, c.title.replace(/…/g, "...")] : [c.title],
    ),
  ]),
).sort((a, b) => b.length - a.length);

const STANDARD_HEADING_PREFIX_RE = new RegExp(
  "^\\s*(?:#{1,6}\\s*)?(?:\\*{1,2})?\\s*(?:\\d+\\s*[.):-]?\\s*)?(?:\\*{1,2})?\\s*(?:" +
    STANDARD_HEADING_TITLES.map((t) => escapeRegExpSafe(t.normalize("NFC"))).join("|") +
    ")\\s*(?:\\*{1,2})?\\s*(?:[:.\\-–—]\\s*(?:\\*{1,2})?\\s*|\\s+|$)",
  "iu",
);

function stripStandardHeadingPrefix(line: string): string {
  const norm = line.normalize("NFC");
  const m = STANDARD_HEADING_PREFIX_RE.exec(norm);
  if (!m) return line;
  return norm.slice(m[0].length).trim();
}

function mergeLoneLabelLines(rawLines: string[]): string[] {
  const merged: string[] = [];
  const loneLabelRe = /^(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại):\s*$/iu;
  const nextLabelRe = /^(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại):/iu;
  let i = 0;
  while (i < rawLines.length) {
    const trimmed = rawLines[i].trim();
    if (!loneLabelRe.test(trimmed)) {
      merged.push(rawLines[i]);
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < rawLines.length && rawLines[j].trim() === "") {
      j += 1;
    }
    const bodyParts: string[] = [];
    while (j < rawLines.length) {
      const nextTrimmed = rawLines[j].trim();
      if (nextTrimmed === "" || nextLabelRe.test(nextTrimmed)) break;
      bodyParts.push(nextTrimmed);
      j += 1;
    }
    if (bodyParts.length > 0) {
      merged.push(trimmed + " " + bodyParts.join(" "));
      i = j;
    } else {
      merged.push(rawLines[i]);
      i += 1;
    }
  }
  return merged;
}

function extractProseSentences(nfcText: string): ExtractedSentence[] {
  const lines = mergeLoneLabelLines(nfcText.split(/\r?\n/));
  const result: ExtractedSentence[] = [];
  let paraBuf: string[] = [];
  let inCanCuContinuation = false;
  let skipCanCuBlock = false;

  const flushPara = () => {
    if (paraBuf.length === 0) return;
    const joined = paraBuf.join(" ");
    paraBuf = [];
    const maskedTags: string[] = [];
    const safe = joined
      .replace(/\[Nguồn:[^\]]*\]/giu, (m) => {
        const idx = maskedTags.length;
        maskedTags.push(m);
        return "\uE002TAG_" + idx + "\uE003";
      })
      .replace(/(\d)\.(\d)/g, "\uE004DEC_$1_$2\uE005");
    const parts = safe
      .split(/[.!?…]+/)
      .map((s) =>
        s
          .replace(/\uE004DEC_(\d)_(\d)\uE005/g, (_m, a, b) => a + "." + b)
          .replace(/\uE002TAG_(\d+)\uE003/g, (_m, idx) => maskedTags[Number(idx)] ?? "")
          .trim(),
      )
      .filter(Boolean);
    for (const p of parts) {
      const cleaned = stripNumberedHeadingPrefix(p);
      if (!cleaned) continue;
      result.push({
        text: cleaned,
        lineText: p,
        isConclusionLine: false,
        isKhuyenLine: false,
      });
    }
  };

  for (const raw of lines) {
    let s = raw.trim();
    if (!s) {
      skipCanCuBlock = false;
      inCanCuContinuation = false;
      flushPara();
      continue;
    }
    if (skipCanCuBlock) {
      continue;
    }
    if (/^(?:[-*•]\s*)?(?:\*\*)?Căn cứ(?:\s+ngắn)?(?:\*\*)?:\s*$/iu.test(s)) {
      flushPara();
      skipCanCuBlock = true;
      inCanCuContinuation = false;
      continue;
    }
    if (CAN_CU_LABEL_RE.test(s)) {
      flushPara();
      inCanCuContinuation = true;
      continue;
    }
    if (inCanCuContinuation) {
      const hasModalLine = CL_MODAL_VERBS.some((m) => hasWordMatch(s, m));
      if (!hasModalLine && isStarPalaceListingOnly(s)) {
        continue;
      }
    }
    if (
      /^#{1,6}\s/.test(s) ||
      /^\*\*[^*\n]+\*\*:?\s*$/u.test(s) ||
      /^\d+\.\s*Cung\s+/iu.test(s) ||
      (/^\d+\.\s+/.test(s) && s.split(/\s+/).length <= 10 && ![".", "!", "?", "…"].includes(s.slice(-1))) ||
      /^\|/.test(s) ||
      /^(?:Căn cứ|Căn cứ ngắn):/iu.test(s) ||
      /^##\s*Phụ lục\s+B[1-4]\b/iu.test(s)
    ) {
      flushPara();
      continue;
    }
    const afterStdHeading = stripStandardHeadingPrefix(s);
    if (afterStdHeading !== s) {
      flushPara();
      if (!afterStdHeading) continue;
      s = afterStdHeading;
    }
    const isKhuyen = /^Khuyên:/iu.test(s);
    const isTomLai = /^Tóm lại:/iu.test(s);
    if (isKhuyen || isTomLai) {
      flushPara();
      const maskedTags: string[] = [];
      const safe = s
        .replace(/\[Nguồn:[^\]]*\]/giu, (m) => {
          const idx = maskedTags.length;
          maskedTags.push(m);
          return "\uE002TAG_" + idx + "\uE003";
        })
        .replace(/(\d)\.(\d)/g, "\uE004DEC_$1_$2\uE005");
      const parts = safe
        .split(/[.!?…]+/)
        .map((x) =>
          x
            .replace(/\uE004DEC_(\d)_(\d)\uE005/g, (_m, a, b) => a + "." + b)
            .replace(/\uE002TAG_(\d+)\uE003/g, (_m, idx) => maskedTags[Number(idx)] ?? "")
            .trim(),
        )
        .filter(Boolean);
      for (const p of parts) {
        result.push({
          text: p,
          lineText: s,
          isConclusionLine: true,
          isKhuyenLine: isKhuyen,
        });
      }
      continue;
    }
    if (/^(?:[-*•]|\d+\.)\s+/.test(s)) {
      flushPara();
      const strippedHeading = stripNumberedHeadingPrefix(s);
      const bulletBody = strippedHeading === s ? s.replace(/^(?:[-*•]|\d+\.)\s+/, "").trim() : strippedHeading;
      if (!bulletBody) continue;
      const parts = bulletBody
        .replace(/(\d)\.(\d)/g, "\uE004DEC_$1_$2\uE005")
        .split(/[.!?…]+/)
        .map((x) => x.replace(/\uE004DEC_(\d)_(\d)\uE005/g, (_m, a, b) => a + "." + b).trim())
        .filter(Boolean);
      for (const p of parts) {
        result.push({
          text: p,
          lineText: s,
          isConclusionLine: false,
          isKhuyenLine: false,
        });
      }
      continue;
    }
    paraBuf.push(s);
  }
  flushPara();
  return result;
}

export function classifyAdvisorySentences(
  text: string,
  options?: { sectionId?: string },
): AdvisorySentence[] {
  const nfc = (text || "").normalize("NFC");
  const sentences = extractProseSentences(nfc);
  const out: AdvisorySentence[] = [];
  const isAdvisorySection =
    options?.sectionId === "quick_conclusion" || options?.sectionId === "horizon_10y";

  const startsWithActionVerbMatch = (cleanStart: string): boolean =>
    CL_ACTION_VERBS.some((v) => {
      if (!buildWordBoundRegex("^" + escapeRegExpSafe(v.normalize("NFC")), "iu").test(cleanStart)) {
        return false;
      }
      if (v === "lưu") {
        return !/^lưu\s+(?:ý|tâm|hóa|tuế|niên|năm)(?!\p{L})/iu.test(cleanStart);
      }
      return true;
    });

  for (let i = 0; i < sentences.length; i += 1) {
    const item = sentences[i];
    const cleanStart = item.text.replace(/^(?:Khuyên|Tóm lại):\s*/iu, "").trim();
    let hasModal = CL_MODAL_VERBS.some((m) => hasWordMatch(item.text, m));
    if (hasModal && !CL_MODAL_VERBS.some((m) => m !== "nên" && hasWordMatch(item.text, m))) {
      if (!item.isConclusionLine && !isAdvisorySection) {
        const nenMatch = /(?<!\p{L})nên(?!\p{L})/iu.exec(item.text);
        if (nenMatch) {
          const beforeNen = item.text.slice(0, nenMatch.index);
          const afterNen = item.text.slice(nenMatch.index + nenMatch[0].length).trim();
          const hasCausalBefore = /(?<!\p{L})(?:vì|do|bởi|nhờ)(?!\p{L})/iu.test(beforeNen);
          const hasPredicateAfter =
            Boolean(afterNen) &&
            (CL_ACTION_VERBS.some((v) => hasActionVerbMatch(afterNen, v)) ||
              CL_ABSTRACT_ATTITUDE_VERBS.some((v) => hasWordMatch(afterNen, v)) ||
              /(?<!\p{L})(?:bị|được|có|là|ở|mang|gây|khiến|tạo)(?!\p{L})/iu.test(afterNen));
          if (hasCausalBefore && hasPredicateAfter) {
            hasModal = false;
          }
        }
      }
    }
    if (CAN_CU_LABEL_RE.test(item.text) || CAN_CU_LABEL_RE.test(item.lineText)) {
      continue;
    }
    if (!hasModal && isStarPalaceListingOnly(item.text)) {
      continue;
    }
    const startsWithActionVerb = startsWithActionVerbMatch(cleanStart);
    let reason: AdvisorySentence["reason"] | null = null;
    if (hasModal) {
      reason = "modal";
    } else if (startsWithActionVerb) {
      reason = "action_verb";
    } else if (isAdvisorySection || item.isConclusionLine) {
      reason = "section_or_prefix";
    }

    if (reason) {
      const excludeFromCl02 = CL02_DEFINITION_EXCLUSIONS.some((ex) => hasWordMatch(item.text, ex));
      out.push({
        text: item.text,
        index: i,
        isConclusionLine: item.isConclusionLine,
        reason,
        excludeFromCl02,
      });
    }
  }
  return out;
}

const VI_NUMBER_WORD_SRC =
  "(?<!\\p{L})(?:một trăm|hai trăm|năm trăm|mười lăm|hai mươi|ba mươi|bốn mươi|năm mươi|sáu mươi|bảy mươi|tám mươi|chín mươi|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)(?!\\p{L})";
const NUM_OR_VI_WORD_SRC = "(?:\\d+|" + VI_NUMBER_WORD_SRC + ")";
const DURATION_UNIT_SRC = "(?:phút|giờ|ngày|tuần|tháng|năm|lần)";
const MONEY_UNIT_SRC = "(?:triệu|tỷ|nghìn|đồng|%)";

const CONCRETE_TIME_OR_NUM_RE = new RegExp(
  "(?:\\d+|" +
    VI_NUMBER_WORD_SRC +
    "\\s*(?:" +
    DURATION_UNIT_SRC +
    "|" +
    MONEY_UNIT_SRC +
    "|việc)|(?:trên|dưới)\\s+" +
    NUM_OR_VI_WORD_SRC +
    "|hôm nay|tuần này|tháng này|trong tuần|trong ngày|cuối tuần|cuối tháng|thứ\\s+(?:Hai|Ba|Tư|Năm|Sáu|Bảy)|Chủ\\s+Nhật|(?:mỗi|hàng)\\s+(?:ngày|tuần|tháng|năm|sáng|tối))",
  "iu",
);

function hasConcreteObject(text: string): boolean {
  if (CL_LIFE_DOMAIN_NOUNS.some((n) => hasWordMatch(text, n))) return true;
  if (CONCRETE_TIME_OR_NUM_RE.test(text)) return true;
  return false;
}

function hasAttitudeVerbWithConcreteComplement(text: string): boolean {
  for (const verb of CL_ABSTRACT_ATTITUDE_VERBS) {
    const re = buildWordBoundRegex(escapeRegExpSafe(verb.normalize("NFC")), "iu");
    const m = re.exec(text);
    if (!m) continue;
    const after = text.slice(m.index + m[0].length).trim();
    const first6Words = after.split(/\s+/u).slice(0, 6).join(" ");
    if (hasConcreteObject(first6Words)) return true;
  }
  return false;
}

function hasActionVerbMatch(text: string, verb: string): boolean {
  if (verb === "lưu") {
    return /(?<!\p{L})lưu(?!\p{L})(?!\s+(?:ý|tâm|hóa|tuế|niên|năm)(?!\p{L}))/iu.test(text);
  }
  return hasWordMatch(text, verb);
}

function hasConcreteAction(text: string): boolean {
  if (CL_ACTION_VERBS.some((v) => hasActionVerbMatch(text, v))) return true;
  return hasAttitudeVerbWithConcreteComplement(text);
}

const DOC_CHECK_ITEMS: readonly string[] = [
  "số tiền",
  "tiền",
  "hạn chót",
  "hạn",
  "ngày",
  "điều kiện rút lui",
  "điều kiện",
  "người ký",
  "chữ ký",
  "trách nhiệm",
  "mốc",
  "số lượng",
  "giá",
  "người liên quan",
];

const HEALTH_DURATION_RE = new RegExp(
  "(?:" +
    NUM_OR_VI_WORD_SRC +
    "\\s*" +
    DURATION_UNIT_SRC +
    "|mỗi\\s+(?:ngày|tuần|tháng|năm|sáng|tối)|hàng\\s+(?:ngày|tuần|tháng|năm)|thứ\\s+(?:Hai|Ba|Tư|Năm|Sáu|Bảy)|Chủ\\s+Nhật|tùy sức khỏe|theo hướng dẫn bác sĩ)",
  "iu",
);

const CL04_CRITERION_RE = new RegExp(
  "(?:" +
    NUM_OR_VI_WORD_SRC +
    "\\s*(?:" +
    DURATION_UNIT_SRC +
    "|" +
    MONEY_UNIT_SRC +
    ")|hạn chót|trong\\s+(?:ngày|tuần|tháng|một ngày)|người liên quan|bằng văn bản|ghi ngày|ghi hạn)",
  "iu",
);

const CL07_ANCHOR_RE = new RegExp(
  "(?:\\d+|so với|hơn\\s+(?:trước|năm|tháng|tuần|kỳ|mức)|(?:từ|đến|trên|dưới)\\s+" +
    NUM_OR_VI_WORD_SRC +
    "|" +
    VI_NUMBER_WORD_SRC +
    "\\s*(?:" +
    DURATION_UNIT_SRC +
    "|" +
    MONEY_UNIT_SRC +
    "))",
  "iu",
);

export function lintClarity(
  text: string,
  options?: ClarityLintOptions,
): ClarityLintResult {
  const disabled = options?.disabledRules;
  const cl00 = applyCl00Normalize(text, {
    properNames: options?.properNames,
    disabledRules: disabled,
  });

  const allSents = extractProseSentences(cl00.text);
  const advisorySentences = classifyAdvisorySentences(cl00.text, {
    sectionId: options?.sectionId,
  });

  const violations: ClarityViolation[] = [];
  const warnings: ClarityViolation[] = [];

  for (const adv of advisorySentences) {
    const rawItem = allSents[adv.index];
    const sent = rawItem.text;
    const nextSent = allSents[adv.index + 1]?.text ?? "";
    const cleanSent = sent.replace(/^(?:Khuyên|Tóm lại):\s*/iu, "").trim();

    // CL-01: khung mo dau
    if (!disabled?.has("CL-01")) {
      const startsWithFrame = CL01_OPENING_FRAMES.some((frame) =>
        buildWordBoundRegex("^" + escapeRegExpSafe(frame.normalize("NFC")), "iu").test(cleanSent),
      );
      if (startsWithFrame) {
        const isListIntro = /như sau/iu.test(cleanSent);
        const windowText = isListIntro ? cleanSent + " " + nextSent : cleanSent;
        const hasLifeNoun = CL_LIFE_DOMAIN_NOUNS.some((n) => hasWordMatch(windowText, n));
        const colonIdx = cleanSent.indexOf(":");
        const hasColonBehavior =
          colonIdx >= 0 && hasConcreteAction(cleanSent.slice(colonIdx + 1));
        if (!hasLifeNoun && !hasColonBehavior) {
          violations.push({
            rule: "CL-01",
            sentence: sent,
            reason: "Khung mở đầu chưa gắn danh từ miền đời sống hoặc ví dụ hành vi cụ thể sau dấu hai chấm.",
            severity: "error",
          });
        }
      }
    }

    // CL-02: danh tu truu tuong (loai tru dinh nghia thuat ngu)
    if (!disabled?.has("CL-02") && !adv.excludeFromCl02) {
      const matchedAbstract = CL_ABSTRACT_NOUNS.find((n) => hasWordMatch(cleanSent, n));
      if (matchedAbstract) {
        const ok = hasConcreteAction(cleanSent) || hasConcreteAction(nextSent);
        if (!ok) {
          violations.push({
            rule: "CL-02",
            sentence: sent,
            reason: "Chứa danh từ trừu tượng (" + matchedAbstract + ") nhưng câu này và câu kề sau thiếu động từ hành vi cụ thể.",
            severity: "error",
          });
        }
      }
    }

    // CL-03: dong tu + tan ngu cu the
    if (!disabled?.has("CL-03")) {
      const hasActVerb = CL_ACTION_VERBS.some((v) => hasActionVerbMatch(cleanSent, v));
      const hasAttWithComp = hasAttitudeVerbWithConcreteComplement(cleanSent);
      const hasObj = hasConcreteObject(cleanSent);
      if (!((hasActVerb && hasObj) || hasAttWithComp)) {
        violations.push({
          rule: "CL-03",
          sentence: sent,
          reason: "Câu tư vấn thiếu động từ hành vi kèm tân ngữ đời sống, số hoặc mốc thời gian cụ thể.",
          severity: "error",
        });
      } else {
        const isHealthAdvice = ["sức khỏe", "giấc ngủ", "ngủ", "tập", "thói quen", "ăn uống"].some(
          (k) => hasWordMatch(cleanSent, k),
        );
        if (isHealthAdvice && !HEALTH_DURATION_RE.test(cleanSent)) {
          violations.push({
            rule: "CL-03",
            sentence: sent,
            reason: "Lời khuyên thói quen/sức khỏe thiếu thời lượng, tần suất tối thiểu hoặc ghi chú theo hướng dẫn bác sĩ.",
            severity: "error",
          });
        }

        const isDocAdvice =
          hasWordMatch(cleanSent, "biên bản") ||
          (["ký", "ký kết", "soạn", "kiểm tra", "đọc lại", "rà soát", "soát", "đối chiếu"].some((v) =>
            hasWordMatch(cleanSent, v),
          ) &&
            ["văn bản", "hợp đồng", "hợp tác", "giấy tờ", "biên bản", "điều khoản"].some((n) =>
              hasWordMatch(cleanSent, n),
            ));
        if (isDocAdvice) {
          const sortedDocItems = [...DOC_CHECK_ITEMS].sort((a, b) => b.length - a.length);
          let docRemainder = cleanSent;
          let docMatchedCount = 0;
          for (const it of sortedDocItems) {
            const itRe = buildWordBoundRegex(escapeRegExpSafe(it.normalize("NFC")), "giu");
            if (itRe.test(docRemainder)) {
              docMatchedCount += 1;
              docRemainder = docRemainder.replace(itRe, " ");
            }
          }
          if (docMatchedCount < 2) {
            violations.push({
              rule: "CL-03",
              sentence: sent,
              reason: "Lời khuyên văn bản/hợp tác cần nêu tối thiểu 2 mục phải ghi/kiểm tra (số tiền, hạn, điều kiện, người ký...).",
              severity: "error",
            });
          }
        }

        const colonIdx = cleanSent.indexOf(":");
        if (colonIdx >= 0) {
          const beforeColon = cleanSent.slice(0, colonIdx);
          const afterColon = cleanSent.slice(colonIdx + 1).trim();
          if (afterColon) {
            const newVerb = CL_ACTION_VERBS.some(
              (v) => hasWordMatch(afterColon, v) && !hasWordMatch(beforeColon, v),
            );
            const newMarker = CONCRETE_TIME_OR_NUM_RE.test(afterColon);
            const newDocItem = DOC_CHECK_ITEMS.some(
              (it) => hasWordMatch(afterColon, it) && !hasWordMatch(beforeColon, it),
            );
            const newLifeNoun = CL_LIFE_DOMAIN_NOUNS.some(
              (n) => hasWordMatch(afterColon, n) && !hasWordMatch(beforeColon, n),
            );
            if (!newVerb && !newMarker && !newDocItem && !newLifeNoun) {
              violations.push({
                rule: "CL-03",
                sentence: sent,
                reason: "Vế giải thích sau dấu hai chấm cần chứa hành vi hoặc mốc mới không lặp lại vế trước.",
                severity: "error",
              });
            }
          }
        }
      }
    }

    // CL-04: cap doi lap
    if (!disabled?.has("CL-04")) {
      for (const pair of CL_OPPOSITION_PAIRS) {
        const [a, b] = pair.split("/");
        if (a && b && hasWordMatch(cleanSent, a) && hasWordMatch(cleanSent, b)) {
          const combined = cleanSent + " " + nextSent;
          if (!CL04_CRITERION_RE.test(combined)) {
            violations.push({
              rule: "CL-04",
              sentence: sent,
              reason: "Cặp đối lập (" + pair + ") thiếu tiêu chí phân loại cụ thể (số/đơn vị, hạn chót, người liên quan hoặc văn bản).",
              severity: "error",
            });
          }
          break;
        }
      }
    }

    // CL-05: do dai cau tu van
    if (!disabled?.has("CL-05")) {
      const wc = countAuditWords(cleanSent);
      const clauses = cleanSent.split(";").map((c) => c.trim()).filter(Boolean);
      if (clauses.length <= 1 && wc > 35) {
        violations.push({
          rule: "CL-05",
          sentence: sent,
          reason: "Câu tư vấn dài " + wc + " từ (vượt ngưỡng 35 từ).",
          severity: "error",
        });
      } else if (clauses.length > 1) {
        const maxClauseLimit = rawItem.isKhuyenLine ? 20 : 28;
        const longClause = clauses.find((c) => countAuditWords(c) > maxClauseLimit);
        if (longClause || wc > 45) {
          violations.push({
            rule: "CL-05",
            sentence: sent,
            reason: "Câu tư vấn hoặc vế sau dấu chấm phẩy vượt ngưỡng độ dài CL-05.",
            severity: "error",
          });
        }
      }
    }

    // CL-07: luong / so sanh
    if (!disabled?.has("CL-07")) {
      const hasQty =
        CL_QUANTITY_WORDS.some((w) => hasWordMatch(cleanSent, w)) ||
        CL_COMPARISON_WORDS.some((w) => hasWordMatch(cleanSent, w));
      if (hasQty && !CL07_ANCHOR_RE.test(cleanSent)) {
        violations.push({
          rule: "CL-07",
          sentence: sent,
          reason: "Từ chỉ lượng/so sánh thiếu mốc so sánh hoặc con số cụ thể trong cùng câu.",
          severity: "error",
        });
      }
    }
  }

  // CL-08: canh bao cau mo ta xu huong (khong chan)
  if (!disabled?.has("CL-08")) {
    for (let i = 0; i < allSents.length; i += 1) {
      const s = allSents[i].text;
      const nextS = allSents[i + 1]?.text ?? "";
      const metaphor = CL08_METAPHORS.find((m) => hasWordMatch(s, m));
      if (metaphor) {
        const explained =
          CL_LIFE_DOMAIN_NOUNS.some((n) => hasWordMatch(nextS, n)) ||
          CL_ACTION_VERBS.some((v) => hasActionVerbMatch(nextS, v));
        if (!explained) {
          warnings.push({
            rule: "CL-08",
            sentence: s,
            reason: "Ẩn dụ " + "'" + " + metaphor + " + "'" + " chưa có câu kề sau giải thích bằng biểu hiện đời sống.",
            severity: "warning",
          });
        }
      } else if (/(?:năm\s+\d{4}|giai đoạn|xu hướng)/iu.test(s)) {
        const hasDomain = CL_LIFE_DOMAIN_NOUNS.some((n) => hasWordMatch(s, n));
        if (!hasDomain) {
          warnings.push({
            rule: "CL-08",
            sentence: s,
            reason: "Câu mô tả xu hướng năm/giai đoạn nên nêu rõ miền đời sống và biểu hiện quan sát được.",
            severity: "warning",
          });
        }
      }
    }
  }

  return {
    normalizedText: cl00.text,
    cl00Count: cl00.replacementCount,
    cl00Logs: cl00.logs,
    cl00Idempotent: cl00.idempotent,
    cl00RewriteRecommended: cl00.rewriteRecommended,
    advisorySentences,
    violations,
    warnings,
    passed: violations.length === 0,
  };
}
