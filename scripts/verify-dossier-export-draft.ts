// Fixture xuất 3 trạng thái (panel 26/12/2026): v3 đầy đủ / nháp mixed /
// nháp legacy × MD/HTML/TXT(copy)/print + cache provenance + cờ critical +
// thẻ [CL-...] fail QC bản đầy đủ. Chạy: npx tsx scripts/verify-dossier-export-draft.ts
import assert from 'node:assert/strict';
import { generateChart } from '../src/lib/ziwei/algorithm.ts';
import {
  DOSSIER_CHAPTER_SPECS,
  DOSSIER_DRAFT_STAMP_VI,
  DOSSIER_TEMPLATE_VERSION_V3,
  buildDossierChapterCacheKey,
  buildDossierExportFileName,
  buildDossierMarkdownExport,
  buildDossierPlainTextExport,
  buildDossierPrintChapterTexts,
  buildDossierStandaloneHtmlExport,
  buildDossierStorageKey,
  buildChartIdentityKey,
  checkDossierExportAllowed,
  classifyDossierRecord,
  computeDossierSourceHash,
  hideSourceTagsForDisplay,
  isDossierChapterCacheKeyFor,
  readDossierCacheEntry,
  resolveDossierExportState,
  saveDossierSectionToCache,
  type DossierChapterId,
  type DossierChapterState,
  type StorageLike,
} from '../src/lib/dossier-chat-ui.ts';
import { buildAppendixB1, buildAppendixB2, buildAppendixB3Examples } from '../src/lib/dossier-v3/appendix-builders.ts';
import { B3_TERMINOLOGY_TEMPLATE } from '../src/lib/dossier-v3/b3-terminology-template.ts';

