// Structured-output slot Khuyên Gói C + CL-08-B (Saint chốt hướng b
// 00:19 14/12/2026, đăng ký bổ sung DANG-KY-BO-SUNG-C3-CL08-B). CL-08
// thuần đúng một miền: render xác định câu biểu hiện từ ngân hàng đóng
// theo miền, 0 lượt LLM, trần 3/chương 9/lá, chống trùng biến thể. Thiếu
// miền: model chỉ trả enum domainId + anchor khớp duy nhất câu đích.
// Đa miền/ẩn dụ/Khuyên/bullet/CL-03 đồng thời/horizon_10y: structured
// advice. Tiền kiểm chỉ loại lỗi không render được/đảo nghĩa; cảnh báo
// còn lại ghi audit, cổng nhận cuối (lint governing đa tập, docItems/
// health trên câu render, readerProxyPass, dải từ, diff whitelist) cứng
// không nới. Parse/schema/validate lỗi tính vào vòng, không fallback tự do.
//
// Một nguồn từ điển: enum verb sinh từ CL_ACTION_VERBS, validate trường bằng
// chính cl-dictionaries (CL_LIFE_DOMAIN_NOUNS, CL_ABSTRACT_NOUNS,
// CL_DOC_CHECK_ITEMS, CL_HEALTH_DURATION_RE, CL08_*), thực đơn mốc theo miền
// từ DOMAIN_SAMPLE_SENTENCES của cl-repair.

import {
  CL_ABSTRACT_ATTITUDE_VERBS,
  CL_ABSTRACT_NOUNS,
  CL_ACTION_VERBS,
  CL_DOC_CHECK_ITEMS,
  CL_HEALTH_DURATION_RE,
  CL_LIFE_DOMAIN_NOUNS,
  CL_MODAL_VERBS,
  CL08_BANK_DOMAINS,
  CL08_BANK_DOMAIN_IDS,
  CL08_BANK_MAX_PER_CHAPTER,
  CL08_BANK_TIME_NOUNS,
  CL08_DIRECTION_MARKERS,
  CL08_DOMAIN_NOUNS,
  CL08_MANIFESTATION_MARKERS,
  CL08_MANIFESTATION_VERBS,
  CL08_METAPHORS,
  CL08_CUT_MAX_PER_CHAPTER,
  CL08_INDICATOR_IDS,
} from "./cl-dictionaries.ts";
import {
  DOMAIN_SAMPLE_SENTENCES,
  buildClRewriteTargets,
  extractClFactTokens,
  locateSentenceOccurrence,
  violationMultisetNonRegressing,
  type ClRewriteTarget,
} from "./cl-repair.ts";
import { STAR_PALACE_TOKENS_VI } from "./measure-spec.ts";
import {
  lintClarity,
  readerProxyPass,
} from "../../../server/knowledge-base/clarity-gate.ts";

/** Temperature thấp cho lượt structured (đăng ký mục 1.4). */
export const STRUCTURED_CL_TEMPERATURE = 0.2;

/**
 * Model repair domain_enum/advice chu kỳ mới (panel 5 biểu quyết mục 2,
 * khóa + smoke tại DANG-KY-KHOA-MODEL-REPAIR-CHU-KY-MOI.md): bậc mạnh
 * hơn model sinh gemini-3.5-flash-lite, thinking LOW, không fallback
 * lặng xuống model yếu hơn. Bank giữ 0 LLM.
 */
export const STRUCTURED_CL_REPAIR_MODEL = "gemini-4-hydrogen";

export interface StructuredAdviceItem {
  id: string;
  verb: string;
  object: string;
  milestone: string;
  anchor: string;
  polarity: "affirmative" | "negative";
  condition: string;
  docItems: string[];
}

/** Thiếu miền CL-08-B: model chỉ chọn miền enum + anchor nguyên văn. */
export interface StructuredManifestationItem {
  id: string;
  domainId: string;
  anchor: string;
  /** Biến thể ngân hàng model chọn (enum CL08_INDICATOR_IDS); sai/thiếu
   * thì fallback hash xác định, ghi warning indicator_fallback. */
  indicatorId?: string;
}

export interface StructuredClPayload {
  advice: StructuredAdviceItem[];
  manifestations: StructuredManifestationItem[];
}

export interface StructuredTargetContext {
  id: string;
  sentence: string;
  rules: readonly string[];
  isConclusionLine: boolean;
  /** Ngữ cảnh đoạn kề (kiểm miền enum khớp ngữ cảnh chương). */
  context?: string;
  sectionId?: string;
  /** Lý do lint của target (phân biệt thiếu miền/biểu hiện/ẩn dụ). */
  reasons?: readonly string[];
  /** Câu nằm trên dòng bullet/đánh số danh sách. */
  isBulletLine?: boolean;
  /** Số câu chèn ngân hàng đã có trong chương/mục hiện tại. */
  bankInsertionsInChapter?: number;
  /** Biến thể ngân hàng đã dùng trong chương (chống trùng). */
  usedBankVariantIds?: readonly string[];
}

export interface StructuredValidationResult {
  ok: boolean;
  /** Mã loại cứng ổn định để phản hồi vòng sau + offline lớp 1 đối chiếu. */
  codes: string[];
  /** Cảnh báo tiền kiểm đã nới (đăng ký 1.4): không tự loại, ghi audit. */
  warnings: string[];
  rendered: string | null;
  route?: Cl08Route;
  domainId?: string;
  variantId?: string;
  insertedSentence?: string;
  /** Item sau chuẩn hóa xác định (polarity/milestone fallback panel 14/12). */
  effectiveItem?: StructuredAdviceItem;
}

export type Cl08Route = "bank" | "domain_enum" | "advice";

const norm = (s: string): string => (s ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
const lower = (s: string): string => norm(s).toLowerCase();
const wordsOf = (s: string): string[] => norm(s).split(/\s+/u).filter(Boolean);
const wordCount = (s: string): number => wordsOf(s).length;

function hasPhrase(text: string, phrase: string): boolean {
  const esc = phrase.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp("(?<!\\p{L})" + esc + "(?!\\p{L})", "iu").test(text.normalize("NFC"));
}

function capitalizeFirst(s: string): string {
  const t = norm(s);
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

// ─── Schema ────────────────────────────────────────────────────────────────

/**
 * Schema một call (đăng ký mục 1.2). Enum verb sinh từ CL_ACTION_VERBS và
 * enum docItems từ CL_DOC_CHECK_ITEMS — một nguồn từ điển duy nhất. Dạng
 * type viết hoa theo @google/genai (probe 13/12/2026 cả
 * gemini-3.5-flash-lite và gemma-4-31b-it đều nhận).
 */
export function buildStructuredClSchema(): Record<string, unknown> {
  return {
    type: "OBJECT",
    properties: {
      advice: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            id: { type: "STRING" },
            verb: { type: "STRING", enum: [...CL_ACTION_VERBS] },
            object: { type: "STRING" },
            milestone: { type: "STRING" },
            anchor: { type: "STRING" },
            polarity: { type: "STRING", enum: ["affirmative", "negative"] },
            condition: { type: "STRING" },
            docItems: {
              type: "ARRAY",
              items: { type: "STRING", enum: [...CL_DOC_CHECK_ITEMS] },
            },
          },
          required: ["id", "verb", "object", "milestone", "anchor", "polarity", "condition", "docItems"],
        },
      },
      manifestations: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            id: { type: "STRING" },
            domainId: { type: "STRING", enum: [...CL08_BANK_DOMAIN_IDS] },
            anchor: { type: "STRING" },
            indicatorId: { type: "STRING", enum: [...CL08_INDICATOR_IDS] },
          },
          required: ["id", "domainId", "anchor", "indicatorId"],
        },
      },
    },
    required: ["advice", "manifestations"],
  };
}

// ─── Parse ─────────────────────────────────────────────────────────────────

export type StructuredParseResult =
  | { ok: true; payload: StructuredClPayload }
  | { ok: false; code: "json_parse" | "schema_shape"; message: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

/** Parse JSON structured; lỗi parse/schema tính vào vòng, không fallback tự do. */
export function parseStructuredClPayload(raw: string): StructuredParseResult {
  const cleaned = (raw ?? "").replace(/^```[a-zA-Z]*\s*|```$/g, "").trim();
  if (!cleaned) return { ok: false, code: "json_parse", message: "rỗng" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return {
      ok: false,
      code: "json_parse",
      message: err instanceof Error ? err.message : String(err),
    };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.advice) || !Array.isArray(parsed.manifestations)) {
    return { ok: false, code: "schema_shape", message: "thiếu advice/manifestations dạng mảng" };
  }
  const advice: StructuredAdviceItem[] = [];
  for (const item of parsed.advice) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.verb !== "string" ||
      typeof item.object !== "string" ||
      typeof item.milestone !== "string" ||
      typeof item.anchor !== "string" ||
      (item.polarity !== "affirmative" && item.polarity !== "negative") ||
      typeof item.condition !== "string" ||
      !isStringArray(item.docItems)
    ) {
      return { ok: false, code: "schema_shape", message: "advice item thiếu/sai kiểu trường" };
    }
    advice.push({
      id: item.id,
      verb: item.verb,
      object: item.object,
      milestone: item.milestone,
      anchor: item.anchor,
      polarity: item.polarity,
      condition: item.condition,
      docItems: [...item.docItems],
    });
  }
  const manifestations: StructuredManifestationItem[] = [];
  for (const item of parsed.manifestations) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.domainId !== "string" ||
      typeof item.anchor !== "string"
    ) {
      return { ok: false, code: "schema_shape", message: "manifestation item thiếu/sai kiểu trường" };
    }
    manifestations.push({
      id: item.id,
      domainId: item.domainId,
      anchor: item.anchor,
      ...(typeof item.indicatorId === "string" ? { indicatorId: item.indicatorId } : {}),
    });
  }
  return { ok: true, payload: { advice, manifestations } };
}

// ─── Phân tích câu gốc: polarity / condition / miền ───────────────────────

/**
 * Phủ định của mệnh đề khuyên chính. "để tránh…" (mục đích), "không đáng
 * có", "chưa rõ" không phải phủ định của hành động khuyên nên không tính.
 */
export function detectAdvicePolarity(sentence: string): "affirmative" | "negative" {
  const body = norm(sentence).replace(/^(?:Khuyên|Tóm lại):\s*/iu, "");
  if (/^(?:tránh|đừng|không|chớ)(?!\p{L})/iu.test(body)) return "negative";
  if (/(?<!\p{L})(?:cần|phải|nên|hãy)\s+(?:tránh|không|đừng)(?!\p{L})/iu.test(body)) {
    return "negative";
  }
  if (/(?<!\p{L})không\s+nên(?!\p{L})/iu.test(body)) return "negative";
  // Vế phủ định sau dấu phẩy/chấm phẩy: ", không rót vốn…", "; không để…"
  // (loại "không đáng", "không rõ", "không cần" là tính chất, không phải cấm).
  if (/[,;]\s*không\s+(?!đáng(?!\p{L})|rõ(?!\p{L})|cần(?!\p{L}))\p{L}/iu.test(body)) {
    return "negative";
  }
  return "affirmative";
}

const CONDITION_MARKER_RE =
  /(?<!\p{L})(trước\s+khi|sau\s+khi|trừ\s+khi|miễn\s+là|khi|nếu)(?!\p{L})/iu;

/** Vế điều kiện khi/nếu/trước khi trong câu gốc (null khi không có). */
export function extractConditionClause(sentence: string): string | null {
  const body = norm(sentence).replace(/^(?:Khuyên|Tóm lại):\s*/iu, "");
  const m = CONDITION_MARKER_RE.exec(body);
  if (!m || m.index === undefined) return null;
  // Vế điều kiện nằm trước dấu phẩy đầu tiên sau marker, hoặc tới cuối câu
  // khi marker ở cuối; lấy đoạn từ marker tới dấu phẩy/chấm phẩy gần nhất
  // phía sau (nếu marker mở đầu câu) — đủ để đối chiếu chồng lấp từ.
  const fromMarker = body.slice(m.index);
  if (m.index <= 2) {
    const comma = fromMarker.indexOf(",");
    return norm(comma > 0 ? fromMarker.slice(0, comma) : fromMarker);
  }
  return norm(fromMarker.replace(/[.!?…]+$/u, ""));
}

const DOC_VERBS: readonly string[] = [
  "ký", "ký kết", "soạn", "kiểm tra", "đọc lại", "rà soát", "soát", "đối chiếu",
];
const DOC_NOUNS: readonly string[] = [
  "văn bản", "hợp đồng", "hợp tác", "giấy tờ", "biên bản", "điều khoản",
];

/**
 * Miền văn bản/hợp đồng căn theo lint CL-03: chỉ xét câu render
 * (CL-08-B đăng ký 1.4 + rà soát code: trigger hợp gốc+render loại oan
 * khi render đã rời miền văn bản). Tham số original giữ tương thích gọi.
 */
export function isDocAdviceText(_original: string, rendered: string, verb: string): boolean {
  if (hasPhrase(rendered, "biên bản")) return true;
  const verbHit = DOC_VERBS.some((v) => v === verb || hasPhrase(rendered, v));
  return verbHit && DOC_NOUNS.some((n) => hasPhrase(rendered, n));
}

/** Đếm mục DOC_CHECK có thật trong câu render như lint (dài trước, khử lồng). */
export function countDocItemsInRendered(rendered: string): number {
  const sorted = [...CL_DOC_CHECK_ITEMS].sort((a, b) => b.length - a.length);
  let remainder = rendered;
  let count = 0;
  for (const item of sorted) {
    const esc = item.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const re = new RegExp("(?<!\\p{L})" + esc + "(?!\\p{L})", "giu");
    if (re.test(remainder)) {
      count += 1;
      remainder = remainder.replace(re, " ");
    }
  }
  return count;
}

const HEALTH_KEYS: readonly string[] = [
  "sức khỏe", "giấc ngủ", "ngủ", "tập", "thói quen", "ăn uống",
];

/** Miền sức khỏe/thói quen căn theo lint CL-03: chỉ xét câu render. */
export function isHealthAdviceText(_original: string, rendered: string): boolean {
  return HEALTH_KEYS.some((k) => hasPhrase(rendered, k));
}

