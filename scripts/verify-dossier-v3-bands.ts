import assert from "node:assert/strict";

process.env.ZIWEI_DISABLE_AUTO_LISTEN = "1";

import { generateChart } from "../src/lib/ziwei/algorithm.ts";
import {
  DOSSIER_V3_TOTAL_MAX_WORDS,
  DOSSIER_V3_TOTAL_MID_WORDS,
  DOSSIER_V3_TOTAL_MIN_WORDS,
  DOSSIER_V3_WORD_BANDS,
} from "../src/lib/dossier-v3/word-bands.ts";
import { DOSSIER_V3_CHAPTER_MAP } from "../src/lib/dossier-v3/chapter-map.ts";
import {
  DOSSIER_PALACE_GROUPS,
  VALID_DOSSIER_SECTION_IDS,
  buildChapter7HorizonFactSheetVi,
  buildChapter8ChecklistFactSheetVi,
  buildDossierSectionFactSheetVi,
  getDossierDynamicYears,
} from "../src/lib/ziwei/dossier-context.ts";
import { DOSSIER_CHAPTER_SCOPE_PALACES_VI } from "../src/lib/dossier-chat-ui.ts";
import {
  PROJECTED_FLOOR_WORDS_THRESHOLD,
  PROJECTED_TOTAL_WORDS_THRESHOLD,
} from "../server/knowledge-base/style-audit.ts";
import {
  assertProjectedWordComputations,
  computeProjectedMidTotalWords,
  computeProjectedTotalWords,
} from "../server.ts";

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

check("(a) Tổng mid=5650, max=6500, min=4800 khớp DOSSIER_V3_WORD_BANDS và ngưỡng chiếu 5500/6500", () => {
  const bands = Object.values(DOSSIER_V3_WORD_BANDS);
  assert.equal(bands.length, 9);
  const sumMin = bands.reduce((acc, b) => acc + b.min, 0);
  const sumMid = bands.reduce((acc, b) => acc + b.mid, 0);
  const sumMax = bands.reduce((acc, b) => acc + b.max, 0);
  assert.equal(sumMid, 5650);
  assert.equal(sumMax, 6500);
  assert.equal(sumMin, 4800);
  assert.equal(DOSSIER_V3_TOTAL_MID_WORDS, 5650);
  assert.equal(DOSSIER_V3_TOTAL_MAX_WORDS, 6500);
  assert.equal(DOSSIER_V3_TOTAL_MIN_WORDS, 5500);
  assert.equal(PROJECTED_FLOOR_WORDS_THRESHOLD, 5500);
  assert.equal(PROJECTED_TOTAL_WORDS_THRESHOLD, 6500);
});

check("(b) Assert chiếu computeProjectedTotalWords & computeProjectedMidTotalWords tại 0/4/8 chương", () => {
  const res = assertProjectedWordComputations();
  assert.equal(res.zeroDone.max, 6500);
  assert.equal(res.zeroDone.mid, 5650);
  assert.equal(res.fourDone.max, 5950);
  assert.equal(res.fourDone.mid, 5500);
  assert.equal(res.eightDone.max, 5650);
  assert.equal(res.eightDone.mid, 5600);
  assert.equal(computeProjectedTotalWords(0, [], "chapter_overview"), 6500);
  assert.equal(computeProjectedMidTotalWords(0, [], "chapter_overview"), 5650);
});

check("(c) Neo thời gian động với năm giả lập 2030: ch.5=2030, ch.6=2031, ch.7=2032..2039", () => {
  const dyn = getDossierDynamicYears(2030);
  assert.equal(dyn.currentYear, 2030);
  assert.equal(dyn.nextYear, 2031);
  assert.equal(dyn.horizonStartYear, 2032);
  assert.equal(dyn.horizonEndYear, 2039);

  const chart = generateChart({
    name: "Test 1977",
    year: 1977,
    month: 7,
    day: 26,
    hour: 10,
    gender: "male",
  });
  const ch7 = buildChapter7HorizonFactSheetVi(chart, 2030);
  assert.equal(ch7.startYear, 2032);
  assert.equal(ch7.endYear, 2039);
  assert.equal(ch7.horizon.rows.length, 8);
  assert.equal(ch7.horizon.rows[0]?.year, 2032);
  assert.equal(ch7.horizon.rows[7]?.year, 2039);

  const sec7 = buildDossierSectionFactSheetVi(chart, "horizon_5y", 2030);
  assert.ok(sec7.titleVi.includes("2032") && sec7.titleVi.includes("2039"));

  const ch8 = buildChapter8ChecklistFactSheetVi(chart, 2030);
  assert.equal(ch8.sourceChapters.length, 7);
  assert.ok(ch8.sourceChapters[4]?.titleVi.includes("2030"));
  assert.ok(ch8.sourceChapters[5]?.titleVi.includes("2031"));
  assert.ok(ch8.sourceChapters[6]?.titleVi.includes("2032–2039"));
});

check("(d) quick_conclusion nằm trong VALID_DOSSIER_SECTION_IDS", () => {
  assert.ok(VALID_DOSSIER_SECTION_IDS.includes("quick_conclusion"));
  assert.ok("quick_conclusion" in DOSSIER_CHAPTER_SCOPE_PALACES_VI);
});

check("(e) Ánh xạ cung: ch.2 chứa Điền Trạch (không chứa Mệnh), ch.1 chứa Mệnh Cung", () => {
  const ch1 = DOSSIER_CHAPTER_SCOPE_PALACES_VI.chapter_overview;
  const ch2 = DOSSIER_CHAPTER_SCOPE_PALACES_VI.palaces_core;
  assert.ok(ch1.includes("Mệnh Cung"));
  assert.ok(ch2.includes("Điền Trạch"));
  assert.ok(!ch2.includes("Mệnh Cung"));
  assert.ok(DOSSIER_PALACE_GROUPS.core.palaceKeys.includes("田宅"));
  assert.ok(!DOSSIER_PALACE_GROUPS.core.palaceKeys.includes("命"));
  assert.equal(DOSSIER_V3_CHAPTER_MAP.length, 9);
});

if (failures > 0) {
  console.error("Tổng lỗi: " + failures);
  process.exit(1);
}
console.log("=== TẤT CẢ 5 MỤC verify:dossier-v3-bands ĐỀU PASS ===");
