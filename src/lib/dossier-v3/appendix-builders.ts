/**
 * Pure builders cho Phụ lục kỹ thuật B1–B4 (Gói B-4).
 * Sinh xác định từ ZiweiChart + buildMultiYearHorizonContext + getSiHuaByStem/getLiuNianSiHua.
 */

import type { Palace, SiHua, Star, ZiweiChart } from "../ziwei/types.ts";
import {
  BRIGHTNESS_9_TO_4,
  type BrightnessLevel9Vi,
  type BrightnessTier4Vi,
} from "./brightness-map.ts";
import type { B3TerminologyTemplate } from "./b3-terminology-template.ts";
import {
  buildMultiYearHorizonContext,
  getDossierDynamicYears,
} from "../ziwei/dossier-context.ts";
import {
  detectSelfSihua,
  getLiuNianSiHua,
  getSiHuaByStem,
  getYearBranchIndex,
  getYearStemIndex,
} from "../ziwei/sihua.ts";
import {
  VI_BRANCHES,
  VI_STEMS,
  translateBrightness,
  translatePalaceName,
  translateSiHua,
  translateStarName,
} from "../ziwei/vi-i18n.ts";

export interface AppendixSourceRef {
  citationId: string;
  tradition: "ni_haixia_tianji" | "ziwei_classics";
  sourceLicense: string;
  workTitleVi: string;
  groupTitleVi: string;
  bvids: string[];
  timeRangeHms?: string;
  sourceFilePath: string;
  sourceLineNumbers: number[];
}

export interface AppendixB1MajorStar {
  nameCn: string;
  nameVi: string;
  brightness9Vi: BrightnessLevel9Vi | null;
  brightness4Vi: BrightnessTier4Vi | null;
  natalSiHuaCn: SiHua | null;
  natalSiHuaVi: string | null;
  displayText: string;
}

export interface AppendixB1SelfSihuaItem {
  siHuaCn: SiHua;
  siHuaVi: string;
  starNameCn: string;
  starNameVi: string;
  displayText: string;
}

export interface AppendixB1Row {
  branch: number;
  stem: number;
  palaceNameCn: string;
  palaceNameVi: string;
  ganZhiVi: string;
  isMingGong: boolean;
  isShenGong: boolean;
  daXianAgeRangeVi: string | null;
  isCurrentDaXian: boolean;
  majorStars: AppendixB1MajorStar[];
  isEmptyPalace: boolean;
  borrowedFromPalaceVi: string | null;
  borrowedStarsVi: string[];
  borrowedNoteVi: string | null;
  natalSiHuaList: Array<{ starNameVi: string; siHuaVi: string }>;
  selfSihuaList: AppendixB1SelfSihuaItem[];
  minorAndAuxStarsVi: string[];
}

export interface AppendixB1Data {
  rows: AppendixB1Row[];
  natalStemVi: string;
  natalSiHuaSummaryVi: string;
  borrowedNotesVi: string[];
}

export interface AppendixB2SiHuaEntry {
  siHuaCn: SiHua;
  siHuaVi: string;
  tagVi: string;
  starNameCn: string;
  starNameVi: string;
  palaceNameVi: string;
  liuNianPalaceVi: string;
}

export interface AppendixB2Row {
  year: number;
  stemIndex: number;
  branchIndex: number;
  ganZhiVi: string;
  nominalAge: number;
  daXianLabelVi: string;
  daXianTransitionVi: string | null;
  liuMingBranch: number;
  liuMingBranchVi: string;
  liuMingPalaceVi: string;
  liuNianSiHua: {
    loc: AppendixB2SiHuaEntry;
    quyen: AppendixB2SiHuaEntry;
    khoa: AppendixB2SiHuaEntry;
    ky: AppendixB2SiHuaEntry;
    allFour: AppendixB2SiHuaEntry[];
  };
  highlightFlags: string[];
}