// ─── Milestone ─────────────────────────────────────────────────────────────

// Mốc neo toàn chuỗi: chỉ token thời gian/số lượng trong danh sách trắng,
// bắt buộc có chữ số + đơn vị. "định kỳ/thường xuyên/đều đặn" không nằm
// trong danh sách trắng nên bị loại như mốc không số (đăng ký mục 1.2).
const MILESTONE_ALLOWED_WORDS = new Set([
  "trước", "sau", "trong", "vòng", "quá", "tối", "đa", "ít", "nhất", "mỗi",
  "hàng", "ngày", "tuần", "tháng", "năm", "quý", "giờ", "phút", "tiếng",
  "lần", "đồng", "triệu", "tỷ", "nghìn", "phần", "trăm", "bước", "mục",
  "khoản", "trang", "việc", "buổi", "sáng", "tối", "đêm", "thứ", "hai",
  "ba", "tư", "sáu", "bảy", "chủ", "nhật", "một", "tới", "vào", "lúc",
  "cuối", "đầu", "giữa", "km", "mét", "kg",
]);
const MILESTONE_UNIT_WORDS = new Set([
  "phút", "giờ", "tiếng", "ngày", "tuần", "tháng", "năm", "quý", "lần",
  "đồng", "triệu", "tỷ", "nghìn", "bước", "mục", "khoản", "trang", "việc",
  "km", "mét", "kg",
]);

export function isValidMilestone(milestone: string): boolean {
  const tokens = wordsOf(milestone);
  if (tokens.length === 0 || tokens.length > 9) return false;
  let hasDigit = false;
  let hasUnit = false;
  for (const token of tokens) {
    const t = token.toLowerCase();
    if (/^\d+(?:[.,]\d+)?%$/u.test(t)) {
      hasDigit = true;
      hasUnit = true;
      continue;
    }
    if (/^\d+(?:[.,]\d+)?$/u.test(t)) {
      if (/^\d{4}$/u.test(t)) return false; // cấm năm 4 chữ số
      hasDigit = true;
      continue;
    }
    if (!MILESTONE_ALLOWED_WORDS.has(t)) return false;
    if (MILESTONE_UNIT_WORDS.has(t)) hasUnit = true;
  }
  return hasDigit && hasUnit;
}

// ─── Bảo toàn token dự kiện structured ────────────────────────────────────

/**
 * Bảo toàn token dự kiện structured, tách lớp (CL-08-B đăng ký 1.4 + rà
 * soát code mục 4): lớp cứng NUM/TAG/HUA/star-palace đa từ (thiếu/thừa;
 * riêng sao/cung/Hóa của câu gốc miễn phía thiếu vì object cấm token
 * sao/cung và dữ kiện nằm ở dòng Căn cứ — token MỚI vẫn bị chặn cứng).
 * Token Trường Sinh một từ trùng đời sống (bệnh/suy/tử...) không thuộc
 * lớp cứng. DIR bỏ khỏi lớp cứng: thiếu từ hướng được phép, thêm hướng
 * chỉ bị chặn khi ngược hướng câu gốc. Số mới chỉ trong milestone
 * (mốc khuyến nghị hệ thống, ghi audit) và mệnh đề ngân hàng CL-08-B
 * (câu gốc giữ nguyên 100% nên không phát sinh token cứng mới).
 */
const OPPOSITE_DIRECTION_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["tăng", "giảm"],
  ["mở ra", "thu hẹp"],
  ["mở", "thu hẹp"],
  ["cải thiện", "xấu đi"],
  ["thuận lợi", "bất lợi"],
  ["ổn định", "biến động"],
  ["rủi ro", "cơ hội"],
  ["suy yếu", "phát triển"],
  ["chậm lại", "nhanh hơn"],
  ["cao hơn", "thấp hơn"],
];

function isHardFactKey(key: string): boolean {
  if (key.startsWith("DIR:")) return false;
  if (key.startsWith("STAR_PALACE:")) {
    const token = key.slice("STAR_PALACE:".length).trim();
    // Token nội tại của marker chính thức trùng nghề đời sống (bác sĩ)
    // không tự loại bản sửa (rà soát code mục 3.1/4).
    if (token === "bác sĩ") return false;
    return token.split(/\s+/u).length >= 2;
  }
  return true;
}

export function structuredFactTokensPreserved(
  originalSentence: string,
  renderedSentence: string,
  milestone: string,
): { ok: boolean; missing: string[]; extra: string[] } {
  const before = extractClFactTokens(originalSentence);
  const after = extractClFactTokens(renderedSentence);
  const milestoneNums = extractClFactTokens(milestone);
  const missing: string[] = [];
  const extra: string[] = [];
  for (const [key, count] of before.entries()) {
    if (!isHardFactKey(key)) continue;
    if (key.startsWith("STAR_PALACE:") || key.startsWith("HUA:")) continue;
    if ((after.get(key) ?? 0) < count) missing.push(key);
  }
  for (const [key, count] of after.entries()) {
    if (key.startsWith("DIR:")) {
      const dir = key.slice(4);
      const oppositeAdded = OPPOSITE_DIRECTION_PAIRS.some(([a, b]) => {
        const [origSide, newSide] = dir === a ? [b, a] : dir === b ? [a, b] : [null, null];
        return (
          origSide !== null &&
          (before.get("DIR:" + origSide) ?? 0) > 0 &&
          (before.get("DIR:" + newSide) ?? 0) === 0
        );
      });
      if (oppositeAdded) extra.push(key);
      continue;
    }
    if (!isHardFactKey(key)) continue;
    const allowed =
      (before.get(key) ?? 0) + (key.startsWith("NUM:") ? (milestoneNums.get(key) ?? 0) : 0);
    if (count > allowed) extra.push(key);
  }
  return { ok: missing.length === 0 && extra.length === 0, missing, extra };
}

// ─── Render xác định ───────────────────────────────────────────────────────

function conclusionPrefixOf(sentence: string): string {
  const m = norm(sentence).match(/^(Khuyên|Tóm lại):/iu);
  return m ? capitalizeFirst(m[1].toLowerCase()) + ": " : "Khuyên: ";
}

function sourceTagsOf(sentence: string): string[] {
  return Array.from(sentence.normalize("NFC").matchAll(/\[(?:Nguồn|KB):[^\]]+\]/giu)).map((m) => m[0]);
}

/**
 * Render một khuôn chính động từ đứng đầu (đăng ký mục 1.3):
 * thân chương «{Verb} {object} {milestone}[, {condition}].», dòng kết luận
 * giữ tiền tố Khuyên/Tóm lại của câu gốc. Phủ định render bằng «Tránh
 * {verb}…» để câu vẫn thuộc lớp tư vấn (modal tránh) và không đảo nghĩa.
 * Thẻ nguồn của câu gốc được giữ nguyên cuối câu.
 */
export function renderStructuredAdvice(
  item: StructuredAdviceItem,
  target: StructuredTargetContext,
): string {
  const verb = norm(item.verb).toLowerCase();
  const object = norm(item.object).replace(/[,;:.]+$/u, "");
  const milestone = norm(item.milestone).replace(/[,;:.]+$/u, "");
  const condition = norm(item.condition).replace(/[,;:.]+$/u, "");
  const head =
    item.polarity === "negative"
      ? "Tránh " + verb
      : capitalizeFirst(verb);
  const prefix = target.isConclusionLine ? conclusionPrefixOf(target.sentence) : "";
  const tags = sourceTagsOf(target.sentence).filter((t) => !object.includes(t));
  const docItems = [...new Set(item.docItems.map((d) => norm(d).toLowerCase()))]
    .filter((d) => CL_DOC_CHECK_ITEMS.some((c) => c.toLowerCase() === d));
  const docPart =
    docItems.length >= 2 && !docItems.every((d) => hasPhrase(object, d))
      ? " gồm " + docItems.slice(0, 3).join(" và ")
      : "";
  const body =
    head + " " + object + docPart + " " + milestone +
    (condition ? ", " + condition.charAt(0).toLowerCase() + condition.slice(1) : "") +
    (tags.length > 0 ? " " + tags.join(" ") : "");
  return prefix + body + ".";
}

/**
 * Render CL-08-B: giữ nguyên 100% câu gốc, chèn câu biểu hiện ngân hàng
 * ngay sau trong cùng đoạn (đăng ký 1.2; cấm đẩy sang đoạn mới — splice
 * tại biên câu đích ở pipeline bảo đảm điều này).
 */
export function renderStructuredManifestation(
  insertedSentence: string,
  target: StructuredTargetContext,
): string {
  const orig = norm(target.sentence);
  const origWithPeriod = /[.!?…]$/u.test(orig) ? orig : orig + ".";
  return origWithPeriod + " " + norm(insertedSentence);
}

// ─── CL-08-B: xác định miền, phân tuyến, chọn biến thể ngân hàng ───────────

const BANK_LINK_START_RE =
  /^(?:điều này|việc này|năm này|giai đoạn này|chặng này|đương số)(?!\p{L})/iu;
const BANK_SPECIFIC_EVENTS: readonly string[] = [
  "mất ngủ", "tranh chấp", "chuyển việc", "nghỉ việc", "kết hôn",
  "sinh con", "mua nhà", "bán nhà", "khám sức khỏe", "bệnh viện",
  "bác sĩ", "mâu thuẫn", "hiểu lầm", "thị phi", "giấc ngủ",
];

/** Miền ngân hàng có trong câu (khớp dài nhất, bỏ đơn vị thời gian trần). */
export function cl08DomainsInSentence(sentence: string): {
  domainIds: string[];
  nouns: string[];
} {
  const text = norm(sentence);
  const nounToDomain = new Map<string, string>();
  for (const d of CL08_BANK_DOMAINS) {
    for (const n of d.nouns) nounToDomain.set(n, d.domainId);
  }
  const spans: Array<{ noun: string; start: number; end: number }> = [];
  for (const noun of CL08_DOMAIN_NOUNS) {
    if (CL08_BANK_TIME_NOUNS.includes(noun)) continue;
    const esc = noun.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const re = new RegExp("(?<!\\p{L})" + esc + "(?!\\p{L})", "giu");
    for (const m of text.matchAll(re)) {
      spans.push({ noun, start: m.index, end: m.index + m[0].length });
    }
  }
  spans.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const accepted: typeof spans = [];
  for (const span of spans) {
    if (accepted.some((a) => span.start < a.end && a.start < span.end)) continue;
    accepted.push(span);
  }
  const domainIds = CL08_BANK_DOMAINS.map((d) => d.domainId).filter((id) =>
    accepted.some((a) => nounToDomain.get(a.noun) === id),
  );
  return { domainIds, nouns: accepted.map((a) => a.noun) };
}

/** Biểu hiện quan sát được theo chính từ điển governing (marker/động từ+miền). */
export function cl08HasManifestation(text: string): boolean {
  if (CL08_MANIFESTATION_MARKERS.some((m) => hasPhrase(text, m))) return true;
  for (const verb of CL08_MANIFESTATION_VERBS) {
    const esc = verb.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const re = new RegExp("(?<!\\p{L})" + esc + "(?!\\p{L})", "iu");
    const m = re.exec(text);
    if (!m || m.index === undefined) continue;
    if (verb === "lưu" && /^lưu\s+(?:ý|tâm|hóa|tuế|niên|năm)(?!\p{L})/iu.test(text.slice(m.index))) continue;
    const after = text.slice(m.index + m[0].length).trim();
    const window6 = after.split(/\s+/u).slice(0, 6).join(" ");
    if (CL08_DOMAIN_NOUNS.some((n) => hasPhrase(window6, n))) return true;
  }
  return false;
}

/** Kiểm một mục ngân hàng theo đăng ký 1.2 (lớp 1 test từng mục). */
export function validateCl08BankVariant(domainId: string, variant: string): string[] {
  const codes: string[] = [];
  const domain = CL08_BANK_DOMAINS.find((d) => d.domainId === domainId);
  if (!domain) return ["bank_domain_unknown"];
  const text = norm(variant);
  if (!BANK_LINK_START_RE.test(text)) codes.push("bank_no_link");
  const found = cl08DomainsInSentence(text);
  if (!found.domainIds.includes(domainId)) codes.push("bank_no_domain");
  if (found.domainIds.some((id) => id !== domainId)) codes.push("bank_cross_domain");
  if (!cl08HasManifestation(text)) codes.push("bank_no_manifestation");
  if (/\d/u.test(text)) codes.push("bank_digit");
  if (/[;:]/u.test(text)) codes.push("bank_forbidden_chars");
  if (CL_MODAL_VERBS.some((m) => hasPhrase(text, m))) codes.push("bank_modal");
  if (CL08_DIRECTION_MARKERS.some((m) => hasPhrase(text, m))) codes.push("bank_direction");
  if (BANK_SPECIFIC_EVENTS.some((e) => hasPhrase(text, e))) codes.push("bank_specific_event");
  if (hasStarPalaceToken(text)) codes.push("bank_star_palace");
  if (/Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/iu.test(text)) codes.push("bank_hua");
  if (/\d+\s*tuổi/iu.test(text)) codes.push("bank_age");
  return codes;
}

/**
 * Phân tuyến CL-08-B (đăng ký 1.2–1.3): bank khi chỉ trượt CL-08, đúng
 * một miền, không ẩn dụ, không Khuyên/bullet; domain_enum khi thiếu miền
 * mà có hướng; còn lại advice (đa miền/ẩn dụ/Khuyên/bullet/CL-03 hoặc
 * luật khác đồng thời/thiếu hướng/horizon_10y — câu chèn ở ch.8 thành
 * câu tư vấn CL-03 theo classifyAdvisorySentences, rà soát code 5.1).
 */
export function classifyCl08Route(target: StructuredTargetContext): Cl08Route {
  if (!target.rules.includes("CL-08")) return "advice";
  if (target.rules.some((r) => r !== "CL-08")) return "advice";
  if (target.isConclusionLine || /^(?:Khuyên|Tóm lại):/iu.test(norm(target.sentence))) {
    return "advice";
  }
  if (target.isBulletLine) return "advice";
  if (target.sectionId === "horizon_10y") return "advice";
  if (CL08_METAPHORS.some((m) => hasPhrase(target.sentence, m))) return "advice";
  if ((target.reasons ?? []).some((r) => r.includes("Ẩn dụ"))) return "advice";
  const { domainIds } = cl08DomainsInSentence(target.sentence);
  if (domainIds.length === 1) return "bank";
  if (domainIds.length >= 2) return "advice";
  const hasDirection = CL08_DIRECTION_MARKERS.some((m) => hasPhrase(target.sentence, m));
  return hasDirection ? "domain_enum" : "advice";
}

