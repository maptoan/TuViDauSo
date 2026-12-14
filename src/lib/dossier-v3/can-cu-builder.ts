import { BRIGHTNESS_9_TO_4, type BrightnessLevel9Vi } from "./brightness-map.ts";
import { CAN_CU_NGAN_PREFIX, CAN_CU_PREFIX } from "./can-cu-syntax.ts";
import { STAR_PALACE_TOKENS_VI } from "./measure-spec.ts";
import { stripNetExcludedBlocks } from "../../../server/knowledge-base/style-audit.ts";
import { detectSelfSihua } from "../ziwei/sihua.ts";
import type { Palace, ZiweiChart } from "../ziwei/types.ts";
import {
  translateBrightness,
  translatePalaceName,
  translateSiHua,
  translateStarName,
  VI_BRANCHES,
  VI_STEMS,
} from "../ziwei/vi-i18n.ts";
import type { YunxianPeriodContext } from "../ziwei/yunxian-context.ts";

import { DOSSIER_PALACE_GROUPS } from "../ziwei/dossier-context.ts";

const SECTION_EXPECTED_PALACES_V3: Record<string, readonly string[]> = {
  chapter_overview: ["Mệnh Cung"],
  ...Object.fromEntries(
    Object.values(DOSSIER_PALACE_GROUPS).map((g) => [
      g.sectionId,
      g.palaceKeys.map((pk) => translatePalaceName(pk)),
    ]),
  ),
};

export function normalizeCanCuPalaceAlias(raw: string): string {
  const cleaned = raw
    .normalize("NFC")
    .trim()
    .replace(/^Cung\s+/iu, "")
    .replace(/\s*\([^)]*\)\s*$/u, "")
    .trim();
  const lower = cleaned.toLowerCase();
  if (lower === "mệnh" || lower === "mệnh cung" || lower === "cung mệnh") return "Mệnh";
  if (lower === "thân" || lower === "thân cung" || lower === "cung thân") return "Thân";
  if (lower === "nô bộc" || lower === "giao hữu") return "Giao Hữu";
  if (lower === "quan lộc") return "Quan Lộc";
  if (lower === "tài bạch") return "Tài Bạch";
  if (lower === "điền trạch") return "Điền Trạch";
  if (lower === "thiên di") return "Thiên Di";
  if (lower === "phu thê") return "Phu Thê";
  if (lower === "tử nữ") return "Tử Nữ";
  if (lower === "phúc đức") return "Phúc Đức";
  if (lower === "phụ mẫu") return "Phụ Mẫu";
  if (lower === "huynh đệ") return "Huynh Đệ";
  if (lower === "tật ách") return "Tật Ách";
  return cleaned;
}

