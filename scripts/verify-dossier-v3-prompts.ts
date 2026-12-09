import assert from "node:assert/strict";

process.env.ZIWEI_DISABLE_AUTO_LISTEN = "1";

import { generateChart } from "../src/lib/ziwei/algorithm.ts";
import { formatChartSummaryVi } from "../src/lib/ziwei/vi-i18n.ts";
import { buildYunxianPeriodContext } from "../src/lib/ziwei/yunxian-context.ts";
import {
  VALID_DOSSIER_SECTION_IDS,
  getDossierDynamicYears,
  type DossierSectionId,
} from "../src/lib/ziwei/dossier-context.ts";
import {
  CAN_CU_MAX_WORDS,
  CAN_CU_NGAN_PREFIX,
  CAN_CU_PREFIX,
} from "../src/lib/dossier-v3/can-cu-syntax.ts";
import { CL00_REPLACEMENTS } from "../src/lib/dossier-v3/cl-dictionaries.ts";
import { DOSSIER_V3_WORD_BANDS } from "../src/lib/dossier-v3/word-bands.ts";
import {
  buildStrictDossierSectionPrompt,
  buildStrictPeriodAiPrompt,
} from "../server.ts";

const CL_GATE_SAMPLE_SENTENCE =
  "Năm 2028 dễ lo nghĩ thái quá. Với mỗi việc phải quyết, đương số ghi hạn chót và người liên quan; việc đến hạn trong tuần thì quyết trước, việc chưa đến hạn thì ghi ngày xem lại cụ thể, không quyết dồn nhiều việc trong một ngày.";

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

const sampleChart = generateChart({
  name: "Nguyễn Văn An",
  year: 1995,
  month: 8,
  day: 16,
  hour: 7,
  gender: "male",
});
const chartSummary = formatChartSummaryVi(sampleChart);
const dyn = getDossierDynamicYears();

const sectionPrompts = new Map<DossierSectionId, ReturnType<typeof buildStrictDossierSectionPrompt>>();
for (const sid of VALID_DOSSIER_SECTION_IDS) {
  sectionPrompts.set(sid, buildStrictDossierSectionPrompt(sampleChart, sid));
}

const ctx2026 = buildYunxianPeriodContext(sampleChart, { mode: "liunian", year: dyn.currentYear });
const ctx2027 = buildYunxianPeriodContext(sampleChart, { mode: "liunian", year: dyn.nextYear });
assert.ok(ctx2026, "ctx2026 must exist");
assert.ok(ctx2027, "ctx2027 must exist");

const periodCurrent = buildStrictPeriodAiPrompt(ctx2026, chartSummary, sampleChart);
const periodNext = buildStrictPeriodAiPrompt(ctx2027, chartSummary, sampleChart);

const bandBySectionId: Record<DossierSectionId, { min: number; mid: number; max: number }> = {
  quick_conclusion: DOSSIER_V3_WORD_BANDS.quick_conclusion,
  chapter_overview: DOSSIER_V3_WORD_BANDS.chapter_1,
  palaces_core: DOSSIER_V3_WORD_BANDS.chapter_2,
  palaces_family: DOSSIER_V3_WORD_BANDS.chapter_3,
  palaces_social_health: DOSSIER_V3_WORD_BANDS.chapter_4,
  horizon_5y: DOSSIER_V3_WORD_BANDS.chapter_7,
  horizon_10y: DOSSIER_V3_WORD_BANDS.chapter_8,
};

check("1. Prompt chương cung/tổng quan/ch.8/QC chứa cú pháp Căn cứ và giới hạn 60 từ", () => {
  for (const sid of ["palaces_core", "palaces_family", "palaces_social_health", "chapter_overview", "horizon_10y", "quick_conclusion"] as const) {
    const res = sectionPrompts.get(sid)!;
    assert.ok(res.systemInstruction.includes(CAN_CU_PREFIX), sid + " thiếu tiền tố Căn cứ:");
    assert.ok(res.systemInstruction.includes(String(CAN_CU_MAX_WORDS)), sid + " thiếu giới hạn 60 từ");
  }
});

check("2. Mọi prompt (cung, horizon_5y, horizon_10y, year_2026, year_2027) chứa câu mẫu đạt cổng nguyên văn", () => {
  for (const sid of VALID_DOSSIER_SECTION_IDS) {
    const res = sectionPrompts.get(sid)!;
    assert.ok(res.systemInstruction.includes(CL_GATE_SAMPLE_SENTENCE), sid + " thiếu câu mẫu đạt cổng");
  }
  assert.ok(periodCurrent.systemInstruction.includes(CL_GATE_SAMPLE_SENTENCE), "year_2026 thiếu câu mẫu đạt cổng");
  assert.ok(periodNext.systemInstruction.includes(CL_GATE_SAMPLE_SENTENCE), "year_2027 thiếu câu mẫu đạt cổng");
});

