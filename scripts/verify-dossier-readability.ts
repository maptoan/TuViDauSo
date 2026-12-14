import assert from "node:assert/strict";
import { generateChart } from "../src/lib/ziwei/algorithm.ts";
import {
  DOSSIER_CHAPTER_SPECS,
  DOSSIER_TEMPLATE_VERSION_V3,
  buildDossierMarkdownExport,
  buildDossierStandaloneHtmlExport,
  computeDossierSourceHash,
  type DossierChapterId,
  type DossierChapterState,
} from "../src/lib/dossier-chat-ui.ts";
import type { DossierV3ChapterId } from "../src/lib/dossier-v3/chapter-map.ts";
import {
  DOSSIER_V3_TOTAL_MAX_WORDS,
  DOSSIER_V3_TOTAL_MIN_WORDS,
  DOSSIER_V3_WORD_BANDS,
} from "../src/lib/dossier-v3/word-bands.ts";
import {
  MAX_STAR_PALACE_WORD_RATIO,
  STAR_PALACE_TOKENS_VI,
  countWords,
} from "../src/lib/dossier-v3/measure-spec.ts";
import {
  buildAppendixB1,
  buildAppendixB2,
  buildAppendixB3Examples,
  collectAppendixB4Ids,
  type DossierAppendixPayload,
} from "../src/lib/dossier-v3/appendix-builders.ts";
import { B3_TERMINOLOGY_TEMPLATE } from "../src/lib/dossier-v3/b3-terminology-template.ts";
import {
  renderAppendixHtml,
  renderAppendixMarkdown,
} from "../src/lib/dossier-v3/appendix-render.ts";
import { lintClarity } from "../server/knowledge-base/clarity-gate.ts";
import { auditDossierSummaryText } from "../server/dossier-summary.ts";

let failures = 0;

function check(label: string, fn: () => void): void {
  try {
    fn();
    console.log("PASS: " + label);
  } catch (err) {
    failures += 1;
    const msg = err instanceof Error ? err.message : String(err);
    console.error("FAIL: " + label + " -> " + msg);
  }
}

function buildNaturalProse(targetWords: number, leadSentence: string): string {
  const fillers = [
    "Với mỗi việc phải quyết, đương số ghi hạn chót và người liên quan; việc đến hạn trong tuần thì quyết trước, việc chưa đến hạn thì ghi ngày xem lại cụ thể, không quyết dồn nhiều việc trong một ngày.",
  ];
  const chunks: string[] = [leadSentence];
  let idx = 0;
  while (countWords(chunks.join(" ")) < targetWords - 20) {
    chunks.push(fillers[idx % fillers.length]);
    idx += 1;
  }
  return chunks.join("\n\n");
}

function escapeRegex(s: string): string {
  const specials = new Set([".", "*", "+", "?", "^", "(", ")", "{", "}", "|", "[", "]", "\\"]);
  let r = "";
  for (const ch of s) { r += specials.has(ch) ? "\\" + ch : ch; }
  return r;
}
function computeStarPalaceRatio(text: string): number {
  const totalWords = countWords(text);
  if (totalWords === 0) return 0;
  const escaped = STAR_PALACE_TOKENS_VI.map((t) => escapeRegex(t));
  const re = new RegExp("(?<!\\p{L})(?:" + escaped.join("|") + ")(?!\\p{L})", "giu");
  const matches = text.normalize("NFC").match(re) ?? [];
  return Number((matches.length / totalWords).toFixed(4));
}

const sampleChart = generateChart({
  name: "Nguyễn Văn A",
  gender: "male",
  year: 1990,
  month: 5,
  day: 15,
  hour: 6,
});

const states = {} as Record<DossierChapterId, DossierChapterState>;
const chapterWordCounts: Record<string, number> = {};
const chapterRatios: Record<string, number> = {};
const chapterClIssues: Record<string, number> = {};

