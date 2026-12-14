import { countAuditWords } from "../../../server/knowledge-base/verifier.ts";
import { lintClarity, readerProxyPass, strictFirstClauseOk, type ClarityLintOptions, type ClarityViolation } from "../../../server/knowledge-base/clarity-gate.ts";
import { STAR_PALACE_TOKENS_VI } from "./measure-spec.ts";

export const DOMAIN_SAMPLE_SENTENCES: Record<string, readonly string[]> = {
  chapter_overview: [
    "Hàng tuần, đương số dành 15 phút ghi lại 3 việc ưu tiên nhất và đặt lịch hoàn thành trước thứ Sáu.",
    "Mỗi tháng vào ngày 25, đương số kiểm tra tiền trong tài khoản và tách riêng 20% thu nhập vào quỹ dự phòng.",
    "Khi nhận nhiệm vụ mới, đương số xác nhận rõ hạn chót và người phối hợp bằng tin nhắn trong 24 giờ.",
    "Về nhịp sinh hoạt, đương số ngủ đủ 7 giờ trước 23 giờ mỗi ngày và đi bộ 20 phút vào buổi sáng.",
    "Trước mỗi quyết định lớn trên 10 triệu đồng, đương số đặt mốc kiểm tra lại dòng tiền sau 48 giờ rồi mới chốt.",
  ],
  palaces_core: [
    "Trong công việc, đương số lập bảng đầu việc theo tuần, ghi rõ người phụ trách và hạn bàn giao trước 17 giờ thứ Sáu.",
    "Về tài chính, đương số ghi sổ thu chi mỗi ngày và đối chiếu số dư tài khoản vào ngày 28 hàng tháng.",
    "Khi ký kết hợp đồng hoặc giấy tờ tiền bạc, đương số kiểm tra đủ 4 mục: số tiền, thời hạn, điều kiện rút lui và người ký.",
    "Trước khi chuyển tiền hoặc đầu tư trên 15 triệu đồng, đương số giữ lại 30% tiền mặt trong quỹ dự phòng.",
    "Khi đi xa hoặc thay đổi môi trường làm việc, đương số chốt lịch hẹn, chi phí dự kiến và người liên hệ trước 3 ngày.",
  ],
  palaces_family: [
    "Trong gia đình, đương số dành 20 phút mỗi tối thứ Bảy trao đổi thẳng thắn với người thân về kế hoạch chi tiêu tháng tới.",
    "Khi phát sinh bất đồng với vợ chồng hoặc con cái, đương số hẹn giờ nói chuyện riêng trong 24 giờ thay vì giữ im lặng.",
    "Đương số lập sổ sách chi tiêu nhà cửa và chốt số tiền đóng góp mỗi quý 1 lần.",
    "Để tăng sức khỏe, đương số đi bộ 25 phút vào 6 giờ sáng ít nhất 5 ngày mỗi tuần.",
    "Trước các quyết định liên quan đến nhà cửa hoặc học hành của con cái, đương số ghi rõ 2 phương án kèm chi phí cụ thể.",
  ],
  palaces_social_health: [
    "Với cha mẹ và người thân lớn tuổi, đương số gọi điện hỏi thăm 2 lần mỗi tuần và đặt lịch khám sức khỏe định kỳ 6 tháng một lần.",
    "Khi hợp tác với bạn bè hoặc đồng nghiệp, đương số lập biên bản ghi rõ số tiền góp, thời hạn hoàn vốn, điều kiện rút lui và chữ ký hai bên.",
    "Về giấc ngủ và thể lực, đương số ngủ đủ 7 giờ mỗi đêm và đi bộ 30 phút mỗi ngày theo hướng dẫn của bác sĩ nếu cần.",
    "Trong công việc nhóm, đương số xác nhận lại lịch họp và đầu việc từng người trước 48 giờ để tránh chồng chéo.",
    "Mỗi tháng một lần, đương số rà soát lại các khoản cho vay hoặc bảo lãnh để chốt hạn thu hồi trước ngày 30.",
  ],
  horizon: [
    "Mỗi quý 1 lần, đương số lập bảng thu chi tiền bạc và giữ tối thiểu 6 tháng tiền sinh hoạt trong tài khoản dự phòng.",
    "Mỗi năm hai lần vào tháng 6 và tháng 12, đương số kiểm tra lại hợp đồng công việc, đối chiếu số tiền, hạn chót và điều khoản bảo hiểm.",
    "Khi đứng trước cơ hội mở rộng dự án, đương số đặt mốc thử nghiệm 90 ngày với ngân sách tối đa 15% tổng vốn.",
    "Đương số khám sức khỏe tổng quát 1 lần mỗi năm và tập vận động 30 phút mỗi ngày để giữ thể lực.",
    "Trước mỗi bước chuyển công việc, đương số đối chiếu kỹ số tiền lương, hạn chót thử việc và điều khoản hợp đồng trong 7 ngày.",
  ],
  quick_conclusion: [
    "Hàng tuần, đương số ghi lại 3 khoản thu chi lớn nhất và đối chiếu với kế hoạch tháng trước ngày 25.",
    "Trong công việc, đương số chốt hạn chót bằng văn bản và ghi rõ số tiền trước khi triển khai.",
    "Khi ký giấy tờ tài chính, đương số kiểm tra đủ số tiền, thời hạn, điều kiện rút lui và chữ ký xác nhận.",
    "Về sức khỏe, đương số ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút mỗi ngày trong tuần.",
    "Mỗi tháng một lần, đương số dành 30 phút rà soát mục tiêu cá nhân và điều chỉnh lịch làm việc cho tháng kế tiếp.",
  ],
};

function getSamplePool(sectionId?: string): readonly string[] {
  if (!sectionId) return DOMAIN_SAMPLE_SENTENCES.chapter_overview;
  if (sectionId in DOMAIN_SAMPLE_SENTENCES) return DOMAIN_SAMPLE_SENTENCES[sectionId];
  if (sectionId === "horizon_5y" || sectionId === "horizon_10y" || sectionId.startsWith("year_")) {
    return DOMAIN_SAMPLE_SENTENCES.horizon;
  }
  return DOMAIN_SAMPLE_SENTENCES.chapter_overview;
}