check("3. Mọi prompt chứa cả hai cụm cấm CL-00 và hai cụm thay thế sinh từ CL00_REPLACEMENTS", () => {
  const allTargets = [
    ...Array.from(sectionPrompts.values()).map((r) => r.systemInstruction),
    periodCurrent.systemInstruction,
    periodNext.systemInstruction,
  ];
  for (const sys of allTargets) {
    for (const entry of CL00_REPLACEMENTS) {
      assert.ok(sys.includes(entry.id), "Thiếu " + entry.id);
      assert.ok(sys.includes(entry.forbidden), "Thiếu cụm cấm " + entry.forbidden);
      assert.ok(sys.includes(entry.replacement), "Thiếu cụm thay thế " + entry.replacement);
    }
  }
});

check("4. Prompt chứa đúng min/mid/max của từng sectionId và period theo word-bands", () => {
  for (const sid of VALID_DOSSIER_SECTION_IDS) {
    const res = sectionPrompts.get(sid)!;
    const band = bandBySectionId[sid];
    assert.equal(res.expectedMinWords, band.min, sid + " expectedMinWords lệch");
    assert.equal(res.expectedMaxWords, band.max, sid + " expectedMaxWords lệch");
    assert.ok(res.systemInstruction.includes(String(band.min)), sid + " thiếu min " + band.min);
    assert.ok(res.systemInstruction.includes(String(band.mid)), sid + " thiếu mid " + band.mid);
    assert.ok(res.systemInstruction.includes(String(band.max)), sid + " thiếu max " + band.max);
  }
  const b5 = DOSSIER_V3_WORD_BANDS.chapter_5;
  assert.ok(periodCurrent.systemInstruction.includes(String(b5.min)), "year_2026 thiếu min");
  assert.ok(periodCurrent.systemInstruction.includes(String(b5.mid)), "year_2026 thiếu mid");
  assert.ok(periodCurrent.systemInstruction.includes(String(b5.max)), "year_2026 thiếu max");
  const b6 = DOSSIER_V3_WORD_BANDS.chapter_6;
  assert.ok(periodNext.systemInstruction.includes(String(b6.min)), "year_2027 thiếu min");
  assert.ok(periodNext.systemInstruction.includes(String(b6.mid)), "year_2027 thiếu mid");
  assert.ok(periodNext.systemInstruction.includes(String(b6.max)), "year_2027 thiếu max");
});

check("5. Prompt period và horizon_5y chứa Căn cứ ngắn và bỏ yêu cầu 4 câu Hóa trong thân bài", () => {
  for (const sys of [periodCurrent.systemInstruction, periodNext.systemInstruction, sectionPrompts.get("horizon_5y")!.systemInstruction]) {
    assert.ok(sys.includes(CAN_CU_NGAN_PREFIX), "Thiếu Căn cứ ngắn:");
    assert.ok(!sys.includes("ĐỦ CẢ 4 SAO TỨ HÓA CỦA KỲ HẠN"), "Vẫn còn yêu cầu 4 Hóa trong thân bài");
    assert.ok(!sys.includes("Mỗi khối năm nêu đủ 4 Hóa, mỗi Hóa đúng 1 câu"), "Vẫn còn yêu cầu 4 câu Hóa trong thân bài");
  }
});

check("6. Prompt không chứa 10000 làm sàn tổng và không chứa 2026/2027 đóng cứng ngoài năm động hiện tại", () => {
  const allSys = [
    ...Array.from(sectionPrompts.values()).map((r) => r.systemInstruction),
    periodCurrent.systemInstruction,
    periodNext.systemInstruction,
  ];
  for (const sys of allSys) {
    assert.ok(!sys.includes("10000") && !sys.includes("10.000"), "Còn sàn tổng 10000 cũ");
    assert.ok(!sys.includes("1025"), "Còn số 1025 cũ");
    if (dyn.currentYear !== 2026) {
      assert.ok(!sys.includes("2026"), "Còn năm 2026 đóng cứng");
    }
    if (dyn.nextYear !== 2027) {
      assert.ok(!sys.includes("2027"), "Còn năm 2027 đóng cứng");
    }
  }
  // Kiểm tra thêm: horizon_5y chứa dải năm động +2..+9
  const h5Sys = sectionPrompts.get("horizon_5y")!.systemInstruction;
  assert.ok(h5Sys.includes(dyn.horizonStartYear + "–" + dyn.horizonEndYear), "horizon_5y thiếu dải năm động");
});

if (failures > 0) {
  console.error("Tổng lỗi: " + failures);
  process.exit(1);
}
console.log("=== TẤT CẢ 6 MỤC verify:dossier-v3-prompts ĐỀU PASS ===");