export interface AppendixB2Data {
  startYear: number;
  endYear: number;
  rows: AppendixB2Row[];
  daXianTransitions: Array<{ year: number; descriptionVi: string }>;
}

export type AppendixB3ExampleKind =
  | "borrowed_stars"
  | "opposite_pair"
  | "natal_hua_ky";

export interface AppendixB3Example {
  kind: AppendixB3ExampleKind;
  titleVi: string;
  descriptionVi: string;
}

export interface AppendixB4Item {
  id: string;
  sourceRef: AppendixSourceRef;
}

export interface AppendixB4Data {
  ids: string[];
  items: AppendixB4Item[];
  missingIds: string[];
}

export interface DossierAppendixPayload {
  b1: AppendixB1Data;
  b2: AppendixB2Data;
  b3: {
    template: B3TerminologyTemplate;
    examples: AppendixB3Example[];
  };
  b4: AppendixB4Data;
}

const SIHUA_ORDER: readonly SiHua[] = ["禄", "权", "科", "忌"];

const SIHUA_TAG_VI: Record<SiHua, string> = {
  "禄": "Lộc",
  "权": "Quyền",
  "科": "Khoa",
  "忌": "Kỵ",
};

function formatGanZhiVi(stem: number, branch: number): string {
  const s = VI_STEMS[((stem % 10) + 10) % 10] ?? "";
  const b = VI_BRANCHES[((branch % 12) + 12) % 12] ?? "";
  return (s + " " + b).trim();
}

function mapStarBrightness(star: Star): {
  brightness9Vi: BrightnessLevel9Vi | null;
  brightness4Vi: BrightnessTier4Vi | null;
} {
  if (star.brightnessRaw) {
    const level9 = translateBrightness(star.brightnessRaw) as BrightnessLevel9Vi;
    const tier4 = BRIGHTNESS_9_TO_4[level9] ?? null;
    if (tier4) {
      return { brightness9Vi: level9, brightness4Vi: tier4 };
    }
  }
  if (star.brightness === "bright") {
    return { brightness9Vi: null, brightness4Vi: "thế mạnh" };
  }
  if (star.brightness === "normal") {
    return { brightness9Vi: null, brightness4Vi: "trung bình" };
  }
  if (star.brightness === "dim") {
    return { brightness9Vi: null, brightness4Vi: "thế yếu" };
  }
  return { brightness9Vi: null, brightness4Vi: null };
}

function resolveOppositePalace(chart: ZiweiChart, branch: number): Palace | undefined {
  const oppBranch = (branch + 6) % 12;
  return chart.palaces.find((p) => p.branch === oppBranch);
}