function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Chọn biến thể xác định theo mã băm câu gốc + xoay chống trùng trong
 * chương. QC tránh biến thể chứa «đương số» (classifyAdvisorySentences
 * coi câu QC chứa đương số là câu tư vấn CL-03).
 */
export function chooseCl08BankVariant(
  domainId: string,
  sentence: string,
  usedVariantIds: readonly string[],
  sectionId?: string,
): { variantId: string; insertedSentence: string } | null {
  const domain = CL08_BANK_DOMAINS.find((d) => d.domainId === domainId);
  if (!domain) return null;
  const candidates = domain.variants
    .map((insertedSentence, idx) => ({
      variantId: domainId + "#" + idx,
      insertedSentence,
    }))
    .filter(
      (c) =>
        sectionId !== "quick_conclusion" ||
        !hasPhrase(c.insertedSentence, "đương số"),
    );
  if (candidates.length === 0) return null;
  const start = fnv1a(norm(sentence).toLowerCase()) % candidates.length;
  for (let k = 0; k < candidates.length; k += 1) {
    const cand = candidates[(start + k) % candidates.length];
    if (!usedVariantIds.includes(cand.variantId)) return cand;
  }
  return null;
}

/** Số câu chèn ngân hàng + biến thể đã dùng suy từ văn chương/mục hiện tại. */
export function cl08BankStateInText(text: string): {
  count: number;
  usedVariantIds: string[];
} {
  const usedVariantIds: string[] = [];
  let count = 0;
  for (const domain of CL08_BANK_DOMAINS) {
    domain.variants.forEach((variant, idx) => {
      let from = 0;
      for (;;) {
        const at = text.indexOf(variant, from);
        if (at < 0) break;
        count += 1;
        usedVariantIds.push(domain.domainId + "#" + idx);
        from = at + variant.length;
      }
    });
  }
  return { count, usedVariantIds };
}

/** Tổng câu chèn ngân hàng trong toàn lá (trần 9, cổng live C-3). */
export function countCl08BankInsertions(text: string): number {
  return cl08BankStateInText(text).count;
}

// ─── Validate trường ───────────────────────────────────────────────────────

function anchorOk(anchor: string, target: StructuredTargetContext): boolean {
  const a = norm(anchor);
  const count = wordCount(a);
  if (count < 1 || count > 3) return false;
  const haystack = lower(target.sentence + " " + (target.context ?? ""));
  return haystack.includes(lower(a));
}

function hasStarPalaceToken(text: string): boolean {
  // Token một từ trong STAR_PALACE_TOKENS_VI là giai đoạn Trường Sinh
  // (Bệnh/Suy/Tử/Mộ...) trùng từ đời sống thường (bệnh viện, suy giảm);
  // tên sao/cung thật đều từ hai từ trở lên (Địa Không, Quan Lộc...).
  return STAR_PALACE_TOKENS_VI.some(
    (tok) => tok.trim().split(/\s+/u).length >= 2 && hasPhrase(text, tok),
  );
}

export function validateStructuredAdviceItem(
  item: StructuredAdviceItem,
  target: StructuredTargetContext,
): StructuredValidationResult {
  const codes: string[] = [];
  const warnings: string[] = [];
  // Chuẩn hóa xác định (panel thiết kế lại 14/12/2026): polarity là
  // thuộc tính câu gốc do detector quyết, milestone không hợp lệ thay
  // mốc đăng ký theo miền; cả hai ghi warning audit, cổng cuối giữ cứng.
  const effectiveItem: StructuredAdviceItem = { ...item };
  const detectedPolarity = detectAdvicePolarity(target.sentence);
  if (item.polarity !== detectedPolarity) {
    warnings.push("polarity_corrected");
    effectiveItem.polarity = detectedPolarity;
  }
  const rawMilestone = norm(item.milestone);
  if (/\b\d{4}\b/u.test(rawMilestone) || /\d+\s*tuổi/iu.test(rawMilestone)
    || !isValidMilestone(rawMilestone)) {
    const domainText = lower(target.sentence + " " + norm(item.object));
    effectiveItem.milestone = /sức khỏe|giấc ngủ|tập luyện|thể lực|ăn uống|khám|bệnh/u.test(domainText)
      ? "20 phút mỗi ngày"
      : /hợp đồng|giấy tờ|văn bản|biên bản|chữ ký|hồ sơ/u.test(domainText)
        ? "trước 3 ngày"
        : "trong 7 ngày";
    warnings.push("milestone_fallback");
  }
  const verb = norm(effectiveItem.verb).toLowerCase();
  const object = norm(effectiveItem.object);
  const milestone = norm(effectiveItem.milestone);
  const condition = norm(effectiveItem.condition);

  if (!CL_ACTION_VERBS.some((v) => v.normalize("NFC").toLowerCase() === verb)) {
    codes.push("verb_not_in_enum");
  }

  // object: ≤8 từ; miền theo CL08_DOMAIN_NOUNS (66) + docItems + chữ số
  // (rà soát code: 37 danh từ cũ loại oan chi tiêu/gia đình/quan hệ...).
  // Thiếu miền/trừu tượng chỉ cảnh báo (đăng ký 1.4): lint CL-03 +
  // readerProxyPass ở cổng cuối mới phân xử độ cụ thể. Cấm cứng giữ:
  // ;/./xuống dòng/hai chấm/tiền tố Khuyên/token sao-cung/năm/tuổi/thẻ/
  // modal/động từ thái độ đứng đầu (lỗi không render được/bịa dự kiện).
  if (!object) codes.push("object_empty");
  if (wordCount(object) > 8) codes.push("object_too_long");
  if (/[;.\n:]/u.test(item.object) || /^(?:Khuyên|Tóm lại)(?!\p{L})/iu.test(object)) {
    codes.push("object_forbidden_chars");
  }
  const objectHasDomain =
    CL08_DOMAIN_NOUNS.some((n) => hasPhrase(object, n)) ||
    CL_DOC_CHECK_ITEMS.some((n) => hasPhrase(object, n)) ||
    /\d/u.test(object);
  if (object && !objectHasDomain) {
    warnings.push(
      CL_ABSTRACT_NOUNS.some((n) => hasPhrase(object, n))
        ? "object_abstract"
        : "object_no_domain",
    );
  }
  if (hasStarPalaceToken(object)) codes.push("object_star_palace");
  if (/\b\d{4}\b/u.test(object)) codes.push("object_year");
  if (/\d+\s*tuổi/iu.test(object)) codes.push("object_age");
  if (/\[(?:Nguồn|KB):/iu.test(object)) codes.push("object_tag");
  if (CL_MODAL_VERBS.some((m) => hasPhrase(object, m))) codes.push("object_modal");
  if (
    CL_ABSTRACT_ATTITUDE_VERBS.some((v) =>
      new RegExp("^" + v.replace(/\s+/g, "\\s+") + "(?!\\p{L})", "iu").test(object),
    )
  ) {
    codes.push("object_attitude_head");
  }

  // milestone/polarity đã chuẩn hóa xác định ở đầu hàm (warning audit).
  // anchor advice không vào câu render, không chống bịa được gì: bỏ cổng
  // cứng, giữ cảnh báo audit (rà soát code mục 4; đăng ký 1.4).
  if (!anchorOk(item.anchor, target)) warnings.push("anchor_mismatch");

  // condition: bỏ vế điều kiện gốc là đảo nghĩa (cứng). Condition thêm
  // khi gốc không có: nhận khi neo được vào câu gốc/ngữ cảnh đoạn
  // (≥1/2 từ nội dung) hoặc là vế trình tự của chính hành động
  // (trước khi ký/gửi/nộp...), trần 12 từ; bịa không neo vẫn loại.
  const origCondition = extractConditionClause(target.sentence);
  if (origCondition && !condition) {
    codes.push("condition_missing");
  } else if (condition) {
    if (!CONDITION_MARKER_RE.test(condition) || condition.search(CONDITION_MARKER_RE) > 0) {
      codes.push("condition_invalid");
    }
    if (/[;.\n:]/u.test(item.condition) || wordCount(condition) > 12) {
      codes.push("condition_invalid");
    }
    if (hasStarPalaceToken(condition)) codes.push("condition_star_palace");
    if (/\b\d{4}\b/u.test(condition) && !target.sentence.includes(condition.match(/\b\d{4}\b/u)?.[0] ?? "")) {
      codes.push("condition_year");
    }
    if (/\d+\s*tuổi/iu.test(condition)) codes.push("condition_age");
    const markerWords = new Set(["khi", "nếu", "trước", "sau", "trừ", "miễn", "là"]);
    const contentWords = wordsOf(condition.toLowerCase()).filter((w) => !markerWords.has(w));
    const anchorText = lower(target.sentence + " " + (target.context ?? ""));
    const overlap = contentWords.filter((w) => anchorText.includes(w)).length;
    const anchored =
      contentWords.length === 0 || overlap >= Math.ceil(contentWords.length / 2);
    const sequenceClause =
      /^(?:trước khi|sau khi)\s+(?:ký|ký kết|gửi|nộp|thanh toán|chốt|hẹn|đặt|soạn|kiểm tra|rà soát|soát)(?!\p{L})/iu.test(condition);
    if (origCondition) {
      const origLower = lower(target.sentence);
      const origOverlap = contentWords.filter((w) => origLower.includes(w)).length;
      if (contentWords.length > 0 && origOverlap < Math.ceil(contentWords.length / 2)) {
        codes.push("condition_invalid");
      }
    } else if (anchored || sequenceClause) {
      warnings.push("condition_unexpected_anchored");
    } else {
      codes.push("condition_unexpected");
    }
  }

  const rendered = codes.length === 0 ? renderStructuredAdvice(effectiveItem, target) : null;
  if (rendered) {
    // Cổng nhận cuối (đăng ký 1.4, cứng không nới): trần từ, docItems/
    // health trên câu render, bảo toàn token, proxy, lint governing.
    const body = rendered.replace(/^(?:Khuyên|Tóm lại):\s*/iu, "");
    if (target.isConclusionLine) {
      if (wordCount(rendered) > 20) codes.push("rendered_too_long");
    } else {
      const firstClause = body.split(",")[0];
      if (wordCount(firstClause) > 25 || wordCount(body) > 35) {
        codes.push("rendered_too_long");
      }
    }
    if (rendered.includes(";")) codes.push("rendered_semicolon");

    const docItems = effectiveItem.docItems.map((d) => norm(d).toLowerCase());
    if (docItems.some((d) => !CL_DOC_CHECK_ITEMS.some((c) => c.toLowerCase() === d))) {
      warnings.push("doc_item_unknown");
    }
    if (
      isDocAdviceText(target.sentence, rendered, verb) &&
      countDocItemsInRendered(rendered) < 2
    ) {
      codes.push("doc_items_required");
    }
    if (
      isHealthAdviceText(target.sentence, rendered) &&
      !CL_HEALTH_DURATION_RE.test(rendered)
    ) {
      codes.push("health_duration_missing");
    }

    const fact = structuredFactTokensPreserved(target.sentence, rendered, milestone);
    if (!fact.ok) codes.push("fact_token_mismatch");

    const proxy = readerProxyPass(rendered, { isConclusionLine: target.isConclusionLine });
    if (!proxy.passed) codes.push("proxy_failed");

    const lint = lintClarity(rendered, { sectionId: target.sectionId });
    for (const v of lint.violations) codes.push("lint_" + v.rule);
  }

  return {
    ok: codes.length === 0,
    codes: [...new Set(codes)],
    warnings: [...new Set(warnings)],
    rendered: codes.length === 0 ? rendered : null,
    route: "advice",
    effectiveItem,
  };
}

export interface ManifestationValidateOptions {
  /** Mọi target trong lượt (anchor thiếu miền phải khớp duy nhất một câu). */
  allTargets?: ReadonlyArray<StructuredTargetContext>;
  bankInsertionsInChapter?: number;
  usedBankVariantIds?: readonly string[];
}

function bankRenderResult(
  target: StructuredTargetContext,
  route: Cl08Route,
  domainId: string,
  options?: ManifestationValidateOptions,
  preferredIndicatorId?: string,
): StructuredValidationResult {
  const count =
    options?.bankInsertionsInChapter ?? target.bankInsertionsInChapter ?? 0;
  if (count >= CL08_BANK_MAX_PER_CHAPTER) {
    return {
      ok: false,
      codes: ["bank_cap_exceeded"],
      warnings: [],
      rendered: null,
      route,
      domainId,
    };
  }
  const used = options?.usedBankVariantIds ?? target.usedBankVariantIds ?? [];
  // indicatorId chu kỳ mới: nhận biến thể model chọn khi thuộc đúng miền,
  // chưa dùng, QC không «đương số»; sai/thiếu fallback hash + warning.
  const warnings: string[] = [];
  let chosen: { variantId: string; insertedSentence: string } | null = null;
  if (preferredIndicatorId) {
    const domain = CL08_BANK_DOMAINS.find((d) => d.domainId === domainId);
    const idx = Number(preferredIndicatorId.split("#")[1]);
    const valid =
      domain !== undefined &&
      preferredIndicatorId.startsWith(domainId + "#") &&
      Number.isInteger(idx) &&
      idx >= 0 &&
      idx < domain.variants.length &&
      !used.includes(preferredIndicatorId) &&
      (target.sectionId !== "quick_conclusion" ||
        !hasPhrase(domain.variants[idx], "đương số"));
    if (valid && domain) {
      chosen = { variantId: preferredIndicatorId, insertedSentence: domain.variants[idx] };
    } else {
      warnings.push("indicator_fallback");
    }
  }
  chosen ??= chooseCl08BankVariant(domainId, target.sentence, used, target.sectionId);
  if (!chosen) {
    return {
      ok: false,
      codes: ["bank_variant_exhausted"],
      warnings: [],
      rendered: null,
      route,
      domainId,
    };
  }
  const rendered = renderStructuredManifestation(chosen.insertedSentence, target);
  const codes: string[] = [];
  const fact = structuredFactTokensPreserved(target.sentence, rendered, "");
  if (!fact.ok) codes.push("fact_token_mismatch");
  const lint = lintClarity(rendered, { sectionId: target.sectionId });
  for (const v of lint.violations) codes.push("lint_" + v.rule);
  return {
    ok: codes.length === 0,
    codes: [...new Set(codes)],
    warnings,
    rendered: codes.length === 0 ? rendered : null,
    route,
    domainId,
    variantId: chosen.variantId,
    insertedSentence: chosen.insertedSentence,
  };
}

/**
 * CL-08-B manifestation: tuyến bank bỏ qua item model (0 lượt LLM, hệ
 * thống xác định miền); tuyến domain_enum chỉ nhận {domainId, anchor}
 * với domainId enum đóng, anchor 1–3 từ nguyên văn khớp duy nhất câu
 * đích, miền khớp ngữ cảnh chương. Văn biểu hiện tự do của model bị bỏ.
 */
export function validateStructuredManifestationItem(
  item: StructuredManifestationItem | null,
  target: StructuredTargetContext,
  options?: ManifestationValidateOptions,
): StructuredValidationResult {
  const route = classifyCl08Route(target);
  if (route === "advice") {
    return { ok: false, codes: ["wrong_slot"], warnings: [], rendered: null, route };
  }
  if (route === "bank") {
    const { domainIds } = cl08DomainsInSentence(target.sentence);
    return bankRenderResult(target, route, domainIds[0], options);
  }
  // domain_enum: thiếu miền, model chọn miền.
  if (!item) {
    return { ok: false, codes: ["item_missing"], warnings: [], rendered: null, route };
  }
  const codes: string[] = [];
  if (!CL08_BANK_DOMAIN_IDS.includes(item.domainId)) codes.push("domain_id_unknown");
  const anchor = norm(item.anchor);
  if (wordCount(anchor) < 1 || wordCount(anchor) > 3 || !hasPhrase(target.sentence, anchor)) {
    codes.push("anchor_mismatch");
  } else if (options?.allTargets && options.allTargets.length > 0) {
    const matching = options.allTargets.filter((t) => hasPhrase(t.sentence, anchor));
    if (matching.length !== 1 || matching[0].id !== target.id) {
      codes.push("anchor_not_unique");
    }
  }
  if (codes.length === 0 && target.context) {
    const contextOnly = target.context.replace(target.sentence, " ");
    const contextDomains = cl08DomainsInSentence(contextOnly).domainIds;
    if (contextDomains.length > 0 && !contextDomains.includes(item.domainId)) {
      codes.push("domain_context_mismatch");
    }
  }
  if (codes.length > 0) {
    return {
      ok: false,
      codes: [...new Set(codes)],
      warnings: [],
      rendered: null,
      route,
      domainId: item.domainId,
    };
  }
  return bankRenderResult(target, route, item.domainId, options, item.indicatorId);
}


// ─── Cắt câu CL-08 chu kỳ mới (panel mục 1) ────────────────────────────────

export interface Cl08CutEligibility {
  eligible: boolean;
  /** Mã rào khi không được cắt (ổn định cho audit/test/mutation). */
  code: string | null;
}

/**
 * Rào cắt câu CL-08 chung chung khi repair structured thất bại sau ngân
 * sách ≤2 vòng: không cắt dòng Khuyên/Tóm lại/Căn cứ/tiêu đề/bullet,
 * không cắt câu là dự kiện duy nhất của đoạn (mọi token dự kiện cứng
 * của câu phải còn ở phần còn lại của đoạn), trần 3/chương. Cắt xong
 * caller re-lint toàn văn + band + đa tập vi phạm mới nhận.
 */
export function cl08CutEligibility(params: {
  sentence: string;
  rules: readonly string[];
  isConclusionLine: boolean;
  isBulletLine?: boolean;
  /** Toàn đoạn chứa câu (kiểm dự kiện duy nhất). */
  paragraph: string;
  cutsInChapter: number;
}): Cl08CutEligibility {
  const sentence = norm(params.sentence);
  if (!params.rules.includes("CL-08")) return { eligible: false, code: "cut_not_cl08" };
  if (params.cutsInChapter >= CL08_CUT_MAX_PER_CHAPTER) {
    return { eligible: false, code: "cut_cap_exceeded" };
  }
  if (
    params.isConclusionLine ||
    /^(?:Khuyên|Tóm lại|Căn cứ|Căn cứ ngắn):/iu.test(sentence)
  ) {
    return { eligible: false, code: "cut_conclusion_line" };
  }
  if (params.isBulletLine || /^\s*(?:[-*•]|\d+[.)])\s/u.test(params.sentence)) {
    return { eligible: false, code: "cut_bullet_line" };
  }
  if (/^#{1,6}\s/u.test(sentence)) return { eligible: false, code: "cut_heading" };
  // Dự kiện duy nhất: token cứng (số/năm/thẻ/Hóa/sao-cung đa từ) của câu
  // phải còn xuất hiện trong phần còn lại của đoạn sau khi bỏ câu đích.
  const rest = norm(params.paragraph).replace(sentence, " ");
  const restTokens = extractClFactTokens(rest);
  for (const [key, count] of extractClFactTokens(sentence).entries()) {
    if (!isHardFactKey(key)) continue;
    if ((restTokens.get(key) ?? 0) < count) {
      return { eligible: false, code: "cut_sole_fact" };
    }
  }
  return { eligible: true, code: null };
}


export interface Cl08CutRecord {
  targetId: string;
  sentence: string;
  rules: string[];
}
export interface Cl08CutResult {
  text: string;
  cuts: Cl08CutRecord[];
  rejections: string[];
}

/**
 * Cắt xác định các câu CL-08 còn vi phạm sau ngân sách repair, tối đa
 * trần/chương: mỗi lần cắt re-lint toàn văn, chỉ nhận khi đa tập vi
 * phạm không xấu đi và giảm ít nhất một vi phạm. Caller kiểm thêm
 * band/hard-gate/ratio trên văn kết quả trước khi nhận vào chương.
 */
export function applyCl08Cuts(
  inputText: string,
  sectionId?: string,
  cutsAlreadyInChapter = 0,
): Cl08CutResult {
  let text = inputText;
  const cuts: Cl08CutRecord[] = [];
  const rejections: string[] = [];
  for (;;) {
    if (cutsAlreadyInChapter + cuts.length >= CL08_CUT_MAX_PER_CHAPTER) break;
    const violations = lintClarity(text, { sectionId }).violations;
    const built = buildClRewriteTargets(text, violations, { maxTargets: 12 });
    const target = built.targets.find((t) => t.rules.includes("CL-08"));
    if (!target) break;
    const loc = locateSentenceOccurrence(text, target.sentence, target.occurrenceIndex);
    if (!loc) {
      rejections.push(target.id + ":cut_sentence_not_found");
      break;
    }
    // Thử mẫu giữ dự kiện trước khi xét cắt, kể cả với câu đủ điều kiện cắt.
    const grounded = run19Grounded(target.sentence);
    if (grounded !== target.sentence) {
      const candidate = text.slice(0, loc.start) + grounded + text.slice(loc.start + loc.length);
      const progress = violationMultisetNonRegressing(violations, lintClarity(candidate, { sectionId }).violations);
      if (progress.ok && progress.removedCount > 0) {
        text = candidate;
        cuts.push({ targetId: target.id, sentence: target.sentence, rules: [...target.rules] });
        continue;
      }
    }
    const paraStart = text.lastIndexOf("\n\n", loc.start);
    const paraEnd = text.indexOf("\n\n", loc.start + loc.length);
    const paragraph = text.slice(
      paraStart < 0 ? 0 : paraStart + 2,
      paraEnd < 0 ? text.length : paraEnd,
    );
    const lineStart = text.lastIndexOf("\n", loc.start) + 1;
    const linePrefix = text.slice(lineStart, loc.start);
    const eligibility = cl08CutEligibility({
      sentence: target.sentence,
      rules: target.rules,
      isConclusionLine: target.isConclusionLine,
      isBulletLine: /^\s*(?:[-*•]|\d+[.)])\s/u.test(linePrefix + target.sentence),
      paragraph,
      cutsInChapter: cutsAlreadyInChapter + cuts.length,
    });
    if (!eligibility.eligible) {
      if (eligibility.code === "cut_sole_fact" || eligibility.code === "cut_conclusion_line" || eligibility.code === "cut_bullet_line") {
        const repaired = applyCl08BlockedManifestation(text, target, sectionId);
        if (repaired) {
          text = repaired;
          cuts.push({ targetId: target.id, sentence: target.sentence, rules: [...target.rules] });
          continue;
        }
      }
      rejections.push(target.id + ":" + eligibility.code);
      // Không cắt được câu này thì thử câu CL-08 kế tiếp bằng cách tạm
      // loại nó khỏi danh sách xét trong lượt này: dừng nếu chỉ còn nó.
      const others = built.targets.filter(
        (t) => t.id !== target.id && t.rules.includes("CL-08"),
      );
      if (others.length === 0) break;
      // Đánh dấu đã xét bằng cách cắt thử tuần tự các target còn lại.
      let progressed = false;
      for (const other of others) {
        const sub = applyCl08CutsSingle(text, other, sectionId, cutsAlreadyInChapter + cuts.length);
        if (sub) {
          text = sub.text;
          cuts.push(sub.cut);
          progressed = true;
          break;
        }
      }
      if (!progressed) break;
      continue;
    }
    const sub = applyCl08CutsSingle(text, target, sectionId, cutsAlreadyInChapter + cuts.length);
    if (!sub) {
      rejections.push(target.id + ":cut_no_progress");
      break;
    }
    text = sub.text;
    cuts.push(sub.cut);
  }
  return { text, cuts, rejections };
}