function findPalaceInChart(chart: ZiweiChart, palaceLabel: string): Palace | undefined {
  const norm = normalizeCanCuPalaceAlias(palaceLabel);
  if (norm === "Thân") {
    return chart.palaces.find((p) => p.isShenGong);
  }
  return chart.palaces.find(
    (p) => normalizeCanCuPalaceAlias(translatePalaceName(p.name)) === norm,
  );
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasStarMentionInProse(proseText: string, starVi: string): boolean {
  if (!proseText || !starVi) return false;
  const re = new RegExp("(?<!\\p{L})" + escapeRegExp(starVi.normalize("NFC")) + "(?!\\p{L})", "iu");
  return re.test(proseText.normalize("NFC"));
}

export function buildPalaceCanCuFragment(
  chart: ZiweiChart,
  palaceLabel: string,
  options?: { includeCanChi?: boolean; proseText?: string; headingText?: string },
): string {
  const palaceObj = findPalaceInChart(chart, palaceLabel);
  if (!palaceObj) return "";

  const includeCanChi = options?.includeCanChi !== false;
  const normName = normalizeCanCuPalaceAlias(palaceLabel);
  const displayPalace = normName === "Mệnh" ? "Mệnh" : normName;
  const canChi = VI_STEMS[palaceObj.stem] + " " + VI_BRANCHES[palaceObj.branch];
  const headingHasCanChi = Boolean(canChi && options?.headingText && options.headingText.normalize("NFC").includes(canChi));
  const header = includeCanChi && canChi && !headingHasCanChi ? displayPalace + " (" + canChi + ")" : displayPalace;

  const parts: string[] = [];
  const majorStars = palaceObj.stars.filter((st) => st.type === "major");
  if (majorStars.length === 0) {
    parts.push("Vô Chính Diệu (mượn sao đối cung)");
  } else {
    for (const st of majorStars) {
      const starVi = translateStarName(st.name);
      if (!starVi) continue;
      const b9 = st.brightnessRaw ? (translateBrightness(st.brightnessRaw) as BrightnessLevel9Vi) : undefined;
      const b4 = b9 ? BRIGHTNESS_9_TO_4[b9] : undefined;
      const huaVi = st.siHua ? translateSiHua(st.siHua) : undefined;
      const detailBits = [b4, huaVi].filter(Boolean);
      parts.push(detailBits.length > 0 ? starVi + " (" + detailBits.join(", ") + ")" : starVi);
    }
  }

  const selfSihuas = detectSelfSihua(palaceObj);
  for (const sh of selfSihuas) {
    const starVi = translateStarName(sh.starName);
    const huaShort = translateSiHua(sh.siHua).replace(/^Hóa\s+/iu, "").trim();
    if (starVi && huaShort) {
      parts.push(starVi + " tự hóa " + huaShort);
    }
  }

  if (options?.proseText) {
    const minorStars = palaceObj.stars.filter((st) => st.type !== "major");
    for (const st of minorStars) {
      const starVi = translateStarName(st.name);
      if (!starVi || !hasStarMentionInProse(options.proseText, starVi)) continue;
      const b9 = st.brightnessRaw ? (translateBrightness(st.brightnessRaw) as BrightnessLevel9Vi) : undefined;
      const b4 = b9 ? BRIGHTNESS_9_TO_4[b9] : undefined;
      parts.push(b4 ? starVi + " (" + b4 + ")" : starVi);
    }
  }

  if (parts.length === 0) return "";
  return header + ": " + parts.join(", ");
}

export function buildAll12PalacesCanCu(chart: ZiweiChart): string[] {
  const ordered = [
    "Mệnh Cung",
    "Huynh Đệ",
    "Phu Thê",
    "Tử Nữ",
    "Tài Bạch",
    "Tật Ách",
    "Thiên Di",
    "Giao Hữu",
    "Quan Lộc",
    "Điền Trạch",
    "Phúc Đức",
    "Phụ Mẫu",
  ];
  return ordered
    .map((p) => {
      const frag = buildPalaceCanCuFragment(chart, p, { includeCanChi: true });
      return frag ? CAN_CU_PREFIX + " " + frag + "." : "";
    })
    .filter(Boolean);
}
export function buildPeriodMatchingText(sectionText: string): string {
  const net = stripNetExcludedBlocks(sectionText);
  return net
    .split(/\r?\n/)
    .filter((ln) => {
      const tr = ln.trim();
      if (!tr) return false;
      if (/^(?:[-*•>]\s*)?(?:\*\*)?\[Tứ Hóa Lưu Niên[^\]]*\](?:\*\*|\s|$)/iu.test(tr)) {
        return false;
      }
      if (/^(?:Khuyên|Tóm lại):/iu.test(tr)) return false;
      return true;
    })
    .join("\n");
}

