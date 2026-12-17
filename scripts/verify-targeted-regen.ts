/**
 * Kiểm chứng targeted regen + severity gate V6 (panel 17/12/2026).
 * Offline 0 API: replay corpus live-goic (audit thật trên văn chương đã
 * sinh, mock ứng viên từ run khác), unit phân loại/giữ bản/cờ fail-closed,
 * vòng lặp mock (khóa chương đạt, QC cuối, trần vòng/gọi, 503 fail-fast).
 * Chạy: npx tsx scripts/verify-targeted-regen.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateChart } from '../src/lib/ziwei/algorithm.ts';
import { getDossierDynamicYears } from '../src/lib/ziwei/dossier-context.ts';
import { auditChapterStyle } from '../server/knowledge-base/style-audit.ts';
import { auditProxyClarity } from '../server/knowledge-base/clarity-gate.ts';
import { auditDossierSummaryText } from '../server/dossier-summary.ts';
import {
  classifyChapterVerdict,
  classifySeverity,
  classifySummaryVerdict,
  evaluateDossierV6,
  resolveTargetedRegenFlag,
  type ChapterSeverityInput,
} from '../server/gate-severity.ts';
import {
  isRegenCandidateBetter,
  runTargetedRegenLoop,
  type SeverityVerdict,
} from '../src/lib/dossier-v3/targeted-regen.ts';
import { DOSSIER_V3_WORD_BANDS } from '../src/lib/dossier-v3/word-bands.ts';

let pass = 0;
const ok = (cond: boolean, msg: string) => {
  assert.ok(cond, msg);
  pass += 1;
  console.log(`ok ${pass} - ${msg}`);
};

// ---------- a) Cờ env fail-closed ----------
ok(resolveTargetedRegenFlag({}).enabled === false, 'flag missing = off');
ok(resolveTargetedRegenFlag({ ZIWEI_TARGETED_REGEN: '0' }).enabled === false, 'flag 0 = off');
ok(resolveTargetedRegenFlag({ ZIWEI_TARGETED_REGEN: 'true' }).enabled === false, 'flag true = off (chi "1")');
ok(resolveTargetedRegenFlag({ ZIWEI_TARGETED_REGEN: '1' }).enabled === true, 'flag 1 = on');
ok(resolveTargetedRegenFlag({ ZIWEI_TARGETED_REGEN: '1' }).maxRounds === 2, 'rounds mac dinh 2');
ok(
  resolveTargetedRegenFlag({ ZIWEI_TARGETED_REGEN: '1', ZIWEI_TARGETED_REGEN_ROUNDS: '5' }).maxRounds === 2,
  'rounds kep tran 2 (bac vong 3)',
);
ok(
  resolveTargetedRegenFlag({ ZIWEI_TARGETED_REGEN: '1', ZIWEI_TARGETED_REGEN_ROUNDS: '0' }).maxRounds === 0,
  'rounds 0 giu 0',
);

// ---------- b) Phân loại severity V6 ----------
const baseInput = (over: Partial<ChapterSeverityInput>): ChapterSeverityInput => ({
  id: 'chapter_overview',
  sectionId: 'chapter_overview',
  wordCount: 700,
  band: { min: 600, max: 800 },
  clarityViolations: [],
  tuHoaViolations: 0,
  kyLabelViolationCount: 0,
  omissionCount: 0,
  missingPalaceSectionCount: 0,
  ...over,
});
{
  const v = classifySeverity(baseInput({
    clarityViolations: [{ rule: 'CL-08' }],
    tuHoaViolations: 1,
  }));
  ok(v.seriousCount === 2 && v.trigger && !v.passedV6, 'CL-08 + TU_HOA nghiem trong, trigger');
}
{
  const v = classifySeverity(baseInput({ clarityViolations: [{ rule: 'CL-03' }] }));
  ok(v.seriousCount === 0 && v.formalCount === 1 && !v.trigger && v.passedV6, 'CL-03 le ngoai QC/ch8: hinh thuc, khong trigger');
}
{
  const v = classifySeverity(baseInput({
    id: 'quick_conclusion', sectionId: 'quick_conclusion',
    wordCount: 400, band: { min: 350, max: 450 },
    clarityViolations: [{ rule: 'CL-03' }],
  }));
  ok(v.seriousCount === 0 && v.trigger && v.passedV6, 'CL-03 o QC: trigger co dieu kien, van qua cong V6');
}
{
  const v = classifySeverity(baseInput({
    id: 'palaces_core', sectionId: 'palaces_core',
    clarityViolations: [{ rule: 'CL-03' }, { rule: 'CL-03' }],
  }));
  ok(v.trigger && v.triggerReasons.includes('cl03_ge2'), 'CL-03 >=2/chuong: trigger');
}
{
  const below31 = classifySeverity(baseInput({ wordCount: 414 })); // 600*0.69, lech 31%
  const below30 = classifySeverity(baseInput({ wordCount: 420 })); // dung 30%
  const below11 = classifySeverity(baseInput({ wordCount: 534 })); // lech 11%
  const above31 = classifySeverity(baseInput({ wordCount: 1048 })); // 800*1.31
  ok(below31.serious.includes('BAND_GT30'), 'band lech >30% duoi dai nghiem trong');
  ok(above31.serious.includes('BAND_GT30'), 'band lech >30% tren dai nghiem trong');
  ok(below30.seriousCount === 0 && below30.formal.includes('BAND_LE30'), 'band lech dung 30% hinh thuc');
  ok(below11.seriousCount === 0 && below11.formal.includes('BAND_LE30'), 'band lech 11% hinh thuc (noi tu 10%)');
}
{
  const v = classifySeverity(baseInput({
    kp3CriticalCodes: ['PALACE_GANZHI_MISMATCH'],
    unmatchedSourceTokenCount: 1,
    kyLabelViolationCount: 1,
    omissionCount: 1,
  }));
  ok(v.seriousCount === 4, 'KP3/token bia/Ky label/omission nghiem trong');
}
{
  const v = classifySeverity(baseInput({
    clarityViolations: [{ rule: 'CL-01' }, { rule: 'CL-05' }, { rule: 'CL-07' }],
    r01Violations: 1, r03Violations: 1, r05Violations: 1,
    ratioExceeded: true, proxyFailedCount: 2, styleScore: 9,
    checklistViolationCount: 1,
  }));
  ok(v.seriousCount === 0 && !v.trigger && v.passedV6 && v.formalCount >= 8, 'CL-01/05/07 r01/r03/r05 ratio proxy styleScore checklist: hinh thuc');
}
{
  const v = classifySeverity(baseInput({ wordCount: 0, emptyOrError: true }));
  ok(v.seriousCount === 999 && v.trigger && !v.passedV6, 'rong/loi = 999 nghiem trong');
}

// ---------- c) Giữ bản ứng viên ----------
const verdict = (over: Partial<SeverityVerdict>): SeverityVerdict => ({
  id: 'x', serious: [], formal: [], seriousCount: 0, formalCount: 0,
  cl03Count: 0, trigger: false, triggerReasons: [], passedV6: true,
  wordCount: 700, bandDeviationPct: 0, ...over,
});
ok(isRegenCandidateBetter(
  verdict({ serious: ['CL-08', 'CL-08'], seriousCount: 2 }),
  verdict({ serious: ['CL-08'], seriousCount: 1 }),
), 'giu ban it nghiem trong hon');
ok(isRegenCandidateBetter(
  verdict({ serious: ['CL-08'], seriousCount: 1, formal: ['R01', 'R03'], formalCount: 2 }),
  verdict({ serious: ['CL-08'], seriousCount: 1, formal: ['R01'], formalCount: 1 }),
), 'bang nghiem trong, it hinh thuc hon thi giu');
ok(!isRegenCandidateBetter(
  verdict({ serious: ['TU_HOA', 'TU_HOA'], seriousCount: 2 }),
  verdict({ serious: ['CL-08'], seriousCount: 1 }),
), 'ma nghiem trong MOI bi tu choi du so luong giam');
ok(!isRegenCandidateBetter(
  verdict({ serious: ['CL-08'], seriousCount: 1 }),
  verdict({ serious: ['EMPTY_OR_ERROR'], seriousCount: 999 }),
), 'ung vien loi/rong khong thang ban that');
ok(isRegenCandidateBetter(
  verdict({ serious: ['EMPTY_OR_ERROR'], seriousCount: 999 }),
  verdict({ serious: ['CL-08'], seriousCount: 1 }),
), 'ban that thang ban cu loi/rong');
ok(!isRegenCandidateBetter(verdict({}), verdict({})), 'hoa toan bo giu ban cu');

// ---------- i) Cổng LOCK V6 ----------
{
  const clean: Record<string, SeverityVerdict> = {};
  for (const id of ['quick_conclusion', 'chapter_overview', 'palaces_core']) {
    clean[id] = verdict({ id });
  }
  ok(evaluateDossierV6(clean, 6000, 10).lockV6, 'LOCK: sach nghiem trong + tong + B2 10/10');
  ok(!evaluateDossierV6(clean, 6000, 9).lockV6, 'B2 9/10 chan LOCK');
  ok(!evaluateDossierV6(clean, 5400, 10).lockV6, 'tong ngoai 5500-6500 chan LOCK');
  const cl08 = { ...clean, palaces_core: verdict({ id: 'palaces_core', serious: ['CL-08'], seriousCount: 1, passedV6: false }) };
  ok(!evaluateDossierV6(cl08, 6000, 10).lockV6, 'CL-08 chan LOCK');
  const cl03 = { ...clean, palaces_core: verdict({ id: 'palaces_core', formal: ['CL-03'], formalCount: 1, cl03Count: 1 }) };
  ok(evaluateDossierV6(cl03, 6000, 10).lockV6, 'CL-03 hinh thuc khong chan LOCK V6');
}

// ---------- Replay corpus live-goic (audit thật, 0 API) ----------
const chart = generateChart({
  name: 'Đỗ Vũ Toàn', year: 1977, month: 7, day: 26, hour: 5,
  gender: 'male', city: 'Hà Nội', longitude: 105.85,
});
const dyn = getDossierDynamicYears();
const CFG: Record<string, { sectionId: string; chapterMode: string; bandKey: keyof typeof DOSSIER_V3_WORD_BANDS }> = {
  quick_conclusion: { sectionId: 'quick_conclusion', chapterMode: 'overview', bandKey: 'quick_conclusion' },
  chapter_overview: { sectionId: 'chapter_overview', chapterMode: 'overview', bandKey: 'chapter_1' },
  palaces_core: { sectionId: 'palaces_core', chapterMode: 'palace_group', bandKey: 'chapter_2' },
  palaces_family: { sectionId: 'palaces_family', chapterMode: 'palace_group', bandKey: 'chapter_3' },
  palaces_social_health: { sectionId: 'palaces_social_health', chapterMode: 'palace_group', bandKey: 'chapter_4' },
  period_current: { sectionId: `year_${dyn.currentYear}`, chapterMode: 'period', bandKey: 'chapter_5' },
  period_next: { sectionId: `year_${dyn.nextYear}`, chapterMode: 'period', bandKey: 'chapter_6' },
  horizon_5y: { sectionId: 'horizon_5y', chapterMode: 'horizon', bandKey: 'chapter_7' },
  horizon_10y: { sectionId: 'horizon_10y', chapterMode: 'horizon', bandKey: 'chapter_8' },
};
const stripTail = (text: string): string => {
  const marker = '*Lưu ý: Nội dung tham khảo';
  const i = text.lastIndexOf(marker);
  if (i < 0) return text;
  const lineEnd = text.indexOf('\n', i);
  return lineEnd < 0 ? text : text.slice(0, lineEnd);
};
interface CorpusRun {
  name: string;
  texts: Record<string, string>;
  verdicts: Record<string, SeverityVerdict>;
  totalWords: number;
}
function auditRun(name: string, chapters: Array<{ id: string; text: string }>): CorpusRun {
  const texts: Record<string, string> = {};
  for (const c of chapters) texts[c.id] = stripTail(c.text ?? '');
  const summaryId = (id: string) =>
    id === 'period_current' ? `year_${dyn.currentYear}` : id === 'period_next' ? `year_${dyn.nextYear}` : id;
  const verdicts: Record<string, SeverityVerdict> = {};
  let totalWords = 0;
  for (const c of chapters) {
    const cfg = CFG[c.id];
    if (!cfg) continue;
    const band = DOSSIER_V3_WORD_BANDS[cfg.bandKey];
    const text = texts[c.id];
    const style = auditChapterStyle(text, {
      sectionId: cfg.sectionId,
      chapterMode: cfg.chapterMode,
      expectedMinWords: band.min,
      expectedMaxWords: band.max,
      chart,
    } as Parameters<typeof auditChapterStyle>[1]);
    const proxy = auditProxyClarity(text, { sectionId: cfg.sectionId });
    if (c.id === 'quick_conclusion' || c.id === 'horizon_10y') {
      const srcIds = chapters
        .map((x) => x.id)
        .filter((id) => id !== 'quick_conclusion' && (c.id === 'quick_conclusion' || id !== 'horizon_10y'));
      const summary = auditDossierSummaryText(
        text,
        srcIds.map((id) => ({ id: summaryId(id), text: texts[id] })),
        c.id === 'quick_conclusion' ? 'qc' : 'checklist',
      );
      verdicts[c.id] = classifySummaryVerdict(c.id, summary, style, band, {
        proxyFailedCount: proxy.failedCount,
        emptyOrError: !text.trim(),
      });
    } else {
      verdicts[c.id] = classifyChapterVerdict(c.id, cfg.sectionId, style, band, {
        proxyFailedCount: proxy.failedCount,
        emptyOrError: !text.trim(),
      });
    }
    totalWords += verdicts[c.id].wordCount;
  }
  return { name, texts, verdicts, totalWords };
}

const corpusRoot = '/home/hatch/workspace/ziwei-kb-distill/work/goi-b/live-goic';
const runs: CorpusRun[] = [];
if (fs.existsSync(corpusRoot)) {
  const dirs = fs.readdirSync(corpusRoot).sort();
  for (const dir of dirs) {
    if (runs.length >= 6) break;
    const ckpt = path.join(corpusRoot, dir, 'saint-goic-checkpoint.json');
    if (!fs.existsSync(ckpt)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(ckpt, 'utf8')) as {
        chapters?: Array<{ id: string; text: string }>;
      };
      const chapters = data.chapters ?? [];
      if (chapters.length !== 9) continue;
      if (!chapters.every((c) => (c.text ?? '').trim().length > 0)) continue;
      runs.push(auditRun(dir, chapters));
    } catch {
      // checkpoint hong: bo qua, khong bia so
    }
  }
}
if (runs.length === 0) {
  console.log('SKIP replay: corpus live-goic khong co checkpoint 9 chuong');
} else {
  for (const run of runs) {
    const seriousChapters = Object.values(run.verdicts).filter((v) => v.seriousCount > 0);
    const triggerChapters = Object.values(run.verdicts).filter((v) => v.trigger);
    console.log(
      `replay ${run.name}: total=${run.totalWords} seriousChapters=${seriousChapters.length}/9 trigger=${triggerChapters.length}/9 ` +
      seriousChapters.map((v) => `${v.id}[${[...new Set(v.serious)].join('+')}]`).join(' '),
    );
  }
  ok(runs.length >= 3, `replay corpus that: ${runs.length} run 9 chuong audit 0 API`);
  ok(
    runs.every((r) => Object.keys(r.verdicts).length === 9),
    'replay: du verdict 9 chuong moi run',
  );
}

// ---------- d) Vòng lặp trên replay: khóa chương đạt, trần ----------
{
  const run = runs.find((r) => Object.values(r.verdicts).some((v) => v.trigger && v.id !== 'quick_conclusion'));
  if (run) {
    const other = runs.find((r) => r.name !== run.name) ?? run;
    const called: string[] = [];
    const currentTexts = { ...run.texts };
    const result = await runTargetedRegenLoop({
      enabled: true,
      audit: async () => {
        const fresh = auditRun(run.name, Object.entries(currentTexts).map(([id, text]) => ({ id, text })));
        return { verdicts: fresh.verdicts, totalWords: fresh.totalWords, lockV6: false };
      },
      auditCandidate: async (id, text) => {
        const fresh = auditRun(run.name, Object.entries({ ...currentTexts, [id]: text }).map(([cid, t]) => ({ id: cid, text: t })));
        return fresh.verdicts[id];
      },
      regenChapter: async (id) => {
        called.push(id);
        return { text: other.texts[id] ?? '' };
      },
      regenQc: async () => {
        called.push('quick_conclusion');
        return { text: other.texts['quick_conclusion'] ?? '' };
      },
      applyChapter: (id, text) => { currentTexts[id] = text; },
      applyQc: (text) => { currentTexts['quick_conclusion'] = text; },
    });
    // Khoa = khong trigger tai audit cua vong do. QC/ch.8 co the MOI
    // trigger o vong sau khi chuong nguon doi ban (token la so nguon) —
    // do la trigger that, khong phai pha khoa. Chuong thuong khac khoa
    // ban dau khong bao gio bi goi.
    const initialTrigger = new Set(
      Object.values(run.verdicts).filter((v) => v.trigger).map((v) => v.id),
    );
    ok(
      called.every(
        (id) =>
          initialTrigger.has(id) ||
          id === 'quick_conclusion' ||
          id === 'horizon_10y',
      ),
      'replay loop: chuong thuong khoa khong bi regen (QC/ch8 chi khi moi trigger)',
    );
    ok(
      called.length === 0 || initialTrigger.has(called[0]),
      'replay loop: goi dau tien la chuong trigger ban dau',
    );
    ok(result.endpointCalls <= 8, `replay loop: endpointCalls=${result.endpointCalls} <=8`);
    ok(result.roundsRun <= 2, `replay loop: rounds=${result.roundsRun} <=2`);
    console.log(`replay loop ${run.name}: kept=${result.kept.length} rejected=${result.rejected.length} remaining=${result.remainingSerious.map((r) => r.id).join(',') || 'none'} reason=${result.stoppedReason}`);
  } else {
    console.log('SKIP replay loop: khong run nao co trigger');
  }
}

// ---------- e) Cờ tắt: 0 gọi ----------
{
  let auditCalls = 0;
  let regenCalls = 0;
  const result = await runTargetedRegenLoop({
    enabled: false,
    audit: async () => { auditCalls += 1; return { verdicts: {}, totalWords: 0, lockV6: false }; },
    auditCandidate: async () => verdict({}),
    regenChapter: async () => { regenCalls += 1; return { text: 'x' }; },
    regenQc: async () => { regenCalls += 1; return { text: 'x' }; },
    applyChapter: () => {},
    applyQc: () => {},
  });
  ok(result.stoppedReason === 'disabled' && auditCalls === 0 && regenCalls === 0 && result.endpointCalls === 0,
    'co tat: 0 audit, 0 regen (fail-closed)');
}

// ---------- f) 503 fail-fast + giữ bản cũ ----------
const syntheticVerdicts = (n: number): Record<string, SeverityVerdict> => {
  const out: Record<string, SeverityVerdict> = {};
  const ids = ['chapter_overview', 'palaces_core', 'palaces_family', 'palaces_social_health', 'period_current', 'period_next', 'horizon_5y', 'horizon_10y', 'quick_conclusion'];
  for (let i = 0; i < n; i += 1) {
    out[ids[i]] = verdict({
      id: ids[i], serious: ['CL-08'], seriousCount: 1,
      trigger: true, triggerReasons: ['serious'], passedV6: false,
    });
  }
  return out;
};
{
  let applied = 0;
  const verdicts = syntheticVerdicts(5);
  const result = await runTargetedRegenLoop({
    enabled: true,
    audit: async () => ({ verdicts, totalWords: 6000, lockV6: false }),
    auditCandidate: async (id) => verdict({ id }),
    regenChapter: async () => ({ text: '', error: 'HTTP 503', unavailable: true }),
    regenQc: async () => ({ text: '', error: 'HTTP 503', unavailable: true }),
    applyChapter: () => { applied += 1; },
    applyQc: () => { applied += 1; },
  });
  ok(result.stoppedReason === 'infra_unavailable', '503 fail-fast: >50% unavailable sau >=4 attempt');
  ok(applied === 0 && result.remainingSerious.length === 5, 'ung vien loi: giu ban cu, ghi ro chuong chua dat');
  ok(result.endpointCalls === 4, `fail-fast dung o 4 attempt (calls=${result.endpointCalls})`);
}

// ---------- g) QC cuối + chỉ giữ khi tốt hơn ----------
{
  const order: string[] = [];
  const verdicts: Record<string, SeverityVerdict> = {
    palaces_core: verdict({ id: 'palaces_core', serious: ['CL-08'], seriousCount: 1, trigger: true, triggerReasons: ['serious'], passedV6: false }),
    quick_conclusion: verdict({ id: 'quick_conclusion', serious: ['CL-08'], seriousCount: 1, trigger: true, triggerReasons: ['serious'], passedV6: false }),
  };
  let qcApplied = 0;
  const result = await runTargetedRegenLoop({
    enabled: true,
    maxRounds: 1,
    audit: async () => ({ verdicts, totalWords: 6000, lockV6: false }),
    auditCandidate: async (id) => (id === 'quick_conclusion'
      ? verdict({ id, serious: ['CL-08', 'CL-08'], seriousCount: 2, trigger: true, passedV6: false })
      : verdict({ id })),
    regenChapter: async (id) => { order.push(id); return { text: 'ban moi' }; },
    regenQc: async () => { order.push('quick_conclusion'); return { text: 'qc xau hon' }; },
    applyChapter: () => {},
    applyQc: () => { qcApplied += 1; },
  });
  ok(order.join(',') === 'palaces_core,quick_conclusion', 'QC sinh lai CUOI sau chuong nguon');
  ok(qcApplied === 0, 'QC xau hon bi tu choi, giu QC cu');
  ok(result.kept.some((k) => k.id === 'palaces_core'), 'chuong tot hon duoc giu');
}
{
  // Khong trigger + khong chuong doi -> QC khong bi goi
  let qcCalls = 0;
  const verdicts: Record<string, SeverityVerdict> = {
    palaces_core: verdict({ id: 'palaces_core' }),
    quick_conclusion: verdict({ id: 'quick_conclusion' }),
  };
  const result = await runTargetedRegenLoop({
    enabled: true,
    audit: async () => ({ verdicts, totalWords: 6000, lockV6: true }),
    auditCandidate: async (id) => verdict({ id }),
    regenChapter: async () => ({ text: 'x' }),
    regenQc: async () => { qcCalls += 1; return { text: 'x' }; },
    applyChapter: () => {},
    applyQc: () => {},
  });
  ok(qcCalls === 0 && result.endpointCalls === 0 && result.stoppedReason === 'no_trigger',
    'khong trigger: 0 goi, QC khong sinh lai');
}

{
  // Chuong trigger nhung ung vien bi tu choi (nguon khong doi) + QC sach
  // -> QC khong duoc sinh lai (QC cuoi chi khi trigger hoac nguon doi).
  let qcCalls = 0;
  const verdicts: Record<string, SeverityVerdict> = {
    palaces_core: verdict({ id: 'palaces_core', serious: ['CL-08'], seriousCount: 1, trigger: true, triggerReasons: ['serious'], passedV6: false }),
    quick_conclusion: verdict({ id: 'quick_conclusion' }),
  };
  const result = await runTargetedRegenLoop({
    enabled: true,
    maxRounds: 1,
    audit: async () => ({ verdicts, totalWords: 6000, lockV6: false }),
    auditCandidate: async (id) => verdict({ id, serious: ['CL-08', 'CL-08'], seriousCount: 2, trigger: true, passedV6: false }),
    regenChapter: async () => ({ text: 'ban xau hon' }),
    regenQc: async () => { qcCalls += 1; return { text: 'qc' }; },
    applyChapter: () => {},
    applyQc: () => {},
  });
  ok(qcCalls === 0, 'QC sach + nguon khong doi: khong sinh lai QC');
  ok(result.remainingSerious.some((r) => r.id === 'palaces_core'), 'chuong chua dat duoc ghi ro sau vong');
}

// ---------- h) Trần gọi endpoint ----------
{
  const verdicts = syntheticVerdicts(9);
  const attempted = new Set<string>();
  const result = await runTargetedRegenLoop({
    enabled: true,
    audit: async () => ({ verdicts, totalWords: 6000, lockV6: false }),
    auditCandidate: async (id) => verdict({ id, serious: ['CL-08'], seriousCount: 1, trigger: true, passedV6: false }),
    regenChapter: async (id) => { attempted.add(id); return { text: 'ban moi khong tot hon' }; },
    regenQc: async () => { attempted.add('quick_conclusion'); return { text: 'qc' }; },
    applyChapter: () => {},
    applyQc: () => {},
  });
  ok(result.endpointCalls <= 8, `tran goi endpoint: calls=${result.endpointCalls} <=8`);
  ok(result.roundsRun <= 2, `tran vong: rounds=${result.roundsRun} <=2`);
}

console.log(`\nPASS verify-targeted-regen: ${pass} asserts, replay runs=${runs.length}, 0 API`);
