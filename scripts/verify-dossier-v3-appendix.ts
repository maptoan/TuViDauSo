import assert from "node:assert/strict";
import { generateChart } from "../src/lib/ziwei/algorithm.ts";
import { getSiHuaByStem, getYearBranchIndex, getYearStemIndex } from "../src/lib/ziwei/sihua.ts";
import {
  CN_TO_VI_BRIGHTNESS,
  VI_BRANCHES,
  VI_STEMS,
  translatePalaceName,
  translateStarName,
} from "../src/lib/ziwei/vi-i18n.ts";
import { BRIGHTNESS_9_TO_4, type BrightnessLevel9Vi } from "../src/lib/dossier-v3/brightness-map.ts";
import {
  buildAppendixB1,
  buildAppendixB2,
  buildAppendixB3Examples,
  collectAppendixB4Ids,
  type AppendixB1MajorStar,
  type AppendixB1Row,
  type DossierAppendixPayload,
} from "../src/lib/dossier-v3/appendix-builders.ts";
import { B3_TERMINOLOGY_TEMPLATE } from "../src/lib/dossier-v3/b3-terminology-template.ts";
import {
  renderAppendixHtml,
  renderAppendixMarkdown,
} from "../src/lib/dossier-v3/appendix-render.ts";
import { getKnowledgeBaseSnapshot } from "../server/knowledge-base/loader.ts";
import type { SiHua } from "../src/lib/ziwei/types.ts";

let passed = 0;
let failed = 0;

function check(name: string, fn: () => void): void {
  try {
    fn();
    passed += 1;
    console.log("PASS: " + name);
  } catch (err) {
    failed += 1;
    const msg = err instanceof Error ? err.message : String(err);
    console.error("FAIL: " + name + " -> " + msg);
  }
}

const saint1977 = generateChart({
  name: "Saint",
  year: 1977,
  month: 7,
  day: 26,
  hour: 5,
  gender: "male",
  longitude: 105.85,
  city: "Hà Nội",
});

const an1995 = generateChart({
  name: "Nguyễn Văn An",
  year: 1995,
  month: 8,
  day: 16,
  hour: 5,
  gender: "male",
  longitude: 105.85,
  city: "Hà Nội",
});

function verifyB1Independent(
  label: string,
  chart: ReturnType<typeof generateChart>,
): void {
  const b1 = buildAppendixB1(chart);
  assert.equal(b1.rows.length, 12, label + ": phải có đủ 12 cung");

  let matchedPalaces = 0;
  for (const p of chart.palaces) {
    const row: AppendixB1Row | undefined = b1.rows.find((r) => r.branch === p.branch);
    if (!row) throw new Error(label + ": thiếu cung branch=" + String(p.branch));

    assert.equal(row.stem, p.stem);
    assert.equal(row.palaceNameVi, translatePalaceName(p.name));
    const expectedGanZhi = VI_STEMS[p.stem] + " " + VI_BRANCHES[p.branch];
    assert.equal(row.ganZhiVi, expectedGanZhi);

    const directMajors = p.stars.filter((s) => s.type === "major");
    assert.equal(row.majorStars.length, directMajors.length);

    for (let i = 0; i < directMajors.length; i += 1) {
      const dm = directMajors[i];
      const bm: AppendixB1MajorStar = row.majorStars[i];
      assert.equal(bm.nameCn, dm.name);
      assert.equal(bm.natalSiHuaCn, dm.siHua ?? null);
      if (dm.brightnessRaw) {
        const l9 = CN_TO_VI_BRIGHTNESS[dm.brightnessRaw] as BrightnessLevel9Vi;
        const t4 = BRIGHTNESS_9_TO_4[l9];
        assert.equal(bm.brightness4Vi, t4);
      }
    }

    assert.equal(row.isEmptyPalace, directMajors.length === 0);
    if (directMajors.length === 0) {
      const opp = chart.palaces.find((x) => x.branch === (p.branch + 6) % 12);
      const expectedBorrowed = (opp?.stars ?? [])
        .filter((s) => s.type === "major")
        .map((s) => translateStarName(s.name));
      assert.deepEqual(row.borrowedStarsVi, expectedBorrowed);
    }

    const palaceTransforms = getSiHuaByStem(p.stem);
    const palaceStarSet = new Set(p.stars.map((s) => s.name));
    const expectedSelfCount = (["禄", "权", "科", "忌"] as SiHua[]).filter(
      (sh) => palaceStarSet.has(palaceTransforms[sh]),
    ).length;
    assert.equal(row.selfSihuaList.length, expectedSelfCount);

    matchedPalaces += 1;
  }
  console.log(
    "  [" + label + "] B1 khớp độc lập: " + String(matchedPalaces) + "/12 (100%)",
  );
}

