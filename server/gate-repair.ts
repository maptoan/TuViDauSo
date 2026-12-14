/**
 * Pha 7 hội tụ cổng cứng (panel chiến lược run27, ứng viên b+d 5/5):
 * sau mọi repair/filler xác định, chương/QC còn trượt r01 (câu mở >30),
 * câu dài >60 hoặc tỉ lệ sao/cung > trần thì sửa ĐÍCH DANH từng câu vi
 * phạm (tách xác định trước, repair model sau, tối đa 2 lượt), chỉ nhận
 * bản mà audit của caller chứng minh tiến bộ và không hồi quy cổng khác.
 * Module này thuần: không gọi model, không biết ngưỡng chương cụ thể.
 */
import {
  STAR_PALACE_TOKENS_VI,
  countWords,
  splitSentences,
} from "../src/lib/dossier-v3/measure-spec.ts";

export type GateTargetKind = "opening" | "long" | "ratio";

export interface GateTarget {
  id: string;
  kind: GateTargetKind;
  sentence: string;
  words: number;
  /** Trần từ cho bản thay thế (tổng mọi câu trong bản thay thế). */
  maxWords: number;
  instruction: string;
}

const STAR_RE = new RegExp(
  "(?<!\\p{L})(?:" +
    STAR_PALACE_TOKENS_VI.map((t) =>
      t.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    ).join("|") +
    ")(?!\\p{L})",
  "iu",
);