let pass = 0;
let fail = 0;
function check(label: string, fn: () => void): void {
  try {
    fn();
    pass += 1;
    console.log(`PASS ${label}`);
  } catch (err) {
    fail += 1;
    console.error(`FAIL ${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const chart = generateChart({
  name: 'Người Kiểm Chứng Nháp',
  year: 1992,
  month: 8,
  day: 20,
  hour: 8,
  gender: 'female',
  city: 'Hà Nội',
  longitude: 105.85,
} as any);
const chartKey = buildChartIdentityKey(chart);

const LEGACY_TEXT =
  'Nội dung chương mẫu cũ còn thẻ [CL-CTP-013] và [Nguồn: CL-TT-015] trong thân bài.\n' +
  '> ⚠️ **[Ghi Chú Kiểm Chứng Nguồn Học Thuật]**: ghi chú nội bộ không được ra bản xuất.\n' +
  'Câu luận giải đời sống tiếp theo của chương cũ.';
const V3_TEXT = 'Nội dung chương mẫu v3 sạch thẻ, luận giải đời sống rõ ràng.';

function makeStates(kind: 'v3' | 'mixed' | 'legacy'): Record<DossierChapterId, DossierChapterState> {
  const states = {} as Record<DossierChapterId, DossierChapterState>;
  DOSSIER_CHAPTER_SPECS.forEach((spec, idx) => {
    const isLegacy = kind === 'legacy' || (kind === 'mixed' && idx >= 6);
    states[spec.id] = {
      chapterId: spec.id,
      sectionCacheKey: buildDossierChapterCacheKey(
        chartKey,
        spec.id,
        isLegacy ? undefined : DOSSIER_TEMPLATE_VERSION_V3,
      ),
      status: 'completed',
      text: isLegacy ? LEGACY_TEXT : V3_TEXT,
      ...(isLegacy ? {} : { templateVersion: DOSSIER_TEMPLATE_VERSION_V3 }),
      updatedAt: Date.now(),
    };
  });
  return states;
}

function fullOptions(states: Record<DossierChapterId, DossierChapterState>) {
  const chapters = DOSSIER_CHAPTER_SPECS.map((s) => ({ id: s.id, text: states[s.id]?.text ?? '' }));
  return {
    // Cờ cấp hồ sơ cố tình khai v3: quyết định phải suy từ từng chương.
    templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
    recordKind: 'v3-2tier' as const,
    quickConclusion: {
      text: 'Kết Luận Nhanh mẫu kiểm chứng.',
      sourceHash: computeDossierSourceHash(chapters),
      updatedAt: Date.now(),
      templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
    },
    appendixPayload: {
      b1: buildAppendixB1(chart),
      b2: buildAppendixB2(chart, 2026),
      b3: { template: B3_TERMINOLOGY_TEMPLATE, examples: buildAppendixB3Examples(chart) },
      b4: { ids: [], items: [], missingIds: [] },
    },
  };
}

for (const kind of ['v3', 'mixed', 'legacy'] as const) {
  check(`ma trận ${kind} × MD/HTML/TXT/print + tên file`, () => {
    const states = makeStates(kind);
    const options = fullOptions(states);
    const gate = checkDossierExportAllowed(states, options);
    assert.equal(gate.ok, true, JSON.stringify(gate));
    const expectedKind = kind === 'v3' ? 'v3-full' : kind === 'mixed' ? 'draft-mixed' : 'draft-legacy';
    assert.equal(gate.state.kind, expectedKind);
    if (kind === 'mixed') {
      assert.equal(gate.state.legacyChapters.length, 2);
      assert.ok(gate.state.legacyChapters.every((c) => c.titleVi.length > 0));
    }

    const md = buildDossierMarkdownExport(chart, states, new Date(), options);
    const html = buildDossierStandaloneHtmlExport(chart, states, new Date(), options);
    const plain = buildDossierPlainTextExport(chart, states, new Date(), options);
    const print = buildDossierPrintChapterTexts(chart, states, options);
    const printText = print.chapterTexts.join('\n');

    for (const [label, body] of [['md', md], ['html', html], ['plain', plain]] as const) {
      assert.ok(!body.includes('[CL-CTP-013]'), `${label} còn thẻ CL trần`);
      assert.ok(!body.includes('Ghi Chú Kiểm Chứng Nguồn Học Thuật'), `${label} còn khối kiểm chứng`);
      if (kind === 'v3') {
        assert.ok(!body.includes(DOSSIER_DRAFT_STAMP_VI), `${label} v3 đầy đủ không được có dấu nháp`);
      } else {
        assert.ok(body.includes(DOSSIER_DRAFT_STAMP_VI), `${label} thiếu dấu nháp`);
        // Dấu ở đầu (bìa) và cuối file.
        assert.ok(body.indexOf(DOSSIER_DRAFT_STAMP_VI) < 600, `${label} dấu nháp không ở bìa`);
        assert.ok(body.lastIndexOf(DOSSIER_DRAFT_STAMP_VI) > body.length - 1200, `${label} thiếu dấu cuối file`);
        for (const c of gate.state.legacyChapters) {
          assert.ok(body.includes(c.titleVi), `${label} thiếu liệt kê ${c.titleVi}`);
        }
        assert.ok(!body.includes('Kết Luận Nhanh (Tầng 1)'), `${label} nháp mượn QC`);
      }
    }
    // HTML title mang dấu nháp; copy (plain) dòng đầu mang dấu.
    if (kind !== 'v3') {
      assert.ok(html.includes(`<title>${DOSSIER_DRAFT_STAMP_VI}`), 'html title thiếu dấu');
      assert.ok(plain.split('\n')[0].includes(DOSSIER_DRAFT_STAMP_VI), 'copy dòng đầu thiếu dấu');
    }
    // Print: văn chương sạch thẻ/khối kiểm chứng; trạng thái đúng để modal đóng dấu.
    assert.equal(print.state.kind, expectedKind);
    assert.ok(!printText.includes('[CL-CTP-013]'), 'print còn thẻ CL');
    assert.ok(!printText.includes('Ghi Chú Kiểm Chứng'), 'print còn khối kiểm chứng');

    const mdName = buildDossierExportFileName('nguoi-test', 'md', gate.state);
    const htmlName = buildDossierExportFileName('nguoi-test', 'html', gate.state);
    if (kind === 'v3') {
      assert.equal(mdName, 'ho-so-tu-vi-nguoi-test.md');
    } else {
      assert.ok(mdName.includes('-nhap-'), mdName);
      assert.ok(htmlName.includes('-nhap-'), htmlName);
      assert.ok(mdName.includes(kind === 'mixed' ? 'mixed' : 'legacy'), mdName);
    }
  });
}

check('v3 còn thẻ [CL-...] trần = fail QC, chặn bản đầy đủ', () => {
  const states = makeStates('v3');
  states.palaces_core = { ...states.palaces_core, text: V3_TEXT + ' [CL-03]' };
  const gate = checkDossierExportAllowed(states, fullOptions(states));
  assert.equal(gate.ok, false);
  if (!gate.ok) assert.equal(gate.reason, 'cl_tag_leak');
  assert.throws(() => buildDossierMarkdownExport(chart, states, new Date(), fullOptions(states)));
});

check('v3 QC cũ / phụ lục thiếu vẫn fail-closed bản đầy đủ', () => {
  const states = makeStates('v3');
  const stale = fullOptions(states);
  stale.quickConclusion.sourceHash = 'stale';
  const g1 = checkDossierExportAllowed(states, stale);
  assert.equal(g1.ok, false);
  if (!g1.ok) assert.equal(g1.reason, 'qc_missing_or_stale');
  const noAppendix = { ...fullOptions(states), appendixPayload: null };
  const g2 = checkDossierExportAllowed(states, noAppendix);
  assert.equal(g2.ok, false);
  if (!g2.ok) assert.equal(g2.reason, 'appendix_missing');
});

check('cờ critical chưa xác nhận chặn cả nháp; xác nhận rồi mới qua', () => {
  const states = makeStates('mixed');
  states.chapter_overview = {
    ...states.chapter_overview,
    auditFlags: [
      {
        code: 'PALACE_GANZHI_MISMATCH',
        severity: 'critical',
        messageVi: 'Cờ kiểm chứng fixture.',
      } as any,
    ],
  };
  const blocked = checkDossierExportAllowed(states, {
    ...fullOptions(states),
    confirmedCriticalChapterIds: [],
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.reason, 'critical_unconfirmed');
  const allowed = checkDossierExportAllowed(states, {
    ...fullOptions(states),
    confirmedCriticalChapterIds: ['chapter_overview'],
    includeManualFlagWarningsForChapters: ['chapter_overview'],
  });
  assert.equal(allowed.ok, true);
  const omitted = checkDossierExportAllowed(states, fullOptions(states));
  assert.equal(omitted.ok, false, 'bo trong confirmedCriticalChapterIds phai fail-closed');
});

check('cache: chương legacy thiếu dấu ghi qua cache vẫn legacy; mixed không tự thành v3', () => {
  const map = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
  const storageKey = buildDossierStorageKey(chartKey);
  // Chương v3 thật trước, rồi chương legacy thiếu dấu.
  assert.equal(
    saveDossierSectionToCache(storage, chart, 'chapter_overview', {
      chapterId: 'chapter_overview',
      sectionCacheKey: buildDossierChapterCacheKey(chartKey, 'chapter_overview', DOSSIER_TEMPLATE_VERSION_V3),
      status: 'completed',
      text: V3_TEXT,
      templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
      updatedAt: Date.now(),
    }),
    true,
  );
  assert.equal(
    saveDossierSectionToCache(storage, chart, 'palaces_core', {
      chapterId: 'palaces_core',
      sectionCacheKey: buildDossierChapterCacheKey(chartKey, 'palaces_core'),
      status: 'completed',
      text: LEGACY_TEXT,
      updatedAt: Date.now(),
    }),
    true,
  );
  const readBack = readDossierCacheEntry(storage, storageKey, chart);
  assert.ok(readBack);
  assert.equal(readBack!.sections.palaces_core?.templateVersion, undefined);
  assert.equal(readBack!.templateVersion, undefined, 'cấp hồ sơ không được tự nâng v3');
  assert.equal(classifyDossierRecord(readBack), 'mixed');
  // Lưu lại lần nữa (mô phỏng lưu/QC) vẫn mixed.
  saveDossierSectionToCache(storage, chart, 'palaces_core', readBack!.sections.palaces_core!);
  const again = readDossierCacheEntry(storage, storageKey, chart);
  assert.equal(classifyDossierRecord(again), 'mixed');
});

check('cache key mang templateVersion; khóa legacy cũ vẫn khớp', () => {
  const v3Key = buildDossierChapterCacheKey(chartKey, 'palaces_core', DOSSIER_TEMPLATE_VERSION_V3);
  assert.ok(v3Key.endsWith(`::${DOSSIER_TEMPLATE_VERSION_V3}`), v3Key);
  assert.ok(isDossierChapterCacheKeyFor(v3Key, chartKey, 'palaces_core'));
  assert.ok(isDossierChapterCacheKeyFor(`${chartKey}::palaces_core`, chartKey, 'palaces_core'));
  assert.ok(!isDossierChapterCacheKeyFor(v3Key, chartKey, 'chapter_overview'));
});

check('sinh lại 1 chương legacy trong mixed: danh sách legacy giảm đúng chương đó', () => {
  const states = makeStates('mixed');
  const before = resolveDossierExportState(states, fullOptions(states));
  assert.deepEqual(
    before.legacyChapters.map((c) => c.chapterId),
    ['horizon_5y', 'horizon_10y'],
  );
  // Mô phỏng sinh lại thành công horizon_5y (đóng dấu provenance v3),
  // phần còn lại giữ nguyên.
  states.horizon_5y = {
    ...states.horizon_5y,
    text: V3_TEXT,
    templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
    sectionCacheKey: buildDossierChapterCacheKey(chartKey, 'horizon_5y', DOSSIER_TEMPLATE_VERSION_V3),
  };
  const after = resolveDossierExportState(states, fullOptions(states));
  assert.deepEqual(
    after.legacyChapters.map((c) => c.chapterId),
    ['horizon_10y'],
  );
  assert.equal(after.kind, 'draft-mixed');
});

check('ẩn thẻ lớp hiển thị không đụng dữ liệu gốc/sourceHash', () => {
  const hidden = hideSourceTagsForDisplay(LEGACY_TEXT, false);
  assert.ok(!hidden.includes('[CL-CTP-013]'));
  assert.ok(!hidden.includes('[Nguồn:'));
  assert.ok(!hidden.includes('Ghi Chú Kiểm Chứng'));
  assert.equal(hideSourceTagsForDisplay(LEGACY_TEXT, true), LEGACY_TEXT);
});

console.log(`\nSummary: ${pass} PASS / ${fail} FAIL`);
if (fail > 0) process.exit(1);