function findBalancedSplitIndex(sent: string, targetChar: "," | ";"): number {
  const mid = Math.floor(sent.length / 2);
  let pDepth = 0;
  let bDepth = 0;
  let bestIdx = -1;
  let bestDist = Infinity;

  for (let i = 0; i < sent.length - 1; i += 1) {
    const ch = sent[i];
    if (ch === "(") { pDepth += 1; continue; }
    if (ch === ")") { if (pDepth > 0) pDepth -= 1; continue; }
    if (ch === "[") { bDepth += 1; continue; }
    if (ch === "]") { if (bDepth > 0) bDepth -= 1; continue; }
    if (pDepth === 0 && bDepth === 0 && ch === targetChar && /\s/.test(sent[i + 1])) {
      if (targetChar === ";") return i;
      const leftWords = countAuditWords(sent.slice(0, i));
      const rightWords = countAuditWords(sent.slice(i + 1));
      if (leftWords >= 4 && rightWords >= 4) {
        const dist = Math.abs(i - mid);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
    }
  }
  return bestIdx;
}
function locateSentenceFlex(haystack: string, needle: string): { start: number; length: number } | null {
  const exact = haystack.indexOf(needle);
  if (exact >= 0) return { start: exact, length: needle.length };
  const parts = needle.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  const pat = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const m = new RegExp(pat, "u").exec(haystack);
  return m ? { start: m.index, length: m[0].length } : null;
}

export function replaceSentencePreservingPunct(
  text: string,
  origSentence: string,
  replacement: string,
): { text: string; replaced: boolean } {
  const loc = locateSentenceFlex(text, origSentence);
  if (!loc) return { text, replaced: false };
  const after = text.slice(loc.start + loc.length);
  let rep = replacement.trim();
  if (/^\.(?!\.)/.test(after)) {
    rep = rep.replace(/\.+$/u, "");
  }
  return {
    text: text.slice(0, loc.start) + rep + after,
    replaced: true,
  };
}

// ─── Gói C B hẹp nâng cấp (đăng ký bổ sung mục 6) ─────────────────────────
// Helper dùng chung cho Pha 5 chương 1–7 và QC/ch.8: target theo
// (offset, occurrence) + ID ổn định, nhận theo đa tập vi phạm + diff
// whitelist, bảo toàn token dự kiện, tách vế chấm phẩy an toàn.

export function normalizeClSentenceKey(sentence: string): string {
  return sentence.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

function fnv1aHex(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export interface ClRewriteTarget {
  id: string;
  sentence: string;
  rules: string[];
  reasons: string[];
  occurrenceIndex: number;
  offset: number;
  isConclusionLine: boolean;
}

export function locateSentenceOccurrence(
  text: string,
  sentence: string,
  occurrenceIndex: number,
): { start: number; length: number } | null {
  const needle = sentence.trim();
  if (!needle) return null;
  let from = 0;
  for (let occ = 0; occ <= occurrenceIndex; occ += 1) {
    const idx = text.indexOf(needle, from);
    if (idx < 0) {
      // Chỉ occurrence đầu được phép khớp linh hoạt khoảng trắng; occurrence
      // sau phải khớp nguyên văn để không sửa nhầm câu trùng đầu tiên.
      return occ === 0 && occurrenceIndex === 0 ? locateSentenceFlex(text, needle) : null;
    }
    if (occ === occurrenceIndex) return { start: idx, length: needle.length };
    from = idx + needle.length;
  }
  return null;
}

export function replaceSentenceAtOccurrence(
  text: string,
  sentence: string,
  occurrenceIndex: number,
  replacement: string,
): { text: string; replaced: boolean; start: number; length: number } {
  const loc = locateSentenceOccurrence(text, sentence, occurrenceIndex);
  if (!loc) return { text, replaced: false, start: -1, length: 0 };
  const after = text.slice(loc.start + loc.length);
  let rep = replacement.trim();
  if (/^\.(?!\.)/.test(after)) rep = rep.replace(/\.+$/u, "");
  return {
    text: text.slice(0, loc.start) + rep + after,
    replaced: true,
    start: loc.start,
    length: loc.length,
  };
}

/** Diff whitelist: ngoài span câu đích phải byte-identical. */
export function diffWhitelistOk(
  beforeText: string,
  afterText: string,
  spanStart: number,
  spanLength: number,
  replacement: string,
): boolean {
  if (spanStart < 0) return false;
  const after = beforeText.slice(spanStart + spanLength);
  let rep = replacement.trim();
  if (/^\.(?!\.)/.test(after)) rep = rep.replace(/\.+$/u, "");
  return afterText === beforeText.slice(0, spanStart) + rep + after;
}

export function buildClRewriteTargets(
  text: string,
  violations: ReadonlyArray<ClarityViolation>,
  options?: { maxTargets?: number },
): { targets: ClRewriteTarget[]; overflow: ClRewriteTarget[] } {
  const maxTargets = options?.maxTargets ?? 12;
  const byKey = new Map<string, ClRewriteTarget>();
  const ruleOccCount = new Map<string, number>();
  for (const v of violations) {
    const sentence = v.sentence.trim();
    if (!sentence) continue;
    const ruleKey = v.rule + "||" + normalizeClSentenceKey(sentence);
    const occ = ruleOccCount.get(ruleKey) ?? 0;
    ruleOccCount.set(ruleKey, occ + 1);
    const key = normalizeClSentenceKey(sentence) + "#" + occ;
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.rules.includes(v.rule)) existing.rules.push(v.rule);
      if (!existing.reasons.includes(v.reason)) existing.reasons.push(v.reason);
      continue;
    }
    const loc = locateSentenceOccurrence(text, sentence, occ);
    byKey.set(key, {
      id: "clt-" + fnv1aHex(normalizeClSentenceKey(sentence)) + "-" + occ,
      sentence,
      rules: [v.rule],
      reasons: [v.reason],
      occurrenceIndex: occ,
      offset: loc ? loc.start : -1,
      isConclusionLine: /^(?:Khuyên|Tóm lại):/iu.test(sentence),
    });
  }
  const all = Array.from(byKey.values()).sort((a, b) => a.offset - b.offset);
  return { targets: all.slice(0, maxTargets), overflow: all.slice(maxTargets) };
}

export function violationMultiset(
  violations: ReadonlyArray<ClarityViolation>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const v of violations) {
    const key = v.rule + "||" + normalizeClSentenceKey(v.sentence);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Nhận bản sửa chỉ khi đa tập vi phạm sau là đa tập con của trước (không lỗi mới). */
export function violationMultisetNonRegressing(
  before: ReadonlyArray<ClarityViolation>,
  after: ReadonlyArray<ClarityViolation>,
): { ok: boolean; newViolations: string[]; removedCount: number } {
  const beforeCounts = violationMultiset(before);
  const afterCounts = violationMultiset(after);
  const newViolations: string[] = [];
  for (const [key, count] of afterCounts.entries()) {
    if (count > (beforeCounts.get(key) ?? 0)) newViolations.push(key);
  }
  return {
    ok: newViolations.length === 0,
    newViolations,
    removedCount: before.length - after.length,
  };
}

/**
 * Vi phạm "mới" theo danh tính, có ngoại lệ tách câu xác định (R-01):
 * mảnh câu sau tách vẫn trượt cùng mã luật và là chuỗi con nguyên văn của
 * câu vi phạm gốc thì không tính lỗi mới (đăng ký structured mục 1.6:
 * nhận tách mở đầu khi R-01 về 0, không sinh vi phạm mới). Mã luật khác
 * hoặc câu không nằm trong câu gốc vẫn là lỗi mới.
 */
export function clViolationsHaveNew(
  before: ReadonlyArray<ClarityViolation>,
  after: ReadonlyArray<ClarityViolation>,
): boolean {
  const norm = (s: string): string =>
    normalizeClSentenceKey(s).replace(/[.!?…]+$/u, "").trim();
  const beforeNorm = before.map((v) => ({ rule: v.rule, sentence: norm(v.sentence) }));
  return after.some((v) => {
    const sentence = norm(v.sentence);
    return !beforeNorm.some(
      (b) => b.rule === v.rule && (b.sentence === sentence || b.sentence.includes(sentence)),
    );
  });
}

const CL_DIRECTION_TOKENS = [
  "tăng", "giảm", "mở ra", "mở", "thu hẹp", "cải thiện", "xấu đi", "thuận lợi",
  "bất lợi", "rủi ro", "cơ hội", "áp lực", "biến động", "ổn định", "suy yếu",
  "phát triển", "chậm lại", "nhanh hơn", "cao hơn", "thấp hơn",
] as const;

export function extractClFactTokens(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const nfc = text.normalize("NFC");
  for (const m of nfc.matchAll(/\[(?:Nguồn|KB):[^\]]+\]/giu)) {
    add("TAG:" + m[0].replace(/\s+/g, " ").trim().toLowerCase());
  }
  const noTags = nfc.replace(/\[(?:Nguồn|KB):[^\]]+\]/giu, " ");
  for (const m of noTags.matchAll(/\d+(?:[.,]\d+)?/g)) add("NUM:" + m[0]);
  for (const m of noTags.matchAll(/Hóa\s+(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/giu)) {
    add("HUA:" + m[1].toLowerCase());
  }
  const lower = " " + noTags.toLowerCase().replace(/\s+/g, " ") + " ";
  for (const token of STAR_PALACE_TOKENS_VI) {
    const needle = token.toLowerCase();
    let from = 0;
    for (;;) {
      const idx = lower.indexOf(needle, from);
      if (idx < 0) break;
      add("STAR_PALACE:" + needle);
      from = idx + needle.length;
    }
  }
  for (const token of CL_DIRECTION_TOKENS) {
    const re = new RegExp("(?<!\\p{L})" + token.replace(/\s+/g, "\\s+") + "(?!\\p{L})", "giu");
    for (const _m of noTags.matchAll(re)) add("DIR:" + token);
  }
  return counts;
}

/**
 * Bảo toàn token dự kiện của câu đích. strict (CL-08): đa tập bằng nhau
 * toàn bộ. Không strict (CL-03): token gốc không mất; số mới chỉ được thêm
 * (mốc bổ sung) nhưng thẻ nguồn/sao/cung/Hóa/hướng không được thêm/bớt.
 */
export function clFactTokensPreserved(
  beforeSentence: string,
  afterSentence: string,
  options?: { strict?: boolean },
): { ok: boolean; missing: string[]; extra: string[] } {
  const before = extractClFactTokens(beforeSentence);
  const after = extractClFactTokens(afterSentence);
  const missing: string[] = [];
  const extra: string[] = [];
  for (const [key, count] of before.entries()) {
    if ((after.get(key) ?? 0) < count) missing.push(key);
  }
  for (const [key, count] of after.entries()) {
    if (count > (before.get(key) ?? 0)) {
      if (options?.strict || !key.startsWith("NUM:")) extra.push(key);
    }
  }
  return { ok: missing.length === 0 && extra.length === 0, missing, extra };
}

const CL_CONDITION_NEGATION_RE =
  /(?<!\p{L})(?:nếu|trừ khi|không|chưa|đừng|tránh|khi chưa|miễn là)(?!\p{L})/iu;
const CL_MILESTONE_RE =
  /\d|(?<!\p{L})(?:mỗi|hàng|trước|sau|thứ hai|thứ ba|thứ tư|thứ năm|thứ sáu|thứ bảy|chủ nhật)(?!\p{L})/iu;

/**
 * Tách vế chấm phẩy an toàn (mục 6.4): chỉ khi mỗi vế tự đủ hành
 * động/đối tượng/mốc (lint sạch + proxy + strict trên từng vế), không điều
 * kiện/phủ định treo, không thẻ nguồn treo một phía. Vế phụ xuống thân
 * chương, dòng Khuyên/Tóm lại chỉ giữ một hành động; cấm gộp lại ";".
 * Câu sạch (không CL-03, proxy đạt, <=40 từ) giữ nguyên byte-identical.
 */
export function splitConclusionSemicolonSafe(
  sentence: string,
  options?: ClarityLintOptions,
): { conclusionLine: string; bodySentences: string[] } | null {
  const nfc = sentence.normalize("NFC").trim();
  const prefixMatch = nfc.match(/^(Khuyên|Tóm lại):\s*/iu);
  if (!prefixMatch) return null;
  const prefix = prefixMatch[0];
  const body = nfc.slice(prefix.length).replace(/[.!?…]+$/u, "").trim();
  if (!body.includes(";")) return null;
  if (/\[(?:Nguồn|KB):/iu.test(body)) return null;
  const origViolations = lintClarity(nfc, options).violations;
  const origProxy = readerProxyPass(nfc, { isConclusionLine: true });
  const needsSplit =
    origViolations.some((v) => v.rule === "CL-03") ||
    !origProxy.passed ||
    countAuditWords(body) > 40;
  if (!needsSplit) return null;
  const clauses = body.split(/\s*;\s*/u).map((c) => c.trim()).filter(Boolean);
  if (clauses.length < 2) return null;
  for (const clause of clauses) {
    if (CL_CONDITION_NEGATION_RE.test(clause)) return null;
    if (!CL_MILESTONE_RE.test(clause)) return null;
    const clauseLine = prefix + clause.charAt(0).toUpperCase() + clause.slice(1) + ".";
    if (lintClarity(clauseLine, options).violations.length > 0) return null;
    if (!readerProxyPass(clauseLine, { isConclusionLine: true }).passed) return null;
    if (!strictFirstClauseOk(clauseLine, { isConclusionLine: true }).ok) return null;
  }
  const main = clauses[0].charAt(0).toUpperCase() + clauses[0].slice(1);
  if (countAuditWords(main) > 40) return null;
  return {
    conclusionLine: prefix + main + ".",
    bodySentences: clauses
      .slice(1)
      .map((c) => c.charAt(0).toUpperCase() + c.slice(1) + "."),
  };
}

/**
 * Cấm gộp lại ";" trên dòng Khuyên/Tóm lại (mục 6.4): ứng viên xác định còn
 * chứa ";" thì vế phụ xuống thân chương ngay trước dòng kết luận, giữ đủ
 * nội dung; không đạt lint toàn khối thì trả null để giữ nguyên cho rewrite.
 */
export function demoteConclusionSemicolonClauses(
  line: string,
  options?: ClarityLintOptions,
): string | null {
  const nfc = line.normalize("NFC").trim();
  const prefixMatch = nfc.match(/^(Khuyên|Tóm lại):\s*/iu);
  if (!prefixMatch || !nfc.includes(";")) return null;
  const prefix = prefixMatch[0];
  const body = nfc.slice(prefix.length).replace(/[.!?…]+$/u, "").trim();
  const clauses = body.split(/\s*;\s*/u).map((c) => c.trim()).filter(Boolean);
  if (clauses.length < 2) return null;
  const main = clauses[0].charAt(0).toUpperCase() + clauses[0].slice(1);
  const bodySentences = clauses
    .slice(1)
    .map((c) => c.charAt(0).toUpperCase() + c.slice(1) + ".");
  const candidate = [...bodySentences, prefix + main + "."].join("\n");
  if (lintClarity(candidate, options).violations.length > 0) return null;
  if (!readerProxyPass(prefix + main + ".", { isConclusionLine: true }).passed) return null;
  return candidate;
}

/** Áp tách vế an toàn trên toàn văn: vế phụ thành dòng thân ngay trước dòng kết luận. */
export function applyConclusionSemicolonSafeSplit(
  text: string,
  options?: ClarityLintOptions,
): { text: string; changed: boolean } {
  const lines = text.split("\n");
  let changed = false;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!/^(?:Khuyên|Tóm lại):/iu.test(trimmed) || !trimmed.includes(";")) continue;
    const split = splitConclusionSemicolonSafe(trimmed, options);
    if (!split) continue;
    const indent = lines[i].slice(0, lines[i].length - lines[i].trimStart().length);
    lines.splice(
      i,
      1,
      ...split.bodySentences.map((s) => indent + s),
      indent + split.conclusionLine,
    );
    i += split.bodySentences.length;
    changed = true;
  }
  return { text: lines.join("\n"), changed };
}