function verifyB2Independent(
  label: string,
  chart: ReturnType<typeof generateChart>,
  refYear: number,
): void {
  const b2 = buildAppendixB2(chart, refYear);
  assert.equal(b2.startYear, refYear);
  assert.equal(b2.endYear, refYear + 9);
  assert.equal(b2.rows.length, 10, label + ": phải có đủ 10 năm");

  let matchedYears = 0;
  for (let offset = 0; offset < 10; offset += 1) {
    const year = refYear + offset;
    const row = b2.rows[offset];
    assert.equal(row.year, year);

    const stemIdx = getYearStemIndex(year);
    const branchIdx = getYearBranchIndex(year);
    const expectedGanZhi = VI_STEMS[stemIdx] + " " + VI_BRANCHES[branchIdx];
    assert.equal(row.ganZhiVi, expectedGanZhi);
    assert.equal(row.liuMingBranch, branchIdx);

    const expectedTransforms = getSiHuaByStem(stemIdx);
    assert.equal(row.liuNianSiHua.loc.starNameCn, expectedTransforms["禄"]);
    assert.equal(row.liuNianSiHua.quyen.starNameCn, expectedTransforms["权"]);
    assert.equal(row.liuNianSiHua.khoa.starNameCn, expectedTransforms["科"]);
    assert.equal(row.liuNianSiHua.ky.starNameCn, expectedTransforms["忌"]);
    assert.equal(row.liuNianSiHua.allFour.length, 4);

    matchedYears += 1;
  }
  console.log(
    "  [" + label + "] B2 khớp độc lập: " + String(matchedYears) + "/10 (100%)",
  );
}

check("B1 tính lại độc lập trên lá Saint (26/07/1977 10:30 Hà Nội)", () => {
  verifyB1Independent("Saint 1977", saint1977);
});

check("B1 tính lại độc lập trên lá Nguyễn Văn An (16/08/1995 10:30 Hà Nội)", () => {
  verifyB1Independent("An 1995", an1995);
});

check("B2 tính lại độc lập 10 năm trên lá Saint (2026–2035)", () => {
  verifyB2Independent("Saint 1977", saint1977, 2026);
});

check("B2 tính lại độc lập 10 năm trên lá Nguyễn Văn An (2026–2035)", () => {
  verifyB2Independent("An 1995", an1995, 2026);
});

check("B3 template status = pending-saint-approval và examples đủ loại", () => {
  assert.equal(B3_TERMINOLOGY_TEMPLATE.status, "pending-saint-approval");
  assert.ok(B3_TERMINOLOGY_TEMPLATE.entries.length >= 8);

  for (const [label, chart] of [
    ["Saint 1977", saint1977],
    ["An 1995", an1995],
  ] as const) {
    const hasEmpty = chart.palaces.some(
      (p) => p.stars.filter((s) => s.type === "major").length === 0,
    );
    const examples = buildAppendixB3Examples(chart);
    const kinds = new Set(examples.map((e) => e.kind));
    assert.ok(kinds.has("opposite_pair"), label + ": thiếu opposite_pair");
    assert.ok(kinds.has("natal_hua_ky"), label + ": thiếu natal_hua_ky");
    if (hasEmpty) {
      assert.ok(
        kinds.has("borrowed_stars"),
        label + ": có cung vô chính diệu nhưng thiếu borrowed_stars",
      );
      assert.equal(examples.length, 3, label + ": phải có đủ 3 ví dụ");
    } else {
      assert.ok(examples.length >= 2, label + ": phải có ít nhất 2 ví dụ");
    }
  }
});

check("B4 collectAppendixB4Ids khử trùng đúng thứ tự + tra KB missingIds", () => {
  const fakeTexts = [
    "Đoạn 1 nhắc [Nguồn: NH-STAR-001] và [Nguồn: ID-KHONG-TON-TAI].",
    "Đoạn 2 lặp lại [Nguồn: NH-STAR-001] rồi thêm [Nguồn: NH-SIHUA-002].",
  ];
  const ids = collectAppendixB4Ids(fakeTexts);
  assert.deepEqual(ids, ["NH-STAR-001", "ID-KHONG-TON-TAI", "NH-SIHUA-002"]);

  const kb = getKnowledgeBaseSnapshot();
  const foundIds: string[] = [];
  const missingIds: string[] = [];
  for (const id of ids) {
    if (kb.indices.byId.has(id)) {
      foundIds.push(id);
    } else {
      missingIds.push(id);
    }
  }
  assert.ok(foundIds.includes("NH-STAR-001"));
  assert.deepEqual(missingIds, ["ID-KHONG-TON-TAI"]);
});

check("Render Markdown đủ 4 tiêu đề B1–B4 và HTML escape chống XSS", () => {
  const b1 = buildAppendixB1(saint1977);
  const b2 = buildAppendixB2(saint1977, 2026);
  const examples = buildAppendixB3Examples(saint1977);
  const kb = getKnowledgeBaseSnapshot();
  const star001 = kb.indices.byId.get("NH-STAR-001");
  const payload: DossierAppendixPayload = {
    b1,
    b2,
    b3: {
      template: B3_TERMINOLOGY_TEMPLATE,
      examples: [
        ...examples,
        {
          kind: "opposite_pair",
          titleVi: "Test XSS <script>alert(1)</script>",
          descriptionVi: "Dữ kiện <img src=x onerror=alert(2)> & \"quote\"",
        },
      ],
    },
    b4: {
      ids: star001 ? ["NH-STAR-001"] : [],
      items: star001 ? [{ id: "NH-STAR-001", sourceRef: star001.sourceRef }] : [],
      missingIds: ["ID-KHONG-TON-TAI"],
    },
  };

  const md = renderAppendixMarkdown(payload);
  assert.ok(md.includes("### B1."));
  assert.ok(md.includes("### B2."));
  assert.ok(md.includes("### B3."));
  assert.ok(md.includes("### B4."));

  const html = renderAppendixHtml(payload);
  assert.ok(!/<script\b/i.test(html), "HTML không được chứa thẻ <script>");
  assert.ok(!/<img\b/i.test(html), "HTML không được chứa thẻ <img");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});

console.log("\nTổng kết verify:dossier-v3-appendix: PASS=" + String(passed) + ", FAIL=" + String(failed));
if (failed > 0) {
  process.exit(1);
}