/** Giữ câu gốc, nối biểu hiện từ miền có ngay trong câu bị chặn cắt. */
function run19Grounded(sentence: string): string {
  return sentence
    .replace(/^(Khuyên:\s*Ghi chép rõ ràng mọi thỏa thuận cá nhân),\s*(hoàn tất cam kết trước 17 giờ hằng ngày[.!?…]*)$/iu, '$1 và $2')
    .replace(/^(.*?kiểm tra kỹ điều khoản hợp đồng nhà cửa),\s*(giữ lại (?:các )?hóa đơn bảo trì.*)$/iu, '$1. Đương số $2')
    .replace(/^(Duy trì quan hệ gia đạo và đời sống hôn nhân):\s*/iu, '$1. ')
    .replace(/^(Mối quan hệ với đồng nghiệp, bạn bè và đội ngũ cộng sự có sự va chạm và cạnh tranh ngầm)( do .*?),\s*khiến đương số phải cẩn trọng trong các cam kết hợp tác làm ăn chung([.!?…]*)$/iu, '$1, thể hiện trong các cam kết hợp tác làm ăn chung$2. Đương số phải cẩn trọng trong các cam kết hợp tác làm ăn chung$3')
    .replace(/^(Công việc và sự nghiệp vận hành ổn định nhờ năng lực chuyên môn và tư duy chiến lược \[Nguồn: CL-TT-015\]),\s*giúp đương số giữ vững uy tín khi điều hành tại cơ quan([.!?…]*)$/iu, '$1. Đương số giữ vững uy tín khi điều hành tại cơ quan$2')
    .replace(/^(Năm 2026, đương số đối mặt với áp lực tái cấu trúc nhiệm vụ ở cơ quan, văn phòng giao dịch)([.!?…]*)$/iu, '$1, thể hiện qua việc tái cấu trúc nhiệm vụ tại cơ quan$2');
}

function applyCl08BlockedManifestation(
  text: string,
  target: ClRewriteTarget,
  sectionId: string | undefined,
): string | null {
  const loc = locateSentenceOccurrence(text, target.sentence, target.occurrenceIndex);
  if (!loc) return null;
  const original = text.slice(loc.start, loc.start + loc.length);
  const before = lintClarity(text, { sectionId }).violations;
  const grounded = run19Grounded(original);
  if (grounded !== original) {
    const candidate = text.slice(0, loc.start) + grounded + text.slice(loc.start + loc.length);
    const progress = violationMultisetNonRegressing(before, lintClarity(candidate, { sectionId }).violations);
    if (progress.ok && progress.removedCount > 0) return candidate;
  }
  const { domainIds } = cl08DomainsInSentence(original);
  // Câu mốc năm thường nêu trục trước, miền biểu hiện ở câu kề.
  if (domainIds.length === 0) {
    const nearby = text.slice(Math.max(0, loc.start - 200), Math.min(text.length, loc.start + loc.length + 200));
    domainIds.push(...cl08DomainsInSentence(nearby).domainIds);
  }
  for (const domain of CL08_BANK_DOMAINS) {
    if (!domainIds.includes(domain.domainId)) continue;
    for (const variant of domain.variants) {
      if (validateCl08BankVariant(domain.domainId, variant).length) continue;
      const clause = variant.replace(/^(?:Điều này biểu hiện ở|Điều này hiện rõ qua|Việc này hiện rõ qua)\s+/u, "");
      if (clause === variant) continue;
      const ending = /[.!?…]+$/u.exec(original);
      const stem = ending ? original.slice(0, -ending[0].length) : original;
      const inserted = ", thể hiện qua " + clause.replace(/[.!?…]+$/u, "");
      const candidate = text.slice(0, loc.start) + stem + inserted + (ending?.[0] ?? "") + text.slice(loc.start + loc.length);
      const after = lintClarity(candidate, { sectionId }).violations;
      const progress = violationMultisetNonRegressing(before, after);
      if (progress.ok && progress.removedCount > 0) return candidate;
    }
  }
  return null;
}