function splitSentenceOnceCl05(sent: string): string | null {
  const doiHoiMatch = /^(.+?)(?:,\s*đòi hỏi\s+(đương\s+số\s+(?:phải|cần|nên)\s+.+))$/iu.exec(sent);
  if (doiHoiMatch && countAuditWords(doiHoiMatch[1]) >= 4) {
    const left = doiHoiMatch[1].trimEnd();
    let right = doiHoiMatch[2].trim();
    right = right.replace(/^đương\s+số\s+nên\b/iu, "Đương số cần");
    right = right.charAt(0).toUpperCase() + right.slice(1);
    return left + ". " + right;
  }
  const tuyNhienMatch = /^(.+?)(?:,\s*(tuy\s+nhiên\b.+))$/iu.exec(sent);
  if (tuyNhienMatch && countAuditWords(tuyNhienMatch[1]) >= 4) {
    const left = tuyNhienMatch[1].trimEnd();
    const right = tuyNhienMatch[2].trim();
    const rightCap = right.charAt(0).toUpperCase() + right.slice(1);
    return left + ". " + rightCap;
  }
  // T7 supplement (smoke10): year premise + ", đương số ..." advisory tail splits at the comma
  const duongSoMatch = /^(.+?),\s*(đương\s+số\s+.+)$/iu.exec(sent);
  if (
    duongSoMatch &&
    countAuditWords(duongSoMatch[1]) >= 8 &&
    countAuditWords(duongSoMatch[2]) >= 6 &&
    !/\(\s*$/.test(duongSoMatch[1])
  ) {
    const left = duongSoMatch[1].trimEnd();
    const right = duongSoMatch[2].trim();
    const rightCap = right.charAt(0).toUpperCase() + right.slice(1);
    return left + ". " + rightCap;
  }
  const semiIdx = findBalancedSplitIndex(sent, ";");
  if (semiIdx <= 0) return null;
  const left = sent.slice(0, semiIdx).trimEnd();
  const right = sent.slice(semiIdx + 1).trimStart();
  if (!left || !right) return null;
  // B6-fix12h5: a right side made of "việc <cond> thì <verb>" clauses stays CL-03-failing
  // after the ";" split (the verb clause lacks a concrete object up front). Rewrite each
  // such clause verb-first ("Xử lý ngay việc đến hạn trong tuần.") and split at the comma.
  const viecThi = (clause: string): string | null => {
    const m = clause.trim().match(/^việc\s+(.+?)\s+thì\s+(.+)$/iu);
    if (!m) return null;
    const cond = m[1].trim();
    // B6-fix12h9: "giải quyết" is an abstract-blocked verb head (strict first
    // clause), so the verb-first rewrite must use the concrete "xử lý" instead
    // (smoke17 horizon_5y việc-thì clause).
    let vp = m[2].trim().replace(/[.!?…]+$/u, "").replace(/\s+cụ\s+thể$/iu, "").replace(/^giải\s+quyết(?!\p{L})/iu, "xử lý").trim();
    const ppM = vp.match(/^(.+?)\s+(vào|trong|trước|sau|trên|dưới)\s+(.+)$/iu);
    let out: string;
    if (ppM) {
      out = ppM[1].trim() + " việc " + cond + " " + ppM[2].toLowerCase() + " " + ppM[3].trim();
    } else {
      out = vp + " việc " + cond;
    }
    return out.charAt(0).toUpperCase() + out.slice(1) + ".";
  };
  const rightClauses = right.split(/,\s*(?=việc\s)/iu).map((c) => c.trim()).filter(Boolean);
  if (rightClauses.some((c) => viecThi(c) !== null)) {
    const rewritten = rightClauses.map((c) => viecThi(c) ?? (c.charAt(0).toUpperCase() + c.slice(1).replace(/[.!?…]+$/u, "") + "."));
    return left + ". " + rewritten.join(" ");
  }
  const rightCap = right.charAt(0).toUpperCase() + right.slice(1);
  return left + ". " + rightCap;
}

export function splitCl05Deterministic(
  text: string,
  options?: ClarityLintOptions,
): { text: string; changed: boolean } {
  let current = text;
  let changed = false;

  for (let pass = 0; pass < 5; pass += 1) {
    const res = lintClarity(current, options);
    const cl08Sents05 = new Set(
      res.violations.filter((v) => v.rule === "CL-08").map((v) => v.sentence.trim()),
    );
    const cl05Targets = res.violations
      .filter((v) => v.rule === "CL-05" && !cl08Sents05.has(v.sentence.trim()))
      .map((v) => v.sentence.trim())
      .filter(Boolean);
    if (cl05Targets.length === 0) break;

    const prevCl03Count = res.violations.filter((v) => v.rule === "CL-03").length;
    let passChanged = false;
    for (const sText of cl05Targets) {
      const loc = locateSentenceFlex(current, sText);
      if (!loc) continue;
      const replaced = splitSentenceOnceCl05(sText);
      if (!replaced) continue;
      // B6-fix12h9: the located span may exclude the final "." that the
      // replacement already carries; avoid a doubled ".." at the junction.
      const tailStart = loc.start + loc.length + (replaced.endsWith(".") && current[loc.start + loc.length] === "." ? 1 : 0);
      const cand = current.slice(0, loc.start) + replaced + current.slice(tailStart);
      const candLint = lintClarity(cand, options);
      const newCl03 = candLint.violations.filter((v) => v.rule === "CL-03");
      if (newCl03.length > prevCl03Count) {
        const allRewritable = newCl03.every(
          (v) => tryTargetedClarityRewrite(v.sentence, options?.sectionId) !== null,
        );
        if (!allRewritable) continue;
      }
      current = cand;
      passChanged = true;
      changed = true;
    }
    if (!passChanged) break;
  }

  return { text: current, changed };
}

const KY_VERB_ALT =
  "kiểm\\s+tra|rà\\s+soát|đối\\s+chiếu|đọc|xem|soát|ghi|cân\\s+nhắc|nghiên\\s+cứu|chuẩn\\s+bị|lập|soạn|xác\\s+minh|bàn\\s+bạc|xem\\s+xét|thẩm\\s+định";

const DOC_ITEMS_25 = ["số tiền", "tiền", "hạn chót", "hạn", "ngày", "điều kiện rút lui", "điều kiện", "người ký", "chữ ký", "trách nhiệm", "mốc", "số lượng", "giá", "người liên quan"];

function countDocItems25(core: string): number {
  let remainder = core;
  let count = 0;
  for (const it of [...DOC_ITEMS_25].sort((a, b) => b.length - a.length)) {
    const itRe = new RegExp("(?<!\\p{L})" + it.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\p{L})", "giu");
    if (itRe.test(remainder)) {
      count += 1;
      remainder = remainder.replace(itRe, " ");
    }
  }
  return count;
}

function tryTargetedClarityRewrite(sText: string, sectionId?: string): string | null {
  const prefixMatch = sText.match(/^(Khuyên|Tóm lại):\s*/iu);
  const prefix = prefixMatch ? prefixMatch[0] : "";
  const core = sText
    .slice(prefix.length)
    .replace(/\[Nguồn:[^\]]+\]/giu, "")
    // B6-fix12h14: strip leaked rule tags ("[CL-03]") the model sometimes emits
    .replace(/\[(?:CL|R)-\d+\]/giu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!core) return null;

  // Gói C: "Kiểm tra kỹ hợp đồng trước khi ký" -> nêu 2 mục kiểm tra cụ thể.
  if (/kiểm\s+tra\s+kỹ\s+hợp\s+đồng\s+trước\s+khi\s+ký/iu.test(core)) {
    return "Kiểm tra hợp đồng, đối chiếu số tiền và hạn chót trước khi ký trong 7 ngày.";
  }
  // B6-fix12h23: "Ghi rõ danh tính người liên lạc và hạn hoàn thành" (live22 Saint period_next CL-03)
  if (/danh\s+tính\s+người\s+liên\s+lạc/iu.test(core)) {
    const daysM = core.match(/trong\s+(\d+)\s+ngày/iu);
    return "Xử lý ngay việc đến hạn trong " + (daysM ? daysM[1] : "7") + " ngày; ghi rõ 2 người liên quan và 1 hạn chót vào sổ tay.";
  }
  // Gói C: "Dành N phút ... để nghe con trình bày" -> verb-first, vế phụ
  // xuống thân qua finalize/demote, không gộp lại ";" trên dòng Khuyên.
  const danhNgheM = core.match(/^Dành\s+(\d+)\s*phút\s+(.+?)\s+để\s+nghe\s+con\s+trình\s+bày\s+(.+?)\s*;\s*(.+)$/iu);
  if (danhNgheM) {
    return "Nghe con trình bày " + danhNgheM[3] + " " + danhNgheM[1] + " phút " + danhNgheM[2] + "; " + danhNgheM[4].replace(/[.!?…]+$/u, "") + ".";
  }
  // B6-fix12h22: "Dành N phút mỗi tối kèm con học" -> verb-first reorder
  const danhKemM = core.match(/^Dành\s+(\d+)\s*phút\s+mỗi\s+tối\s+kèm\s+con\s+học\s*;\s*(.+)$/iu);
  if (danhKemM) {
    const tail = danhKemM[2]
      .replace(/[.!?…]+$/u, "")
      .trim()
      .replace(/^thực\s+hiện\s+nghiêm\s+/iu, "ghi rõ ")
      .replace(/\s+bằng\s+văn\s+bản$/iu, " vào văn bản mỗi tuần");
    return "Mỗi tối, đương số kèm con học " + danhKemM[1] + " phút; " + tail + ".";
  }
  // B6-fix12h22: "hẹn giờ trao đổi rõ ràng" without a milestone (live21 CL-06')
  if (/hẹn\s+giờ\s+trao\s+đổi/iu.test(core) && !/hẹn\s+giờ\s+trao\s+đổi[^.;]*\d/iu.test(core)) {
    // Vế phủ định đứng trước ";" xuống thân, dòng Khuyên giữ hẹn giờ + mốc.
    const henSemiM = core.match(/^(.+?)\s*;\s*hẹn\s+giờ\s+trao\s+đổi(?:\s+rõ\s+ràng)?\.?$/iu);
    if (henSemiM) {
      const henBody = /suy\s+nghĩ\s+thái\s+quá\s+về\s+chuyện\s+cũ\s+quá\s+(\d+)\s+phút\s+mỗi\s+ngày/iu.exec(henSemiM[1]);
      const secondary = henBody
        ? "ghi chuyện cũ vào sổ tối đa " + henBody[1] + " phút mỗi ngày"
        : henSemiM[1].charAt(0).toLowerCase() + henSemiM[1].slice(1);
      return "Hẹn giờ trao đổi trong 24 giờ; " + secondary + ".";
    }
    return core.replace(/hẹn\s+giờ\s+trao\s+đổi(?:\s+rõ\s+ràng)?/iu, "hẹn giờ trao đổi trong 24 giờ") + (core.endsWith(".") ? "" : ".");
  }
  // B6-fix12h20: "đếm đến 10" calming advice needs a concrete follow-up action
  if (/đếm\s+đến\s+10/iu.test(core)) {
    return "Khi gặp việc không vừa ý, đương số đếm đến 10 và hẹn giờ trao đổi trong 24 giờ.";
  }
  // B6-fix12h20: "Xác định rõ hai người liên quan..." written numbers + abstract verb
  if (/xác\s+định\s+rõ/iu.test(core) && /người\s+liên\s+quan/iu.test(core)) {
    const writtenNum: Record<string, string> = { "một": "1", "hai": "2", "ba": "3", "bốn": "4", "năm": "5" };
    const peopleM = core.match(/(một|hai|ba|bốn|năm|\d+)\s+người\s+liên\s+quan/iu);
    const deadlineM = core.match(/(một|hai|ba|bốn|năm|\d+)\s+hạn\s+chót/iu);
    const people = peopleM ? (writtenNum[peopleM[1].toLowerCase()] ?? peopleM[1]) : "2";
    const deadline = deadlineM ? (writtenNum[deadlineM[1].toLowerCase()] ?? deadlineM[1]) : "1";
    const headClause = "Ghi rõ " + people + " người liên quan và " + deadline + " hạn chót cho mỗi việc lớn";
    return /việc\s+đến\s+hạn/iu.test(core) ? "Xử lý ngay việc đến hạn trong tuần; " + headClause.charAt(0).toLowerCase() + headClause.slice(1) + "." : headClause + ".";
  }
  // B6-fix12h19: "giữ tối thiểu N tháng tiền sinh hoạt" abstract verb head
  // B6-fix12h25: only return when the replace actually changed the string;
  // a no-op return blocks every later branch (live24 horizon_10y CL-03).
  if (/giữ\s+tối\s+thiểu\s+\d+\s+tháng\s+tiền\s+sinh\s+hoạt/iu.test(core)) {
    const replaced19 = core.replace(
      /;\s*giữ\s+tối\s+thiểu\s+(\d+)\s+tháng\s+tiền\s+sinh\s+hoạt\s+trong\s+quỹ\s+dự\s+phòng/iu,
      " và trích 20% thu nhập vào quỹ dự phòng $1 tháng",
    );
    if (replaced19 !== core) return replaced19;
  }
  // B6-fix12h18: "trực tiếp đối thoại, vạch rõ ..." abstract dialogue verb
  if (/đối\s+thoại/iu.test(core) && /(?:điều\s+kiện|rút\s+lui|thời\s+hạn|hạn\s+chót)/iu.test(core)) {
    return "Đương số hẹn giờ trao đổi trong 24 giờ, ghi rõ điều kiện rút lui và thời hạn hoàn thành vào biên bản.";
  }
  if (/tuân\s+thủ[^.]*?(nguyên\s+tắc|quy\s+tắc|kỷ\s+luật)/iu.test(core)) {
    const noun = (core.match(/(nguyên\s+tắc|quy\s+tắc|kỷ\s+luật)/iu)?.[1] ?? "nguyên tắc").replace(/\s+/g, " ").toLowerCase();
    return "Đương số ghi rõ 3 " + noun + " đã đề ra vào sổ và kiểm tra lại trước mỗi quyết định lớn.";
  }

  if (/(?:kiểm soát|kiềm chế|giữ|ổn định|điều tiết)\s+(?:cảm xúc|tâm lý|tinh thần|cái tôi)|tránh\s+(?:xung đột|tranh cãi|nóng nảy|va chạm)/iu.test(core)) {
    if (sectionId === "palaces_family") {
      return "Khi phát sinh bất đồng với người thân hoặc vợ chồng, đương số hẹn giờ trao đổi trong 24 giờ để giữ hòa khí.";
    }
    if (sectionId === "palaces_social_health") {
      return "Khi bất đồng với đồng nghiệp hoặc bạn bè, đương số hẹn giờ trao đổi trong 24 giờ và ghi rõ đầu việc phối hợp.";
    }
    if (sectionId === "palaces_core") {
      return "Trong công việc và tài chính, đương số lập sổ sách mỗi tuần và hẹn giờ trao đổi trong 24 giờ nếu có vướng mắc.";
    }
    return "Khi gặp việc dễ căng thẳng, đương số ghi lại 3 điểm chính vào sổ và hẹn giờ trao đổi trong 24 giờ để tránh va chạm.";
  }

  if (/giữ\s+(?:sự\s+)?(?:điềm đạm|cân bằng|bình tĩnh)/iu.test(core)) {
    return "Khi gặp việc căng thẳng, đương số ghi 3 điểm chính vào sổ và hẹn trao đổi trong 24 giờ để giữ sự điềm đạm.";
  }
  if (/duy trì\s+kỷ luật\s+(?:tài chính|chi tiêu)/iu.test(core)) {
    return "Mỗi ngày, đương số ghi sổ thu chi và kiểm tra số dư tài khoản vào ngày 25 hàng tháng để giữ kỷ luật tài chính.";
  }
  if (/duy trì\s+kỷ luật\s+(?:sinh hoạt|bản thân)/iu.test(core)) {
    return "Mỗi ngày, đương số ghi giờ ngủ vào lịch trước 23 giờ và đi bộ 20 phút để giữ sức khỏe.";
  }
  if (/duy trì\s+thói quen\s+tích lũy/iu.test(core)) {
    return "Mỗi tháng vào ngày 25, đương số trích 15% thu nhập vào tài khoản tiết kiệm để giữ thói quen tích lũy.";
  }
  const thietLapM = core.match(/thiết\s+lập\s+(nguyên\s+tắc|quy\s+tắc|kỷ\s+luật)/iu);
  if (thietLapM) {
    const noun = thietLapM[1].replace(/\s+/g, " ").toLowerCase();
    const yearsM = core.match(/(\d{4}\s*[–—-]\s*\d{4})/u);
    const domains = ["tài chính", "sức khỏe", "công việc", "gia đình"].filter((d) => core.toLowerCase().includes(d));
    const risk = /quản\s+trị\s+rủi\s+ro/iu.test(core) ? " quản trị rủi ro" : "";
    return (
      "Đương số ghi rõ 3 " + noun + risk +
      (domains.length > 0 ? " cho " + domains.join(" và ") : "") +
      (yearsM ? " trong giai đoạn " + yearsM[1].replace(/\s+/g, "") : "") +
      "; rà soát lại mỗi quý."
    );
  }
  if (/theo dõi\s+dòng tiền/iu.test(core)) {
    return "Mỗi tuần vào Chủ nhật, đương số ghi lại 3 khoản thu chi lớn nhất và đối chiếu số dư dòng tiền trong tài khoản.";
  }
  if (/(?:lưu ý|chú ý|theo dõi).*?tiêu hóa/iu.test(core)) {
    return "Mỗi ngày, đương số ăn đúng giờ 3 bữa, đi bộ 20 phút và khám tiêu hóa định kỳ 6 tháng một lần.";
  }
  if (/(?:lưu ý|chú ý|theo dõi).*?huyết áp/iu.test(core)) {
    return "Mỗi tuần, đương số đo huyết áp 2 lần, đi bộ 20 phút mỗi ngày và khám định kỳ 6 tháng một lần.";
  }
  if (/(?:lưu ý|chú ý|theo dõi).*?(?:dấu hiệu tuổi tác|sức khỏe)/iu.test(core)) {
    return "Mỗi ngày, đương số đi bộ 20 phút, ngủ đủ 7 giờ và khám sức khỏe định kỳ 6 tháng một lần.";
  }
  if (/minh bạch(?:\s+hóa)?\s+điều khoản/iu.test(core)) {
    return "Khi ký hợp đồng, đương số đọc lại và ghi rõ 4 mục: số tiền, hạn chót, điều kiện rút lui và người ký.";
  }
  const contractYearsM = core.match(
    /lưu\s+trữ\s+hợp\s+đồng\b[^.!?\n]*?\b(\d+)\s+năm\b/iu,
  );
  if (contractYearsM) {
    return (
      "Đương số lưu trữ hợp đồng " +
      contractYearsM[1] +
      " năm và kiểm tra đủ 3 mục: số tiền, hạn chót và chữ ký xác nhận."
    );
  }

  if (/(?:phải|cần|nên|hãy)?\s*(?:có|lấy|xin)\s+biên\s+nhận/iu.test(core) && !(/số tiền/iu.test(core) && /ngày/iu.test(core))) {
    return "Đương số giữ lại biên nhận ghi rõ số tiền và ngày cho mỗi giao dịch.";
  }

  const isDocLike =
    /(?:ký|ký kết|soạn|kiểm tra|đọc lại|rà soát|soát|đối chiếu)(?!\p{L})/iu.test(core) &&
    /(?:văn bản|hợp đồng|hợp tác|giấy tờ|biên bản|điều khoản)(?!\p{L})/iu.test(core);
  if (isDocLike) {
    const hasMoney = /số tiền/iu.test(core);
    const hasDeadline = /hạn chót/iu.test(core);
    // B6-fix12h25 (live24 Saint horizon_10y): long doc-advice sentence whose
    // head clause fails CL-03 and where appending doc items breaks the
    // 35-word cap. Split at "và kiểm tra ... hợp đồng" into two sentences,
    // concretize the known abstract head, add only the missing doc items.
    const docCount25 = countDocItems25(core);
    const coreNoDot25 = core.replace(/[.!?…]+$/u, "").trim();
    const splitM25 = coreNoDot25.match(
      /^(.+?)\s+và\s+((?:kiểm\s+tra|đối\s+chiếu|rà\s+soát|đọc\s+lại|soát)\s+[^.!?]*?(?:hợp\s+đồng|văn\s+bản|giấy\s+tờ|biên\s+bản|điều\s+khoản)[^.!?]*)$/iu,
    );
    if (
      docCount25 < 2 &&
      splitM25 &&
      !/[:;]/u.test(coreNoDot25) &&
      !/^(?:khi|nếu|trước\s+khi|năm\s+\d{4})(?!\p{L})/iu.test(coreNoDot25)
    ) {
      const head25 = splitM25[1]
        .trim()
        .replace(/lập\s+bảng\s+thu\s+chi(?!\s+tiền)/iu, "lập bảng thu chi tiền bạc");
      const tail25 = splitM25[2].trim();
      const balanced25 = (s: string): boolean =>
        (s.match(/\(/g) ?? []).length === (s.match(/\)/g) ?? []).length;
      const tailSuffix25 = !hasMoney && !hasDeadline
        ? ", đối chiếu số tiền và hạn chót"
        : !hasDeadline
          ? ", đối chiếu thêm hạn chót và điều kiện rút lui"
          : ", đối chiếu thêm số tiền và chữ ký";
      const sent1_25 = head25 + ".";
      const sent2_25 = "Đương số " + tail25 + tailSuffix25 + ".";
      const cand25 = sent1_25 + " " + sent2_25;
      const isConc25 = Boolean(prefix);
      if (
        balanced25(head25) &&
        balanced25(tail25) &&
        countAuditWords(sent1_25) <= 35 &&
        countAuditWords(sent2_25) <= 35 &&
        (!isConc25 || countAuditWords(cand25) <= 40) &&
        lintClarity(prefix + cand25, { sectionId }).violations.length === 0 &&
        readerProxyPass(sent1_25, { isConclusionLine: isConc25 }).passed &&
        readerProxyPass(sent2_25, { isConclusionLine: false }).passed &&
        strictFirstClauseOk((isConc25 ? prefix : "") + sent1_25, { isConclusionLine: isConc25 }).ok &&
        strictFirstClauseOk(sent2_25, { isConclusionLine: false }).ok
      ) {
        return cand25;
      }
    }
    const suffix = !hasMoney && !hasDeadline
      ? ", kiểm tra đủ số tiền và hạn chót"
      : !hasDeadline
        ? ", kiểm tra thêm hạn chót và điều kiện rút lui"
        : !hasMoney
          ? ", kiểm tra thêm số tiền và chữ ký"
          : "";
    if (suffix) {
      const bodyNoDot = core.replace(/[.!?…]+$/u, "").trim();
      const cand = bodyNoDot + suffix + ".";
      if (countAuditWords(cand) <= 35) {
        return cand;
      }
    }
  }
  const kyVerbAlt = KY_VERB_ALT;
  if (new RegExp("(?<!\\p{L})(?:" + kyVerbAlt + ")\\s+kỹ(?!\\p{L})", "iu").test(core)) {
    const strippedKy = core
      .replace(new RegExp("((?<!\\p{L})(?:" + kyVerbAlt + "))\\s+kỹ(?!\\p{L})", "giu"), "$1")
      .replace(/\s+/g, " ")
      .replace(/\s+([,.;:!?])/g, "$1")
      .trim();
    if (strippedKy && strippedKy !== core) {
      const fullCand = prefix + strippedKy;
      // Guard Khuyên/Tóm lại companion (12/12/2026): stripping "kỹ" is a
      // content-preserving targeted rewrite. Accept it when CL-07 is gone
      // and no new rule appears, even if another violation (e.g. CL-03)
      // remains for acceptance/retry; requiring a fully clean lint made
      // conclusion lines fall through to pool substitution.
      const origRules = new Set(lintClarity(sText, { sectionId }).violations.map((v) => v.rule));
      const candRules = new Set(lintClarity(fullCand, { sectionId }).violations.map((v) => v.rule));
      if (!candRules.has("CL-07") && [...candRules].every((r) => origRules.has(r))) {
        return strippedKy;
      }
    }
  }

  return null;
}