const leads: Record<DossierChapterId, string> = {
  chapter_overview: "1. Tổng quan bản mệnh: Cung Mệnh tại Thân tạo nền tảng tư duy linh hoạt và khả năng thích nghi tốt khi bước vào môi trường nhiều biến động [Nguồn: TV_01].",
  palaces_core: "1. Trục sự nghiệp và tài lộc: Cung Quan Lộc và Cung Tài Bạch phối hợp nhịp nhàng giúp bạn xây dựng thu nhập từ chuyên môn thực chất.",
  palaces_family: "1. Gia đạo và nội lực: Cung Phu Thê và Cung Phúc Đức nhấn mạnh giá trị của sự thấu hiểu và nề nếp sinh hoạt ổn định trong gia đình.",
  palaces_social_health: "1. Quan hệ xã hội và sức khỏe: Cung Nô Bộc và Cung Tật Ách nhắc bạn chọn lọc đối tác tin cậy và giữ nhịp nghỉ ngơi điều độ.",
  year_2026: "1. Vận hạn năm hiện tại: Trọng tâm năm 2026 đặt vào việc củng cố kỹ năng cốt lõi và giữ kỷ luật chi tiêu theo hạn chót hằng tuần.",
  year_2027: "1. Vận hạn năm kế tiếp: Năm kế tiếp mở ra cơ hội mở rộng hợp tác có chọn lọc khi nền tảng chuyên môn đã đủ vững vàng.",
  horizon_5y: "1. Bức tranh trung hạn 5 năm: Chu kỳ năm năm tới đòi hỏi sự kiên trì tích lũy uy tín nghề nghiệp và quản trị rủi ro từng bước.",
  horizon_10y: "Với mỗi việc phải quyết trong tuần, đương số ghi hạn chót và người liên quan cụ thể.",
};

for (const spec of DOSSIER_CHAPTER_SPECS) {
  const v3Id = ("chapter_" + (DOSSIER_CHAPTER_SPECS.findIndex((s) => s.id === spec.id) + 1)) as DossierV3ChapterId;
  const band = DOSSIER_V3_WORD_BANDS[v3Id];
  const body = buildNaturalProse(band.mid, leads[spec.id]);
  const wc = countWords(body);
  const ratio = computeStarPalaceRatio(body);
  const cl = lintClarity(body, { sectionId: spec.id });

  chapterWordCounts[spec.id] = wc;
  chapterRatios[spec.id] = ratio;
  chapterClIssues[spec.id] = cl.violations.length;

  states[spec.id] = {
    chapterId: spec.id,
    sectionCacheKey: "sample::" + spec.id,
    status: "completed",
    text: body,
    templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
    updatedAt: Date.now(),
  };
}

const qcBand = DOSSIER_V3_WORD_BANDS.quick_conclusion;
const qcText = buildNaturalProse(
  qcBand.mid,
  "1. Cốt tủy lá số: Cung Mệnh và Cung Quan Lộc thể hiện xu hướng phát triển ổn định khi đương số giữ kỷ luật theo hạn chót hằng tuần [Nguồn: TV_01].",
);
const sourceChapters = DOSSIER_CHAPTER_SPECS.map((s) => ({
  id: s.id,
  text: states[s.id].text ?? "",
}));
const qcAudit = auditDossierSummaryText(qcText, sourceChapters, "qc");
const qcState = {
  text: qcText,
  sourceHash: computeDossierSourceHash(sourceChapters),
  updatedAt: Date.now(),
  templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
  audit: qcAudit,
};

const appendixPayload: DossierAppendixPayload = {
  b1: buildAppendixB1(sampleChart),
  b2: buildAppendixB2(sampleChart, 2026),
  b3: {
    template: B3_TERMINOLOGY_TEMPLATE,
    examples: buildAppendixB3Examples(sampleChart),
  },
  b4: {
    ids: collectAppendixB4Ids(sourceChapters.map((c) => c.text)),
    items: [{ id: "TV_01", sourceRef: { bvids: ["BVID-01"], sourceFilePath: "kb/tu-vi.md", workTitleVi: "Tử Vi Đẩu Số Toàn Thư", groupTitleVi: "Mệnh Lý Cơ Bản" } as any }],
    missingIds: [],
  },
};

