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
import { detectSelfSihua } from "../src/lib/ziwei/sihua.ts";
import { BRIGHTNESS_9_TO_4, type BrightnessLevel9Vi } from "../src/lib/dossier-v3/brightness-map.ts";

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
console.log("\nSummary: " + passCount + " PASS, " + failCount + " FAIL");
if (failCount > 0) {
  process.exit(1);
}