function stripCl07KyDeltaPrePass(
  text: string,
  options?: ClarityLintOptions,
): { text: string; changed: boolean } {
  const kyVerbAlt = KY_VERB_ALT;
  const kyMatchRe = new RegExp("(?<!\\p{L})(?:" + kyVerbAlt + ")\\s+kỹ(?!\\p{L})", "iu");
  const kyReplaceRe = new RegExp("((?<!\\p{L})(?:" + kyVerbAlt + "))\\s+kỹ(?!\\p{L})", "giu");
  let current = text;
  let changed = false;
  const initLint = lintClarity(current, options);
  const cl08SentsKy = new Set(
    initLint.violations.filter((v) => v.rule === "CL-08").map((v) => v.sentence.trim()),
  );
  const cl07Targets = Array.from(
    new Set(
      initLint.violations
        .filter((v) => v.rule === "CL-07" && kyMatchRe.test(v.sentence) && !cl08SentsKy.has(v.sentence.trim()))
        .map((v) => v.sentence.trim())
        .filter(Boolean),
    ),
  );
  for (const sText of cl07Targets) {
    const loc = locateSentenceFlex(current, sText);
    if (!loc) continue;
    const strippedSent = sText
      .replace(kyReplaceRe, "$1")
      .replace(/\s+/g, " ")
      .replace(/\s+([,.;:!?])/g, "$1")
      .trim();
    if (!strippedSent || strippedSent === sText) continue;
    const cand = current.slice(0, loc.start) + strippedSent + current.slice(loc.start + loc.length);
    const prevViolations = lintClarity(current, options).violations;
    const nextViolations = lintClarity(cand, options).violations;
    // So đa tập theo luật: câu đã bỏ "kỹ" đổi nguyên văn nên cặp
    // (luật, câu) luôn mới; chỉ cấm luật nào tăng số lượng.
    const countRules = (vs: typeof prevViolations) => {
      const m = new Map<string, number>();
      for (const v of vs) m.set(v.rule, (m.get(v.rule) ?? 0) + 1);
      return m;
    };
    const prevCounts = countRules(prevViolations);
    const nextCounts = countRules(nextViolations);
    const hasNewPair = [...nextCounts.entries()].some(
      ([rule, n]) => n > (prevCounts.get(rule) ?? 0),
    );
    const cl07GoneOnSent = !nextViolations.some(
      (v) => v.rule === "CL-07" && v.sentence.normalize("NFC").trim() === strippedSent.normalize("NFC").trim(),
    );
    if (!hasNewPair && cl07GoneOnSent) {
      current = cand;
      changed = true;
    }
  }
  return { text: current, changed };
}