check("1. QC đạt dải từ 350–450, tỉ lệ sao/cung <= 0.18 và 0 lỗi CL", () => {
  const wc = countWords(qcText);
  const ratio = computeStarPalaceRatio(qcText);
  const cl = lintClarity(qcText, { sectionId: "quick_conclusion" });
  assert.ok(wc >= qcBand.min && wc <= qcBand.max, "QC wordCount=" + wc);
  assert.ok(ratio <= MAX_STAR_PALACE_WORD_RATIO, "QC ratio=" + ratio);
  assert.equal(cl.violations.length, 0, "QC CL issues=" + cl.violations.length);
  assert.equal(qcAudit.passed, true, "QC audit should pass");
});

check("2. Tất cả 8 chương đạt đúng dải từ, tỉ lệ sao/cung <= 0.18 và 0 lỗi CL", () => {
  let totalWords = countWords(qcText);
  for (const spec of DOSSIER_CHAPTER_SPECS) {
    const v3Id = ("chapter_" + (DOSSIER_CHAPTER_SPECS.findIndex((s) => s.id === spec.id) + 1)) as DossierV3ChapterId;
    const band = DOSSIER_V3_WORD_BANDS[v3Id];
    const wc = chapterWordCounts[spec.id];
    const ratio = chapterRatios[spec.id];
    const clCount = chapterClIssues[spec.id];
    totalWords += wc;
    assert.ok(wc >= band.min && wc <= band.max, spec.id + " wordCount=" + wc + " band=" + band.min + "-" + band.max);
    assert.ok(ratio <= MAX_STAR_PALACE_WORD_RATIO, spec.id + " ratio=" + ratio);
    assert.equal(clCount, 0, spec.id + " CL issues=" + clCount + " " + JSON.stringify(lintClarity(states[spec.id].text ?? "", { sectionId: spec.id }).violations));
  }
  assert.ok(
    totalWords >= DOSSIER_V3_TOTAL_MIN_WORDS && totalWords <= DOSSIER_V3_TOTAL_MAX_WORDS,
    "totalWords=" + totalWords,
  );
});

check("3. Phụ lục B1–B4 dựng và render được cả Markdown lẫn HTML", () => {
  const mdApp = renderAppendixMarkdown(appendixPayload);
  const htmlApp = renderAppendixHtml(appendixPayload);
  assert.ok(mdApp.includes("B1") && mdApp.includes("B4"), "MD appendix missing sections");
  assert.ok(htmlApp.includes("B1") && htmlApp.includes("B4"), "HTML appendix missing sections");
  assert.ok(appendixPayload.b4.ids.includes("TV_01") || appendixPayload.b4.ids.includes("TV_01"), "B4 should collect TV_01");
});

check("4. Xuất MD/HTML v3-2tier gồm QC (thay tóm tắt cũ), 8 chương và Phụ lục B1–B4", () => {
  const md = buildDossierMarkdownExport(sampleChart, states, new Date("2026-01-01T00:00:00Z"), {
    templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
    recordKind: "v3-2tier",
    quickConclusion: qcState,
    appendixPayload,
  });
  const html = buildDossierStandaloneHtmlExport(sampleChart, states, new Date("2026-01-01T00:00:00Z"), {
    templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
    recordKind: "v3-2tier",
    quickConclusion: qcState,
    appendixPayload,
  });
  assert.ok(md.includes("## Kết Luận Nhanh (Tầng 1)"), "MD missing QC heading");
  assert.ok(!md.includes("Cốt Tủy Lá Số (5 Câu)"), "MD should not include legacy 5-sentence summary");
  assert.ok(md.includes("Phụ Lục B1") || md.includes("B1."), "MD missing rendered appendix");
  assert.ok(html.includes("Kết Luận Nhanh (Tầng 1)"), "HTML missing QC section");
  assert.ok(html.includes("appendices-section"), "HTML missing appendices section");
});

if (failures > 0) {
  console.error("SUMMARY: " + failures + " check(s) FAILED");
  process.exit(1);
}
console.log("SUMMARY: All v3 readability checks PASSED");