const SKIP_LINE_RE =
  /^(?:#{1,6}\s|[-*]\s*)?(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại):/iu;
const HEADING_RE = /^(?:#{1,6}\s|\d+\.\s+[^\n.!?]{2,80}$)/u;

/** Câu văn xuôi ứng viên sửa: bỏ Căn cứ/Khuyên/Tóm lại/đề mục/dòng Kỳ. */
export function proseSentences(text: string): string[] {
  const out: string[] = [];
  for (const rawLine of (text || "").normalize("NFC").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || SKIP_LINE_RE.test(line) || HEADING_RE.test(line)) continue;
    if (/^\*?\s*Lưu ý:/iu.test(line) || /^>\s*📌/u.test(line)) continue;
    const body = line.replace(/^\d+\.\s+/u, "").replace(/^[-*]\s+/u, "");
    for (const s of splitSentences(body)) {
      const t = s.trim();
      if (t && countWords(t) >= 6) out.push(t);
    }
  }
  return out;
}

export function collectGateTargets(params: {
  text: string;
  openingSentence?: string | null;
  openingWords?: number;
  ratioExceeded: boolean;
  maxTargets?: number;
}): GateTarget[] {
  const maxTargets = params.maxTargets ?? 6;
  const targets: GateTarget[] = [];
  const seen = new Set<string>();
  const push = (t: GateTarget) => {
    const key = t.sentence.normalize("NFC").toLowerCase();
    if (seen.has(key) || targets.length >= maxTargets) return;
    seen.add(key);
    targets.push(t);
  };

  if (
    params.openingSentence &&
    (params.openingWords ?? countWords(params.openingSentence)) > 30
  ) {
    const s = params.openingSentence.trim();
    push({
      id: "g-opening",
      kind: "opening",
      sentence: s,
      words: countWords(s),
      maxWords: 32,
      instruction:
        "Viết lại thành 1–2 câu, câu ĐẦU tối đa 25 từ, TỔNG tối đa 32 từ (tự đếm từ trước khi xuất). Mở bằng kết luận đời sống, giữ nguyên mọi tên sao/cung/Hóa/số/năm/thẻ [Nguồn: ...] trong câu gốc, không thêm dữ kiện mới.",
    });
  }

  const sentences = proseSentences(params.text);
  for (const s of sentences) {
    const w = countWords(s);
    if (w > 60) {
      push({
        id: "g-long-" + targets.length,
        kind: "long",
        sentence: s,
        words: w,
        maxWords: Math.max(45, Math.floor(w * 0.8)),
        instruction:
          "Tách/rút thành 2–3 câu ngắn, mỗi câu tối đa 45 từ, tổng ngắn hơn câu gốc ít nhất 20%. Giữ nguyên mọi tên sao/cung/Hóa/độ sáng/số/năm trong câu gốc, không thêm dữ kiện mới. Câu chứa tên sao phải ngắn gọn; phần đời sống tách thành câu riêng không chứa tên sao/cung.",
      });
    }
  }

  if (params.ratioExceeded) {
    const starSents = sentences
      .filter((s) => STAR_RE.test(s) && countWords(s) >= 12)
      .sort((a, b) => countWords(b) - countWords(a));
    for (const s of starSents.slice(0, 4)) {
      const w = countWords(s);
      push({
        id: "g-ratio-" + targets.length,
        kind: "ratio",
        sentence: s,
        words: w,
        maxWords: Math.max(12, Math.floor(w * 0.6)),
        instruction:
          "Rút ngắn còn tối đa 60% số từ gốc. Giữ nguyên mọi tên sao/cung/Hóa/độ sáng/Can Chi trong câu gốc (dữ kiện cứng), bỏ diễn giải dài; phần ý đời sống nếu giữ thì tách thành câu riêng KHÔNG chứa tên sao/cung. Không thêm dữ kiện/số mới.",
      });
    }
  }
  return targets;
}

/**
 * Ứng viên tách xác định: tách tại dấu phẩy/chấm phẩy mà vế sau không
 * chứa token sao/cung (giảm tử số ratio + độ dài câu). Trả null nếu
 * không có điểm tách an toàn.
 */
export function deterministicSplitCandidate(sentence: string): string | null {
  const s = sentence.trim().replace(/[.!?…]+$/u, "");
  const parts = s.split(/;\s+|,\s+/u);
  if (parts.length < 2) return null;
  // Chọn điểm tách sao cho vế đầu >= 8 từ và vế sau không chứa sao/cung,
  // hoặc vế đầu chứa sao/cung và ngắn nhất có thể.
  for (let i = 1; i < parts.length; i += 1) {
    const left = parts.slice(0, i).join(", ").trim();
    const right = parts.slice(i).join(", ").trim();
    if (countWords(left) < 8 || countWords(right) < 4) continue;
    if (STAR_RE.test(right)) continue;
    const rightCap = right.charAt(0).toUpperCase() + right.slice(1);
    return left + ". " + rightCap + ".";
  }
  return null;
}

/**
 * Rút câu mở xác định: bỏ cụm cường điệu, tách mệnh đề chứng sao
 * "do/nhờ sao X ..." thành câu chứng ngắn riêng. Chỉ là ứng viên;
 * caller nhận theo audit tiến bộ, không hồi quy.
 */
export function deterministicOpeningShorten(sentence: string): string | null {
  let s = sentence.trim();
  const orig = s;
  s = s
    .replace(/\s+nhiều\s+giai\s+đoạn(?=\s)/giu, "")
    .replace(/\s+(?:mạnh\s+mẽ|cao\s+độ|sâu\s+xa|rõ\s+rệt|đáng\s+kể|toàn\s+diện|chặt\s+chẽ)(?=[\s,.])/giu, "")
    .replace(/\s{2,}/gu, " ");
  const m = s.match(/^(.+?)\s+(?:do|nhờ)\s+sao\s+(.+)$/iu);
  if (m && countWords(m[1]) >= 8 && countWords(m[1]) <= 25) {
    const witness = m[2].trim().replace(/\s+gây\s+ra(?=\s*\[Nguồn:|\s*[.!?…]*$)/iu, "");
    s = m[1].trim().replace(/[.!?…]+$/u, "") + ". " +
      witness.charAt(0).toUpperCase() + witness.slice(1);
    if (!/[.!?…]$/u.test(s)) s += ".";
  }
  return s !== orig && countWords(s) < countWords(orig) ? s : null;
}

export function buildGateRepairPrompt(
  targets: GateTarget[],
  feedback: string[],
): string {
  const lines = [
    "[SỬA CÂU THEO CỔNG CỨNG — chỉ sửa các câu được liệt kê]",
    "Mỗi câu gốc viết lại theo đúng yêu cầu riêng. Giữ nguyên 100% dữ kiện cứng trong câu gốc: tên sao, tên cung, Hóa, độ sáng, Can Chi, năm/tuổi/số, thẻ [Nguồn: ...]. Không thêm sao/cung/số/dữ kiện mới. Ngôi xưng duy nhất là \"đương số\". Mỗi câu trong bản thay thế phải rõ nghĩa đời sống, có chủ thể và động từ cụ thể, không dùng cụm mơ hồ.",
    "",
  ];
  for (const t of targets) {
    lines.push(
      "[" + t.id + "] (" + t.words + " từ, trần thay thế " + t.maxWords + " từ) " + t.instruction,
      "Câu gốc: \"" + t.sentence + "\"",
      "",
    );
  }
  if (feedback.length > 0) {
    lines.push("[PHẢN HỒI LƯỢT TRƯỚC — bản sửa bị từ chối, sửa dứt điểm]:");
    for (const f of feedback) lines.push("- " + f);
    lines.push("");
  }
  lines.push(
    'Chỉ xuất một đối tượng JSON duy nhất dạng {"items":[{"id":"g-...","replacement":"..."}]} cho mọi id trên, không markdown, không giải thích.',
  );
  return lines.join("\n");
}

export function parseGateRepairPayload(
  raw: string,
): Map<string, string> | null {
  const m = (raw || "").match(/\{[\s\S]*\}/u);
  if (!m) return null;
  try {
    const parsed = JSON.parse(m[0]) as {
      items?: Array<{ id?: unknown; replacement?: unknown }>;
    };
    if (!Array.isArray(parsed.items)) return null;
    const out = new Map<string, string>();
    for (const it of parsed.items) {
      if (typeof it?.id === "string" && typeof it?.replacement === "string") {
        const rep = it.replacement.trim();
        if (rep) out.set(it.id, rep);
      }
    }
    return out.size > 0 ? out : null;
  } catch {
    return null;
  }
}

/** Số trong bản thay thế phải là tập con của số trong câu gốc. */
export function numbersPreservedSubset(orig: string, rep: string): boolean {
  const nums = (t: string) =>
    new Set((t.match(/\d+(?:[.,]\d+)?/gu) ?? []).map((x) => x.replace(",", ".")));
  const o = nums(orig);
  for (const n of nums(rep)) if (!o.has(n)) return false;
  return true;
}