export function buildShortCanCuLine(
  periodContext?: YunxianPeriodContext | null,
  sectionBody?: string,
  options?: { includeFullFallback?: boolean; includeActivatedPalace?: boolean; chart?: ZiweiChart },
): string | null {
  if (!periodContext || !Array.isArray(periodContext.periodSiHua) || periodContext.periodSiHua.length === 0) {
    return null;
  }
  const bits: string[] = [];
  if (options?.includeActivatedPalace !== false && periodContext.activatedPalace?.natalPalaceNameVi) {
    const gz = periodContext.activatedPalace.ganZhiVi ? " (" + periodContext.activatedPalace.ganZhiVi + ")" : "";
    let majorSuffix = "";
    if (options?.chart) {
      const targetNorm = normalizeCanCuPalaceAlias(periodContext.activatedPalace.natalPalaceNameVi).toLowerCase();
      const matchedPalace = options.chart.palaces.find(
        (p) => normalizeCanCuPalaceAlias(translatePalaceName(p.name)).toLowerCase() === targetNorm,
      );
      if (matchedPalace) {
        const majorStars = Array.from(
          new Set(
            matchedPalace.stars
              .filter((s) => s.type === "major")
              .map((s) => translateStarName(s.name).trim())
              .filter(Boolean),
          ),
        );
        if (majorStars.length > 0) {
          majorSuffix = ": " + majorStars.join(", ");
        }
      }
    }
    bits.push("Lưu Mệnh tại " + periodContext.activatedPalace.natalPalaceNameVi + gz + majorSuffix);
  }
  let items = periodContext.periodSiHua;
  if (sectionBody) {
    const bodyLower = buildPeriodMatchingText(sectionBody).normalize("NFC").toLowerCase();
    const matched = items.filter(
      (x) =>
        bodyLower.includes(x.starNameVi.toLowerCase()) ||
        bodyLower.includes(x.natalPalaceNameVi.toLowerCase()) ||
        bodyLower.includes(x.mutagenVi.toLowerCase()),
    );
    if (matched.length > 0) {
      items = matched;
    } else if (!options?.includeFullFallback) {
      items = [];
    }
  }
  for (const x of items) {
    bits.push(x.mutagenVi + " (" + x.starNameVi + " tại " + x.natalPalaceNameVi + ")");
  }
  return bits.length > 0 ? CAN_CU_NGAN_PREFIX + " " + bits.join("; ") + "." : null;
}
const CAN_CU_BRIGHTNESS_RE = /(?:thế mạnh|khá|trung bình|thế yếu)/iu;
const CAN_CU_CAN_CHI_RE = /\b(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)\s+(?:Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)\b/u;
const CAN_CU_STAR_SIG_RE = new RegExp(
  "(?<!\\p{L})(?:" +
    STAR_PALACE_TOKENS_VI.map((t) => escapeRegExp(t.normalize("NFC"))).join("|") +
    "|Vô Chính Diệu|tự hóa)(?!\\p{L})",
  "iu",
);

function isStarListSignature(s: string): boolean {
  return CAN_CU_STAR_SIG_RE.test(s) || CAN_CU_BRIGHTNESS_RE.test(s) || CAN_CU_CAN_CHI_RE.test(s);
}

function isContinuationStarListSentence(s: string): boolean {
  const t = s.trim();
  if (!t) return false;
  if (/^(?:Cung\s+)?[^:()\n]+(?:\([^)]*\))?:\s*/iu.test(t) && isStarListSignature(t)) return true;
  if (/^[^,.;()\n]+\s*\((?:thế mạnh|khá|trung bình|thế yếu)/iu.test(t)) return true;
  if (t.includes(",") && isStarListSignature(t)) return true;
  return false;
}