export function buildAppendixB1(chart: ZiweiChart): AppendixB1Data {
  const natalStemIdx = chart.lunarInfo.yearStem;
  const natalStemVi = VI_STEMS[((natalStemIdx % 10) + 10) % 10] ?? "";
  const natalTransforms = getSiHuaByStem(natalStemIdx);
  const natalSiHuaSummaryVi = SIHUA_ORDER.map((sh) => {
    const starCn = natalTransforms[sh];
    return translateStarName(starCn) + " " + translateSiHua(sh);
  }).join(", ");

  const borrowedNotesVi: string[] = [];

  const rows: AppendixB1Row[] = chart.palaces.map((palace) => {
    const palaceNameVi = translatePalaceName(palace.name);
    const ganZhiVi = formatGanZhiVi(palace.stem, palace.branch);
    const isMingGong = Boolean(palace.isMingGong || palace.branch === chart.mingGongBranch);
    const isShenGong = Boolean(palace.isShenGong || palace.branch === chart.shenGongBranch);

    const daXianAgeRangeVi = palace.daXianAge
      ? String(palace.daXianAge[0]) + "–" + String(palace.daXianAge[1]) + " tuổi"
      : null;

    const majorRaw = palace.stars.filter((s) => s.type === "major");
    const majorStars: AppendixB1MajorStar[] = majorRaw.map((s) => {
      const nameVi = translateStarName(s.name);
      const { brightness9Vi, brightness4Vi } = mapStarBrightness(s);
      const natalSiHuaCn = s.siHua ?? null;
      const natalSiHuaVi = natalSiHuaCn ? translateSiHua(natalSiHuaCn) : null;
      const parts = [nameVi];
      if (brightness4Vi) parts.push("[" + brightness4Vi + "]");
      if (natalSiHuaVi) parts.push(natalSiHuaVi);
      return {
        nameCn: s.name,
        nameVi,
        brightness9Vi,
        brightness4Vi,
        natalSiHuaCn,
        natalSiHuaVi,
        displayText: parts.join(" "),
      };
    });

    const isEmptyPalace = majorStars.length === 0;
    let borrowedFromPalaceVi: string | null = null;
    let borrowedStarsVi: string[] = [];
    let borrowedNoteVi: string | null = null;

    if (isEmptyPalace) {
      const oppPalace = resolveOppositePalace(chart, palace.branch);
      borrowedFromPalaceVi = palace.borrowedFromName
        ? translatePalaceName(palace.borrowedFromName)
        : oppPalace
          ? translatePalaceName(oppPalace.name)
          : null;
      const rawBorrowed =
        palace.borrowedStars && palace.borrowedStars.length > 0
          ? palace.borrowedStars
          : oppPalace
            ? oppPalace.stars.filter((s) => s.type === "major").map((s) => s.name)
            : [];
      borrowedStarsVi = rawBorrowed.map((name) => translateStarName(name));
      if (borrowedStarsVi.length > 0 && borrowedFromPalaceVi) {
        borrowedNoteVi =
          "Vô chính diệu (mượn " +
          borrowedStarsVi.join(", ") +
          " từ " +
          borrowedFromPalaceVi +
          ")";
        borrowedNotesVi.push(
          "Cung " +
            palaceNameVi +
            " vô chính diệu, mượn " +
            borrowedStarsVi.join(" và ") +
            " từ cung " +
            borrowedFromPalaceVi +
            ".",
        );
      } else {
        borrowedNoteVi = "Vô chính diệu";
      }
    }

    const natalSiHuaList = palace.stars
      .filter((s) => Boolean(s.siHua))
      .map((s) => ({
        starNameVi: translateStarName(s.name),
        siHuaVi: translateSiHua(s.siHua!),
      }));

    const rawSelfSihua =
      palace.selfSihua && palace.selfSihua.length > 0
        ? palace.selfSihua
        : detectSelfSihua(palace);
    const selfSihuaList: AppendixB1SelfSihuaItem[] = rawSelfSihua.map((item) => {
      const siHuaVi = "Tự " + translateSiHua(item.siHua);
      const starNameVi = translateStarName(item.starName);
      return {
        siHuaCn: item.siHua,
        siHuaVi,
        starNameCn: item.starName,
        starNameVi,
        displayText: siHuaVi + " (" + starNameVi + ")",
      };
    });

    const minorAndAuxStarsVi = palace.stars
      .filter((s) => s.type !== "major")
      .map((s) => translateStarName(s.name));

    return {
      branch: palace.branch,
      stem: palace.stem,
      palaceNameCn: palace.name,
      palaceNameVi,
      ganZhiVi,
      isMingGong,
      isShenGong,
      daXianAgeRangeVi,
      isCurrentDaXian: Boolean(palace.isCurrentDaXian),
      majorStars,
      isEmptyPalace,
      borrowedFromPalaceVi,
      borrowedStarsVi,
      borrowedNoteVi,
      natalSiHuaList,
      selfSihuaList,
      minorAndAuxStarsVi,
    };
  });

  return {
    rows,
    natalStemVi,
    natalSiHuaSummaryVi,
    borrowedNotesVi,
  };
}