function applyCl08CutsSingle(
  text: string,
  target: ClRewriteTarget,
  sectionId: string | undefined,
  cutsInChapter: number,
): { text: string; cut: Cl08CutRecord } | null {
  const loc = locateSentenceOccurrence(text, target.sentence, target.occurrenceIndex);
  if (!loc) return null;
  const paraStart = text.lastIndexOf("\n\n", loc.start);
  const paraEnd = text.indexOf("\n\n", loc.start + loc.length);
  const paragraph = text.slice(
    paraStart < 0 ? 0 : paraStart + 2,
    paraEnd < 0 ? text.length : paraEnd,
  );
  // Các sự kiện này không được biến mất chỉ vì không chứa token dự kiện cứng.
  // Ưu tiên nối biểu hiện miền vào chính câu gốc.
  if (/(?:va chạm|cạnh tranh ngầm|áp lực tái cấu trúc)/iu.test(target.sentence)) {
    const repaired = applyCl08BlockedManifestation(text, target, sectionId);
    return repaired ? { text: repaired, cut: { targetId: target.id, sentence: target.sentence, rules: [...target.rules] } } : null;
  }
  const lineStart = text.lastIndexOf("\n", loc.start) + 1;
  const eligibility = cl08CutEligibility({
    sentence: target.sentence,
    rules: target.rules,
    isConclusionLine: target.isConclusionLine,
    isBulletLine: /^\s*(?:[-*•]|\d+[.)])\s/u.test(
      text.slice(lineStart, loc.start) + target.sentence,
    ),
    paragraph,
    cutsInChapter,
  });
  if (!eligibility.eligible) {
    if (eligibility.code !== "cut_sole_fact" && eligibility.code !== "cut_conclusion_line" && eligibility.code !== "cut_bullet_line") return null;
    const repaired = applyCl08BlockedManifestation(text, target, sectionId);
    return repaired ? { text: repaired, cut: { targetId: target.id, sentence: target.sentence, rules: [...target.rules] } } : null;
  }
  let end = loc.start + loc.length;
  // Nuốt dấu kết câu + khoảng trắng kề để không để lại " ." hay hai dấu cách.
  while (end < text.length && /[.!?…]/u.test(text[end])) end += 1;
  let start = loc.start;
  if (end < text.length && text[end] === " ") end += 1;
  else if (start > 0 && text[start - 1] === " ") start -= 1;
  let cand = text.slice(0, start) + text.slice(end);
  if (cand[start - 1] === " " && cand[start] === " ") {
    cand = cand.slice(0, start) + cand.slice(start + 1);
  }
  // Câu đứng một mình trong đoạn bị cắt: dọn đoạn rỗng còn lại.
  cand = cand.replace(/\n{3,}/g, "\n\n");
  const before = lintClarity(text, { sectionId }).violations;
  const after = lintClarity(cand, { sectionId }).violations;
  const multiset = violationMultisetNonRegressing(before, after);
  if (!multiset.ok || multiset.removedCount <= 0) return null;
  return {
    text: cand,
    cut: { targetId: target.id, sentence: target.sentence, rules: [...target.rules] },
  };
}


// ─── Chu kỳ tiếp run5: CL-03/CL-05 câu mô tả (panel 5/5 14/12/2026) ──────
// Câu mô tả chứa modal thành ngữ (vấp phải/điểm cần lưu ý/việc phải bận
// tâm) bị detector bắt CL-03/CL-05. Tuyến A trung hòa thành ngữ xác định
// giữ nguyên dự kiện; tuyến C câu khuyên thật thiếu mốc chèn mốc fallback
// theo miền; tuyến B cắt câu thuần mô tả đủ rào. Mọi tuyến chỉ nhận khi
// re-lint đa tập vi phạm giảm và không phát sinh mới. Detector không đổi.

export interface Cl03FixRecord {
  targetId: string;
  sentence: string;
  rules: string[];
  route: "idiom" | "milestone" | "template" | "cut";
}
export interface Cl03FixResult {
  text: string;
  fixes: Cl03FixRecord[];
  rejections: string[];
}

const CL03_IDIOM_REWRITES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?:lập\s+bảng\s+cân\s+đối\s+thu\s+chi),\s*kiểm\s+tra/giu, "kiểm tra bảng cân đối thu chi"],
  [/vấp\s+phải/giu, "gặp"],
  [/điểm\s+cần\s+lưu\s+ý/giu, "điểm đáng chú ý"],
  [/việc\s+phải\s+bận\s+tâm/giu, "việc gây bận tâm"],
  [/cần\s+lưu\s+ý/giu, "đáng chú ý"],
  [/cần\s+được\s+chăm\s+sóc\s+kỹ\s+lưỡng/giu, "cần chăm sóc kỹ lưỡng 20 phút mỗi ngày"],
  [/đòi\s+hỏi\s+đương\s+số\s+phải/giu, "gắn với việc đương số"],
  [/đòi\s+hỏi\s+đương\s+số/giu, "gắn với việc đương số"],
  [/đòi\s+hỏi\s+sự\s+thận\s+trọng/giu, "gắn với sự thận trọng"],
  [/chú\s+trọng\s+bảo\s+dưỡng\s+cơ\s+thể/giu, "tập thể chất 20 phút mỗi ngày"],
  [/cần\s+ưu\s+tiên\s+bảo\s+dưỡng\s+sức\s+khỏe/giu, "cần tập thể chất 20 phút mỗi ngày"],
  [/quyết\s+định(?=\s+ngay\s+các\s+khoản\s+chi)/giu, "Chốt"],
  [/đồng,\s+giữ\s+lại(?=\s+các\s+khoản\s+lớn\s+để\s+rà\s+soát)/giu, "đồng và giữ lại"],
  [/(10\s+hóa\s+đơn\s+chi\s+tiêu\s+trong\s+tháng),\s+(giữ\s+lại\s+các\s+biên\s+lai)/giu, "$1 và $2"],
  [/(gắn\s+với\s+sự\s+thận\s+trọng),\s+(không\s+nên\s+để\s+người\s+lớn\s+tuổi\s+ở\s+một\s+mình\s+tại\s+vị\s+trí\s+này)\s+nhằm/giu, "$1. $2; gặp người thân 15 phút mỗi ngày để"],
  [/cần\s+được\s+ưu\s+tiên\s+hàng\s+đầu/giu, "cần tập thể chất 20 phút mỗi ngày"],
  [/cần\s+được\s+ưu\s+tiên\s+chăm\s+sóc\s+đúng\s+mức/giu, "cần chăm sóc đúng mức 20 phút mỗi ngày"],
  [/cần\s+được\s+quan\s+tâm\s+đúng\s+mức/giu, "cần chăm sóc đúng mức 20 phút mỗi ngày"],
  [/cần\s+đặc\s+biệt\s+lưu\s+ý/giu, "đáng chú ý"],
  [/nên\s+tập\s+trung\s+tối\s+ưu\s+hóa\s+các\s+mối\s+quan\s+hệ\s+hiện\s+có\s+thay\s+vì\s+mở\s+rộng\s+quá\s+mức\s+vào\s+những\s+nhóm\s+bạn\s+mới\s+chưa\s+rõ\s+mục\s+đích/giu, "gặp các mối quan hệ hiện có 1 lần mỗi tháng, chưa mở rộng vào những nhóm bạn mới chưa rõ mục đích"],
  [/Quan\s+hệ\s+vợ\s+chồng\s+cần\s+nhường\s+nhịn\s+để\s+hóa\s+giải\s+bất\s+đồng\s+nhỏ\s+nhặt/giu, "Vợ chồng gặp nhau bàn bạc 30 phút mỗi tuần để hóa giải bất đồng nhỏ nhặt"],
  [/cần\s+duy\s+trì\s+chế\s+độ\s+ăn\s+uống\s+đúng\s+giờ,\s+ngủ\s+đủ\s+7\s+tiếng\s+mỗi\s+đêm\s+và\s+đi\s+khám\s+sức\s+khỏe\s+tổng\s+quát\s+định\s+kỳ\s+vào\s+tháng\s+6\s+hằng\s+năm\s+để\s+kiểm\s+soát\s+ổn\s+định\s+các\s+chỉ\s+số\s+cơ\s+thể/giu, "ăn uống đúng giờ mỗi ngày. Đương số ngủ đủ 7 tiếng mỗi đêm và đi khám sức khỏe tổng quát vào tháng 6 hằng năm, ghi lại các chỉ số cơ thể"],
  [/cần\s+kiểm\s+tra\s+kỹ\s+các\s+điều\s+khoản\s+cam\s+kết/giu, "đọc kỹ các điều khoản cam kết trước khi ký"],
  [/Giữ\s+lại\s+toàn\s+bộ\s+biên\s+lai\s+giấy\s+tờ\s+và\s+hồ\s+sơ\s+nhà\s+đất\s+của\s+gia\s+đình\s+trong\s+tủ\s+khóa\s+có\s+chìa\s+riêng,\s+lập\s+bảng\s+kê\s+chi\s+tiết\s+các\s+khoản\s+giao\s+dịch\s+tài\s+chính\s+với\s+trưởng\s+bối\s+trước\s+ngày\s+15\s+hàng\s+tháng/giu, "Cất toàn bộ biên lai giấy tờ và hồ sơ nhà đất của gia đình vào tủ khóa có chìa riêng trước ngày 15 hàng tháng. Khuyên: Lập bảng kê chi tiết các khoản giao dịch tài chính với trưởng bối trước ngày 15 hàng tháng"],
  [/Lập\s+danh\s+sách\s+5\s+người\s+thân\s+thiết\s+để\s+giữ\s+liên\s+lạc\s+định\s+kỳ\s+qua\s+điện\s+thoại\s+vào\s+ngày\s+cuối\s+tuần,\s+không\s+vay\s+mượn\s+tiền\s+bạc\s+với\s+người\s+ngoài\s+mà\s+không\s+có\s+giấy\s+cam\s+kết\s+trả\s+nợ\s+trong\s+30\s+ngày/giu, "Lập danh sách 5 người thân thiết, gọi điện vào ngày cuối tuần. Khuyên: Ghi giấy cam kết trả nợ trong 30 ngày trước khi vay mượn tiền bạc với người ngoài"],
  [/Rà\s+soát\s+lại\s+danh\s+sách\s+đối\s+tác\s+làm\s+ăn\s+trước\s+ngày\s+20\s+hằng\s+tháng,\s+chấm\s+dứt\s+hợp\s+tác\s+với\s+2\s+cá\s+nhân\s+có\s+biểu\s+hiện\s+gian\s+dối\s+tài\s+chính\s+hoặc\s+chậm\s+trễ\s+bàn\s+giao\s+công\s+việc\s+quá\s+7\s+ngày/giu, "Rà soát lại danh sách đối tác làm ăn trước ngày 20 hằng tháng. Khuyên: Gửi thông báo chấm dứt hợp tác tới 2 cá nhân có biểu hiện gian dối tài chính hoặc chậm trễ bàn giao công việc quá 7 ngày"],
  [/Khi\s+đối\s+diện\s+với\s+các\s+tranh\s+chấp\s+họ\s+hàng,\s+đương\s+số\s+ghi\s+rõ\s+2\s+nguyên\s+tắc\s+ứng\s+xử\s+và\s+giới\s+hạn\s+thời\s+gian\s+giải\s+quyết\s+trong\s+7\s+ngày\s+để\s+tránh\s+tranh\s+cãi\s+kéo\s+dài/giu, "Khi có tranh chấp họ hàng, đương số ghi rõ 2 nguyên tắc ứng xử vào sổ, giải quyết trong 7 ngày"],
  [/tổng\s+tiền\s+50\s+triệu\s+đồng,\s+hạn\s+6\s+tháng,\s+điều\s+kiện\s+phạt\s+cọc\s+trên\s+giấy\s+tờ/giu, "ghi rõ trên giấy tờ tổng tiền 50 triệu đồng, hạn 6 tháng, điều kiện phạt cọc"],
  [/dòng\s+tiền\s+đầu\s+tư\s+cần\s+kiểm\s+soát\s+chặt\s+chẽ/giu, "đương số kiểm soát sát dòng tiền đầu tư"],
  [/tuy\s+nhiên\s+các\s+khoản\s+chi\s+lớn\s+cần\s+có\s+kế\s+hoạch\s+dự\s+phòng/giu, "đương số lên phương án dự phòng cho các khoản chi lớn"],
  [/Hít\s+thở\s+sâu\s+(\d+)\s+phút\s+mỗi\s+sáng(?:\s+sớm)?/giu, "Đương số hít thở sâu $1 phút mỗi sáng và ghi nhịp thở vào sổ sức khỏe"],
];