export function stripModelCanCuLines(
  text: string,
  options?: { keepShortCanCuWithContent?: boolean },
): string {
  const lines = text.normalize("NFC").split(/\r?\n/);
  const out: string[] = [];
  let skipContinuation = false;
  for (const rawLine of lines) {
    const masked: string[] = [];
    const mask = (m: string): string => {
      const idx = masked.length;
      masked.push(m);
      return "\uE000CCMASK_" + idx + "\uE001";
    };
    const unmask = (s: string): string =>
      s.replace(/\uE000CCMASK_(\d+)\uE001/g, (_m, i) => masked[Number(i)] ?? "");
    let safeLine = rawLine
      .replace(/\[Nguồn:[^\]]*\]/giu, mask)
      .replace(/"[^"\n]*"/g, mask)
      .replace(/“[^”\n]*”/g, mask)
      .replace(/Cổ thư viết:[^.!?\n]*(?:[.!?…]+|$)/giu, mask)
      .replace(/(\d)\.(\d)/g, (_m, a, b) => mask(a + "." + b));

    let trimmed = safeLine.trim();
    if (skipContinuation) {
      if (!trimmed) {
        out.push(rawLine);
        continue;
      }
      skipContinuation = false;
      if (!/^(?:#{1,6}\s|\d+\.\s|Khuyên:|Tóm lại:|\*Lưu ý:)/iu.test(trimmed)) {
        const sentM = trimmed.match(/^(.+?[.!?…]+)\s*(.*)$/u);
        const firstSent = sentM ? sentM[1] : trimmed;
        const rest = sentM ? sentM[2].trim() : "";
        if (isContinuationStarListSentence(unmask(firstSent))) {
          if (rest) {
            out.push(unmask(rest));
          }
          continue;
        }
      }
    }

    if (/^(?:Căn cứ|Căn cứ ngắn):/iu.test(trimmed)) {
      const isShortWithContent = /^Căn cứ ngắn:\s*\S+/iu.test(trimmed);
      if (options?.keepShortCanCuWithContent && isShortWithContent) {
        out.push(rawLine);
        continue;
      }
      const bodyAfterLabel = trimmed.replace(/^(?:Căn cứ|Căn cứ ngắn):\s*/iu, "");
      if (bodyAfterLabel.length === 0) {
        skipContinuation = true;
        continue;
      }
      const sentM = bodyAfterLabel.match(/^[^.!?\n]*[.!?…]+\s*(.+)$/u);
      if (sentM && sentM[1].trim()) {
        out.push(unmask(sentM[1].trim()));
      }
      continue;
    }

    // Inline Căn cứ / Căn cứ ngắn sau dấu kết câu
    safeLine = safeLine.replace(
      /([.!?…]\s*)(Căn cứ(?:\s+ngắn)?:\s*)([^.!?\n]*(?:[.!?…]+|$))/giu,
      (full, punct, label, body) => {
        const isShort = /ngắn/iu.test(label);
        if (options?.keepShortCanCuWithContent && isShort && body.trim().length > 0) {
          return full;
        }
        if (body.trim().length === 0) {
          skipContinuation = true;
        }
        return punct.trimEnd();
      },
    );

    // Dạng giữa câu: dấu phẩy + căn cứ: + đuôi khớp chữ ký danh sách sao
    safeLine = safeLine.replace(
      /(,\s*căn cứ(?:\s+ngắn)?:\s*([^.!?\n]*))/giu,
      (full, _whole, tail) => (isStarListSignature(unmask(tail)) ? "" : full),
    );

    const restored = unmask(safeLine).replace(/\s{2,}/g, " ").trim();
    if (restored) {
      out.push(restored);
    } else if (!rawLine.trim()) {
      out.push("");
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function detectPalacesInHeading(headingLine: string, expectedPalaces: readonly string[]): string[] {
  const matched: string[] = [];
  const lower = headingLine.normalize("NFC").toLowerCase();
  for (const p of expectedPalaces) {
    const norm = normalizeCanCuPalaceAlias(p);
    const aliases = [norm.toLowerCase()];
    if (norm === "Giao Hữu") aliases.push("nô bộc", "ngang hàng");
    if (norm === "Huynh Đệ") aliases.push("ngang hàng");
    if (norm === "Mệnh") aliases.push("mệnh cung", "cung mệnh");
    if (aliases.some((a) => lower.includes(a))) {
      matched.push(p);
    }
  }
  return matched;
}

function insertCanCuIntoSectionBlock(sectionText: string, canCuLine: string): string {
  const lines = sectionText.split(/\r?\n/);
  let insertIdx = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (/^(?:Khuyên|Tóm lại):/iu.test(t) || /^\*Lưu ý: Nội dung tham khảo/iu.test(t)) {
      insertIdx = i;
      break;
    }
  }
  lines.splice(insertIdx, 0, canCuLine);
  return lines.join("\n");
}
const HORIZON10Y_MAJOR_STAR_RE =
  /(?<!\p{L})(?:Tử\s+Vi|Thiên\s+Cơ|Thái\s+Dương|Vũ\s+Khúc|Thiên\s+Đồng|Liêm\s+Trinh|Thiên\s+Phủ|Thái\s+Âm|Tham\s+Lang|Cự\s+Môn|Thiên\s+Tướng|Thiên\s+Lương|Thất\s+Sát|Phá\s+Quân|Vô\s+Chính\s+Diệu)(?!\p{L})/iu;
const HORIZON10Y_HUA_RE = /(?:Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)|tự\s+hóa)/iu;

function splitCommaRespectParensCanCu(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "(") depth += 1;
    else if (ch === ")" && depth > 0) depth -= 1;
    else if (ch === "," && depth === 0) {
      const piece = s.slice(start, i).trim();
      if (piece) parts.push(piece);
      start = i + 1;
    }
  }
  const tail = s.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function cleanHorizon10yStarItem(rawItem: string): string {
  let item = rawItem.trim();
  // Strip "(mượn sao đối cung)" or "mượn sao đối cung" inside parens
  item = item
    .replace(/\(\s*mượn\s+sao\s+đối\s+cung\s*\)/giu, "")
    .replace(/mượn\s+sao\s+đối\s+cung\s*,?\s*/giu, "");
  // Strip 4-level brightness labels
  item = item.replace(/\(([^)]*)\)/gu, (_m, inner: string) => {
    const parts = inner
      .split(/\s*,\s*/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && !/^(?:thế mạnh|khá|trung bình|thế yếu|miếu|vượng|đắc(?: địa)?|lợi|bình(?: hòa)?|bất|nhàn|hãm(?: địa)?|địa|lạc hãm|miếu vượng)$/iu.test(p));
    return parts.length > 0 ? "(" + parts.join(", ") + ")" : "";
  });
  item = item
    .replace(/(?<!\p{L})(?:thế mạnh|khá|trung bình|thế yếu)(?!\p{L})/giu, "")
    .replace(/\s+/g, " ")
    .replace(/\s+\(/g, " (")
    .trim();
  return item;
}