function mapB2SiHuaEntry(
  item: {
    mutagenKey: SiHua;
    mutagenVi: string;
    starNameCn: string;
    starNameVi: string;
    natalPalaceNameVi: string;
    periodPalaceRoleVi: string;
  },
): AppendixB2SiHuaEntry {
  return {
    siHuaCn: item.mutagenKey,
    siHuaVi: item.mutagenVi,
    tagVi: SIHUA_TAG_VI[item.mutagenKey],
    starNameCn: item.starNameCn,
    starNameVi: item.starNameVi,
    palaceNameVi: item.natalPalaceNameVi,
    liuNianPalaceVi: item.periodPalaceRoleVi,
  };
}

export function buildAppendixB2(
  chart: ZiweiChart,
  referenceYear?: number,
): AppendixB2Data {
  const { currentYear, horizonEndYear } = getDossierDynamicYears(referenceYear);
  const horizon = buildMultiYearHorizonContext(chart, currentYear, horizonEndYear);
  const transitionByYear = new Map<number, string>();
  for (const t of horizon.daXianTransitions) {
    transitionByYear.set(t.year, t.descriptionVi);
  }

  const rows: AppendixB2Row[] = horizon.rows.map((row) => {
    const stemIndex = getYearStemIndex(row.year);
    const branchIndex = getYearBranchIndex(row.year);
    // Xác minh đồng bộ với getLiuNianSiHua / getSiHuaByStem hiện hành
    const directLn = getLiuNianSiHua(row.year);
    const directTransforms = getSiHuaByStem(stemIndex);
    if (directLn.transforms["禄"] !== directTransforms["禄"]) {
      throw new Error("Lưu Niên Tứ Hóa không đồng bộ tại năm " + String(row.year));
    }

    const loc = mapB2SiHuaEntry(row.liuNianSiHua.loc);
    const quyen = mapB2SiHuaEntry(row.liuNianSiHua.quyen);
    const khoa = mapB2SiHuaEntry(row.liuNianSiHua.khoa);
    const ky = mapB2SiHuaEntry(row.liuNianSiHua.ky);

    const daXianTransitionVi =
      transitionByYear.get(row.year) ??
      (row.isDaXianTransitionYear
        ? "Chuyển Đại Hạn sang " +
          row.governingDaXian.palaceNameVi +
          " (" +
          row.governingDaXian.ageRangeVi +
          ")"
        : null);

    return {
      year: row.year,
      stemIndex,
      branchIndex,
      ganZhiVi: row.lunarGanZhiVi,
      nominalAge: row.nominalAge,
      daXianLabelVi: row.governingDaXian.labelVi,
      daXianTransitionVi,
      liuMingBranch: row.activatedPalace.branch,
      liuMingBranchVi: row.activatedPalace.branchVi,
      liuMingPalaceVi: row.activatedPalace.natalPalaceNameVi,
      liuNianSiHua: {
        loc,
        quyen,
        khoa,
        ky,
        allFour: [loc, quyen, khoa, ky],
      },
      highlightFlags: [...row.highlightFlags],
    };
  });

  return {
    startYear: currentYear,
    endYear: horizonEndYear,
    rows,
    daXianTransitions: horizon.daXianTransitions.map((t) => ({ ...t })),
  };
}