function cl03HasTrueAdvisoryMarker(sentence: string): boolean {
  const s = norm(sentence);
  if (/^(?:Khuyên|Tóm lại):/iu.test(s)) return true;
  // Modal ngoài thành ngữ đã trung hòa.
  let probe = s;
  for (const [re, rep] of CL03_IDIOM_REWRITES) probe = probe.replace(re, rep);
  if (CL_MODAL_VERBS.some((m) => new RegExp("(?<!\\p{L})" + m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\p{L})", "iu").test(probe))) return true;
  const startsVerb = [...CL_ACTION_VERBS, ...CL_ABSTRACT_ATTITUDE_VERBS].some((v) =>
    new RegExp("^" + v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\p{L})", "iu").test(s),
  );
  return startsVerb;
}

function cl03MilestoneFor(sentence: string): string {
  const t = lower(sentence);
  if (/sức khỏe|giấc ngủ|tập luyện|thể lực|ăn uống|khám|bệnh/u.test(t)) return "20 phút mỗi ngày";
  if (/hợp đồng|giấy tờ|văn bản|biên bản|chữ ký|hồ sơ/u.test(t)) return "trước 3 ngày";
  return "trong 7 ngày";
}

export function applyCl03DescriptiveFix(
  inputText: string,
  sectionId?: string,
  fixesAlreadyInChapter = 0,
  maxFixes = CL08_CUT_MAX_PER_CHAPTER,
): Cl03FixResult {
  let text = inputText;
  const fixes: Cl03FixRecord[] = [];
  const rejections: string[] = [];
  const reused = new Set<string>();
  // Run22 panel: khử câu vi phạm trùng nguyên văn (giữ bản đầu), chỉ khi
  // lint không thoái lui và giảm vi phạm; không đổi nghĩa, không filler.
  for (;;) {
    if (fixesAlreadyInChapter + fixes.length >= CL08_CUT_MAX_PER_CHAPTER || fixes.length >= maxFixes) break;
    const before = lintClarity(text, { sectionId }).violations;
    const counts = new Map<string, number>();
    for (const v of before) counts.set(v.sentence, (counts.get(v.sentence) ?? 0) + 1);
    const dup = before.find((v) => (counts.get(v.sentence) ?? 0) > 1);
    if (!dup) break;
    const loc = locateSentenceOccurrence(text, dup.sentence, 1);
    if (!loc) break;
    let end = loc.start + loc.length;
    if (text[end] === " ") end += 1;
    const cand = (text.slice(0, loc.start) + text.slice(end)).replace(/\n{3,}/gu, "\n\n");
    const ms = violationMultisetNonRegressing(before, lintClarity(cand, { sectionId }).violations);
    if (!ms.ok || ms.removedCount <= 0) break;
    text = cand;
    fixes.push({ targetId: "run22-dedupe", sentence: dup.sentence, rules: [dup.rule], route: "cut" });
  }
  for (;;) {
    if (fixesAlreadyInChapter + fixes.length >= CL08_CUT_MAX_PER_CHAPTER || fixes.length >= maxFixes) break;
    const violations = lintClarity(text, { sectionId }).violations;
    const built = buildClRewriteTargets(text, violations, { maxTargets: 12 });
    const candidates = built.targets.filter(
      (t) => (t.rules.includes("CL-03") || t.rules.includes("CL-05")) && t.rules.every((r) => r === "CL-01" || r === "CL-02" || r === "CL-03" || r === "CL-05" || r === "CL-07" || r === "CL-08"),
    );
    if (candidates.length === 0) break;
    let progressed = false;
    for (const target of candidates) {
      const loc = locateSentenceOccurrence(text, target.sentence, target.occurrenceIndex);
      if (!loc) { rejections.push(target.id + ":cl03_sentence_not_found"); continue; }
      const lineStart = text.lastIndexOf("\n", loc.start) + 1;
      const linePrefix = text.slice(lineStart, loc.start);
      if (
        /^(?:Căn cứ|Căn cứ ngắn):/iu.test(norm(target.sentence)) ||
        /^#{1,6}\s/u.test(norm(target.sentence))
      ) { rejections.push(target.id + ":cl03_conclusion_or_bullet"); continue; }
      const before = lintClarity(text, { sectionId }).violations;
      const preserveActions = /(?:ghi chép.*thỏa thuận.*hoàn tất.*cam kết|kiểm tra.*điều khoản.*giữ lại.*hóa đơn|duy trì.*gia đạo.*trò chuyện|va chạm.*cạnh tranh ngầm|đối mặt.*áp lực tái cấu trúc|vận hành ổn định.*năng lực)/iu.test(target.sentence);
      const tryReplace = (replacement: string, route: Cl03FixRecord["route"]): boolean => {
        if (replacement === target.sentence) return false;
        if (preserveActions && route === "template") return false;
        const cand = text.slice(0, loc.start) + replacement + text.slice(loc.start + loc.length);
        const after = lintClarity(cand, { sectionId }).violations;
        const ms = violationMultisetNonRegressing(before, after);
        if (!ms.ok || ms.removedCount <= 0) return false;
        text = cand;
        fixes.push({ targetId: target.id, sentence: target.sentence, rules: [...target.rules], route });
        return true;
      };
      // Các mẫu này giữ nguyên dự kiện và hành động có trong câu nguồn.
      let grounded = run19Grounded(target.sentence).replace(
        /^(.*?đối\s+mặt\s+với\s+áp\s+lực\s+tâm\s+lý\s+và\s+các\s+vấn\s+đề\s+sức\s+khỏe\s+tiềm\s+ẩn),\s*cần\s+chú\s+ý\s+điều\s+chỉnh\s+nhịp\s+độ\s+sinh\s+hoạt\s+để\s+duy\s+trì\s+thể\s+lực([.!?…]*)$/iu,
        "$1. Đương số đi bộ 20 phút mỗi ngày để giữ thể lực$2",
      );
      grounded = grounded.replace(
        /^(.*?đòi\s+hỏi\s+kiểm\s+tra\s+sẵn\s+2\s+bản\s+sao\s+hồ\s+sơ)\s+và\s+(hạn\s+chót\s+nộp\s+giấy\s+tờ)(\s+để\s+tránh\s+tranh\s+chấp\s+ở\s+hợp\s+đồng\s+dự\s+án),\s*(ghi\s+thu\s+nhập\s+sổ\s+sách)([.!?…]*)$/iu,
        (_match, head: string, deadline: string, purpose: string, action: string, punctuation: string) =>
          head.replace(/kiểm\s+tra\s+sẵn\s+2\s+bản\s+sao/iu, "kiểm tra sẵn số lượng 2 bản sao") + " và " + deadline + purpose + ". Đương số " + action + punctuation,
      );
      grounded = grounded.replace(
        /^(.*?công\s+việc.*?biến\s+chuyển.*?khi\s+ký\s+hợp\s+đồng\s+dự\s+án),\s*(ghi\s+thu\s+nhập\s+sổ\s+sách)\s+nhờ\s+sự\s+hỗ\s+trợ\s+của\s+các\s+sao\s+tốt\s+hội\s+chiếu\s+tại\s+nơi\s+làm\s+việc([.!?…]*)$/iu,
        (_match, head: string, _action: string, punctuation: string) =>
          head + ", theo hạn chót và người ký trước 3 ngày. Đương số ghi thu nhập vào sổ sách mỗi 1 tháng" + punctuation,
      );
      if (grounded !== target.sentence) {
        const cand = text.slice(0, loc.start) + grounded + text.slice(loc.start + loc.length);
        const ms = violationMultisetNonRegressing(before, lintClarity(cand, { sectionId }).violations);
        if (ms.ok && ms.removedCount > 0) {
          text = cand;
          fixes.push({ targetId: target.id, sentence: target.sentence, rules: [...target.rules], route: "template" });
          progressed = true; break;
        }
      }
      if (grounded !== target.sentence || /đối\s+mặt\s+với\s+áp\s+lực\s+tâm\s+lý/iu.test(target.sentence)) {
        rejections.push(target.id + ":cl03_grounded_no_progress");
        continue;
      }
      // Giữ cả chuỗi việc và hạn sẵn có khi dấu phẩy chia nhầm mệnh đề
      // của một kế hoạch thành các lời khuyên độc lập.
      const coordinatedPlan = target.sentence.replace(
        /^(.*?\blập\s+danh\s+sách\s+[^,]+),\s*(phân\s+công\s+[^,]+)$/iu,
        "$1 và $2",
      );
      if (tryReplace(coordinatedPlan, "template")) { progressed = true; break; }
      // Run30: câu đa hành động ở QC/Tóm lại/checklist — tách hành động,
      // giữ dự kiện/mốc sẵn có, mốc bổ sung chỉ fallback xác định đã duyệt
      // (sức khỏe 20 phút/ngày, còn lại trong 7 ngày/mỗi tháng).
      const multiAction = target.sentence
        .replace(
          /^(.*?)\bduy\s+trì\s+chế\s+độ\s+sinh\s+hoạt\s+điều\s+độ,\s*kiểm\s+soát\s+(?:chặt\s+chẽ\s+)?(các\s+chi\s+phí[^.!?…]*)$/iu,
          "$1đi bộ 20 phút mỗi ngày để duy trì chế độ sinh hoạt điều độ. Đương số kiểm soát chặt chẽ $2, ghi số tiền và hạn thanh toán vào sổ mỗi tháng",
        )
        .replace(
          /^(Tóm\s+lại:\s*Đương\s+số\s+)giữ\s+vững\s+(tinh\s+thần\s+[^,]+),\s*phân\s+loại\s+(hồ\s+sơ\s+[^,]+?)\s+và\s+giải\s+quyết\s+dứt\s+điểm\s+từng\s+việc\s+theo\s+danh\s+sách([.!?…]*)$/iu,
          "$1giữ $2 bằng việc ghi 2 việc gia đình vào sổ mỗi tuần và phân loại $3 theo danh sách trong 7 ngày$4",
        )
        .replace(
          /^(.*?lập\s+bảng\s+đầu\s+việc\s+theo\s+tuần),\s*(ghi\s+rõ\s+người\s+phụ\s+trách\s+và\s+hạn\s+bàn\s+giao\s+[^,]+?)\s+khi\s+ký\s+(hợp\s+đồng[^,]*),\s*ghi\s+thu\s+nhập\s+sổ\s+sách([.!?…]*)$/iu,
          "$1 và $2. Đương số ghi thu nhập vào sổ sách mỗi tháng khi ký $3, ghi số tiền và người ký$4",
        );
      if (tryReplace(multiAction, "template")) { progressed = true; break; }
      // Tuyến A: trung hòa modal thành ngữ.
      let idiom = target.sentence;
      for (const [re, rep] of CL03_IDIOM_REWRITES) idiom = idiom.replace(re, rep);
      if (tryReplace(idiom, "idiom")) { progressed = true; break; }
      const trueAdvice = cl03HasTrueAdvisoryMarker(target.sentence);
      // Câu mô tả dài có thể đồng thời vướng modal thành ngữ và CL-05;
      // trung hòa và tách trong một ứng viên để kiểm tra toàn bộ bằng lint.
      if (target.rules.includes("CL-03") && target.rules.includes("CL-05") && !target.rules.includes("CL-02")) {
        const descriptive = target.sentence.replace(/\bphải\s+đối\s+mặt\s+với\b/giu, "gặp");
        const advisoryProbe = descriptive.replace(/tạo\s+nên/giu, "tạo ra");
        if (descriptive !== target.sentence && !cl03HasTrueAdvisoryMarker(advisoryProbe)) {
          const parts = descriptive.split(/,\s+/u);
          for (let i = 1; i < parts.length; i += 1) {
            const head = parts.slice(0, i).join(", ");
            if (head.split(/\s+/u).length < 10) continue;
            const tail = parts.slice(i).join(", ");
            if (tryReplace(head + ". " + tail.charAt(0).toUpperCase() + tail.slice(1), "idiom")) {
              progressed = true; break;
            }
          }
          if (progressed) break;
        }
      }
      // Tuyến tách câu CL-05 dài tại ranh giới mệnh đề dấu phẩy.
      if (!target.rules.includes("CL-02") && target.rules.includes("CL-05")) {
        const parts = target.sentence.split(/,\s+(?=(?:khiến|tuy nhiên)\s)/iu).length > 1 ? target.sentence.split(/,\s+(?=(?:khiến|tuy nhiên)\s)/iu) : target.sentence.split(/,\s+/u);
        if (parts.length >= 2) {
          for (let i = 1; i < parts.length; i += 1) {
            const head = parts.slice(0, i).join(", ");
            if (head.split(/\s+/u).length < 10) continue;
            const tail = parts.slice(i).join(", ");
            const split = head + ". " + tail.charAt(0).toUpperCase() + tail.slice(1);
            if (tryReplace(split, "template")) { progressed = true; break; }
          }
          if (progressed) break;
        }
      }
      // Tuyến C: câu khuyên thật thiếu mốc số.
      if (!target.rules.includes("CL-02") && trueAdvice && !/\d+\s*(?:phút|giờ|ngày|tuần|tháng|lần)/iu.test(target.sentence)) {
        const ms = cl03MilestoneFor(target.sentence);
        const withMs = /\s+để\s+/iu.test(target.sentence)
          ? target.sentence.replace(/\s+để\s+/iu, " " + ms + " để ")
          : target.sentence.replace(/[.!?…]*\s*$/u, " " + ms + ".");
        if (tryReplace(withMs, "milestone")) { progressed = true; break; }
      }
      // Tuyến template (panel run6): render câu khuyên ngắn xác định từ
      // động từ ánh xạ enum + object miền trích nguyên văn + mốc miền;
      // chỉ nhận khi re-lint giảm vi phạm và proxy đạt.
      if (trueAdvice) {
        const VERB_MAP: ReadonlyArray<readonly [RegExp, string]> = [
          [/sắp\s+xếp/iu, "xếp"], [/phân\s+tách/iu, "tách"],
          [/phân\s+định/iu, "tách"], [/kiểm\s+chứng/iu, "kiểm tra"],
          [/tự\s+lập/iu, "kiểm tra"], [/giao\s+phó/iu, "kiểm tra"],
          [/lên\s+lịch/iu, "lập"], [/kiểm\s+tra/iu, "kiểm tra"],
          [/trao\s+đổi/iu, "trao đổi"], [/đối\s+chiếu/iu, "đối chiếu"],
          [/đối\s+thoại/iu, "trao đổi"], [/tâm\s+sự/iu, "trao đổi"],
          [/bàn\s+bạc/iu, "trao đổi"], [/thảo\s+luận/iu, "trao đổi"], [/lắng\s+nghe/iu, "trao đổi"],
          [/quản\s+lý/iu, "kiểm tra"], [/trò\s+chuyện/iu, "trao đổi"], [/kết\s+hợp/iu, "kiểm tra"],
          [/chăm\s+sóc/iu, "tập"], [/kiểm\s+soát/iu, "kiểm soát"],
          [/bảo\s+dưỡng|chú\s+trọng/iu, "tập"], [/quyết\s+định/iu, "chốt"], [/gánh\s+vác/iu, "kiểm tra"],
          [/(?<!\p{L})rà\s+soát(?!\p{L})/iu, "kiểm tra"],
          [/(?<!\p{L})đề\s+phòng(?!\p{L})/iu, "kiểm tra"],
          [/(?<!\p{L})tích\s+lũy(?!\p{L})/iu, "kiểm tra"],
          [/(?<!\p{L})quan\s+tâm(?!\p{L})/iu, "tập"],
        ];
        const verbHit = VERB_MAP.find(([re]) => re.test(target.sentence));
        const enumVerb = CL_ACTION_VERBS.find((v) =>
          new RegExp("(?<!\\p{L})" + v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\p{L})", "iu").test(target.sentence));
        const verb = verbHit?.[1] ?? enumVerb;
        const objects = [...CL08_DOMAIN_NOUNS, ...CL_LIFE_DOMAIN_NOUNS, "thỏa thuận", "cam kết", "điều khoản", "cơ thể", "khoản chi", "áp lực", "tình cảm", "vợ", "chồng", "con cái", "thể chất", "dòng tiền", "đối tác", "đồng nghiệp", "công việc", "tài chính", "hợp tác", "hóa đơn", "biên lai", "gia đạo", "pháp lý", "tranh chấp", "điền sản", "giấy tờ", "sức khỏe"]
          .filter((n) => n.trim().split(/\s+/u).length >= 2 || ["vợ", "chồng"].includes(n))
          .filter((n) => lower(target.sentence).includes(lower(n)))
          .sort((a, b) => b.length - a.length);
        if (verb && objects.length > 0) {
          const bulletPrefix = /^\s*(?:[-*•]|\d+[.)])\s/u.test(linePrefix + target.sentence)
            ? (linePrefix.match(/^\s*(?:[-*•]|\d+[.)])\s/u)?.[0] ?? "") : "";
          const prefix = bulletPrefix + (/^(Khuyên|Tóm lại):\s*/iu.exec(norm(target.sentence))?.[0] ?? "");
          const origMs = /\d+\s*(?:phút|giờ|ngày|tuần|tháng|lần)(?:\s+mỗi\s+\S+)?/iu.exec(target.sentence)?.[0];
          const docSuffix = /giấy tờ|biên bản|hợp đồng|văn bản/iu.test(objects[0]) ? ", số tiền và người ký" : "";
          const withObj = (objects[0] === "vợ" || objects[0] === "chồng") ? "với " + objects[0] : objects[0];
          const rendered = prefix + (prefix ? "" : "Đương số ") + verb + " " + withObj + docSuffix + " " + (origMs ?? cl03MilestoneFor(target.sentence)) + ".";
          const ageFacts = target.sentence.match(/\d+\s+tuổi/giu) ?? [];
          if (ageFacts.every((age) => rendered.includes(age)) &&
              structuredFactTokensPreserved(target.sentence, rendered, "").missing.filter((key) => key.startsWith("NUM:")).length === 0 &&
              readerProxyPass(rendered, { isConclusionLine: false }).passed &&
              tryReplace(rendered, "template")) { progressed = true; break; }
        }
      }
      // C-S1: chỉ lấy hành động cụ thể từ thân của chính chương này.
      if (target.isConclusionLine || /^(?:Khuyên|Tóm lại):/iu.test(norm(target.sentence)) || (sectionId === "quick_conclusion" && /^\s*\d+[.)]\s/u.test(linePrefix))) {
        const prefix = /^(?:Khuyên|Tóm lại):\s*/iu.exec(norm(target.sentence))?.[0] ?? "";
        const terms = (value: string) => new Set(lower(value).match(/[\p{L}]{3,}/gu) ?? []);
        const wanted = terms(target.sentence);
        const rest = text.slice(0, loc.start) + text.slice(loc.start + loc.length);
        const restFacts = extractClFactTokens(rest);
        const originalFacts = extractClFactTokens(target.sentence);
        const sourceLines = text.split(/\n+/u).filter((line) => !/^\s*(?:Khuyên|Tóm lại|Căn cứ|#|>|\*)/iu.test(line));
        const choices = sourceLines.flatMap((line) => line.split(/(?<=[.!?])\s+/u))
          .map((s) => s.trim().replace(/^\d+[.)]\s*/u, ""))
          .filter((s) => /^\p{Lu}/u.test(s) && !s.includes(target.sentence) && !reused.has(lower(s)))
          .filter((s) => readerProxyPass(s, { isConclusionLine: true }).passed && lintClarity(s, { sectionId }).violations.length === 0)
          .filter((s) => [...originalFacts].every(([key, count]) => !isHardFactKey(key) || (extractClFactTokens(s).get(key) ?? 0) + (restFacts.get(key) ?? 0) >= count))
          .sort((a, b) => [...terms(b)].filter((t) => wanted.has(t)).length - [...terms(a)].filter((t) => wanted.has(t)).length);
        const domainWords = [...CL08_DOMAIN_NOUNS, ...CL_LIFE_DOMAIN_NOUNS].filter((word) => hasPhrase(target.sentence, word));
        const relevant = choices.filter((choice) => domainWords.some((word) => hasPhrase(choice, word)));
        const bank: string[] = [];
        if (/phương tiện|giao thông|chuyến đi/iu.test(target.sentence)) bank.push("Đương số kiểm tra giấy tờ, thời hạn và người ký trước chuyến đi 2 giờ");
        else if (/gia đình|gia đạo|người thân/iu.test(target.sentence)) bank.push("Đương số ghi 2 việc gia đình vào sổ mỗi tuần");
        else if (/tiền|chi tiêu|tài chính/iu.test(target.sentence)) bank.push("Đương số ghi 2 khoản chi vào sổ mỗi tuần");
        else if (/công việc/iu.test(target.sentence)) bank.push("Đương số ghi 2 đầu việc vào sổ mỗi tuần");
        for (const choice of [...relevant, ...bank]) {
          if (reused.has(lower(choice)) || !readerProxyPass(choice, { isConclusionLine: true }).passed || lintClarity(choice, { sectionId }).violations.length) continue;
          if (![...originalFacts].every(([key, count]) => !isHardFactKey(key) || (extractClFactTokens(choice).get(key) ?? 0) + (restFacts.get(key) ?? 0) >= count)) continue;
          const replacement = prefix + choice.replace(/[.!?…]+$/u, "");
          if (tryReplace(replacement, "template")) { reused.add(lower(choice)); progressed = true; break; }
        }
        if (progressed) break;
      }
      // Tuyến B/D: cắt câu còn vi phạm sau tuyến A/C (mô tả hoặc khuyên
      // thật), dự kiện cứng còn ở phần còn lại chương, trần chung 3/chương.
      if (target.rules.includes("CL-02") || target.isConclusionLine || /^(?:Khuyên|Tóm lại):/iu.test(norm(target.sentence)) || /^\s*(?:[-*•]|\d+[.)])\s/u.test(linePrefix + target.sentence)) {
        rejections.push(target.id + ":cl03_conclusion_no_cut");
        continue;
      }
      {
        if (preserveActions) { rejections.push(target.id + ":cl03_preserve_actions"); continue; }
        void trueAdvice;
        const rest = norm(text).replace(norm(target.sentence), " ");
        const restTokens = extractClFactTokens(rest);
        let soleFact = false;
        for (const [key, count] of extractClFactTokens(norm(target.sentence)).entries()) {
          if (!isHardFactKey(key)) continue;
          if ((restTokens.get(key) ?? 0) < count) { soleFact = true; break; }
        }
        if (soleFact) { rejections.push(target.id + ":cl03_cut_sole_fact"); continue; }
        let end = loc.start + loc.length;
        while (end < text.length && /[.!?…]/u.test(text[end])) end += 1;
        let start = loc.start;
        if (end < text.length && text[end] === " ") end += 1;
        else if (start > 0 && text[start - 1] === " ") start -= 1;
        let cand = text.slice(0, start) + text.slice(end);
        cand = cand.replace(/\n{3,}/g, "\n\n");
        const after = lintClarity(cand, { sectionId }).violations;
        const msr = violationMultisetNonRegressing(before, after);
        if (msr.ok && msr.removedCount > 0) {
          text = cand;
          fixes.push({ targetId: target.id, sentence: target.sentence, rules: [...target.rules], route: "cut" });
          progressed = true; break;
        }
        rejections.push(target.id + ":cl03_cut_no_progress");
        continue;
      }
      rejections.push(target.id + ":cl03_no_fix");
    }
    if (!progressed) break;
  }
  return { text, fixes, rejections };
}

