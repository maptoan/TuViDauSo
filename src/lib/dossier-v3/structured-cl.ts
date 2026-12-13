// Structured-output slot Khuyên Gói C (đăng ký bổ sung C-3 mục 1, khóa
// 13/12/2026). Model chỉ điền trường theo schema enum; render xác định một
// khuôn động từ đứng đầu; câu render vẫn qua nguyên pipeline nhận hiện hành
// (readerProxyPass, bảo toàn token dự kiện, diff whitelist, đa tập vi phạm,
// lint toàn văn là cổng governing duy nhất — kiểm trường ở đây chỉ tiền
// kiểm để phản hồi theo ID vòng sau). Parse/schema/validate lỗi tính vào
// vòng rewrite, không fallback văn bản tự do.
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
  CL08_DOMAIN_NOUNS,
  CL08_MANIFESTATION_MARKERS,
  CL08_MANIFESTATION_VERBS,
} from "./cl-dictionaries.ts";
import {
  DOMAIN_SAMPLE_SENTENCES,
  extractClFactTokens,
  type ClRewriteTarget,
} from "./cl-repair.ts";
import { STAR_PALACE_TOKENS_VI } from "./measure-spec.ts";
import {
  lintClarity,
  readerProxyPass,
} from "../../../server/knowledge-base/clarity-gate.ts";

/** Temperature thấp cho lượt structured (đăng ký mục 1.4). */
export const STRUCTURED_CL_TEMPERATURE = 0.2;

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

export interface StructuredManifestationItem {
  id: string;
  manifestation: string;
  anchor: string;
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
  /** Ngữ cảnh đoạn kề (anchor được trích từ câu gốc hoặc ngữ cảnh này). */
  context?: string;
  sectionId?: string;
}

export interface StructuredValidationResult {
  ok: boolean;
  /** Mã loại ổn định để phản hồi vòng sau + offline lớp 1 đối chiếu. */
  codes: string[];
  rendered: string | null;
}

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
            manifestation: { type: "STRING" },
            anchor: { type: "STRING" },
          },
          required: ["id", "manifestation", "anchor"],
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
      typeof item.manifestation !== "string" ||
      typeof item.anchor !== "string"
    ) {
      return { ok: false, code: "schema_shape", message: "manifestation item thiếu/sai kiểu trường" };
    }
    manifestations.push({ id: item.id, manifestation: item.manifestation, anchor: item.anchor });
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

/** Miền văn bản/hợp đồng: xét cả câu gốc lẫn bản render (đăng ký mục 1.2). */
export function isDocAdviceText(original: string, rendered: string, verb: string): boolean {
  const union = original + " " + rendered;
  if (hasPhrase(union, "biên bản")) return true;
  const verbHit = DOC_VERBS.some((v) => v === verb || hasPhrase(union, v));
  return verbHit && DOC_NOUNS.some((n) => hasPhrase(union, n));
}

const HEALTH_KEYS: readonly string[] = [
  "sức khỏe", "giấc ngủ", "ngủ", "tập", "thói quen", "ăn uống",
];