export function buildAppendixB3Examples(chart: ZiweiChart): AppendixB3Example[] {
  const b1 = buildAppendixB1(chart);
  const examples: AppendixB3Example[] = [];

  // 1. Cung vô chính diệu mượn sao nào
  const emptyRows = b1.rows.filter((r) => r.isEmptyPalace && r.borrowedStarsVi.length > 0);
  if (emptyRows.length > 0) {
    const firstEmpty = emptyRows[0];
    const summaryParts = emptyRows.slice(0, 2).map((r) => {
      return (
        "Cung " +
        r.palaceNameVi +
        " (" +
        r.ganZhiVi +
        ") vô chính diệu, mượn " +
        r.borrowedStarsVi.join(" và ") +
        " từ cung " +
        (r.borrowedFromPalaceVi ?? "đối diện")
      );
    });
    examples.push({
      kind: "borrowed_stars",
      titleVi: "Vô chính diệu, mượn sao (" + firstEmpty.palaceNameVi + ")",
      descriptionVi: summaryParts.join("; ") + ".",
    });
  }

  // 2. Cặp đối diện tiêu biểu (ưu tiên trục Mệnh - Thiên Di)
  const mingRow = b1.rows.find((r) => r.isMingGong) ?? b1.rows[0];
  if (mingRow) {
    const oppRow = b1.rows.find((r) => r.branch === (mingRow.branch + 6) % 12);
    if (oppRow) {
      const mingStars =
        mingRow.majorStars.length > 0
          ? mingRow.majorStars.map((s) => s.displayText).join(", ")
          : mingRow.borrowedNoteVi ?? "Vô chính diệu";
      const oppStars =
        oppRow.majorStars.length > 0
          ? oppRow.majorStars.map((s) => s.displayText).join(", ")
          : oppRow.borrowedNoteVi ?? "Vô chính diệu";
      examples.push({
        kind: "opposite_pair",
        titleVi: "Cặp đối diện tiêu biểu (" + mingRow.palaceNameVi + " ↔ " + oppRow.palaceNameVi + ")",
        descriptionVi:
          "Cung " +
          mingRow.palaceNameVi +
          " (" +
          mingRow.ganZhiVi +
          ": " +
          mingStars +
          ") đối chiếu trực tiếp với cung " +
          oppRow.palaceNameVi +
          " (" +
          oppRow.ganZhiVi +
          ": " +
          oppStars +
          ").",
      });
    }
  }

  // 3. Hóa Kỵ bản mệnh nằm cung nào
  const kyRow = b1.rows.find((r) =>
    r.majorStars.some((s) => s.natalSiHuaCn === "忌") ||
    r.natalSiHuaList.some((x) => x.siHuaVi === "Hóa Kỵ"),
  );
  if (kyRow) {
    const kyMajor = kyRow.majorStars.find((s) => s.natalSiHuaCn === "忌");
    const kyStarText = kyMajor
      ? kyMajor.displayText
      : kyRow.natalSiHuaList.find((x) => x.siHuaVi === "Hóa Kỵ")?.starNameVi + " Hóa Kỵ";
    const oppRow = b1.rows.find((r) => r.branch === (kyRow.branch + 6) % 12);
    const oppSuffix = oppRow
      ? ", xung chiếu sang cung " + oppRow.palaceNameVi + " (" + oppRow.ganZhiVi + ")"
      : "";
    examples.push({
      kind: "natal_hua_ky",
      titleVi: "Hóa Kỵ bản mệnh tại cung " + kyRow.palaceNameVi,
      descriptionVi:
        "Can năm " +
        b1.natalStemVi +
        " đưa Hóa Kỵ vào sao " +
        kyStarText +
        " ở cung " +
        kyRow.palaceNameVi +
        " (" +
        kyRow.ganZhiVi +
        ")" +
        oppSuffix +
        ".",
    });
  }

  return examples;
}

const CITATION_TAG_REGEX = /\[Nguồn:\s*([^\]]*)\]/giu;

export function collectAppendixB4Ids(
  chapterTexts: string | readonly (string | null | undefined)[],
): string[] {
  const texts = typeof chapterTexts === "string" ? [chapterTexts] : chapterTexts;
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const text of texts) {
    if (typeof text !== "string" || !text) continue;
    CITATION_TAG_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null = CITATION_TAG_REGEX.exec(text);
    while (match !== null) {
      const rawInner = match[1] ?? "";
      const parts = rawInner.split(/[,;\s]+/u);
      for (const part of parts) {
        const cleaned = part.trim().toUpperCase();
        if (!cleaned) continue;
        if (!seen.has(cleaned)) {
          seen.add(cleaned);
          ordered.push(cleaned);
        }
      }
      match = CITATION_TAG_REGEX.exec(text);
    }
  }

  return ordered;
}