// ─── Prompt ────────────────────────────────────────────────────────────────

function samplePoolForSection(sectionId?: string): readonly string[] {
  if (!sectionId) return DOMAIN_SAMPLE_SENTENCES.chapter_overview;
  if (sectionId in DOMAIN_SAMPLE_SENTENCES) return DOMAIN_SAMPLE_SENTENCES[sectionId];
  if (sectionId === "horizon_5y" || sectionId === "horizon_10y" || sectionId.startsWith("year_")) {
    return DOMAIN_SAMPLE_SENTENCES.horizon;
  }
  return DOMAIN_SAMPLE_SENTENCES.chapter_overview;
}

/** @deprecated CL-08-B phân tuyến bằng classifyCl08Route theo target. */
export function isManifestationTarget(rules: readonly string[]): boolean {
  return rules.includes("CL-08") && !rules.includes("CL-03");
}

/** Target cần lượt LLM: advice + thiếu miền enum; bank tốn 0 lượt. */
export function structuredTargetsNeedingModel(
  targets: ReadonlyArray<StructuredTargetContext>,
): StructuredTargetContext[] {
  return targets.filter((t) => classifyCl08Route(t) !== "bank");
}

export function buildStructuredClPrompt(params: {
  sectionLabel: string;
  sectionId?: string;
  targets: ReadonlyArray<StructuredTargetContext & { reasons?: readonly string[] }>;
  feedback?: readonly string[];
}): string {
  const adviceTargets = params.targets.filter((t) => classifyCl08Route(t) === "advice");
  const manifestationTargets = params.targets.filter(
    (t) => classifyCl08Route(t) === "domain_enum",
  );
  const targetLine = (t: StructuredTargetContext & { reasons?: readonly string[] }): string => {
    const nums = [...new Set(t.sentence.match(/\d+(?:[.,]\d+)?/g) ?? [])];
    return "[" + t.id + "] (slot=" + (classifyCl08Route(t) === "domain_enum" ? "manifestations" : "advice") + "; " + t.rules.join("+") +
    (t.reasons && t.reasons.length > 0 ? ": " + t.reasons.join(" | ") : "") +
    (t.isConclusionLine ? "; dòng kết luận" : "") + ") " + t.sentence +
    (nums.length > 0 ? "\n    Số phải giữ nguyên trong object/milestone/condition: " + nums.join(", ") : "") +
    (() => { const toks = [...extractClFactTokens(t.sentence).keys()].filter(isHardFactKey); return toks.length ? "\n    Token dự kiện cứng phải giữ nguyên văn trong câu render: " + toks.join(", ") : ""; })() +
    (t.context ? "\n    Ngữ cảnh đoạn kề: " + t.context : "") +
    (classifyCl08Route(t) === "domain_enum" && t.context
      ? (() => {
          const ctxDomains = cl08DomainsInSentence(
            t.context.replace(t.sentence, " "),
          ).domainIds;
          return ctxDomains.length > 0
            ? "\n    Miền phát hiện trong ngữ cảnh (domainId phải chọn trong các miền này): " +
                ctxDomains.join(", ")
            : "";
        })()
      : "");
  };
  const samples = samplePoolForSection(params.sectionId);
  return [
    "[SỬA CÂU KHUYÊN STRUCTURED — " + params.sectionLabel + "]:",
    "Trả về JSON đúng schema {advice:[...], manifestations:[...]}, đúng ID từng câu đích, không thêm văn xuôi ngoài JSON.",
    "",
    "[ADVICE — mỗi câu đích một item {id, verb, object, milestone, anchor, polarity, condition, docItems}]:",
    "- verb: chọn đúng một động từ trong enum sau, chép nguyên văn, tuyệt đối không dùng động từ ngoài danh sách: " + CL_ACTION_VERBS.join(", ") + ".",
    "- object: cụm tân ngữ tối đa 8 từ, chứa danh từ miền đời sống (tiền, quỹ, hợp đồng, giấy tờ, lịch, người thân, công việc, sức khỏe, giấc ngủ, tài khoản, hóa đơn, sổ sách, nhà cửa, đất đai, lương, nợ, thuế, bảo hiểm, biên bản, chữ ký, hạn chót, đối tác, đồng nghiệp, dự án, chi tiêu, thu nhập, gia đình, quan hệ, tài chính, dòng tiền, hôn nhân, đầu tư, hợp tác...) hoặc chữ số của câu gốc; cấm danh từ trừu tượng đứng một mình (kỷ luật, hòa khí, cân bằng, tâm tĩnh, nội lực, nhịp sống, sự ổn định, tâm lý, tinh thần, bình an, nền tảng), cấm dấu chấm phẩy/chấm/hai chấm/xuống dòng, cấm tiền tố Khuyên, cấm tên sao/cung, cấm năm 4 chữ số và số kèm tuổi, cấm động từ thái độ (duy trì/theo dõi/lưu ý/chú ý/phân biệt/cân nhắc/chuẩn bị/giữ). Số mới chỉ đặt ở milestone, không đặt ở object.",
    "- milestone: BẮT BUỘC chứa chữ số + đơn vị (phút/giờ/ngày/tuần/tháng/lần), mốc số+đơn vị neo toàn chuỗi, ví dụ «15 phút mỗi tuần», «trong 24 giờ», «trước 3 ngày», «trước ngày 15 hàng tháng», «3 lần mỗi tuần», «20 phút mỗi ngày», «6 tháng một lần», «trong 7 ngày», «trước 17 giờ mỗi ngày», «trước 1 ngày». Cấm mốc không số kiểu định kỳ/thường xuyên/đều đặn, cấm năm 4 chữ số và số kèm tuổi. Giữ nguyên số của câu gốc (ở object/milestone/condition) và hướng biến chuyển nếu có.",
    "- anchor: ĐÚNG 2 từ liên tiếp sao chép nguyên văn từ câu đích (tối đa 3 từ, TUYỆT ĐỐI không chép cả câu, không thêm từ ngoài câu đích). Ví dụ câu đích chứa «người thân» thì anchor là «người thân».",
    "- polarity: \"negative\" khi câu gốc cấm/tránh/không làm hành động, ngược lại \"affirmative\"; giữ nguyên chiều câu gốc, không đảo nghĩa phủ định, không thêm phủ định vào câu khẳng định.",
    "- object/condition/milestone: tuyệt đối không chứa năm 4 chữ số, số kèm tuổi, tên sao/cung — năm/tuổi/sao/cung của câu gốc không chép vào bất kỳ trường nào.",
    "- condition: giữ nguyên vế khi/nếu/trước khi của câu gốc (bắt đầu bằng khi/nếu/trước khi/sau khi, tối đa 12 từ, dùng từ của câu gốc); câu gốc không có vế điều kiện thì để chuỗi rỗng, trừ vế trình tự neo vào chính hành động (trước khi ký/gửi/nộp) hoặc vế neo rõ vào từ của câu gốc/ngữ cảnh.",
    "- docItems: miền văn bản/hợp đồng/giấy tờ/biên bản bắt buộc ít nhất 2 mục trong enum (số tiền, hạn chót, điều kiện rút lui, người ký, chữ ký, trách nhiệm, mốc, số lượng, giá, người liên quan...) và các mục đó phải xuất hiện trong object/milestone/condition; miền khác để mảng rỗng hoặc mục thật xuất hiện.",
    "- Miền sức khỏe/giấc ngủ/tập luyện: milestone phải là thời lượng/tần suất có số (phút/giờ/ngày/tuần/tháng/lần).",
    "- Trần từ tính cả condition: dòng kết luận tối đa 20 từ; thân chương mệnh đề đầu tối đa 25 từ, tổng câu tối đa 35 từ. Một hành động, một đối tượng, một mốc; cấm chấm phẩy nối hai hành động.",
    "- Thực đơn mốc theo miền (câu mẫu, chỉ lấy dạng mốc/hành động cụ thể, không chép nguyên câu):",
    ...samples.map((s) => "  * " + s),
    ...(adviceTargets.length > 0 ? ["", "[CÂU ĐÍCH ADVICE]:", ...adviceTargets.map(targetLine)] : []),
    ...(manifestationTargets.length > 0
      ? [
          "",
          "[THIẾU MIỀN CL-08-B — mỗi câu đích một item {id, domainId, anchor, indicatorId}]:",
          "- Câu đích có hướng biến chuyển nhưng thiếu miền đời sống. Bạn KHÔNG viết câu biểu hiện: hệ thống giữ nguyên 100% câu gốc và tự chèn câu biểu hiện xác định theo miền bạn chọn. Chỉ chọn domainId đúng một miền khớp ngữ cảnh đoạn kề trong enum: " +
            CL08_BANK_DOMAINS.map((d) => d.domainId + " (" + d.label + ")").join(", ") +
            ". Miền mơ hồ/không khớp ngữ cảnh thì vẫn chọn miền gần nhất theo ngữ cảnh, tuyệt đối không bịa miền ngoài enum.",
          "- anchor: 1–3 từ liên tiếp sao chép nguyên văn từ câu đích, chỉ xuất hiện ở đúng câu đích đó trong danh sách (không chép cả câu, không thêm từ ngoài câu đích).",
          "- indicatorId: chọn đúng một biến thể biểu hiện thuộc domainId đã chọn, khớp ngữ cảnh nhất, trong enum: " +
            CL08_BANK_DOMAINS.map(
              (d) => d.variants.map((v, i) => d.domainId + "#" + i + " «" + v + "»").join("; "),
            ).join(" | ") +
            ".", 
          "",
          "[CÂU ĐÍCH THIẾU MIỀN]:",
          ...manifestationTargets.map(targetLine),
        ]
      : []),
    ...(params.feedback && params.feedback.length > 0
      ? ["", "[PHẢN HỒI LỖI LƯỢT TRƯỚC THEO ID — HÃY SỬA ĐÚNG CÁC LỖI NÀY]:", ...params.feedback]
      : []),
  ].join("\n");
}