function normalizeQcTuHoaAndShorten(segText: string): string {
  let out = cleanHorizon10yStarItem(segText);
  // Normalize (<Hóa> tự hóa) -> (tự hóa <Hóa>), forbid (<Hóa> tự hóa)
  out = out.replace(
    /\(([^)]*)\b(Lộc|Quyền|Khoa|Kỵ)\s+tự\s+hóa\b([^)]*)\)/giu,
    (_m, pre: string, hua: string, post: string) =>
      "(" + (pre + "tự hóa " + hua + post).replace(/\s+/g, " ").trim() + ")",
  );
  // Shorten Hóa <Hua> -> <Hua> inside parens (keeping tự hóa <Hua> intact)
  out = out.replace(/\(([^)]*)\)/gu, (_m, inner: string) => {
    const parts = inner
      .split(/\s*,\s*/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        if (/^tự\s+hóa\b/iu.test(p)) return p;
        return p.replace(/^Hóa\s+(Lộc|Quyền|Khoa|Kỵ)$/iu, "$1");
      });
    return parts.length > 0 ? "(" + parts.join(", ") + ")" : "";
  });
  return out.replace(/\s+/g, " ").replace(/\s+([,.;:!?])/g, "$1").trim();
}

function compactQcCanCuSegment(segText: string, secNum: number, secHeading: string): string {
  const prefixM = segText.match(/^((?:[-*]\s*)?Căn cứ(?:\s+ngắn)?:\s*)(.+)$/iu);
  if (!prefixM) return segText;
  const prefix = prefixM[1];
  const bodyRaw = prefixM[2].trim();
  const hasTrailingDot = /\.$/.test(bodyRaw);
  const body = bodyRaw.replace(/\.+$/u, "").trim();
  const segments = body.split(/\s*;\s*/).map((s) => s.trim()).filter(Boolean);
  const headingNorm = secHeading.normalize("NFC").toLowerCase();

  const QC_MAJOR_STARS = [
    "Tử Vi", "Thiên Cơ", "Thái Dương", "Vũ Khúc", "Thiên Đồng", "Liêm Trinh", "Thiên Phủ",
    "Thái Âm", "Tham Lang", "Cự Môn", "Thiên Tướng", "Thiên Lương", "Thất Sát", "Phá Quân",
    "Vô Chính Diệu",
  ];
  const outSegs = segments.map((seg) => {
    let cur = normalizeQcTuHoaAndShorten(seg);
    const palPrefixM = cur.match(
      /^((?:Cung\s+)?(?:Mệnh|Phụ\s+Mẫu|Phúc\s+Đức|Điền\s+Trạch|Quan\s+Lộc|Giao\s+Hữu|Nô\s+Bộc|Thiên\s+Di|Tật\s+Ách|Tài\s+Bạch|Tử\s+Nữ|Phu\s+Thê|Huynh\s+Đệ))(?:\s*\([^)]+\))?:\s*(.+)$/iu,
    );
    if (palPrefixM) {
      const palName = palPrefixM[1].replace(/^Cung\s+/iu, "").trim();
      const isMenhSec1 = secNum === 1 && /^Mệnh$/iu.test(palName);
      if (!isMenhSec1 && headingNorm.includes(palName.toLowerCase())) {
        cur = palPrefixM[2].trim();
      }
      // QC Can Cu keeps major stars + Hóa/tự hóa items only; bare minor stars
      // (Lộc Tồn, Long Trì...) are unmatched-source noise in the summary.
      const colonIdx = cur.indexOf(":");
      if (colonIdx > 0) {
        const head = cur.slice(0, colonIdx + 1);
        const items = cur.slice(colonIdx + 1).split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean);
        if (items.length > 1) {
          const kept = items.filter((item) =>
            QC_MAJOR_STARS.some((s) => item.includes(s)) || /Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)|tự\s+hóa|\(\s*(?:Lộc|Quyền|Khoa|Kỵ)\s*\)/iu.test(item),
          );
          if (kept.length > 0 && kept.length < items.length) {
            cur = head + " " + kept.join(", ");
          }
        }
      }
    }
    return cur;
  });

  const rebuilt = prefix + outSegs.join("; ") + (hasTrailingDot ? "." : "");
  return rebuilt;
}

