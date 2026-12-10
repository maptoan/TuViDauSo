import assert from "node:assert/strict";
import {
  applyCl00Normalize,
  classifyAdvisorySentences,
  lintClarity,
  type ClarityRuleId,
} from "../server/knowledge-base/clarity-gate.ts";
import {
  auditChapterStyle,
  measurePalaceOmissions,
  repairR01R02Deterministic,
  measureStarPalaceSentenceWordRatio,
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
import { buildAll12PalacesCanCu, injectDeterministicCanCu } from "../src/lib/dossier-v3/can-cu-builder.ts";
import { detectSelfSihua } from "../src/lib/ziwei/sihua.ts";
import { DOMAIN_SAMPLE_SENTENCES, repairClarityDeterministicFallback } from "../src/lib/dossier-v3/cl-repair.ts";
import { STAR_PALACE_TOKENS_VI } from "../src/lib/dossier-v3/measure-spec.ts";
import { generateWithRetry } from "../server/chapter-retry.ts";
import { convergeDossierSummaryBand } from "../server/dossier-summary.ts";

let passCount = 0;
let failCount = 0;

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
  console.log("\nSummary: " + passCount + " PASS, " + failCount + " FAIL");
  if (failCount > 0) {
    process.exit(1);
  }
};
runAsyncChecks();