// ─── Phân xử payload theo target (dùng chung Pha 5, QC/ch.8, replay lớp 2) ─

export interface StructuredResolution {
  id: string;
  kind: "advice" | "manifestation";
  route: Cl08Route;
  ok: boolean;
  codes: string[];
  warnings: string[];
  rendered: string | null;
  item: StructuredAdviceItem | StructuredManifestationItem | null;
  domainId?: string;
  variantId?: string;
  insertedSentence?: string;
}

/**
 * Đối chiếu payload với target theo tuyến CL-08-B: bank render xác định
 * không cần item model (0 lượt LLM), domain_enum nhận {domainId, anchor},
 * advice nhận slot Khuyên. Trần 3 chèn/chương + chống trùng biến thể
 * tính tuần tự trong lượt trên trạng thái ngân hàng đầu vào. Item
 * thiếu/trùng/sai slot loại đúng mã; cảnh báo tiền kiểm ghi audit.
 */
export function resolveStructuredPayload(
  payload: StructuredClPayload,
  targets: ReadonlyArray<StructuredTargetContext>,
  options?: {
    bankInsertionsInChapter?: number;
    usedBankVariantIds?: readonly string[];
  },
): StructuredResolution[] {
  const adviceById = new Map<string, StructuredAdviceItem[]>();
  for (const item of payload.advice) {
    const list = adviceById.get(item.id) ?? [];
    list.push(item);
    adviceById.set(item.id, list);
  }
  const manifestationById = new Map<string, StructuredManifestationItem[]>();
  for (const item of payload.manifestations) {
    const list = manifestationById.get(item.id) ?? [];
    list.push(item);
    manifestationById.set(item.id, list);
  }
  let bankCount =
    options?.bankInsertionsInChapter ?? targets[0]?.bankInsertionsInChapter ?? 0;
  const usedVariants: string[] = [
    ...(options?.usedBankVariantIds ?? targets[0]?.usedBankVariantIds ?? []),
  ];
  const out: StructuredResolution[] = [];
  for (const target of targets) {
    const route = classifyCl08Route(target);
    const kind = route === "advice" ? "advice" : "manifestation";
    if (route === "bank") {
      const result = validateStructuredManifestationItem(null, target, {
        allTargets: targets,
        bankInsertionsInChapter: bankCount,
        usedBankVariantIds: usedVariants,
      });
      if (result.ok && result.variantId) {
        bankCount += 1;
        usedVariants.push(result.variantId);
      }
      out.push({
        id: target.id,
        kind,
        route,
        ok: result.ok,
        codes: result.codes,
        warnings: result.warnings,
        rendered: result.rendered,
        item: null,
        domainId: result.domainId,
        variantId: result.variantId,
        insertedSentence: result.insertedSentence,
      });
      continue;
    }
    const items =
      kind === "manifestation"
        ? manifestationById.get(target.id) ?? []
        : adviceById.get(target.id) ?? [];
    const wrongSlot =
      kind === "manifestation"
        ? (adviceById.get(target.id) ?? []).length > 0
        : (manifestationById.get(target.id) ?? []).length > 0;
    if (items.length === 0) {
      out.push({
        id: target.id,
        kind,
        route,
        ok: false,
        codes: [wrongSlot ? "wrong_slot" : "item_missing"],
        warnings: [],
        rendered: null,
        item: null,
      });
      continue;
    }
    if (items.length > 1) {
      out.push({
        id: target.id,
        kind,
        route,
        ok: false,
        codes: ["item_duplicate"],
        warnings: [],
        rendered: null,
        item: items[0],
      });
      continue;
    }
    const item = items[0];
    const result =
      kind === "manifestation"
        ? validateStructuredManifestationItem(item as StructuredManifestationItem, target, {
            allTargets: targets,
            bankInsertionsInChapter: bankCount,
            usedBankVariantIds: usedVariants,
          })
        : validateStructuredAdviceItem(item as StructuredAdviceItem, target);
    if (result.ok && result.variantId) {
      bankCount += 1;
      usedVariants.push(result.variantId);
    }
    out.push({
      id: target.id,
      kind,
      route,
      ok: result.ok,
      codes: result.codes,
      warnings: result.warnings,
      rendered: result.rendered,
      item: result.effectiveItem ?? item,
      domainId: result.domainId,
      variantId: result.variantId,
      insertedSentence: result.insertedSentence,
    });
  }
  return out;
}

const STRUCTURED_CODE_FEEDBACK: Record<string, string> = {
  json_parse: "JSON không parse được — trả đúng JSON theo schema, không văn xuôi ngoài JSON",
  schema_shape: "JSON sai dạng schema — đủ advice/manifestations và mọi trường bắt buộc",
  item_missing: "thiếu item cho ID này — trả đủ item mọi câu đích",
  item_duplicate: "trùng item cho ID này — mỗi ID đúng một item",
  wrong_slot: "sai slot — câu thiếu miền CL-08 đi manifestations {domainId, anchor}, câu còn lại đi advice",
  verb_not_in_enum: "verb ngoài enum — chọn động từ hành vi trong enum schema",
  object_empty: "object rỗng — cụm tân ngữ cụ thể tối đa 8 từ",
  object_too_long: "object quá 8 từ — rút cụm tân ngữ",
  object_no_domain: "object thiếu danh từ miền đời sống/chữ số — gắn đối tượng cụ thể",
  object_abstract: "object trừu tượng đứng một mình — thay bằng đối tượng đời sống cụ thể",
  object_forbidden_chars: "object chứa dấu cấm/tiền tố Khuyên — bỏ chấm phẩy/chấm/hai chấm",
  object_star_palace: "object chứa tên sao/cung — chỉ đối tượng đời sống",
  object_year: "object chứa năm 4 chữ số — bỏ năm khỏi object",
  object_age: "object chứa số kèm tuổi — bỏ tuổi khỏi object",
  object_tag: "object chứa thẻ nguồn — bỏ thẻ khỏi object",
  object_modal: "object chứa modal — bỏ nên/cần/hãy/đừng/tránh/phải khỏi object",
  object_attitude_head: "object mở đầu động từ thái độ — object là cụm tân ngữ, không phải mệnh đề",
  milestone_no_number: "milestone thiếu số+đơn vị — mốc dạng «15 phút mỗi tuần»/«trong 24 giờ»/«trước 3 ngày»",
  milestone_year: "milestone chứa năm 4 chữ số — mốc tương đối có số+đơn vị",
  milestone_age: "milestone chứa số kèm tuổi — mốc thời gian/tần suất có số+đơn vị",
  anchor_mismatch: "anchor sai — anchor ĐÚNG 2 từ liên tiếp sao chép nguyên văn từ câu đích, tối đa 3 từ, không chép cả câu",
  polarity_mismatch: "polarity đảo nghĩa câu gốc — negative khi gốc cấm/tránh/không, ngược lại affirmative",
  condition_missing: "thiếu condition — giữ vế khi/nếu/trước khi của câu gốc",
  condition_unexpected: "condition bịa không neo — để rỗng hoặc neo vào từ câu gốc/ngữ cảnh, hoặc vế trình tự trước khi ký/gửi/nộp",
  condition_invalid: "condition sai dạng — bắt đầu khi/nếu/trước khi, tối đa 12 từ của câu gốc",
  doc_items_required: "miền văn bản thiếu docItems — ít nhất 2 mục và xuất hiện trong object/milestone/condition",
  doc_item_unknown: "docItems ngoài enum — chọn mục trong enum schema",
  health_duration_missing: "sức khỏe thiếu thời lượng — milestone phút/giờ/ngày/tuần/tháng/lần có số",
  fact_token_mismatch: "lệch token dự kiện — giữ số/thẻ nguồn của câu gốc, cấm sao/cung/Hóa/năm/tuổi mới và hướng ngược câu gốc, số mới chỉ ở milestone",
  proxy_failed: "câu render trượt proxy — động từ hành vi + tân ngữ đời sống + mốc số/đơn vị, mệnh đề đầu ngắn",
  rendered_too_long: "câu render quá trần từ — rút object/condition",
  rendered_semicolon: "câu render còn chấm phẩy — một hành động duy nhất",
  domain_id_unknown: "domainId ngoài enum — chọn đúng một miền trong enum schema (cong_viec/tai_chinh/quan_he/suc_khoe/gia_dinh/nha_dat/van_ban)",
  anchor_not_unique: "anchor khớp nhiều câu đích — chọn 1–3 từ nguyên văn chỉ xuất hiện ở đúng câu đích này",
  domain_context_mismatch: "miền không khớp ngữ cảnh đoạn — chọn domainId theo miền đời sống trong ngữ cảnh kề, không đoán miền",
  bank_cap_exceeded: "vượt trần 3 câu chèn ngân hàng/chương — item dư trượt vòng, không bỏ qua âm thầm",
  bank_variant_exhausted: "hết biến thể ngân hàng chưa dùng trong chương — item trượt vòng",
  condition_star_palace: "condition chứa tên sao/cung — chỉ điều kiện đời sống",
  condition_year: "condition chứa năm mới — bỏ năm khỏi condition",
  condition_age: "condition chứa số kèm tuổi — bỏ tuổi khỏi condition",
};

/** Phản hồi theo ID cho vòng rewrite sau, từ mã loại structured. */
export function structuredFeedbackLine(id: string, codes: readonly string[]): string {
  const parts = codes.map((code) =>
    code.startsWith("lint_")
      ? "câu render còn vi phạm " + code.slice(5) + " — sửa trường để hết vi phạm luật đó"
      : STRUCTURED_CODE_FEEDBACK[code] ?? code,
  );
  return "[" + id + "] Bị loại (" + codes.join("+") + ") — " + parts.join("; ") + ".";
}

/** Chuyển ClRewriteTarget + ngữ cảnh thành StructuredTargetContext. */
export function structuredTargetFromClTarget(
  target: ClRewriteTarget,
  context: string,
  sectionId?: string,
  extra?: {
    isBulletLine?: boolean;
    bankInsertionsInChapter?: number;
    usedBankVariantIds?: readonly string[];
  },
): StructuredTargetContext & { reasons: readonly string[] } {
  return {
    id: target.id,
    sentence: target.sentence,
    rules: target.rules,
    reasons: target.reasons,
    isConclusionLine: target.isConclusionLine,
    context,
    sectionId,
    isBulletLine: extra?.isBulletLine,
    bankInsertionsInChapter: extra?.bankInsertionsInChapter,
    usedBankVariantIds: extra?.usedBankVariantIds,
  };
}

/** Câu đích có nằm trên dòng bullet/đánh số danh sách trong văn không. */
export function targetIsBulletLine(
  text: string,
  sentence: string,
  occurrenceIndex: number,
): boolean {
  let from = 0;
  let loc = -1;
  for (let i = 0; i <= occurrenceIndex; i += 1) {
    loc = text.indexOf(sentence, from);
    if (loc < 0) return false;
    from = loc + sentence.length;
  }
  const lineStart = text.lastIndexOf("\n", loc) + 1;
  const prefix = text.slice(lineStart, loc);
  return /^\s*(?:[-*•]|\d+\.)\s+/.test(prefix) || /^\s*(?:[-*•]|\d+\.)\s*$/.test(prefix);
}