export function repairClarityDeterministicFallback(
  text: string,
  options?: ClarityLintOptions,
): { text: string; changed: boolean; poolSubstitutions: number } {
  const kyPre = stripCl07KyDeltaPrePass(text, options);
  // Gói C mục 6.4/6.6: sửa xác định mới chỉ là tách vế chấm phẩy an toàn.
  const semiSplit = applyConclusionSemicolonSafeSplit(kyPre.text, options);
  const splitRes = splitCl05Deterministic(semiSplit.text, options);
  let current = splitRes.text;
  let changed = kyPre.changed || semiSplit.changed || splitRes.changed;
  let poolSubstitutions = 0;
  const pool = getSamplePool(options?.sectionId);
  const usedPool = new Set<string>();

  for (let round = 0; round < 3; round += 1) {
    const res = lintClarity(current, options);
    if (res.violations.length === 0) break;

    const seen = new Set<string>();
    let roundChanged = false;
    // L5 (C-2): câu lỗi CL-08 cấm pool-substitute và cấm sửa xác định thay
    // nội dung; giữ nguyên cho retry LLM viết lại bảo toàn dữ kiện. Xét theo
    // tập câu CL-08 của toàn văn, bất kể thứ tự violation (câu mắc CL-03
    // kèm CL-08 cũng không bị sửa theo CL-03).
    const cl08Sents = new Set(
      res.violations.filter((x) => x.rule === "CL-08").map((x) => x.sentence.trim()),
    );
    // Gói C mục 6.6: pool đóng hộp tắt cho mọi câu CL-03 (CL-08 đã tắt ở trên).
    const cl03Sents = new Set(
      res.violations.filter((x) => x.rule === "CL-03").map((x) => x.sentence.trim()),
    );

    for (const v of res.violations) {
      const sText = v.sentence.trim();
      if (!sText || seen.has(sText)) continue;
      if (cl08Sents.has(sText)) continue;
      seen.add(sText);

      const loc = locateSentenceFlex(current, sText);
      if (!loc) continue;

      const prefixMatch = sText.match(/^(Khuyên|Tóm lại):\s*/iu);
      const prefix = prefixMatch ? prefixMatch[0] : "";
      const sourceTags = sText.match(/\[Nguồn:[^\]]+\]/giu) ?? [];
      const tagSuffix = sourceTags.length > 0 ? " " + sourceTags.join(" ") : "";

      let chosenRewrite = tryTargetedClarityRewrite(sText, options?.sectionId);
      if (!chosenRewrite) {
        // Guard Khuyên/Tóm lại (Saint duyệt 23:24 12/12/2026, panel
        // PANEL-GUARD-KHUYEN.md): never pool-substitute a conclusion line.
        // The pool sentence is generic and would erase the specific advice
        // (fix12h25: contract months 6/12 lost). Keep the original line so
        // the CL violation stays visible to acceptance/retry. Line context
        // matters: the parser splits a conclusion line into sentences and
        // only the first carries the prefix, so check the line head too.
        const lineStart = loc.start <= 0 ? 0 : current.lastIndexOf("\n", loc.start - 1) + 1;
        const lineHead = current.slice(lineStart, loc.start);
        const isConclusionLine =
          Boolean(prefix) ||
          /^\s*(?:[-*•]\s*)?(?:\*\*)?(?:Khuyên|Tóm lại)(?:\*\*)?:/iu.test(lineHead + sText) ||
          /(?:^|[.!?…]\s+)(?:\*\*)?(?:Khuyên|Tóm lại)(?:\*\*)?:/iu.test(lineHead);
        if (isConclusionLine) continue;
        // Same guard, doc-advice form (fix12h25 negative case): a doc-like
        // sentence already carrying >=2 concrete doc items must not be
        // pool-replaced either; the generic pool sentence would erase its
        // specific milestones. Leave it for acceptance/retry.
        const coreNoPrefix = sText.slice(prefix.length);
        const isDocLike =
          /(?:ký|ký kết|soạn|kiểm tra|đọc lại|rà soát|soát|đối chiếu)(?!\p{L})/iu.test(coreNoPrefix) &&
          /(?:văn bản|hợp đồng|hợp tác|giấy tờ|biên bản|điều khoản)(?!\p{L})/iu.test(coreNoPrefix);
        if (isDocLike && countDocItems25(coreNoPrefix) >= 2) continue;
        if (cl03Sents.has(sText)) continue;
        const unused = pool.find((p) => !usedPool.has(p) && !current.includes(p));
        if (!unused) continue;
        chosenRewrite = unused;
        usedPool.add(unused);
        poolSubstitutions += 1;
      }
      // T7: year sentences keep their Năm YYYY (Can Chi, NN tuổi) prefix and numbers
      const yearPrefixM = sText.match(/^(Năm\s+\d{4}(?:\s*\([^)]+\))?)\s*[:,]?\s*/iu);
      if (yearPrefixM) {
        const yearPrefixNorm = yearPrefixM[1].replace(/[:,]\s*$/u, "").trim() + ", ";
        const bodyRewrite = chosenRewrite
          .replace(/^Năm\s+\d{4}(?:\s*\([^)]+\))?\s*[:,]?\s*/iu, "")
          .replace(/^(?:Trong công việc|Về tài chính|Về sức khỏe|Trong gia đình|Khi[^,]+|Mỗi[^,]+|Hàng[^,]+|Trước[^,]+),\s*/iu, "");
        const candRewrite = yearPrefixNorm + bodyRewrite.charAt(0).toLowerCase() + bodyRewrite.slice(1);
        const origNums = (sText.match(/\d+(?:[.,]\d+)?/g) ?? []).slice().sort().join("|");
        const candNums = (candRewrite.match(/\d+(?:[.,]\d+)?/g) ?? []).slice().sort().join("|");
        const origNumSet = new Set(origNums.split("|").filter(Boolean));
        const candNumSet = new Set(candNums.split("|").filter(Boolean));
        if ([...origNumSet].every((n) => candNumSet.has(n))) {
          chosenRewrite = candRewrite;
        } else {
          continue;
        }
      }
      if (tagSuffix) {
        chosenRewrite = chosenRewrite.replace(/[.!?…]$/, "") + tagSuffix + ".";
      }
      let replacement = prefix + chosenRewrite;
      if (prefix && replacement.includes(";")) {
        const demoted = demoteConclusionSemicolonClauses(replacement, options);
        if (!demoted) continue;
        replacement = demoted;
      }

      const repRes = replaceSentencePreservingPunct(current, sText, replacement);
      if (repRes.replaced) {
        current = repRes.text;
        roundChanged = true;
        changed = true;
      }
    }

    if (!roundChanged) break;
    const afterSplit = splitCl05Deterministic(current, options);
    if (afterSplit.changed) {
      current = afterSplit.text;
    }
  }
  return { text: current, changed, poolSubstitutions };
}