export function compactQcCanCuBrightness(text: string): { text: string; changed: boolean } {
  const lines = text.split(/\r?\n/);
  let changed = false;
  let curSecNum = 0;
  let curSecHeading = "";

  for (let li = 0; li < lines.length; li += 1) {
    const rawLine = lines[li];
    const tr = rawLine.trim();
    const secM = tr.match(/^(\d+)\.\s+(.+)$/u);
    if (secM) {
      curSecNum = Number(secM[1]);
      curSecHeading = secM[2];
    }
    if (!/Căn cứ(?:\s+ngắn)?:/iu.test(tr)) continue;

    if (/^(?:[-*]\s*)?Căn cứ(?:\s+ngắn)?:\s*\S+/iu.test(tr)) {
      const sentM = tr.match(/^((?:[-*]\s*)?Căn cứ(?:\s+ngắn)?:\s*[^.!?\n]*\.)\s*(.*)$/u);
      if (sentM) {
        const compacted = compactQcCanCuSegment(sentM[1], curSecNum, curSecHeading);
        const nextLine = sentM[2].trim() ? compacted + " " + sentM[2].trim() : compacted;
        if (nextLine !== tr) {
          lines[li] = nextLine;
          changed = true;
        }
      } else {
        const compacted = compactQcCanCuSegment(tr, curSecNum, curSecHeading);
        if (compacted !== tr) {
          lines[li] = compacted;
          changed = true;
        }
      }
      continue;
    }

    // Inline Căn cứ on a prose line
    const nextInline = rawLine.replace(
      /(?:^|(?<=[.!?;,]\s))((?:[-*]\s*)?Căn cứ(?:\s+ngắn)?:\s*[^.!?\n]*(?:[.!?…]+|$))/giu,
      (full) => compactQcCanCuSegment(full, curSecNum, curSecHeading),
    );
    if (nextInline !== rawLine) {
      lines[li] = nextInline;
      changed = true;
    }
  }
  return { text: changed ? lines.join("\n") : text, changed };
}

