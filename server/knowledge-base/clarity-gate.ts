import {
  CL_MODAL_VERBS,
  CL_ACTION_VERBS,
  CL_ABSTRACT_ATTITUDE_VERBS,
  CL_PROXY_EXTRA_VERBS,
  CL_ABSTRACT_NOUNS,
  CL_LIFE_DOMAIN_NOUNS,
  CL_OPPOSITION_PAIRS,
  CL_QUANTITY_WORDS,
  CL_COMPARISON_WORDS,
  CL08_METAPHORS,
  CL08_DOMAIN_NOUNS,
  CL08_DIRECTION_MARKERS,
  CL08_MANIFESTATION_MARKERS,
  CL08_MANIFESTATION_VERBS,
  CL08_HEADING_PREFIXES,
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
  maskPattern(/^\d+\.\s*Cung\s+[^:\n(]{1,80}(?:\([^)]*\))?\s*:?/gmu);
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
  // C-2 L1/L4: danh tính đoạn/mục để câu kề giải thích chỉ tính khi cùng
  // đoạn; tiêu đề/Căn cứ/dòng trống/dòng kết luận/mục danh sách đều cắt đoạn.
  paragraphId: number;
  // Phụ lục B1-B4 (mẫu B3 đã khóa) không thuộc cổng CL-08 thân bài.
  inAppendix: boolean;
}