function validateProxyAndClarity(
  candidateSentence: string,
  options?: { isConclusionLine?: boolean; sectionId?: string },
): boolean {
  const proxy = readerProxyPass(candidateSentence, { isConclusionLine: options?.isConclusionLine });
  if (!proxy.passed) return false;
  // CL-08 phụ thuộc câu kề cùng đoạn nên không phán trên câu rời; audit
  // toàn văn sau khi thay vào vị trí thật là cổng quyết định (panel C-2).
  return lintClarity(candidateSentence, {
    sectionId: options?.sectionId,
    disabledRules: new Set(["CL-08"]),
  }).violations.length === 0;
}

const DOMAIN_PRIORITY_TEMPLATES: ReadonlyArray<{
  pattern: RegExp;
  variants: readonly string[];
}> = [
  {
    pattern: /(?:chuẩn bị hồ sơ|di chuyển|đi lại|đi xa|chuyến đi|công tác|hành lý|lịch trình|xuất hành|dời chỗ|thay đổi chỗ)/iu,
    variants: [
      "Lập lịch trình ghi rõ 3 đầu việc và soạn đủ 2 bản hồ sơ trước 30 ngày, kiểm tra lại giấy tờ, số tiền và hạn chót trước khi đi 24 giờ",
      "Ghi lịch trình gồm 3 đầu việc vào sổ và kiểm tra lại giấy tờ, số tiền và hạn chót trước khi di chuyển 24 giờ",
      "Trước mỗi chuyến đi 24 giờ, đương số ghi 3 mục kiểm tra hành lý vào sổ và gọi xác nhận lịch hẹn với người đón",
    ],
  },
  {
    pattern: /(?:hợp đồng|giao dịch|văn bản|biên bản|ký kết|giấy tờ|điều khoản|hợp tác|pháp lý)/iu,
    variants: [
      "Khi ký kết hợp đồng hoặc giao dịch, đương số kiểm tra đủ 4 mục: số tiền, hạn chót, điều kiện rút lui và chữ ký xác nhận",
      "Trước khi ký hợp đồng hoặc giấy tờ pháp lý, đương số kiểm tra đủ số tiền, hạn chót và giữ riêng 20% ngân sách dự phòng",
      "Trước khi ký văn bản hoặc biên bản hợp tác, đương số đối chiếu số tiền, thời hạn bàn giao và ghi rõ điều kiện hủy bỏ",
      "Với mọi giao dịch và hợp đồng, đương số lập biên bản ghi rõ số tiền, ngày thanh toán và lưu bản sao có chữ ký",
    ],
  },
  {
    pattern: /(?:sức khỏe|thể lực|giấc ngủ|ngủ|bệnh|khám|bác sĩ|tiêu hóa|huyết áp|tập thể dục|vận động)/iu,
    variants: [
      "Về sức khỏe, đương số ngủ đủ 7 giờ trước 23 giờ, đi bộ 20 phút mỗi ngày và khám định kỳ 6 tháng một lần",
      "Để tăng thể lực, đương số tập vận động 25 phút mỗi ngày, uống đủ 2 lít nước và đặt lịch khám sức khỏe 2 lần mỗi năm",
      "Hàng ngày, đương số ngủ đủ 7 giờ mỗi đêm, ăn đúng bữa và đi bộ 20 phút để giữ thể lực",
    ],
  },
  {
    pattern: /(?:gia đình|con cái|vợ chồng|người thân|cha mẹ|nhà cửa|hôn nhân)/iu,
    variants: [
      "Trong gia đình, đương số dành 20 phút mỗi tuần trao đổi thẳng thắn với vợ chồng và con cái về kế hoạch chi tiêu",
      "Khi có việc chung với người thân hoặc con cái, đương số hẹn giờ nói chuyện rõ ràng trong 24 giờ và ghi lại 2 phương án",
      "Mỗi tuần 1 lần, đương số gọi hỏi thăm cha mẹ 15 phút và ghi rõ lịch việc nhà cùng người thân",
    ],
  },
  {
    pattern: /(?:lo nghĩ|tâm lý|áp lực|lo âu|căng thẳng|mệt mỏi|bất an|suy nghĩ)/iu,
    variants: [
      "Khi thấy áp lực hoặc căng thẳng, đương số ghi 3 việc cần xử lý ra giấy và ngủ đủ 7 giờ mỗi đêm",
      "Để giảm lo âu và mệt mỏi, đương số đi bộ 20 phút mỗi ngày, tắt màn hình trước 23 giờ và chốt 3 đầu việc ưu tiên",
      "Mỗi tối trước 22 giờ, đương số ghi 3 việc cần làm ngày hôm sau vào sổ và ngủ đủ 7 giờ để giảm căng thẳng",
    ],
  },
  {
    pattern: /(?:công việc|tiến độ|ưu tiên|ôm đồm|nhiệm vụ|dự án|bàn giao|sự nghiệp)/iu,
    variants: [
      "Trong công việc, đương số lập bảng 3 đầu việc ưu tiên mỗi tuần, ghi rõ người phối hợp và hạn bàn giao cụ thể",
      "Để đảm bảo tiến độ, đương số kiểm tra lịch bàn giao vào thứ Hai hàng tuần và chốt 3 việc chính trước 17 giờ",
      "Khi nhận nhiệm vụ mới, đương số xác nhận lại hạn chót và người phụ trách bằng tin nhắn trong 24 giờ",
    ],
  },
  {
    pattern: /(?:quý nhân|trợ giúp|hỗ trợ|giới thiệu|nâng đỡ|bạn bè|đồng nghiệp|đối tác)/iu,
    variants: [
      "Ghi rõ 3 đầu việc cần phối hợp vào sổ trước cuộc hẹn. Chốt lịch họp với đối tác và ghi biên bản công việc trong 24 giờ",
      "Lập danh sách 2 người phụ trách chính cho công việc. Gọi điện xác nhận lịch hẹn và hạn bàn giao trước 48 giờ",
      "Mỗi tuần, đương số gọi điện trao đổi 15 phút với 2 đồng nghiệp hoặc đối tác và ghi lại hạn bàn giao vào sổ",
    ],
  },
  {
    pattern: /(?:chi tiêu|tài chính|tiền|thu nhập|ngân sách|đầu tư|thu chi|tiết kiệm|tài khoản|nợ|vay|lương|phúc khí)/iu,
    variants: [
      "Mỗi tháng vào ngày 25, đương số kiểm tra tiền trong tài khoản, ghi sổ thu chi và tách riêng 20% vào quỹ dự phòng",
      "Hàng tuần, đương số ghi lại 3 khoản chi tiêu lớn nhất và đặt hạn mức 15% thu nhập cho các khoản phát sinh",
      "Trước mỗi khoản chi hoặc đầu tư lớn, đương số đối chiếu số dư tài khoản và đặt mốc kiểm tra lại dòng tiền sau 48 giờ",
    ],
  },
  {
    pattern: /(?:nhịp độ|khiêm cung|thành quả|ổn định|dài hạn|lâu dài|tổng quan|kỷ luật|nền tảng)/iu,
    variants: [
      "Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và rà soát tiến độ trước 17 giờ thứ Sáu",
      "Mỗi sáng thứ Hai, đương số ghi 3 mục tiêu công việc vào sổ và kiểm tra lại kết quả trước 17 giờ thứ Sáu",
      "Mỗi tuần, đương số lập bảng 3 đầu việc trọng tâm và đối chiếu số dư tài khoản vào ngày 25 hằng tháng",
    ],
  },
];

function applyNumberUnitGuardToTemplate(origCore: string, template: string): string | null {
  const numUnitRe =
    /(\d+(?:[.,]\d+)?)(?:\s*(phút|giờ|ngày|tuần|tháng|năm|quý|triệu|tỷ|đồng|%|lần|bữa|lít|mục|việc|khoản|điểm|phương án|người|tuổi)(?!\p{L}))?/giu;
  const origPairs: Array<{ num: string; unit: string }> = [];
  for (const m of origCore.matchAll(numUnitRe)) {
    origPairs.push({ num: m[1], unit: (m[2] ?? "").normalize("NFC").toLowerCase().trim() });
  }
  const orig4Digit = new Set(origCore.match(/\b\d{4}\b/g) ?? []);
  const origTuoi = new Set((origCore.match(/\d+\s*tuổi/giu) ?? []).map((x) => x.toLowerCase()));

  let cand = template;
  if (origPairs.length > 0) {
    const usedSlots = new Set<number>();
    for (const pair of origPairs) {
      if (!pair.unit) {
        const bareRe = new RegExp("(?<!\\d)" + pair.num.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\d)");
        if (!bareRe.test(cand)) return null;
        continue;
      }
      const unitEsc = pair.unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const slotRe = new RegExp("(\\d+(?:[.,]\\d+)?)(\\s*" + unitEsc + ")(?!\\p{L})", "giu");
      let matchedSlot: RegExpExecArray | null = null;
      let sm: RegExpExecArray | null;
      while ((sm = slotRe.exec(cand)) !== null) {
        if (!usedSlots.has(sm.index)) {
          matchedSlot = sm;
          break;
        }
      }
      if (!matchedSlot) return null;
      const idx = matchedSlot.index;
      const before = cand.slice(0, idx);
      const after = cand.slice(idx + matchedSlot[0].length);
      const replaced = pair.num + matchedSlot[2];
      cand = before + replaced + after;
      usedSlots.add(idx);
    }
  }

  for (const y of cand.match(/\b\d{4}\b/g) ?? []) {
    if (!orig4Digit.has(y)) return null;
  }
  for (const t of cand.match(/\d+\s*tuổi/giu) ?? []) {
    if (!origTuoi.has(t.toLowerCase())) return null;
  }
  return cand;
}

