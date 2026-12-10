import { BRIGHTNESS_9_TO_4, type BrightnessLevel9Vi } from "./brightness-map.ts";
import { CAN_CU_NGAN_PREFIX, CAN_CU_PREFIX } from "./can-cu-syntax.ts";
import { STAR_PALACE_TOKENS_VI } from "./measure-spec.ts";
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

const SECTION_EXPECTED_PALACES_V3: Record<string, readonly string[]> = {
  chapter_overview: ["Mệnh Cung"],
  palaces_core: ["Quan Lộc", "Tài Bạch", "Điền Trạch", "Thiên Di"],
  palaces_family: ["Phu Thê", "Tử Nữ", "Phúc Đức"],
  palaces_social_health: ["Phụ Mẫu", "Huynh Đệ", "Giao Hữu", "Tật Ách"],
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

export function buildShortCanCuLine(periodContext?: YunxianPeriodContext | null): string | null {
  if (!periodContext || !Array.isArray(periodContext.periodSiHua) || periodContext.periodSiHua.length === 0) {
    return null;
  }
  const kyItems = periodContext.periodSiHua.filter((x) => /Kỵ/iu.test(x.mutagenVi));
  const locItems = periodContext.periodSiHua.filter((x) => /Lộc/iu.test(x.mutagenVi));
  const bits: string[] = [];
  if (kyItems.length >= 2) {
    bits.push("Song Kỵ (" + kyItems.map((x) => x.starNameVi).join(", ") + ")");
  } else if (kyItems.length === 1) {
    const k = kyItems[0];
    bits.push("Hóa Kỵ (" + k.starNameVi + " tại " + k.natalPalaceNameVi + ")");
  }
  if (locItems.length >= 2) {
    bits.push("Song Lộc (" + locItems.map((x) => x.starNameVi).join(", ") + ")");
  }
  if (bits.length === 0) {
    const first = periodContext.periodSiHua[0];
    bits.push(first.mutagenVi + " (" + first.starNameVi + " tại " + first.natalPalaceNameVi + ")");
  }
  return CAN_CU_NGAN_PREFIX + " " + bits.join("; ") + ".";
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

function stripModelCanCuLines(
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
    const shortLine = buildShortCanCuLine(options.periodContext);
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

  const cungNumberedMatches = Array.from(stripped.matchAll(/^(?:#{2,3}\s*)?\d+\.\s*Cung\s+[^\n]+/gmu));
  const legacyCungMatches = cungNumberedMatches.length === 0
    ? Array.from(stripped.matchAll(/^#{2,3}\s+Cung\s+[^\n]+/gmu))
    : [];
  const matches = cungNumberedMatches.length > 0
    ? cungNumberedMatches
    : legacyCungMatches.length > 0
      ? legacyCungMatches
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