export function compactHorizon10yCanCuLines(text: string): { text: string; changed: boolean } {
  const lines = text.split(/\r?\n/);
  let changed = false;
  for (let li = 0; li < lines.length; li += 1) {
    const tr = lines[li].trim();
    const prefixM = tr.match(/^((?:[-*]\s*)?Căn cứ(?:\s+ngắn)?:\s*)(.+)$/iu);
    if (!prefixM) continue;
    const prefix = prefixM[1];
    const body = prefixM[2].trim().replace(/\.+$/u, "");
    const segments = body.split(/\s*;\s*/).map((s) => s.trim()).filter(Boolean);
    const outSegments: string[] = [];
    for (const seg of segments) {
      const colonIdx = seg.indexOf(":");
      const header = colonIdx > 0 ? seg.slice(0, colonIdx).trim() : "";
      const rest = colonIdx > 0 ? seg.slice(colonIdx + 1).trim() : seg;
      const items = splitCommaRespectParensCanCu(rest);
      const keptItems: string[] = [];
      for (const it of items) {
        const hasHua = HORIZON10Y_HUA_RE.test(it);
        const isMajor = HORIZON10Y_MAJOR_STAR_RE.test(it);
        if (!isMajor && !hasHua) continue;
        const cleaned = cleanHorizon10yStarItem(it);
        if (cleaned) keptItems.push(cleaned);
      }
      if (keptItems.length > 0) {
        outSegments.push(header ? header + ": " + keptItems.join(", ") : keptItems.join(", "));
      }
    }
    if (outSegments.length > 0) {
      const nextLine = prefix + outSegments.join("; ") + ".";
      if (nextLine !== tr) {
        lines[li] = nextLine;
        changed = true;
      }
    }
  }
  return { text: changed ? lines.join("\n") : text, changed };
}