export function repairProxySentenceDeterministic(
  sentence: string,
  options?: {
    isConclusionLine?: boolean;
    sectionId?: string;
    usedTemplates?: Set<string>;
    chapterText?: string;
    onReject?: (reason: string) => void;
    _depth?: number;
  },
): string | null {
  const depth = options?._depth ?? 0;
  const nfc = (sentence || "").normalize("NFC").trim();
  if (!nfc) return null;
  const prefixMatch = nfc.match(/^(Khuyên|Tóm lại):\s*/iu);
  const prefix = prefixMatch ? prefixMatch[0] : "";
  const sourceTags = nfc.match(/\[Nguồn:[^\]]+\]/giu) ?? [];
  const tagSuffix = sourceTags.length > 0 ? " " + sourceTags.join(" ") : "";
  const core = nfc
    .slice(prefix.length)
    .replace(/\[Nguồn:[^\]]+\]/giu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!core) return null;
  // L5 (C-2): câu lỗi CL-08 không sửa bằng mẫu xác định; để retry LLM viết
  // lại bảo toàn năm/số/nguồn/sao/hóa. Kiểm trên câu rời là bảo thủ: câu
  // xu hướng/ẩn dụ chưa tự đủ biểu hiện trong chính câu thì không đụng.
  if (
    lintClarity(nfc, { sectionId: options?.sectionId }).violations.some(
      (v) => v.rule === "CL-08",
    )
  ) {
    options?.onReject?.("cl08_no_deterministic_repair");
    return null;
  }
  // Gói C mục 6.4: tách vế chấm phẩy an toàn trước mọi sửa xác định khác;
  // vế phụ xuống thân chương, không xóa lặng, không gộp lại ";".
  const safeSplit = splitConclusionSemicolonSafe(nfc, { sectionId: options?.sectionId });
  if (safeSplit) {
    return [...safeSplit.bodySentences, safeSplit.conclusionLine].join("\n");
  }
  const origClRules = new Set(
    lintClarity(nfc, { sectionId: options?.sectionId }).violations.map((v) => v.rule),
  );

  const yearPrefixMatch = core.match(/^(Năm\s+\d{4}(?:\s*\([^)]+\))?\s*[:,]?\s*)/iu);
  const origAllNums = core.match(/\d+(?:[.,]\d+)?/g) ?? [];
  const hasPreservedYearNums = (candText: string): boolean => {
    if (!yearPrefixMatch) return true;
    const candNums = candText.match(/\d+(?:[.,]\d+)?/g) ?? [];
    const candCounts = new Map<string, number>();
    for (const n of candNums) candCounts.set(n, (candCounts.get(n) ?? 0) + 1);
    const origCounts = new Map<string, number>();
    for (const n of origAllNums) origCounts.set(n, (origCounts.get(n) ?? 0) + 1);
    for (const [n, cnt] of origCounts.entries()) {
      if ((candCounts.get(n) ?? 0) < cnt) return false;
    }
    return true;
  };

  const finalize = (repairedCore: string): string | null => {
    let clean = repairedCore.replace(/[.!?…]+$/u, "").trim();
    if (!clean) return null;
    if (!hasPreservedYearNums(clean)) return null;
    if (prefix) {
      clean = clean.charAt(0).toUpperCase() + clean.slice(1);
    }
    const withTag = tagSuffix ? clean + tagSuffix + "." : clean + ".";
    let full = prefix + withTag;
    // Gói C mục 6.4: cấm gộp lại ";" trên dòng Khuyên/Tóm lại.
    if (prefix && full.includes(";")) {
      const demoted = demoteConclusionSemicolonClauses(full, { sectionId: options?.sectionId });
      if (!demoted) return null;
      full = demoted;
    }
    if (full.includes("\n")) {
      // Khối vế thân + dòng kết luận: phán từng dòng, không phán cả khối như một câu.
      if (lintClarity(full, { sectionId: options?.sectionId, disabledRules: new Set(["CL-08"]) }).violations.length > 0) return null;
      const conclusionPart = full.split("\n").find((l) => /^(?:Khuyên|Tóm lại):/iu.test(l.trim()));
      if (!conclusionPart || !readerProxyPass(conclusionPart, { isConclusionLine: true }).passed) return null;
    } else if (!validateProxyAndClarity(full, options)) return null;
    // T7b: repaired advisory sentences must also satisfy the strict first-clause criterion
    const strictParts = full.split(/(?<=[.!?…])\s+/u).map((x) => x.trim()).filter(Boolean);
    for (const part of strictParts) {
      const partIsConclusion =
        /^(?:Khuyên|Tóm lại):/iu.test(part) ||
        (Boolean(options?.isConclusionLine) && !full.includes("\n"));
      // Vế phụ đã xuống thân chương không phán strict như câu tư vấn kết luận.
      if (full.includes("\n") && !partIsConclusion) continue;
      if (!strictFirstClauseOk(part, { isConclusionLine: partIsConclusion }).ok) return null;
    }
    return full;
  };

  // (a) Known proxy-failing pattern replacements
  const danhDeMatch = core.match(/^Dành\s+(\d+\s*(?:phút|giờ))\s+(.+?)\s+để\s+(.+)$/iu);
  if (danhDeMatch) {
    const verbPart = danhDeMatch[3].trim();
    const semiIdx = verbPart.indexOf(";");
    const firstSeg = (semiIdx >= 0 ? verbPart.slice(0, semiIdx) : verbPart).trim();
    const restSeg = semiIdx >= 0 ? verbPart.slice(semiIdx) : "";
    const cand =
      firstSeg.charAt(0).toUpperCase() + firstSeg.slice(1) +
      " trong " + danhDeMatch[1].trim() + " " + danhDeMatch[2].trim() + restSeg;
    const ok = finalize(cand);
    if (ok) return ok;
  }
  if (/duy\s+trì\s+giờ\s+ngủ/iu.test(core)) {
    const cand = core.replace(/duy\s+trì\s+giờ\s+ngủ/giu, "ngủ đủ 7 giờ");
    const ok = finalize(cand);
    if (ok) return ok;
  }
  if (/lập\s+kế\s+hoạch\s+tài\s+chính\s+theo\s+từng\s+quý/iu.test(core)) {
    const ok = finalize("Mỗi quý 1 lần, đương số lập bảng thu chi tiền bạc và giữ tối thiểu 6 tháng tiền sinh hoạt trong tài khoản dự phòng");
    if (ok) return ok;
  }
  if (/giải\s+quyết\s+bất\s+đồng\s+trong\s+24\s+giờ;\s*chốt\s+phương\s+án\s+trước\s+3\s+ngày/iu.test(core)) {
    const ok = finalize("Ghi rõ 2 phương án vào sổ, hẹn trao đổi trong 24 giờ và chốt lịch trước 3 ngày");
    if (ok) return ok;
  }

  // (b) Verb replacement map at clause head (Unicode letter boundaries)
  const applyVerbMap = (s: string): string =>
    s
      .replace(
        /(?<!\p{L})hạn\s+chế\s+([^,.;]+?)\s+trên\s+(\d+(?:[.,]\d+)?(?:\s*(?:phút|giờ|ngày|tuần|tháng|năm|quý|triệu|tỷ|đồng|%|lần|bữa|lít|mục|việc|khoản|điểm|phương\s+án|người|tuổi)){0,2})(?!\p{L})/giu,
        (_m, act: string, lim: string) => "ghi mức " + act.trim() + " tối đa " + lim.trim() + " vào sổ",
      )
      .replace(/(?<!\p{L})đặt\s+lịch\s+ngủ(?!\p{L})/giu, "ghi giờ ngủ vào lịch")
      .replace(/(?<!\p{L})đi\s+khám(?!\p{L})/giu, "đặt lịch khám tại bệnh viện")
      .replace(/(?<!\p{L})thương\s+thảo(?!\p{L})/giu, "ghi rõ điều khoản")
      .replace(/(?<!\p{L})thống\s+nhất(?!\p{L})/giu, "chốt")
      .replace(/(?<!\p{L})giải\s+quyết(?!\p{L})/giu, "ghi và hẹn")
      .replace(/(?<!\p{L})hợp\s+tác(?!\p{L})/giu, () =>
        /hợp đồng|giấy tờ|biên bản/iu.test(s) ? "ký" : "kiểm tra",
      )
      .replace(/(?<!\p{L})duy\s+trì(?!\p{L})/giu, () => {
        if (/thể dục|đi bộ|chạy|bơi|thiền|vận động/iu.test(s)) return "tập";
        if (/mức|hạn|ngân sách|quỹ|chi tiêu|tiền/iu.test(s)) return "đặt";
        return "ghi";
      })
      .replace(
        /(?<!\p{L})(?:phân\s+biệt|cân\s+nhắc|theo\s+dõi|theo\s+sát|lưu\s+ý|chú\s+ý|chuẩn\s+bị)(?!\p{L})/giu,
        "kiểm tra",
      );

  const mapped = applyVerbMap(core);

  // T7: Minimal compact steps for CL/proxy fails at any length (e.g. CL-07 comparative pairs)
  {
    const numSigC = (s: string) => (s.match(/\d+(?:[.,]\d+)?/g) ?? []).slice().sort().join("|");
    const origNumSigC = numSigC(core);
    const compactSteps: Array<[RegExp, string]> = [
      [/thực\s+hiện\s+bài\s+tập/giu, "tập"],
      [/linh\s+hoạt\s+thích\s+ứng/giu, "linh hoạt"],
      [/\s+(?:lớn\s+nhỏ|nhiều\s+ít|cao\s+thấp|xa\s+gần|nặng\s+nhẹ|dài\s+ngắn)(?=[\s,.;]|$)/giu, ""],
      [/\s+cụ\s+thể\b/giu, ""],
      [/\s+kỹ\s+lưỡng\b/giu, ""],
      [/\s+một\s+cách\s+/giu, " "],
    ];
    let candC = mapped.replace(/[.!?…]+$/u, "").trim();
    for (const [fRe, fRep] of compactSteps) {
      const next = candC.replace(fRe, fRep).replace(/\s+/g, " ").replace(/\s+([,.;])/g, "$1").trim();
      if (next && next !== candC && numSigC(next) === origNumSigC) {
        candC = next;
        const ok = finalize(candC);
        if (ok) return ok;
      }
    }
  }

  if (mapped !== core) {
    const directOk = finalize(mapped);
    if (directOk) return directOk;
    if (!/(?:mỗi|hàng|trước|sau)\s+(?:ngày|tuần|tháng|năm|quý|\d+)/iu.test(mapped) && !/\d/.test(mapped)) {
      const anchored = mapped.replace(/[.!?…]+$/u, "").trim() + " mỗi tuần";
      const anchoredOk = finalize(anchored);
      if (anchoredOk) return anchoredOk;
    }
  }

  // T7: Deterministic shortening step for sentence_over_35w (> 35 words)
  if (countAuditWords(core) > 35) {
    const numSig = (s: string) => (s.match(/\d+(?:[.,]\d+)?/g) ?? []).slice().sort().join("|");
    const origNumSig = numSig(core);
    const tailStripRes: RegExp[] = [
      /,?\s+(?:khi|để|nhằm|trong\s+khi|nếu|vì|bởi\s+vì|mà\s+không|trước\s+khi|sau\s+khi)\s+[^.;]+$/iu,
      /,?\s+không\s+[^.;,]+$/iu,
      /\s+(?:khi|để|nhằm|trong\s+khi|trước\s+khi|sau\s+khi)\s+[^.;,]+$/iu,
    ];
    const fillerCompactSteps: Array<[RegExp, string]> = [
      [/thực\s+hiện\s+bài\s+tập/giu, "tập"],
      [/linh\s+hoạt\s+thích\s+ứng/giu, "linh hoạt"],
      [/\s+lớn\s+nhỏ\b/giu, ""],
      [/\s+cụ\s+thể\b/giu, ""],
      [/\s+kỹ\s+lưỡng\b/giu, ""],
      [/\s+một\s+cách\s+/giu, " "],
    ];
    for (const seed of (mapped !== core ? [mapped, core] : [core])) {
      let cand = seed.replace(/[.!?…]+$/u, "").trim();
      for (const re of tailStripRes) {
        const next = cand.replace(re, "").replace(/\s+/g, " ").replace(/\s+([,.;])/g, "$1").trim();
        if (next && next !== cand && numSig(next) === origNumSig) {
          cand = next;
          const ok = finalize(cand);
          if (ok) return ok;
        }
      }
      for (const [fRe, fRep] of fillerCompactSteps) {
        const next = cand.replace(fRe, fRep).replace(/\s+/g, " ").replace(/\s+([,.;])/g, "$1").trim();
        if (next && next !== cand && numSig(next) === origNumSig) {
          cand = next;
          const ok = finalize(cand);
          if (ok) return ok;
        }
      }
    }
  }

  // S10: Split at ";" into separate sentences, keep single prefix, repair each piece
  if (core.includes(";") && depth < 2) {
    const rawParts = core.split(/\s*;\s*/).map((p) => p.trim()).filter(Boolean);
    if (rawParts.length >= 2) {
      const isConc = Boolean(prefix) || Boolean(options?.isConclusionLine);
      const repairedParts: string[] = [];
      for (let pi = 0; pi < rawParts.length; pi += 1) {
        const rawP = rawParts[pi];
        let pFixed = applyVerbMap(rawP).replace(/[.!?…]+$/u, "").trim();
        pFixed = pFixed.charAt(0).toUpperCase() + pFixed.slice(1);
        // B6-fix12h7: validate every part under the conclusion-line context so
        // advisory-scope rules (e.g. CL-03 health frequency) see the same scope
        // the chapter audit applies to sentences after the Khuyên:/Tóm lại: line.
        if (!validateProxyAndClarity((isConc ? prefix : "") + pFixed + ".", { isConclusionLine: isConc, sectionId: options?.sectionId })) {
          const sub = repairProxySentenceDeterministic(rawP, {
            ...options,
            isConclusionLine: isConc,
            _depth: depth + 1,
          });
          if (sub) {
            pFixed = sub.replace(/^(?:Khuyên|Tóm lại):\s*/iu, "").replace(/[.!?…]+$/u, "").trim();
          }
        }
        repairedParts.push(pFixed);
      }
      // Group adjacent passing pieces with "; " when sentence <= 35w and first clause <= 20w.
      // Gói C mục 6.4: cấm gộp lại ";" trên dòng Khuyên/Tóm lại.
      let grouped: string[] = [];
      for (const part of repairedParts) {
        if (grouped.length > 0 && !isConc) {
          const prev = grouped[grouped.length - 1];
          const prevClean = prev.replace(/[.!?…]+$/u, "").trim();
          const partLower = part.charAt(0).toLowerCase() + part.slice(1);
          const merged = prevClean + "; " + partLower;
          const mergedSent = (isConc ? prefix : "") + merged + ".";
          if (
            countAuditWords(merged) <= 35 &&
            validateProxyAndClarity(mergedSent, { isConclusionLine: isConc, sectionId: options?.sectionId })
          ) {
            grouped[grouped.length - 1] = merged;
            continue;
          }
        }
        grouped.push(part);
      }
      // Check R03 body limit (<= 40w) for Khuyên/Tóm lại; shorten by dropping purpose clauses as last resort
      const joinParts = (arr: string[]) =>
        arr.map((x, idx) => (idx > 0 ? x.charAt(0).toUpperCase() + x.slice(1) : x)).join(". ");
      let bodyCandidate = joinParts(grouped);
      if (prefix && countAuditWords(bodyCandidate) > 40) {
        const origNumTokens = (core.match(/\d+(?:[.,]\d+)?/g) ?? []).sort().join("|");
        for (let gi = grouped.length - 1; gi >= 0 && countAuditWords(joinParts(grouped)) > 40; gi -= 1) {
          const shortened = grouped[gi]
            .replace(/,?\s+(?:để|nhằm)\s+[^.;]+$/iu, "")
            .trim();
          if (shortened && shortened !== grouped[gi]) {
            const testArr = [...grouped];
            testArr[gi] = shortened;
            const testBody = joinParts(testArr);
            const newNumTokens = (testBody.match(/\d+(?:[.,]\d+)?/g) ?? []).sort().join("|");
            if (
              newNumTokens === origNumTokens &&
              validateProxyAndClarity((isConc ? prefix : "") + shortened + ".", { isConclusionLine: isConc, sectionId: options?.sectionId })
            ) {
              console.log("[cl-repair] Shortened Khuyen piece (dropped purpose clause):", grouped[gi], "->", shortened);
              grouped = testArr;
              bodyCandidate = joinParts(grouped);
            }
          }
        }
      }
      const allPartsValid =
        grouped.length > 0 &&
        grouped.every((g, idx) =>
          validateProxyAndClarity((isConc ? prefix : "") + g + ".", { isConclusionLine: isConc, sectionId: options?.sectionId }) &&
          strictFirstClauseOk((isConc ? prefix : "") + g + ".", { isConclusionLine: isConc }).ok,
        ) &&
        (!prefix || countAuditWords(bodyCandidate) <= 40);
      if (allPartsValid) {
        if (prefix && grouped.length >= 2) {
          // Vế phụ xuống thân chương, dòng kết luận chỉ giữ hành động chính.
          const mainPart = grouped[0].replace(/[.!?…]+$/u, "").trim();
          const bodyParts = grouped
            .slice(1)
            .map((g) => g.charAt(0).toUpperCase() + g.replace(/[.!?…]+$/u, "").trim().slice(1) + ".");
          return [...bodyParts, prefix + mainPart + tagSuffix + "."].join("\n");
        }
        const cleanBody = bodyCandidate.replace(/[.!?…]+$/u, "").trim();
        const capBody = prefix ? cleanBody.charAt(0).toUpperCase() + cleanBody.slice(1) : cleanBody;
        return prefix + capBody + tagSuffix + ".";
      }
    }
  }

  // Permute passing clause to front + rewrite weak clause (split at ";", ",", and "và")
  const clauses = mapped.split(/\s*;\s*|\s*,\s*|\s+và\s+/iu).map((c) => c.trim()).filter(Boolean);
  if (clauses.length >= 2) {
    const passingIdx = clauses.findIndex((c) =>
      readerProxyPass(c, { isConclusionLine: options?.isConclusionLine }).passed,
    );
    if (passingIdx > 0) {
      const front = clauses[passingIdx];
      const rest = clauses
        .filter((_, idx) => idx !== passingIdx)
        .map((c) =>
          c
            .replace(/^(?:đương\s+số\s+)?(?:cần|nên|phải|hãy)?\s*(?:duy\s+trì|theo\s+dõi|lưu\s+ý|chú\s+ý|phân\s+biệt|cân\s+nhắc|giữ)\b/iu, "kiểm tra")
            .trim(),
        )
        .filter(Boolean);
      if (!prefix && !options?.isConclusionLine) {
        const permutedSemi = [front, ...rest].join("; ");
        const permOk = finalize(permutedSemi);
        if (permOk) return permOk;
      }
      const permParts = [front, ...rest].map((x, idx) => (idx > 0 ? x.charAt(0).toUpperCase() + x.slice(1) : x));
      const joinedDot = permParts.join(". ");
      if (
        permParts.every((pp, idx) =>
          validateProxyAndClarity((idx === 0 ? prefix : "") + pp + ".", { isConclusionLine: options?.isConclusionLine, sectionId: options?.sectionId }) &&
          strictFirstClauseOk((idx === 0 ? prefix : "") + pp + ".", { isConclusionLine: options?.isConclusionLine }).ok,
        ) &&
        (!prefix || countAuditWords(joinedDot) <= 40)
      ) {
        const capDot = prefix ? joinedDot.charAt(0).toUpperCase() + joinedDot.slice(1) : joinedDot;
        return prefix + capDot + tagSuffix + ".";
      }
    }
  }

  // Targeted clarity rewrite before fallback template
  const targeted = tryTargetedClarityRewrite(nfc, options?.sectionId);
  if (targeted) {
    const targetedOk = finalize(targeted);
    if (targetedOk) return targetedOk;
  }

  // Gói C mục 6.6: pool/template đóng hộp tắt cho mọi câu CL-03/CL-08;
  // giữ nguyên cho rewrite LLM theo câu bảo toàn dự kiện.
  if (origClRules.has("CL-03") || origClRules.has("CL-08")) {
    options?.onReject?.("cl03_cl08_no_template_repair");
    return null;
  }

  // T7: Minimal domain-based rewrite preserving year+age prefix when sentence starts with "Năm ..."
  if (yearPrefixMatch) {
    const yearPrefixNorm = yearPrefixMatch[1].replace(/[:,]\s*$/u, "").trim() + ", ";
    const bodyAfterYear = core.slice(yearPrefixMatch[1].length).trim();
    const yearDomainRewrites: Array<[RegExp, string]> = [
      [/(?:di chuyển|ngoại giao|đi lại|đi xa|chuyến đi)/iu, "đương số ghi lịch trình di chuyển vào sổ trước mỗi chuyến đi xa 2 ngày và kiểm tra giấy tờ tùy thân trước khi xuất phát"],
      [/(?:hợp đồng|giao dịch|giấy tờ|ký|văn bản|biên bản)/iu, "đương số kiểm tra đủ số tiền, hạn chót và điều kiện rút lui trước khi ký giấy tờ trong năm"],
      [/(?:tài chính|tiền|chi tiêu|đầu tư|ngân sách)/iu, "đương số ghi sổ thu chi mỗi tuần và giữ riêng 20% tiền mặt dự phòng trong năm"],
      [/(?:sức khỏe|ngủ|bệnh|khám|thể lực)/iu, "đương số ngủ đủ 7 giờ trước 23 giờ mỗi ngày và đặt lịch khám sức khỏe 6 tháng một lần"],
      [/(?:công việc|tiến độ|áp lực|biến động|thích nghi)/iu, "đương số lập bảng 3 đầu việc ưu tiên mỗi tuần và chốt hạn bàn giao trước 17 giờ thứ Sáu"],
    ];
    for (const [pat, bodyRewrite] of yearDomainRewrites) {
      if (pat.test(bodyAfterYear)) {
        const ok = finalize(yearPrefixNorm + bodyRewrite);
        if (ok) return ok;
      }
    }
  }

  // Fallback to domain-priority templates (last resort, with number/unit guard + chapter dedup + log)
  const coreLower = core.toLowerCase();
  let skippedByDedup = false;
  for (const dom of DOMAIN_PRIORITY_TEMPLATES) {
    if (!dom.pattern.test(coreLower)) continue;
    for (const variant of dom.variants) {
      let guarded = applyNumberUnitGuardToTemplate(core, variant);
      if (!guarded && yearPrefixMatch) {
        const yearPrefixNorm = yearPrefixMatch[1].replace(/[:,]\s*$/u, "").trim() + ", ";
        const bodyAfterYear = core.slice(yearPrefixMatch[1].length).trim();
        const bodyGuarded = applyNumberUnitGuardToTemplate(bodyAfterYear, variant);
        if (bodyGuarded) {
          guarded = yearPrefixNorm + bodyGuarded.charAt(0).toLowerCase() + bodyGuarded.slice(1);
        }
      }
      if (!guarded) continue;
      const normVar = guarded.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
      if (options?.usedTemplates?.has(normVar)) {
        skippedByDedup = true;
        continue;
      }
      if (options?.chapterText && options.chapterText.normalize("NFC").toLowerCase().includes(normVar)) {
        skippedByDedup = true;
        continue;
      }
      const ok = finalize(guarded);
      if (ok) {
        options?.usedTemplates?.add(normVar);
        console.log("[cl-repair] Used fallback proxy template (" + (options?.sectionId ?? "unknown") + "):", guarded.slice(0, 72));
        return ok;
      }
    }
  }
  if (skippedByDedup) {
    options?.onReject?.("template_used_or_in_chapter");
  }

  return null;
}
