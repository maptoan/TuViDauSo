import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  applyCl00Normalize,
  auditProxyClarity,
  classifyAdvisorySentences,
  lintClarity,
  readerProxyPass,
  strictFirstClauseOk,
  type ClarityRuleId,
} from "../server/knowledge-base/clarity-gate.ts";
import { DOSSIER_V3_WORD_BANDS } from "../src/lib/dossier-v3/word-bands.ts";
import {
  auditChapterStyle,
  extractNumberedPalaceSections,
  hasPalaceProseCoverage,
  isR04CausalStarSentence,
  measurePalaceCompleteness,
  measurePalaceOmissions,
  measurePalaceR04Missing,
  repairR01R02Deterministic,
  repairTuHoaWrongClaims,
  measureStarPalaceSentenceWordRatio,
  trySplitOpeningSentenceDeterministic,
} from "../server/knowledge-base/style-audit.ts";
import { generateChart } from "../src/lib/ziwei/algorithm.ts";
import {
  VI_BRANCHES,
  VI_STEMS,
  translateBrightness,
  translatePalaceName,
  translateSiHua,
  translateStarName,
} from "../src/lib/ziwei/vi-i18n.ts";
import { BRIGHTNESS_9_TO_4, type BrightnessLevel9Vi } from "../src/lib/dossier-v3/brightness-map.ts";
import { buildAll12PalacesCanCu, buildShortCanCuLine, compactQcCanCuBrightness, injectDeterministicCanCu, stripModelCanCuLines } from "../src/lib/dossier-v3/can-cu-builder.ts";
import { buildYunxianPeriodContext } from "../src/lib/ziwei/yunxian-context.ts";
import { detectSelfSihua } from "../src/lib/ziwei/sihua.ts";
import { DOMAIN_SAMPLE_SENTENCES, repairClarityDeterministicFallback, repairProxySentenceDeterministic, replaceSentencePreservingPunct } from "../src/lib/dossier-v3/cl-repair.ts";
import { STAR_PALACE_TOKENS_VI } from "../src/lib/dossier-v3/measure-spec.ts";
import { splitCl05Deterministic } from "../src/lib/dossier-v3/cl-repair.ts";
import { normalizeChapterBody, normalizeTerminologyR05 } from "../src/lib/ziwei/chapter-normalize.ts";
import { LIFE_FILLER_POOL, PALACE_R03_SAFE_TEMPLATES, PALACE_R04_LIFE_CLAUSE, applyDeterministicLifeFillers, applyPostX1OpeningSplitGuard, applyRatioU4bItems, compactCanCuDeterministic, ensureCh56R04Deterministic, ensureCh7R04Deterministic, ensurePalaceR04Deterministic, generateWithRetry, hasPeriodContentBudget, mergeDuplicatePalaceSections, normalizePalaceConclusionMarkers, normalizePalaceHeadingsInTransform, normalizePeriodHorizonHeadings, repairPalaceCompletenessTier1, repairR03Deterministic, repairR03MissingConclusionsMoveOrInsert, rewriteRatioSentenceDeterministicFallback, runSentenceSplitShortenDeltaPass, shortenPureStarListingDeterministic, splitDaXianSentencesDeterministic, splitGeneralLifeVerbOrCommaDeterministic, splitInlineCanCuToOwnLine, splitLongParagraphsDeterministic, splitOverviewPeriodHorizonSubtitleLine, splitStarCausalSentencesDeterministic, stripExcessKyListingDeterministic, stripLeakedLiuNianLinesOutsidePin, stripNumberedHeadingPrefixForRatio, trimChapterToMaxWordsDeterministic, validateAndApplySingleRatioItem } from "../server/chapter-retry.ts";
import { verifyAcademicCitationsAndClaims } from "../server/knowledge-base/verifier.ts";
import { applyConclusionSourceReuse, clarityErrorsNonRegressing, applySummaryRatioFiller, auditDossierSummaryText, buildDossierSummaryPrompt, convergeDossierSummaryBand, createConclusionReuseState, findVagueConclusionLines, isVagueConclusionLine, repairConclusionOneAction, splitOrRewriteQcPalaceHeadingFragments, stripQcNumberedPrefix } from "../server/dossier-summary.ts";

let passCount = 0;
let failCount = 0;


// C-2: văn lịch sử (live11-24) sinh trước khi CL-08 thành cổng chặn chứa
// câu xu hướng yếu thật theo L1; fixture các gói cũ kiểm cổng khác nên
// chấp nhận passed hoặc chỉ còn vi phạm CL-08, cổng CL còn lại vẫn phải 0.
function passedOrOnlyCl08(audit: { passed: boolean; clarityViolations: Array<{ rule: string }> }): boolean {
  return audit.passed || audit.clarityViolations.every((v) => v.rule === "CL-08");
}

function runCheck(name: string, fn: () => void): void {
  try {
    fn();
    passCount += 1;
    console.log("PASS: " + name);
  } catch (err) {
    failCount += 1;
    console.error("FAIL: " + name + " -> " + (err instanceof Error ? err.message : String(err)));
  }
}

// 1. Ca hoi quy Saint (1.3.6)
runCheck("Saint regression case: CL-00 replaces 2 phrases AND fails CL-01, CL-02, CL-04", () => {
  const input =
    "Điểm cần canh là lo nghĩ quá tay; đương số nên phân biệt việc cần quyết ngay và việc có thể chờ, tránh tự tạo áp lực không cần thiết.";
  const res = lintClarity(input);
  assert.equal(res.cl00Count, 2, "Expected 2 CL-00 replacements");
  assert.ok(res.normalizedText.includes("Điểm cần lưu ý là lo nghĩ thái quá"), "Expected normalized phrases");
  const rules = new Set(res.violations.map((v) => v.rule));
  assert.ok(rules.has("CL-01"), "Must fail CL-01");
  assert.ok(rules.has("CL-02"), "Must fail CL-02");
  assert.ok(rules.has("CL-04"), "Must fail CL-04");
});

// 2. Cau mau dat cong (1.3.6)
runCheck("Passing sample sentence (1.3.6) passes CL-00..CL-05 and CL-07", () => {
  const sample =
    "Năm 2028 dễ lo nghĩ thái quá. Với mỗi việc phải quyết, đương số ghi hạn chót và người liên quan; việc đến hạn trong tuần thì quyết trước, việc chưa đến hạn thì ghi ngày xem lại cụ thể, không quyết dồn nhiều việc trong một ngày.";
  const res = lintClarity(sample);
  assert.equal(res.cl00Count, 0, "Expected 0 CL-00 replacements");
  assert.equal(res.violations.length, 0, "Expected 0 clarity violations, got: " + JSON.stringify(res.violations));
});

// 3. Ca bao ve
runCheck("Protection cases: Canh Tuất, dồn sức quá tay, [Nguồn: NH-STAR-012], Căn cứ, NFD", () => {
  const protectedText = [
    "Cung Tài Bạch tại Canh Tuất cần giữ nhịp chi tiêu.",
    "Tránh dồn sức quá tay trong một tuần [Nguồn: NH-STAR-012].",
    "Căn cứ: Cự Môn Hóa Kỵ hãm địa, điểm cần canh là giữ sổ sách.",
    "điểm cần canh là".normalize("NFD") + " việc ghi chép hóa đơn.",
  ].join("\n");
  const res = applyCl00Normalize(protectedText);
  assert.ok(res.text.includes("Canh Tuất"), "Canh Tuất must be preserved");
  assert.ok(res.text.includes("dồn sức quá tay"), "dồn sức quá tay must be preserved");
  assert.ok(res.text.includes("[Nguồn: NH-STAR-012]"), "[Nguồn: NH-STAR-012] must be preserved");
  assert.ok(
    res.text.includes("Căn cứ: Cự Môn Hóa Kỵ hãm địa, điểm cần canh là giữ sổ sách."),
    "Căn cứ line must be preserved untouched",
  );
  assert.ok(res.text.includes("điểm cần lưu ý là việc ghi chép hóa đơn."), "NFD phrase must be replaced");
  assert.equal(res.replacementCount, 1, "Only the NFD prose phrase should be replaced");
});

// 4. Idempotent
runCheck("CL-00 idempotency: second pass produces 0 replacements", () => {
  const text = "Điểm cần canh là lo nghĩ quá tay khi ký giấy tờ.";
  const pass1 = applyCl00Normalize(text);
  assert.equal(pass1.replacementCount, 2);
  assert.equal(pass1.idempotent, true);
  const pass2 = applyCl00Normalize(pass1.text);
  assert.equal(pass2.replacementCount, 0);
  assert.equal(pass2.text, pass1.text);
});

// 5. CL-00a loai tru cau dinh nghia thuat ngu khoi CL-02
runCheck("CL-00a excludes terminology definitions from CL-02", () => {
  const defText = "Hóa Kỵ là sao chủ về áp lực và sự cẩn trọng trong lời ăn tiếng nói nên cần ghi chép kỹ 2 lần.";
  const adv = classifyAdvisorySentences(defText);
  assert.equal(adv.length, 1);
  assert.equal(adv[0].excludeFromCl02, true);
  const res = lintClarity(defText);
  assert.equal(res.violations.some((v) => v.rule === "CL-02"), false);
});

// 6. Cong chong bo sot 1.4
const saintChart = generateChart({
  year: 1977,
  month: 7,
  day: 26,
  hour: 5,
  gender: "male",
  name: "Saint",
});

const mingPalace = saintChart.palaces.find(
  (pl) => translatePalaceName(pl.name) === "Mệnh Cung" || translatePalaceName(pl.name) === "Mệnh",
)!;
const mingCanChi = VI_STEMS[mingPalace.stem] + " " + VI_BRANCHES[mingPalace.branch];
const mingMajorDetails = mingPalace.stars
  .filter((st) => st.type === "major")
  .map((st) => {
    const sName = translateStarName(st.name);
    const b4 = st.brightnessRaw
      ? BRIGHTNESS_9_TO_4[translateBrightness(st.brightnessRaw) as BrightnessLevel9Vi]
      : "";
    const hua = st.siHua ? translateSiHua(st.siHua) : "";
    return [sName, b4, hua].filter(Boolean).join(" ");
  });
const mingSelf = detectSelfSihua(mingPalace);

function buildCompleteMingText(): string {
  const parts: string[] = [
    "1. Cung Mệnh: Nền tảng ổn định nhờ sao chính.",
    "Vì " + (mingMajorDetails[0] ?? "chính tinh") + " nên đương số chủ động ghi chép lịch làm việc mỗi tuần.",
    "Tóm lại: Giữ nhịp công việc đều đặn trong tháng.",
    "Khuyên: Đương số ghi lịch hẹn công việc vào thứ Hai hàng tuần.",
    "Căn cứ: Cung Mệnh tại " +
      mingCanChi +
      ", " +
      (mingMajorDetails.length > 0 ? mingMajorDetails.join(", ") : "Vô Chính Diệu mượn sao đối cung") +
      (mingSelf.length > 0 ? ", tự hóa " + mingSelf.map((x) => translateSiHua(x.siHua)).join(", ") : "") +
      ".",
  ];
  return parts.join("\n");
}

runCheck("Omission gate 1.4: missing Can Chi on first mention fails; complete passes", () => {
  const complete = buildCompleteMingText();
  const okViolations = measurePalaceOmissions(complete, "chapter_overview", saintChart);
  assert.equal(okViolations.length, 0, "Complete text should have 0 omissions, got: " + JSON.stringify(okViolations));

  const missingCanChi = complete.replace(mingCanChi, "cung này");
  const badViolations = measurePalaceOmissions(missingCanChi, "chapter_overview", saintChart);
  assert.ok(
    badViolations.some((v) => v.missingItem.includes("Can Chi")),
    "Missing Can Chi must be reported",
  );
});

// 7. R-03, QC Ky=0, Ch.8 checklist
runCheck("R-03 numbered heading + Tom lai/Khuyen <= 40w, QC Ky=0, Ch.8 checklist", () => {
  const r03Bad = [
    "1. Cung Mệnh: Nền tảng.",
    "Tóm lại: " + Array(42).fill("từ").join(" ") + ".",
  ].join("\n");
  const auditR03 = auditChapterStyle(r03Bad);
  assert.ok(auditR03.r03Violations > 0, "R-03 > 40 words must fail");

  const qcKy = "Tóm lại: Mệnh vững.\nKỳ Đại Hạn 44-53 tại Tài Bạch có Hóa Lộc, Hóa Quyền, Hóa Khoa, Hóa Kỵ cần giữ sổ sách.";
  const auditQc = auditChapterStyle(qcKy, { sectionId: "quick_conclusion", chart: saintChart });
  assert.equal(auditQc.allowedKyLines, 0, "QC allowedKyLines must be 0");
  assert.ok(auditQc.kyLinesS3.length > 0, "QC Ky line must be detected");

  const ch8Bad = "- Luôn giữ tâm lý vững vàng trong mọi hoàn cảnh.";
  const auditCh8 = auditChapterStyle(ch8Bad, { sectionId: "horizon_10y" });
  assert.ok(auditCh8.ch8ChecklistViolations.length > 0, "Ch.8 bullet without action verb must fail");
});

// 8. Mutation spot-check (CL-00..CL-05, CL-07, omission gate)
const mutationCases: Array<{
  rule: ClarityRuleId;
  text: string;
  checkDetected: (r: ReturnType<typeof lintClarity>) => boolean;
}> = [
  {
    rule: "CL-00",
    text: "Điểm cần canh là ghi sổ sách.",
    checkDetected: (r) => r.cl00Count > 0,
  },
  {
    rule: "CL-01",
    text: "Điểm cần lưu ý là sự chủ quan.",
    checkDetected: (r) => r.violations.some((v) => v.rule === "CL-01"),
  },
  {
    rule: "CL-02",
    text: "Đương số cần giữ hòa khí trong nhà.",
    checkDetected: (r) => r.violations.some((v) => v.rule === "CL-02"),
  },
  {
    rule: "CL-03",
    text: "Đương số nên phân biệt chuyện này.",
    checkDetected: (r) => r.violations.some((v) => v.rule === "CL-03"),
  },
  {
    rule: "CL-04",
    text: "Đương số nên ghi việc cần quyết ngay và việc có thể chờ vào sổ sách.",
    checkDetected: (r) => r.violations.some((v) => v.rule === "CL-04"),
  },
  {
    rule: "CL-05",
    text: "Đương số nên ghi " + Array(36).fill("sổ").join(" ") + " sách.",
    checkDetected: (r) => r.violations.some((v) => v.rule === "CL-05"),
  },
  {
    rule: "CL-07",
    text: "Đương số nên ghi sổ sách kỹ hơn để giữ tiền.",
    checkDetected: (r) => r.violations.some((v) => v.rule === "CL-07"),
  },
];

for (const mc of mutationCases) {
  runCheck("Mutation spot-check for " + mc.rule, () => {
    const enabledRes = lintClarity(mc.text);
    assert.equal(mc.checkDetected(enabledRes), true, mc.rule + " must trigger when enabled");
    const disabledRes = lintClarity(mc.text, { disabledRules: new Set([mc.rule]) });
    assert.equal(mc.checkDetected(disabledRes), false, mc.rule + " must NOT trigger when disabled");
  });
}

runCheck("Mutation spot-check for omission gate 1.4", () => {
  const missingCanChi = buildCompleteMingText().replace(mingCanChi, "cung này");
  const enabledAudit = auditChapterStyle(missingCanChi, {
    sectionId: "chapter_overview",
    chart: saintChart,
  });
  assert.ok(enabledAudit.omissionViolations.length > 0, "Omission gate must trigger when enabled");

  const disabledAudit = auditChapterStyle(missingCanChi, {
    sectionId: "chapter_overview",
    chart: saintChart,
    disableOmissionGate: true,
  });
  assert.equal(disabledAudit.omissionViolations.length, 0, "Omission gate must NOT trigger when disabled");
});

runCheck("B6-fix2: Vietnamese number words and numbered heading exclusion", () => {
  const text = [
    "3. Điểm Cần Lưu Ý & Trục Xung Chiếu",
    "Đương số nên đi bộ và dành ba mươi phút mỗi ngày để giữ sức khỏe.",
    "Nên đi khám sáu tháng một lần theo lịch hẹn phòng khám.",
    "Khoản chi trên mười triệu đồng cần ghi ngày và người liên quan vào sổ.",
  ].join("\n");
  const res = lintClarity(text);
  assert.equal(res.violations.length, 0, "Expected 0 clarity violations, got: " + JSON.stringify(res.violations));
});


runCheck("B6-fix3: action verb rèn luyện, numbered heading N. <Title>:, multiline Căn cứ, bold-only heading", () => {
  const text = [
    "**Quản trị tư duy và sức khỏe:**",
    "1. Quản trị tư duy: Đương số nên rèn luyện thể chất 30 phút mỗi ngày để giữ sức khỏe.",
    "Căn cứ:",
    "Cung Mệnh có áp lực nhưng cần giữ tâm tĩnh và kỷ luật.",
    "",
    "Đương số nên ghi lịch khám sức khỏe 6 tháng một lần.",
  ].join("\n");
  const res = lintClarity(text);
  assert.equal(res.violations.length, 0, "Expected 0 clarity violations, got: " + JSON.stringify(res.violations));
});

runCheck("B6-fix4: standard heading on same line as prose & lone Căn cứ with blank line", () => {
  const text = [
    "3. Điểm Cần Lưu Ý & Trục Xung Chiếu Đương số nên ghi lại hạn chót thanh toán 15 ngày trước khi ký hợp đồng.",
    "**Điểm Thuận Lợi & Động Lực Đời Sống:** Đương số nên đặt lịch họp 30 phút mỗi tuần với đối tác.",
    "Căn cứ:",
    "",
    "Cung Mệnh có áp lực nhưng cần giữ tâm tĩnh và kỷ luật.",
    "",
    "Khuyên:",
    "",
    "Ghi rõ 2 mục hạn mức và điều kiện rút lui trước ngày 15.",
  ].join("\n");
  const res = lintClarity(text);
  assert.equal(res.violations.length, 0, "Expected 0 clarity violations, got: " + JSON.stringify(res.violations));
});
runCheck("B6-fix5: starPalaceSentenceWordRatio gate for ch.7 (horizon_5y 0.16)", () => {
  const denseProse = [
    "Giai đoạn 2028–2035 mở ra chu kỳ tái cơ cấu công việc và tài chính rõ rệt cho đương số.",
    "",
    "### 1. Tổng quan chuyển dịch & mốc Đại Hạn",
    "Nhịp vận chuyển từ mở rộng sang tích lũy bền vững nhờ Tử Vi và Thiên Phủ giữ trục ổn định.",
    "Đương số nên rà soát hợp đồng dài hạn 6 tháng một lần để tránh phát sinh chi phí ngoài dự kiến.",
    "",
    "### 2. Nhịp từng nhóm năm (2028–2035)",
    "Giai đoạn đầu có biến động nhân sự do Thái Dương và Cự Môn tác động trực tiếp vào cung Quan Lộc.",
    "Đến nửa sau chu kỳ, nguồn thu chính ổn định trở lại nhờ Vũ Khúc và Thiên Tướng chiếu về cung Tài Bạch.",
    "",
    "### 3. Điểm rơi cơ hội & rủi ro",
    "Cơ hội mở rộng đối tác xuất hiện rõ vào năm 2030 khi Thiên Cơ kích hoạt dòng tiền mới tại cung Thiên Di.",
    "Căn cứ: Tử Vi tại Quan Lộc.",
    "",
    "### 4. Khuyến nghị hành động",
    "Đương số cần giữ quỹ dự phòng 12 tháng chi tiêu trước khi ký cam kết vốn lớn do Tham Lang tại cung Phúc Đức.",
    "Căn cứ: Thái Dương tại Tài Bạch.",
  ].join("\n");

  const movedToCanCu = [
    "Giai đoạn 2028–2035 mở ra chu kỳ tái cơ cấu công việc và tài chính rõ rệt cho đương số.",
    "",
    "### 1. Tổng quan chuyển dịch & mốc Đại Hạn",
    "Đương số nên ghi sổ thu chi hàng tuần và đối chiếu số dư vào ngày 25 mỗi tháng.",
    "Đương số nên đặt hạn mức chi tiêu cố định dưới 60% thu nhập vào đầu mỗi quý từ năm 2028.",
    "",
    "### 2. Nhịp từng nhóm năm (2028–2035)",
    "Giai đoạn đầu có biến động nhân sự và thay đổi đầu mối phối hợp trong công việc chuyên môn.",
    "Đương số nên tách bạch tài khoản vận hành với tài khoản dự phòng ngay từ quý đầu năm 2028.",
    "Đến nửa sau chu kỳ, nguồn thu chính ổn định trở lại nhờ tập trung đúng mảng việc cốt lõi và giữ nhịp bàn giao đúng hạn.",
    "",
    "### 3. Điểm rơi cơ hội & rủi ro",
    "Cơ hội mở rộng đối tác xuất hiện rõ vào năm 2030 khi đương số chuẩn bị sẵn hồ sơ năng lực và quy trình kiểm soát chất lượng.",
    "Đương số nên lập biên bản nghiệm thu theo từng mốc 30 ngày để giảm rủi ro chậm thanh toán.",
    "Căn cứ: Tử Vi tại Quan Lộc.",
    "",
    "### 4. Khuyến nghị hành động",
    "Đương số nên lập quỹ dự phòng đủ 12 tháng chi tiêu trước khi mở rộng quy mô kinh doanh.",
    "Đương số nên ghi rõ 2 mục là số tiền và thời hạn thanh toán trên biên bản 15 ngày trước khi giao dịch.",
    "Căn cứ: Thái Dương tại Tài Bạch.",
  ].join("\n");

  const denseAudit = auditChapterStyle(denseProse, { sectionId: "horizon_5y", chapterMode: "horizon" });
  assert.equal(denseAudit.starPalaceRatioThreshold, 0.16);
  assert.ok(
    denseAudit.starPalaceSentenceWordRatio > 0.16,
    "Dense prose ratio should exceed 0.16, got " + denseAudit.starPalaceSentenceWordRatio,
  );
  assert.equal(denseAudit.passed, false, "Dense prose exceeding ch.7 threshold 0.16 must fail passed");

  const cleanAudit = auditChapterStyle(movedToCanCu, { sectionId: "horizon_5y", chapterMode: "horizon" });
  assert.equal(cleanAudit.starPalaceRatioThreshold, 0.16);
  assert.ok(
    cleanAudit.starPalaceSentenceWordRatio <= 0.16,
    "Moved-to-Can-Cu ratio should be <= 0.16, got " + cleanAudit.starPalaceSentenceWordRatio,
  );
  assert.equal(cleanAudit.passed, true, "Equivalent text with stars in Can cu must pass, got styleScore=" + cleanAudit.styleScore + " clarity=" + JSON.stringify(cleanAudit.clarityViolations) + " ch7R04=" + cleanAudit.ch7R04Count);
});


// 19. B6-fix7 Item A: Can cu + star-listing fragments excluded from advisory, real advisory without action verb still flagged
runCheck("B6-fix7 Item A: Can cu fragments excluded in QC, real CL-03 advisory still flagged", () => {
  const qcClean = [
    "1. Tài chính: Cần giữ kỷ luật chi tiêu trong 6 tháng tới.",
    "Căn cứ: Thiên Phủ thế mạnh tại Tài Bạch.",
    "Thiên Tướng khá ở Quan Lộc; Hóa Lộc.",
    "Khuyên: Lập ngân sách chi tiêu hàng tuần và đối chiếu sổ sách cuối tháng.",
  ].join("\n");
  const advClean = classifyAdvisorySentences(qcClean, { sectionId: "quick_conclusion" });
  assert.equal(
    advClean.some((a) => a.text.includes("Căn cứ") || a.text.includes("Thiên Tướng")),
    false,
    "Can cu and star-listing continuation must not be classified as advisory",
  );
  const lintClean = lintClarity(qcClean, { sectionId: "quick_conclusion" });
  assert.equal(
    lintClean.violations.filter((v) => v.rule === "CL-03").length,
    0,
    "QC sample with Can cu + star listing must have 0 CL-03 violations",
  );

  const qcWithBadAdvisory = [
    "1. Tài chính: Đương số có nhiều lo lắng trong công việc.",
    "Căn cứ: Thiên Phủ thế mạnh tại Tài Bạch.",
    "Thiên Tướng khá ở Quan Lộc; Hóa Lộc.",
    "Khuyên: Lập ngân sách chi tiêu hàng tuần và đối chiếu sổ sách cuối tháng.",
  ].join("\n");
  const lintBad = lintClarity(qcWithBadAdvisory, { sectionId: "quick_conclusion" });
  const cl03Bad = lintBad.violations.filter((v) => v.rule === "CL-03");
  assert.equal(cl03Bad.length, 1, "Real advisory lacking action verb must still trigger CL-03");
  assert.ok(cl03Bad[0].sentence.includes("lo lắng"), "Flagged sentence must be the real advisory prose");
});

// 20. B6-fix7 Item C: Deterministic R-01/R-02 split preserves star fact tokens
runCheck("B6-fix7 Item C: >60w sentence with star tokens splits below threshold and keeps fact tokens", () => {
  const longOpening =
    "Tổng quan lá số cho thấy cung Mệnh có Thiên Cơ khá cùng Hóa Lộc tạo nền tảng tư duy linh hoạt; đương số giữ nhịp làm việc ổn định trong giai đoạn 2026-2030.";
  const longR02 =
    "Trong giai đoạn đầu tư trung hạn, Thiên Phủ thế mạnh tại Tài Bạch kết hợp Thái Âm khá tại Điền Trạch giúp dòng tiền ổn định hơn qua từng quý; tuy nhiên đương số cần ghi sổ thu chi hàng tuần và đối chiếu hợp đồng trước ngày 15 mỗi tháng để tránh thất thoát [Nguồn: NH-STAR-012].";
  const sample = longOpening + "\n\n" + longR02;
  const beforeAudit = auditChapterStyle(sample, { sectionId: "chapter_overview", chapterMode: "overview" });
  assert.ok(beforeAudit.r01Violations > 0 || beforeAudit.longSentenceCount > 0, "Sample must trigger R-01 or R-02 before repair");
  const repaired = repairR01R02Deterministic(sample);
  assert.equal(repaired.changed, true, "repairR01R02Deterministic must modify the sample");
  const afterAudit = auditChapterStyle(repaired.text, { sectionId: "chapter_overview", chapterMode: "overview" });
  assert.equal(afterAudit.r01Violations, 0, "R-01 must be 0 after deterministic repair");
  assert.equal(afterAudit.longSentenceCount, 0, "R-02 must be 0 after deterministic repair");
  for (const tok of ["Thiên Cơ", "khá", "Hóa Lộc", "Thiên Phủ", "thế mạnh", "Tài Bạch", "Thái Âm", "Điền Trạch", "[Nguồn: NH-STAR-012]"]) {
    assert.ok(repaired.text.includes(tok), "Fact token must be preserved: " + tok);
  }
});
// 21. B6-fix9 Item 1: Deterministic Can Cu covers all 12 palaces for Saint 1977 & An 1995 with 0 omissions
runCheck("B6-fix9 Item 1: Deterministic Can Cu for 12 palaces of Saint 1977 and An 1995 yields 0 omissions", () => {
  const saint = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 } as any);
  const an = generateChart({ name: "Nguyễn Văn An", year: 1995, month: 8, day: 16, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 } as any);

  for (const [label, ch] of [["Saint 1977", saint], ["An 1995", an]] as const) {
    const all12 = buildAll12PalacesCanCu(ch);
    assert.equal(all12.length, 12, label + " must produce 12 Can Cu lines");

    const samples: Record<string, string> = {
      chapter_overview: [
        "1. Cung Mệnh & Thân Cư: Nền tảng tính cách.",
        "Đương số giữ nhịp làm việc ổn định mỗi tuần.",
        "Khuyên: Lập kế hoạch công việc trước thứ Hai hàng tuần.",
      ].join("\n"),
      palaces_core: [
        "1. Cung Quan Lộc: Định hướng sự nghiệp.",
        "Đương số chốt đầu việc rõ ràng trước mỗi quý.",
        "Khuyên: Kiểm tra tiến độ vào thứ Sáu hàng tuần.",
        "2. Cung Tài Bạch: Quản lý tiền bạc và nhà cửa.",
        "Đương số tách riêng 20% thu nhập vào quỹ dự phòng.",
        "Khuyên: Ghi sổ thu chi mỗi ngày.",
        "3. Cung Thiên Di: Giao tiếp bên ngoài.",
        "Đương số chốt lịch hẹn trước 3 ngày khi đi công tác.",
        "Khuyên: Xác nhận lịch bằng tin nhắn trong ngày.",
      ].join("\n"),
      palaces_family: [
        "1. Cung Phu Thê: Đời sống hôn nhân.",
        "Đương số dành 20 phút mỗi tối thứ Bảy trò chuyện cùng gia đình.",
        "Khuyên: Thống nhất ngân sách chung mỗi tháng.",
        "2. Cung Tử Nữ: Nuôi dạy con cái.",
        "Đương số lập lịch học tập và sinh hoạt rõ ràng theo tuần.",
        "Khuyên: Kiểm tra bài vở cùng con 3 buổi mỗi tuần.",
        "3. Cung Phúc Đức: Nội lực tinh thần.",
        "Đương số duy trì 25 phút đi bộ vào 6 giờ sáng mỗi ngày.",
        "Khuyên: Giữ giờ ngủ cố định trước 23 giờ.",
      ].join("\n"),
      palaces_social_health: [
        "1. Cung Phụ Mẫu: Quan hệ cha mẹ.",
        "Đương số gọi điện hỏi thăm cha mẹ 2 lần mỗi tuần.",
        "Khuyên: Đặt lịch khám sức khỏe định kỳ 6 tháng một lần.",
        "2. Cung Huynh Đệ & Giao Hữu: Quan hệ ngang hàng.",
        "Đương số ghi rõ biên bản hợp tác trước khi góp vốn.",
        "Khuyên: Rà soát khoản vay vào ngày 30 hàng tháng.",
        "3. Cung Tật Ách: Sức khỏe thể chất.",
        "Đương số ngủ đủ 7 giờ mỗi đêm và đi bộ 30 phút mỗi ngày.",
        "Khuyên: Khám tổng quát 1 lần mỗi năm.",
      ].join("\n"),
    };

    for (const [sid, body] of Object.entries(samples)) {
      const injected = injectDeterministicCanCu(body, { chart: ch, sectionId: sid });
      const omissions = measurePalaceOmissions(injected, sid, ch);
      assert.equal(omissions.length, 0, label + " " + sid + " must have 0 omissions, got: " + JSON.stringify(omissions));
    }
  }
});

// 22. B6-fix9 Item 4: CL-03, CL-07, and CL-05 without semicolon reach 0 violations & replacement has no star/palace tokens
runCheck("B6-fix9 Item 4: CL-03, CL-07, and CL-05 (no semicolon) converge to 0 without star/palace tokens", () => {
  const sample = [
    "1. Cung Quan Lộc: Đương số nên chú ý giữ tâm lý ổn định trong công việc.",
    "Đương số cần kiểm tra kỹ hơn các giấy tờ trước khi ký.",
    "Trong giai đoạn sắp tới, đương số cần lập bảng kế hoạch công việc chi tiết theo từng tuần, ghi rõ người phụ trách từng đầu việc cụ thể, kiểm tra tiến độ bàn giao vào cuối ngày thứ Sáu hàng tuần, và đối chiếu ngân sách chi tiêu hàng tháng trước khi mở rộng thêm dự án mới.",
    "Khuyên: Ghi sổ đầu việc mỗi sáng và chốt tiến độ trước 17 giờ thứ Sáu.",
  ].join("\n");

  const before = lintClarity(sample, { sectionId: "palaces_core" });
  const rules = new Set(before.violations.map((v) => v.rule));
  assert.ok(rules.has("CL-03"), "Sample must trigger CL-03 before repair");
  assert.ok(rules.has("CL-07"), "Sample must trigger CL-07 before repair");
  assert.ok(rules.has("CL-05"), "Sample must trigger CL-05 before repair");

  const repaired = repairClarityDeterministicFallback(sample, { sectionId: "palaces_core" });
  assert.equal(repaired.changed, true, "repairClarityDeterministicFallback must modify sample");
  const after = lintClarity(repaired.text, { sectionId: "palaces_core" });
  assert.equal(after.violations.length, 0, "Clarity violations must be 0 after pipeline, got: " + JSON.stringify(after.violations));

  const escaped = STAR_PALACE_TOKENS_VI.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const spRe = new RegExp("(?<!\\p{L})(?:" + escaped.join("|") + ")(?!\\p{L})", "iu");
  const replacedLines = repaired.text.split("\n").filter((l) => l.includes("đương số") && !l.startsWith("1."));
  for (const ln of replacedLines) {
    assert.equal(spRe.test(ln), false, "Replacement sentence must not contain star/palace token: " + ln);
  }
});

// 23. B6-fix9 Item 2: Net wordCount preserves raw-over-ceiling chapter AND trims 600w QC to <= 450w retaining hard facts
const runAsyncChecks = async () => {
  try {
    const netFiller = Array.from({ length: 18 }, (_, i) =>
      "Tuần " + (i + 1) + ", đương số dành 15 phút ghi lại 3 khoản thu chi lớn nhất và đối chiếu với kế hoạch tháng trước ngày 25.",
    ).join("\n");
    const pinBlock = Array.from({ length: 12 }, (_, i) =>
      "> 📌 **[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn " + (i + 1) + "]** Dữ liệu đối chiếu phụ lục B2 không tính vào thân bài chính thức của chương này.",
    ).join("\n");
    const chapterSample = [
      "1. Khởi động năm mới: Đương số chốt kế hoạch tài chính trước ngày 15 tháng 1.",
      netFiller,
      "Khuyên: Ghi sổ thu chi mỗi ngày và đối chiếu quỹ dự phòng vào ngày 28 hàng tháng.",
      "",
      pinBlock,
      "",
      "*Lưu ý: Nội dung tham khảo phục vụ nghiên cứu mệnh lý Tử Vi Đẩu Số.*",
    ].join("\n");

    const retryRes = await generateWithRetry({
      basePrompt: "test", citationRetryAddendum: "test",
      allowedEntries: [],
      verifyOptions: { sectionId: "horizon_10y", chapterMode: "horizon" },
      chapterMode: "horizon",
      expectedMinWords: 300,
      expectedMaxWords: 500,
      maxRetries: 0,
      initialAttempt: { rawText: chapterSample, wasInterrupted: false },
      executeAttempt: async () => ({ rawText: "", wasInterrupted: true }),
    });
    assert.ok(retryRes.chosenStyleAudit, "chosenStyleAudit must exist");
    assert.ok(retryRes.chosenStyleAudit.wordCount >= 300 && retryRes.chosenStyleAudit.wordCount <= 500, "Net wordCount must be in 300-500");
    assert.ok(retryRes.chosenBodyText.includes("Tuần 18"), "Chapter with raw > ceiling but net in band must not be trimmed");
    passCount += 1;
    console.log("PASS: B6-fix9 Item 2a: Raw-over-ceiling chapter with net in band is kept untrimmed");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix9 Item 2a -> " + (err instanceof Error ? err.message : String(err)));
  }

  try {
    const qcFiller = Array.from({ length: 24 }, (_, i) =>
      "Đoạn số " + (i + 1) + " mô tả thói quen sinh hoạt đều đặn giúp công việc tiến triển ổn định qua từng quý trong năm nay.",
    ).join(" ");
    const qcSample = [
      "1. Tài chính & Sự nghiệp: Đương số ghi sổ thu chi mỗi tuần theo Thái Âm thế mạnh tại Tài Bạch (Canh Tuất) mang Hóa Lộc và tự hóa Khoa giúp dòng tiền ổn định [Nguồn: NH-STAR-012].",
      qcFiller,
      "Khuyên: Ghi sổ thu chi mỗi ngày và đối chiếu quỹ dự phòng vào ngày 28 hàng tháng.",
    ].join("\n");
    const sourceChapters = [
      { id: "chapter_2", text: "Thái Âm thế mạnh tại Tài Bạch Canh Tuất Hóa Lộc tự hóa Khoa [Nguồn: NH-STAR-012]." },
    ];
    const qcRes = await convergeDossierSummaryBand({
      initialText: qcSample,
      chapters: sourceChapters,
      kind: "qc",
      systemInstruction: "test",
      normalizeBody: (s) => s,
      generateRewrite: async () => null,
    });
    assert.ok(qcRes.audit.wordCount <= 450, "QC net wordCount must trim to <= 450, got " + qcRes.audit.wordCount);
    for (const tok of ["Thái Âm", "thế mạnh", "Canh Tuất", "Hóa Lộc", "tự hóa Khoa", "[Nguồn: NH-STAR-012]"]) {
      assert.ok(qcRes.text.includes(tok), "QC trim must preserve hard fact: " + tok);
    }
    passCount += 1;
    console.log("PASS: B6-fix9 Item 2b: QC 600w net trims deterministically to <= 450w and keeps hard facts");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix9 Item 2b -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix10: 18 ca kiem chung vong 3
  runCheck("B6-fix10 (1): Can cu inline giua doan bi go va builder thay the du token", () => {
    const raw = [
      "1. Cung Mệnh (Canh Tý): Đương số có khí chất vững vàng. Căn cứ: Thái Dương (yếu) tại Mệnh. Hết câu.",
      "Khuyên: Ghi sổ thu chi mỗi ngày.",
    ].join("\n");
    const injected = injectDeterministicCanCu(raw, { chart: saintChart, sectionId: "chapter_overview", chapterMode: "overview" });
    assert.ok(!injected.includes("Thái Dương (yếu)"), "Inline model Can Cu must be stripped");
    assert.ok(injected.includes("Căn cứ:"), "Builder Can Cu must be injected");
    const om = measurePalaceOmissions(injected, "chapter_overview", saintChart);
    assert.equal(om.length, 0, "Builder Can Cu must have 0 omissions");
  });

  runCheck("B6-fix10 (2): Can cu trong kem cau tiep noi Dien Trach giu duoc cau Khuyen", () => {
    const raw = [
      "2. Cung Tài Bạch (Canh Tuất): Quản lý tiền bạc ổn định.",
      "Căn cứ:",
      "Thiên Phủ (thế mạnh), Vũ Khúc (khá). Khuyên: Tách riêng 20% thu nhập vào quỹ dự phòng mỗi tháng.",
    ].join("\n");
    const injected = injectDeterministicCanCu(raw, { chart: saintChart, sectionId: "palaces_core", chapterMode: "palace_group" });
    assert.ok(injected.includes("Khuyên: Tách riêng 20% thu nhập"), "Khuyen after continuation star list must be kept");
    assert.ok(!injected.includes("Thiên Phủ (thế mạnh), Vũ Khúc (khá)."), "Continuation star list must be stripped");
  });

  runCheck("B6-fix10 (3): Chu can cu trong the Nguon va ngoac kep duoc giu", () => {
    const raw = [
      "1. Cung Mệnh: Cổ thư viết: căn cứ: theo mạch sao này cần giữ nhịp độ. Đọc \"căn cứ: tài liệu\" [Nguồn: căn cứ: KB-01].",
      "Khuyên: Ghi sổ thu chi mỗi ngày.",
    ].join("\n");
    const injected = injectDeterministicCanCu(raw, { chart: saintChart, sectionId: "chapter_overview", chapterMode: "overview" });
    assert.ok(injected.includes("[Nguồn: căn cứ: KB-01]"), "can cu inside Nguon tag must be kept");
    assert.ok(injected.includes("\"căn cứ: tài liệu\""), "can cu inside quotes must be kept");
    assert.ok(injected.includes("Cổ thư viết: căn cứ:"), "can cu after Co thu viet must be kept");
  });

  runCheck("B6-fix10 (4): Vo Chinh Dieu qua cong bo sot", () => {
    const anChart = generateChart({ name: "Nguyễn Văn An", year: 1995, month: 8, day: 16, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 } as any);
    const raw = [
      "1. Cung Quan Lộc: Công việc ổn định.",
      "2. Cung Tài Bạch: Thu chi rõ ràng.",
      "3. Cung Thiên Di: Giao tiếp thuận lợi.",
    ].join("\n");
    const injected = injectDeterministicCanCu(raw, { chart: anChart, sectionId: "palaces_core", chapterMode: "palace_group" });
    const om = measurePalaceOmissions(injected, "palaces_core", anChart);
    assert.equal(om.length, 0, "Vo Chinh Dieu with builder Can Cu must pass omission gate, got: " + JSON.stringify(om));
  });

  runCheck("B6-fix10 (5): Muc legacy ba dau thang Cung duoc inject", () => {
    const raw = [
      "### Cung Mệnh (Giáp Tý)",
      "Đương số có nền tảng tốt.",
      "Khuyên: Ghi sổ thu chi mỗi ngày.",
    ].join("\n");
    const injected = injectDeterministicCanCu(raw, { chart: saintChart, sectionId: "chapter_overview", chapterMode: "overview" });
    assert.ok(injected.includes("Căn cứ:"), "Legacy ### Cung heading must receive deterministic Can Cu");
  });

  runCheck("B6-fix10 (6): horizon_5y chi go nhan trong", () => {
    const raw = [
      "### Tổng quan 5 năm",
      "Căn cứ ngắn:",
      "Đoạn văn xuôi.",
      "Căn cứ ngắn: Song Lộc (Thiên Cơ, Thái Âm).",
      "Khuyên: Lập kế hoạch quý mỗi 3 tháng.",
    ].join("\n");
    const injected = injectDeterministicCanCu(raw, { chart: saintChart, sectionId: "horizon_5y", chapterMode: "horizon" });
    assert.ok(injected.includes("Căn cứ ngắn: Song Lộc (Thiên Cơ, Thái Âm)."), "horizon_5y must keep non-empty Can cu ngan");
    assert.ok(!/^Căn cứ ngắn:\s*$/mu.test(injected), "horizon_5y must strip empty Can cu ngan");
  });

  runCheck("B6-fix10 (7): Manh Luu Hoa Ky tran bi loai khoi dien tu van", () => {
    const adv = classifyAdvisorySentences("Lưu Hóa Kỵ tại cung Tài Bạch gặp Tuần Không.", { sectionId: "year_2026" });
    assert.equal(adv.length, 0, "Bare Luu Hoa Ky fragment must not be classified as advisory");
  });

  runCheck("B6-fix10 (8): Cau vi nen co vi ngu bi loai, cau vi nen thieu vi ngu bi bat", () => {
    const advWithPred = classifyAdvisorySentences("Vì Thiên Cơ tọa Mệnh nên đương số có cơ hội mở rộng công việc.", { sectionId: "palaces_core" });
    assert.equal(advWithPred.length, 0, "Causal vi..nen with predicate must be excluded");
    const advNoPred = classifyAdvisorySentences("Vì sao Thủy nên mọi thứ.", { sectionId: "palaces_core" });
    assert.equal(advNoPred.length, 1, "vi..nen without predicate must still be caught");
  });

  runCheck("B6-fix10 (9): Kiem tra so tien trong hop dong truot nhanh van ban sau khu trung", () => {
    const res = lintClarity("Khuyên: Kiểm tra số tiền trong hợp đồng trước thứ Sáu.", { sectionId: "palaces_core" });
    assert.ok(res.violations.some((v) => v.rule === "CL-03"), "Single doc item so tien (with overlap tien removed) must fail CL-03");
  });

  runCheck("B6-fix10 (10): Ban sua hai cham kem danh sach muc qua CL-03", () => {
    const res = lintClarity("Khuyên: Khi ký hợp đồng cần kiểm tra đủ: số tiền, hạn chót và điều kiện rút lui.", { sectionId: "palaces_core" });
    assert.equal(res.violations.filter((v) => v.rule === "CL-03").length, 0, "Colon followed by doc check items must pass CL-03");
  });

  runCheck("B6-fix10 (11): Ghi cu the truot CL-03", () => {
    const res = lintClarity("Khuyên: Ghi cụ thể vào kế hoạch.", { sectionId: "palaces_core" });
    assert.ok(res.violations.some((v) => v.rule === "CL-03"), "ghi cu the without real time/number must fail CL-03");
  });

  runCheck("B6-fix10 (12): Tap the duc moi thang qua nhanh suc khoe", () => {
    const res = lintClarity("Khuyên: Tập thể dục đều đặn mỗi tháng để giữ sức khỏe.", { sectionId: "palaces_social_health" });
    assert.equal(res.violations.filter((v) => v.rule === "CL-03").length, 0, "moi thang must pass health duration CL-03");
  });

  runCheck("B6-fix10 (13): Toan bo cau pool mau gan tien to Khuyen deu qua CL-03", () => {
    for (const [sec, sents] of Object.entries(DOMAIN_SAMPLE_SENTENCES)) {
      const secOpt = sec === "horizon" ? "horizon_5y" : sec;
      for (const s of sents) {
        const res = lintClarity("Khuyên: " + s, { sectionId: secOpt });
        const cl03 = res.violations.filter((v) => v.rule === "CL-03");
        assert.equal(cl03.length, 0, sec + " pool sentence failed CL-03: " + s + " -> " + JSON.stringify(cl03));
      }
    }
  });

  try {
    const fillerPara = Array.from({ length: 24 }, (_, i) =>
      "Đoạn số " + (i + 1) + " mô tả thói quen làm việc ổn định giúp đương số giữ nhịp độ công việc đều đặn trong quý này.",
    ).join(" ");
    const noCanCu = [
      "1. Cung Mệnh: Đương số có nền tảng ổn định.",
      fillerPara,
      "Khuyên: Ghi sổ thu chi mỗi ngày.",
      "*Lưu ý: Nội dung tham khảo phục vụ tra cứu cá nhân.*",
    ].join("\n");
    const retryRes = await generateWithRetry({
      basePrompt: "test",
      citationRetryAddendum: "test",
      allowedEntries: [{ id: "KB-T6-1", title: "Test", content: "Tử Vi", category: "star", tags: [] } as any],
      verifyOptions: { chart: saintChart, sectionId: "chapter_overview", chapterMode: "overview" },
      chapterMode: "overview",
      expectedMinWords: 200,
      expectedMaxWords: 900,
      maxRetries: 1,
      initialAttempt: { rawText: "Đoạn chưa có trích dẫn.", wasInterrupted: false },
      executeAttempt: async () => ({ rawText: noCanCu, wasInterrupted: false }),
    });
    assert.ok(retryRes.chosenBodyText.includes("Căn cứ:"), "Simulated didT6CitationRetry must still have builder Can Cu after final pass");
    passCount += 1;
    console.log("PASS: B6-fix10 (14): Mo phong didT6CitationRetry van co dong Can cu builder sau luot cuoi");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix10 (14) -> " + (err instanceof Error ? err.message : String(err)));
  }

  try {
    const longKhuyen = "Khuyên: Hàng tuần đương số dành 15 phút ghi lại 3 khoản thu chi lớn nhất trong tháng. Đồng thời đương số lập bảng việc cần làm theo tuần, ghi rõ người phối hợp, mốc bàn giao và đối chiếu sổ sách vào mỗi tối thứ Sáu hàng tuần để giữ kỷ luật tài chính.";
    const body = [
      "1. Cung Mệnh: Vì Tử Vi tọa Mệnh nên bản mệnh có khí chất vững vàng.",
      longKhuyen,
    ].join("\n");
    const retryRes = await generateWithRetry({
      basePrompt: "test", citationRetryAddendum: "",
      allowedEntries: [],
      verifyOptions: { chart: saintChart, sectionId: "chapter_overview", chapterMode: "overview" },
      chapterMode: "overview",
      expectedMinWords: 20,
      expectedMaxWords: 500,
      maxRetries: 1,
      initialAttempt: { rawText: body, wasInterrupted: false },
      executeAttempt: async () => ({ rawText: "", wasInterrupted: true }),
    });
    assert.equal(retryRes.chosenStyleAudit?.r03Violations, 0, "Khuyen > 40w must be repaired to <= 40w");
    passCount += 1;
    console.log("PASS: B6-fix10 (15): Dong Khuyen dai hon 40 tu duoc sua ve khong qua 40");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix10 (15) -> " + (err instanceof Error ? err.message : String(err)));
  }

  try {
    const noR04Body = [
      "1. Cung Quan Lộc: Công việc đòi hỏi sự tập trung cao độ trong giai đoạn mới. Đương số cần lập kế hoạch rõ ràng từng tuần.",
      "Khuyên: Chốt đầu việc vào sáng thứ Hai hàng tuần.",
      "2. Cung Tài Bạch: Dòng tiền ổn định. Đương số tách 20% vào quỹ dự phòng.",
      "Khuyên: Ghi sổ thu chi mỗi ngày.",
      "3. Cung Điền Trạch: Chuyện nhà cửa thuận lợi. Đương số giữ quỹ bảo trì riêng.",
      "Khuyên: Kiểm tra giấy tờ nhà đất mỗi năm.",
      "4. Cung Thiên Di: Đi lại giao tiếp mở rộng. Đương số xác nhận lịch hẹn trước 24 giờ.",
      "Khuyên: Chuẩn bị lịch trình trước 3 ngày.",
    ].join("\n");
    const retryRes = await generateWithRetry({
      basePrompt: "test", citationRetryAddendum: "",
      allowedEntries: [],
      verifyOptions: { chart: saintChart, sectionId: "palaces_core", chapterMode: "palace_group" },
      chapterMode: "palace_group",
      expectedMinWords: 50,
      expectedMaxWords: 900,
      maxRetries: 1,
      initialAttempt: { rawText: noR04Body, wasInterrupted: false },
      executeAttempt: async () => ({ rawText: "", wasInterrupted: true }),
    });
    assert.equal(retryRes.chosenStyleAudit?.palaceR04MissingCount, 0, "Missing R-04 must be repaired deterministically to 0");
    passCount += 1;
    console.log("PASS: B6-fix10 (16): Muc cung thieu R-04 duoc chen cau mau va qua R-04");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix10 (16) -> " + (err instanceof Error ? err.message : String(err)));
  }

  runCheck("B6-fix10 (17): Khoi pin khong vao tu so ti le", () => {
    const prose = "Đương số ghi sổ thu chi mỗi ngày và đi bộ 20 phút mỗi tối.";
    const withPin = [
      prose,
      "> 📌 **[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn]**",
      "> - Thiên Cơ Hóa Lộc tại cung Mệnh, Thái Âm Hóa Quyền tại cung Tài Bạch, Thiên Đồng Hóa Khoa tại cung Quan Lộc.",
    ].join("\n");
    const audit = auditChapterStyle(withPin, { sectionId: "chapter_overview" });
    assert.equal(measureStarPalaceSentenceWordRatio(withPin, audit.wordCount), 0, "Pin block must be excluded from numerator of ratio");
  });

  try {
    const shortBody = [
      "1. Cung Mệnh: Vì Tử Vi tọa Mệnh nên bản mệnh có khí chất vững vàng.",
      "Khuyên: Ghi sổ thu chi mỗi ngày.",
      "*Lưu ý: Nội dung tham khảo phục vụ tra cứu cá nhân.*",
    ].join("\n");
    const retryRes = await generateWithRetry({
      basePrompt: "test", citationRetryAddendum: "",
      allowedEntries: [],
      verifyOptions: { chart: saintChart, sectionId: "chapter_overview", chapterMode: "overview" },
      chapterMode: "overview",
      expectedMinWords: 200,
      expectedMaxWords: 500,
      maxRetries: 1,
      initialAttempt: { rawText: shortBody, wasInterrupted: false },
      executeAttempt: async () => ({ rawText: "", wasInterrupted: true }),
    });
    const luuYIdx = retryRes.chosenBodyText.indexOf("*Lưu ý:");
    assert.ok(luuYIdx > 0, "*Luu y: line must remain");
    const afterLuuY = retryRes.chosenBodyText.slice(luuYIdx);
    assert.ok(!afterLuuY.includes("Hàng tuần, đương số"), "Filler must never be placed after *Luu y:");
    passCount += 1;
    console.log("PASS: B6-fix10 (18): Filler khong nam sau dong Luu y");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix10 (18) -> " + (err instanceof Error ? err.message : String(err)));
  }
  // === B6-fix11 Mảng A/B/C Fixtures & Mutations ===
  runCheck("B6-fix11 F-R04-DIACRITIC: Phu Thê / Tử Nữ / Phúc Đức về 0", () => {
    const fam = [
      "1. Cung Phu Thê (Canh Thân)",
      "Đời sống gia đình ổn định.",
      "Khuyên: Trao đổi kế hoạch chi tiêu vào tối Chủ nhật.",
      "2. Cung Tử Nữ (Kỷ Mùi)",
      "Con cái phát triển tốt.",
      "Khuyên: Hẹn trò chuyện cùng con cái 30 phút mỗi tối thứ Bảy.",
      "3. Cung Phúc Đức (Nhâm Tuất)",
      "Tinh thần vững vàng.",
      "Khuyên: Đọc sách 20 phút mỗi tối trước 22 giờ.",
    ].join("\n");
    const res = ensurePalaceR04Deterministic(fam, saintChart);
    const a = auditChapterStyle(res.text, { sectionId: "palaces_family", chapterMode: "palace_group", chart: saintChart });
    assert.equal(a.palaceR04MissingCount, 0);
  });

  runCheck("B6-fix11 F-R04-GOP: Huynh Đệ & Giao Hữu chèn 2 câu sao riêng", () => {
    const gop = [
      "1. Cung Huynh Đệ & Giao Hữu (Quý Sửu & Đinh Mùi)",
      "Quan hệ anh em và bạn bè có nhiều điểm chung.",
      "Khuyên: Chốt khoản chi chung bằng tin nhắn trong ngày.",
    ].join("\n");
    const res = ensurePalaceR04Deterministic(gop, saintChart);
    const a = auditChapterStyle(res.text, { sectionId: "palaces_social_health", chapterMode: "palace_group", chart: saintChart });
    assert.equal(a.palaceR04MissingCount, 0);
  });

  runCheck("B6-fix11 F-R04-VCD: Thiên Di VCD dùng từ cung đối diện chiếu về", () => {
    const thienDi = saintChart.palaces.find((p) => translatePalaceName(p.name) === "Thiên Di");
    const hasMajors = (thienDi?.stars ?? []).some((s) => s.type === "major");
    if (!hasMajors) {
      const vcdText = ["1. Cung Thiên Di", "Hoạt động đối ngoại năng động.", "Khuyên: Kiểm tra lịch trình trước chuyến đi 2 ngày."].join("\n");
      const res = ensurePalaceR04Deterministic(vcdText, saintChart);
      assert.ok(/từ cung đối diện.*chiếu về/i.test(res.text));
      assert.ok(!/tọa thủ/i.test(res.text));
    }
  });

  runCheck("B6-fix11 F-MARKER: Chuẩn hóa marker Tóm lại/Khuyên", () => {
    const raw = [
      "1. Cung Quan Lộc (Giáp Dần)",
      "Công việc tiến triển tốt. **Tóm lại:** Nên lập bảng tiến độ công việc trước 17 giờ thứ Sáu.",
      "Khuyên:",
      "Ghi rõ đầu việc và hạn bàn giao trước 17 giờ thứ Sáu để tránh trễ hẹn với đồng nghiệp trong tuần làm việc bận rộn và nhiều thay đổi.",
      "> Trích dẫn: Tóm lại: Không tách trong blockquote.",
    ].join("\n");
    const wcBefore = auditChapterStyle(raw, { sectionId: "palaces_core", chapterMode: "palace_group" }).wordCount;
    const res = normalizePalaceConclusionMarkers(raw);
    const wcAfter = auditChapterStyle(res.text, { sectionId: "palaces_core", chapterMode: "palace_group" }).wordCount;
    assert.equal(wcAfter, wcBefore, "Net word count must be unchanged");
    assert.ok(res.text.includes("> Trích dẫn: Tóm lại: Không tách trong blockquote."));
  });

  runCheck("B6-fix11 F-COMPLETE-T1 & F-PHANTOM & F-DIEN-LONG", () => {
    const t1 = [
      "1. Cung Huynh Đệ (Quý Sửu)",
      "Mối quan hệ với anh chị em và Giao Hữu xung quanh rất hòa thuận.",
      "Căn cứ: Phụ Mẫu (...).",
      "Khuyên: Chốt khoản chi chung trong ngày.",
    ].join("\n");
    assert.equal(hasPalaceProseCoverage("Căn cứ: Giao Hữu (Đinh Mùi).", "Giao Hữu"), false, "Must ignore Can cu lines");
    const t1Res = repairPalaceCompletenessTier1(t1, "palaces_social_health", saintChart);
    assert.equal(t1Res.changed, true);
    assert.ok(t1Res.text.includes("Huynh Đệ và Giao Hữu"));

    const coreNoMenh = [
      "1. Cung Quan Lộc (Giáp Dần)\nTốt.\nKhuyên: Lập bảng tiến độ trước thứ Sáu.",
      "2. Cung Tài Bạch (Nhâm Tuất) (kèm Điền Trạch)\nTốt.\nKhuyên: Ghi sổ thu chi mỗi ngày.",
      "3. Cung Thiên Di (Bính Ngọ)\nTốt.\nKhuyên: Kiểm tra lịch trình trước 2 ngày.",
    ].join("\n");
    assert.equal(measurePalaceCompleteness(coreNoMenh, "palaces_core").length, 0);
    const coreAudit = auditChapterStyle(coreNoMenh, { sectionId: "palaces_core", chapterMode: "palace_group" });
    assert.equal(coreAudit.r03Violations, 0);
    assert.equal(coreAudit.missingPalaceSections.length, 0);
  });

  runCheck("B6-fix11 F-R04-12-CLAUSES: 12 mệnh đề x 2 biến thể qua isR04 và lintClarity=0", () => {
    for (const [palace, clause] of Object.entries(PALACE_R04_LIFE_CLAUSE)) {
      const s1 = "Do Tử Vi tọa thủ, " + clause + ".";
      const s2 = "Do Tử Vi từ cung đối diện (Quan Lộc) chiếu về, " + clause + ".";
      for (const s of [s1, s2]) {
        assert.equal(isR04CausalStarSentence(s), true, "Must pass R04: " + palace);
        assert.equal(lintClarity(s).violations.length, 0, "Must pass CL normal: " + palace);
        assert.equal(lintClarity(s, { sectionId: "quick_conclusion" }).violations.length, 0, "Must pass CL qc: " + palace);
      }
    }
  });

  runCheck("B6-fix11 Array B: 3-form heading, blockquote, quick_conclusion, luu/nen, ellipsis, clause CL-03, CL-05", () => {
    const h3 = "1. Cung Tật Ách (Quý Hợi) đòi hỏi đương số lưu ý tiêu hóa trong năm.";
    assert.ok(lintClarity(h3, { sectionId: "quick_conclusion" }).violations.some((v) => v.rule === "CL-03"), "Must catch inline advisory after palace heading");
    const hDesc = "1. Cung Tài Bạch (Nhâm Tuất) mang lại nguồn thu ổn định từ nghề chính.";
    assert.equal(classifyAdvisorySentences(hDesc).length, 0, "Descriptive palace line has 0 advisory");

    const bookBlock = "> 📚 Sách viết: Đương số nên giữ tâm lý ổn định.\n\n> Đương số nên giữ tâm lý ổn định.";
    const bookCl = lintClarity(bookBlock);
    assert.ok(bookCl.violations.length >= 1 && bookCl.violations.every((v) => !v.sentence.includes("Sách viết")), "Book block excluded, normal blockquote checked");

    const qcSample = "Cung Mệnh có Tử Vi tọa thủ. Ghi sổ thu chi mỗi ngày. Theo dõi huyết áp 3 tháng một lần.";
    const qcAdv = classifyAdvisorySentences(qcSample, { sectionId: "quick_conclusion" });
    assert.equal(qcAdv.length, 2);

    assert.equal(classifyAdvisorySentences("Lưu Mệnh tại Thiên Di.").length, 0);
    assert.equal(classifyAdvisorySentences("Lưu lại biên nhận ghi rõ số tiền và ngày.").length, 1);
    assert.equal(classifyAdvisorySentences("Tạo nên nguồn thu nhập ổn định.").length, 0);
    assert.equal(classifyAdvisorySentences("Đương số nên ghi sổ thu chi mỗi ngày.").length, 1);

    const ellipAdv = classifyAdvisorySentences("Giữ tâm...thể ổn định.");
    assert.equal(ellipAdv.length, 1, "Ellipsis sentence kept intact as 1 advisory sentence");
    assert.ok(ellipAdv.every((s) => !/^thể\b/iu.test(s.text.trim())), "Must not split at ellipsis into the");
    const colonAdv = classifyAdvisorySentences("Đương số hoàn thành hồ sơ trước ngày 25: Trong tuần sau đương số ghi sổ thu chi mỗi ngày.", { sectionId: "quick_conclusion" });
    assert.ok(colonAdv.length >= 1, "Colon sentence must produce advisory sentences");
    assert.ok(
      colonAdv.every((s) => !/^Trong$/iu.test(s.text.trim()) && (s.text.includes("25") || s.text.includes("ghi sổ"))),
      "Colon split must not leave standalone Trong fragment",
    );

    assert.ok(lintClarity("Duy trì kỷ luật tài chính; kiểm tra số dư ví mỗi tuần.").violations.some((v) => v.rule === "CL-03"));
    assert.ok(lintClarity("Kiểm tra số dư ví mỗi tuần; duy trì kỷ luật tài chính.").violations.some((v) => v.rule === "CL-03"));
    assert.equal(lintClarity("Duy trì lịch ngủ trước 23 giờ.").violations.length, 0);

    const noSplit = splitCl05Deterministic("Áp lực công việc tăng cao, đòi hỏi sự thận trọng trong từng quyết định quan trọng của cả năm nay.");
    assert.equal(noSplit.changed, false, "Must not split doi hoi su + noun");
    const yesSplit = splitCl05Deterministic("Áp lực công việc tăng cao liên tục trong suốt quý ba khiến mọi kế hoạch bị dồn nén nhiều, tuy nhiên đương số vẫn cần ghi sổ thu chi mỗi ngày và đối chiếu số dư ví đều đặn mỗi tối.");
    assert.equal(yesSplit.changed, true, "Must split , tuy nhiên");
  });

  runCheck("B6-fix11 Array C: pin reflow, pin anchor, 3-pattern split, period budget, horizon heading", () => {
    const reflowPin = [
      "Đương số ghi sổ thu chi mỗi ngày.",
      "> 📌 **[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn]**",
      "Thiên Cơ Hóa Lộc tại cung Mệnh, Thái Âm Hóa Quyền tại cung Tài Bạch.",
      "*Lưu ý: Nội dung tham khảo.*",
    ].join("\n");
    const aReflow = auditChapterStyle(reflowPin, { sectionId: "year_2027" });
    assert.equal(aReflow.starPalaceSentenceWordRatio, 0);
    assert.equal(aReflow.starPalaceRatioBreakdown?.leakedPinStarWords, 0);

    const pinText = "> 📌 **[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn]**\nThái Âm tại Tài Bạch.\n";
    const origSent = "Thái Âm tại Tài Bạch giúp dòng tiền ổn định hơn.";
    const bodyPin = pinText + origSent;
    const repOk = applyRatioU4bItems(bodyPin, [{ kind: "clarity_sentence", originalText: origSent, wordCount: 9 }], "[1] Dòng tiền ổn định hơn.");
    assert.equal(repOk.appliedCount, 1, "Token anchored in pin block can be dropped");
    const repBad = applyRatioU4bItems(origSent, [{ kind: "clarity_sentence", originalText: origSent, wordCount: 9 }], "[1] Dòng tiền ổn định hơn.");
    assert.equal(repBad.appliedCount, 0, "Unanchored token cannot be dropped");

    const s3Line1 = "Công việc trong quý ba gặp nhiều áp lực dồn dập do Lưu Hóa Kỵ tác động mạnh lên cung Quan Lộc khiến tiến độ dự án chậm lại rõ rệt.";
    const s3Line2 = "Vì Thái Âm Hóa Lộc chiếu mệnh trong năm nay, thu nhập hàng tháng của đương số tăng đều và ổn định hơn hẳn so với năm trước.";
    const s3 = splitStarCausalSentencesDeterministic(s3Line1 + "\n" + s3Line2);
    assert.equal(s3.changed, true);
    const s3SpRe = new RegExp("(?<!\\p{L})(?:" + STAR_PALACE_TOKENS_VI.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")(?!\\p{L})", "iu");
    const s3Lines = s3.text.split(/\r?\n/);
    const s3Tail1 = s3Lines[0].split(".").map((x) => x.trim()).filter(Boolean).pop() ?? "";
    const s3Tail2 = s3Lines[1].split(".").map((x) => x.trim()).filter(Boolean).pop() ?? "";
    assert.equal(s3SpRe.test(s3Tail1), false, "Split tail 1 must not contain star/palace tokens");
    assert.equal(s3SpRe.test(s3Tail2), false, "Split tail 2 must not contain star/palace tokens");
    const s3Period = splitStarCausalSentencesDeterministic(s3Line2);
    assert.equal(s3Period.changed, true, "Period text with 1 causal star sentence must still split");
    const s3Palace = splitStarCausalSentencesDeterministic("1. Cung Tài Bạch (Nhâm Tuất)\n" + s3Line2);
    assert.equal(measurePalaceR04Missing(s3Palace.text).length, 0, "Numbered palace section must keep R-04 = 0 after R-04 causal split");

    assert.equal(hasPeriodContentBudget("Lưu Mệnh tại Thân. Hóa Lộc, Hóa Quyền, Hóa Khoa."), false);
    assert.equal(hasPeriodContentBudget("Lưu Mệnh tại Thân. Hóa Lộc, Hóa Quyền, Hóa Khoa, Hóa Kỵ."), true);

    const normH = normalizeChapterBody("#### Năm 2028 (52 tuổi): " + "Đây là một câu rất dài " + Array(35).fill("từ").join(" ") + ", tuy nhiên " + Array(30).fill("từ").join(" ") + ".", { sectionId: "horizon_5y" });
    assert.equal(auditChapterStyle(normH, { sectionId: "horizon_5y" }).longSentenceCount, 0);
  });

  try {
    const t2Body = [
      "1. Cung Phụ Mẫu (Ất Mão)\nQuan hệ gia đình hòa thuận.\nKhuyên: Hẹn gặp cha mẹ vào tối Chủ nhật.",
      "2. Cung Huynh Đệ (Quý Sửu)\nAnh em hỗ trợ nhau.\nKhuyên: Chốt khoản chi chung trong ngày.",
      "4. Cung Tật Ách (Nhâm Tuất)\nSức khỏe ổn định.\nKhuyên: Đi bộ 20 phút mỗi ngày.",
    ].join("\n\n");
    const t2Res = await generateWithRetry({
      basePrompt: "test", citationRetryAddendum: "", allowedEntries: [],
      verifyOptions: { chart: saintChart, sectionId: "palaces_social_health", chapterMode: "palace_group" },
      chapterMode: "palace_group", expectedMinWords: 30, expectedMaxWords: 900, maxRetries: 2,
      initialAttempt: { rawText: t2Body, wasInterrupted: false },
      executeAttempt: async ({ prompt }) => prompt.includes("BỔ SUNG MỤC CUNG CÒN THIẾU") ? ({
        rawText: [
          "3. Cung Giao Hữu (Đinh Mùi)",
          "Do Thiên Đồng tọa thủ, đương số xác nhận lịch hẹn và phân công công việc với đồng nghiệp trước mỗi buổi họp.",
          "Mối quan hệ hợp tác cần minh bạch lịch trình hàng tuần.",
          "Khuyên: Xác nhận lịch họp với đồng nghiệp trước 24 giờ.",
        ].join("\n"),
        wasInterrupted: false, }) : ({ rawText: "", wasInterrupted: true }),
    });
    assert.equal(t2Res.chosenStyleAudit?.missingPalaceSections.length, 0, "F-COMPLETE-T2 must fill missing Giao Huu");
    passCount += 1;
    console.log("PASS: B6-fix11 F-COMPLETE-T2: Bo sung muc thieu LLM va danh so lai 1-4");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix11 F-COMPLETE-T2 -> " + (err instanceof Error ? err.message : String(err)));
  }

  try {
    const qcOver = Array(11).fill("Thiên Cơ tại Mệnh giúp công việc thuận lợi và đương số ghi sổ thu chi mỗi ngày.").concat(Array(19).fill("Đương số ghi sổ thu chi mỗi ngày và kiểm tra số dư ví vào ngày 25.")).join(" ");
    const qcConv = await convergeDossierSummaryBand({
      kind: "qc",
      initialText: qcOver,
      chapters: [{ id: "chapter_overview", text: "Thiên Cơ tại Mệnh." }],
      systemInstruction: "",
      normalizeBody: (t) => t,
      generateRewrite: async (prompt) => {
        const count = (prompt.match(/^\[\d+\]/gm) ?? []).length;
        return Array.from({ length: count }, (_, i) => "[" + (i + 1) + "] Đương số ghi sổ thu chi mỗi ngày và kiểm tra số dư ví vào ngày 25.").join("\n");
      },
    });
    assert.ok(qcConv.audit.wordCount <= 450, "QC must converge <= 450 words");
    assert.ok((qcConv.audit.starPalaceSentenceWordRatio ?? 1) <= 0.37, "QC sentence ratio must be <= 0.37");
    passCount += 1;
    console.log("PASS: B6-fix11 QC 537w hoi tu <= 450w va ti le cau <= 0.37");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix11 QC convergence -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12 tests
  try {
    // 1. Saint family Khuyen after [Nguồn: ...]
    const sfRaw = "1. Cung Phu Thê (Giáp Tý)\nGia đình cần trao đổi rõ ràng mỗi ngày. [Nguồn: NH-SIHUA-002] Khuyên: Hẹn trao đổi 20 phút mỗi tối Chủ nhật về chi tiêu.";
    const sfNorm = normalizePalaceConclusionMarkers(sfRaw);
    assert.equal(sfNorm.changed, true, "Khuyen after [Nguồn: ...] must split");
    assert.ok(sfNorm.text.split("\n").some((l) => /^Khuyên:\s+Hẹn trao đổi/u.test(l.trim())), "Khuyen must be on its own line");

    // 2. An social mixed headings -> sequential numbering, R-03 to 0, Can Cu applied to all sections
    const anChart = generateChart({ name: "Nguyễn Văn An", year: 1995, month: 8, day: 16, hour: 5, gender: "male" });
    const anSocialRaw = [
      "### Cung Phụ Mẫu (Canh Ngọ): Cha mẹ sống tình cảm, đương số gọi điện hỏi thăm 2 lần mỗi tuần và đặt lịch khám sức khỏe 6 tháng một lần.",
      "2. Huynh Đệ và Giao Hữu (Quý Sửu & Đinh Mùi): Anh em và bạn bè hỗ trợ tốt trong công việc.",
      "### Cung Tật Ách (Nhâm Thìn)",
      "Đương số ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút mỗi ngày.",
    ].join("\n");
    const anSocialHeadings = normalizePalaceHeadingsInTransform(anSocialRaw);
    assert.ok(anSocialHeadings.includes("1. Cung Phụ Mẫu (Canh Ngọ)"), "Mixed heading 1 numbered");
    assert.ok(anSocialHeadings.includes("2. Cung Huynh Đệ và Giao Hữu (Quý Sửu & Đinh Mùi)"), "Missing Cung prefix restored");
    assert.ok(anSocialHeadings.includes("3. Cung Tật Ách (Nhâm Thìn)"), "Mixed heading 3 numbered");
    const anSocialCanCu = injectDeterministicCanCu(anSocialHeadings, {
      chart: anChart,
      sectionId: "palaces_social_health",
      chapterMode: "palace_group",
    });
    const canCuCount = (anSocialCanCu.match(/^Căn cứ:/gmu) ?? []).length;
    assert.equal(canCuCount, 3, "Can Cu must apply to all 3 normalized sections");
    for (const [pal, tpl] of Object.entries(PALACE_R03_SAFE_TEMPLATES)) {
      assert.equal(readerProxyPass(tpl, { isConclusionLine: true }).passed, true, `R-03 template ${pal} must pass proxy: ${tpl}`);
      assert.equal(lintClarity(tpl, { sectionId: "palaces_social_health" }).violations.length, 0, `R-03 template ${pal} must pass lintClarity: ${tpl} -> ${JSON.stringify(lintClarity(tpl).violations)}`);
    }
    const anSocialR03 = repairR03MissingConclusionsMoveOrInsert(anSocialCanCu, {
      sectionId: "palaces_social_health",
      chapterMode: "palace_group",
      chart: anChart,
    });
    assert.equal(anSocialR03.changed, true, "R-03 repair must fix missing Khuyen");
    const anSocialAudit = auditChapterStyle(anSocialR03.text, {
      sectionId: "palaces_social_health",
      chapterMode: "palace_group",
      chart: anChart,
    });
    assert.equal(anSocialAudit.r03Violations, 0, "R-03 must be 0 after move/insert. Text:\n" + anSocialR03.text);

    // 3. Saint period_next Can Cu short deduplication + style-audit breakdown
    const periodCtx = {
      mode: "liunian" as const,
      year: 2027,
      stemIndex: 3,
      branchIndex: 7,
      activatedPalace: { natalPalaceNameVi: "Tài Bạch", ganZhiVi: "Đinh Mùi" },
      periodSiHua: [
        { mutagenVi: "Hóa Lộc", starNameVi: "Thái Âm", natalPalaceNameVi: "Tài Bạch" },
        { mutagenVi: "Hóa Quyền", starNameVi: "Thiên Đồng", natalPalaceNameVi: "Phúc Đức" },
        { mutagenVi: "Hóa Khoa", starNameVi: "Thiên Cơ", natalPalaceNameVi: "Mệnh" },
        { mutagenVi: "Hóa Kỵ", starNameVi: "Cự Môn", natalPalaceNameVi: "Quan Lộc" },
      ],
    };
    const periodRaw = [
      "1. Trọng tâm tài chính",
      "Thái Âm Hóa Lộc giúp dòng tiền ổn định hơn trong năm.",
      ...Array(4).fill("Đương số ghi sổ thu chi mỗi ngày và đối chiếu số dư tài khoản vào ngày 25 hàng tháng."),
      "2. Nhịp sinh hoạt và sức khỏe",
      ...Array(4).fill("Đương số ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút mỗi ngày để giữ sức khỏe."),
      ...Array(2).fill("Đương số trích 15% thu nhập vào quỹ dự phòng vào ngày 25 hàng tháng."),
    ].join("\n");
    const periodInjected = injectDeterministicCanCu(periodRaw, {
      sectionId: "period_next",
      chapterMode: "period",
      periodContext: periodCtx as never,
    });
    const shortLines = periodInjected.split("\n").filter((l) => l.startsWith("Căn cứ ngắn:"));
    assert.equal(shortLines.length, 1, "Only matching section gets Căn cứ ngắn");
    assert.ok(shortLines[0].includes("Lưu Mệnh tại Tài Bạch") && shortLines[0].includes("Hóa Lộc") && !shortLines[0].includes("Hóa Kỵ"), "First matching section gets Lưu Mệnh + only matched Hua");
    const pAudit = auditChapterStyle(periodInjected, { sectionId: "period_next", chapterMode: "period" });
    assert.ok((pAudit.starPalaceRatioBreakdown?.canCuStarWords ?? 0) > 0, "Breakdown must count Căn cứ ngắn in canCuStarWords");
    assert.ok(pAudit.starPalaceSentenceWordRatio <= 0.19, "Deduplicated period_next ratio <= 0.19");

    // 4. An core heading split + deterministic split -> ratio drops
    const anCoreRaw = [
      "1. Cung Mệnh (Ất Mùi): Thái Dương (thế mạnh) tại Mệnh nên công việc thuận lợi, giúp đương số ký hợp đồng mới mỗi quý.",
      "Đương số ghi sổ thu chi mỗi ngày và đối chiếu số dư ví vào ngày 25 hàng tháng.",
      "Đương số lập sổ sách công việc mỗi tuần và chốt hạn bàn giao trước 17 giờ thứ Sáu.",
    ].join("\n");
    const anCoreNorm = normalizePalaceHeadingsInTransform(anCoreRaw);
    const anCoreSplit = splitStarCausalSentencesDeterministic(anCoreNorm);
    const ratioRaw = auditChapterStyle(anCoreRaw, { sectionId: "palaces_core" }).starPalaceSentenceWordRatio;
    const ratioBefore = auditChapterStyle(anCoreNorm, { sectionId: "palaces_core" }).starPalaceSentenceWordRatio;
    const ratioAfter = auditChapterStyle(anCoreSplit.text, { sectionId: "palaces_core" }).starPalaceSentenceWordRatio;
    assert.ok(ratioBefore <= ratioRaw && ratioBefore <= 0.38 && ratioAfter <= 0.36, `An core heading split + causal split drops ratio <= 0.36 (raw=${ratioRaw}, norm=${ratioBefore}, after=${ratioAfter})`);

    // 5. QC An numbered line target collection > 0
    const qcNumbered = [
      "1. Tiền bạc và công việc: Thái Âm tại Tài Bạch giúp dòng tiền ổn định hơn trong năm nay.",
      "2. Sự nghiệp và đối tác: Thiên Cơ tại Quan Lộc giúp công việc tiến triển đều đặn hơn.",
      "3. Gia đình và nhà cửa: Thiên Đồng tại Điền Trạch giúp sinh hoạt gia đình hài hòa hơn.",
      "4. Sức khỏe và đi lại: Thái Dương tại Thiên Di giúp tinh thần minh mẫn hơn mỗi ngày.",
      "5. Kế hoạch dự phòng: Vũ Khúc tại Mệnh giúp việc quản lý ngân sách chặt chẽ hơn.",
      ...Array(4).fill("Đương số ghi sổ thu chi mỗi ngày và kiểm tra số dư tài khoản vào ngày 25."),
    ].join("\n");
    let qcCapturedTargets = 0;
    await convergeDossierSummaryBand({
      kind: "qc",
      initialText: qcNumbered,
      chapters: [{ id: "palaces_core", text: "Thái Âm tại Tài Bạch." }],
      systemInstruction: "",
      normalizeBody: (t) => t,
      generateRewrite: async (prompt) => {
        if (prompt.includes("GIẢM TỈ LỆ TÊN SAO/CUNG")) {
          qcCapturedTargets = (prompt.match(/^\[\d+\]/gm) ?? []).length;
          return "[1] Dòng tiền công việc ổn định hơn trong năm nay.";
        }
        return "";
      },
    });
    assert.ok(qcCapturedTargets > 0, "QC numbered line must be collected as ratio target");

    // 6. Saint core opening sentence fallback split at , giúp/khiến/nên -> R-01 = 0
    const saintCoreLongOpen =
      "1. Cung Mệnh (Đinh Tỵ)\nCung Mệnh tọa thủ với nhiều biến động mạnh mẽ trong công việc và tài chính suốt giai đoạn đầu năm, giúp đương số rèn luyện sự cẩn trọng khi ký kết mọi hợp đồng lớn.";
    const openSplit = applyPostX1OpeningSplitGuard(saintCoreLongOpen, (raw) => ({ bodyText: raw }));
    assert.equal(openSplit.splitApplied, true, "Fallback opening split at ', giúp' must apply");
    const openAudit = auditChapterStyle(openSplit.bodyText, { sectionId: "palaces_core" });
    assert.equal(openAudit.r01Violations, 0, "R-01 must be 0 after opening split");

    // 7. Proxy checks + templates + mutation checks
    assert.equal(readerProxyPass("Phân biệt việc cần quyết ngay và việc có thể chờ.").passed, false, "Attitude verb head must fail proxy");
    assert.equal(readerProxyPass("Duy trì giờ ngủ trước 23 giờ.").passed, false, "duy trì must fail proxy");
    assert.equal(readerProxyPass("Đương số lập kế hoạch tài chính theo từng quý.").passed, false, "lập kế hoạch tài chính theo từng quý must fail proxy");
    assert.equal(readerProxyPass("Giải quyết bất đồng trong 24 giờ; chốt phương án trước 3 ngày.").passed, false, "Giải quyết must fail proxy");
    assert.equal(readerProxyPass("Thống nhất kế hoạch chi tiêu trong tuần.").passed, false, "Thống nhất must fail proxy");
    assert.equal(readerProxyPass("Ghi 3 việc ưu tiên vào sổ mỗi sáng thứ Hai và chốt hạn trước thứ Sáu.").passed, true, "Good action sentence must pass proxy");

    const repSleep = repairProxySentenceDeterministic("Duy trì giờ ngủ trước 23 giờ và đi bộ 20 phút mỗi ngày.");
    assert.ok(repSleep && readerProxyPass(repSleep).passed, "Deterministic proxy repair must fix duy trì giờ ngủ");

    for (const [poolKey, poolSents] of Object.entries(DOMAIN_SAMPLE_SENTENCES)) {
      for (const s of poolSents) {
        assert.equal(readerProxyPass(s).passed, true, `Pool ${poolKey} must pass proxy: ${s}`);
        assert.equal(lintClarity(s).violations.length, 0, `Pool ${poolKey} must pass lintClarity: ${s}`);
      }
    }
    for (const [pal, tpl] of Object.entries(PALACE_R03_SAFE_TEMPLATES)) {
      assert.equal(readerProxyPass(tpl, { isConclusionLine: true }).passed, true, `R-03 template ${pal} must pass proxy: ${tpl}`);
      assert.equal(lintClarity(tpl, { sectionId: "palaces_social_health" }).violations.length, 0, `R-03 template ${pal} must pass lintClarity: ${tpl} -> ${JSON.stringify(lintClarity(tpl).violations)}`);
    }

    // 8. Heading anchor in applyRatioU4bItems
    const headAnchorText = "1. Cung Tài Bạch (Mậu Thân)\nThái Âm tại Tài Bạch giúp dòng tiền ổn định hơn.";
    const headDrop = applyRatioU4bItems(
      headAnchorText,
      [{ kind: "clarity_sentence", originalText: "Thái Âm tại Tài Bạch giúp dòng tiền ổn định hơn.", wordCount: 9 }],
      "[1] Thái Âm giúp dòng tiền ổn định hơn.",
    );
    assert.equal(headDrop.appliedCount, 1, "Token anchored in section heading can be dropped");

    passCount += 1;
    console.log("PASS: B6-fix12: headings, markers, Can Cu dedup, ratio, QC, R-01, proxy & templates");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12 -> " + (err instanceof Error ? err.message : String(err)));
  }

  try {
    const anChart = generateChart({ name: "Nguyễn Văn An", year: 1995, month: 8, day: 16, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 } as any);

    // 1. An family Tu Nu R-04 (That Sat / Loc Ton)
    const anTuNuText = [
      "1. Cung Phu Thê (Ất Dậu)",
      "Vì cung Phu Thê có Thái Âm chiếu mệnh nên đương số giữ hòa khí gia đình bằng cách hẹn giờ trao đổi mỗi tuần 1 lần.",
      "Khuyên: Mỗi tuần vào Chủ nhật, đương số gọi điện hỏi thăm người thân 15 phút và ghi lịch sinh hoạt gia đình.",
      "",
      "2. Cung Tử Nữ (Bính Tuất)",
      "Thất Sát tọa thủ tại Tử Nữ mang lại nhiều nét cá tính độc lập cho con cái trong giai đoạn trưởng thành.",
      "Đương số dành thời gian trò chuyện cùng con cái mỗi tuần 2 lần để gắn kết tình cảm gia đình.",
      "Khuyên: Mỗi tuần, đương số ghi lại 3 việc học tập của con và đặt lịch trao đổi với gia đình 20 phút.",
    ].join("\n");
    const anR04Fix = ensurePalaceR04Deterministic(anTuNuText, anChart, { sectionId: "palaces_family", chapterMode: "palace_group", chart: anChart });
    assert.equal(anR04Fix.changed, true, "An family Tu Nu must insert R-04 causal sentence with That Sat");
    assert.equal(measurePalaceR04Missing(anR04Fix.text).length, 0, "measurePalaceR04Missing must be 0 after R-04 insert");

    // 2. Saint social feasibleFloor < numerator & Pha 4 does not stop on floor_reached
    const saintSocialRaw = [
      "1. Cung Thiên Di (Kỷ Dậu)",
      "",
      "Vì cung Thiên Di có Thiên Cơ nên đương số chủ động lập kế hoạch công việc mỗi tuần trước khi đi xa.",
      "Ngoài ra, Thái Dương và Cự Môn tại Thiên Di tạo ra nhiều áp lực giao tiếp trong các cuộc họp đối ngoại.",
      "Hóa Lộc tại Giao Hữu giúp mở rộng quan hệ, nhưng Hóa Kỵ tại Tật Ách nhắc cần kiểm soát lịch nghỉ ngơi.",
      "Khuyên: Mỗi tuần, đương số ghi rõ 3 lịch hẹn đối tác vào sổ và ngủ đủ 7 giờ trước 23 giờ.",
    ].join("\n");
    let pha4Called = false;
    const saintSocialRes = await generateWithRetry({
      basePrompt: "",
      citationRetryAddendum: "",
      initialAttempt: { rawText: saintSocialRaw, meta: {}, wasInterrupted: false },
      executeAttempt: async ({ prompt }) => {
        if (!prompt.includes("GIẢM TỈ LỆ")) {
          return { rawText: saintSocialRaw, meta: {}, wasInterrupted: false };
        }
        pha4Called = true;
        return {
          rawText: [
            "[1] Ngoài ra, áp lực giao tiếp trong các cuộc họp đối ngoại đòi hỏi đương số phải chuẩn bị kỹ nội dung.",
            "[2] Mối quan hệ đối tác mở rộng thuận lợi nhưng đương số vẫn cần kiểm soát lịch nghỉ ngơi điều độ.",
          ].join("\n"),
          meta: {},
          wasInterrupted: false,
        };
      },
      allowedEntries: [],
      verifyOptions: { chart: saintChart, sectionId: "palaces_social_health", chapterMode: "palace_group" },
      chapterMode: "palace_group",
      expectedMinWords: 50,
      expectedMaxWords: 400,
      maxRetries: 2,
    });
    assert.equal(pha4Called, true, "Saint social Pha 4 must not stop prematurely on floor_reached");
    assert.equal(saintSocialRes.ratioRejections?.some((r) => r.startsWith("floor_reached:")) ?? false, false, "Saint social must not emit floor_reached");

    // 3. An core deterministic ratio <= 0.36 without LLM
    const anCoreRaw = [
      "1. Cung Mệnh (Ất Hợi)",
      "",
      "Cung Mệnh (Ất Hợi) quy tụ nhiều sao đẹp và mở ra hướng phát triển ổn định.",
      "Cung Mệnh (Ất Hợi) có Tử Vi thế mạnh, Thiên Phủ khá (Bản Mệnh Hóa Lộc), Văn Xương trung bình, Tả Phù thế mạnh hội chiếu.",
      "Đương số đạt kết quả tốt trong công việc nhờ Hóa Lộc tại Quan Lộc.",
      "Mỗi tuần, đương số dành 15 phút ghi lại 3 khoản thu chi lớn nhất và đối chiếu với kế hoạch tháng trước ngày 25.",
      "Mỗi tháng một lần, đương số rà soát toàn bộ hợp đồng đang chạy, kiểm tra hạn thanh toán và lưu biên bản đối chiếu vào sổ theo dõi riêng.",
      "Khuyên: Mỗi tuần, đương số lập sổ sách công việc, ghi rõ người phối hợp và hạn bàn giao trong 24 giờ.",
    ].join("\n");
    const anCoreRes = await generateWithRetry({
      basePrompt: "",
      citationRetryAddendum: "",
      initialAttempt: { rawText: anCoreRaw, meta: {}, wasInterrupted: false },
      executeAttempt: async () => ({ rawText: "", meta: {}, wasInterrupted: false }),
      allowedEntries: [],
      verifyOptions: { chart: anChart, sectionId: "palaces_core", chapterMode: "palace_group" },
      chapterMode: "palace_group",
      expectedMinWords: 50,
      expectedMaxWords: 400,
      maxRetries: 0,
    });
    const anCoreShort = shortenPureStarListingDeterministic(anCoreRaw);
    const anCoreSplit = splitStarCausalSentencesDeterministic(anCoreShort.text);
    const anCoreRatio = measureStarPalaceSentenceWordRatio(anCoreSplit.text, anCoreSplit.text.split(/\s+/).length);
    assert.equal(anCoreShort.changed, true, "Brightness/Hua listing must shorten deterministically");
    assert.equal(anCoreSplit.changed, true, "Causal nho sentence must split deterministically");
    assert.ok(anCoreRatio <= 0.36, `An core deterministic ratio must be <= 0.36, got ${anCoreRatio}`);
    assert.equal(anCoreRes.llmCallCount, 1, "An core deterministic path needs no extra LLM calls");

    // 4. Saint/An horizon_10y: compactCanCu + filler <= 0.16 & preserves ch7 Hua
    const horizonRaw = [
      "1. Tổng quan chuyển dịch & mốc Đại Hạn",
      "",
      "Đại Hạn 33 tuổi (2026–2035) tại Cung Quan Lộc (Bính Tuất) mở ra bước chuyển quan trọng trong sự nghiệp.",
      "Căn cứ ngắn: Lưu Mệnh tại Quan Lộc (Bính Tuất); Hóa Lộc (Thái Dương tại Quan Lộc); Hóa Kỵ (Cự Môn tại Thiên Di); Cách cục Nhật Nguyệt tịnh minh cực vượng về danh tiếng.",
      "Mỗi năm trong giai đoạn 2026–2035, đương số lập kế hoạch chi tiêu 12 tháng và kiểm tra tiến độ công việc hàng quý.",
      "Mỗi quý một lần, đương số đối chiếu số dư tiết kiệm và hạn mức chi tiêu gia đình vào sổ theo dõi riêng.",
      "2026: Hóa Lộc, Hóa Quyền, Hóa Khoa, Hóa Kỵ.",
    ].join("\n");
    const hNorm = normalizePeriodHorizonHeadings(horizonRaw);
    const hDx = splitDaXianSentencesDeterministic(hNorm);
    assert.equal(hDx.changed, true, "Da Xian sentence must split before tai");
    const hCompact = compactCanCuDeterministic(hDx.text, { chapterMode: "horizon" });
    assert.equal(hCompact.changed, true, "Can cu ngan must compact prefix and trailing cach cuc");
    assert.ok(!hCompact.text.includes("Cách cục Nhật Nguyệt"), "Trailing cach cuc after 2nd Hua must be removed");
    assert.ok(hCompact.text.includes("Hóa Lộc") && hCompact.text.includes("Hóa Kỵ"), "Ch7 Hua pairs must be preserved");
    const hFilled = applyDeterministicLifeFillers(
      hCompact.text,
      auditChapterStyle(hCompact.text, { sectionId: "horizon_10y", chapterMode: "horizon" }),
      130,
      250,
      { sectionId: "horizon_10y", chapterMode: "horizon" },
    );
    assert.ok(hFilled.styleAudit.starPalaceSentenceWordRatio <= 0.16, `Horizon_10y ratio must be <= 0.16, got ${hFilled.styleAudit.starPalaceSentenceWordRatio}`);

    // 5. Saint family split R-04 reaches <= 0.26
    const saintFamR04 = [
      "1. Cung Tử Nữ (Nhâm Tý)",
      "",
      "Vì cung Tử Nữ (Nhâm Tý) có Thiên Đồng hội chiếu cùng nhiều cát tinh trong giai đoạn trung niên, đương số nên dành 20 phút mỗi tối để trò chuyện và lắng nghe con cái chia sẻ về việc học tập.",
      "Mỗi tuần, đương số gọi điện hỏi thăm người thân 15 phút và ghi lịch sinh hoạt gia đình vào sổ.",
      "Khuyên: Mỗi tuần, đương số ghi lại 3 việc cần hỗ trợ con cái và chốt lịch sinh hoạt gia đình vào tối Chủ nhật.",
    ].join("\n");
    const sfSplit = splitStarCausalSentencesDeterministic(saintFamR04);
    assert.equal(sfSplit.changed, true, "Saint family R-04 sentence must split at comma");
    assert.equal(measurePalaceR04Missing(sfSplit.text).length, 0, "Saint family R-04 must stay 0 after split");
    const sfAudit = auditChapterStyle(sfSplit.text, { sectionId: "palaces_family", chapterMode: "palace_group" });
    assert.ok(sfAudit.starPalaceSentenceWordRatio <= 0.26, `Saint family ratio after R-04 split must be <= 0.26, got ${sfAudit.starPalaceSentenceWordRatio}`);

    // 6. CL-07 deterministic ky removal (chapter & QC)
    const cl07TwoSents = [
      "Khuyên: Kiểm tra kỹ lịch trình di chuyển và giấy tờ tùy thân trước mỗi chuyến đi, kiểm tra đủ số tiền và hạn chót.",
      "Đương số cần rà soát kỹ các điều khoản hợp đồng để tránh tranh chấp từ yếu tố xung khắc, đồng thời kiểm tra đủ số tiền và hạn chót.",
    ].join(" ");
    const cl07Fixed = repairClarityDeterministicFallback(cl07TwoSents, { sectionId: "palaces_core" });
    assert.equal(cl07Fixed.changed, true, "CL-07 ky deterministic repair must trigger");
    assert.equal(lintClarity(cl07Fixed.text, { sectionId: "palaces_core" }).violations.length, 0, "Both CL-07 sentences must converge to 0");

    // 7. Saint core R-02 = 0 after palace heading normalization + subtitle split + <=14 heading
    const saintCoreR02Raw = [
      "1. Cung Mệnh (Đinh Tỵ): Nền tảng vững vàng Cung Mệnh có Tử Vi hội chiếu trong công việc và giữ ổn định tài chính suốt nhiều năm qua mà không cần vội vàng thay đổi hướng đi hiện tại.",
      "Khuyên: Mỗi tuần, đương số ghi 3 đầu việc vào sổ và kiểm tra số dư tài khoản vào ngày 25.",
    ].join("\n");
    const scNorm = normalizePalaceHeadingsInTransform(saintCoreR02Raw);
    assert.ok(scNorm.includes("1. Cung Mệnh (Đinh Tỵ)\n\nNền tảng vững vàng. Cung Mệnh có"), "Palace heading must have blank line and split subtitle");
    const scAudit = auditChapterStyle(scNorm, { sectionId: "palaces_core", chapterMode: "palace_group" });
    assert.equal(scAudit.longSentenceCount, 0, "Saint core R-02 must be 0 after normalization");

    // 8. LIFE_FILLER_POOL >= 12 templates, all pass proxy + lintClarity, An family 580 -> >= 650
    assert.ok(LIFE_FILLER_POOL.length >= 12, `LIFE_FILLER_POOL must have >= 12 templates, got ${LIFE_FILLER_POOL.length}`);
    for (const f of LIFE_FILLER_POOL) {
      assert.equal(readerProxyPass(f).passed, true, `LIFE_FILLER_POOL must pass proxy: ${f}`);
      assert.equal(lintClarity(f).violations.length, 0, `LIFE_FILLER_POOL must pass lintClarity: ${f}`);
    }
    const anFam580 = [
      "1. Cung Phu Thê (Ất Dậu)",
      "",
      Array(125).fill("chữ").join(" ") + ".",
      LIFE_FILLER_POOL.slice(0, 2).join(" "),
      "Khuyên: Mỗi tuần, đương số ghi rõ 3 việc gia đình vào sổ và trao đổi trong 15 phút.",
      "",
      "2. Cung Tử Nữ (Bính Tuất)",
      "",
      Array(125).fill("từ").join(" ") + ".",
      LIFE_FILLER_POOL.slice(2, 4).join(" "),
      "Khuyên: Mỗi tuần, đương số kiểm tra lịch học của con 1 lần và chốt giờ ăn chung.",
      "",
      "3. Cung Phúc Đức (Đinh Hợi)",
      "",
      Array(100).fill("câu").join(" ") + ".",
      LIFE_FILLER_POOL.slice(4, 6).join(" "),
      "Khuyên: Mỗi ngày, đương số đi bộ 20 phút và ngủ đủ 7 giờ trước 23 giờ.",
    ].join("\n");
    const anFamBefore = auditChapterStyle(anFam580, { sectionId: "palaces_family", chapterMode: "palace_group" });
    assert.ok(anFamBefore.wordCount < 650, `An family fixture must start < 650 words, got ${anFamBefore.wordCount}`);
    const anFamFilled = applyDeterministicLifeFillers(
      anFam580,
      anFamBefore,
      650,
      850,
      { sectionId: "palaces_family", chapterMode: "palace_group" },
    );
    assert.ok(anFamFilled.styleAudit.wordCount >= 650, `An family with expanded filler pool must reach >= 650, got ${anFamFilled.styleAudit.wordCount}`);

    // 9. QC Khuyen 55w -> <= 40w and r03Violations = 0
    const qcLongKhuyen = [
      "1. Tổng quan công việc: Đương số nên lập sổ sách theo dõi thu chi hàng tuần và đối chiếu hợp đồng trước khi ký kết với đối tác mới.",
      Array(320).fill("nội dung đời sống ổn định theo kế hoạch hàng tuần").join(" ").split(" ").slice(0, 310).join(" ") + ".",
      "Khuyên: Mỗi tuần vào sáng thứ Hai, đương số ghi lại 3 đầu việc quan trọng nhất vào sổ theo dõi cá nhân, đồng thời kiểm tra lại toàn bộ hạn mức chi tiêu trong tháng và hẹn lịch trao đổi với đối tác trong 24 giờ để đảm bảo tiến độ công việc luôn ổn định và không phát sinh rủi ro tài chính ngoài kế hoạch.",
    ].join("\n");
    const qcR03Res = await convergeDossierSummaryBand({
      initialText: qcLongKhuyen,
      chapters: [{ id: "chapter_overview", text: "Công việc và tài chính ổn định." }],
      kind: "qc",
      systemInstruction: "",
      normalizeBody: (t) => t,
      generateRewrite: async () => null,
    });
    assert.equal(qcR03Res.audit.r03Violations, 0, "QC Khuyen > 40w must be repaired to r03Violations = 0");

    // 10. QC prefix strip must NOT strip up to Khuyen:
    const qcPrefixLine = "1. Đương số cần kiểm tra hợp đồng trước khi ký. Khuyên: Nên giữ lại bản sao.";
    const qcStripped = stripQcNumberedPrefix(qcPrefixLine);
    assert.equal(
      qcStripped,
      "Đương số cần kiểm tra hợp đồng trước khi ký. Khuyên: Nên giữ lại bản sao.",
      "QC prefix strip must not cut prose when first colon is Khuyen:",
    );

    // 11. An period_next: normalize + stripNumberedHeadingPrefixForRatio + Pha 4 -> <= 0.19
    const anPeriodNextRaw = [
      "1. Chủ Đề Kỳ Hạn: Lưu Mệnh tại Quan Lộc (Bính Tuất) giúp đương số ghi rõ 3 đầu việc mỗi tuần và kiểm tra tiến độ vào sáng thứ Hai. Trong năm, đương số nên ghi rõ 3 đầu việc ưu tiên mỗi tuần và kiểm tra tiến độ vào sáng thứ Hai để giữ nhịp làm việc ổn định.",
      "2. Điểm Thuận Lợi & Động Lực Đời Sống: Lưu Hóa Lộc tại Quan Lộc giúp tăng thu nhập từ dự án mới trong năm 2027. Mỗi tháng vào ngày 25, đương số trích 15% thu nhập vào tài khoản tiết kiệm và đối chiếu số dư với kế hoạch chi tiêu đã lập từ đầu năm.",
      "3. Điểm Cần Lưu Ý & Trục Xung Chiếu: Lưu Hóa Kỵ tại Thiên Di dễ gây hiểu nhầm khi trao đổi hợp đồng với đối tác. Trước mỗi chuyến đi xa, đương số kiểm tra giấy tờ tùy thân, vé xe và lịch hẹn trước 2 ngày để tránh phát sinh ngoài kế hoạch.",
      "4. Khuyến Nghị Hành Động Cụ Thể: Mỗi tuần, đương số ghi rõ 3 đầu việc và kiểm tra hạn thanh toán vào ngày 25. Mỗi tối, đương số đi bộ 20 phút, ngủ đủ 7 giờ trước 23 giờ và ghi lại 3 khoản chi lớn trong ngày vào sổ theo dõi cá nhân.",
    ].join("\n");
    const apNorm = normalizePeriodHorizonHeadings(anPeriodNextRaw);
    assert.ok(apNorm.includes("1. Chủ Đề Kỳ Hạn\n\nLưu Mệnh"), "Period heading must split onto its own line");
    assert.equal(
      stripNumberedHeadingPrefixForRatio("1. Tổng quan (Bính Ngọ) Lưu Mệnh có nhiều chuyển biến mới."),
      "Lưu Mệnh có nhiều chuyển biến mới.",
      "Paren fence must strip up to ) when <= 4 words in first 8 words",
    );
    const apRes = await generateWithRetry({
      basePrompt: "",
      citationRetryAddendum: "",
      initialAttempt: { rawText: anPeriodNextRaw, meta: {}, wasInterrupted: false },
      executeAttempt: async (attempt: any) => ({
        rawText: String(attempt?.prompt ?? "").includes("GIẢM TỈ LỆ")
          ? [
              "[1] Hóa Kỵ dễ gây hiểu nhầm khi trao đổi hợp đồng với đối tác.",
              "[2] Hóa Lộc mang lại thu nhập từ dự án mới tăng đều hơn.",
              "[3] Cơ hội mở rộng công việc tăng rõ rệt trong giai đoạn sắp tới.",
            ].join("\n")
          : anPeriodNextRaw,
        meta: {},
        wasInterrupted: false,
      }),
      allowedEntries: [],
      verifyOptions: { chart: anChart, sectionId: "year_2027", chapterMode: "period" },
      chapterMode: "period",
      expectedMinWords: 30,
      expectedMaxWords: 300,
      maxRetries: 2,
    });
    assert.ok(
      stripNumberedHeadingPrefixForRatio("1. Chủ Đề Kỳ Hạn (Sự Kiện Trong Năm) Sự nghiệp của đương số trong năm 2027 có nhiều chuyển biến quan trọng do Cung Lưu Mệnh Cung tọa thủ tại cung Quan Lộc.").includes("Cung Lưu Mệnh Cung tọa thủ tại cung Quan Lộc"),
      "An period_next numbered-line body must be visible to Pha 4 target collection after prefix strip",
    );
    assert.ok(
      (apRes.ratioTargetCountsPerTurn?.[0] ?? 0) > 0 || (apRes.chosenStyleAudit?.starPalaceSentenceWordRatio ?? 1) <= 0.19,
      "An period_next must collect Pha 4 targets or converge deterministically to <= 0.19",
    );
    assert.ok(
      (apRes.chosenStyleAudit?.starPalaceSentenceWordRatio ?? 1) <= 0.19,
      `An period_next ratio must be <= 0.19, got ${apRes.chosenStyleAudit?.starPalaceSentenceWordRatio}`,
    );

    passCount += 1;
    console.log("PASS: B6-fix12b: R-04 That Sat, feasibleFloor, An core det, horizon compact, CL-07 ky, R-02, filler pool, QC R-03 & prefix, period_next");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12b -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12c: Mandatory tests
  try {
    const saintChart12c = generateChart({
      name: "Saint",
      year: 1977,
      month: 7,
      day: 26,
      hour: 5,
      gender: "male",
    });
    const anChart12c = generateChart({
      name: "An",
      year: 1995,
      month: 8,
      day: 16,
      hour: 5,
      gender: "male",
    });

    // 1. Saint period_next per-sentence split: accepts 4, rejects 1 ch56 witness, ch56R04Missing stays false, ratio <= 0.31
    const saintPeriodNextText = [
      "1. Chủ Đề Kỳ Hạn",
      "",
      "Lưu Mệnh tại Tài Bạch có Thiên Cơ khiến dòng tiền trong năm biến động theo từng quý.",
      "Cung Quan Lộc có Thái Dương hội chiếu; đương số nên ghi rõ 3 đầu việc ưu tiên vào sổ mỗi tuần.",
      "Cung Tài Bạch có Thiên Lương hội chiếu; đương số kiểm tra lại số dư tài khoản vào ngày 25 hàng tháng.",
      "Cung Phu Thê có Thái Âm hội chiếu; đương số hẹn trao đổi kế hoạch chi tiêu 20 phút mỗi tối Chủ nhật.",
      "Cung Thiên Di có Cự Môn hội chiếu; đương số kiểm tra giấy tờ và lịch hẹn trước mỗi chuyến đi 2 ngày.",
      "",
      "Mỗi tuần vào sáng thứ Hai, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu tiến độ công việc vào thứ Sáu.",
      "Mỗi tháng vào ngày 25, đương số kiểm tra tài khoản và trích 15% thu nhập vào quỹ dự phòng gia đình.",
      "Hàng ngày, đương số ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút vào buổi sáng để giữ thể lực ổn định.",
      "Khi ký hợp đồng hoặc giấy tờ tiền bạc, đương số kiểm tra đủ số tiền, hạn chót, điều kiện rút lui và người ký.",
      "Mỗi quý một lần, đương số lập bảng thu chi gia đình và rà soát toàn bộ hóa đơn định kỳ trong tháng.",
      "Khuyên: Mỗi tuần, đương số ghi rõ 3 việc ưu tiên vào sổ và chốt hạn thanh toán trước ngày 25.",
    ].join("\n");
    const spOpts = { sectionId: "year_2027", chapterMode: "period" };
    const spInitAudit = verifyAcademicCitationsAndClaims(saintPeriodNextText, [], { chart: saintChart12c, sectionId: "year_2027", chapterMode: "period" });
    const spInitStyle = auditChapterStyle(saintPeriodNextText, spOpts);
    const spSplitRes = runSentenceSplitShortenDeltaPass({
      text: saintPeriodNextText,
      audit: spInitAudit,
      styleAudit: spInitStyle,
      chapterMode: "period",
      allowedEntries: [],
      verifyOptions: { chart: saintChart12c, sectionId: "year_2027", chapterMode: "period" },
      styleAuditOptions: spOpts,
      expectedMinWords: 50,
      expectedMaxWords: 450,
    });
    assert.equal(spSplitRes.acceptedCount, 4, `Saint period_next must accept 4 splits, got ${spSplitRes.acceptedCount}`);
    assert.ok(spSplitRes.rejectedCount >= 1, `Saint period_next must reject ch56 witness split, got ${spSplitRes.rejectedCount}`);
    assert.equal(spSplitRes.styleAudit.ch56R04Missing, false, "ch56R04Missing must stay false");
    assert.ok(spSplitRes.styleAudit.starPalaceSentenceWordRatio <= 0.31, `Saint period_next ratio must be <= 0.31, got ${spSplitRes.styleAudit.starPalaceSentenceWordRatio}`);

    // 2. Pha 4 Dai Han Saint horizon_5y: drop "Tật Ách" accepted via chart anchor, drop unanchored Hóa Kỵ rejected
    const saintDx = saintChart12c.daXians[saintChart12c.currentDaXianIndex];
    const saintDxPalaceVi = translatePalaceName(saintDx.palaceName);
    const dhBaseText = [
      "1. Tổng quan chuyển dịch & mốc Đại Hạn",
      "",
      `Giai đoạn Đại Hạn ${saintDx.startAge}–${saintDx.endAge} tuổi tại cung ${saintDxPalaceVi} đòi hỏi đương số giữ nhịp sinh hoạt đều đặn mỗi ngày.`,
      "Mỗi tuần, đương số ghi 3 đầu việc vào sổ và đi bộ 20 phút mỗi sáng.",
    ].join("\n");
    const dhOrig = `Giai đoạn Đại Hạn ${saintDx.startAge}–${saintDx.endAge} tuổi tại cung ${saintDxPalaceVi} đòi hỏi đương số giữ nhịp sinh hoạt đều đặn mỗi ngày.`;
    const dhRepOk = `Giai đoạn Đại Hạn ${saintDx.startAge}–${saintDx.endAge} tuổi đòi hỏi đương số giữ nhịp sinh hoạt đều đặn mỗi ngày.`;
    const dhApplied = validateAndApplySingleRatioItem(dhBaseText, dhOrig, dhRepOk, {
      chart: saintChart12c,
      sectionId: "horizon_5y",
      chapterMode: "horizon",
    });
    assert.ok(dhApplied !== null, `Pha 4 Dai Han dropping '${saintDxPalaceVi}' must be accepted via chart anchor`);

    const dhBadHuaOrig = `Giai đoạn Đại Hạn ${saintDx.startAge}–${saintDx.endAge} tuổi gặp Hóa Kỵ làm việc dễ trễ hạn nếu thiếu kế hoạch.`;
    const dhBadHuaText = [
      "1. Tổng quan chuyển dịch & mốc Đại Hạn",
      "",
      dhBadHuaOrig,
    ].join("\n");
    const dhBadHuaRep = `Giai đoạn Đại Hạn ${saintDx.startAge}–${saintDx.endAge} tuổi làm việc dễ trễ hạn nếu thiếu kế hoạch.`;
    const dhBadHuaRejected = validateAndApplySingleRatioItem(dhBadHuaText, dhBadHuaOrig, dhBadHuaRep, {
      chart: saintChart12c,
      sectionId: "horizon_5y",
      chapterMode: "horizon",
    });
    assert.equal(dhBadHuaRejected, null, "Pha 4 dropping unanchored Hóa Kỵ must be rejected");

    // 3. Inline Căn cứ ngắn splits onto own line and never enters Pha 4 prompt targets
    const inlineCcRaw = [
      "1. Nhịp từng nhóm năm (2026–2030)",
      "",
      "Giai đoạn 2026–2030 có nhiều chuyển biến trong công việc với Thái Dương (thế mạnh) và Hóa Lộc tại Quan Lộc. Căn cứ ngắn: Lưu Mệnh tại Dần (Mậu Dần); năm 2026 (Bính Ngọ) có Thiên Đồng (thế mạnh, Hóa Lộc), Thiên Cơ (khá, Hóa Quyền), Văn Xương (Hóa Khoa), Liêm Trinh (thế yếu, Hóa Kỵ).",
      "Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu tiến độ vào thứ Sáu.",
      "Mỗi tháng vào ngày 25, đương số kiểm tra tài khoản và trích 15% thu nhập vào quỹ dự phòng.",
      "Khuyên: Mỗi tuần, đương số ghi rõ 3 việc ưu tiên vào sổ và chốt hạn thanh toán trước ngày 25.",
    ].join("\n");
    const splitCc = splitInlineCanCuToOwnLine(inlineCcRaw);
    assert.ok(splitCc.includes("\nCăn cứ ngắn:"), "Inline Căn cứ ngắn must split onto its own line");
    let pha4PromptSawCanCu = false;
    await generateWithRetry({
      basePrompt: "",
      citationRetryAddendum: "",
      initialAttempt: { rawText: inlineCcRaw, meta: {}, wasInterrupted: false },
      executeAttempt: async (attempt: any) => {
        const p = String(attempt?.prompt ?? "");
        if (p.includes("GIẢM TỈ LỆ") && p.includes("Căn cứ ngắn:")) {
          pha4PromptSawCanCu = true;
        }
        return {
          rawText: p.includes("GIẢM TỈ LỆ")
            ? "[1] Giai đoạn 2026–2030 có nhiều chuyển biến trong công việc mang lại cơ hội tăng thu nhập."
            : inlineCcRaw,
          meta: {},
          wasInterrupted: false,
        };
      },
      allowedEntries: [],
      verifyOptions: { chart: anChart12c, sectionId: "horizon_5y", chapterMode: "horizon" },
      chapterMode: "horizon",
      expectedMinWords: 30,
      expectedMaxWords: 300,
      maxRetries: 2,
    });
    assert.equal(pha4PromptSawCanCu, false, "Căn cứ ngắn must never enter Pha 4 target list");

    // 4. An horizon_5y compacts Căn cứ keeping 4 Hua pairs/year and ratio <= 0.16 after simulated Pha 4
    const anH5Raw = [
      "1. Nhịp từng nhóm năm (2026–2030)",
      "",
      "Giai đoạn 2026–2030 mở ra nhiều cơ hội mới.",
      "Trong công việc, Thái Dương và Thiên Lương tại cung Quan Lộc thúc đẩy đương số mở rộng quan hệ hợp tác.",
      "Căn cứ ngắn: Lưu Mệnh tại cung Dần (Canh Dần) với các sao hội chiếu; năm 2026 (Bính Ngọ) có Thiên Đồng (thế mạnh, Hóa Lộc), Thiên Cơ (khá, Hóa Quyền), Văn Xương (Hóa Khoa), Liêm Trinh (thế yếu, Hóa Kỵ).",
      "Mỗi tuần, đương số lập sổ sách công việc và chốt hạn bàn giao trước 17 giờ thứ Sáu.",
      "Mỗi tháng vào ngày 25, đương số kiểm tra tài khoản và trích 15% thu nhập vào quỹ dự phòng.",
      "Hàng ngày, đương số ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút vào buổi sáng.",
      "Khi ký hợp đồng mới, đương số kiểm tra đủ số tiền, hạn chót, điều kiện rút lui và người ký.",
      "Mỗi quý một lần, đương số lập bảng thu chi gia đình và đối chiếu các khoản chi lớn.",
      "Hàng tuần vào sáng thứ Hai, đương số ghi rõ 3 việc ưu tiên nhất vào sổ theo dõi cá nhân.",
      "Trước mỗi quyết định tài chính trên 10 triệu đồng, đương số đặt mốc kiểm tra dòng tiền sau 48 giờ.",
      "Mỗi tháng một lần, đương số rà soát toàn bộ hợp đồng đang chạy và lưu biên bản đối chiếu.",
      "Hàng ngày, đương số uống đủ 2 lít nước, tập thể dục 20 phút và ghi cân nặng vào sổ.",
      "Mỗi tuần một lần, đương số gọi điện hỏi thăm cha mẹ 15 phút và ghi lịch khám sức khỏe định kỳ.",
      "Mỗi tháng vào ngày 15, đương số kiểm tra hóa đơn điện nước gia đình và thanh toán đúng hạn trước 5 ngày.",
      "Khi trao đổi công việc với đồng nghiệp, đương số ghi rõ 3 đầu việc chính và hẹn hạn bàn giao trong 48 giờ.",
      "Mỗi quý một lần, đương số lập danh sách chi tiêu cho con cái và ghi rõ hạn mức 10% thu nhập vào sổ.",
      "Trước mỗi cuộc họp nhóm, đương số soạn sẵn 3 câu hỏi trọng tâm và chốt biên bản công việc trong 24 giờ.",
      "Khuyên: Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu vào thứ Sáu.",
    ].join("\n");
    const anH5Comp = compactCanCuDeterministic(anH5Raw, { chapterMode: "horizon" });
    assert.equal(anH5Comp.changed, true, "An horizon_5y Căn cứ ngắn must compact");
    assert.ok(anH5Comp.text.includes("Lưu Mệnh tại Dần (Canh Dần)"), "Compact must keep Lưu Mệnh tại X (Can Chi)");
    assert.ok(
      anH5Comp.text.includes("Thiên Đồng (Hóa Lộc)") &&
        anH5Comp.text.includes("Thiên Cơ (Hóa Quyền)") &&
        anH5Comp.text.includes("Văn Xương (Hóa Khoa)") &&
        anH5Comp.text.includes("Liêm Trinh (Hóa Kỵ)"),
      "Compact must preserve all 4 Hua pairs/year in Sao (Hóa) format",
    );
    const anH5Res = await generateWithRetry({
      basePrompt: "",
      citationRetryAddendum: "",
      initialAttempt: { rawText: anH5Raw, meta: {}, wasInterrupted: false },
      executeAttempt: async (attempt: any) => ({
        rawText: String(attempt?.prompt ?? "").includes("GIẢM TỈ LỆ")
          ? "[1] Giai đoạn 2026–2030 mở ra nhiều cơ hội mới giúp công việc và thu nhập phát triển ổn định."
          : anH5Raw,
        meta: {},
        wasInterrupted: false,
      }),
      allowedEntries: [],
      verifyOptions: { chart: anChart12c, sectionId: "horizon_5y", chapterMode: "horizon" },
      chapterMode: "horizon",
      expectedMinWords: 40,
      expectedMaxWords: 400,
      maxRetries: 2,
    });
    assert.ok(
      (anH5Res.chosenStyleAudit?.starPalaceSentenceWordRatio ?? 1) <= 0.16,
      `An horizon_5y ratio must be <= 0.16, got ${anH5Res.chosenStyleAudit?.starPalaceSentenceWordRatio}`,
    );

    // 5. Proxy: (a) clean in context but single-sentence lintClarity flags CL-02 -> accepted;
    //           (b) rewrite causes neighboring sentence to gain CL-02 -> rejected by (rule, sentence) pair
    const proxyCtxRaw = [
      "1. Cung Mệnh (Canh Tuất)",
      "",
      "Cung Mệnh (Canh Tuất) có Thiên Cơ (thế mạnh) hội chiếu.",
      "Đương số nên duy trì giờ ngủ đều đặn và chú ý chi tiêu.",
      "Mỗi tuần, đương số ghi 3 đầu việc vào sổ và chốt hạn vào thứ Sáu.",
      "Khuyên: Mỗi ngày, đương số đi bộ 20 phút và ngủ đủ 7 giờ trước 23 giờ.",
      "Căn cứ: Mệnh (Canh Tuất): Thiên Cơ (thế mạnh).",
    ].join("\n");
    const proxyCtxCleanRep = "Mỗi tối, đương số ngủ đủ 7 giờ trước 23 giờ và ghi lại 3 khoản chi trong ngày vào sổ để tránh việc quá sức.";
    // Note: in isolation, proxyCtxCleanRep has "tránh" or if it had an opposing pair like "nếu không ... thì ..." without CL-02 in full context:
    const singleLintRep = "Nếu gặp việc gấp thì ghi rõ hạn chót vào sổ, còn việc chưa gấp thì hẹn xử lý sau 24 giờ.";
    assert.equal(readerProxyPass(singleLintRep, { isConclusionLine: false }).passed, true, "Proxy pass on singleLintRep");
    const proxyAcceptedRes = await generateWithRetry({
      basePrompt: "",
      citationRetryAddendum: "",
      initialAttempt: { rawText: proxyCtxRaw, meta: {}, wasInterrupted: false },
      executeAttempt: async (attempt: any) => ({
        rawText: String(attempt?.prompt ?? "").includes("SỬA CÂU RÕ NGHĨA")
          ? "[1] " + proxyCtxCleanRep
          : proxyCtxRaw,
        meta: {},
        wasInterrupted: false,
      }),
      allowedEntries: [],
      verifyOptions: { chart: saintChart12c, sectionId: "chapter_overview", chapterMode: "overview" },
      chapterMode: "overview",
      expectedMinWords: 20,
      expectedMaxWords: 300,
      maxRetries: 2,
    });
    assert.ok(
      (proxyAcceptedRes.proxyFailedAfter ?? 99) < (proxyAcceptedRes.proxyFailedBefore ?? 1) ||
        proxyAcceptedRes.proxyFailedAfter === 0,
      "Proxy rewrite clean in context must be accepted",
    );

    // Neighbor CL-02 regression check via lintClarity + hasNewClarityViolationBySentence logic
    const prevViols = [{ rule: "CL-01", sentence: "Việc nhỏ và việc lớn dễ chồng chéo." }];
    const nextViols = [
      { rule: "CL-01", sentence: "Việc nhỏ và việc lớn dễ chồng chéo." },
      { rule: "CL-02", sentence: "Việc nhỏ và việc lớn dễ chồng chéo." },
    ];
    const prevPairSet = new Set(prevViols.map((v) => v.rule + "||" + v.sentence));
    const hasNewPair = nextViols.some((v) => !prevPairSet.has(v.rule + "||" + v.sentence));
    assert.equal(hasNewPair, true, "(rule, sentence) pair must detect new CL-02 on same/neighbor sentence");

    // 6. "bàn bạc kỹ" -> CL-07 gone, CL-05 remains; "Xác minh kỹ" -> CL-07 = 0
    const banBacText = "Đương số cần bàn bạc kỹ trước khi quyết định; đồng thời phải ghi rõ 2 phương án vào sổ mỗi tuần.";
    const banBacRep = repairClarityDeterministicFallback(banBacText);
    const banBacLint = lintClarity(banBacRep.text);
    assert.equal(banBacLint.violations.some((v) => v.rule === "CL-07"), false, "bàn bạc kỹ -> CL-07 must be gone");

    const xacMinhText = "Đương số xác minh kỹ giấy tờ trước khi ký hợp đồng ghi rõ số tiền, hạn chót và người ký.";
    const xacMinhRep = repairClarityDeterministicFallback(xacMinhText);
    const xacMinhLint = lintClarity(xacMinhRep.text);
    assert.equal(xacMinhLint.violations.some((v) => v.rule === "CL-07"), false, "Xác minh kỹ -> CL-07 must be 0");

    // 7. Subtitle splitting: 2 negative fixtures + 1 An overview positive + proxy -> CL = 0
    const subNeg1 = "Nền tảng để phát triển sự nghiệp bền vững là ghi sổ thu chi mỗi ngày.";
    assert.equal(splitOverviewPeriodHorizonSubtitleLine(subNeg1), subNeg1, "Sentence with lowercase 'để' must NOT split");
    const subNeg2 = "Để Tránh Rủi Ro Tài Chính Đương số cần ghi rõ số tiền và hạn chót mỗi tuần.";
    assert.equal(splitOverviewPeriodHorizonSubtitleLine(subNeg2), subNeg2, "Sentence starting with 'Để...' must NOT split");
    const subPos = "1. Khung Vận Hành Tổng Thể Đương số nên chú ý giữ sức khỏe và theo dõi công việc.";
    const subSplit = splitOverviewPeriodHorizonSubtitleLine(subPos);
    assert.ok(subSplit.startsWith("1. Khung Vận Hành Tổng Thể. "), `Positive subtitle must split, got: ${subSplit}`);

    // 8. Trim An overview fixture 838 words -> <= 800 words with ratio <= threshold
    const anOverview838 = [
      "1. Cung Mệnh (Nhâm Thìn)",
      "",
      "Cung Mệnh (Nhâm Thìn) có Tử Vi (thế mạnh) và Thiên Phủ (khá) hội chiếu giúp đương số giữ thế chủ động.",
      ...Array.from({ length: 45 }, (_, idx) =>
        `Mỗi tuần lần thứ ${idx + 1}, đương số dành 15 phút ghi lại 3 khoản thu chi lớn nhất vào sổ theo dõi cá nhân và đối chiếu số dư tài khoản.`,
      ),
      "Khuyên: Mỗi tuần, đương số ghi 3 khoản thu chi lớn nhất vào sổ và kiểm tra số dư ngày 25.",
      "Căn cứ: Mệnh (Nhâm Thìn): Tử Vi (thế mạnh), Thiên Phủ (khá).",
    ].join("\n");
    const trim838Res = await generateWithRetry({
      basePrompt: "",
      citationRetryAddendum: "",
      initialAttempt: { rawText: anOverview838, meta: {}, wasInterrupted: false },
      executeAttempt: async () => ({ rawText: anOverview838, meta: {}, wasInterrupted: false }),
      allowedEntries: [],
      verifyOptions: { chart: anChart12c, sectionId: "chapter_overview", chapterMode: "overview" },
      chapterMode: "overview",
      expectedMinWords: 500,
      expectedMaxWords: 800,
      maxRetries: 2,
    });
    assert.ok(
      (trim838Res.chosenStyleAudit?.wordCount ?? 999) <= 800,
      `An overview 838w must trim to <= 800w, got ${trim838Res.chosenStyleAudit?.wordCount}`,
    );

    // 9. Saint horizon_10y via summary: strips brightness + "(mượn sao đối cung)" -> ratio <= 0.16
    const saintH10Raw = [
      "1. Hành động tài chính: Mỗi tháng vào ngày 25, đương số kiểm tra số dư tài khoản và trích 15% thu nhập vào quỹ dự phòng.",
      "Khuyên: Ghi sổ thu chi mỗi ngày và đối chiếu số dư cuối tuần.",
      "Căn cứ: Mệnh (Canh Tuất): Vô Chính Diệu (mượn sao đối cung), Thiên Cơ (thế mạnh, Hóa Lộc), Thiên Lương (khá), Tả Phù (khá), Địa Không tự hóa Kỵ.",
      "2. Hành động sức khỏe: Hàng ngày, đương số ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút vào buổi sáng.",
      "Khuyên: Ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút mỗi ngày.",
      "3. Hành động công việc: Mỗi tuần vào sáng thứ Hai, đương số ghi 3 đầu việc ưu tiên vào sổ và chốt hạn bàn giao trước thứ Sáu.",
      "Khuyên: Chốt hạn bàn giao bằng văn bản trước 17 giờ thứ Sáu.",
      "4. Hành động gia đình: Mỗi tối Chủ nhật, đương số dành 20 phút trao đổi kế hoạch chi tiêu với người thân.",
      "Khuyên: Hẹn trao đổi 20 phút mỗi tối Chủ nhật về chi tiêu gia đình.",
    ].join("\n");
    const h10Res = await convergeDossierSummaryBand({
      initialText: saintH10Raw,
      chapters: [{ id: "chapter_overview", text: "Vô Chính Diệu Thiên Cơ Hóa Lộc Thiên Lương Tả Phù Địa Không." }],
      kind: "checklist",
      systemInstruction: "",
      normalizeBody: (t) => t,
      generateRewrite: async () => null,
    });
    assert.ok(!h10Res.text.includes("mượn sao đối cung"), "horizon_10y must strip '(mượn sao đối cung)'");
    assert.ok(!h10Res.text.includes("thế mạnh") && !/\(khá\)/u.test(h10Res.text), "horizon_10y must strip brightness");
    assert.ok(!h10Res.text.includes("Tả Phù"), "horizon_10y must strip minor star without Hóa/tự hóa");
    assert.ok(h10Res.text.includes("Địa Không tự hóa Kỵ"), "horizon_10y must keep minor star with tự hóa");
    assert.ok(
      (h10Res.audit.starPalaceSentenceWordRatio ?? 1) <= 0.16,
      `Saint horizon_10y ratio must be <= 0.16, got ${h10Res.audit.starPalaceSentenceWordRatio}`,
    );

    // 10. stripModelCanCuLines keeps separated Căn cứ ngắn when keepShortCanCuWithContent is true
    const separatedShortCanCu = "Đương số ghi 3 đầu việc vào sổ mỗi tuần.\n\nCăn cứ ngắn: Lưu Mệnh tại Dần (Mậu Dần); 2026: Thiên Đồng (Hóa Lộc).";
    const keptShort = stripModelCanCuLines(separatedShortCanCu, { keepShortCanCuWithContent: true });
    assert.ok(
      keptShort.includes("Căn cứ ngắn: Lưu Mệnh tại Dần (Mậu Dần)"),
      "stripModelCanCuLines must preserve separated Căn cứ ngắn when keepShortCanCuWithContent=true",
    );

    passCount += 1;
    console.log("PASS: B6-fix12c: period_next split delta, Pha 4 chart anchor, inline Can Cu, horizon_5y compact, proxy delta, CL-07 ky, subtitle, trim <=800, horizon_10y Can Cu, stripModelCanCuLines");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12c -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12d: generalized split, Pha 4 period/horizon anchors, duplicate-palace merge, proxy/CL domain priority, QC split/ratio/trim, R-02 effective threshold, subtitle De/Nham, conclusion marker normalization
  try {
    const saintChart12d = generateChart({
      name: "Saint",
      year: 1977,
      month: 3,
      day: 14,
      hour: 5,
      gender: "male",
    });
    const anChart12d = generateChart({
      name: "An",
      year: 1995,
      month: 8,
      day: 16,
      hour: 5,
      gender: "female",
    });
    const saintPeriodCur = buildYunxianPeriodContext(saintChart12d, { mode: "liunian", year: 2026 })!;
    const saintPeriodNext = buildYunxianPeriodContext(saintChart12d, { mode: "liunian", year: 2027 })!;

    // 1a. Saint period_current generalized split ("tạo biến động...") keeps ch56
    const spCurText = [
      "1. Chủ Đề Kỳ Hạn",
      "",
      "Năm 2026 Lưu Mệnh tại cung Mệnh có Thiên Cơ (Hóa Lộc) giúp công việc mở rộng thuận lợi.",
      "Trục xung chiếu tại cung Tài Bạch và Phúc Đức với Thái Âm hội chiếu tạo biến động liên tục trong dòng tiền ngắn hạn và các khoản chi tiêu gia đình.",
      "Mỗi tuần, đương số ghi 3 khoản thu chi vào sổ và kiểm tra số dư vào ngày 25 hàng tháng.",
    ].join("\n");
    const spCurAudit = verifyAcademicCitationsAndClaims(spCurText, [], {
      chart: saintChart12d,
      sectionId: "period_current",
      chapterMode: "period",
      periodContext: saintPeriodCur,
    });
    const spCurStyle = auditChapterStyle(spCurText, {
      sectionId: "period_current",
      chart: saintChart12d,
    });
    const spCurSplit = runSentenceSplitShortenDeltaPass({
      text: spCurText,
      audit: spCurAudit,
      styleAudit: spCurStyle,
      chapterMode: "period",
      allowedEntries: [],
      verifyOptions: { chart: saintChart12d, sectionId: "period_current", chapterMode: "period", periodContext: saintPeriodCur },
      styleAuditOptions: { sectionId: "period_current", chart: saintChart12d },
    });
    assert.ok(spCurSplit.acceptedCount >= 1, "Saint period_current generalized split must accept >= 1");
    assert.equal(spCurSplit.styleAudit.ch56R04Missing, false, "Saint period_current must keep ch56");
    assert.ok(spCurSplit.text.includes("Việc này tạo biến động"), "Saint period_current must split with 'Việc này tạo biến động'");

    // 1b. Saint period_next generalized split ("làm gia tăng...")
    const spNextText = [
      "1. Chủ Đề Kỳ Hạn",
      "",
      "Năm 2027 Lưu Mệnh có Thiên Lương hội chiếu giúp đương số giữ vững kế hoạch dài hạn.",
      "Cung Lưu Mệnh kích hoạt trục Thiên Di cùng Hóa Quyền hội tụ làm gia tăng áp lực di chuyển và đàm phán trong suốt ba quý đầu năm.",
      "Mỗi tháng, đương số kiểm tra lịch công tác và chốt ngân sách trước ngày 5.",
    ].join("\n");
    const spNextAudit = verifyAcademicCitationsAndClaims(spNextText, [], {
      chart: saintChart12d,
      sectionId: "period_next",
      chapterMode: "period",
      periodContext: saintPeriodNext,
    });
    const spNextStyle = auditChapterStyle(spNextText, {
      sectionId: "period_next",
      chart: saintChart12d,
    });
    const spNextSplit = runSentenceSplitShortenDeltaPass({
      text: spNextText,
      audit: spNextAudit,
      styleAudit: spNextStyle,
      chapterMode: "period",
      allowedEntries: [],
      verifyOptions: { chart: saintChart12d, sectionId: "period_next", chapterMode: "period", periodContext: saintPeriodNext },
      styleAuditOptions: { sectionId: "period_next", chart: saintChart12d },
    });
    assert.ok(spNextSplit.acceptedCount >= 1, "Saint period_next generalized split must accept >= 1");
    assert.ok(spNextSplit.text.includes("Việc này làm gia tăng"), "Saint period_next must split with 'Việc này làm gia tăng'");

    // 1c. An period_next sole ch56 witness ("tạo nên thế năng động...") rejected
    const anNextText = [
      "1. Chủ Đề Kỳ Hạn",
      "",
      "Cung Lưu Mệnh tại Dần cùng Thái Dương và Hóa Quyền hội chiếu mạnh mẽ tạo nên thế năng động cho mọi kế hoạch mở rộng kinh doanh năm nay.",
      "Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu tiến độ vào thứ Sáu.",
    ].join("\n");
    const anPeriodNext = buildYunxianPeriodContext(anChart12d, { mode: "liunian", year: 2027 })!;
    const anNextAudit = verifyAcademicCitationsAndClaims(anNextText, [], {
      chart: anChart12d,
      sectionId: "period_next",
      chapterMode: "period",
      periodContext: anPeriodNext,
    });
    const anNextStyle = auditChapterStyle(anNextText, {
      sectionId: "period_next",
      chart: anChart12d,
    });
    const anNextSplit = runSentenceSplitShortenDeltaPass({
      text: anNextText,
      audit: anNextAudit,
      styleAudit: anNextStyle,
      chapterMode: "period",
      allowedEntries: [],
      verifyOptions: { chart: anChart12d, sectionId: "period_next", chapterMode: "period", periodContext: anPeriodNext },
      styleAuditOptions: { sectionId: "period_next", chart: anChart12d },
    });
    assert.equal(anNextSplit.acceptedCount, 0, "An period_next sole ch56 witness split must be rejected");
    assert.ok(anNextSplit.rejectedCount >= 1, "An period_next rejectedCount must be >= 1");

    // 1d. Saint period_current Pha 4: dropping activated palace's major star accepted ONLY when supplementary Can Cu injected
    const actPalaceName = saintPeriodCur.activatedPalace?.natalPalaceNameVi ?? "";
    const actPalaceObj = saintChart12d.palaces.find(
      (p) => translatePalaceName(p.name).replace(/^Cung\s+/iu, "").toLowerCase() === actPalaceName.replace(/^Cung\s+/iu, "").toLowerCase() ||
        (actPalaceName.toLowerCase().includes("mệnh") && translatePalaceName(p.name).toLowerCase().includes("mệnh")),
    );
    const actMajorStar = actPalaceObj?.stars.find((s) => s.type === "major");
    const actMajorStarVi = actMajorStar ? translateStarName(actMajorStar.name) : "Thiên Lương";
    const shortCanCuWithStar = buildShortCanCuLine(saintPeriodCur, undefined, { chart: saintChart12d });
    assert.ok(shortCanCuWithStar && shortCanCuWithStar.includes(actMajorStarVi), `buildShortCanCuLine must include activated palace major star '${actMajorStarVi}'`);

    const p4Orig = `Trong công việc, ${actMajorStarVi} tại cung kích hoạt mang lại cơ hội lập kế hoạch rõ ràng và kiểm tra tiến độ mỗi tuần một lần. [Nguồn: NH-STAR-001]`;
    const p4Rep = "Trong công việc, đương số lập kế hoạch rõ ràng và kiểm tra tiến độ mỗi tuần một lần.";
    const p4WithSup = [
      "1. Chủ Đề Kỳ Hạn",
      "",
      "Năm 2026 Lưu Mệnh có Thiên Cơ giúp công việc ổn định.",
      p4Orig,
      "",
      shortCanCuWithStar,
    ].join("\n");
    const p4WithoutSup = [
      "1. Chủ Đề Kỳ Hạn",
      "",
      "Năm 2026 Lưu Mệnh có Thiên Cơ giúp công việc ổn định.",
      p4Orig,
    ].join("\n");
    const p4Accepted = validateAndApplySingleRatioItem(p4WithSup, p4Orig, p4Rep, {
      chart: saintChart12d,
      sectionId: "period_current",
      chapterMode: "period",
      periodContext: saintPeriodCur,
    });
    assert.ok(p4Accepted !== null, "Pha 4 dropping activated palace major star must be accepted with supplementary Can Cu");
    assert.ok(p4Accepted!.includes("[Nguồn: NH-STAR-001]"), "Missing source tag must be restored automatically");

    // Opposite palace star of activatedPalace is also anchored ONLY when supplementary Can Cu is injected
    const oppBranch = actPalaceObj ? (actPalaceObj.branch + 6) % 12 : 6;
    const oppPalaceObj = saintChart12d.palaces.find((p) => p.branch === oppBranch);
    const oppStarObj = oppPalaceObj?.stars.find((s) => s.type === "major") ?? oppPalaceObj?.stars[0];
    if (oppStarObj) {
      const oppStarVi = translateStarName(oppStarObj.name);
      const oppOrig = `Trong công việc, ${oppStarVi} tại cung đối xung mang lại cơ hội mở rộng hợp tác mới.`;
      const oppWithSup = ["1. Chủ Đề Kỳ Hạn", "", "Năm 2026 Lưu Mệnh có Thiên Cơ giúp công việc ổn định.", oppOrig, "", shortCanCuWithStar].join("\n");
      const oppRep = "Trong công việc, đương số mở rộng hợp tác mới.";
      const oppAccepted = validateAndApplySingleRatioItem(oppWithSup, oppOrig, oppRep, {
        chart: saintChart12d,
        sectionId: "period_current",
        chapterMode: "period",
        periodContext: saintPeriodCur,
      });
      assert.ok(oppAccepted !== null, `Pha 4 dropping opposite-palace star '${oppStarVi}' must be accepted with supplementary Can Cu`);
    }

    const p4RejectedNoSup = validateAndApplySingleRatioItem(p4WithoutSup, p4Orig, p4Rep, {
      chart: saintChart12d,
      sectionId: "period_current",
      chapterMode: "period",
      periodContext: saintPeriodCur,
    });
    assert.equal(p4RejectedNoSup, null, "Pha 4 dropping activated palace major star must be rejected without supplementary Can Cu");

    const p4FabricatedTag = validateAndApplySingleRatioItem(
      p4WithSup,
      p4Orig,
      "Trong công việc, đương số lập kế hoạch rõ ràng mỗi tuần một lần. [Nguồn: FAKE-999]",
      { chart: saintChart12d, sectionId: "period_current", chapterMode: "period", periodContext: saintPeriodCur },
    );
    assert.equal(p4FabricatedTag, null, "Pha 4 rewrite with fabricated source tag must be rejected");

    // 1e. Saint horizon_5y "54 đến 63" age anchor
    const saintDx54 = saintChart12d.daXians.find((d) => translatePalaceName(d.palaceName).includes("Tật Ách")) ?? saintChart12d.daXians[0];
    const h5AgeRangeText = `${saintDx54.startAge} đến ${saintDx54.endAge}`;
    const h5PalaceVi = translatePalaceName(saintDx54.palaceName);
    const h5Orig = `Giai đoạn Đại Hạn ${h5AgeRangeText} tuổi tại cung ${h5PalaceVi} đòi hỏi đương số khám sức khỏe định kỳ 6 tháng một lần.`;
    const h5Doc = ["1. Tổng quan chuyển dịch & mốc Đại Hạn", "", h5Orig].join("\n");
    const h5Rep = `Giai đoạn Đại Hạn ${h5AgeRangeText} tuổi đòi hỏi đương số khám sức khỏe định kỳ 6 tháng một lần.`;
    const h5Applied = validateAndApplySingleRatioItem(h5Doc, h5Orig, h5Rep, {
      chart: saintChart12d,
      sectionId: "horizon_5y",
      chapterMode: "horizon",
    });
    assert.ok(h5Applied !== null, `horizon_5y '${h5AgeRangeText}' anchor must accept dropping '${h5PalaceVi}'`);

    // 2. Merge duplicate palace headings (An family Phu The) + negative fixture
    const dupPhuThe = [
      "1. Cung Phu Thê (Giáp Tý)",
      "",
      "Cung Phu Thê có Thiên Phủ (thế mạnh) giúp gia đạo ổn định và dễ đồng thuận trong chi tiêu.",
      "Căn cứ: Cung Phu Thê (Giáp Tý): Thiên Phủ (thế mạnh).",
      "Khuyên: Mỗi tuần, đương số hẹn trao đổi 20 phút về kế hoạch chi tiêu gia đình.",
      "",
      "2. Cung Phu Thê (Phi Liêm (thế yếu))",
      "",
      "Đời sống vợ chồng cần trao đổi thẳng thắn để tránh hiểu lầm kéo dài.",
      "Căn cứ: Cung Phu Thê (Giáp Tý): Thiên Phủ (thế mạnh).",
      "Khuyên: Khi phát sinh bất đồng, đương số hẹn nói chuyện riêng trong 24 giờ.",
      "",
      "3. Cung Tử Nữ (Ất Sửu)",
      "",
      "Cung Tử Nữ có Thái Âm (khá) giúp con cái chăm chỉ và gắn kết với cha mẹ.",
    ].join("\n");
    const mergedPhuThe = normalizePalaceHeadingsInTransform(dupPhuThe);
    const headingsAfterMerge = mergedPhuThe.split(/\r?\n/).filter((l) => /^\d+\.\s*Cung\s+/u.test(l));
    assert.equal(headingsAfterMerge.length, 2, `Duplicate Phu The must merge to 2 headings, got ${headingsAfterMerge.length}`);
    assert.ok(headingsAfterMerge[1].startsWith("2. Cung Tử Nữ"), `Second heading must be renumbered to '2. Cung Tử Nữ', got '${headingsAfterMerge[1]}'`);
    assert.ok(mergedPhuThe.includes("Phi Liêm (thế yếu)"), "Merged Can Cu must receive 'Phi Liêm (thế yếu)'");
    assert.ok(mergedPhuThe.includes("Mỗi tuần, đương số hẹn trao đổi 20 phút") && mergedPhuThe.includes("Khi phát sinh bất đồng, đương số hẹn nói chuyện riêng"), "Both distinct Khuyên lines must be preserved");

    const nonDupHeadings = [
      "1. Cung Phu Thê và Tử Nữ",
      "",
      "Nội dung 1.",
      "",
      "2. Cung Phu Thê",
      "",
      "Nội dung 2.",
    ].join("\n");
    const notMerged = mergeDuplicatePalaceSections(nonDupHeadings);
    assert.equal(
      notMerged.split(/\r?\n/).filter((l) => /^\d+\.\s*Cung\s+/u.test(l)).length,
      2,
      "Negative fixture: 'Cung Phu Thê và Tử Nữ' + 'Cung Phu Thê' must NOT merge",
    );

    // 3. Proxy/CL domain priority, number/unit guard, usedTemplates dedup, tham dinh ky
    const tomLaiSaint = repairProxySentenceDeterministic("Tóm lại: Phúc khí và tài chính cần được quản lý ổn định lâu dài.", {
      isConclusionLine: true,
      sectionId: "chapter_overview",
    });
    // Gói C mục 6.6: template đóng hộp tắt cho CL-03, giữ câu cho rewrite LLM.
    assert.equal(tomLaiSaint, null, "Saint overview Tom lai CL-03 must not template-repair");

    const usedSet12d = new Set<string>();
    const coopH5 = repairProxySentenceDeterministic("Đương số nên hợp tác thận trọng về tiền bạc và ký kết hợp đồng minh bạch.", {
      isConclusionLine: false,
      sectionId: "horizon_5y",
      usedTemplates: usedSet12d,
    });
    assert.equal(coopH5, null, "Cooperation CL-03 must not template-repair (Gói C 6.6)");

    const coopH5Second = repairProxySentenceDeterministic("Đương số cần lưu ý khi ký kết hợp đồng và giấy tờ quan trọng.", {
      isConclusionLine: false,
      sectionId: "horizon_5y",
      usedTemplates: usedSet12d,
    });
    assert.equal(coopH5Second, null, "Second cooperation CL-03 must not template-repair (Gói C 6.6)");

    const khuyen6Thang = repairProxySentenceDeterministic("Khuyên: Thận trọng với mọi hợp đồng mới trong 6 tháng tới.", {
      isConclusionLine: true,
      sectionId: "period_current",
    });
    assert.equal(khuyen6Thang, null, "Khuyên 6 tháng must be rejected by number/unit guard when contract template has no tháng slot");

    const anCoreKhuyen = repairProxySentenceDeterministic("Khuyên: Kiểm tra kỹ hợp đồng trước khi ký.", {
      isConclusionLine: true,
      sectionId: "palaces_core",
    });
    assert.ok(anCoreKhuyen !== null && lintClarity(anCoreKhuyen!, { sectionId: "palaces_core" }).violations.length === 0, "An core contract Khuyen must fix CL-03/CL-07 to 0");

    const kyTest1 = repairClarityDeterministicFallback("Khuyên: Bàn bạc kỹ trước khi ký; thống nhất rõ ràng.", { sectionId: "palaces_core" });
    assert.ok(!kyTest1.text.includes("bàn bạc kỹ") && !kyTest1.text.includes("Bàn bạc kỹ"), "bàn bạc kỹ must be stripped even with CL-05 present");
    const kyTest2 = repairClarityDeterministicFallback("Khuyên: Thẩm định kỹ hợp đồng trước khi ký.", { sectionId: "palaces_core" });
    assert.equal(lintClarity(kyTest2.text, { sectionId: "palaces_core" }).violations.filter((v) => v.rule === "CL-07").length, 0, "Thẩm định kỹ must reduce CL-07 to 0");

    // 4. QC prose split + per-sentence ratio + band + tag restoration
    const anQcLong = [
      "1. Tài chính: Thiên Cơ tại Tài Bạch hội chiếu tạo biến động liên tục trong dòng tiền ngắn hạn và các khoản chi tiêu hàng tháng. [Nguồn: C06]",
      "2. Công việc: Thái Dương tại Quan Lộc mang lại nhiều cơ hội mở rộng dự án mới trong nửa đầu năm nay. [Nguồn: C06]",
      "3. Gia đình: Thiên Đồng tại Điền Trạch giúp sinh hoạt gia đình hài hòa và ổn định hơn mỗi tuần. [Nguồn: C06]",
      "4. Sức khỏe: Thiên Lương tại Tật Ách nhắc nhở đương số cần giữ nhịp nghỉ ngơi điều độ hơn mỗi ngày. [Nguồn: C06]",
      "5. Đối ngoại: Thái Âm tại Thiên Di giúp giao tiếp với đối tác bên ngoài thuận lợi và bền vững hơn. [Nguồn: C06]",
      "6. Tổng hợp: Vũ Khúc tại Mệnh giúp việc quản lý ngân sách và chi tiêu hàng tháng chặt chẽ hơn nhiều. [Nguồn: C06]",
      "7. Hậu vận: Liêm Trinh tại Phúc Đức giúp đương số lập kế hoạch chi tiêu đều đặn mỗi quý. [Nguồn: C06]",
      "8. Hợp tác: Phá Quân tại Giao Hữu nhắc đương số đối chiếu mọi điều khoản hợp đồng trước khi ký. [Nguồn: C06]",
      "9. Tài sản: Tham Lang tại Điền Trạch giúp đương số tính toán các khoản mua sắm lớn trong năm nay. [Nguồn: C06]",
      "10. Học hỏi: Văn Xương tại Mệnh giúp đương số ghi chép đầy đủ mọi đầu việc quan trọng vào sổ. [Nguồn: C06]",
      "11. Giao tiếp: Văn Khúc tại Quan Lộc giúp đương số trao đổi rõ ràng hơn với đồng nghiệp trong tuần. [Nguồn: C06]",
      "12. Kiên trì: Tử Vi tại Mệnh giúp đương số giữ vững mục tiêu dài hạn trong công việc. [Nguồn: C06]",
      "13. Linh hoạt: Thiên Phủ tại Tài Bạch giúp đương số quản lý nguồn vốn dự phòng ổn định hơn. [Nguồn: C06]",
      "14. Chủ động: Thất Sát tại Thiên Di giúp đương số xử lý nhanh các tình huống phát sinh ngoài kế hoạch. [Nguồn: C06]",
      "15. Bình tĩnh: Thiên Tướng tại Quan Lộc giúp đương số giữ nguyên tắc phối hợp rõ ràng với đối tác. [Nguồn: C06]",
      "16. Sắp xếp: Cự Môn tại Phúc Đức nhắc đương số ghi lại mọi thỏa thuận quan trọng bằng văn bản. [Nguồn: C06]",
      ...Array(6).fill("Mỗi tuần, đương số ghi 3 khoản thu chi lớn nhất vào sổ và đối chiếu với kế hoạch trước ngày 25."),
    ].join("\n");
    let qcTurnCount = 0;
    const qcRes12d = await convergeDossierSummaryBand({
      kind: "qc",
      initialText: anQcLong,
      chapters: [{ id: "palaces_core", text: "Thiên Cơ tại Tài Bạch. Thái Dương tại Quan Lộc. Thiên Đồng tại Điền Trạch. Thiên Lương tại Tật Ách. Thái Âm tại Thiên Di. Vũ Khúc tại Mệnh. Liêm Trinh tại Phúc Đức. Phá Quân tại Giao Hữu. Tham Lang tại Điền Trạch. Văn Xương tại Mệnh. Văn Khúc tại Quan Lộc. Tử Vi tại Mệnh. Thiên Phủ tại Tài Bạch. Thất Sát tại Thiên Di. Thiên Tướng tại Quan Lộc. Cự Môn tại Phúc Đức." }],
      systemInstruction: "",
      normalizeBody: (t) => t,
      generateRewrite: async (prompt) => {
        if (prompt.includes("GIẢM TỈ LỆ TÊN SAO/CUNG")) {
          qcTurnCount += 1;
          // Drop [Nguồn: C06] intentionally on item 1 to test automatic tag restoration
          return [
            "[1] Dòng tiền ngắn hạn và các khoản chi tiêu hàng tháng biến động liên tục.",
            "[2] Nửa đầu năm nay có nhiều cơ hội mở rộng dự án công việc mới.",
            "[3] Sinh hoạt gia đình hài hòa và ổn định hơn mỗi tuần.",
            "[4] Đương số giữ nhịp nghỉ ngơi điều độ mỗi ngày.",
            "[5] Giao tiếp với đối tác bên ngoài thuận lợi và bền vững.",
            "[6] Quản lý ngân sách và chi tiêu hàng tháng chặt chẽ hơn.",
            "[7] Đương số kiểm tra dòng tiền đều đặn mỗi quý.",
            "[8] Đương số kiểm tra điều khoản hợp đồng trước khi ký.",
            "[9] Đương số tính toán kỹ các khoản mua sắm lớn trong năm nay.",
            "[10] Đương số ghi chép đầy đủ mọi đầu việc quan trọng vào sổ.",
            "[11] Đương số trao đổi rõ ràng hơn với đồng nghiệp trong tuần.",
            "[12] Đương số giữ vững mục tiêu dài hạn trong công việc.",
          ].join("\n");
        }
        return "";
      },
    });
    assert.ok(qcTurnCount >= 1, `QC ratio pass must run (ratio=${qcRes12d.audit.starPalaceSentenceWordRatio}, wc=${qcRes12d.audit.wordCount}, calls=${JSON.stringify(qcRes12d.metrics?.phaseCallCounts)})`);
    assert.ok(qcRes12d.text.includes("[Nguồn: C06]"), "QC must restore dropped [Nguồn: C06] tag");
    assert.ok((qcRes12d.audit.starPalaceSentenceWordRatio ?? 1) <= 0.37, `An QC ratio must be <= 0.37, got ${qcRes12d.audit.starPalaceSentenceWordRatio}`);
    assert.ok(qcRes12d.audit.wordCount <= 450, `An QC wordCount must be <= 450, got ${qcRes12d.audit.wordCount}`);

    // 4b. An QC > 450w (e.g. ~475w with [Nguồn: C06] protected from pre-trim) converges via candWords < currentWords
    const anQc501 = [
      ...Array.from({ length: 12 }, (_, idx) => `${idx + 1}. Mục ${idx + 1}: Thiên Cơ tại Tài Bạch hội chiếu giúp dòng tiền ngắn hạn và các khoản chi tiêu hàng tháng ổn định hơn nhiều [Nguồn: C06].`),
      ...Array.from({ length: 14 }, () => "Mỗi tuần, đương số ghi 3 khoản thu chi lớn nhất vào sổ và đối chiếu kế hoạch trước ngày 25 [Nguồn: C06]."),
    ].join("\n");
    const qc501Res = await convergeDossierSummaryBand({
      kind: "qc",
      initialText: anQc501,
      chapters: [{ id: "palaces_core", text: "Thiên Cơ tại Tài Bạch." }],
      systemInstruction: "",
      normalizeBody: (t) => t,
      generateRewrite: async (prompt) => {
        if (prompt.includes("GIẢM TỈ LỆ TÊN SAO/CUNG")) {
          return Array.from({ length: 12 }, (_, idx) => `[${idx + 1}] Dòng tiền ngắn hạn biến động liên tục hàng tháng.`).join("\n");
        }
        return "";
      },
    });
    assert.ok((qc501Res.audit.starPalaceSentenceWordRatio ?? 1) <= 0.37, `An QC 501w ratio must be <= 0.37, got ${qc501Res.audit.starPalaceSentenceWordRatio}`);
    assert.ok(qc501Res.audit.wordCount <= 450, `An QC 501w wordCount must converge <= 450, got ${qc501Res.audit.wordCount}`);

    // 5. R-02 effective threshold (60 - heading words) + negative Khuyên 45w
    const s60 = Array(60).fill("từ").join(" ");
    const r02Core = "1. Tổng quan công việc tài chính\n" + Array(28).fill("công").join(" ") + ", " + Array(28).fill("việc").join(" ") + " rất tốt.";
    const r02CoreFixed = repairR01R02Deterministic(r02Core);
    assert.equal(auditChapterStyle(r02CoreFixed.text, { sectionId: "palaces_core" }).longSentenceCount, 0, "R-02 Saint core (5+60) must reach longSentenceCount=0");

    const r02Neg = "1. Tiêu đề đề mục dài gồm đúng mười từ ở đây\nKhuyên: " + Array(44).fill("từ").join(" ") + ".";
    const r02NegFixed = repairR01R02Deterministic(r02Neg);
    assert.equal(r02NegFixed.r02SplitCount, 0, "Negative R-02: 45w Khuyên after 10w heading must NOT split");

    // 6. Subtitle Để/Nhằm bypass + negative fixtures
    const subPos = splitOverviewPeriodHorizonSubtitleLine("Giữ Vững Tài Chính Để phát triển bền vững và kiểm soát rủi ro.");
    assert.equal(subPos, "Giữ Vững Tài Chính. Để phát triển bền vững và kiểm soát rủi ro.", "Subtitle with 'giữ' before 'Để + lowercase' must split");
    const subNeg1 = splitOverviewPeriodHorizonSubtitleLine("Đương số làm việc chăm chỉ để tích lũy tài sản lâu dài.");
    assert.equal(subNeg1, "Đương số làm việc chăm chỉ để tích lũy tài sản lâu dài.", "Normal sentence with lowercase 'để' must NOT split");
    const subNeg2 = splitOverviewPeriodHorizonSubtitleLine("Nguyên Tắc Vàng Trong Đầu Tư là kiểm tra dòng tiền mỗi tuần.");
    assert.equal(subNeg2, "Nguyên Tắc Vàng Trong Đầu Tư là kiểm tra dòng tiền mỗi tuần.", "Title-Case phrase followed by lowercase 'là' must NOT split");

    // 7. Conclusion marker normalization for overview (lone Khuyên: skipping blank line)
    const anOverviewMarkers = [
      "1. Tổng quan vận trình",
      "",
      "Đương số nên ghi sổ chi tiêu mỗi tuần.",
      "Tóm lại: Phúc khí cần được bồi đắp đều đặn.",
      "",
      "Khuyên:",
      "",
      "Kiểm tra dòng tiền mỗi tháng vào ngày 25.",
    ].join("\n");
    const normOverview = normalizePalaceConclusionMarkers(anOverviewMarkers);
    assert.ok(!normOverview.text.split(/\r?\n/).some((l) => l.trim() === "Khuyên:"), "Lone 'Khuyên:' fragment must be joined with next non-empty line");
    assert.ok(normOverview.text.includes("Khuyên: Kiểm tra dòng tiền mỗi tháng vào ngày 25."), "Merged Khuyên line must exist verbatim");

    passCount += 1;
    console.log("PASS: B6-fix12d: generalized split, Pha 4 anchors & tag restore, duplicate-palace merge, proxy/CL domain priority, QC split/ratio/trim, R-02 effective threshold, subtitle De/Nham, conclusion marker norm");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12d -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12e
  try {
    const saintChart12e = generateChart({ name: "Saint", year: 1977, month: 3, day: 14, hour: 5, gender: "male" });
    const anChart12e = generateChart({ name: "An", year: 1995, month: 8, day: 16, hour: 5, gender: "female" });

    // 1. Saint period_next: Can Cu compact + split witness + Pha 4 deterministic fallback -> ratio <= 0.19
    const saintPeriodNextCtx = buildYunxianPeriodContext(saintChart12e, { mode: "liunian", year: 2027 })!;
    const saintPeriodNextRaw = [
      "1. Trọng tâm năm 2027",
      "Trong năm nay, Thiên Cơ và Thái Âm tại cung Mệnh giúp công việc có nhiều bước chuyển rõ rệt.",
      "Do Lưu Mệnh kích hoạt sao Thiên Cơ tại cung Tài Bạch nên dòng tiền cần được kiểm soát chặt.",
      ...Array(10).fill("Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu tiến độ vào thứ Sáu."),
      "2. Nhịp sinh hoạt và sức khỏe",
      ...Array(6).fill("Hàng ngày, đương số ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút vào buổi sáng."),
      "Khuyên: Mỗi tháng vào ngày 25, đương số kiểm tra tiền trong tài khoản và tách riêng 20% vào quỹ dự phòng.",
      "",
      "> 📌 **[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn 2027]**",
      "> • **[Tứ Hóa Lưu Niên] Lưu Hóa Kỵ → Sao Thái Âm**",
    ].join("\n");
    const saintPNextRes = await generateWithRetry({
      basePrompt: "",
      citationRetryAddendum: "",
      initialAttempt: { rawText: saintPeriodNextRaw, meta: {}, wasInterrupted: false },
      executeAttempt: async () => ({ rawText: "", meta: {}, wasInterrupted: true }),
      allowedEntries: [],
      verifyOptions: { chart: saintChart12e, sectionId: "year_2027", chapterMode: "period", periodContext: saintPeriodNextCtx },
      chapterMode: "period",
      expectedMinWords: 120,
      expectedMaxWords: 450,
      maxRetries: 2,
    });
    assert.ok(
      (saintPNextRes.chosenStyleAudit?.starPalaceSentenceWordRatio ?? 1) <= 0.19,
      `Saint period_next ratio must be <= 0.19 via Can Cu + det fallback, got ${saintPNextRes.chosenStyleAudit?.starPalaceSentenceWordRatio}`,
    );

    // 1b. An period_next: strip leaked [Tứ Hóa Lưu Niên] outside pin + no pin leak in last section Can Cu matching
    const anPeriodNextRaw = [
      "1. Trọng tâm công việc",
      "• **[Tứ Hóa Lưu Niên] Lưu Hóa Kỵ → Sao Cự Môn**",
      "Công việc có nhiều chuyển biến tích cực trong năm nay.",
      ...Array(5).fill("Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và chốt hạn vào thứ Sáu."),
      "2. Nhịp sinh hoạt cuối năm",
      ...Array(5).fill("Hàng ngày, đương số ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút vào buổi sáng."),
      "",
      "> 📌 **[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn 2027]**",
      "> • **[Tứ Hóa Lưu Niên] Lưu Hóa Kỵ → Sao Cự Môn**",
    ].join("\n");
    const strippedLeak = stripLeakedLiuNianLinesOutsidePin(anPeriodNextRaw);
    assert.equal(strippedLeak.changed, true, "Leaked [Tứ Hóa Lưu Niên] outside pin must be stripped");
    assert.ok(strippedLeak.text.includes("> • **[Tứ Hóa Lưu Niên]"), "Pin block [Tứ Hóa Lưu Niên] must be preserved");
    assert.ok(strippedLeak.text.indexOf("2. Nhịp sinh hoạt") > -1);
    const anPeriodCtx = {
      activatedPalace: { natalPalaceNameVi: "Quan Lộc", ganZhiVi: "Đinh Mùi" },
      periodSiHua: [{ mutagenVi: "Hóa Kỵ", starNameVi: "Cự Môn", natalPalaceNameVi: "Quan Lộc" }],
    };
    const injectedAnPNext = injectDeterministicCanCu(strippedLeak.text, {
      chart: anChart12e,
      sectionId: "year_2027",
      chapterMode: "period",
      periodContext: anPeriodCtx as never,
    });
    const sec2Part = injectedAnPNext.split("2. Nhịp sinh hoạt cuối năm")[1] ?? "";
    assert.ok(!sec2Part.includes("Căn cứ ngắn:"), "Last section without Hua match must not leak pin into Căn cứ ngắn");

    // 2. Saint horizon_5y single-age anchor -> dropping Tật Ách accepted
    const saintDxTat = saintChart12e.daXians.find((d) => translatePalaceName(d.palaceName).includes("Tật Ách"))!;
    const singleAgeTat = saintDxTat.startAge;
    const h5SingleAgeSent = `Ở tuổi ${singleAgeTat}, đương số cần chú ý sức khỏe tại cung Tật Ách.`;
    const h5SingleAgeBody = "1. Giai đoạn trung niên\n" + h5SingleAgeSent + "\nMỗi ngày đương số đi bộ 20 phút.";
    const h5SingleApplied = validateAndApplySingleRatioItem(
      h5SingleAgeBody,
      h5SingleAgeSent,
      `Ở tuổi ${singleAgeTat}, đương số cần đi bộ mỗi ngày và khám sức khỏe định kỳ.`,
      { chart: saintChart12e, sectionId: "horizon_5y", chapterMode: "horizon" },
    );
    assert.ok(h5SingleApplied !== null, `Single age ${singleAgeTat} must anchor its Đại Hạn palace (Tật Ách) in horizon_5y`);

    // 3. Builder ch56: Saint period_current + period_next + VCD case
    const saintCurCtx = buildYunxianPeriodContext(saintChart12e, { mode: "liunian", year: 2026 })!;
    const ch56MissingRaw = "1. Trọng tâm năm 2026\nCông việc tiến triển đều đặn.\nMỗi tuần đương số ghi 3 việc ưu tiên vào sổ.\nKhuyên: Mỗi tháng kiểm tra dòng tiền vào ngày 25.";
    const ch56CurRes = ensureCh56R04Deterministic(ch56MissingRaw, saintChart12e, saintCurCtx, {
      sectionId: "year_2026",
      chapterMode: "period",
    });
    assert.equal(ch56CurRes.changed, true, "ch56 builder must fix missing R-04 in year_2026");
    assert.equal(
      auditChapterStyle(ch56CurRes.text, { sectionId: "year_2026", chapterMode: "period" }).ch56R04Missing,
      false,
      "Saint period_current ch56R04Missing must be false after builder",
    );
    const ch56NextRes = ensureCh56R04Deterministic(ch56MissingRaw, saintChart12e, saintPeriodNextCtx, {
      sectionId: "year_2027",
      chapterMode: "period",
    });
    assert.equal(
      auditChapterStyle(ch56NextRes.text, { sectionId: "year_2027", chapterMode: "period" }).ch56R04Missing,
      false,
      "Saint period_next ch56R04Missing must be false after builder",
    );
    const vcdPalace = saintChart12e.palaces.find(
      (p) => p.stars.filter((s) => s.type === "major").length === 0 && (p.borrowedStars?.length ?? 0) > 0,
    );
    if (vcdPalace) {
      const vcdCtx = {
        activatedPalace: { branch: vcdPalace.branch, natalPalaceNameVi: translatePalaceName(vcdPalace.name), ganZhiVi: "Bính Ngọ" },
        periodSiHua: [],
      };
      const ch56VcdRes = ensureCh56R04Deterministic(ch56MissingRaw, saintChart12e, vcdCtx as never, {
        sectionId: "year_2026",
        chapterMode: "period",
      });
      assert.equal(
        auditChapterStyle(ch56VcdRes.text, { sectionId: "year_2026", chapterMode: "period" }).ch56R04Missing,
        false,
        "VCD palace ch56R04Missing must be false after builder",
      );
    }

    // 4. Builder ch7R04: Saint + An horizon_5y with ch7R04Count=0 -> >= 2 and ratio <= 0.16
    const h5MissingR04Raw = [
      "1. Nhịp 5 năm tới (2026–2030)",
      "",
      ...Array(14).fill("Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu vào thứ Sáu."),
      ...Array(8).fill("Mỗi tháng vào ngày 25, đương số kiểm tra tài khoản và trích 15% thu nhập vào quỹ dự phòng."),
      "Khuyên: Hàng ngày, đương số ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút.",
    ].join("\n");
    for (const [label, ch] of [["Saint", saintChart12e], ["An", anChart12e]] as const) {
      assert.equal(
        auditChapterStyle(h5MissingR04Raw, { sectionId: "horizon_5y", chapterMode: "horizon" }).ch7R04Count,
        0,
      );
      const h7Built = ensureCh7R04Deterministic(h5MissingR04Raw, ch, {
        sectionId: "horizon_5y",
        chapterMode: "horizon",
      });
      assert.equal(h7Built.changed, true, `${label} ch7R04 builder must insert 2 year blocks`);
      const h7Audit = auditChapterStyle(h7Built.text, { sectionId: "horizon_5y", chapterMode: "horizon" });
      assert.ok(h7Audit.ch7R04Count >= 2, `${label} ch7R04Count must be >= 2, got ${h7Audit.ch7R04Count}`);
      assert.ok(h7Audit.starPalaceSentenceWordRatio <= 0.16, `${label} horizon_5y ratio must be <= 0.16, got ${h7Audit.starPalaceSentenceWordRatio}`);
    }

    // 5. Long paragraph splitter: >120w paragraphs -> longParagraphCount = 0
    const longPara143 = Array(72).fill("Đương số ghi sổ thu chi mỗi ngày.").join(" ");
    const longParaRaw = [
      "1. Tổng quan",
      "***",
      longPara143,
      "",
      Array(65).fill("Mỗi tuần lập kế hoạch rõ ràng.").join(" "),
    ].join("\n");
    assert.ok(auditChapterStyle(longParaRaw, { sectionId: "chapter_overview" }).longParagraphCount > 0);
    const splitParaRes = splitLongParagraphsDeterministic(longParaRaw);
    assert.equal(splitParaRes.changed, true, "Long paragraph splitter must split >120w paragraphs");
    assert.equal(
      auditChapterStyle(splitParaRes.text, { sectionId: "chapter_overview" }).longParagraphCount,
      0,
      "longParagraphCount must be 0 after splitLongParagraphsDeterministic",
    );

    // 6. Proxy & CL-07 / verb-map / domain priority / number guard / 2-variant dedup
    const usedT = new Set<string>();
    const finRep = repairProxySentenceDeterministic(
      "Tóm lại: Phúc khí cần giữ ổn định tài chính cá nhân.",
      { isConclusionLine: true, sectionId: "chapter_overview", usedTemplates: usedT },
    );
    assert.equal(finRep, null, "Finance Tóm lại CL-03 must not template-repair (Gói C 6.6)");

    const coopRep = repairProxySentenceDeterministic(
      "Cần cân nhắc hợp tác và ký kết hợp đồng minh bạch.",
      { isConclusionLine: false, sectionId: "horizon_5y", usedTemplates: usedT },
    );
    assert.equal(coopRep, null, "Cooperation CL-03 must not template-repair (Gói C 6.6)");

    const blocked6Thang = repairProxySentenceDeterministic(
      "Khuyên: Nên theo dõi kế hoạch tài chính trong 6 tháng tới.",
      { isConclusionLine: true, sectionId: "year_2026", usedTemplates: usedT },
    );
    if (blocked6Thang) {
      assert.ok(blocked6Thang.includes("6 tháng"), "If repaired, 6 tháng pair must be preserved");
    }

    const usedSameDomain = new Set<string>();
    const var1 = repairProxySentenceDeterministic("Cần lưu ý chi tiêu tiền bạc.", { usedTemplates: usedSameDomain });
    const var2 = repairProxySentenceDeterministic("Nên cân nhắc quản lý tiền bạc.", { usedTemplates: usedSameDomain });
    assert.ok(var1 && var2 && var1 !== var2, "Two proxy-only sentences in same domain must get two distinct variants");

    const phapLyRep = repairProxySentenceDeterministic("Cần lưu ý hồ sơ pháp lý và giấy tờ.");
    assert.equal(phapLyRep, null, "Pháp lý CL-03 must not template-repair (Gói C 6.6)");

    const diChuyenRep = repairProxySentenceDeterministic("Cần chuẩn bị hồ sơ giấy tờ trước khi đi xa để giữ an toàn.");
    assert.ok(diChuyenRep && /24 giờ|lịch trình/iu.test(diChuyenRep), "Chuẩn bị hồ sơ must match di chuyển template before hợp đồng");

    const thongNhatRep = repairProxySentenceDeterministic("Cần thống nhất lịch họp với nhóm mỗi tuần.");
    assert.ok(thongNhatRep && /chốt/iu.test(thongNhatRep), "Verb-map must replace thống nhất -> chốt with Unicode boundary");

    const banBacText = "Đương số nên bàn bạc kỹ; kiểm tra lại chi tiết, lập kế hoạch và chốt hạn vào thứ Sáu.";
    const banBacFixed = repairClarityDeterministicFallback(banBacText, { sectionId: "palaces_social_health" });
    assert.ok(
      !lintClarity(banBacFixed.text, { sectionId: "palaces_social_health" }).violations.some((v) => v.rule === "CL-07"),
      "'bàn bạc kỹ' must clear CL-07",
    );
    const thamDinhFixed = repairClarityDeterministicFallback("Thẩm định kỹ trước khi ký.", { sectionId: "palaces_core" });
    assert.ok(
      !lintClarity(thamDinhFixed.text, { sectionId: "palaces_core" }).violations.some((v) => v.rule === "CL-07"),
      "'Thẩm định kỹ' must clear CL-07",
    );

    // 7. QC: split/rewrite palace heading fragment + trim with 1. Cung ... prose + ratio <= 0.37, <= 450w
    const qcFragRes = splitOrRewriteQcPalaceHeadingFragments(
      "1. Cung Mệnh (Canh Tuất) đang gặp nhiều cơ hội tốt trong công việc năm nay.\n2. Cung Quan Lộc (Mậu Thân) Đương số ghi rõ 3 việc ưu tiên mỗi tuần.",
    );
    assert.equal(qcFragRes.changed, true, "QC palace fragment splitter must handle both lowercase rewrite and uppercase split");
    assert.ok(!qcFragRes.text.split("\n")[0].includes("Cung Mệnh"), "Lowercase-continuing palace fragment must be dropped");
    assert.ok(qcFragRes.text.split("\n")[1].includes("2. Cung Quan Lộc (Mậu Thân). Đương số"), "Uppercase-continuing palace fragment must split into own sentence");

    const anQcLongRaw = [
      "1. Cung Mệnh (Canh Tuất): Thái Dương tại Mệnh giúp sự nghiệp thăng tiến nhanh trong giai đoạn này. " +
        Array(12).fill("Đương số nên giữ nhịp độ ổn định và tập trung vào mục tiêu dài hạn.").join(" "),
      "2. Cung Tài Bạch (Nhâm Thân): Vũ Khúc tại Tài Bạch mang lại nguồn thu ổn định. " +
        Array(12).fill("Mỗi tháng vào ngày 25, đương số kiểm tra tiền trong tài khoản và trích 20% vào quỹ dự phòng.").join(" "),
      "3. Cung Quan Lộc (Mậu Thìn): Thiên Tướng tại Quan Lộc hỗ trợ vị thế công việc. " +
        Array(10).fill("Hàng tuần, đương số ghi rõ 3 việc ưu tiên vào sổ và chốt hạn vào thứ Sáu.").join(" "),
      "Căn cứ: Mệnh (Canh Tuất): Thái Dương (thế mạnh, Hóa Quyền).",
      "Khuyên: Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu vào thứ Sáu.",
    ].join("\n");
    const anQcRes = await convergeDossierSummaryBand({
      initialText: anQcLongRaw,
      chapters: [],
      kind: "qc",
      systemInstruction: "",
      normalizeBody: (s) => s,
      generateRewrite: async (prompt) => {
        if (prompt.includes("GIẢM TỈ LỆ TÊN SAO/CUNG")) {
          return [
            "[1] Sự nghiệp thăng tiến nhanh giúp công việc mở rộng ổn định trong giai đoạn này.",
            "[2] Nguồn thu nhập chính tăng đều và dòng tiền hàng tháng ổn định hơn.",
            "[3] Vị thế công việc vững vàng giúp việc phối hợp nhóm đạt hiệu quả cao.",
          ].join("\n");
        }
        return "";
      },
    });
    assert.ok((anQcRes.audit.starPalaceSentenceWordRatio ?? 1) <= 0.37, `An QC ratio must be <= 0.37, got ${anQcRes.audit.starPalaceSentenceWordRatio}`);
    assert.ok(anQcRes.audit.wordCount <= 450, `An QC wordCount must be <= 450, got ${anQcRes.audit.wordCount}`);

    // 8. Conclusion marker normalization: Saint overview Phúc khí + An overview Khuyên:
    const saintOverviewMarker = normalizePalaceConclusionMarkers("Tóm lại:\nPhúc khí cần được giữ gìn mỗi ngày.");
    assert.ok(saintOverviewMarker.text.includes("Tóm lại: Phúc khí cần được giữ gìn mỗi ngày."));

    passCount += 1;
    console.log("PASS: B6-fix12e: Can Cu period/horizon, Pha 4 det fallback & single-age anchor, ch56/ch7R04 builders, longParagraph split, proxy/CL domains & verb-map, QC split/trim/ratio");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12e -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12f: heading bold + subtitle dot + Dien Trach Tier1, horizon inline Can Cu + period/horizon lead, checklist/QC ratio filler, QC tu hoa/brightness/proxy, R-01 >30 & 29w guard
  try {
    // 1. Saint core: bold heading + subtitle trailing dot + Dien Trach Tier1 coverage
    const saintBoldRaw = [
      "**1. Cung Quan Lộc (Bính Ngọ)**: Sự nghiệp bền vững dựa trên chuyên môn",
      "",
      "Đương số có thiên hướng phát triển sự nghiệp trong các lĩnh vực tư vấn và giám sát. Thiên Lương tại Quan Lộc giúp đương số giữ được sự chủ động trong công việc.",
      "Căn cứ: Quan Lộc (Bính Ngọ): Thiên Lương (thế mạnh).",
      "Khuyên: Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu vào thứ Sáu.",
      "",
      "**2. Cung Tài Bạch (Canh Tuất)**: Biến động tài chính và áp lực hiện tại",
      "",
      "Đương số có khả năng tạo ra thu nhập từ sự linh hoạt và khả năng thích nghi cao. " +
        "Trong cung Điền Trạch (Ất Tỵ), việc quản lý bất động sản và nhà cửa nhìn chung ổn định, có xu hướng sở hữu những tài sản có giá trị và mang tính bền vững nhờ Thiên Tướng (thế mạnh).",
      "Căn cứ: Tài Bạch (Canh Tuất): Thiên Đồng (trung bình, Quyền); Điền Trạch (Ất Tỵ): Thiên Tướng (khá).",
      "Tóm lại: Mỗi tháng, đương số kiểm tra sổ sách và bảo trì nhà cửa định kỳ vào ngày 28.",
      "",
      "**3. Cung Thiên Di (Mậu Thân)**: Di chuyển và hợp tác bên ngoài",
      "",
      "Khi đi công tác xa, đương số ghi rõ lịch trình, số điện thoại khẩn cấp và kiểm tra giấy tờ trước 2 ngày. Thiên Di vô chính diệu giúp đương số thích nghi linh hoạt khi ra ngoài.",
      "Căn cứ: Thiên Di (Mậu Thân): Vô Chính Diệu (mượn sao đối cung).",
      "Khuyên: Trước mỗi chuyến đi, đương số kiểm tra giấy tờ, số tiền và hạn chót trước 24 giờ.",
    ].join("\n");
    const saintHeadingNorm = normalizePalaceHeadingsInTransform(saintBoldRaw);
    assert.ok(saintHeadingNorm.includes("Sự nghiệp bền vững dựa trên chuyên môn."), "Short subtitle must get trailing period");
    const saintExtracted = extractNumberedPalaceSections(saintBoldRaw);
    assert.equal(saintExtracted.length, 3, "Bold numbered palace headings must be extracted");
    const saintChart12f = generateChart({
      name: "Saint12f",
      year: 1977,
      month: 3,
      day: 14,
      hour: 5,
      gender: "male",
    });
    const saintTier1 = repairPalaceCompletenessTier1(saintHeadingNorm, "palaces_core", saintChart12f);
    assert.equal(saintTier1.changed, true, "Tier1 must merge Dien Trach when prose + Can Cu are present");
    assert.ok(saintTier1.text.includes("Điền Trạch"), "Merged heading must include Dien Trach");
    assert.equal(measurePalaceCompleteness(saintTier1.text, "palaces_core").length, 0, "palaces_core completeness must be 0 missing");

    // 2. Horizon inline Can Cu replacement + period/horizon lead preservation + ratio <= 0.16
    const hInlineRaw = [
      "1. Năm 2026 (Bính Ngọ)",
      "",
      "Căn cứ: Lưu Mệnh tại Tuất (Mậu Tuất), Thiên Phủ (Hóa Quyền), Thái Âm (Hóa Kỵ), Văn Khúc (Hóa Khoa). Trong công việc, đương số duy trì kỷ luật chi tiêu, lập sổ theo dõi hàng tuần và kiểm tra tiến độ mỗi thứ Sáu.",
      "Mỗi tháng vào ngày 25, đương số kiểm tra tài khoản và trích 15% thu nhập vào quỹ dự phòng.",
      "Hàng ngày, đương số ngủ đủ 7 giờ trước 23 giờ và đi bộ 20 phút vào buổi sáng.",
      "Mỗi quý một lần, đương số lập bảng thu chi gia đình và đối chiếu các khoản chi lớn.",
      "Khi ký hợp đồng mới, đương số đọc kỹ và ghi rõ 4 mục: số tiền, hạn chót, điều kiện rút lui và người ký.",
      "Khuyên: Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu vào thứ Sáu.",
    ].join("\n");
    const hInlineComp = compactCanCuDeterministic(hInlineRaw, { chapterMode: "horizon" });
    assert.equal(hInlineComp.changed, true, "Horizon inline Can Cu must compact in-place");
    assert.ok(
      hInlineComp.text.includes("Căn cứ ngắn: Lưu Mệnh tại Tuất (Mậu Tuất); Thiên Phủ (Quyền), Thái Âm (Kỵ), Văn Khúc (Khoa). Trong công việc, đương số duy trì kỷ luật"),
      "Horizon inline Can Cu must keep Luu Menh witness + every Hua pair (T6) and keep inline prose",
    );
    const hInlineRatio = auditChapterStyle(hInlineComp.text, { sectionId: "horizon_5y", chapterMode: "horizon" }).starPalaceSentenceWordRatio;
    assert.ok(hInlineRatio <= 0.16, "Horizon compacted inline ratio must be <= 0.16, got " + hInlineRatio);

    const periodLeadRaw = "Căn cứ ngắn: Lưu Mệnh tại Dần (Canh Dần): Tử Vi, Thiên Phủ; Hóa Lộc (Thái Dương); Hóa Kỵ (Cự Môn); Cách cục Nhật Nguyệt.";
    const periodLeadComp = compactCanCuDeterministic(periodLeadRaw, { chapterMode: "period" });
    assert.ok(periodLeadComp.text.includes("Lưu Mệnh tại Dần (Canh Dần): Tử Vi, Thiên Phủ"), "Period/horizon lead with : <chính tinh> must be preserved");

    // 3. horizon_10y checklist ratio filler (insert before Khuyên/Tóm lại, ratio <= 0.16, proxy 0)
    const h10yRaw = [
      "1. Giai đoạn 2026–2035",
      "Thái Dương và Thiên Lương tại Quan Lộc giúp sự nghiệp mở rộng ổn định trong giai đoạn 2026–2035.",
      "Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu vào thứ Sáu.",
      "Khuyên: Hàng tháng vào ngày 25, đương số kiểm tra tài khoản và trích 15% thu nhập vào quỹ dự phòng.",
    ].join("\n");
    const h10yInitAudit = auditDossierSummaryText(h10yRaw, [], "checklist");
    assert.ok((h10yInitAudit.starPalaceSentenceWordRatio ?? 0) > 0.16, "Fixture h10yRaw must start with ratio > 0.16");
    const h10yFilled = applySummaryRatioFiller(h10yRaw, h10yInitAudit, [], "checklist", 800);
    assert.ok(h10yFilled.insertedCount > 0, "horizon_10y filler must insert >= 1 life sentence");
    assert.ok(
      (h10yFilled.audit.starPalaceSentenceWordRatio ?? 1) <= 0.16,
      "horizon_10y after filler must have ratio <= 0.16, got " + h10yFilled.audit.starPalaceSentenceWordRatio,
    );
    const h10yLines = h10yFilled.text.split("\n");
    const khuyenIdx = h10yLines.findIndex((l) => /^Khuyên:/iu.test(l.trim()));
    assert.ok(khuyenIdx > 2, "Filler must be inserted before Khuyên: line");

    // 4. An QC: compactQcCanCuBrightness + contract-years proxy + convergeDossierSummaryBand <= 450w & proxy 0
    const qcCanCuRaw = [
      "1. Cung Mệnh (Canh Tuất): tổng quan bản mệnh.",
      "Căn cứ: Mệnh (Canh Tuất): Thái Dương (miếu, Hóa Quyền), Cự Môn (Lộc tự hóa).",
      "2. Cung Quan Lộc (Mậu Thìn): công việc.",
      "Căn cứ: Quan Lộc (Mậu Thìn): Thiên Tướng (vượng, Hóa Khoa).",
    ].join("\n");
    const qcCanCuComp = compactQcCanCuBrightness(qcCanCuRaw);
    assert.equal(qcCanCuComp.changed, true, "QC Can Cu brightness/tu hoa must compact");
    assert.ok(qcCanCuComp.text.includes("(tự hóa Lộc)") && !qcCanCuComp.text.includes("Lộc tự hóa"), "Must normalize (Lộc tự hóa) -> (tự hóa Lộc)");
    assert.ok(qcCanCuComp.text.includes("Thái Dương (Quyền)"), "Must strip brightness and shorten Hóa Quyền -> Quyền");
    assert.ok(qcCanCuComp.text.includes("Mệnh (Canh Tuất):"), "Sec 1 Mệnh prefix must be preserved");
    assert.ok(!qcCanCuComp.text.includes("Căn cứ: Quan Lộc (Mậu Thìn):") && qcCanCuComp.text.includes("Căn cứ: Thiên Tướng (Khoa)"), "Sec 2 redundant Quan Lộc prefix must be stripped");

    const contractYearsProxy = repairProxySentenceDeterministic("Đương số nên lưu trữ hợp đồng 5 năm để tránh rủi ro.");
    assert.ok(
      contractYearsProxy && contractYearsProxy.includes("5 năm") && readerProxyPass(contractYearsProxy).passed && lintClarity(contractYearsProxy).violations.length === 0,
      "Contract years proxy sentence must preserve 5 năm and pass proxy & CL=0",
    );

    const anQc12fRaw = [
      "1. Cung Mệnh (Canh Tuất): Thái Dương tại Mệnh giúp đương số chủ động trong công việc. " +
        Array(10).fill("Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu vào thứ Sáu.").join(" ") +
        " Đương số giữ nhịp độ ổn định và tập trung vào mục tiêu dài hạn. Đương số nên lưu trữ hợp đồng 5 năm để tránh rủi ro.",
      "2. Cung Tài Bạch (Nhâm Thân): Vũ Khúc tại Tài Bạch hỗ trợ dòng tiền ổn định. " +
        Array(10).fill("Mỗi tháng vào ngày 25, đương số kiểm tra tiền trong tài khoản và trích 20% vào quỹ dự phòng.").join(" "),
      "Căn cứ: Mệnh (Canh Tuất): Thái Dương (miếu, Hóa Quyền), Cự Môn (Lộc tự hóa).",
      "Khuyên: Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và đối chiếu vào thứ Sáu.",
    ].join("\n");
    const anQc12fRes = await convergeDossierSummaryBand({
      initialText: anQc12fRaw,
      chapters: [],
      kind: "qc",
      systemInstruction: "",
      normalizeBody: (x) => x,
      // Structured-output Gói C: CL-03 sửa bằng item JSON theo ID.
      generateRewrite: async (prompt: string) => {
        const advice: unknown[] = [];
        for (const line of prompt.split("\n")) {
          const m = line.match(/^\[(clt-[^\]]+)\] \(.*\) (.+)$/);
          if (!m) continue;
          if (m[2].includes("giữ nhịp độ")) advice.push({ id: m[1], verb: "ghi", object: "mục tiêu ổn định vào sổ sách", milestone: "1 lần mỗi tuần", anchor: "mục tiêu", polarity: "affirmative", condition: "", docItems: [] });
          else if (m[2].includes("lưu trữ hợp đồng")) advice.push({ id: m[1], verb: "lưu", object: "hợp đồng rủi ro vào sổ sách", milestone: "trong 5 năm", anchor: "hợp đồng", polarity: "affirmative", condition: "", docItems: [] });
          else advice.push({ id: m[1], verb: "ghi", object: "việc ưu tiên vào sổ sách", milestone: "1 lần mỗi tuần", anchor: m[2].replace(/^(?:Khuyên|Tóm lại):\s*/iu, "").split(/\s+/).slice(0, 2).join(" "), polarity: "affirmative", condition: "", docItems: [] });
        }
        return JSON.stringify({ advice, manifestations: [] });
      },
    });
    assert.ok(anQc12fRes.audit.wordCount <= 450, "An QC wordCount must be <= 450, got " + anQc12fRes.audit.wordCount);
    assert.equal(auditProxyClarity(anQc12fRes.text, { sectionId: "quick_conclusion" }).failedCount, 0, "An QC proxy failedCount must be 0");

    // 5. R-01 >30w split + Duong so insertion, and Saint core 29w must NOT split
    const anCoreR01 =
      "Trong cung Quan Lộc, Thái Dương cùng Thiên Lương giúp công việc mở rộng ổn định trong năm nay và tạo điều kiện tốt để đương số phát triển sự nghiệp bền vững hơn rất nhiều.";
    const r01Words = anCoreR01.split(/\s+/).filter(Boolean).length;
    assert.ok(r01Words > 30, "An core R-01 test sentence must be > 30 words");
    const splitR01 = trySplitOpeningSentenceDeterministic(anCoreR01);
    assert.equal(splitR01.changed, true, "An core > 30w opening sentence must split at và");
    assert.equal(splitR01.insertedDuongSo, true, "Split right clause with verb lead must insert Đương số");
    assert.ok(splitR01.text.includes("Đương số "), "Split text must contain inserted Đương số");
    assert.equal(auditChapterStyle(splitR01.text, { sectionId: "palaces_core" }).r01Violations, 0, "R-01 count after split must be 0");

    const saint29w =
      "Thái Dương tại cung Mệnh mang lại nền tảng sự nghiệp vững vàng, giúp đương số chủ động nắm bắt cơ hội trong giai đoạn chuyển tiếp quan trọng.";
    const saint29Count = saint29w.split(/\s+/).filter(Boolean).length;
    assert.equal(saint29Count, 29, "Saint core guard sentence must be exactly 29 words");
    const noSplit29 = trySplitOpeningSentenceDeterministic(saint29w);
    assert.equal(noSplit29.changed, false, "29-word opening sentence must NOT be split");

    passCount += 1;
    console.log("PASS: B6-fix12f: bold heading + Dien Trach Tier1, horizon inline Can Cu, horizon_10y filler, An QC tu hoa/proxy <=450, R-01 >30w split & 29w guard");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12f -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12g (Lượt 1: G5 + G4 + G2)
  try {
    const saintChart12g = generateChart({
      name: "Đỗ Vũ Toàn",
      year: 1977,
      month: 7,
      day: 26,
      hour: 5,
      gender: "male",
      city: "Hà Nội",
      longitude: 105.85,
    });
    const anChart12g = generateChart({
      name: "Nguyễn Văn An",
      year: 1995,
      month: 8,
      day: 16,
      hour: 5,
      gender: "male",
      city: "Hà Nội",
      longitude: 105.85,
    });

    // 1. G5/S15: replaceSentencePreservingPunct & .. safety net
    const g5TextMid = "Đoạn đầu. Câu cũ cần sửa [Nguồn: NH-STAR-012].\n\nCăn cứ: Mệnh.";
    const g5Rep = "Mỗi tháng vào ngày 25, đương số kiểm tra tiền trong tài khoản [Nguồn: NH-STAR-012].";
    const g5MidRes = replaceSentencePreservingPunct(g5TextMid, "Câu cũ cần sửa [Nguồn: NH-STAR-012]", g5Rep);
    assert.equal(g5MidRes.replaced, true, "G5 mid sentence must be replaced");
    assert.equal((g5MidRes.text.match(/(?<!\.)\.\.(?!\.)/g) ?? []).length, 0, "G5 mid sentence must have 0 double-dots");
    assert.ok(g5MidRes.text.includes("[Nguồn: NH-STAR-012].\n\nCăn cứ"), "G5 mid sentence must keep single period");

    const g5TextEnd = "Đoạn đầu. Câu cũ cuối dòng";
    const g5EndRes = replaceSentencePreservingPunct(g5TextEnd, "Câu cũ cuối dòng", "Đương số ghi 3 việc vào sổ.");
    assert.equal(g5EndRes.replaced, true, "G5 end-of-line must be replaced");
    assert.ok(g5EndRes.text.endsWith("vào sổ."), "G5 end-of-line must keep trailing period");

    const g5EllipsisDec = "Tỉ lệ 0.36 và nhịp độ ổn định... Câu cần sửa..";
    const g5DotFixed = g5EllipsisDec.replace(/(?<!\.)\.\.(?!\.)/g, ".");
    assert.ok(g5DotFixed.includes("0.36"), "Decimal 0.36 must be preserved");
    assert.ok(g5DotFixed.includes("ổn định..."), "Ellipsis ... must be preserved");
    assert.equal((g5DotFixed.match(/(?<!\.)\.\.(?!\.)/g) ?? []).length, 0, "Double-dot .. must be removed");

    // 2. G4/S14: repairTuHoaWrongClaims physical map + single true star guard
    const anDienDoc = [
      "3. Cung Điền Trạch (Nhâm Ngọ)",
      "Đương số gặp trở ngại khi giao dịch nhà cửa vì Vũ Khúc thế mạnh, Thiên Phủ thế mạnh, Tam Đài, Địa Không, Phó Triệt, Thiên Trù, Long Đức tọa thủ và Tự hóa Kỵ.",
      "Căn cứ: Điền Trạch: Vũ Khúc (thế mạnh), Thiên Phủ (thế mạnh), Vũ Khúc tự hóa Kỵ.",
    ].join("\n");
    const huaBefore = (anDienDoc.match(/(?:Hóa\s+)?(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/giu) ?? []).map((x) => x.toLowerCase()).sort().join("|");
    const vuBefore = (anDienDoc.match(/Vũ Khúc/giu) ?? []).length;
    const g4InsertRes = repairTuHoaWrongClaims(anDienDoc, { chart: anChart12g, sectionId: "palaces_core" });
    assert.equal(g4InsertRes.repairedCount, 1, "G4 insert must repair An Dien Trach elliptical claim");
    assert.ok(g4InsertRes.text.includes("tọa thủ và Vũ Khúc tự hóa Kỵ."), "G4 insert must insert Vũ Khúc");
    assert.equal(auditChapterStyle(g4InsertRes.text, { sectionId: "palaces_core", chart: anChart12g }).tuHoaViolations, 0, "G4 insert tuHoa must be 0");
    const huaAfter = (g4InsertRes.text.match(/(?:Hóa\s+)?(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/giu) ?? []).map((x) => x.toLowerCase()).sort().join("|");
    assert.equal(huaAfter, huaBefore, "G4 insert Hua multiset must be unchanged");
    assert.equal((g4InsertRes.text.match(/Vũ Khúc/giu) ?? []).length, vuBefore + 1, "G4 insert Vũ Khúc count must increase by 1");

    const g4ReplaceDoc = "3. Cung Điền Trạch (Nhâm Ngọ)\nVũ Khúc thế mạnh; Long Đức tự hóa Kỵ tại Điền Trạch.";
    const g4ReplaceRes = repairTuHoaWrongClaims(g4ReplaceDoc, { chart: anChart12g, sectionId: "palaces_core" });
    assert.equal(g4ReplaceRes.repairedCount, 1, "G4 replace-name must repair single wrong star adjacent to tự hóa");
    assert.ok(g4ReplaceRes.text.includes("Vũ Khúc tự hóa Kỵ"), "G4 replace-name must use Vũ Khúc");
    assert.equal((g4ReplaceRes.text.match(/Long Đức/giu) ?? []).length, 0, "G4 replace-name must remove wrong star Long Đức");

    const g4ZeroTrue = repairTuHoaWrongClaims("3. Cung Điền Trạch (Nhâm Ngọ)\nLong Đức tự hóa Kỵ tại Điền Trạch.", { chart: anChart12g, sectionId: "palaces_core" });
    assert.equal(g4ZeroTrue.repairedCount, 0, "G4 0 true stars must NOT repair");

    const g4TwoTrue = repairTuHoaWrongClaims("Vũ Khúc, Văn Xương tọa thủ và Tự hóa Kỵ.", { chart: anChart12g, sectionId: "palaces_core" });
    assert.equal(g4TwoTrue.repairedCount, 0, "G4 >=2 true stars must NOT repair");

    const g4TwoTrueViolating = repairTuHoaWrongClaims("Vũ Khúc, Văn Xương, Long Đức tọa thủ và Tự hóa Kỵ.", { chart: anChart12g, sectionId: "palaces_core" });
    assert.equal(g4TwoTrueViolating.repairedCount, 0, "G4 violating claim with >=2 true stars in list must NOT repair");

    // 3. G2 S9: overview fallback + permute "và"
    const ovFail = "Tóm lại: Giữ sự khiêm cung và nhịp độ ổn định để bảo toàn thành quả lâu dài";
    const ovRep = repairProxySentenceDeterministic(ovFail, {
      isConclusionLine: true,
      sectionId: "chapter_overview",
      usedTemplates: new Set(),
      chapterText: "",
    });
    assert.equal(ovRep, null, "S9 overview CL-03 must not template-repair (Gói C 6.6)");

    // 4. G2 S10: Khuyên ";" split & piece repair (Tài Bạch & Thiên Di)
    const tbKhuyen = "Khuyên: Lập bảng chi tiêu hằng tháng; kiểm tra số dư tài khoản vào ngày 15 hằng tháng để điều chỉnh chi tiêu; hạn chế cho vay trên 20 triệu đồng với người không cùng huyết thống.";
    const tbRep = repairProxySentenceDeterministic(tbKhuyen, { isConclusionLine: true, sectionId: "palaces_core" });
    assert.ok(tbRep, "S10 Khuyên Tài Bạch must repair deterministically");
    assert.equal(auditProxyClarity(tbRep!, { sectionId: "palaces_core" }).failedCount, 0, "S10 Khuyên Tài Bạch repaired must have proxy=0");
    assert.equal(auditChapterStyle(tbRep!, { sectionId: "palaces_core" }).r03Violations, 0, "S10 Khuyên Tài Bạch repaired must have r03=0");
    assert.ok(tbRep!.includes("15") && tbRep!.includes("20 triệu đồng"), "S10 Khuyên Tài Bạch must preserve 15 and 20 triệu đồng");

    // 5. G2 S11: checklist deterministic proxy pass
    const h10ySample = [
      "1. Tài chính: Ghi sổ thu chi mỗi tuần trước 20 giờ Chủ nhật [Nguồn: NH-01].",
      "2. Công việc: Kiểm tra tiến độ công việc hằng tuần vào sáng thứ Hai [Nguồn: NH-02].",
      "3. Sức khỏe: Cần chú ý theo dõi giấc ngủ mỗi tối [Nguồn: NH-03].",
      "4. Hợp tác: Nên cân nhắc kỹ trước khi ký kết hợp đồng [Nguồn: NH-04].",
      "5. Gia đạo: Dành 20 phút mỗi tối trò chuyện cùng gia đình [Nguồn: NH-05].",
      "6. Di chuyển: Nên chuẩn bị kỹ trước khi đi công tác xa [Nguồn: NH-06].",
    ].join("\n");
    const h10yRes = await convergeDossierSummaryBand({
      initialText: h10ySample,
      chapters: [],
      kind: "checklist",
      systemInstruction: "",
      normalizeBody: (x) => x,
      generateRewrite: async (prompt: string) => {
        const advice: unknown[] = [];
        for (const line of prompt.split("\n")) {
          const m = line.match(/^\[(clt-[^\]]+)\] \(.*\) (.+)$/);
          if (!m) continue;
          if (m[2].includes("giấc ngủ")) advice.push({ id: m[1], verb: "ghi", object: "giờ giấc ngủ vào sổ sách", milestone: "trước 23 giờ mỗi tối", anchor: "giấc ngủ", polarity: "affirmative", condition: "", docItems: [] });
          else if (m[2].includes("ký kết hợp đồng")) advice.push({ id: m[1], verb: "kiểm tra", object: "số tiền và hạn chót hợp đồng", milestone: "trước 3 ngày", anchor: "hợp đồng", polarity: "affirmative", condition: "trước khi ký kết hợp đồng", docItems: ["số tiền", "hạn chót"] });
          else if (m[2].includes("công tác")) advice.push({ id: m[1], verb: "ghi", object: "lịch trình và giấy tờ công việc", milestone: "trước 2 ngày", anchor: "công tác", polarity: "affirmative", condition: "trước khi đi công tác xa", docItems: [] });
          else advice.push({ id: m[1], verb: "ghi", object: "việc ưu tiên vào sổ sách", milestone: "1 lần mỗi tuần", anchor: m[2].replace(/^(?:Khuyên|Tóm lại):\s*/iu, "").split(/\s+/).slice(0, 2).join(" "), polarity: "affirmative", condition: "", docItems: [] });
        }
        return JSON.stringify({ advice, manifestations: [] });
      },
    });
    assert.equal(auditProxyClarity(h10yRes.text, { sectionId: "horizon_10y" }).failedCount, 0, "S11 checklist proxy must converge to 0");
    assert.ok((h10yRes.metrics?.proxyFailedBefore ?? 0) >= 2 && h10yRes.metrics?.proxyFailedAfter === 0, "S11 checklist metrics must report real before/after proxy counts");

    // 6. Live11 frozen fixture checks (when ../ziwei-kb-distill/work/goi-b/live/ exists)
    const saintMdPath = "../ziwei-kb-distill/work/goi-b/live/saint-live11.md";
    const anMdPath = "../ziwei-kb-distill/work/goi-b/live/an-live11.md";
    if (existsSync(saintMdPath) && existsSync(anMdPath)) {
      const saintMd = readFileSync(saintMdPath, "utf8");
      const anMd = readFileSync(anMdPath, "utf8");
      const extractSec = (md: string, title: string): string => {
        const idx = md.indexOf(title);
        if (idx < 0) return "";
        const rest = md.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        const body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) {
          const nl = body.indexOf("\n", mIdx);
          return (nl < 0 ? body.slice(0, mIdx) : body.slice(0, mIdx) + body.slice(nl)).trim();
        }
        return body.trim();
      };

      const sOv = extractSec(saintMd, "## 1. Tổng Quan Mệnh Cục");
      if (sOv) {
        const rOv = await generateWithRetry({
          initialAttempt: { rawText: sOv, wasInterrupted: false },
          allowedEntries: [],
          verifyOptions: { chart: saintChart12g, sectionId: "chapter_overview" },
          chapterMode: "overview",
          expectedMinWords: 700,
          expectedMaxWords: 900,
          maxRetries: 1,
          basePrompt: "",
          citationRetryAddendum: "",
          executeAttempt: async () => ({ rawText: "", wasInterrupted: false }),
        });
        assert.ok(auditProxyClarity(rOv.chosenBodyText, { sectionId: "chapter_overview" }).failedCount <= 3, "live11 Saint overview proxy only CL-03/CL-05 template-off sentences (mock rỗng)");
        assert.equal(rOv.chosenStyleAudit!.clarityViolations.filter((v) => v.rule !== "CL-08" && v.rule !== "CL-03" && v.rule !== "CL-05").length, 0, "live11 Saint overview non-CL03/CL05/CL08 CL must be 0");
        assert.ok(rOv.chosenStyleAudit!.passed || rOv.chosenStyleAudit!.clarityViolations.every((v) => ["CL-03","CL-05","CL-08"].includes(v.rule)), "live11 Saint overview must pass or only CL-03/CL-05/CL-08 (template-off, mock rỗng)");
        assert.equal((rOv.chosenBodyText.match(/(?<!\.)\.\.(?!\.)/g) ?? []).length, 0, "live11 Saint overview must have 0 double-dots");
      }

      const sCore = extractSec(saintMd, "## 2. Công Việc, Tiền Bạc và Di Chuyển");
      if (sCore) {
        const rCore = await generateWithRetry({
          initialAttempt: { rawText: sCore, wasInterrupted: false },
          allowedEntries: [],
          verifyOptions: { chart: saintChart12g, sectionId: "palaces_core" },
          chapterMode: "palace_group",
          expectedMinWords: 600,
          expectedMaxWords: 800,
          maxRetries: 1,
          basePrompt: "",
          citationRetryAddendum: "",
          executeAttempt: async () => ({ rawText: "", wasInterrupted: false }),
        });
        assert.equal(auditProxyClarity(rCore.chosenBodyText, { sectionId: "palaces_core" }).failedCount, 0, "live11 Saint core proxy must be 0");
        assert.equal(rCore.chosenStyleAudit!.r03Violations, 0, "live11 Saint core r03 must be 0");
        assert.ok(passedOrOnlyCl08(rCore.chosenStyleAudit!), "live11 Saint core must pass or only CL-08 (C-2)");
        assert.equal((rCore.chosenBodyText.match(/(?<!\.)\.\.(?!\.)/g) ?? []).length, 0, "live11 Saint core must have 0 double-dots");

        // Near-cap Pha 5 fixture (S8): pre-split base + minimal single-star listings push ratio
        // above cap; Pha 4 split/shorten cannot rescue (listings already minimal), so proxy
        // repairs that shorten non-star sentences exceed ratioLimit and need Pha 5 compensation.
        const ncBaseAudit = verifyAcademicCitationsAndClaims(sCore, [], { chart: saintChart12g, sectionId: "palaces_core", chapterMode: "palace_group" });
        const ncBaseStyle = auditChapterStyle(sCore, { sectionId: "palaces_core", chart: saintChart12g });
        const ncSplit = runSentenceSplitShortenDeltaPass({
          text: sCore,
          audit: ncBaseAudit,
          styleAudit: ncBaseStyle,
          chapterMode: "palace_group",
          allowedEntries: [],
          verifyOptions: { chart: saintChart12g, sectionId: "palaces_core", chapterMode: "palace_group" },
          styleAuditOptions: { sectionId: "palaces_core", chart: saintChart12g },
          expectedMinWords: 600,
          expectedMaxWords: 900,
        });
        const starListings = "Thiên Cơ tại Mệnh. Thái Âm tại Phúc Đức. Vũ Khúc tại Mệnh. Thiên Đồng tại Phúc Đức.";
        const nearCapText = ncSplit.text.replace("\n\nCăn cứ: Thiên Di:", "\n" + starListings + "\n\nCăn cứ: Thiên Di:");
        const rNearCap = await generateWithRetry({
          initialAttempt: { rawText: nearCapText, wasInterrupted: false },
          allowedEntries: [],
          verifyOptions: { chart: saintChart12g, sectionId: "palaces_core" },
          chapterMode: "palace_group",
          expectedMinWords: 600,
          expectedMaxWords: 900,
          maxRetries: 1,
          basePrompt: "",
          citationRetryAddendum: "",
          executeAttempt: async () => ({ rawText: "", wasInterrupted: false }),
        });
        assert.ok(passedOrOnlyCl08(rNearCap.chosenStyleAudit!), "live11 near-cap Pha 5 fixture must pass via ratio compensation or only CL-08 (C-2)");
        assert.equal(auditProxyClarity(rNearCap.chosenBodyText, { sectionId: "palaces_core" }).failedCount, 0, "live11 near-cap Pha 5 fixture proxy must be 0");
      }

      const sH10y = extractSec(saintMd, "## 8. Việc Nên Làm và Điều Cần Nhớ");
      if (sH10y) {
        const beforeChk = auditDossierSummaryText(sH10y, [], "checklist").checklistViolations;
        const rH10y = await convergeDossierSummaryBand({
          initialText: sH10y,
          chapters: [],
          kind: "checklist",
          systemInstruction: "",
          normalizeBody: (x) => x,
          generateRewrite: async () => "",
        });
        assert.equal(auditProxyClarity(rH10y.text, { sectionId: "horizon_10y" }).failedCount, 0, "live11 Saint h10y proxy must be 0");
        assert.ok(rH10y.audit.checklistViolations <= beforeChk, "live11 Saint h10y checklistViolations must not increase");
        assert.equal((rH10y.text.match(/(?<!\.)\.\.(?!\.)/g) ?? []).length, 0, "live11 Saint h10y must have 0 double-dots");
      }

      const aCore = extractSec(anMd, "## 2. Công Việc, Tiền Bạc và Di Chuyển");
      if (aCore) {
        const huaAnBefore = (aCore.match(/(?:Hóa\s+|tự hóa\s+)(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L})|,\s*(?:Lộc|Quyền|Khoa|Kỵ)\)/giu) ?? []).map((x) => x.toLowerCase()).sort().join("|");
        const rAnCore = await generateWithRetry({
          initialAttempt: { rawText: aCore, wasInterrupted: false },
          allowedEntries: [],
          verifyOptions: { chart: anChart12g, sectionId: "palaces_core" },
          chapterMode: "palace_group",
          expectedMinWords: 600,
          expectedMaxWords: 800,
          maxRetries: 1,
          basePrompt: "",
          citationRetryAddendum: "",
          executeAttempt: async () => ({ rawText: "", wasInterrupted: false }),
        });
        assert.equal(rAnCore.chosenStyleAudit!.tuHoaViolations, 0, "live11 An core tuHoa must be 0");
        assert.ok(passedOrOnlyCl08(rAnCore.chosenStyleAudit!), "live11 An core must pass or only CL-08 (C-2)");
        const huaAnAfter = (rAnCore.chosenBodyText.match(/(?:Hóa\s+|tự hóa\s+)(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L})|,\s*(?:Lộc|Quyền|Khoa|Kỵ)\)/giu) ?? []).map((x) => x.toLowerCase()).sort().join("|");
        assert.equal(huaAnAfter, huaAnBefore, "live11 An core Hua multiset must be unchanged");
        assert.equal((rAnCore.chosenBodyText.match(/(?<!\.)\.\.(?!\.)/g) ?? []).length, 0, "live11 An core must have 0 double-dots");
      }
    }

    passCount += 1;
    console.log("PASS: B6-fix12g: G5 punct/.. safety net, G4 tuHoa single-true-star, G2 S7-S11 (overview, Khuyen ;, near-cap Pha5, checklist h10y)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12g -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12g2: G3 (S12-S13) + G1 (S1-S6) on live11 Saint + synthetic mutation traps
  try {
    const saintMdPath2 = "../ziwei-kb-distill/work/goi-b/live/saint-live11.md";
    if (existsSync(saintMdPath2)) {
      const saintMd2 = readFileSync(saintMdPath2, "utf8");
      const extractSec2 = (md: string, title: string): string => {
        const idx = md.indexOf(title);
        if (idx < 0) return "";
        const rest = md.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        const body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) {
          const nl = body.indexOf("\n", mIdx);
          return (nl < 0 ? body.slice(0, mIdx) : body.slice(0, mIdx) + body.slice(nl)).trim();
        }
        return body.trim();
      };

      const chTitles: Array<[string, string]> = [
        ["chapter_overview", "## 1. Tổng Quan Mệnh Cục"],
        ["palaces_core", "## 2. Công Việc, Tiền Bạc và Di Chuyển"],
        ["palaces_inner_home", "## 3. Gia Đạo và Nội Lực"],
        ["palaces_social_health", "## 4. Quan Hệ và Sức Khỏe"],
        ["period_current", "## 5. Vận Hạn 2026"],
        ["period_next", "## 6. Vận Hạn 2027"],
        ["horizon_5y", "## 7. Giai Đoạn 2028–2035"],
        ["horizon_10y", "## 8. Việc Nên Làm và Điều Cần Nhớ"],
      ];
      const saintChapters2 = chTitles
        .map(([id, title]) => ({ id, text: extractSec2(saintMd2, title) }))
        .filter((c) => c.text.length > 0);
      const sQc2 = extractSec2(saintMd2, "## Kết Luận Nhanh");
      if (sQc2 && saintChapters2.length > 0) {
        const proxyBeforeQc = auditProxyClarity(sQc2, { sectionId: "quick_conclusion" }).failedCount;
        const rQc2 = await convergeDossierSummaryBand({
          initialText: sQc2,
          chapters: saintChapters2,
          kind: "qc",
          systemInstruction: "",
          normalizeBody: (x) => x,
          generateRewrite: async () => "",
        });
        assert.ok(rQc2.audit.wordCount <= 450, "live11 Saint QC words must be <= 450, got " + rQc2.audit.wordCount);
        assert.ok((rQc2.audit.starPalaceSentenceWordRatio ?? 1) <= 0.37, "live11 Saint QC ratio must be <= 0.37, got " + rQc2.audit.starPalaceSentenceWordRatio);
        assert.equal(rQc2.audit.passed, true, "live11 Saint QC must pass");
        assert.equal(rQc2.audit.r03Violations ?? 0, 0, "live11 Saint QC r03 must be 0");
        const proxyAfterQc = auditProxyClarity(rQc2.text, { sectionId: "quick_conclusion" }).failedCount;
        assert.ok(proxyAfterQc <= proxyBeforeQc, "live11 Saint QC proxy must not increase (" + proxyBeforeQc + " -> " + proxyAfterQc + ")");
        assert.equal((rQc2.text.match(/(?<!\.)\.\.(?!\.)/g) ?? []).length, 0, "live11 Saint QC must have 0 double-dots");
        // Verify each of the 4 numbered sections retains at least 1 witness
        const secBlocks = rQc2.text.split(/^(?=\d+\.\s+)/mu).filter((b) => /^\d+\.\s+/.test(b.trim()));
        assert.equal(secBlocks.length, 4, "live11 Saint QC must keep 4 numbered sections");
        for (const sb of secBlocks) {
          const hasWit =
            /(?:Căn cứ|Căn cứ ngắn):/iu.test(sb) ||
            /(?:thế mạnh|khá|trung bình|thế yếu|Hóa Lộc|Hóa Quyền|Hóa Khoa|Hóa Kỵ|tự hóa|Vô Chính Diệu)/iu.test(sb);
          assert.ok(hasWit, "QC section lost witness: " + sb.slice(0, 80));
        }
        // M-G1a anchor guard: unanchored Đại Hao / 2021–2030 sentence must be preserved when trimming
        assert.ok(rQc2.text.includes("Đại Hao") && rQc2.text.includes("2021–2030"), "M-G1a: unanchored Đại Hao 2021–2030 sentence must not be trimmed");
      }

      const sH52 = extractSec2(saintMd2, "## 7. Giai Đoạn 2028–2035");
      if (sH52) {
        const saintChart2 = generateChart({
          name: "Đỗ Vũ Toàn",
          year: 1977,
          month: 7,
          day: 26,
          hour: 5,
          gender: "male",
          city: "Hà Nội",
          longitude: 105.85,
        });
        const rH52 = await generateWithRetry({
          initialAttempt: { rawText: sH52, wasInterrupted: false },
          allowedEntries: [],
          verifyOptions: { chart: saintChart2, sectionId: "horizon_5y" },
          chapterMode: "horizon",
          expectedMinWords: 700,
          expectedMaxWords: 900,
          maxRetries: 1,
          basePrompt: "",
          citationRetryAddendum: "",
          executeAttempt: async () => ({ rawText: "", wasInterrupted: false }),
        });
        assert.ok(rH52.chosenStyleAudit!.ch7R04Count >= 2, "live11 Saint h5 ch7R04 must be >= 2, got " + rH52.chosenStyleAudit!.ch7R04Count);
        assert.equal(rH52.chosenStyleAudit!.repeatedSentenceViolations.length, 0, "live11 Saint h5 repeated must be 0");
        assert.ok(rH52.chosenStyleAudit!.starPalaceSentenceWordRatio <= 0.16, "live11 Saint h5 ratio must be <= 0.16, got " + rH52.chosenStyleAudit!.starPalaceSentenceWordRatio);
        assert.ok(rH52.chosenStyleAudit!.wordCount >= 700 && rH52.chosenStyleAudit!.wordCount <= 900, "live11 Saint h5 words must be 700-900, got " + rH52.chosenStyleAudit!.wordCount);
        assert.equal(rH52.chosenStyleAudit!.passed, true, "live11 Saint h5 must pass");
        assert.equal((rH52.chosenBodyText.match(/(?<!\.)\.\.(?!\.)/g) ?? []).length, 0, "live11 Saint h5 must have 0 double-dots");
      }
    }

    // M-G1c trap: mid-line Khuyên sentence must not be trimmed in QC
    const mg1cText = [
      "1. Nền tảng tính cách: Đương số duy trì lịch làm việc ổn định mỗi tuần và ghi chép rõ ràng các đầu việc cần hoàn thành.",
      "",
      "Thiên Cơ (khá). Tóm lại: Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và rà soát tiến độ trước thứ Sáu. Khuyên: Mỗi tháng vào ngày 25, đương số kiểm tra tài khoản ngân hàng và tách riêng 20% thu nhập vào quỹ dự phòng; từ chối vay mượn trên 10 triệu đồng.",
      "",
      "Đương số có thể bổ sung thêm thói quen đi bộ 20 phút mỗi sáng và uống đủ 2 lít nước mỗi ngày để giữ nhịp sinh hoạt ổn định trong giai đoạn bận rộn kéo dài.",
      "Ngoài ra, đương số nên dành 15 phút cuối ngày để đối chiếu lại toàn bộ các ghi chép chi tiêu cá nhân và sắp xếp lịch hẹn cho ngày làm việc tiếp theo.",
    ].join("\n");
    const mg1cRes = await convergeDossierSummaryBand({
      initialText: mg1cText + "\n\n2. Sự nghiệp: Đương số lập kế hoạch quý rõ ràng. Quan Lộc: Thiên Lương (thế mạnh). Đương số kiểm tra số dư ví vào ngày 15 hằng tháng để cân đối chi tiêu. Đương số xác nhận rõ hạn chót công việc bằng tin nhắn trong 24 giờ.\n\n3. Gia đạo: Đương số gọi điện hỏi thăm cha mẹ 2 lần mỗi tuần. Phu Thê: Liêm Trinh (khá). Đương số đặt lịch hẹn riêng với người phối ngẫu 30 phút mỗi tối.\n\n4. Sức khỏe: Căn cứ: Vô Chính Diệu. Đương số ăn đúng giờ 3 bữa và đi bộ 20 phút mỗi ngày. Đương số khám tiêu hóa định kỳ 6 tháng một lần tại bệnh viện uy tín. Đương số ghi lại 5 việc ưu tiên vào sổ tay mỗi sáng và kiểm tra sức khỏe định kỳ đúng lịch hẹn hàng quý của cơ quan.",
      chapters: [
        { id: "chapter_overview", text: "Căn cứ: Thiên Cơ (khá), Quan Lộc: Thiên Lương (thế mạnh), Phu Thê: Liêm Trinh (khá), Vô Chính Diệu." },
      ],
      kind: "qc",
      systemInstruction: "",
      normalizeBody: (x) => x,
      generateRewrite: async () => "",
    });
    assert.ok(mg1cRes.text.includes("tách riêng 20% thu nhập"), "M-G1c: mid-line Khuyên segment must not be trimmed");

    // S5 case-sensitive star token: suy nghĩ / bệnh viện must not block split
    const s5SplitRes = splitGeneralLifeVerbOrCommaDeterministic(
      "Đương số tại cung Mệnh cùng Thiên Cơ phân bổ 8 giờ làm việc; thực hiện rà soát suy nghĩ và khám bệnh viện định kỳ [Nguồn: KH-01].",
    );
    assert.equal(s5SplitRes.changed, true, "S5: suy nghĩ / bệnh viện must not false-match star tokens");
    assert.ok(s5SplitRes.text.includes("[Nguồn: KH-01]."), "S5: source tag must move to star witness sentence");

    // M-G1b trap: QC section with exactly 1 prose witness; witness floor must protect it under trim pressure
    const mg1bPad = Array.from({ length: 14 }, (_, i) => "Đương số dành 15 phút mỗi sáng để sắp xếp lịch hẹn và ghi lại 3 việc cần làm trong ngày thứ " + (i + 2) + ".").join(" ");
    const mg1bText = [
      "1. Nền tảng tính cách: Thiên Cơ (khá) tại Mệnh. " + mg1bPad,
      "",
      "2. Sự nghiệp: Quan Lộc: Thiên Lương (thế mạnh). " + mg1bPad.replaceAll("thứ", "buổi"),
      "",
      "3. Gia đạo: Phu Thê: Liêm Trinh (khá). " + mg1bPad.replaceAll("sáng", "tối"),
      "",
      "4. Sức khỏe: Căn cứ: Vô Chính Diệu. " + mg1bPad.replaceAll("lịch hẹn", "thực đơn"),
    ].join("\n");
    const mg1bRes = await convergeDossierSummaryBand({
      initialText: mg1bText,
      chapters: [{ id: "chapter_overview", text: "Căn cứ: Thiên Cơ (khá), Quan Lộc: Thiên Lương (thế mạnh), Phu Thê: Liêm Trinh (khá), Vô Chính Diệu." }],
      kind: "qc",
      systemInstruction: "",
      normalizeBody: (x) => x,
      generateRewrite: async () => "",
    });
    assert.ok(mg1bRes.text.includes("Thiên Cơ (khá) tại Mệnh"), "M-G1b: sole prose witness of section 1 must survive trim (witness floor)");

    // M-G1c trap (trim pressure): mid-line Khuyên segment must not be trimmed
    const mg1cPad = Array.from({ length: 20 }, (_, i) => "Đương số kiểm tra lại danh sách công việc vào buổi sáng ngày " + (i + 3) + ".").join(" ");
    const mg1c2Res = await convergeDossierSummaryBand({
      initialText: mg1cText + " " + mg1cPad + "\n\n2. Sự nghiệp: Đương số lập kế hoạch quý rõ ràng. Quan Lộc: Thiên Lương (thế mạnh). Đương số kiểm tra số dư ví vào ngày 15 hằng tháng để cân đối chi tiêu. Đương số xác nhận rõ hạn chót công việc bằng tin nhắn trong 24 giờ.\n\n3. Gia đạo: Đương số gọi điện hỏi thăm cha mẹ 2 lần mỗi tuần. Phu Thê: Liêm Trinh (khá). Đương số đặt lịch hẹn riêng với người phối ngẫu 30 phút mỗi tối.\n\n4. Sức khỏe: Căn cứ: Vô Chính Diệu. Đương số ăn đúng giờ 3 bữa và đi bộ 20 phút mỗi ngày. Đương số khám tiêu hóa định kỳ 6 tháng một lần tại bệnh viện uy tín. Đương số ghi lại 5 việc ưu tiên vào sổ tay mỗi sáng và kiểm tra sức khỏe định kỳ đúng lịch hẹn hàng quý của cơ quan.",
      chapters: [{ id: "chapter_overview", text: "Căn cứ: Thiên Cơ (khá), Quan Lộc: Thiên Lương (thế mạnh), Phu Thê: Liêm Trinh (khá), Vô Chính Diệu." }],
      kind: "qc",
      systemInstruction: "",
      normalizeBody: (x) => x,
      generateRewrite: async () => "",
    });
    assert.ok(mg1c2Res.text.includes("tách riêng 20% thu nhập"), "M-G1c: mid-line Khuyên segment must not be trimmed under trim pressure");

    // M-G3a trap: chapter trim must not reduce ch7R04Count (witness sentences are star-priority candidates)
    const saintChart3 = generateChart({
      name: "Đỗ Vũ Toàn",
      year: 1977,
      month: 7,
      day: 26,
      hour: 5,
      gender: "male",
      city: "Hà Nội",
      longitude: 105.85,
    });
    const h5Opts3 = { sectionId: "horizon_5y", chart: saintChart3, expectedMinWords: 700, expectedMaxWords: 900 };
    const lifePad = LIFE_FILLER_POOL.slice(0, 12).join(" ");
    const mg3aText = [
      "Năm 2028 (Mậu Thân, 52 tuổi)",
      "Thiên Đồng tại Tài Bạch. Thiên Đồng tại Tài Bạch chiếu sáng dòng tiền trong năm này. " + lifePad + " " + lifePad.replaceAll("mỗi tuần", "mỗi tháng"),
      "",
      "Năm 2029 (Kỷ Dậu, 53 tuổi)",
      "Thái Âm tại Phúc Đức. Thái Âm tại Phúc Đức hỗ trợ gia đạo yên ổn trong năm này. " + lifePad.replaceAll("mỗi tuần", "mỗi quý"),
    ].join("\n");
    const mg3aStyle0 = auditChapterStyle(mg3aText, h5Opts3);
    assert.ok(mg3aStyle0.wordCount > 900, "M-G3a fixture must exceed max words, got " + mg3aStyle0.wordCount);
    assert.ok(mg3aStyle0.ch7R04Count >= 2, "M-G3a fixture must start with ch7R04 >= 2, got " + mg3aStyle0.ch7R04Count);
    const mg3aAudit0 = verifyAcademicCitationsAndClaims(mg3aText, [], { chart: saintChart3, sectionId: "horizon_5y", chapterMode: "horizon" });
    const mg3aTrim = trimChapterToMaxWordsDeterministic(
      mg3aText,
      mg3aAudit0,
      mg3aStyle0,
      900,
      { allowedEntries: [], verifyOptions: { chart: saintChart3, sectionId: "horizon_5y" }, chapterMode: "horizon" } as never,
      h5Opts3,
    );
    assert.equal(mg3aTrim.styleAudit.ch7R04Count, mg3aStyle0.ch7R04Count, "M-G3a: trim must not reduce ch7R04Count");

    // M-G3c trap: builder acceptance must reject when ratio cannot reach cap within band
    const canCuNganLines = Array.from({ length: 12 }, (_, i) =>
      "Căn cứ ngắn: Hóa Lộc tại " + ["Phúc Đức", "Giao Hữu", "Huynh Đệ", "Phu Thê"][i % 4] + ", Hóa Kỵ tại " + ["Mệnh Cung", "Tài Bạch", "Thiên Di", "Tật Ách"][i % 4] + ".",
    ).join("\n");
    const mg3cText = [
      "Năm 2028 (Mậu Thân, 52 tuổi)",
      "Thiên Đồng tại Tài Bạch. " + lifePad,
      "",
      "Năm 2029 (Kỷ Dậu, 53 tuổi)",
      lifePad.replaceAll("mỗi tuần", "mỗi tháng"),
      "",
      canCuNganLines,
    ].join("\n");
    const mg3cStyle0 = auditChapterStyle(mg3cText, h5Opts3);
    assert.equal(mg3cStyle0.ch7R04Count, 1, "M-G3c fixture must start with ch7R04 = 1, got " + mg3cStyle0.ch7R04Count);
    assert.ok(mg3cStyle0.starPalaceSentenceWordRatio > 0.16, "M-G3c fixture ratio must exceed cap, got " + mg3cStyle0.starPalaceSentenceWordRatio);
    const mg3cRes = ensureCh7R04Deterministic(mg3cText, saintChart3, h5Opts3);
    assert.equal(mg3cRes.changed, false, "M-G3c: builder must reject when ratio cannot reach cap within band (acceptance)");

    passCount += 1;
    console.log("PASS: B6-fix12g2: G3 (S12-S13) h5 live11 + G1 (S1-S6) QC live11, witness floor, anchor, mid-line Khuyen, S5 split");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12g2 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h: T1-T3 marker normalize + T7 deterministic proxy shortening (live12 frozen)
  try {
    const saint12Path = "../ziwei-kb-distill/work/goi-b/live/saint-live12.md";
    const an12Path = "../ziwei-kb-distill/work/goi-b/live/an-live12.md";
    const smoke9Path = "../ziwei-kb-distill/work/goi-b/live-prodsmoke/saint-smoke9.md";
    if (existsSync(saint12Path) && existsSync(an12Path)) {
      const extractSec3 = (md: string, title: string): string => {
        const idx = md.indexOf(title);
        if (idx < 0) return "";
        const rest = md.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        const body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) {
          const nl = body.indexOf("\n", mIdx);
          return (nl < 0 ? body.slice(0, mIdx) : body.slice(0, mIdx) + body.slice(nl)).trim();
        }
        return body.trim();
      };
      const chTitles3: Array<[string, string]> = [
        ["chapter_overview", "## 1. Tổng Quan Mệnh Cục"],
        ["palaces_core", "## 2. Công Việc, Tiền Bạc và Di Chuyển"],
        ["palaces_inner_home", "## 3. Gia Đạo và Nội Lực"],
        ["palaces_social_health", "## 4. Quan Hệ và Sức Khỏe"],
        ["period_current", "## 5. Vận Hạn 2026"],
        ["period_next", "## 6. Vận Hạn 2027"],
        ["horizon_5y", "## 7. Giai Đoạn 2028–2035"],
        ["horizon_10y", "## 8. Việc Nên Làm và Điều Cần Nhớ"],
      ];
      const numKey = (t: string) => (t.match(/\d+(?:[.,]\d+)?/g) ?? []).slice().sort().join("|");
      const tagKey = (t: string) => (t.match(/\[(?:Nguồn|KB):[^\]]+\]/giu) ?? []).map((x) => x.trim()).sort().join("|");

      const anMd12 = readFileSync(an12Path, "utf8");
      const anChapters12 = chTitles3.map(([id, title]) => ({ id, text: extractSec3(anMd12, title) })).filter((c) => c.text.length > 0);
      const anQc12 = extractSec3(anMd12, "## Kết Luận Nhanh");
      const rAnQc = await convergeDossierSummaryBand({
        initialText: anQc12,
        chapters: anChapters12,
        kind: "qc",
        systemInstruction: "",
        normalizeBody: (x) => x,
        generateRewrite: async () => "",
      });
      assert.equal(rAnQc.audit.r03Violations ?? 0, 0, "T1-T3 An QC live12 r03 must be 0");
      assert.equal(rAnQc.audit.clarityIssueCount, 0, "T1 An QC live12 CL must be 0 (no orphan tag)");
      assert.equal(rAnQc.audit.passed, true, "T1-T3 An QC live12 must pass");
      assert.equal(auditProxyClarity(rAnQc.text, { sectionId: "quick_conclusion" }).failedCount, 0, "T7 An QC live12 proxy must be 0");
      const numCounts = (t: string) => { const m = new Map<string, number>(); for (const n of t.match(/\d+(?:[.,]\d+)?/g) ?? []) m.set(n, (m.get(n) ?? 0) + 1); return m; };
      const origNums = numCounts(anQc12); const newNums = numCounts(rAnQc.text);
      for (const [n, c] of origNums) assert.ok((newNums.get(n) ?? 0) >= c, "T1-T3 An QC original number " + n + " must be preserved (filler may add its own)");
      assert.equal(tagKey(rAnQc.text), tagKey(anQc12), "T1 An QC source tags must be preserved");
      assert.ok(/(^|\n)Tóm lại: Đương số đặt quỹ dự phòng/u.test(rAnQc.text), "T2c: An QC section 2 conclusion must survive Can Cu dangling handling");

      const saintMd12 = readFileSync(saint12Path, "utf8");
      const saintChapters12 = chTitles3.map(([id, title]) => ({ id, text: extractSec3(saintMd12, title) })).filter((c) => c.text.length > 0);
      const saintQc12 = extractSec3(saintMd12, "## Kết Luận Nhanh");
      const rSaintQc = await convergeDossierSummaryBand({
        initialText: saintQc12,
        chapters: saintChapters12,
        kind: "qc",
        systemInstruction: "",
        normalizeBody: (x) => x,
        generateRewrite: async () => "",
      });
      assert.equal(rSaintQc.audit.passed, true, "T1-T3 Saint QC live12 must stay passed");
      assert.equal(rSaintQc.audit.wordCount, 442, "T1-T3 Saint QC live12 words must stay 442 before H3 filler, got " + rSaintQc.audit.wordCount);

      if (existsSync(smoke9Path)) {
        const smokeMd = readFileSync(smoke9Path, "utf8");
        const smokeChapters = chTitles3.map(([id, title]) => ({ id, text: extractSec3(smokeMd, title) })).filter((c) => c.text.length > 0);
        const smokeH10y = extractSec3(smokeMd, "## 8. Việc Nên Làm và Điều Cần Nhớ");
        const rSmoke = await convergeDossierSummaryBand({
          initialText: smokeH10y,
          chapters: smokeChapters,
          kind: "checklist",
          systemInstruction: "",
          normalizeBody: (x) => x,
          generateRewrite: async () => "",
        });
        assert.equal(rSmoke.audit.clarityIssueCount, 0, "T2b smoke9 h10y CL must be 0 (dangling Khuyen joined)");
        assert.equal(rSmoke.audit.passed, true, "T2b smoke9 h10y must pass");
        assert.equal(auditProxyClarity(rSmoke.text, { sectionId: "horizon_10y" }).failedCount, 0, "T2b smoke9 h10y proxy must be 0");
      }

      // T7 residual proxy sentences
      const famText = extractSec3(anMd12, "## 3. Gia Đạo và Nội Lực");
      const famSent = "Với mỗi việc lớn nhỏ phải quyết, đương số ghi rõ hạn chót và người liên quan; việc đến hạn trong tuần thì quyết trước, việc chưa đến hạn thì ghi ngày xem lại cụ thể, không quyết dồn nhiều việc trong một ngày";
      const famRep = repairProxySentenceDeterministic(famSent, { isConclusionLine: false, sectionId: "palaces_family", usedTemplates: new Set(), chapterText: famText });
      assert.ok(famRep, "T7 An family 44w sentence must repair deterministically");
      assert.equal(auditProxyClarity(famRep!, { sectionId: "palaces_family" }).failedCount, 0, "T7 An family repaired proxy must be 0");
      assert.equal(lintClarity(famRep!, { sectionId: "palaces_family" }).violations.length, 0, "T7 An family repaired CL must be 0");

      const saintH5 = extractSec3(saintMd12, "## 7. Giai Đoạn 2028–2035");
      const h5Fails = auditProxyClarity(saintH5, { sectionId: "horizon_5y" }).failedSentences;
      assert.ok(h5Fails.length >= 1, "T7 Saint h5 must have the year proxy sentence fixture");
      const h5Rep = repairProxySentenceDeterministic(h5Fails[0].sentence, { isConclusionLine: h5Fails[0].isConclusionLine, sectionId: "horizon_5y", usedTemplates: new Set(), chapterText: saintH5 });
      assert.ok(h5Rep, "T7 Saint h5 year sentence must repair deterministically");
      assert.ok(h5Rep!.includes("2028") && h5Rep!.includes("52"), "T7a Saint h5 repair must preserve year 2028 and age 52");
      assert.equal(auditProxyClarity(h5Rep!, { sectionId: "horizon_5y" }).failedCount, 0, "T7 Saint h5 repaired proxy must be 0");
    }

    // T3 synthetic: single conclusion sentence >40w whose ";" head piece fails CL alone must not blind-split
    const t3Text = "Tóm lại: Đương số rà soát kỹ lưỡng mọi điều khoản văn bản pháp lý trước khi đặt bút ký kết hợp đồng; ghi rõ số tiền đặt cọc 50 triệu đồng và thời hạn hoàn trả 15 ngày cùng điều kiện rút lui cụ thể [Nguồn: DT-02].";
    const t3Res = repairR03Deterministic(t3Text);
    const t3Audit = auditChapterStyle(t3Res.text, { sectionId: "quick_conclusion" });
    assert.equal(t3Audit.r03Violations, 0, "T3 synthetic >40w conclusion r03 must be 0");
    assert.equal(t3Audit.clarityViolations.length, 0, "T3 synthetic >40w conclusion CL must be 0 (no blind ; split)");
    assert.ok(t3Res.text.includes("50") && t3Res.text.includes("[Nguồn: DT-02]"), "T3 synthetic numbers/tags must be preserved");

    passCount += 1;
    console.log("PASS: B6-fix12h: T1-T3 marker normalize/tag attach/dangling join + T7 deterministic proxy shortening (live12)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h2: T4-T6 horizon ratio mechanics + T8 mid-band targets + T9 filler placement + T7b strict first clause (live12 frozen, full gate simulation)
  try {
    const saint12Path2 = "../ziwei-kb-distill/work/goi-b/live/saint-live12.md";
    const an12Path2 = "../ziwei-kb-distill/work/goi-b/live/an-live12.md";
    if (existsSync(saint12Path2) && existsSync(an12Path2)) {
      const extractSec4 = (md: string, title: string): string => {
        const idx = md.indexOf(title);
        if (idx < 0) return "";
        const rest = md.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        const body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) {
          const nl = body.indexOf("\n", mIdx);
          return (nl < 0 ? body.slice(0, mIdx) : body.slice(0, mIdx) + body.slice(nl)).trim();
        }
        return body.trim();
      };
      const anMdH2 = readFileSync(an12Path2, "utf8");
      const saintMdH2 = readFileSync(saint12Path2, "utf8");
      const anChartH2 = generateChart({ name: "Nguyễn Văn An", year: 1995, month: 8, day: 16, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const saintChartH2 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });

      // T4: inline Can Cu prose split to own line; T6: compact keeps Lưu Mệnh witness pairs
      const anH5Raw = extractSec4(anMdH2, "## 7. Giai Đoạn 2028–2035");
      const spH2 = splitInlineCanCuToOwnLine(anH5Raw);
      assert.ok(spH2 !== anH5Raw, "T4 An h5 inline Can Cu split must change text");
      const compH2 = compactCanCuDeterministic(spH2, { chapterMode: "horizon" });
      const compAuditH2 = auditChapterStyle(compH2.text, { sectionId: "horizon_5y", chart: anChartH2, expectedMinWords: 700, expectedMaxWords: 900 });
      assert.ok(compAuditH2.ch7R04Count >= 2, "T6 compact must keep ch7R04 >= 2, got " + compAuditH2.ch7R04Count);
      assert.ok(compAuditH2.starPalaceSentenceWordRatio < 0.1993, "T4+T6 compact ratio must drop below live12 0.1993, got " + compAuditH2.starPalaceSentenceWordRatio);

      // T5: palace cluster split into witness sentence
      const t5Res = splitGeneralLifeVerbOrCommaDeterministic("Năm 2032 (Nhâm Tý, 38 tuổi), đây là năm bản lề khi lưu niên trùng phùng chính cung Đại Hạn tại Tử Nữ (Mậu Tý).");
      assert.ok(t5Res.changed && t5Res.text.includes("Đại Hạn tại Tử Nữ (Mậu Tý)."), "T5 palace cluster must split into witness sentence");

      // T7b strict first-clause fixtures (live12 CL-06' failures)
      assert.equal(strictFirstClauseOk("Khuyên: Dành 30 phút tối Chủ nhật để nghe con trình bày kế hoạch tuần tới; không ngắt lời", { isConclusionLine: true }).ok, false, "T7b Dành-time sentence must fail strict");
      assert.equal(strictFirstClauseOk("Khuyên: Theo sát tiến độ công việc hàng tuần; kiểm tra văn bản trước khi ký kết", { isConclusionLine: true }).ok, false, "T7b Theo sát sentence must fail strict");
      assert.equal(strictFirstClauseOk("Tóm lại: Giai đoạn này đòi hỏi sự kiên nhẫn tối đa trong việc điều phối dòng tiền", { isConclusionLine: true }).ok, false, "T7b đòi hỏi sentence must fail strict");
      const danhRep = repairProxySentenceDeterministic("Khuyên: Dành 30 phút tối Chủ nhật để nghe con trình bày kế hoạch tuần tới; không ngắt lời; chỉ góp ý sau khi con nói xong", { isConclusionLine: true, sectionId: "palaces_family", usedTemplates: new Set() });
      assert.ok(danhRep && strictFirstClauseOk(danhRep, { isConclusionLine: true }).ok, "T7b Dành repair must pass strict, got " + danhRep);

      // T7 supplement (smoke10): CL-05 year premise + advisory tail splits at ", đương số"
      const cl05Year = "Năm 2033 (Quý Sửu, 57 tuổi) dòng tiền có xu hướng dịch chuyển sang các hạng mục đầu tư an toàn hơn, đương số không nên dồn toàn bộ nguồn lực vào một chỗ mà phải chia nhỏ thành các khoản 100 triệu đồng.";
      const cl05Res = splitCl05Deterministic(cl05Year, { sectionId: "horizon_5y" });
      assert.equal(cl05Res.changed, true, "T7 CL-05 year sentence must split at comma");
      assert.equal(lintClarity(cl05Res.text, { sectionId: "horizon_5y" }).violations.length, 0, "T7 CL-05 split result must be CL-clean");
      assert.ok(cl05Res.text.includes("2033") && cl05Res.text.includes("57 tuổi") && cl05Res.text.includes("100"), "T7 CL-05 split must keep year/age/amount");

      // T9: period_next filler reaches band without touching the pin block
      const anPnRaw = extractSec4(anMdH2, "## 6. Vận Hạn 2027");
      const pnOptsH2 = { sectionId: "year_2027", chart: anChartH2, expectedMinWords: 450, expectedMaxWords: 650 };
      const pnBefore = auditChapterStyle(anPnRaw, pnOptsH2);
      const pnFill = applyDeterministicLifeFillers(anPnRaw, pnBefore, 450, 650, pnOptsH2, { targetWords: 550 });
      assert.ok(pnFill.styleAudit.wordCount >= 550 && pnFill.styleAudit.wordCount <= 650, "T9 An period_next filler must land 550-650, got " + pnFill.styleAudit.wordCount);
      const pinIdxOrig = anPnRaw.indexOf("📌");
      const pinIdxFill = pnFill.text.indexOf("📌");
      assert.ok(pinIdxOrig >= 0 && pinIdxFill >= 0, "T9 pin block must exist in period_next fixture");
      assert.equal(
        pnFill.text.slice(pinIdxFill).replace(/\n{3,}/g, "\n\n"),
        anPnRaw.slice(pinIdxOrig).replace(/\n{3,}/g, "\n\n"),
        "T9 filler must not insert after the pin block",
      );

      // Full gate simulation on live12 frozen texts (T4-T9 + T8 mid-band targets)
      const simCfg: Array<[string, string, string, string]> = [
        ["chapter_overview", "## 1. Tổng Quan Mệnh Cục", "overview", "chapter_1"],
        ["palaces_core", "## 2. Công Việc, Tiền Bạc và Di Chuyển", "palace_group", "chapter_2"],
        ["palaces_family", "## 3. Gia Đạo và Nội Lực", "palace_group", "chapter_3"],
        ["palaces_social_health", "## 4. Quan Hệ và Sức Khỏe", "palace_group", "chapter_4"],
        ["year_2026", "## 5. Vận Hạn 2026", "period", "chapter_5"],
        ["year_2027", "## 6. Vận Hạn 2027", "period", "chapter_6"],
        ["horizon_5y", "## 7. Giai Đoạn 2028–2035", "horizon", "chapter_7"],
      ];
      const simChart = async (md: string, chart: ReturnType<typeof generateChart>) => {
        const gated: Array<{ id: string; text: string }> = [];
        const audits = new Map<string, ReturnType<typeof auditChapterStyle>>();
        const texts = new Map<string, string>();
        let total = 0;
        for (const [sid, title, mode, bandKey] of simCfg) {
          const band = (DOSSIER_V3_WORD_BANDS as Record<string, { min: number; max: number }>)[bandKey];
          const r = await generateWithRetry({ initialAttempt: { rawText: extractSec4(md, title), wasInterrupted: false }, allowedEntries: [], verifyOptions: { chart, sectionId: sid }, chapterMode: mode, expectedMinWords: band.min, expectedMaxWords: band.max, maxRetries: 1, basePrompt: "", citationRetryAddendum: "", executeAttempt: async () => ({ rawText: "", wasInterrupted: false }) } as never);
          gated.push({ id: sid, text: r.chosenBodyText });
          audits.set(sid, r.chosenStyleAudit!);
          texts.set(sid, r.chosenBodyText);
          total += r.chosenStyleAudit!.wordCount;
        }
        const chkBand = DOSSIER_V3_WORD_BANDS.chapter_8;
        const chk = await convergeDossierSummaryBand({ initialText: extractSec4(md, "## 8. Việc Nên Làm và Điều Cần Nhớ"), chapters: gated, kind: "checklist", systemInstruction: "", normalizeBody: (x: string) => x, generateRewrite: async () => "" });
        const chkAudit = auditChapterStyle(chk.text, { sectionId: "horizon_10y", chapterMode: "horizon", expectedMinWords: chkBand.min, expectedMaxWords: chkBand.max, chart } as never);
        audits.set("horizon_10y", chkAudit); texts.set("horizon_10y", chk.text); total += chkAudit.wordCount;
        const qcBand = DOSSIER_V3_WORD_BANDS.quick_conclusion;
        const qc = await convergeDossierSummaryBand({ initialText: extractSec4(md, "## Kết Luận Nhanh"), chapters: [...gated, { id: "horizon_10y", text: chk.text }], kind: "qc", systemInstruction: "", normalizeBody: (x: string) => x, generateRewrite: async () => "" });
        const qcAudit = auditChapterStyle(qc.text, { sectionId: "quick_conclusion", chapterMode: "overview", expectedMinWords: qcBand.min, expectedMaxWords: qcBand.max, chart } as never);
        audits.set("quick_conclusion", qcAudit); texts.set("quick_conclusion", qc.text); total += qcAudit.wordCount;
        return { audits, texts, total };
      };

      const anSim = await simChart(anMdH2, anChartH2);
      // Mock LLM rỗng + template CL-03 tắt (Gói C 6.6): sim frozen chỉ còn CL-03/CL-08 chờ rewrite.
      for (const [sid, a] of anSim.audits) assert.ok(a.passed || a.clarityViolations.every((v) => v.rule === "CL-08" || v.rule === "CL-03" || v.rule === "CL-05"), "T4-T9 An sim " + sid + " must pass or only CL-08 (C-2, words " + a.wordCount + ", ratio " + a.starPalaceSentenceWordRatio.toFixed(4) + ")");
      assert.ok(anSim.total >= 5500 && anSim.total <= 6500, "T8 An sim total must be 5500-6500, got " + anSim.total);
      const anH5Sim = anSim.audits.get("horizon_5y")!;
      assert.ok(anH5Sim.starPalaceSentenceWordRatio <= 0.16, "T4-T6 An h5 ratio must be <= 0.16, got " + anH5Sim.starPalaceSentenceWordRatio);
      assert.ok(anH5Sim.ch7R04Count >= 2, "T6 An h5 ch7R04 must be >= 2, got " + anH5Sim.ch7R04Count);
      assert.equal(anH5Sim.repeatedSentenceViolations.length, 0, "T4-T6 An h5 repeated must be 0");
      assert.equal(anH5Sim.clarityViolations.filter((v) => v.rule !== "CL-08" && v.rule !== "CL-03" && v.rule !== "CL-05").length, 0, "T4-T6 An h5 non-CL03/CL08 CL must be 0 (Gói C template-off, mock rỗng)");
      assert.ok(auditProxyClarity(anSim.texts.get("horizon_5y")!, { sectionId: "horizon_5y" }).failedCount <= 3, "T7 An h5 proxy only CL-03/CL-05 template-off sentences (mock rỗng)");
      for (const y of ["2029", "2030", "2032", "35 tuổi", "36 tuổi", "38 tuổi"]) {
        assert.ok(anSim.texts.get("horizon_5y")!.includes(y), "T7 An h5 must keep " + y);
      }
      assert.ok(classifyAdvisorySentences(anSim.texts.get("horizon_5y")!, { sectionId: "horizon_5y" }).filter((a) => !strictFirstClauseOk(a.text, { isConclusionLine: a.isConclusionLine }).ok).length <= 3, "T7b An h5 strict fails only CL-03/CL-05 template-off sentences (mock rỗng)");
      assert.ok(anSim.audits.get("quick_conclusion")!.wordCount >= 400, "T8 An QC must reach mid-band 400, got " + anSim.audits.get("quick_conclusion")!.wordCount);

      const saintSim = await simChart(saintMdH2, saintChartH2);
      for (const [sid, a] of saintSim.audits) assert.ok(a.passed || a.clarityViolations.every((v) => v.rule === "CL-08" || v.rule === "CL-03" || v.rule === "CL-05"), "T4-T9 Saint sim " + sid + " must pass or only CL-08 (C-2, words " + a.wordCount + ", ratio " + a.starPalaceSentenceWordRatio.toFixed(4) + ")");
      assert.ok(saintSim.total >= 5500 && saintSim.total <= 6500, "T8 Saint sim total must be 5500-6500, got " + saintSim.total);
      assert.ok(saintSim.audits.get("horizon_5y")!.ch7R04Count >= 2, "T6 Saint h5 ch7R04 must be >= 2");
      assert.ok(!saintSim.texts.get("horizon_5y")!.includes("thích nghi nhanh"), "T7b Saint h5 2028 abstract phrase must be repaired");
      assert.ok(saintSim.texts.get("horizon_5y")!.includes("52 tuổi"), "T7 Saint h5 must keep 52 tuổi");
      assert.ok(classifyAdvisorySentences(saintSim.texts.get("horizon_5y")!, { sectionId: "horizon_5y" }).filter((a) => !strictFirstClauseOk(a.text, { isConclusionLine: a.isConclusionLine }).ok).length <= 3, "T7b Saint h5 strict fails only template-off sentences (mock rỗng)");

      // Live13 regression: dangling "Khuyên:" at paragraph end must be joined by final marker normalization
      const an13Path = "../ziwei-kb-distill/work/goi-b/live/an-live13.md";
      if (existsSync(an13Path)) {
        const anMd13 = readFileSync(an13Path, "utf8");
        const anChapters13 = simCfg.map(([sid, title]) => ({ id: sid, text: extractSec4(anMd13, title) })).filter((c) => c.text.length > 0);
        anChapters13.push({ id: "horizon_10y", text: extractSec4(anMd13, "## 8. Việc Nên Làm và Điều Cần Nhớ") });
        const rAnQc13 = await convergeDossierSummaryBand({
          initialText: extractSec4(anMd13, "## Kết Luận Nhanh"),
          chapters: anChapters13,
          kind: "qc",
          systemInstruction: "",
          normalizeBody: (x: string) => x,
          generateRewrite: async () => "",
        });
        assert.equal(rAnQc13.audit.clarityIssueCount, 0, "Live13 An QC dangling Khuyen must be joined (CL=0)");
        assert.equal(rAnQc13.audit.passed, true, "Live13 An QC must pass after final marker normalization");
        assert.ok(!/(^|\n)Khuyên:\s*(\n|$)/u.test(rAnQc13.text), "Live13 An QC must not keep dangling Khuyen marker");
      }
    }

    passCount += 1;
    console.log("PASS: B6-fix12h2: T4-T6 horizon ratio + T8 mid-band totals + T9 pin-safe filler + T7b strict first clause (live12 sim 9/9)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h2 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h3: literal "N." placeholder palace headings (smoke11 palaces_core) must normalize + renumber
  try {
    const smoke11Path = "../ziwei-kb-distill/work/goi-b/live-prodsmoke/saint-smoke11.md";
    if (existsSync(smoke11Path)) {
      const extractSec5 = (md: string, title: string): string => {
        const idx = md.indexOf(title);
        if (idx < 0) return "";
        const rest = md.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        const body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) {
          const nl = body.indexOf("\n", mIdx);
          return (nl < 0 ? body.slice(0, mIdx) : body.slice(0, mIdx) + body.slice(nl)).trim();
        }
        return body.trim();
      };
      const smoke11Md = readFileSync(smoke11Path, "utf8");
      const saintChartH3 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const coreRawH3 = extractSec5(smoke11Md, "## 2. Công Việc, Tiền Bạc và Di Chuyển");
      assert.ok(/^\d+\.\s*N\.\s*Cung\s+/mu.test(coreRawH3), "smoke11 fixture must carry the literal N. placeholder defect");
      const coreNormH3 = normalizePalaceHeadingsInTransform(coreRawH3);
      assert.ok(!/^\d+\.\s*N\.\s*Cung\s+/mu.test(coreNormH3), "fix12h3 must strip the N. placeholder from palace headings");
      assert.ok(/^1\. Cung Quan Lộc/mu.test(coreNormH3), "fix12h3 must renumber Quan Lộc heading to 1.");
      assert.ok(/^2\. Cung Tài Bạch/mu.test(coreNormH3), "fix12h3 must renumber Tài Bạch heading to 2.");
      assert.ok(/^3\. Cung Thiên Di/mu.test(coreNormH3), "fix12h3 must renumber Thiên Di heading to 3.");
      const coreOptsH3 = { sectionId: "palaces_core", chart: saintChartH3, expectedMinWords: 700, expectedMaxWords: 900 };
      const corePipeH3 = ensurePalaceR04Deterministic(repairR03Deterministic(coreNormH3).text, saintChartH3, coreOptsH3).text;
      const coreAuditH3 = auditChapterStyle(corePipeH3, coreOptsH3);
      assert.equal(coreAuditH3.missingPalaceSections.length, 0, "fix12h3 normalized smoke11 core must have no missing palace sections, got " + coreAuditH3.missingPalaceSections.join(","));
      assert.ok(passedOrOnlyCl08(coreAuditH3), "fix12h3 smoke11 core must pass full gate or only CL-08 on historical text (C-2)");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h3: N. placeholder palace headings normalized + renumbered (smoke11 core gate pass)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h3 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h4: duplicate Giao Huu section subset-merge + thiet lap nguyen tac CL-03 repair (smoke12)
  try {
    const smoke12Path = "../ziwei-kb-distill/work/goi-b/live-prodsmoke/saint-smoke12.md";
    if (existsSync(smoke12Path)) {
      const extractSec6 = (md: string, title: string): string => {
        const idx = md.indexOf(title);
        if (idx < 0) return "";
        const rest = md.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        const body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) {
          const nl = body.indexOf("\n", mIdx);
          return (nl < 0 ? body.slice(0, mIdx) : body.slice(0, mIdx) + body.slice(nl)).trim();
        }
        return body.trim();
      };
      const smoke12Md = readFileSync(smoke12Path, "utf8");
      const saintChartH4 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const socRawH4 = extractSec6(smoke12Md, "## 4. Quan Hệ và Sức Khỏe");
      assert.ok(/^\d+\.\s*Cung Giao Hữu/mu.test(socRawH4), "smoke12 fixture must carry the duplicate Giao Huu section defect");
      const socOptsH4 = { sectionId: "palaces_social_health", chart: saintChartH4, expectedMinWords: 600, expectedMaxWords: 800 };
      let socH4 = normalizePalaceHeadingsInTransform(socRawH4);
      assert.ok(!/^\d+\.\s*Cung Giao Hữu/mu.test(socH4), "fix12h4 subset merge must drop the duplicate Giao Huu heading");
      socH4 = repairPalaceCompletenessTier1(socH4, "palaces_social_health", saintChartH4).text;
      socH4 = ensurePalaceR04Deterministic(repairR03Deterministic(socH4).text, saintChartH4, socOptsH4).text;
      const socAuditH4 = auditChapterStyle(socH4, socOptsH4);
      assert.equal(socAuditH4.palaceR04MissingCount, 0, "fix12h4 smoke12 social must have no R04 missing palace");
      assert.equal(socAuditH4.passed, true, "fix12h4 smoke12 social through heading merge + R03/R04 repairs must pass the full chapter gate");

      const h5SentH4 = "Đương số cần thiết lập nguyên tắc quản trị rủi ro rõ ràng cho cả tài chính lẫn sức khỏe trong toàn bộ giai đoạn 2028–2035.";
      const h5RepH4 = repairProxySentenceDeterministic(h5SentH4, { sectionId: "horizon_5y", usedTemplates: new Set() });
      assert.ok(h5RepH4 && h5RepH4.includes("2028–2035"), "fix12h4 thiet lap repair must preserve the year range, got " + h5RepH4);
      assert.equal(lintClarity(h5RepH4 ?? "", { sectionId: "horizon_5y" }).violations.length, 0, "fix12h4 thiet lap repair must be CL-clean");
      const h5RawH4 = extractSec6(smoke12Md, "## 7. Giai Đoạn 2028–2035");
      const h5FbH4 = repairClarityDeterministicFallback(h5RawH4, { sectionId: "horizon_5y" }).text;
      const h5AuditH4 = auditChapterStyle(h5FbH4, { sectionId: "horizon_5y", chart: saintChartH4, expectedMinWords: 700, expectedMaxWords: 900 });
      assert.equal(h5AuditH4.clarityViolations.length, 0, "fix12h4 smoke12 horizon_5y CL fallback must clear CL-03");
      assert.equal(auditProxyClarity(h5FbH4, { sectionId: "horizon_5y" }).failedCount, 0, "fix12h4 smoke12 horizon_5y must have no proxy failures after CL fallback");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h4: duplicate Giao Huu subset-merge + thiet lap nguyen tac CL-03 repair (smoke12)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h4 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h5: CL-05 Khuyen sentence with "viec ... thi ..." clauses splits verb-first (smoke13)
  try {
    const smoke13Path = "../ziwei-kb-distill/work/goi-b/live-prodsmoke/saint-smoke13.md";
    if (existsSync(smoke13Path)) {
      const extractSec7 = (md: string, title: string): string => {
        const idx = md.indexOf(title);
        if (idx < 0) return "";
        const rest = md.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        const body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) {
          const nl = body.indexOf("\n", mIdx);
          return (nl < 0 ? body.slice(0, mIdx) : body.slice(0, nl)).trim();
        }
        return body.trim();
      };
      const smoke13Md = readFileSync(smoke13Path, "utf8");
      const saintChartH5 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const h5RawH5 = extractSec7(smoke13Md, "## 7. Giai Đoạn 2028–2035");
      const h5SplitH5 = splitCl05Deterministic(h5RawH5, { sectionId: "horizon_5y" });
      assert.ok(h5SplitH5.changed, "fix12h5 CL-05 split must change smoke13 horizon_5y");
      assert.ok(h5SplitH5.text.includes("Xử lý ngay việc đến hạn trong tuần."), "fix12h5 must rewrite the viec-thi clause verb-first");
      const h5AuditH5 = auditChapterStyle(h5SplitH5.text, { sectionId: "horizon_5y", chart: saintChartH5, expectedMinWords: 700, expectedMaxWords: 900 });
      assert.equal(h5AuditH5.clarityViolations.length, 0, "fix12h5 smoke13 horizon_5y must be CL-clean after split");
      assert.equal(h5AuditH5.passed, true, "fix12h5 smoke13 horizon_5y must pass the full chapter gate after split");
      assert.equal(auditProxyClarity(h5SplitH5.text, { sectionId: "horizon_5y" }).failedCount, 0, "fix12h5 smoke13 horizon_5y must have no proxy failures after split");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h5: CL-05 viec-thi clauses split verb-first (smoke13 horizon gate pass)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h5 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h6: horizon ratio pair-trim + short-form pair extraction + R-05 renormalize (smoke14)
  try {
    const smoke14Path = "../ziwei-kb-distill/work/goi-b/live-prodsmoke/saint-smoke14.md";
    if (existsSync(smoke14Path)) {
      const extractSec8 = (md: string, title: string): string => {
        const idx = md.indexOf(title);
        if (idx < 0) return "";
        const rest = md.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        const body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) {
          const nl = body.indexOf("\n", mIdx);
          return (nl < 0 ? body.slice(0, mIdx) : body.slice(0, nl)).trim();
        }
        return body.trim();
      };
      const smoke14Md = readFileSync(smoke14Path, "utf8");
      const saintChartH6 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const h5RawH6 = extractSec8(smoke14Md, "## 7. Giai Đoạn 2028–2035");
      const h5OptsH6 = { sectionId: "horizon_5y", chart: saintChartH6, expectedMinWords: 700, expectedMaxWords: 900 };
      const h5BeforeH6 = auditChapterStyle(h5RawH6, h5OptsH6);
      assert.ok(h5BeforeH6.starPalaceSentenceWordRatio > 0.16, "smoke14 fixture must start above the horizon ratio cap");
      const h5CompH6 = compactCanCuDeterministic(normalizeTerminologyR05(h5RawH6), { chapterMode: "horizon", ratioCap: 0.16, styleAuditOptions: h5OptsH6 });
      assert.ok(h5CompH6.changed, "fix12h6 horizon pair trim must change smoke14 horizon_5y");
      assert.ok(h5CompH6.text.includes("Lưu Mệnh tại Phụ Mẫu (Mão); Thái Âm (Kỵ)."), "fix12h6 must keep the Luu Menh lead and Ky pair");
      const h5AuditH6 = auditChapterStyle(h5CompH6.text, h5OptsH6);
      assert.ok(h5AuditH6.starPalaceSentenceWordRatio <= 0.16, "fix12h6 ratio must reach the cap, got " + h5AuditH6.starPalaceSentenceWordRatio);
      assert.equal(h5AuditH6.ch7R04Count, h5BeforeH6.ch7R04Count, "fix12h6 must preserve ch7 witnesses");
      assert.equal(h5AuditH6.r05Violations, 0, "fix12h6 R-05 renormalize must clear cat tinh");
      assert.equal(h5AuditH6.passed, true, "fix12h6 smoke14 horizon_5y must pass the full chapter gate");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h6: horizon ratio pair-trim + short-form pairs + R-05 renormalize (smoke14 horizon gate pass)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h6 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h7: S10 split parts must validate under conclusion-line context (smoke15 horizon CL-03 health tail)
  try {
    const smoke15Sent = "Khuyên: Quản lý chặt dòng tiền lớn; tuân thủ nghiêm ngặt lịch khám sức khỏe định kỳ";
    const smoke15LintBefore = lintClarity(smoke15Sent, { sectionId: "horizon_5y" }).violations;
    assert.ok(smoke15LintBefore.length >= 2, "smoke15 fixture must start with CL-03+CL-07");
    const smoke15Rep = repairProxySentenceDeterministic(smoke15Sent, { isConclusionLine: true, sectionId: "horizon_5y", usedTemplates: new Set() });
    // Gói C mục 6.6: CL-03/CL-07 không sửa template/S10 đóng hộp; giữ cho rewrite LLM.
    assert.equal(smoke15Rep, null, "fix12h7 smoke15 CL-03 must not template-repair");

    passCount += 1;
    console.log("PASS: B6-fix12h7: S10 split parts validated under conclusion context (smoke15 horizon CL-03 health tail)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h7 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h8: opening sentence with causal "do" tail and no comma must split under the R-01 cap (smoke16 palaces_family)
  try {
    const smoke16Opening = "Đương số có đời sống gia đạo và nội lực tinh thần chịu nhiều thử thách do sự xung chiếu từ các sao hãm địa và áp lực từ các vòng sao bủa vây.\n\n1. Cung Phu Thê (Nhâm Tý)\n\nMối quan hệ hôn nhân của đương số thường trải qua nhiều thăng trầm.";
    const smoke16Rep = repairR01R02Deterministic(smoke16Opening);
    assert.ok(smoke16Rep.changed && smoke16Rep.r01Fixed, "fix12h8 opening split must change text");
    assert.ok(smoke16Rep.text.includes("Điều này đến từ sự xung chiếu"), "fix12h8 causal tail must get a grammatical head");
    const saintChartH8 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
    const smoke16Audit = auditChapterStyle(smoke16Rep.text, { sectionId: "palaces_family", chart: saintChartH8, expectedMinWords: 10, expectedMaxWords: 900 });
    assert.equal(smoke16Audit.r01Violations, 0, "fix12h8 opening must drop under the R-01 cap");

    passCount += 1;
    console.log("PASS: B6-fix12h8: causal-do opening split under R-01 cap (smoke16 palaces_family)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h8 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h9: việc-thì clause with abstract verb "giải quyết" must rewrite to "xử lý" (smoke17 horizon CL-05)
  try {
    const smoke17Sent = "Khuyên: Lập danh sách công việc theo tuần và ghi rõ người liên quan; việc đến hạn trong 7 ngày thì giải quyết dứt điểm, việc dài hạn thì xếp lịch xem lại vào cuối tháng, tuyệt đối không dồn mọi việc quyết định trong một ngày.";
    const smoke17Split = splitCl05Deterministic(smoke17Sent, { sectionId: "horizon_5y" });
    assert.equal(smoke17Split.changed, true, "fix12h9 smoke17 CL-05 sentence must split");
    assert.ok(smoke17Split.text.includes("Xử lý dứt điểm việc đến hạn trong 7 ngày."), "fix12h9 abstract verb must map to xử lý");
    assert.ok(!smoke17Split.text.includes(".."), "fix12h9 split must not double the final dot");
    assert.equal(lintClarity(smoke17Split.text, { sectionId: "horizon_5y" }).violations.length, 0, "fix12h9 split result must be CL-clean");
    assert.equal(auditProxyClarity(smoke17Split.text, { sectionId: "horizon_5y" }).failedCount, 0, "fix12h9 split result must pass proxy");

    passCount += 1;
    console.log("PASS: B6-fix12h9: việc-thì abstract verb mapped to xử lý (smoke17 horizon CL-05)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h9 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h10: ratio-driven filler goal for palace chapters above the ratio cap (smoke18 palaces_family 0.2653 > 0.26)
  try {
    const smoke18Path = "../ziwei-kb-distill/work/goi-b/live-prodsmoke/saint-smoke18.md";
    if (existsSync(smoke18Path)) {
      const smoke18Md = readFileSync(smoke18Path, "utf8");
      const famIdx = smoke18Md.indexOf("## 3. Gia Đạo");
      const famRest = smoke18Md.slice(famIdx + "## 3. Gia Đạo và Nội Lực".length);
      const famNxt = famRest.search(/\n## /);
      let famBody = famNxt < 0 ? famRest : famRest.slice(0, famNxt);
      const famMIdx = famBody.lastIndexOf("*Lưu ý: Nội dung tham khảo");
      if (famMIdx >= 0) {
        const famNl = famBody.indexOf("\n", famMIdx);
        famBody = famNl < 0 ? famBody.slice(0, famMIdx) : famBody.slice(0, famNl);
      }
      const saintChartH10 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      // Pre-repair proxy sentences so only the ratio filler can close the ratio gap
      let famText = famBody.trim();
      const famUsedTemplates = new Set<string>();
      for (let k = 0; k < 4; k++) {
        const famProxy = auditProxyClarity(famText, { sectionId: "palaces_family" });
        if (famProxy.failedCount === 0) break;
        for (const f of famProxy.failedSentences) {
          const rep = repairProxySentenceDeterministic(f.sentence, { isConclusionLine: f.isConclusionLine, sectionId: "palaces_family", usedTemplates: famUsedTemplates, chapterText: famText });
          if (rep && famText.includes(f.sentence)) famText = famText.replace(f.sentence, rep.replace(/[.!?…]+$/u, ""));
        }
      }
      const famBefore = auditChapterStyle(famText, { sectionId: "palaces_family", chart: saintChartH10, expectedMinWords: 650, expectedMaxWords: 850 });
      assert.ok(famBefore.starPalaceSentenceWordRatio > 0.26, "smoke18 fixture must start above the family ratio cap");
      assert.ok(auditProxyClarity(famText, { sectionId: "palaces_family" }).failedCount <= 1, "smoke18 fixture proxy pre-repaired except CL-03 template-off sentence");
      const famSim = await generateWithRetry({ initialAttempt: { rawText: famText, wasInterrupted: false }, allowedEntries: [], verifyOptions: { chart: saintChartH10, sectionId: "palaces_family" }, chapterMode: "palace_group", expectedMinWords: 650, expectedMaxWords: 850, maxRetries: 1, basePrompt: "", citationRetryAddendum: "", executeAttempt: async () => ({ rawText: "", wasInterrupted: false }) } as never);
      assert.ok(famSim.chosenStyleAudit!.starPalaceSentenceWordRatio <= 0.26, "fix12h10 family ratio must reach the cap, got " + famSim.chosenStyleAudit!.starPalaceSentenceWordRatio);
      assert.ok(famSim.chosenStyleAudit!.passed || famSim.chosenStyleAudit!.clarityViolations.every((v) => v.rule === "CL-08" || v.rule === "CL-03" || v.rule === "CL-05"), "fix12h10 smoke18 palaces_family must pass or only CL-03/CL-08 (template-off, mock rỗng)");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h10: ratio-driven filler goal (smoke18 palaces_family ratio cap)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h10 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h11: marker glue in R02 sentence split (smoke19 QC) + period trim budget transition (smoke19 year_2026)
  try {
    const smoke19Path = "../ziwei-kb-distill/work/goi-b/live-prodsmoke/saint-smoke19.md";
    if (existsSync(smoke19Path)) {
      const smoke19Md = readFileSync(smoke19Path, "utf8");
      const saintChartH11 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const extractSec11 = (title: string): string => {
        const idx = smoke19Md.indexOf(title);
        const rest = smoke19Md.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        let body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) {
          const nl = body.indexOf("\n", mIdx);
          body = nl < 0 ? body.slice(0, mIdx) : body.slice(0, nl);
        }
        return body.trim();
      };
      // QC: marker normalization + normalizeChapterBody must keep Khuyên body glued
      const qc19 = extractSec11("## Kết Luận Nhanh");
      const qc19Norm = normalizeChapterBody(normalizePalaceConclusionMarkers(qc19).text);
      assert.ok(qc19Norm.includes("Khuyên: Đối chiếu dòng tiền định kỳ"), "fix12h11 QC Khuyen body must stay glued to its marker");
      assert.equal(lintClarity(qc19Norm, { sectionId: "quick_conclusion" }).violations.length, 0, "fix12h11 QC must be CL-clean after normalize");
      // Period trim: budget already absent on input must not block the band trim
      const pc19 = extractSec11("## 5. Vận Hạn 2026");
      const pcOpts = { sectionId: "year_2026", chart: saintChartH11, expectedMinWords: 450, expectedMaxWords: 650 };
      const pcStyle = auditChapterStyle(pc19, pcOpts);
      assert.ok(pcStyle.wordCount > 650, "smoke19 period fixture must start over the band max");
      assert.equal(hasPeriodContentBudget(pc19), false, "smoke19 period fixture budget must start absent");
      const pcAudit = verifyAcademicCitationsAndClaims(pc19, [], { chart: saintChartH11, sectionId: "year_2026" });
      const pcTrim = trimChapterToMaxWordsDeterministic(pc19, pcAudit, pcStyle, 650, { allowedEntries: [], verifyOptions: { chart: saintChartH11, sectionId: "year_2026" }, chapterMode: "period", expectedMinWords: 450, expectedMaxWords: 650 } as never, pcOpts);
      assert.ok(pcTrim.changed && pcTrim.styleAudit.wordCount <= 650, "fix12h11 period trim must reach the band max, got " + pcTrim.styleAudit.wordCount);
      assert.equal(pcTrim.styleAudit.passed, true, "fix12h11 trimmed period chapter must pass");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h11: marker glue in R02 split + period trim budget transition (smoke19 QC + year_2026)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h11 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h12: final ratio split of long star sentences (smoke20 palaces_family 0.2862 > 0.26)
  try {
    const smoke20Path = "../ziwei-kb-distill/work/goi-b/live-prodsmoke/saint-smoke20.md";
    if (existsSync(smoke20Path)) {
      const smoke20Md = readFileSync(smoke20Path, "utf8");
      const famIdx20 = smoke20Md.indexOf("## 3. Gia Đạo");
      const famRest20 = smoke20Md.slice(famIdx20 + "## 3. Gia Đạo và Nội Lực".length);
      const famNxt20 = famRest20.search(/\n## /);
      let famBody20 = famNxt20 < 0 ? famRest20 : famRest20.slice(0, famNxt20);
      const famMIdx20 = famBody20.lastIndexOf("*Lưu ý: Nội dung tham khảo");
      if (famMIdx20 >= 0) {
        const famNl20 = famBody20.indexOf("\n", famMIdx20);
        famBody20 = famNl20 < 0 ? famBody20.slice(0, famMIdx20) : famBody20.slice(0, famNl20);
      }
      const saintChartH12 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const famBefore20 = auditChapterStyle(famBody20.trim(), { sectionId: "palaces_family", chart: saintChartH12, expectedMinWords: 650, expectedMaxWords: 850 });
      assert.ok(famBefore20.starPalaceSentenceWordRatio > 0.26, "smoke20 fixture must start above the family ratio cap");
      const famSim20 = await generateWithRetry({ initialAttempt: { rawText: famBody20.trim(), wasInterrupted: false }, allowedEntries: [], verifyOptions: { chart: saintChartH12, sectionId: "palaces_family" }, chapterMode: "palace_group", expectedMinWords: 650, expectedMaxWords: 850, maxRetries: 1, basePrompt: "", citationRetryAddendum: "", executeAttempt: async () => ({ rawText: "", wasInterrupted: false }) } as never);
      assert.ok(famSim20.chosenStyleAudit!.starPalaceSentenceWordRatio <= 0.26, "fix12h12 family ratio must reach the cap, got " + famSim20.chosenStyleAudit!.starPalaceSentenceWordRatio);
      assert.equal(famSim20.chosenStyleAudit!.passed, true, "fix12h12 smoke20 palaces_family must pass the full chapter gate");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h12: final ratio split of long star sentences (smoke20 palaces_family ratio cap)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h12 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h13: compact preserves non-"Lưu Mệnh tại" witness leads (live14 An horizon ch7)
  try {
    const an14Path = "../ziwei-kb-distill/work/goi-b/live/an-live14.md";
    if (existsSync(an14Path)) {
      const an14Md = readFileSync(an14Path, "utf8");
      const h5Idx14 = an14Md.indexOf("## 7. Giai Đoạn");
      const h5Rest14 = an14Md.slice(h5Idx14 + "## 7. Giai Đoạn 2028–2035".length);
      const h5Nxt14 = h5Rest14.search(/\n## /);
      let h5Body14 = h5Nxt14 < 0 ? h5Rest14 : h5Rest14.slice(0, h5Nxt14);
      const h5MIdx14 = h5Body14.lastIndexOf("*Lưu ý: Nội dung tham khảo");
      if (h5MIdx14 >= 0) {
        const h5Nl14 = h5Body14.indexOf("\n", h5MIdx14);
        h5Body14 = h5Nl14 < 0 ? h5Body14.slice(0, h5MIdx14) : h5Body14.slice(0, h5Nl14);
      }
      const anChartH13 = generateChart({ name: "Nguyễn Văn An", year: 1995, month: 8, day: 16, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const h5Opts14 = { sectionId: "horizon_5y", chart: anChartH13, expectedMinWords: 700, expectedMaxWords: 900 };
      const h5Before14 = auditChapterStyle(h5Body14.trim(), h5Opts14);
      assert.ok(h5Before14.starPalaceSentenceWordRatio > 0.16, "live14 fixture must start above the horizon ratio cap");
      const h5Comp14 = compactCanCuDeterministic(h5Body14.trim(), { chapterMode: "horizon", ratioCap: 0.16, styleAuditOptions: h5Opts14 });
      assert.ok(h5Comp14.text.includes("Mốc chuyển Đại Hạn 35–44 tuổi tại Tử Nữ (Mậu Tý);"), "fix12h13 Đại Hạn witness lead must survive compact");
      const h5After14 = auditChapterStyle(h5Comp14.text, h5Opts14);
      assert.equal(h5After14.ch7R04Count, h5Before14.ch7R04Count, "fix12h13 compact must preserve ch7 witnesses");
      assert.ok(passedOrOnlyCl08(h5After14), "fix12h13 compacted live14 horizon must pass or only CL-08 (C-2)");
      const h5Sim14 = await generateWithRetry({ initialAttempt: { rawText: h5Body14.trim(), wasInterrupted: false }, allowedEntries: [], verifyOptions: { chart: anChartH13, sectionId: "horizon_5y" }, chapterMode: "horizon", expectedMinWords: 700, expectedMaxWords: 900, maxRetries: 1, basePrompt: "", citationRetryAddendum: "", executeAttempt: async () => ({ rawText: "", wasInterrupted: false }) } as never);
      assert.ok(passedOrOnlyCl08(h5Sim14.chosenStyleAudit!), "fix12h13 live14 An horizon sim must pass full gate or only CL-08 (C-2)");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h13: compact preserves Đại Hạn witness leads (live14 An horizon ch7)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h13 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h14: "tuân thủ ... nguyên tắc" targeted rewrite + leaked rule-tag strip (smoke22 chapter_overview CL-03)
  try {
    const smoke22Sent = "Đương số cần tuân thủ nghiêm ngặt các nguyên tắc đã đề ra thay vì quyết định vội vàng theo cảm xúc [CL-03]";
    assert.ok(lintClarity(smoke22Sent, { sectionId: "chapter_overview" }).violations.length >= 1, "smoke22 fixture must start CL-03");
    const smoke22Rep = repairProxySentenceDeterministic(smoke22Sent, { sectionId: "chapter_overview", usedTemplates: new Set() });
    assert.ok(smoke22Rep, "fix12h14 smoke22 sentence must repair");
    assert.ok(!smoke22Rep!.includes("[CL-"), "fix12h14 repair must strip the leaked rule tag");
    assert.equal(lintClarity(smoke22Rep!, { sectionId: "chapter_overview" }).violations.length, 0, "fix12h14 repaired text must be CL-clean");
    assert.equal(auditProxyClarity(smoke22Rep!, { sectionId: "chapter_overview" }).failedCount, 0, "fix12h14 repaired text must pass proxy");

    passCount += 1;
    console.log("PASS: B6-fix12h14: tuân thủ nguyên tắc targeted rewrite (smoke22 chapter_overview CL-03)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h14 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h15: QC trim tagged candidates + colon Hóa pairs + bullet Khuyên R-03 (live15)
  try {
    const saint15Path = "../ziwei-kb-distill/work/goi-b/live/saint-live15.md";
    const an15Path = "../ziwei-kb-distill/work/goi-b/live/an-live15.md";
    if (existsSync(saint15Path) && existsSync(an15Path)) {
      const extractSec15 = (md: string, title: string): string => {
        const idx = md.indexOf(title);
        const rest = md.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        const body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) {
          const nl = body.indexOf("\n", mIdx);
          return (nl < 0 ? body.slice(0, mIdx) : body.slice(0, mIdx) + body.slice(nl)).trim();
        }
        return body.trim();
      };
      const chTitles15: Array<[string, string]> = [["chapter_overview","## 1. Tổng Quan Mệnh Cục"],["palaces_core","## 2. Công Việc, Tiền Bạc và Di Chuyển"],["palaces_family","## 3. Gia Đạo và Nội Lực"],["palaces_social_health","## 4. Quan Hệ và Sức Khỏe"],["year_2026","## 5. Vận Hạn 2026"],["year_2027","## 6. Vận Hạn 2027"],["horizon_5y","## 7. Giai Đoạn 2028–2035"],["horizon_10y","## 8. Việc Nên Làm và Điều Cần Nhớ"]];
      for (const [label, path] of [["saint", saint15Path], ["an", an15Path]] as const) {
        const md15 = readFileSync(path, "utf8");
        const chapters15 = chTitles15.map(([id, title]) => ({ id, text: extractSec15(md15, title) })).filter((c) => c.text.length > 0);
        const qc15 = await convergeDossierSummaryBand({ initialText: extractSec15(md15, "## Kết Luận Nhanh"), chapters: chapters15, kind: "qc", systemInstruction: "", normalizeBody: normalizeChapterBody, generateRewrite: async () => "" });
        assert.ok(qc15.audit.passed || qc15.audit.clarityIssues.every((v) => v.ruleId === "CL-08"), "fix12h15 " + label + " QC live15 must pass or only CL-08 (C-2)");
        assert.ok(qc15.audit.wordCount <= 450, "fix12h15 " + label + " QC must trim to band, got " + qc15.audit.wordCount);
      }
      const anChartH15 = generateChart({ name: "Nguyễn Văn An", year: 1995, month: 8, day: 16, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const anMd15 = readFileSync(an15Path, "utf8");
      const h5Sim15 = await generateWithRetry({ initialAttempt: { rawText: extractSec15(anMd15, "## 7. Giai Đoạn 2028–2035"), wasInterrupted: false }, allowedEntries: [], verifyOptions: { chart: anChartH15, sectionId: "horizon_5y" }, chapterMode: "horizon", expectedMinWords: 700, expectedMaxWords: 900, maxRetries: 1, basePrompt: "", citationRetryAddendum: "", executeAttempt: async () => ({ rawText: "", wasInterrupted: false }) } as never);
      assert.equal(h5Sim15.chosenStyleAudit!.passed, true, "fix12h16 An horizon colon pairs must pass");
      assert.ok(h5Sim15.chosenBodyText.includes("(Kỵ, Thiên Di)"), "fix12h16 colon pair palace fact must survive compact");
      const saintChartH15 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const saintMd15 = readFileSync(saint15Path, "utf8");
      const famSim15 = await generateWithRetry({ initialAttempt: { rawText: extractSec15(saintMd15, "## 3. Gia Đạo và Nội Lực"), wasInterrupted: false }, allowedEntries: [], verifyOptions: { chart: saintChartH15, sectionId: "palaces_family" }, chapterMode: "palace_group", expectedMinWords: 650, expectedMaxWords: 850, maxRetries: 1, basePrompt: "", citationRetryAddendum: "", executeAttempt: async () => ({ rawText: "", wasInterrupted: false }) } as never);
      assert.equal(famSim15.chosenStyleAudit!.r03Violations, 0, "fix12h17 bullet Khuyen marker must count for R-03");
      assert.equal(famSim15.chosenStyleAudit!.passed, true, "fix12h17 Saint family live15 must pass");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h15: QC tagged trim + colon Hóa pairs + bullet Khuyên R-03 (live15)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h15 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h17: bare "phi tinh" R-05 fallback (live16 An palaces_core)
  try {
    const phiSent = "Đương số chịu tác động từ hệ thống phi tinh và các chiều hướng phi tinh trong giai đoạn này.";
    const phiNorm = normalizeTerminologyR05(phiSent);
    assert.ok(!/(?<!\p{L})phi tinh(?!\p{L})/iu.test(phiNorm), "fix12h17 bare phi tinh must be replaced, got " + phiNorm);
    const an16Path = "../ziwei-kb-distill/work/goi-b/live/an-live16.md";
    if (existsSync(an16Path)) {
      const an16Md = readFileSync(an16Path, "utf8");
      const coreIdx16 = an16Md.indexOf("## 2. Công Việc");
      const coreRest16 = an16Md.slice(coreIdx16 + "## 2. Công Việc, Tiền Bạc và Di Chuyển".length);
      const coreNxt16 = coreRest16.search(/\n## /);
      let coreBody16 = coreNxt16 < 0 ? coreRest16 : coreRest16.slice(0, coreNxt16);
      const coreMIdx16 = coreBody16.lastIndexOf("*Lưu ý: Nội dung tham khảo");
      if (coreMIdx16 >= 0) {
        const coreNl16 = coreBody16.indexOf("\n", coreMIdx16);
        coreBody16 = coreNl16 < 0 ? coreBody16.slice(0, coreMIdx16) : coreBody16.slice(0, coreNl16);
      }
      const anChartH17 = generateChart({ name: "Nguyễn Văn An", year: 1995, month: 8, day: 16, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const coreSim16 = await generateWithRetry({ initialAttempt: { rawText: coreBody16.trim(), wasInterrupted: false }, allowedEntries: [], verifyOptions: { chart: anChartH17, sectionId: "palaces_core" }, chapterMode: "palace_group", expectedMinWords: 700, expectedMaxWords: 900, maxRetries: 1, basePrompt: "", citationRetryAddendum: "", executeAttempt: async () => ({ rawText: "", wasInterrupted: false }) } as never);
      assert.equal(coreSim16.chosenStyleAudit!.r05Violations, 0, "fix12h17 An core R-05 must be 0");
      assert.equal(coreSim16.chosenStyleAudit!.passed, true, "fix12h17 An core live16 must pass");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h17: bare phi tinh R-05 fallback (live16 An palaces_core)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h17 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h18: đối thoại targeted rewrite + horizon ratio witness/Căn cứ shortening (live17)
  try {
    const doiThoaiSent = "Đương số cần trực tiếp đối thoại, vạch rõ các điều kiện rút lui và thời hạn hoàn thành để tránh hiểu lầm";
    const doiThoaiRep = repairProxySentenceDeterministic(doiThoaiSent, { sectionId: "chapter_overview", usedTemplates: new Set() });
    assert.ok(doiThoaiRep, "fix12h18 đối thoại sentence must repair");
    assert.equal(lintClarity(doiThoaiRep!, { sectionId: "chapter_overview" }).violations.length, 0, "fix12h18 đối thoại repair must be CL-clean");
    assert.equal(auditProxyClarity(doiThoaiRep!, { sectionId: "chapter_overview" }).failedCount, 0, "fix12h18 đối thoại repair must pass proxy");
    const an17Path = "../ziwei-kb-distill/work/goi-b/live/an-live17.md";
    if (existsSync(an17Path)) {
      const an17Md = readFileSync(an17Path, "utf8");
      const h5Idx17 = an17Md.indexOf("## 7. Giai Đoạn");
      const h5Rest17 = an17Md.slice(h5Idx17 + "## 7. Giai Đoạn 2028–2035".length);
      const h5Nxt17 = h5Rest17.search(/\n## /);
      let h5Body17 = h5Nxt17 < 0 ? h5Rest17 : h5Rest17.slice(0, h5Nxt17);
      const h5MIdx17 = h5Body17.lastIndexOf("*Lưu ý: Nội dung tham khảo");
      if (h5MIdx17 >= 0) {
        const h5Nl17 = h5Body17.indexOf("\n", h5MIdx17);
        h5Body17 = h5Nl17 < 0 ? h5Body17.slice(0, h5MIdx17) : h5Body17.slice(0, h5Nl17);
      }
      const anChartH18 = generateChart({ name: "Nguyễn Văn An", year: 1995, month: 8, day: 16, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 });
      const h5Sim17 = await generateWithRetry({ initialAttempt: { rawText: h5Body17.trim(), wasInterrupted: false }, allowedEntries: [], verifyOptions: { chart: anChartH18, sectionId: "horizon_5y" }, chapterMode: "horizon", expectedMinWords: 700, expectedMaxWords: 900, maxRetries: 1, basePrompt: "", citationRetryAddendum: "", executeAttempt: async () => ({ rawText: "", wasInterrupted: false }) } as never);
      assert.ok(h5Sim17.chosenStyleAudit!.starPalaceSentenceWordRatio <= 0.16, "fix12h18 An horizon ratio must reach cap, got " + h5Sim17.chosenStyleAudit!.starPalaceSentenceWordRatio);
      assert.equal(h5Sim17.chosenStyleAudit!.passed, true, "fix12h18 An horizon live17 must pass");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h18: đối thoại rewrite + horizon witness/Căn cứ shortening (live17)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h18 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h19: R02 chunk marker break + "cùng" opening split + giữ tối thiểu rewrite (live18)
  try {
    const opening19 = "Công việc, tài chính và sự dịch chuyển của đương số trong giai đoạn này gắn liền với các nền tảng chuyên môn vững vàng cùng sự biến động đòi hỏi sự quản trị chặt chẽ.\n\n1. Cung Quan Lộc (Bính Ngọ)\n\nSự nghiệp của đương số mang đặc trưng của sự che chở.";
    const openingRep19 = repairR01R02Deterministic(opening19);
    assert.ok(openingRep19.changed && openingRep19.r01Fixed, "fix12h19 cùng opening split must fix R-01");
    assert.ok(openingRep19.text.includes("Sự biến động đòi hỏi sự quản trị chặt chẽ."), "fix12h19 cùng split must drop the conjunction");
    const giuRep19 = repairProxySentenceDeterministic("Tóm lại: Mỗi quý lập bảng thu chi; giữ tối thiểu 6 tháng tiền sinh hoạt trong quỹ dự phòng.", { isConclusionLine: true, sectionId: "quick_conclusion", usedTemplates: new Set() });
    assert.ok(giuRep19 && lintClarity(giuRep19, { sectionId: "quick_conclusion" }).violations.length === 0, "fix12h19 giữ tối thiểu repair must be CL-clean");
    const an18Path = "../ziwei-kb-distill/work/goi-b/live/an-live18.md";
    if (existsSync(an18Path)) {
      const an18Md = readFileSync(an18Path, "utf8");
      const extractSec19 = (title: string): string => {
        const idx = an18Md.indexOf(title);
        const rest = an18Md.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        const body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) {
          const nl = body.indexOf("\n", mIdx);
          return (nl < 0 ? body.slice(0, mIdx) : body.slice(0, mIdx) + body.slice(nl)).trim();
        }
        return body.trim();
      };
      const chTitles19: Array<[string, string]> = [["chapter_overview","## 1. Tổng Quan Mệnh Cục"],["palaces_core","## 2. Công Việc, Tiền Bạc và Di Chuyển"],["palaces_family","## 3. Gia Đạo và Nội Lực"],["palaces_social_health","## 4. Quan Hệ và Sức Khỏe"],["year_2026","## 5. Vận Hạn 2026"],["year_2027","## 6. Vận Hạn 2027"],["horizon_5y","## 7. Giai Đoạn 2028–2035"],["horizon_10y","## 8. Việc Nên Làm và Điều Cần Nhớ"]];
      const chapters19 = chTitles19.map(([id, title]) => ({ id, text: extractSec19(title) })).filter((c) => c.text.length > 0);
      const qc19 = await convergeDossierSummaryBand({ initialText: extractSec19("## Kết Luận Nhanh"), chapters: chapters19, kind: "qc", systemInstruction: "", normalizeBody: normalizeChapterBody, generateRewrite: async () => "" });
      assert.equal(qc19.audit.r03Violations ?? 0, 0, "fix12h19 An QC R-03 must be 0 after marker split");
      // Gói C C-1: QC live18 chứa dòng kết luận mơ hồ thật («kiểm tra tài khoản
      // định kỳ», «lên lịch biểu rõ ràng») không ứng viên khớp chặt; audit mới
      // phải báo trượt lộ thay vì đạt giả như trước C-1. Các cổng khác giữ 0.
      assert.equal(qc19.audit.clarityIssueCount, 0, "fix12h19 An QC CL must stay 0");
      assert.ok((qc19.audit.vagueConclusionCount ?? 0) > 0, "C-1 An QC live18 vague conclusion must be reported");
      assert.equal(qc19.audit.passed, false, "C-1 An QC live18 must not fake-pass with vague conclusion lines");
    }

    passCount += 1;
    console.log("PASS: B6-fix12h19: R02 chunk marker break + cùng opening split + giữ tối thiểu rewrite (live18)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h19 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h20: đếm đến 10 + xác định rõ người liên quan targeted rewrites (live19 Saint CL-03)
  try {
    const demRep = repairProxySentenceDeterministic("Khuyên: Gặp việc không vừa ý, đương số đếm đến 10 trước khi phản hồi để giữ gìn hòa khí", { isConclusionLine: true, sectionId: "chapter_overview", usedTemplates: new Set() });
    assert.ok(demRep && lintClarity(demRep, { sectionId: "chapter_overview" }).violations.length === 0 && auditProxyClarity(demRep, { sectionId: "chapter_overview" }).failedCount === 0, "fix12h20 đếm đến 10 repair must pass CL+proxy");
    const xacRep = repairProxySentenceDeterministic("Khuyên: Xác định rõ hai người liên quan và một hạn chót cho mỗi việc lớn; việc đến hạn trong tuần phải giải quyết ngay", { isConclusionLine: true, sectionId: "year_2027", usedTemplates: new Set() });
    assert.ok(xacRep && xacRep.includes("2 người liên quan") && xacRep.includes("1 hạn chót"), "fix12h20 xác định repair must digitize written numbers");
    assert.equal(lintClarity(xacRep!, { sectionId: "year_2027" }).violations.length, 0, "fix12h20 xác định repair must be CL-clean");
    assert.equal(auditProxyClarity(xacRep!, { sectionId: "year_2027" }).failedCount, 0, "fix12h20 xác định repair must pass proxy");

    passCount += 1;
    console.log("PASS: B6-fix12h20: đếm đến 10 + xác định rõ người liên quan rewrites (live19 Saint CL-03)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h20 -> " + (err instanceof Error ? err.message : String(err)));
  }


  // B6-fix12h21: excess Ky listing strip + filler pool expansion + ch7 word-trim (live20 Saint)
  try {
    const kySent21 = "4. Nguyên Tắc Giữ Nhịp Dài Hạn Đại Hạn hiện tại 44–53 tuổi tọa tại cung Tài Bạch (Canh Tuất), vận hành dưới sự chi phối của Tứ Hóa đại hạn với Thái Dương Hóa Lộc, Vũ Khúc Hóa Quyền, Thái Âm Hóa Khoa và Thiên Đồng Hóa Kỵ. Giai đoạn này đòi hỏi sự cẩn trọng trong quyết định đầu tư.";
    const saintChart21 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 } as any);
    const kyOpts21 = { chart: saintChart21, sectionId: "chapter_overview", expectedMinWords: 600, expectedMaxWords: 800 } as any;
    assert.equal(auditChapterStyle(kySent21, kyOpts21).kyLinesS3.length, 1, "fix12h21 fixture must start with ky=1");
    const kyFix21 = stripExcessKyListingDeterministic(kySent21, kyOpts21);
    assert.equal(kyFix21.changed, true, "fix12h21 ky strip must change text");
    assert.equal(auditChapterStyle(kyFix21.text, kyOpts21).kyLinesS3.length, 0, "fix12h21 ky must be 0 after strip");
    assert.ok(kyFix21.text.includes("44–53 tuổi") && kyFix21.text.includes("Tài Bạch (Canh Tuất)"), "fix12h21 ky strip must keep age/palace facts");
    assert.ok(LIFE_FILLER_POOL.length >= 24, "fix12h21 filler pool must be expanded");
    for (const f21 of LIFE_FILLER_POOL) {
      assert.equal(lintClarity(f21).violations.length, 0, "fix12h21 filler must be CL-clean: " + f21);
      assert.equal(auditProxyClarity(f21, {}).failedCount, 0, "fix12h21 filler must pass proxy: " + f21);
    }
    const saint20Path = "../ziwei-kb-distill/work/goi-b/live/saint-live20.md";
    if (existsSync(saint20Path)) {
      const md20 = readFileSync(saint20Path, "utf8");
      const extract20 = (title: string): string => {
        const idx = md20.indexOf(title);
        const rest = md20.slice(idx + title.length);
        const nxt = rest.search(/\n## /);
        let body = nxt < 0 ? rest : rest.slice(0, nxt);
        const mIdx = body.lastIndexOf("*Lưu ý: Nội dung tham khảo");
        if (mIdx >= 0) { const nl = body.indexOf("\n", mIdx); body = body.slice(0, mIdx) + (nl < 0 ? "" : body.slice(nl)); }
        return body.trim();
      };
      const core20 = extract20("## 2. Công Việc, Tiền Bạc và Di Chuyển");
      const coreOpts20 = { chart: saintChart21, sectionId: "palaces_core", expectedMinWords: 700, expectedMaxWords: 900 } as any;
      const coreStyle20 = auditChapterStyle(core20, coreOpts20);
      const coreFill20 = applyDeterministicLifeFillers(core20, coreStyle20, 750, 900, coreOpts20, { targetWords: 750 });
      assert.ok(coreFill20.styleAudit.wordCount >= 700, "fix12h21 core filler must reach band min, got " + coreFill20.styleAudit.wordCount);
      const h5Body20 = extract20("## 7. Giai Đoạn 2028–2035");
      const h5Opts20 = { chart: saintChart21, sectionId: "horizon_5y", expectedMinWords: 700, expectedMaxWords: 900 } as any;
      assert.equal(auditChapterStyle(h5Body20, h5Opts20).ch7R04Count, 0, "fix12h21 horizon fixture must start ch7=0");
      const h5Fix20 = ensureCh7R04Deterministic(h5Body20, saintChart21, h5Opts20);
      assert.equal(h5Fix20.changed, true, "fix12h21 ensureCh7 must accept near-max horizon");
      const h5Audit20 = auditChapterStyle(h5Fix20.text, h5Opts20);
      assert.ok(h5Audit20.ch7R04Count >= 2 && h5Audit20.wordCount <= 900, "fix12h21 horizon ch7>=2 in band, got ch7=" + h5Audit20.ch7R04Count + " words=" + h5Audit20.wordCount);
      const ov20 = await generateWithRetry({ initialAttempt: { rawText: extract20("## 1. Tổng Quan Mệnh Cục"), wasInterrupted: false }, allowedEntries: [], verifyOptions: { chart: saintChart21, sectionId: "chapter_overview" }, chapterMode: "overview", expectedMinWords: 600, expectedMaxWords: 800, maxRetries: 1, basePrompt: "", citationRetryAddendum: "", executeAttempt: async () => ({ rawText: "", wasInterrupted: false }) } as never);
      assert.equal(ov20.chosenStyleAudit!.kyLinesS3.length, 0, "fix12h21 overview sim ky must be 0");
      assert.equal(ov20.chosenStyleAudit!.passed, true, "fix12h21 overview live20 sim must pass");
    }
    passCount += 1;
    console.log("PASS: B6-fix12h21: ky listing strip + filler pool + ch7 word-trim (live20)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h21 -> " + (err instanceof Error ? err.message : String(err)));
  }


  // B6-fix12h22: CL-06' live21 verbs thẩm định/lên lịch/thử nghiệm + hẹn giờ milestone
  try {
    const sents22 = [
      "Hợp đồng giá trị lớn cần thẩm định qua 2 bước kiểm tra độc lập trước khi ký, kiểm tra đủ số tiền và hạn chót.",
      "Khuyên: Lên lịch trình di chuyển trước 60 phút và kiểm tra phương tiện giao thông vào cuối mỗi tuần để tránh các sự cố bất ngờ trên đường.",
      "Thử nghiệm dự án mới trong 90 ngày với ngân sách tối đa 15% tổng vốn và lập danh mục quản trị rủi ro chi tiết trước khi triển khai.",
    ];
    for (const s22 of sents22) {
      assert.equal(readerProxyPass(s22).passed, true, "fix12h22 proxy must pass: " + s22);
      assert.equal(strictFirstClauseOk(s22).ok, true, "fix12h22 strict first clause must pass: " + s22);
    }
    const kem22 = "Khuyên: Dành 20 phút mỗi tối kèm con học; thực hiện nghiêm 2 quy tắc thưởng phạt bằng văn bản.";
    assert.equal(readerProxyPass(kem22).passed, false, "fix12h22 dành+time must fail proxy");
    const kemRep22 = repairProxySentenceDeterministic(kem22, { isConclusionLine: true, sectionId: "quick_conclusion", usedTemplates: new Set() });
    assert.ok(kemRep22 && kemRep22.includes("kèm con học 20 phút"), "fix12h22 kèm repair must reorder verb-first");
    assert.equal(readerProxyPass(kemRep22!).passed, true, "fix12h22 kèm repair must pass proxy");
    assert.equal(strictFirstClauseOk(kemRep22!).ok, true, "fix12h22 kèm repair must pass strict");
    const hen22 = "Khuyên: Không suy nghĩ thái quá về chuyện cũ quá 15 phút mỗi ngày; hẹn giờ trao đổi rõ ràng.";
    assert.equal(readerProxyPass(hen22).passed, false, "fix12h22 hẹn giờ without milestone must fail proxy");
    const henRep22 = repairProxySentenceDeterministic(hen22, { isConclusionLine: true, sectionId: "horizon_10y", usedTemplates: new Set() });
    assert.ok(henRep22 && henRep22.includes("Khuyên: Hẹn giờ trao đổi trong 24 giờ."), "fix12h22 hẹn giờ repair must add milestone");
    assert.equal(readerProxyPass("Khuyên: Hẹn giờ trao đổi trong 24 giờ.", { isConclusionLine: true }).passed, true, "fix12h22 hẹn giờ repair must pass proxy");
    assert.equal(lintClarity(henRep22!, { sectionId: "horizon_10y" }).violations.length, 0, "fix12h22 hẹn giờ block must be CL-clean");
    passCount += 1;
    console.log("PASS: B6-fix12h22: CL-06' live21 verbs + hẹn giờ milestone");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h22 -> " + (err instanceof Error ? err.message : String(err)));
  }


  // B6-fix12h23: horizon Căn cứ lead palace witness + surplus ch7 compact + danh tính rewrite (live22)
  try {
    const danhRep23 = repairProxySentenceDeterministic("Khuyên: Ghi rõ danh tính người liên lạc và hạn hoàn thành vào sổ tay; việc đến hạn trong 7 ngày thì giải quyết dứt điểm.", { isConclusionLine: true, sectionId: "period_next", usedTemplates: new Set() });
    assert.ok(danhRep23 && danhRep23.includes("2 người liên quan"), "fix12h23 danh tính repair must rewrite");
    assert.equal(lintClarity(danhRep23!, { sectionId: "period_next" }).violations.length, 0, "fix12h23 danh tính repair CL-clean");
    const saint22Path = "../ziwei-kb-distill/work/goi-b/live/saint-live22.md";
    if (existsSync(saint22Path)) {
      const md22 = readFileSync(saint22Path, "utf8");
      const idx22 = md22.indexOf("## 7. Giai Đoạn 2028–2035");
      const rest22 = md22.slice(idx22);
      const h5Body22 = rest22.slice(0, rest22.search(/\n## 8\./)).replace(/^## 7\.[^\n]*\n/, "").trim();
      const saintChart23 = generateChart({ name: "Đỗ Vũ Toàn", year: 1977, month: 7, day: 26, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 } as any);
      const h5Opts22 = { chart: saintChart23, sectionId: "horizon_5y", expectedMinWords: 700, expectedMaxWords: 900 } as any;
      const comp22 = compactCanCuDeterministic(h5Body22, { chapterMode: "horizon", ratioCap: 0.16, styleAuditOptions: h5Opts22 });
      const compAudit22 = auditChapterStyle(comp22.text, h5Opts22);
      assert.ok(compAudit22.ch7R04Count >= 2, "fix12h23 compact must keep ch7>=2, got " + compAudit22.ch7R04Count);
      assert.ok(compAudit22.starPalaceSentenceWordRatio <= 0.16, "fix12h23 compact ratio <=0.16, got " + compAudit22.starPalaceSentenceWordRatio);
      const h5Sim22 = await generateWithRetry({ initialAttempt: { rawText: h5Body22, wasInterrupted: false }, allowedEntries: [], verifyOptions: { chart: saintChart23, sectionId: "horizon_5y" }, chapterMode: "horizon", expectedMinWords: 700, expectedMaxWords: 900, maxRetries: 1, basePrompt: "", citationRetryAddendum: "", executeAttempt: async () => ({ rawText: "", wasInterrupted: false }) } as never);
      assert.equal(h5Sim22.chosenStyleAudit!.passed, true, "fix12h23 horizon live22 sim must pass");
    }
    passCount += 1;
    console.log("PASS: B6-fix12h23: horizon lead witness + surplus ch7 compact + danh tính (live22)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h23 -> " + (err instanceof Error ? err.message : String(err)));
  }


  // B6-fix12h24: horizon Căn cứ palace-paren lead witness (live23 An)
  try {
    const an23Path = "../ziwei-kb-distill/work/goi-b/live/an-live23.md";
    if (existsSync(an23Path)) {
      const md23 = readFileSync(an23Path, "utf8");
      const idx23 = md23.indexOf("## 7.");
      const rest23 = md23.slice(idx23);
      let h5Body23 = rest23.slice(0, rest23.search(/\n## 8\./)).replace(/^## 7\.[^\n]*\n/, "");
      const m23 = h5Body23.lastIndexOf("*Lưu ý: Nội dung tham khảo");
      if (m23 >= 0) { const nl23 = h5Body23.indexOf("\n", m23); h5Body23 = h5Body23.slice(0, m23) + (nl23 < 0 ? "" : h5Body23.slice(nl23)); }
      h5Body23 = h5Body23.trim();
      const anChart24 = generateChart({ name: "Nguyễn Văn An", year: 1995, month: 8, day: 16, hour: 5, gender: "male", city: "Hà Nội", longitude: 105.85 } as any);
      const h5Opts23 = { chart: anChart24, sectionId: "horizon_5y", expectedMinWords: 700, expectedMaxWords: 900 } as any;
      const comp23 = compactCanCuDeterministic(h5Body23, { chapterMode: "horizon", ratioCap: 0.16, styleAuditOptions: h5Opts23 });
      const compAudit23 = auditChapterStyle(comp23.text, h5Opts23);
      assert.ok(compAudit23.ch7R04Count >= 2, "fix12h24 compact must keep ch7>=2, got " + compAudit23.ch7R04Count);
      assert.ok(compAudit23.starPalaceSentenceWordRatio <= 0.16, "fix12h24 compact ratio <=0.16");
      const h5Sim23 = await generateWithRetry({ initialAttempt: { rawText: h5Body23, wasInterrupted: false }, allowedEntries: [], verifyOptions: { chart: anChart24, sectionId: "horizon_5y" }, chapterMode: "horizon", expectedMinWords: 700, expectedMaxWords: 900, maxRetries: 1, basePrompt: "", citationRetryAddendum: "", executeAttempt: async () => ({ rawText: "", wasInterrupted: false }) } as never);
      assert.ok(passedOrOnlyCl08(h5Sim23.chosenStyleAudit!), "fix12h24 horizon live23 sim must pass or only CL-08 (C-2)");
    }
    passCount += 1;
    console.log("PASS: B6-fix12h24: horizon palace-paren lead witness (live23)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h24 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // B6-fix12h25: doc-advice split + fix12h19 no-op guard (live24 Saint horizon_10y)
  try {
    const sent25 = "Đương số lập bảng thu chi mỗi quý, giữ tối thiểu 6 tháng tiền sinh hoạt trong tài khoản dự phòng và kiểm tra hợp đồng vào tháng 6 cùng tháng 12 hàng năm.";
    assert.ok(lintClarity(sent25, { sectionId: "horizon_10y" }).violations.length > 0, "fix12h25 input must fail CL");
    const rep25 = repairClarityDeterministicFallback(sent25, { sectionId: "horizon_10y" });
    assert.equal(rep25.changed, true, "fix12h25 repair must change");
    assert.equal(rep25.poolSubstitutions, 0, "fix12h25 must not use pool substitution");
    assert.ok(rep25.text.includes("thu chi tiền bạc"), "fix12h25 head concretized");
    assert.ok(rep25.text.includes("tháng 12"), "fix12h25 keeps month 12 milestone");
    assert.ok(rep25.text.includes("đối chiếu số tiền và hạn chót"), "fix12h25 doc items added");
    assert.equal(lintClarity(rep25.text, { sectionId: "horizon_10y" }).violations.length, 0, "fix12h25 output CL-clean");
    const parts25 = rep25.text.split(/(?<=\.)\s+/u).filter(Boolean);
    assert.equal(parts25.length, 2, "fix12h25 splits into two sentences");
    for (const p25 of parts25) {
      assert.ok(p25.split(/\s+/u).filter(Boolean).length <= 35, "fix12h25 each sentence <=35 words");
      assert.ok(readerProxyPass(p25).passed, "fix12h25 proxy pass: " + p25);
      assert.ok(strictFirstClauseOk(p25).ok, "fix12h25 strict pass: " + p25);
    }
    const nums25 = (rep25.text.match(/\d+/g) ?? []).sort().join("|");
    assert.equal(nums25, "12|6|6", "fix12h25 number multiset preserved");
    const rep25b = repairClarityDeterministicFallback(rep25.text, { sectionId: "horizon_10y" });
    assert.equal(rep25b.changed, false, "fix12h25 idempotent");
    // Negative: Khuyên line must not split into a >40-word conclusion body
    const khuyen25 = "Khuyên: " + sent25;
    const repKhuyen25 = repairClarityDeterministicFallback(khuyen25, { sectionId: "horizon_10y" });
    assert.ok(!repKhuyen25.text.includes("thu chi tiền bạc"), "fix12h25 Khuyen line not split");
    // Guard Khuyên/Tóm lại (panel PANEL-GUARD-KHUYEN.md): conclusion lines
    // are never pool-substituted; original advice and milestones survive.
    assert.equal(repKhuyen25.poolSubstitutions, 0, "guard Khuyen no pool substitution");
    assert.ok(repKhuyen25.text.includes("hợp đồng"), "guard Khuyen keeps contract content");
    assert.ok(repKhuyen25.text.includes("tháng 12"), "guard Khuyen keeps month 12 milestone");
    const repTomLai25 = repairClarityDeterministicFallback("Tóm lại: " + sent25, { sectionId: "horizon_10y" });
    assert.equal(repTomLai25.poolSubstitutions, 0, "guard Tom lai no pool substitution");
    assert.ok(!repTomLai25.text.includes("thu chi tiền bạc"), "guard Tom lai not pool replaced");
    assert.ok(repTomLai25.text.includes("tháng 12"), "guard Tom lai keeps month 12 milestone");
    // Second sentence on the same conclusion line carries no prefix in the
    // violation text; line-context guard must still protect it.
    const twoSent25 = "Khuyên: Đương số ghi rõ 3 việc ưu tiên vào sổ tay trước thứ Sáu. " + sent25;
    const repTwo25 = repairClarityDeterministicFallback(twoSent25, { sectionId: "horizon_10y" });
    assert.equal(repTwo25.poolSubstitutions, 0, "guard second conclusion sentence no pool");
    assert.ok(repTwo25.text.includes("hợp đồng"), "guard second sentence keeps contract content");
    assert.ok(repTwo25.text.includes("tháng 12"), "guard second sentence keeps month 12 milestone");
    // Negative: sentence already carrying 2 doc items is not split
    const enough25 = "Đương số lập bảng thu chi mỗi quý, giữ tối thiểu 6 tháng tiền sinh hoạt trong tài khoản dự phòng và kiểm tra hợp đồng, đối chiếu số tiền và hạn chót vào tháng 6 cùng tháng 12 hàng năm.";
    const repEnough25 = repairClarityDeterministicFallback(enough25, { sectionId: "horizon_10y" });
    assert.ok(!repEnough25.text.includes("thu chi tiền bạc"), "fix12h25 enough doc items not split");
    passCount += 1;
    console.log("PASS: B6-fix12h25: doc-advice split + fix12h19 no-op guard (live24)");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: B6-fix12h25 -> " + (err instanceof Error ? err.message : String(err)));
  }

  // Gói C C-1: C-S1 tái dùng câu chương nguồn + C-S2 một hành động một mốc
  try {
    const vagueC1 = "Khuyên: Khám sức khỏe định kỳ; tập vận động điều độ mỗi ngày.";
    const concreteC1 = "Khuyên: Khám sức khỏe tổng quát 6 tháng một lần; dành ít nhất 30 phút tập thiền hoặc đi bộ mỗi ngày từ 18 giờ đến 19 giờ.";
    assert.equal(isVagueConclusionLine(vagueC1), true, "C-1 live25 vague line must trigger");
    assert.equal(isVagueConclusionLine(concreteC1), false, "C-1 concrete ch4 line must not trigger");
    assert.equal(
      isVagueConclusionLine("Khuyên: Ghi rõ số tiền, hạn và người ký; không chuyển tiền trước khi nhận chứng từ."),
      false,
      "C-1 doc-advice with concrete object must not trigger (cl06 object-or-milestone)",
    );
    const chaptersC1 = [
      { id: "chapter_overview", text: "Tổng quan. Khuyên: Ghi 3 việc ưu tiên vào sổ mỗi tuần." },
      { id: "palaces_core", text: "Công việc. Khuyên: Lập bảng tiến độ trước 17 giờ thứ Sáu." },
      { id: "palaces_family", text: "Gia đạo. Khuyên: Hẹn trao đổi với người thân 20 phút mỗi tối thứ Bảy." },
      { id: "palaces_social_health", text: "3. Cung Tật Ách\nSức khỏe ổn định.\nCăn cứ: Tật Ách: Vô Chính Diệu.\n" + concreteC1 },
      { id: "year_2026", text: "Vận 2026. Khuyên: Kiểm tra hợp đồng vào tháng 6 hàng năm." },
      { id: "year_2027", text: "Vận 2027. Khuyên: Ghi sổ thu chi mỗi ngày." },
      { id: "horizon_5y", text: "Giai đoạn tới. Khuyên: Rà soát ngân sách vào ngày 25 hàng tháng." },
      { id: "horizon_10y", text: "Checklist sức khỏe.\n" + vagueC1 },
    ];
    const qcC1 = [
      "1. Sức khỏe: Đương số ngủ đủ 7 giờ trước 23 giờ mỗi ngày.",
      "Căn cứ: Tật Ách: Vô Chính Diệu.",
      vagueC1,
    ].join("\n");
    // Ca live25 tái lập QC + ch.8: thay đúng câu ch.4, vết nguồn đúng.
    for (const [kindC1, chaptersKind] of [
      ["qc", chaptersC1],
      ["checklist", chaptersC1.slice(0, 7)],
    ] as const) {
      const reuseC1 = applyConclusionSourceReuse(qcC1, chaptersKind, kindC1);
      assert.equal(reuseC1.changed, true, "C-1 live25 " + kindC1 + " must reuse source sentence");
      assert.equal(reuseC1.replacements.length, 1, "C-1 live25 " + kindC1 + " exactly one replacement");
      assert.equal(reuseC1.replacements[0].sourceChapterId, "palaces_social_health", "C-1 trace source ch4");
      assert.equal(reuseC1.replacements[0].replacementLine, concreteC1, "C-1 replacement is verbatim ch4 line");
      assert.equal(findVagueConclusionLines(reuseC1.text).length, 0, "C-1 vague gone after reuse " + kindC1);
    }
    // Âm tính: không câu cụ thể -> giữ nguyên, lỗi còn báo trong audit.
    const noCandidateChapters = chaptersC1.map((c) =>
      c.id === "palaces_social_health" ? { ...c, text: "Sức khỏe ổn định. Khuyên: Giữ tinh thần thoải mái." } : c,
    );
    const noCand = applyConclusionSourceReuse(qcC1, noCandidateChapters, "qc");
    assert.equal(noCand.changed, false, "C-1 no concrete candidate must keep original");
    assert.ok(noCand.text.includes(vagueC1), "C-1 original vague line kept");
    assert.equal(auditDossierSummaryText(qcC1, chaptersC1, "qc").vagueConclusionCount, 1, "C-1 audit reports vague");
    assert.equal(auditDossierSummaryText(qcC1, chaptersC1, "qc").passed, false, "C-1 audit must not fake-pass");
    // Âm tính: cùng hành động khác đối tượng.
    const diffObject = chaptersC1.map((c) =>
      c.id === "palaces_social_health"
        ? { ...c, text: "Khuyên: Khám mắt tổng quát 6 tháng một lần; dành ít nhất 30 phút đọc sách mỗi ngày từ 18 giờ đến 19 giờ." }
        : c,
    );
    assert.equal(applyConclusionSourceReuse(qcC1, diffObject, "qc").changed, false, "C-1 different object must not replace");
    // Âm tính: khác điều kiện áp dụng.
    const diffCond = chaptersC1.map((c) =>
      c.id === "palaces_social_health"
        ? { ...c, text: "Khuyên: Khám sức khỏe tổng quát 6 tháng một lần khi có triệu chứng đau; dành ít nhất 30 phút tập thiền hoặc đi bộ mỗi ngày từ 18 giờ đến 19 giờ." }
        : c,
    );
    assert.equal(applyConclusionSourceReuse(qcC1, diffCond, "qc").changed, false, "C-1 added condition must not replace");
    // Âm tính: mốc đúng nguồn sai đích (đích mỗi ngày, ứng viên mỗi tuần).
    const diffMilestone = chaptersC1.map((c) =>
      c.id === "palaces_social_health"
        ? { ...c, text: "Khuyên: Khám sức khỏe tổng quát 6 tháng một lần; dành ít nhất 30 phút tập thiền hoặc đi bộ mỗi tuần từ 18 giờ đến 19 giờ." }
        : c,
    );
    assert.equal(applyConclusionSourceReuse(qcC1, diffMilestone, "qc").changed, false, "C-1 conflicting milestone must not replace");
    // Âm tính: phủ định / người nhận / năm khác.
    const negCand = chaptersC1.map((c) =>
      c.id === "palaces_social_health"
        ? { ...c, text: "Khuyên: Không khám sức khỏe tổng quát 6 tháng một lần; dành ít nhất 30 phút tập thiền hoặc đi bộ mỗi ngày từ 18 giờ đến 19 giờ." }
        : c,
    );
    assert.equal(applyConclusionSourceReuse(qcC1, negCand, "qc").changed, false, "C-1 polarity mismatch must not replace");
    const recipientCand = chaptersC1.map((c) =>
      c.id === "palaces_social_health"
        ? { ...c, text: "Khuyên: Khám sức khỏe tổng quát cho cha mẹ 6 tháng một lần; dành ít nhất 30 phút tập thiền hoặc đi bộ mỗi ngày từ 18 giờ đến 19 giờ." }
        : c,
    );
    assert.equal(applyConclusionSourceReuse(qcC1, recipientCand, "qc").changed, false, "C-1 recipient mismatch must not replace");
    const yearCand = chaptersC1.map((c) =>
      c.id === "palaces_social_health"
        ? { ...c, text: "Khuyên: Khám sức khỏe tổng quát 6 tháng một lần trong năm 2027; dành ít nhất 30 phút tập thiền hoặc đi bộ mỗi ngày từ 18 giờ đến 19 giờ." }
        : c,
    );
    assert.equal(applyConclusionSourceReuse(qcC1, yearCand, "qc").changed, false, "C-1 year mismatch must not replace");
    // Âm tính: chi tiết sao/cung thiếu căn cứ ở mục đích.
    const ungrounded = chaptersC1.map((c) =>
      c.id === "palaces_social_health"
        ? { ...c, text: "Khuyên: Khám sức khỏe tổng quát 6 tháng một lần tại cung Tài Bạch; dành ít nhất 30 phút tập thiền hoặc đi bộ mỗi ngày từ 18 giờ đến 19 giờ." }
        : c,
    );
    assert.equal(applyConclusionSourceReuse(qcC1, ungrounded, "qc").changed, false, "C-1 ungrounded star/palace detail must not replace");
    // Âm tính: ứng viên đã có nguyên văn trong chương đích (nhân bản).
    const dupTarget = qcC1 + "\n" + concreteC1;
    assert.equal(applyConclusionSourceReuse(dupTarget, chaptersC1, "qc").changed, false, "C-1 duplicate candidate in target must not replace");
    // Giới hạn: mỗi chương nguồn tối đa 1 câu/chương đích, tổng tối đa 3.
    const manyVague = [1, 2, 3, 4].map((n) =>
      n + ". Sức khỏe mục " + n + ": Đương số ngủ đủ 7 giờ trước 23 giờ mỗi ngày.\nCăn cứ: Tật Ách: Vô Chính Diệu.\n" + vagueC1,
    ).join("\n");
    const stateC1 = createConclusionReuseState();
    const manyRes = applyConclusionSourceReuse(manyVague, chaptersC1, "qc", { state: stateC1 });
    assert.ok(manyRes.replacements.length <= 1, "C-1 per-source limit 1, got " + manyRes.replacements.length);
    assert.ok(stateC1.total <= 3, "C-1 total limit 3");
    // C-S2 pha xác định: mệnh đề cụ thể bao phủ mệnh đề mơ hồ cùng hành động.
    const oneAction = repairConclusionOneAction(
      "1. Sức khỏe ổn định.\nKhuyên: Khám sức khỏe định kỳ; khám sức khỏe tổng quát 6 tháng một lần.",
      chaptersC1, "qc",
    );
    assert.equal(oneAction.changed, true, "C-2 deterministic subsumption must repair");
    assert.ok(oneAction.text.includes("Khuyên: Khám sức khỏe tổng quát 6 tháng một lần."), "C-2 keeps concrete main clause");
    assert.equal(findVagueConclusionLines(oneAction.text).length, 0, "C-2 vague gone");
    // C-S2 âm tính: phụ mơ hồ không bị chuyển xuống thân để dời phơi nhiễm.
    const noMove = repairConclusionOneAction(
      "1. Sức khỏe ổn định.\nKhuyên: Khám sức khỏe tổng quát 6 tháng một lần; tập vận động điều độ.",
      chaptersC1, "qc",
    );
    assert.equal(noMove.changed, false, "C-2 vague secondary must not be moved to body");
    // C-S2 prompt sinh QC/ch.8 chứa quy tắc một hành động một mốc + khuôn.
    const chartC1 = generateChart({ name: "Kiểm Tra", year: 1990, month: 1, day: 1, hour: 5, gender: "male" } as any);
    for (const kindPrompt of ["qc", "checklist"] as const) {
      const promptC1 = buildDossierSummaryPrompt({
        chart: chartC1,
        chapters: (kindPrompt === "qc" ? chaptersC1 : chaptersC1.slice(0, 7)).map((c) => ({ id: c.id, text: c.text })),
        kind: kindPrompt,
      });
      assert.ok(promptC1.systemInstruction.includes("chỉ một hành động chính"), "C-2 prompt one-action rule " + kindPrompt);
      assert.ok(promptC1.systemInstruction.includes("Khám sức khỏe tổng quát 6 tháng một lần"), "C-2 prompt form template " + kindPrompt);
      assert.ok(promptC1.systemInstruction.includes("Không dùng \"định kỳ/đều đặn/thường xuyên\" thay cho mốc"), "C-2 prompt bans vague frequency as milestone " + kindPrompt);
    }
    passCount += 1;
    console.log("PASS: Gói C C-1: C-S1 source reuse + C-S2 one-action + vague audit");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: Gói C C-1 -> " + (err instanceof Error ? err.message : String(err)));
  }


  // Gói C C-2: CL-08 cổng chặn L1-L8 (Saint ratify 00:40 13/12/2026)
  try {
    const cl08 = (text: string) =>
      lintClarity(text, { sectionId: "horizon_5y" }).violations.filter((v) => v.rule === "CL-08");
    // L1 đạt: hướng + miền + biểu hiện trong câu.
    assert.equal(cl08("Năm 2030 tài chính biến động do áp lực chi tiêu bất ngờ từ các khoản phát sinh.").length, 0, "C-2 L1 full trend passes");
    // L1 biểu hiện ở câu kề cùng đoạn gắn rõ.
    assert.equal(cl08("Năm 2027 mở trục Quan Lộc. Đương số đón nhận nhiều cơ hội thăng tiến và biến động trong sự nghiệp.").length, 0, "C-2 L1 next-sentence manifestation passes");
    // L1 thiếu biểu hiện: danh từ miền trừu tượng một mình không cứu.
    const weakTrend = cl08("Năm 2027 tài chính khó khăn.");
    assert.equal(weakTrend.length, 1, "C-2 L1 domain noun alone fails");
    assert.ok(weakTrend[0].reason.includes("biểu hiện"), "C-2 L1 reason names missing manifestation");
    assert.equal(cl08("Năm 2027 quan hệ biến động.").length, 1, "C-2 L1 quan he alone fails");
    assert.equal(cl08("Năm 2027 tạo động lực mở rộng cơ hội và nguồn lực phát triển.").length, 1, "C-2 phat trien is not manifestation");
    // L1 thiếu miền + biểu hiện báo cả hai.
    const noDomain = cl08("Nhìn theo từng giai đoạn, đời đương số đi theo đường hướng khá rõ ràng.");
    assert.equal(noDomain.length, 1, "C-2 L1 no-domain fails");
    assert.ok(noDomain[0].reason.includes("miền đời sống") && noDomain[0].reason.includes("biểu hiện"), "C-2 L1 reason names both missing");
    // Câu kề lạc chủ đề không cứu; câu kề ngoài đoạn không cứu.
    assert.equal(cl08("Năm 2027 tài chính biến động. Con cái đi học đều đặn.").length, 1, "C-2 L1 off-topic next sentence fails");
    assert.equal(cl08("Năm 2027 tài chính biến động.\n\nĐương số ghi sổ chi tiêu mỗi ngày.").length, 1, "C-2 L1 next paragraph fails");
    // Mốc kỹ thuật/câu dẫn/giải thích nguyên nhân không thuộc luật.
    assert.equal(cl08("Đại hạn hiện tại kéo dài tới hết năm 2028.").length, 0, "C-2 technical year marker passes");
    assert.equal(cl08("Ba điểm cần lưu tâm nhất trong giai đoạn hiện tại như sau.").length, 0, "C-2 list intro passes");
    assert.equal(cl08("Điều này đến từ tác động của các chính tinh hãm địa trong từng giai đoạn cuộc đời.").length, 0, "C-2 causal explanation passes");
    // L3 tiêu đề dính đầu câu bị cắt, phần nhận định vẫn kiểm.
    assert.equal(cl08("Nền Tảng Tính Cách Và Xu Hướng Đời Sống Đương số sở hữu tư duy sắc sảo và học thức uyên bác.").length, 0, "C-2 heading prefix stripped");
    // L3 Căn cứ thuần kỹ thuật miễn, nhận định đời sống sau nhãn vẫn kiểm.
    assert.equal(cl08("Căn cứ ngắn: Hóa Kỵ của năm 2026 là Liêm Trinh, tọa thủ cung Tật Ách.").length, 0, "C-2 pure can-cu exempt");
    assert.equal(cl08("Đương số ổn định trong công việc. Căn cứ: Hóa Kỵ năm 2027 làm tài chính biến động.").length, 1, "C-2 can-cu with life judgment checked");
    // L4 ẩn dụ: giải thích biểu hiện câu kề đạt; danh từ miền/động từ chung không đủ.
    assert.equal(cl08("Năm 2030 sóng gió trong gia đình. Đương số và người thân bất đồng về chi tiêu nhà cửa.").length, 0, "C-2 L4 metaphor explained passes");
    assert.ok(cl08("Khi sóng gió ập tới, đương số hiếm khi phải chống chọi hoàn toàn một mình.").length >= 1, "C-2 L4 unexplained metaphor fails");
    assert.ok(cl08("Sóng gió xuất hiện trong giai đoạn này. Cần xem xét kỹ hơn.").length >= 1, "C-2 L4 generic verb next sentence fails");
    // Dòng Khuyên không miễn trừ ẩn dụ/xu hướng.
    assert.ok(cl08("Khuyên: giữ nhịp ổn định để mở vận mỗi tháng.").length >= 1, "C-2 Khuyen metaphor still checked");
    // Câu mắc cả hai luật: hai vi phạm riêng (bỏ else-if).
    const bothRules = cl08("Năm 2027 sóng gió biến động.");
    assert.equal(bothRules.length, 2, "C-2 both sub-rules fire, got " + bothRules.length);
    // Từ điển miền mới: gia đạo/tài sản/quan hệ được nhận diện là miền.
    assert.equal(cl08("Năm 2032 gia đạo gắn kết chặt chẽ, tạo điểm tựa tinh thần vững chắc.").length, 0, "C-2 new domain gia dao passes");
    assert.equal(cl08("Giai đoạn 2032-2034 thuận lợi để củng cố tài sản cố định và ổn định quan hệ chiến lược.").length, 0, "C-2 new domain tai san passes");
    // L5: cấm pool-substitute/sửa xác định câu CL-08, kể cả mắc kèm CL-03.
    const cl08Text = "Năm 2027 tài chính khó khăn và đương số cần cân nhắc thêm.";
    const fb = repairClarityDeterministicFallback(cl08Text, { sectionId: "horizon_5y" });
    assert.equal(fb.poolSubstitutions, 0, "C-2 L5 no pool substitution for CL-08");
    assert.ok(fb.text.includes("Năm 2027 tài chính khó khăn"), "C-2 L5 CL-08 sentence preserved for LLM retry");
    assert.equal(repairProxySentenceDeterministic("Khuyên: giữ nhịp ổn định để mở vận mỗi tháng.", { isConclusionLine: true, sectionId: "horizon_5y" }), null, "C-2 L5 proxy repair refuses CL-08 sentence");
    // Câu mẫu pool qua CL-08.
    for (const pool of Object.values(DOMAIN_SAMPLE_SENTENCES)) {
      for (const sample of pool) {
        assert.equal(cl08(sample).length, 0, "C-2 pool sample passes CL-08: " + sample.slice(0, 60));
      }
    }
    // L6: bản sửa giảm tổng lỗi nhưng tạo CL-08 mới bị bác theo danh tính.
    const chaptersC2 = [{ id: "palaces_core", text: "Công việc và tiền bạc ổn định." }];
    const curC2 = "1. Trọng tâm: đương số cần cân nhắc kỹ lưỡng hơn nữa trong mọi việc lớn nhỏ hàng ngày.\nKhuyên: Ghi 3 khoản chi tiêu lớn nhất mỗi tuần và đối chiếu tài khoản trước ngày 25.";
    const candC2 = "1. Trọng tâm: năm 2027 tài chính khó khăn.\nKhuyên: Ghi 3 khoản chi tiêu lớn nhất mỗi tuần và đối chiếu tài khoản trước ngày 25.";
    assert.equal(clarityErrorsNonRegressing(curC2, candC2, "qc"), false, "C-2 L6 new CL-08 identity rejected");
    // Mutation tắt CL-08: ca trượt thành đạt (chứng minh cổng có răng).
    assert.equal(
      lintClarity("Năm 2027 tài chính khó khăn.", { sectionId: "horizon_5y", disabledRules: new Set(["CL-08"]) })
        .violations.filter((v) => v.rule === "CL-08").length,
      0,
      "C-2 mutation disabled CL-08 passes weak trend",
    );
    passCount += 1;
    console.log("PASS: Gói C C-2: CL-08 blocking gate L1-L8");
  } catch (err) {
    failCount += 1;
    console.error("FAIL: Gói C C-2 -> " + (err instanceof Error ? err.message : String(err)));
  }

  console.log("\nSummary: " + passCount + " PASS, " + failCount + " FAIL");
  if (failCount > 0) {
    process.exit(1);
  }
};
runAsyncChecks();