export function injectDeterministicCanCu(
  text: string,
  options: {
    chart?: ZiweiChart;
    sectionId?: string;
    chapterMode?: string;
    periodContext?: YunxianPeriodContext | null;
  },
): string {
  const sid = options.sectionId;
  const stripped = stripModelCanCuLines(text, { keepShortCanCuWithContent: sid === "horizon_5y" });
  if (!sid) return stripped;
  if (sid === "quick_conclusion" || sid === "horizon_10y" || sid === "horizon_5y") {
    return stripped;
  }
  if (options.chapterMode === "period" || sid.startsWith("year_")) {
    if (!options.periodContext || !Array.isArray(options.periodContext.periodSiHua) || options.periodContext.periodSiHua.length === 0) {
      return stripped;
    }
    const secMatches = Array.from(stripped.matchAll(/^(?:#{2,3}\s+)?\d+\.\s+[^\n]+/gmu))
      .filter((m) => !/^##\s*Phụ lục/iu.test(m[0]));
    if (secMatches.length > 1) {
      const preamble = stripped.slice(0, secMatches[0].index ?? 0);
      const secBodies = secMatches.map((m, idx) => {
        const start = m.index ?? 0;
        const end = idx + 1 < secMatches.length ? (secMatches[idx + 1].index ?? stripped.length) : stripped.length;
        return stripped.slice(start, end);
      });
      const anySectionMatched = secBodies.some((body) => {
        const lower = buildPeriodMatchingText(body).normalize("NFC").toLowerCase();
        return options.periodContext!.periodSiHua.some(
          (x) =>
            lower.includes(x.starNameVi.toLowerCase()) ||
            lower.includes(x.natalPalaceNameVi.toLowerCase()) ||
            lower.includes(x.mutagenVi.toLowerCase()),
        );
      });
      const rebuilt = secBodies.map((secText, idx) => {
        const shortLine = buildShortCanCuLine(options.periodContext, secText, {
          includeFullFallback: !anySectionMatched && idx === 0,
          includeActivatedPalace: idx === 0,
          chart: options.chart,
        });
        if (!shortLine) return secText;
        return insertCanCuIntoSectionBlock(secText.trimEnd(), shortLine) + "\n\n";
      });
      return (preamble + rebuilt.join("")).replace(/\n{3,}/g, "\n\n").trim();
    }
    const shortLine = buildShortCanCuLine(options.periodContext, undefined, { chart: options.chart });
    if (!shortLine) return stripped;
    const lines = stripped.split(/\r?\n/);
    let insertIdx = lines.length;
    for (let i = 0; i < lines.length; i += 1) {
      if (/^(?:Khuyên|Tóm lại):/iu.test(lines[i].trim())) {
        insertIdx = i;
        break;
      }
    }
    if (insertIdx === lines.length) {
      for (let i = 0; i < lines.length; i += 1) {
        const t = lines[i].trim();
        if (/^\*\s*Lưu ý(?:\s|:|$)/iu.test(t) || /^##\s*Phụ lục\s+B[1-4]\b/iu.test(t)) {
          insertIdx = i;
          break;
        }
      }
    }
    lines.splice(insertIdx, 0, shortLine);
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  if (!options.chart) return stripped;
  const expectedPalaces = SECTION_EXPECTED_PALACES_V3[sid];
  if (!expectedPalaces || expectedPalaces.length === 0) return stripped;

  const cungMixedMatches = Array.from(
    stripped.matchAll(/^(?:(?:#{2,3}\s*)?\d+\.\s*Cung\s+[^\n]+|#{2,3}\s+Cung\s+[^\n]+)/gmu),
  );
  const matches = cungMixedMatches.length > 0
    ? cungMixedMatches
    : Array.from(stripped.matchAll(/^(?:#{2,3}\s*)?\d+\.\s+[^\n]+/gmu));
  if (matches.length === 0) {
    const frags = expectedPalaces
      .map((p) => buildPalaceCanCuFragment(options.chart!, p, { includeCanChi: true, proseText: stripped }))
      .filter(Boolean);
    if (frags.length === 0) return stripped;
    return insertCanCuIntoSectionBlock(stripped, CAN_CU_PREFIX + " " + frags.join("; ") + ".");
  }

  const preamble = stripped.slice(0, matches[0].index ?? 0);
  const sections = matches.map((m, idx) => {
    const start = m.index ?? 0;
    const end = idx + 1 < matches.length ? (matches[idx + 1].index ?? stripped.length) : stripped.length;
    return {
      heading: m[0],
      body: stripped.slice(start, end),
      palaces: [] as string[],
    };
  });

  if (sid === "chapter_overview") {
    sections[0].palaces = ["Mệnh Cung"];
  } else {
    const assigned = new Set<string>();
    for (const sec of sections) {
      const found = detectPalacesInHeading(sec.heading, expectedPalaces);
      sec.palaces = found;
      for (const p of found) assigned.add(p);
    }
    for (const missingP of expectedPalaces) {
      if (assigned.has(missingP)) continue;
      if (missingP === "Điền Trạch") {
        const taiSec = sections.find((s) => s.palaces.includes("Tài Bạch")) ?? sections[sections.length - 1];
        taiSec.palaces.push(missingP);
      } else if (missingP === "Giao Hữu") {
        const hdSec = sections.find((s) => s.palaces.includes("Huynh Đệ")) ?? sections[sections.length - 1];
        hdSec.palaces.push(missingP);
      } else if (missingP === "Huynh Đệ") {
        const ghSec = sections.find((s) => s.palaces.includes("Giao Hữu")) ?? sections[sections.length - 1];
        ghSec.palaces.push(missingP);
      } else {
        sections[sections.length - 1].palaces.push(missingP);
      }
      assigned.add(missingP);
    }
  }

  const rebuiltSections = sections.map((sec) => {
    if (sec.palaces.length === 0) return sec.body;
    const frags = sec.palaces
      .map((p) => buildPalaceCanCuFragment(options.chart!, p, { includeCanChi: true, proseText: sec.body, headingText: sec.heading }))
      .filter(Boolean);
    if (frags.length === 0) return sec.body;
    const canCuLine = CAN_CU_PREFIX + " " + frags.join("; ") + ".";
    return insertCanCuIntoSectionBlock(sec.body.trimEnd(), canCuLine) + "\n\n";
  });

  return (preamble + rebuiltSections.join("")).replace(/\n{3,}/g, "\n\n").trim();
}