function stripNumberedHeadingPrefix(sent: string): string {
  const trimmed = sent.trim();
  if (!/^\d+\.\s+/u.test(trimmed)) return sent;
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

const STANDARD_HEADING_TITLES: string[] = Array.from(
  new Set([
    "Chủ Đề Kỳ Hạn",
    "Điểm Thuận Lợi & Động Lực Đời Sống",
    "Điểm Cần Lưu Ý & Trục Xung Chiếu",
    "Khuyến Nghị Hành Động Cụ Thể",
    "Tổng quan chuyển dịch & mốc Đại Hạn",
    "Nhịp từng nhóm năm (YYYY–YYYY)",
    "Nhịp từng nhóm năm",
    "Điểm rơi cơ hội & rủi ro",
    "Khuyến nghị hành động",
    ...DOSSIER_V3_CHAPTER_MAP.flatMap((c) =>
      c.title.includes("…") ? [c.title, c.title.replace(/…/g, "...")] : [c.title],
    ),
  ]),
).sort((a, b) => b.length - a.length);

const STANDARD_HEADING_PREFIX_RE = new RegExp(
  "^\\s*(?:#{1,6}\\s*)?(?:\\*{1,2})?\\s*(?:\\d+\\s*[.):-]?\\s*)?(?:\\*{1,2})?\\s*(?:Nhịp từng nhóm năm\\s*\\(\\d{4}\\s*[–—-]\\s*\\d{4}\\)|" +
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

const PALACE_NAME_ALT_CG =
  "(?:Mệnh\\s+Cung|Mệnh|Phụ\\s+Mẫu|Phúc\\s+Đức|Điền\\s+Trạch|Quan\\s+Lộc|Giao\\s+Hữu|Nô\\s+Bộc|Thiên\\s+Di|Tật\\s+Ách|Tài\\s+Bạch|Tử\\s+Nữ|Phu\\s+Thê|Huynh\\s+Đệ)";
const PALACE_HEADING_PREFIX_CG_RE = new RegExp(
  "^(?:#{2,3}\\s*)?\\d+\\.\\s*Cung\\s+" +
    PALACE_NAME_ALT_CG +
    "(?:\\s*(?:và|&|cùng|kèm)\\s*(?:Cung\\s+)?" + PALACE_NAME_ALT_CG + ")*" +
    "(?:\\s*(?:và\\s+)?Thân\\s+Cư(?:\\s+" + PALACE_NAME_ALT_CG + ")?)?" +
    "(?:\\s*(?:\\([^)]*\\)|\\[[^\\]]*\\]))*",
  "iu",
);

function stripPalaceHeadingPrefix(line: string): { matched: boolean; rest: string } {
  const t = line.trim();
  if (!/^(?:#{2,3}\s*)?\d+\.\s*Cung\s+/iu.test(t)) return { matched: false, rest: line };
  const colonMatch = t.match(/^(?:#{2,3}\s*)?\d+\.\s*Cung\s+[^:\n]{1,140}:\s*(.*)$/iu);
  if (colonMatch) {
    return { matched: true, rest: (colonMatch[1] ?? "").trim() };
  }
  const m = PALACE_HEADING_PREFIX_CG_RE.exec(t);
  if (!m) return { matched: false, rest: line };
  return { matched: true, rest: t.slice(m[0].length).replace(/^\s*[:\-–—]\s*/, "").trim() };
}
function extractProseSentences(nfcText: string): ExtractedSentence[] {
  const lines = mergeLoneLabelLines(nfcText.split(/\r?\n/));
  const result: ExtractedSentence[] = [];
  let paraBuf: string[] = [];
  let paragraphSeq = 0;
  let inAppendix = false;
  const nextParagraphId = (): number => {
    paragraphSeq += 1;
    return paragraphSeq;
  };
  let inCanCuContinuation = false;
  let skipCanCuBlock = false;
  let inMetaBlock = false;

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
      .split(/(?:\.{2,}|…)(?=\s|$)|(?<!\.)\.(?!\.)|[!?]+/u)
      .map((s) =>
        s
          .replace(/\uE004DEC_(\d)_(\d)\uE005/g, (_m, a, b) => a + "." + b)
          .replace(/\uE002TAG_(\d+)\uE003/g, (_m, idx) => maskedTags[Number(idx)] ?? "")
          .trim(),
      )
      .filter(Boolean);
    const paragraphId = nextParagraphId();
    for (const p of parts) {
      const cleaned = stripNumberedHeadingPrefix(p);
      if (!cleaned) continue;
      result.push({
        text: cleaned,
        lineText: p,
        isConclusionLine: false,
        isKhuyenLine: false,
        paragraphId,
        inAppendix,
      });
    }
  };

  for (const raw of lines) {
    let s = raw.trim();
    if (!s) {
      skipCanCuBlock = false;
      inCanCuContinuation = false;
      inMetaBlock = false;
      flushPara();
      continue;
    }
    if (inMetaBlock) {
      if (s.startsWith(">")) continue;
      inMetaBlock = false;
      flushPara();
    }
    if (/^>\s*(?:📌|📚|⚠️|\[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn|\*\*\[Tổng Hợp)/iu.test(s)) {
      flushPara();
      inMetaBlock = true;
      continue;
    }
    if (s.startsWith(">")) {
      s = s.replace(/^>+\s*/, "").trim();
      if (!s) continue;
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
    const palaceSplit = stripPalaceHeadingPrefix(s);
    if (palaceSplit.matched) {
      flushPara();
      if (!palaceSplit.rest) continue;
      s = palaceSplit.rest;
    }
    if (/^##\s*Phụ lục\s+B[1-4]\b/iu.test(s)) {
      flushPara();
      inAppendix = true;
      continue;
    }
    if (/^##\s/.test(s) && inAppendix) {
      flushPara();
      inAppendix = false;
    }
    if (
      /^#{1,6}\s/.test(s) ||
      /^\*\*[^*\n]+\*\*:?\s*$/u.test(s) ||
      (/^\d+\.\s+/.test(s) && s.split(/\s+/).length <= 14 && ![".", "!", "?", "…"].includes(s.slice(-1))) ||
      /^\|/.test(s) ||
      /^(?:Căn cứ|Căn cứ ngắn):/iu.test(s) ||
      /^##\s*Phụ lục\s+B[1-4]\b/iu.test(s)
    ) {
      flushPara();
      continue;
    }
    const midMarkerMatch = /([.!?…])\s+(?:\*\*)?(Khuyên|Tóm lại)(?:\*\*)?:\s*(.+)$/u.exec(s);
    if (midMarkerMatch && midMarkerMatch.index !== undefined) {
      const beforePart = s.slice(0, midMarkerMatch.index + midMarkerMatch[1].length).trim();
      if (beforePart) paraBuf.push(beforePart);
      flushPara();
      s = midMarkerMatch[2] + ": " + midMarkerMatch[3].replace(/^\*\*\s*/, "").trim();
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
      const paragraphId = nextParagraphId();
      for (const p of parts) {
        result.push({
          text: p,
          lineText: s,
          isConclusionLine: true,
          isKhuyenLine: isKhuyen,
          paragraphId,
          inAppendix,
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
      const paragraphId = nextParagraphId();
      for (const p of parts) {
        result.push({
          text: p,
          lineText: s,
          isConclusionLine: false,
          isKhuyenLine: false,
          paragraphId,
          inAppendix,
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
      const nonCompoundNen = /(?<!(?:tạo|trở|làm)\s)(?<!\p{L})nên(?!\p{L})/iu.test(item.text);
      if (!nonCompoundNen) {
        hasModal = false;
      } else if (!item.isConclusionLine && !isAdvisorySection) {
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
    const startsWithAttitudeVerb = CL_ABSTRACT_ATTITUDE_VERBS.some((v) =>
      buildWordBoundRegex("^" + escapeRegExpSafe(v.normalize("NFC")), "iu").test(cleanStart),
    );
    const hasDuongSo = /(?<!\p{L})đương\s+số(?!\p{L})/iu.test(item.text);
    let reason: AdvisorySentence["reason"] | null = null;
    if (hasModal) {
      reason = "modal";
    } else if (startsWithActionVerb) {
      reason = "action_verb";
    } else if (startsWithAttitudeVerb) {
      reason = "section_or_prefix";
    } else if (options?.sectionId === "quick_conclusion") {
      if (item.isConclusionLine || startsWithAttitudeVerb || hasDuongSo) {
        reason = "section_or_prefix";
      }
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
    return /(?<!\p{L})lưu(?!\p{L})(?!\s+(?:ý|tâm|hóa|tuế|niên|năm|mệnh|thân|cung|hạn)(?!\p{L}))/iu.test(text);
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
      const clauses = cleanSent.split(/[;,]+/).map((c) => c.trim()).filter(Boolean);
      const isCondClause = (c: string): boolean => /^(?:khi|nếu|trước\s+khi)(?!\p{L})/iu.test(c);
      const clauseHasVerb = (c: string): boolean =>
        CL_ACTION_VERBS.some((v) => hasActionVerbMatch(c, v)) ||
        CL_ABSTRACT_ATTITUDE_VERBS.some((v) => hasWordMatch(c, v));
      const clausePasses = (c: string): boolean =>
        (CL_ACTION_VERBS.some((v) => hasActionVerbMatch(c, v)) && hasConcreteObject(c)) ||
        hasAttitudeVerbWithConcreteComplement(c);
        const isHealthAdvice = ["sức khỏe", "giấc ngủ", "ngủ", "tập", "thói quen", "ăn uống"].some(
          (k) => hasWordMatch(cleanSent, k),
        );
      const startsWithAttitude = (c: string): boolean =>
        CL_ABSTRACT_ATTITUDE_VERBS.some((v) =>
          buildWordBoundRegex("^" + escapeRegExpSafe(v.normalize("NFC")), "iu").test(c),
        );
      const firstVerbClause = clauses.find((c) => !isCondClause(c) && clauseHasVerb(c));
      const badAttitudeClause = clauses.find(
        (c) => !isCondClause(c) && startsWithAttitude(c) && !hasAttitudeVerbWithConcreteComplement(c),
      );
      const hasActVerb = CL_ACTION_VERBS.some((v) => hasActionVerbMatch(cleanSent, v));
      const hasAttWithComp = hasAttitudeVerbWithConcreteComplement(cleanSent);
      const hasObj = hasConcreteObject(cleanSent);
      const clauseFailed =
        (firstVerbClause !== undefined && !clausePasses(firstVerbClause)) ||
        badAttitudeClause !== undefined;
      if (clauseFailed || !((hasActVerb && hasObj) || hasAttWithComp)) {
        violations.push({
          rule: "CL-03",
          sentence: sent,
          reason: "Câu tư vấn thiếu động từ hành vi kèm tân ngữ đời sống, số hoặc mốc thời gian cụ thể.",
          severity: "error",
        });
      } else {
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

  // ─── CL-08 cổng chặn (Gói C C-2, L1/L3/L4 Saint ratify 00:40 13/12/2026) ───
  // Luật xu hướng: câu có dấu hiệu xu hướng (năm/giai đoạn/xu hướng/đại hạn/
  // chặng) VÀ dấu hiệu hướng/trạng thái biến chuyển mới thuộc luật; yêu cầu
  // miền đời sống + ≥1 biểu hiện quan sát được, mỗi thành phần được phép ở
  // câu ngay sau cùng đoạn gắn rõ (chung token miền hoặc đại từ liên kết).
  // Luật ẩn dụ xét độc lập (bỏ else-if): câu kề sau cùng đoạn phải giải
  // thích bằng biểu hiện; danh từ miền/động từ chung một mình không đủ.
  // Ngoại lệ hẹp L3: tiêu đề cấu trúc dính đầu câu bị cắt tiền tố, dòng
  // Căn cứ thuần kỹ thuật, câu dẫn mục «như sau» thuần cấu trúc. Dòng
  // Khuyên/Tóm lại không miễn trừ.
  if (!disabled?.has("CL-08")) {
    const stripCl08Heading = (sent: string): string => {
      let out = sent.trim();
      for (const h of CL08_HEADING_PREFIXES) {
        if (out.toLowerCase().startsWith(h.normalize("NFC").toLowerCase())) {
          out = out.slice(h.length).trim();
          break;
        }
      }
      return out;
    };
    const isPureCanCuSentence = (sent: string): boolean => {
      const t = sent.trim();
      if (!/^(?:Căn cứ|Căn cứ ngắn):/iu.test(t)) return false;
      // Thuần kỹ thuật: có sao/cung/hóa và không chứa miền đời sống CL-08
      // ngoài nhãn; phần nhận định đời sống cùng câu vẫn bị kiểm (L3).
      const body = t.replace(/^(?:Căn cứ|Căn cứ ngắn):\s*/iu, "");
      const hasTech = /(?:Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)|tự hóa|cung\s+\p{L}|sao\s+\p{L}|tọa thủ|hội tại|lưu niên|đại hạn)/iu.test(body);
      if (!hasTech) return false;
      const lifeDomains = CL08_DOMAIN_NOUNS.filter(
        (n) => !["ngày", "tuần", "tháng", "giờ", "lịch", "nhà"].includes(n),
      );
      return !lifeDomains.some((n) => hasWordMatch(body, n));
    };
    const isListIntroSentence = (sent: string): boolean =>
      /như sau\s*$/iu.test(sent.trim()) &&
      !CL08_DIRECTION_MARKERS.some((m) => hasWordMatch(sent, m));
    const hasManifestation = (sent: string): boolean => {
      if (CL08_MANIFESTATION_MARKERS.some((m) => hasWordMatch(sent, m))) return true;
      // Số + đơn vị/tiền/% là biểu hiện; năm YYYY trần không tính.
      const noYear = sent.replace(/năm\s+\d{4}/giu, " ");
      if (CONCRETE_TIME_OR_NUM_RE.test(noYear) && /\d/u.test(noYear)) return true;
      // Động từ biểu hiện + đối tượng miền trong tối đa 6 từ tiếp theo.
      for (const verb of CL08_MANIFESTATION_VERBS) {
        const re = buildWordBoundRegex(escapeRegExpSafe(verb.normalize("NFC")), "iu");
        const m = re.exec(sent);
        if (!m) continue;
        if (verb === "lưu" && /^lưu\s+(?:ý|tâm|hóa|tuế|niên|năm)(?!\p{L})/iu.test(sent.slice(m.index))) continue;
        const after = sent.slice(m.index + m[0].length).trim();
        const window6 = after.split(/\s+/u).slice(0, 6).join(" ");
        if (CL08_DOMAIN_NOUNS.some((n) => hasWordMatch(window6, n))) return true;
      }
      return false;
    };
    const domainsIn = (sent: string): string[] =>
      CL08_DOMAIN_NOUNS.filter((n) => hasWordMatch(sent, n));
    const nextLinked = (cur: string, next: string): boolean => {
      if (!next) return false;
      if (/(?:điều này|việc này|mặt này|một mặt|mặt còn lại|năm này|giai đoạn này|đương số|chặng này)/iu.test(next)) return true;
      const curDomains = new Set(domainsIn(cur));
      return domainsIn(next).some((n) => curDomains.has(n));
    };

    for (let i = 0; i < allSents.length; i += 1) {
      const item = allSents[i];
      if (item.inAppendix) continue;
      const rawSent = item.text;
      const sent = stripCl08Heading(rawSent);
      if (!sent) continue;
      if (isPureCanCuSentence(sent) || isListIntroSentence(sent)) continue;
      const nextItem = allSents[i + 1];
      const nextSent =
        nextItem && nextItem.paragraphId === item.paragraphId
          ? stripCl08Heading(nextItem.text)
          : "";
      const nextUsable = nextSent && !isPureCanCuSentence(nextSent) ? nextSent : "";
      const linkedNext = nextUsable && nextLinked(sent, nextUsable) ? nextUsable : "";

      // L4: ẩn dụ, xét độc lập với luật xu hướng.
      const metaphor = CL08_METAPHORS.find((m) => hasWordMatch(sent, m));
      if (metaphor) {
        const explainedHere = hasManifestation(sent.replace(metaphor, " "));
        const explainedNext = linkedNext ? hasManifestation(linkedNext) : false;
        if (!explainedHere && !explainedNext) {
          violations.push({
            rule: "CL-08",
            sentence: rawSent,
            reason:
              "Ẩn dụ '" + metaphor + "' chưa được giải thích bằng biểu hiện đời sống quan sát được trong câu hoặc câu kề sau cùng đoạn (CL-08/L4).",
            severity: "error",
          });
        }
      }

      // L1: câu xu hướng = dấu hiệu xu hướng + hướng/biến chuyển.
      const hasTrendMarker = /(?:năm\s+\d{4}|các năm\s+\d{4}|giai đoạn|xu hướng|đại hạn|chặng\s+(?:này|mới|cũ|quan hệ|công việc|\d))/iu.test(sent);
      if (!hasTrendMarker) continue;
      const direction = CL08_DIRECTION_MARKERS.find((m) => hasWordMatch(sent, m));
      if (!direction) continue;
      const missing: string[] = [];
      const hasDomain =
        domainsIn(sent).length > 0 || (linkedNext ? domainsIn(linkedNext).length > 0 : false);
      if (!hasDomain) missing.push("miền đời sống");
      const hasManifest =
        hasManifestation(sent) || (linkedNext ? hasManifestation(linkedNext) : false);
      if (!hasManifest) missing.push("biểu hiện quan sát được");
      if (missing.length > 0) {
        violations.push({
          rule: "CL-08",
          sentence: rawSent,
          reason:
            "Câu xu hướng (hướng '" + direction + "') thiếu " + missing.join(" và ") +
            " trong câu hoặc câu kề sau cùng đoạn gắn rõ (CL-08/L1).",
          severity: "error",
        });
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

export interface ReaderProxyResult {
  passed: boolean;
  reason?: string;
  firstActionClause?: string;
  verb?: string;
  clauseWords?: number;
  sentenceWords: number;
}

const PROXY_ACTION_SET = new Set(CL_ACTION_VERBS.map((v) => v.normalize("NFC").toLowerCase()));
const PROXY_ATTITUDE_SET = new Set(CL_ABSTRACT_ATTITUDE_VERBS.map((v) => v.normalize("NFC").toLowerCase()));
const PROXY_ALL_VERBS_SORTED = Array.from(
  new Set([
    ...CL_ACTION_VERBS,
    ...CL_ABSTRACT_ATTITUDE_VERBS,
    ...CL_PROXY_EXTRA_VERBS,
  ].map((v) => v.normalize("NFC").toLowerCase())),
).sort((a, b) => b.length - a.length);

const PROXY_UNIT_RE = /(?<!\p{L})(?:\d+|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)\s*(?:phút|giờ|ngày|tuần|tháng|năm|quý|triệu|tỷ|đồng|%|lần|bước|mục|khoản|trang|phòng)(?!\p{L})/iu;
const PROXY_ANCHOR_RE = /(?<!\p{L})(?:mỗi|hàng|trước|sau)\s+(?:\d+|\p{L}+)/iu;
const PROXY_FRAMING_START_RE = /^(?:khi|nếu|trước\s+khi|sau\s+khi|để|về|trong|với|mỗi|hàng)(?!\p{L})/iu;
const PROXY_MODAL_RE = new RegExp(
  "(?<!\\p{L})(?:" + CL_MODAL_VERBS.map((m) => escapeRegExpSafe(m.normalize("NFC"))).join("|") + ")(?!\\p{L})",
  "iu",
);

function findFirstVerbHeadInClause(clause: string): { verb: string; index: number; after: string } | null {
  let best: { verb: string; index: number; after: string } | null = null;
  for (const v of PROXY_ALL_VERBS_SORTED) {
    const re = buildWordBoundRegex(escapeRegExpSafe(v), "iu");
    const m = re.exec(clause);
    if (!m || m.index === undefined) continue;
    if (v === "lưu") {
      const tail = clause.slice(m.index).trim();
      if (/^lưu\s+(?:ý|tâm|hóa|tuế|niên|năm)(?!\p{L})/iu.test(tail)) continue;
    }
    if (!best || m.index < best.index || (m.index === best.index && v.length > best.verb.length)) {
      best = {
        verb: v,
        index: m.index,
        after: clause.slice(m.index + m[0].length).trim(),
      };
    }
  }
  return best;
}

export function readerProxyPass(
  sentence: string,
  options?: { isConclusionLine?: boolean },
): ReaderProxyResult {
  const cleanSent = (sentence || "")
    .normalize("NFC")
    .replace(/^(?:Khuyên|Tóm lại):\s*/iu, "")
    .replace(/\[Nguồn:[^\]]*\]/giu, "")
    .replace(/\s+/g, " ")
    .trim();
  const sentenceWords = countAuditWords(cleanSent);
  if (!cleanSent) {
    return { passed: false, reason: "empty_sentence", sentenceWords: 0 };
  }
  if (sentenceWords > 35) {
    return { passed: false, reason: "sentence_over_35w", sentenceWords };
  }

  const rawClauses = cleanSent
    .split(/\s*;\s*|\s*,\s*|\s+(?:và|rồi)\s+/iu)
    .map((c) => c.trim())
    .filter(Boolean);

  let firstAction: { clause: string; verb: string; after: string } | null = null;
  for (let i = 0; i < rawClauses.length; i += 1) {
    const cl = rawClauses[i];
    if (
      i < rawClauses.length - 1 &&
      PROXY_FRAMING_START_RE.test(cl) &&
      !PROXY_MODAL_RE.test(cl) &&
      !/(?<!\p{L})đương\s+số(?!\p{L})/iu.test(cl)
    ) {
      continue;
    }
    const found = findFirstVerbHeadInClause(cl);
    if (found) {
      firstAction = { clause: cl, verb: found.verb, after: found.after };
      break;
    }
  }
  if (!firstAction) {
    for (const cl of rawClauses) {
      const found = findFirstVerbHeadInClause(cl);
      if (found) {
        firstAction = { clause: cl, verb: found.verb, after: found.after };
        break;
      }
    }
  }
  if (!firstAction) {
    return { passed: false, reason: "no_action_verb", sentenceWords };
  }

  const clauseWords = countAuditWords(firstAction.clause);
  const maxClauseWords = options?.isConclusionLine ? 20 : 25;
  if (clauseWords > maxClauseWords) {
    return {
      passed: false,
      reason: options?.isConclusionLine ? "khuyen_clause_over_20w" : "clause_over_25w",
      firstActionClause: firstAction.clause,
      verb: firstAction.verb,
      clauseWords,
      sentenceWords,
    };
  }

  if (PROXY_ATTITUDE_SET.has(firstAction.verb) || !PROXY_ACTION_SET.has(firstAction.verb)) {
    return {
      passed: false,
      reason: "non_action_verb_head:" + firstAction.verb,
      firstActionClause: firstAction.clause,
      verb: firstAction.verb,
      clauseWords,
      sentenceWords,
    };
  }

  const obj = firstAction.after.replace(/[.!?…]+$/u, "").trim();
  if (!obj) {
    return {
      passed: false,
      reason: "empty_object",
      firstActionClause: firstAction.clause,
      verb: firstAction.verb,
      clauseWords,
      sentenceWords,
    };
  }

  // B6-fix12h22: "Dành 20 phút mỗi tối kèm con học" — readers extract kèm/con,
  // strict first-clause rejects dành+time object; proxy must fail it too.
  if (firstAction.verb === "dành" && /^\d/iu.test(obj) && /(?<!\p{L})(?:kèm|ôn\s+bài)(?!\p{L})/iu.test(firstAction.clause)) {
    return {
      passed: false,
      reason: "danh_time_object",
      firstActionClause: firstAction.clause,
      verb: firstAction.verb,
      clauseWords,
      sentenceWords,
    };
  }
  // B6-fix12h22: "hẹn giờ trao đổi rõ ràng" (live21 horizon_10y) has no
  // milestone; readers cannot state object/time. Require a digit.
  if (firstAction.verb === "hẹn" && /^giờ(?!\p{L})/iu.test(obj) && !/\d/.test(firstAction.clause)) {
    return {
      passed: false,
      reason: "hen_gio_missing_milestone",
      firstActionClause: firstAction.clause,
      verb: firstAction.verb,
      clauseWords,
      sentenceWords,
    };
  }
  const hasLifeNoun = CL_LIFE_DOMAIN_NOUNS.some((n) => hasWordMatch(obj, n));
  const hasDigitOrUnitOrAnchor =
    /\d/.test(firstAction.clause) ||
    PROXY_UNIT_RE.test(firstAction.clause) ||
    PROXY_ANCHOR_RE.test(firstAction.clause);

  if (!hasLifeNoun && !hasDigitOrUnitOrAnchor) {
    return {
      passed: false,
      reason: "missing_concrete_object_or_anchor",
      firstActionClause: firstAction.clause,
      verb: firstAction.verb,
      clauseWords,
      sentenceWords,
    };
  }

  return {
    passed: true,
    firstActionClause: firstAction.clause,
    verb: firstAction.verb,
    clauseWords,
    sentenceWords,
  };
}

// T7b: strict first-clause check (CL-06' reader criterion): the FIRST clause itself must
// carry a concrete action verb plus object/anchor; later clauses cannot rescue it.
export function strictFirstClauseOk(
  sentence: string,
  options?: { isConclusionLine?: boolean },
): { ok: boolean; verb?: string; reason?: string } {
  const cleanSent = (sentence || "")
    .normalize("NFC")
    .replace(/^(?:Khuyên|Tóm lại):\s*/iu, "")
    .replace(/^Năm\s+\d{4}(?:\s*\([^)]+\))?\s*[:,]?\s*/iu, "")
    .replace(/\[Nguồn:[^\]]*\]/giu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleanSent) return { ok: false, reason: "empty_sentence" };
  const rawClauses = cleanSent
    .split(/\s*;\s*|\s*,\s*|\s+(?:và|rồi)\s+/iu)
    .map((c) => c.trim())
    .filter(Boolean);
  for (let i = 0; i < rawClauses.length; i += 1) {
    const cl = rawClauses[i];
    if (
      i < rawClauses.length - 1 &&
      (PROXY_FRAMING_START_RE.test(cl) || /^Năm\s+\d{4}\b/iu.test(cl)) &&
      !/(?<!\p{L})đương\s+số(?!\p{L})/iu.test(cl)
    ) {
      continue;
    }
    const found = findFirstVerbHeadInClause(cl);
    if (!found) {
      // Premise clauses without any verb head (star statements) are context, not the
      // advisory head; abstract-verb clauses (theo sát, đòi hỏi...) still fail strict.
      const abstractOnly = cl.match(/(?<!\p{L})(đòi\s+hỏi|theo\s+sát|duy\s+trì|hướng\s+tới|mong\s+muốn)(?!\p{L})/iu);
      if (abstractOnly) {
        return { ok: false, verb: abstractOnly[1].toLowerCase(), reason: "first_clause_abstract_verb:" + abstractOnly[1].toLowerCase() };
      }
      if (i < rawClauses.length - 1) continue;
      return { ok: false, reason: "first_clause_no_verb" };
    }
    const abstractHead = cl
      .slice(0, found.index + found.verb.length)
      .match(/(?<!\p{L})(đòi\s+hỏi|theo\s+sát|duy\s+trì|hướng\s+tới|mong\s+muốn)(?!\p{L})/iu);
    if (abstractHead) {
      return { ok: false, verb: abstractHead[1].toLowerCase(), reason: "first_clause_abstract_verb:" + abstractHead[1].toLowerCase() };
    }
    if (PROXY_ATTITUDE_SET.has(found.verb) || !PROXY_ACTION_SET.has(found.verb)) {
      return { ok: false, verb: found.verb, reason: "first_clause_abstract_verb:" + found.verb };
    }
    const obj = found.after.replace(/[.!?…]+$/u, "").trim();
    if (!obj) return { ok: false, verb: found.verb, reason: "first_clause_empty_object" };
    if (found.verb === "dành" && /^\d/iu.test(obj)) {
      return { ok: false, verb: found.verb, reason: "first_clause_danh_time_object" };
    }
    const hasLifeNoun = CL_LIFE_DOMAIN_NOUNS.some((n) => hasWordMatch(obj, n));
    const hasAnchor = /\d/.test(cl) || PROXY_UNIT_RE.test(cl) || PROXY_ANCHOR_RE.test(cl);
    const objWords = obj.split(/\s+/).filter(Boolean).length;
    if (!hasLifeNoun && !hasAnchor && objWords < 2) {
      return { ok: false, verb: found.verb, reason: "first_clause_missing_object_or_anchor" };
    }
    return { ok: true, verb: found.verb };
  }
  return { ok: false, reason: "no_clause" };
}

export function auditProxyClarity(
  text: string,
  options?: { sectionId?: string; properNames?: readonly string[] },
): {
  totalAdvisory: number;
  failedCount: number;
  failedSentences: Array<{
    sentence: string;
    reason: string;
    isConclusionLine: boolean;
  }>;
} {
  const cl00 = applyCl00Normalize(text, {
    properNames: options?.properNames ? [...options.properNames] : undefined,
  });
  const advisory = classifyAdvisorySentences(cl00.text, { sectionId: options?.sectionId });
  const failedSentences: Array<{
    sentence: string;
    reason: string;
    isConclusionLine: boolean;
  }> = [];
  for (const adv of advisory) {
    const res = readerProxyPass(adv.text, { isConclusionLine: adv.isConclusionLine });
    if (!res.passed) {
      failedSentences.push({
        sentence: adv.text,
        reason: res.reason ?? "proxy_failed",
        isConclusionLine: adv.isConclusionLine,
      });
    }
  }
  return {
    totalAdvisory: advisory.length,
    failedCount: failedSentences.length,
    failedSentences,
  };
}
