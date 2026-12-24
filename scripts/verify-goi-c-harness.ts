/**
 * Kiem chung harness do do tin cay + cau hinh model 18/12/2026. Offline 0 API:
 * manifest hash/order/state, verdict LOCK/text-fail/infra, attempt diff,
 * replay checkpoint run31 Saint LOCK + run33 7/9 qua audit V6 local,
 * cau hinh model sinh 3.5 / du phong 3.1 / sua 3.5.
 * Chay: npx tsx scripts/verify-goi-c-harness.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { generateChart } from '../src/lib/ziwei/algorithm.ts';
import { auditChapterStyle } from '../server/knowledge-base/style-audit.ts';
import { auditProxyClarity } from '../server/knowledge-base/clarity-gate.ts';
import { classifyChapterVerdict, evaluateDossierV6 } from '../server/gate-severity.ts';
import { DOSSIER_V3_WORD_BANDS } from '../src/lib/dossier-v3/word-bands.ts';
import { STRUCTURED_CL_REPAIR_MODEL } from '../src/lib/dossier-v3/structured-cl.ts';
import { DEFAULT_MODEL, FALLBACK_MODEL, DEFAULT_MODEL_RPD_CAPS, DEFAULT_SUPPORTED_MODELS } from '../server/key-pool/types.ts';
import {
  parseManifest, emptyState, assertOrder, recordResult, summarize,
  classifyRunVerdict, diffAttempts, flashAttemptTotal, bandWarningCount,
} from './goi-c-harness-lib.ts';

let pass = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); pass += 1; console.log(`ok ${pass} - ${msg}`); };

// Cau hinh model Saint chot 18/12/2026
ok(DEFAULT_MODEL === 'gemini-3.5-flash-lite', 'sinh chinh flash-lite 3.5');
ok(FALLBACK_MODEL === 'gemini-3.1-flash-lite', 'du phong flash-lite 3.1 thay gemma');
ok(STRUCTURED_CL_REPAIR_MODEL === 'gemini-3.5-flash-lite', 'sua van flash-lite 3.5 thay hydrogen');
ok(DEFAULT_MODEL_RPD_CAPS['gemini-3.1-flash-lite'] === 500, 'RPD 3.1 = 500');
ok(DEFAULT_SUPPORTED_MODELS.includes('gemini-3.1-flash-lite'), 'supported models co 3.1');

// Manifest khoa hash + thu tu
const raw = fs.readFileSync('/home/hatch/workspace/ziwei-kb-distill/work/goi-b/MANIFEST-DO-TIN-CAY-20261217.json', 'utf8');
const m = parseManifest(raw, '9e398d2a4693336579cda59668aa08003d87a98e3f3a91ea45bf7f49a32e34c7');
ok(m.order[0] === 'F01' && m.order.length === 16 && m.reserveOrder.length === 4, 'manifest F01..F16 + R01..R04');
assert.throws(() => parseManifest(raw.replace('F01', 'F99'), '9e398d2a4693336579cda59668aa08003d87a98e3f3a91ea45bf7f49a32e34c7'));
ok(true, 'manifest sai hash bi chan');
let s = emptyState(m.sha256);
assertOrder(m, s, 'F01', false); ok(true, 'order F01 dau tien');
assert.throws(() => assertOrder(m, s, 'F02', false)); ok(true, 'order nhay F02 bi chan');
s = recordResult(s, 'F01', 'infra', 'run-x');
assertOrder(m, s, 'R01', false); ok(true, 'infra F01 -> du phong R01');
s = recordResult(s, 'R01', 'LOCK', 'run-y');
assertOrder(m, s, 'F02', false); ok(true, 'sau R01 LOCK -> F02');
ok(summarize(s).measured === 1 && summarize(s).lock === 1, 'summarize measured/lock');
assert.throws(() => recordResult(s, 'R01', 'LOCK', 'run-z')); ok(true, 'trung ket qua bi chan');

// Verdict phan loai
ok(classifyRunVerdict({ lockV6: true, chapterErrors: [], auditOk: true }) === 'LOCK', 'verdict LOCK');
ok(classifyRunVerdict({ lockV6: false, chapterErrors: [], auditOk: true }) === 'text-fail', 'verdict text-fail');
ok(classifyRunVerdict({ lockV6: false, chapterErrors: [{ id: 'a', error: 'HTTP 503', textEmpty: true }], auditOk: true }) === 'infra', 'verdict infra 503');
ok(classifyRunVerdict({ lockV6: true, chapterErrors: [], auditOk: false }) === 'infra', 'audit hong = infra khong LOCK gia');

// Attempt diff theo model/project
const diff = diffAttempts(
  [{ projectKey: 'p1', model: 'gemini-3.5-flash-lite', pacificDate: '2026-12-19', attempts: 10, cap: 500 }],
  [
    { projectKey: 'p1', model: 'gemini-3.5-flash-lite', pacificDate: '2026-12-19', attempts: 55, cap: 500 },
    { projectKey: 'p2', model: 'gemini-3.1-flash-lite', pacificDate: '2026-12-19', attempts: 3, cap: 500 },
    { projectKey: 'p1', model: 'gemini-4-hydrogen', pacificDate: '2026-12-19', attempts: 1, cap: 20 },
  ],
);
ok(flashAttemptTotal(diff) === 48, 'flash attempts 45+3=48 gom du phong, tru hydrogen');
ok(bandWarningCount({ a: { bandDeviationPct: 0.2 }, b: { bandDeviationPct: 0.05 }, c: { bandDeviationPct: 0.31 } }) === 1, 'band warning 10-30% dem dung');

// Replay checkpoint cu 0 API: run31 Saint LOCK, run33 Saint khong LOCK
const CFG: Record<string, { sectionId: string; chapterMode: string; bandKey: string }> = {
  quick_conclusion: { sectionId: 'quick_conclusion', chapterMode: 'overview', bandKey: 'quick_conclusion' },
  chapter_overview: { sectionId: 'chapter_overview', chapterMode: 'overview', bandKey: 'chapter_1' },
  palaces_core: { sectionId: 'palaces_core', chapterMode: 'palace_group', bandKey: 'chapter_2' },
  palaces_family: { sectionId: 'palaces_family', chapterMode: 'palace_group', bandKey: 'chapter_3' },
  palaces_social_health: { sectionId: 'palaces_social_health', chapterMode: 'palace_group', bandKey: 'chapter_4' },
  period_current: { sectionId: 'year_2026', chapterMode: 'period', bandKey: 'chapter_5' },
  period_next: { sectionId: 'year_2027', chapterMode: 'period', bandKey: 'chapter_6' },
  horizon_5y: { sectionId: 'horizon_5y', chapterMode: 'horizon', bandKey: 'chapter_7' },
  horizon_10y: { sectionId: 'horizon_10y', chapterMode: 'horizon', bandKey: 'chapter_8' },
};
function replay(dir: string) {
  const ck = JSON.parse(fs.readFileSync(`${dir}/saint-goic-checkpoint.json`, 'utf8'));
  const chart = generateChart({ name: 'Đỗ Vũ Toàn', year: 1977, month: 7, day: 26, hour: 5, gender: 'male', city: 'Hà Nội', longitude: 105.85 });
  const verdicts: Record<string, any> = {};
  let total = 0;
  for (const c of ck.chapters) {
    const cfg = CFG[c.id];
    const band = (DOSSIER_V3_WORD_BANDS as any)[cfg.bandKey];
    const a = auditChapterStyle(c.text, { sectionId: cfg.sectionId, chapterMode: cfg.chapterMode, expectedMinWords: band.min, expectedMaxWords: band.max, chart } as any);
    const proxy = auditProxyClarity(c.text, { sectionId: cfg.sectionId });
    verdicts[c.id] = classifyChapterVerdict(c.id, cfg.sectionId, a, band, { proxyFailedCount: proxy.failedCount, emptyOrError: !c.text || !!c.error });
    total += a.wordCount;
  }
  return { verdicts, total, chapters: ck.chapters.length };
}
const root = '/home/hatch/workspace/ziwei-kb-distill/work/goi-b/live-goic';
const r31 = replay(`${root}/run31-sol-opt`);
console.log(`replay run31: chapters=${r31.chapters} total=${r31.total} serious=${Object.values(r31.verdicts).filter((v: any) => !v.passedV6).length}`);
ok(r31.chapters === 8 && Object.values(r31.verdicts).every((v: any) => v.passedV6), 'replay run31 8 chuong checkpoint sach nghiem trong (QC trong audit json, LOCK da biet)');
const r33 = replay(`${root}/run33-hydrogen-opt`);
const serious33 = Object.values(r33.verdicts).filter((v: any) => !v.passedV6).length;
console.log(`replay run33: chapters=${r33.chapters} total=${r33.total} seriousChapters=${serious33}`);
ok(r33.chapters === 8 && serious33 === 0, 'replay run33 sach nghiem trong V6 (truot cong cu CL-03/05+R01 la hinh thuc)');

console.log(`\nPASS verify-goi-c-harness: ${pass} asserts, 0 API`);