/** Miền sức khỏe/thói quen như clarity-gate CL-03. */
export function isHealthAdviceText(original: string, rendered: string): boolean {
  const union = original + " " + rendered;
  return HEALTH_KEYS.some((k) => hasPhrase(union, k));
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
 * Bảo toàn token dự kiện của slot Khuyên structured: số gốc, hướng biến
 * chuyển và thẻ nguồn không được mất; số mới chỉ được xuất hiện trong
 * milestone (mốc khuyến nghị của hệ thống, ghi audit — đăng ký mục 1.2);
 * sao/cung/Hóa không được thêm mới. Token sao/cung của câu gốc được miễn
 * trừ phía mất vì object cấm token sao/cung (đăng ký mục 1.2) và dữ kiện
 * sao/cung nằm ở dòng Căn cứ của chương, không nằm trong slot hành động.
 */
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
    if (key.startsWith("STAR_PALACE:") || key.startsWith("HUA:")) continue;
    if ((after.get(key) ?? 0) < count) missing.push(key);
  }
  for (const [key, count] of after.entries()) {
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
 * Render manifestation CL-08: giữ nguyên 100% câu gốc, chèn câu biểu hiện
 * declarative ngay sau (đăng ký mục 1.2/1.3).
 */
export function renderStructuredManifestation(
  item: StructuredManifestationItem,
  target: StructuredTargetContext,
): string {
  const orig = norm(target.sentence);
  const origWithPeriod = /[.!?…]$/u.test(orig) ? orig : orig + ".";
  const manifestation = capitalizeFirst(norm(item.manifestation).replace(/[.!?…]+$/u, ""));
  return origWithPeriod + " Biểu hiện dễ thấy là " + manifestation.charAt(0).toLowerCase() + manifestation.slice(1) + ".";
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
  const verb = norm(item.verb).toLowerCase();
  const object = norm(item.object);
  const milestone = norm(item.milestone);
  const condition = norm(item.condition);

  if (!CL_ACTION_VERBS.some((v) => v.normalize("NFC").toLowerCase() === verb)) {
    codes.push("verb_not_in_enum");
  }

  // object: ≤8 từ, danh từ miền đời sống hoặc chữ số, không trừu tượng đứng
  // một mình, cấm ;/./xuống dòng/hai chấm/tiền tố Khuyên/token sao-cung/
  // năm 4 chữ số/tuổi/thẻ nguồn/modal/động từ thái độ đứng đầu.
  if (!object) codes.push("object_empty");
  if (wordCount(object) > 8) codes.push("object_too_long");
  if (/[;.\n:]/u.test(item.object) || /^(?:Khuyên|Tóm lại)(?!\p{L})/iu.test(object)) {
    codes.push("object_forbidden_chars");
  }
  const objectHasDomain =
    CL_LIFE_DOMAIN_NOUNS.some((n) => hasPhrase(object, n)) || /\d/u.test(object);
  if (object && !objectHasDomain) {
    codes.push(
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

  // milestone: số+đơn vị neo toàn chuỗi; cấm năm/tuổi (whitelist đã chặn,
  // mã riêng để phản hồi rõ).
  if (/\b\d{4}\b/u.test(milestone)) codes.push("milestone_year");
  else if (/\d+\s*tuổi/iu.test(milestone)) codes.push("milestone_age");
  else if (!isValidMilestone(milestone)) codes.push("milestone_no_number");

  if (!anchorOk(item.anchor, target)) codes.push("anchor_mismatch");

  if (item.polarity !== detectAdvicePolarity(target.sentence)) {
    codes.push("polarity_mismatch");
  }

  // condition: bắt buộc giữ khi gốc có vế khi/nếu/trước khi, rỗng khi gốc
  // không có; render cuối câu, trần từ tính cả condition ở dưới.
  const origCondition = extractConditionClause(target.sentence);
  if (origCondition && !condition) {
    codes.push("condition_missing");
  } else if (!origCondition && condition) {
    codes.push("condition_unexpected");
  } else if (condition) {
    if (!CONDITION_MARKER_RE.test(condition) || condition.search(CONDITION_MARKER_RE) > 0) {
      codes.push("condition_invalid");
    }
    if (/[;.\n:]/u.test(item.condition) || wordCount(condition) > 12) {
      codes.push("condition_invalid");
    }
    const markerWords = new Set(["khi", "nếu", "trước", "sau", "trừ", "miễn", "là"]);
    const contentWords = wordsOf(condition.toLowerCase()).filter((w) => !markerWords.has(w));
    const origLower = lower(target.sentence);
    const overlap = contentWords.filter((w) => origLower.includes(w)).length;
    if (contentWords.length > 0 && overlap < Math.ceil(contentWords.length / 2)) {
      codes.push("condition_invalid");
    }
  }

  const rendered = codes.length === 0 ? renderStructuredAdvice(item, target) : null;
  if (rendered) {
    // Trần từ tính cả condition: kết luận ≤20, thân mệnh đề ≤25/tổng ≤35.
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

    // docItems: miền văn bản/hợp đồng bắt buộc ≥2 mục thuộc từ điển và phải
    // xuất hiện thật trong câu render (lint CL-03 đếm trên câu).
    const docItems = item.docItems.map((d) => norm(d).toLowerCase());
    if (docItems.some((d) => !CL_DOC_CHECK_ITEMS.some((c) => c.toLowerCase() === d))) {
      codes.push("doc_item_unknown");
    }
    if (isDocAdviceText(target.sentence, rendered, verb)) {
      const distinct = new Set(docItems);
      const inRender = [...distinct].filter((d) => hasPhrase(rendered, d));
      if (distinct.size < 2 || inRender.length < 2) codes.push("doc_items_required");
    }

    // Sức khỏe: milestone/câu render phải khớp thời lượng từ điển.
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
    rendered: codes.length === 0 ? rendered : null,
  };
}

const MANIFESTATION_LINK_RE =
  /(?<!\p{L})(?:điều này|việc này|mặt này|năm này|giai đoạn này|chặng này|đương số)(?!\p{L})/iu;

export function validateStructuredManifestationItem(
  item: StructuredManifestationItem,
  target: StructuredTargetContext,
): StructuredValidationResult {
  const codes: string[] = [];
  const manifestation = norm(item.manifestation).replace(/[.!?…]+$/u, "");

  if (!manifestation) codes.push("manifestation_empty");
  if (wordCount(manifestation) > 35) codes.push("manifestation_too_long");
  if (/[;\n:]/u.test(item.manifestation) || /\.\s/u.test(manifestation)) {
    codes.push("manifestation_forbidden_chars");
  }
  if (!CL08_DOMAIN_NOUNS.some((n) => hasPhrase(manifestation, n))) {
    codes.push("manifestation_no_domain");
  }
  const hasMarker = CL08_MANIFESTATION_MARKERS.some((m) => hasPhrase(manifestation, m));
  const hasManifestVerb = CL08_MANIFESTATION_VERBS.some((verb) => {
    const re = new RegExp(
      "(?<!\\p{L})" + verb.replace(/\s+/g, "\\s+") + "(?!\\p{L})",
      "iu",
    );
    const m = re.exec(manifestation);
    if (!m || m.index === undefined) return false;
    const after = manifestation.slice(m.index + m[0].length).trim();
    const window6 = after.split(/\s+/u).slice(0, 6).join(" ");
    return CL08_DOMAIN_NOUNS.some((n) => hasPhrase(window6, n));
  });
  if (!hasMarker && !hasManifestVerb) codes.push("manifestation_no_marker");
  if (CL_MODAL_VERBS.some((m) => hasPhrase(manifestation, m))) {
    codes.push("manifestation_modal");
  }
  if (!anchorOk(item.anchor, target)) codes.push("anchor_mismatch");

  // Gắn rõ với câu gốc như luật câu kề CL-08: chung miền hoặc đại từ liên kết.
  const origDomains = new Set(
    CL08_DOMAIN_NOUNS.filter((n) => hasPhrase(target.sentence, n)),
  );
  const linked =
    MANIFESTATION_LINK_RE.test(manifestation) ||
    CL08_DOMAIN_NOUNS.some((n) => origDomains.has(n) && hasPhrase(manifestation, n));
  if (!linked) codes.push("manifestation_not_linked");

  // Cấm token dự kiện mới trong câu biểu hiện (số/sao/cung/Hóa/hướng/thẻ).
  const origTokens = extractClFactTokens(target.sentence);
  const manTokens = extractClFactTokens(manifestation);
  for (const [key, count] of manTokens.entries()) {
    if (count > (origTokens.get(key) ?? 0)) {
      codes.push("manifestation_new_fact_token");
      break;
    }
  }

  const rendered = codes.length === 0 ? renderStructuredManifestation(item, target) : null;
  if (rendered) {
    const lint = lintClarity(rendered, { sectionId: target.sectionId });
    for (const v of lint.violations) codes.push("lint_" + v.rule);
  }

  return {
    ok: codes.length === 0,
    codes: [...new Set(codes)],
    rendered: codes.length === 0 ? rendered : null,
  };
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

/** Câu đích đi slot manifestation khi chỉ trượt CL-08; còn lại đi advice. */
export function isManifestationTarget(rules: readonly string[]): boolean {
  return rules.includes("CL-08") && !rules.includes("CL-03");
}

export function buildStructuredClPrompt(params: {
  sectionLabel: string;
  sectionId?: string;
  targets: ReadonlyArray<StructuredTargetContext & { reasons?: readonly string[] }>;
  feedback?: readonly string[];
}): string {
  const adviceTargets = params.targets.filter((t) => !isManifestationTarget(t.rules));
  const manifestationTargets = params.targets.filter((t) => isManifestationTarget(t.rules));
  const targetLine = (t: StructuredTargetContext & { reasons?: readonly string[] }): string => {
    const nums = [...new Set(t.sentence.match(/\d+(?:[.,]\d+)?/g) ?? [])];
    return "[" + t.id + "] (" + t.rules.join("+") +
    (t.reasons && t.reasons.length > 0 ? ": " + t.reasons.join(" | ") : "") +
    (t.isConclusionLine ? "; dòng kết luận" : "") + ") " + t.sentence +
    (nums.length > 0 ? "\n    Số phải giữ nguyên trong object/milestone/condition: " + nums.join(", ") : "") +
    (t.context ? "\n    Ngữ cảnh đoạn kề: " + t.context : "");
  };
  const samples = samplePoolForSection(params.sectionId);
  return [
    "[SỬA CÂU KHUYÊN STRUCTURED — " + params.sectionLabel + "]:",
    "Trả về JSON đúng schema {advice:[...], manifestations:[...]}, đúng ID từng câu đích, không thêm văn xuôi ngoài JSON.",
    "",
    "[ADVICE — mỗi câu đích một item {id, verb, object, milestone, anchor, polarity, condition, docItems}]:",
    "- verb: chọn đúng một động từ trong enum schema (động từ hành vi cụ thể).",
    "- object: cụm tân ngữ tối đa 8 từ, chứa danh từ miền đời sống (tiền, quỹ, hợp đồng, giấy tờ, lịch, người thân, công việc, sức khỏe, giấc ngủ, tài khoản, hóa đơn, sổ sách, nhà cửa, đất đai, lương, nợ, thuế, bảo hiểm, biên bản, chữ ký, hạn chót, đối tác, đồng nghiệp, dự án...) hoặc chữ số của câu gốc; cấm danh từ trừu tượng đứng một mình (kỷ luật, hòa khí, cân bằng, tâm tĩnh, nội lực, nhịp sống, sự ổn định, tâm lý, tinh thần, bình an, nền tảng), cấm dấu chấm phẩy/chấm/hai chấm/xuống dòng, cấm tiền tố Khuyên, cấm tên sao/cung, cấm năm 4 chữ số và số kèm tuổi, cấm động từ thái độ (duy trì/theo dõi/lưu ý/chú ý/phân biệt/cân nhắc/chuẩn bị/giữ). Số mới chỉ đặt ở milestone, không đặt ở object.",
    "- milestone: mốc số+đơn vị neo toàn chuỗi, ví dụ «15 phút mỗi tuần», «trong 24 giờ», «trước 3 ngày», «trước ngày 15 hàng tháng», «3 lần mỗi tuần», «20 phút mỗi ngày», «6 tháng một lần», «trong 7 ngày», «trước 17 giờ mỗi ngày», «trước 1 ngày». Cấm mốc không số kiểu định kỳ/thường xuyên/đều đặn, cấm năm 4 chữ số và số kèm tuổi. Giữ nguyên số của câu gốc (ở object/milestone/condition) và hướng biến chuyển nếu có.",
    "- anchor: ĐÚNG 2 từ liên tiếp sao chép nguyên văn từ câu đích (tối đa 3 từ, TUYỆT ĐỐI không chép cả câu, không thêm từ ngoài câu đích). Ví dụ câu đích chứa «người thân» thì anchor là «người thân».",
    "- polarity: \"negative\" khi câu gốc cấm/tránh/không làm hành động, ngược lại \"affirmative\"; không đảo nghĩa phủ định.",
    "- condition: giữ nguyên vế khi/nếu/trước khi của câu gốc (bắt đầu bằng khi/nếu/trước khi/sau khi, tối đa 12 từ, dùng từ của câu gốc); câu gốc không có vế điều kiện thì để chuỗi rỗng.",
    "- docItems: miền văn bản/hợp đồng/giấy tờ/biên bản bắt buộc ít nhất 2 mục trong enum (số tiền, hạn chót, điều kiện rút lui, người ký, chữ ký, trách nhiệm, mốc, số lượng, giá, người liên quan...) và các mục đó phải xuất hiện trong object/milestone/condition; miền khác để mảng rỗng hoặc mục thật xuất hiện.",
    "- Miền sức khỏe/giấc ngủ/tập luyện: milestone phải là thời lượng/tần suất có số (phút/giờ/ngày/tuần/tháng/lần).",
    "- Trần từ tính cả condition: dòng kết luận tối đa 20 từ; thân chương mệnh đề đầu tối đa 25 từ, tổng câu tối đa 35 từ. Một hành động, một đối tượng, một mốc; cấm chấm phẩy nối hai hành động.",
    "- Thực đơn mốc theo miền (câu mẫu, chỉ lấy dạng mốc/hành động cụ thể, không chép nguyên câu):",
    ...samples.map((s) => "  * " + s),
    ...(adviceTargets.length > 0 ? ["", "[CÂU ĐÍCH ADVICE]:", ...adviceTargets.map(targetLine)] : []),
    ...(manifestationTargets.length > 0
      ? [
          "",
          "[MANIFESTATION CL-08 — mỗi câu đích một item {id, manifestation, anchor}]:",
          "- Hệ thống giữ nguyên 100% câu gốc và chèn câu biểu hiện của bạn ngay sau. manifestation là một câu declarative quan sát được: chứa danh từ miền đời sống (công việc, tài chính, gia đình, quan hệ, sức khỏe, chi tiêu, thu nhập, dòng tiền, hợp đồng, giấy tờ, nhà cửa, đất đai, giấc ngủ, quỹ, nợ, lương, thuế, bảo hiểm...) và biểu hiện cụ thể (khoản chi, dòng tiền, quỹ dự phòng, bất đồng, gắn kết, hiểu lầm, mất ngủ, khám sức khỏe, giấy tờ, hợp đồng, sổ sách, hóa đơn, tài khoản, biên bản, chữ ký, bệnh viện, bác sĩ, giấc ngủ, chuyển việc, mâu thuẫn, tranh chấp, tiền vào, tiền ra...) hoặc động từ hành vi kèm đối tượng miền.",
          "- manifestation PHẢI chứa một cụm biểu hiện trong thực đơn: " + CL08_MANIFESTATION_MARKERS.slice(0, 24).join(", ") + ". Cấm modal tư vấn (nên/cần/hãy/đừng/tránh/phải/khuyến nghị), TUYỆT ĐỐI không dùng chữ số nào trong manifestation, cấm từ hướng/dự báo (tăng, giảm, mở ra, thu hẹp, cải thiện, xấu đi, thuận lợi, bất lợi, rủi ro, cơ hội, áp lực, biến động, ổn định, suy yếu, phát triển, chậm lại, nhanh hơn, cao hơn, thấp hơn), manifestation bắt đầu bằng «đương số», cấm sao/cung/năm/tuổi/dự kiện mới không có trong câu gốc, cấm dấu chấm phẩy/hai chấm. Gắn rõ với câu gốc bằng chung miền đời sống hoặc «đương số/điều này/năm này/giai đoạn này». Tối đa 35 từ.",
          "- anchor: ĐÚNG 2 từ liên tiếp sao chép nguyên văn từ câu đích (tối đa 3 từ, không chép cả câu).",
          "",
          "[CÂU ĐÍCH MANIFESTATION]:",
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
  ok: boolean;
  codes: string[];
  rendered: string | null;
  item: StructuredAdviceItem | StructuredManifestationItem | null;
}

/**
 * Đối chiếu payload với danh sách target: item thiếu/trùng ID/sai slot bị
 * loại đúng mã; item đạt trả câu render xác định để pipeline nhận kiểm tiếp
 * trên toàn văn. Điều phối replay lớp 2 gọi hàm này + ghép chương + lint.
 */
export function resolveStructuredPayload(
  payload: StructuredClPayload,
  targets: ReadonlyArray<StructuredTargetContext>,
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
  return targets.map((target) => {
    const kind = isManifestationTarget(target.rules) ? "manifestation" : "advice";
    const items =
      kind === "manifestation"
        ? manifestationById.get(target.id) ?? []
        : adviceById.get(target.id) ?? [];
    const wrongSlot =
      kind === "manifestation"
        ? (adviceById.get(target.id) ?? []).length > 0
        : (manifestationById.get(target.id) ?? []).length > 0;
    if (items.length === 0) {
      return {
        id: target.id,
        kind,
        ok: false,
        codes: [wrongSlot ? "wrong_slot" : "item_missing"],
        rendered: null,
        item: null,
      };
    }
    if (items.length > 1) {
      return {
        id: target.id,
        kind,
        ok: false,
        codes: ["item_duplicate"],
        rendered: null,
        item: items[0],
      };
    }
    const item = items[0];
    const result =
      kind === "manifestation"
        ? validateStructuredManifestationItem(item as StructuredManifestationItem, target)
        : validateStructuredAdviceItem(item as StructuredAdviceItem, target);
    return { id: target.id, kind, ok: result.ok, codes: result.codes, rendered: result.rendered, item };
  });
}

const STRUCTURED_CODE_FEEDBACK: Record<string, string> = {
  json_parse: "JSON không parse được — trả đúng JSON theo schema, không văn xuôi ngoài JSON",
  schema_shape: "JSON sai dạng schema — đủ advice/manifestations và mọi trường bắt buộc",
  item_missing: "thiếu item cho ID này — trả đủ item mọi câu đích",
  item_duplicate: "trùng item cho ID này — mỗi ID đúng một item",
  wrong_slot: "sai slot — câu CL-08 thuần đi manifestations, câu còn lại đi advice",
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
  condition_unexpected: "condition thừa — câu gốc không có vế điều kiện thì để rỗng",
  condition_invalid: "condition sai dạng — bắt đầu khi/nếu/trước khi, tối đa 12 từ của câu gốc",
  doc_items_required: "miền văn bản thiếu docItems — ít nhất 2 mục và xuất hiện trong object/milestone/condition",
  doc_item_unknown: "docItems ngoài enum — chọn mục trong enum schema",
  health_duration_missing: "sức khỏe thiếu thời lượng — milestone phút/giờ/ngày/tuần/tháng/lần có số",
  fact_token_mismatch: "lệch token dự kiện — giữ số/hướng/thẻ nguồn của câu gốc, số mới chỉ ở milestone",
  proxy_failed: "câu render trượt proxy — động từ hành vi + tân ngữ đời sống + mốc số/đơn vị, mệnh đề đầu ngắn",
  rendered_too_long: "câu render quá trần từ — rút object/condition",
  rendered_semicolon: "câu render còn chấm phẩy — một hành động duy nhất",
  manifestation_empty: "manifestation rỗng — một câu biểu hiện declarative",
  manifestation_too_long: "manifestation quá 35 từ — rút ngắn",
  manifestation_forbidden_chars: "manifestation chứa dấu cấm — một câu, không chấm phẩy/hai chấm",
  manifestation_no_domain: "manifestation thiếu danh từ miền đời sống",
  manifestation_no_marker: "manifestation thiếu biểu hiện quan sát được — sự kiện/đối tượng cụ thể",
  manifestation_modal: "manifestation chứa modal tư vấn — câu declarative, bỏ nên/cần/hãy/đừng/tránh/phải",
  manifestation_not_linked: "manifestation chưa gắn câu gốc — chung miền đời sống hoặc đương số/điều này/năm này",
  manifestation_new_fact_token: "manifestation thêm dự kiện mới — bỏ số/sao/cung/hướng không có trong câu gốc",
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
): StructuredTargetContext & { reasons: readonly string[] } {
  return {
    id: target.id,
    sentence: target.sentence,
    rules: target.rules,
    reasons: target.reasons,
    isConclusionLine: target.isConclusionLine,
    context,
    sectionId,
  };
}
