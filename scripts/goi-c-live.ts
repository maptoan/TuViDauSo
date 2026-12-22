// Gói C C-3 harness (coordinator glue, not app code). Gói 1 kho khóa
// 15/12/2026: KHONG smoke that tung khoa, KHONG reset .data moi run
// (giu so quota/cooldown), dedicated test khong chua J0sQ (chi san xuat).
// Mot lan goi
// endpoint moi chuong (khong retry harness), checkpoint danh tinh, dung
// khi truot cong co hoc/quota, khoa SHA-256 truoc khi cham CL-06'.
// Run: node_modules/.bin/tsx scripts/goi-c-live.ts <saint|an|all>
import { spawn, ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { generateChart } from '../src/lib/ziwei/algorithm.ts';
import { buildYunxianPeriodContext } from '../src/lib/ziwei/yunxian-context.ts';
import { getDossierDynamicYears } from '../src/lib/ziwei/dossier-context.ts';
import { auditChapterStyle } from '../server/knowledge-base/style-audit.ts';
import { classifyAdvisorySentences } from '../server/knowledge-base/clarity-gate.ts';
import { buildAppendixB1, buildAppendixB2, buildAppendixB3Examples, collectAppendixB4Ids } from '../src/lib/dossier-v3/appendix-builders.ts';
import { renderAppendixMarkdown } from '../src/lib/dossier-v3/appendix-render.ts';
import { DOSSIER_V3_WORD_BANDS } from '../src/lib/dossier-v3/word-bands.ts';
import { getSiHuaByStem, getYearStemIndex } from '../src/lib/ziwei/sihua.ts';
import { translateStarName } from '../src/lib/ziwei/vi-i18n.ts';
import { countCl08BankInsertions } from '../src/lib/dossier-v3/structured-cl.ts';
import {
  parseManifest, emptyState, assertOrder, recordResult, summarize,
  classifyRunVerdict, diffAttempts, flashAttemptTotal, bandWarningCount,
  type MeasureState,
} from './goi-c-harness-lib.ts';

const BASE = 'http://127.0.0.1:3000';
const OUT_BASE = '/home/hatch/workspace/ziwei-kb-distill/work/goi-b/live-goic';
const RUN_DIR = process.env.GOI_C_RUN_DIR ?? '';
if (!RUN_DIR) throw new Error('GOI_C_RUN_DIR bat buoc (thu muc theo luot, chong ghi de hien vat)');
const OUT_DIR = `${OUT_BASE}/${RUN_DIR}`;
const argvChart = process.argv[2] ?? '';
if (existsSync(OUT_DIR) && process.env.GOI_C_RESUME !== '1' && argvChart !== 'an') throw new Error(`OUT_DIR da ton tai ${OUT_DIR}, tu choi ghi de (tran luot CL-08-B)`);
mkdirSync(OUT_DIR, { recursive: true });

const CHARTS: Record<string, any> = {
  saint: { name: 'Đỗ Vũ Toàn', year: 1977, month: 7, day: 26, hour: 5, gender: 'male', city: 'Hà Nội', longitude: 105.85 },
  an: { name: 'Nguyễn Văn An', year: 1995, month: 8, day: 16, hour: 5, gender: 'male', city: 'Hà Nội', longitude: 105.85 },
};
// Do do tin cay 18/12/2026: la hu cau manifest khoa hash, thu tu F01..,
// du phong R01.. chi thay la infra. Saint/An hoi quy khong tinh n=16.
const MANIFEST_PATH = '/home/hatch/workspace/ziwei-kb-distill/work/goi-b/MANIFEST-DO-TIN-CAY-20261217.json';
const MANIFEST_FILE_SHA = '9e398d2a4693336579cda59668aa08003d87a98e3f3a91ea45bf7f49a32e34c7';
const STATE_PATH = process.env.GOI_C_MEASURE_STATE ?? `${OUT_BASE}/do-tin-cay-20261217-state.json`;
const DRY_RUN = process.env.GOI_C_DRY_RUN === '1';
function loadManifest() {
  return parseManifest(readFileSync(MANIFEST_PATH, 'utf8'), MANIFEST_FILE_SHA);
}
function loadState(manifestSha: string): MeasureState {
  if (existsSync(STATE_PATH)) return JSON.parse(readFileSync(STATE_PATH, 'utf8'));
  return emptyState(manifestSha);
}
function chartInput(key: string): any {
  if (CHARTS[key]) return CHARTS[key];
  const m = loadManifest();
  const c = m.charts.find((x) => x.id === key);
  if (!c) throw new Error(`CHART_UNKNOWN ${key} (saint|an|F01..F16|R01..R04)`);
  return { name: c.name, year: c.year, month: c.month, day: c.day, hour: c.hour, gender: c.gender, city: c.city, longitude: c.longitude };
}
const isMeasureChart = (key: string) => /^[FR]\d{2}$/.test(key);

function countWords(t: string): number {
  return t.split(/\s+/).filter(Boolean).length;
}

async function waitServer(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/ai-diagnostics`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('server not ready');
}

async function postJson(path: string, body: unknown): Promise<any> {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

async function postSse(path: string, body: unknown): Promise<{ text: string; meta: any; error?: string }> {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok || !r.body) {
    const t = await r.text().catch(() => '');
    return { text: '', meta: null, error: `HTTP ${r.status}: ${t.slice(0, 300)}` };
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let acc = '';
  let meta: any = null;
  let error: string | undefined;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (payload === '[DONE]') continue;
      try {
        const p = JSON.parse(payload);
        if (typeof p?.replaceChapterText === 'string') acc = p.replaceChapterText;
        if (p?.delta?.text) acc += p.delta.text;
        if (p?.meta) meta = p.meta;
        if (p?.error) error = p.message || p.error;
        if (p?.interrupted) error = p.message || 'interrupted';
      } catch {}
    }
  }
  return { text: acc, meta, error };
}

// Panel C-3: khong retry endpoint o harness. Retry san xuat trong server
// (generateWithRetry maxRetries mac dinh 2 + pha QC/ch.8) la ngan sach da
// dang ky; loi endpoint/trang thai khong xac dinh thi dung, bao so.
async function genWithRetry(path: string, body: unknown, label: string) {
  return postSse(path, body);
}

async function postJsonRetry(path: string, body: unknown, label: string) {
  return postJson(path, body);
}

function stripTail(text: string): string {
  const marker = '*Lưu ý: Nội dung tham khảo';
  const i = text.lastIndexOf(marker);
  if (i < 0) return text;
  const lineEnd = text.indexOf('\n', i);
  return lineEnd < 0 ? text : text.slice(0, lineEnd);
}

async function importKeys(): Promise<void> {
  const raw = readFileSync('/home/hatch/workspace/ziwei-kb-distill/work/keys-tuvi-server-dedicated.txt', 'utf8');
  const keys = Array.from(new Set(raw.match(/AIza[\w-]+|AQ\.[\w-]+/g) ?? []));
  const dedicatedTails = keys.map((k) => k.slice(-4));
  console.log(`dedicated test keys: ${keys.length} tails=${dedicatedTails.join(',')} (khong in khoa)`);
  if (dedicatedTails.includes('J0sQ')) {
    throw new Error('DEDICATED_CONTAINS_J0sQ khoa san xuat lot vao dedicated test, dung truoc khi sinh');
  }
  if (keys.length === 0) throw new Error('DEDICATED_EMPTY khong co khoa test');
  const prev = await postJson('/api/key-pool/preview', { rawInput: keys.join('\n') });
  console.log('preview status', prev.status, 'recognized', prev.json?.recognizedCount);
  if (prev.json?.previewSessionId) {
    const imp = await postJson('/api/key-pool/import', { previewSessionId: prev.json.previewSessionId });
    console.log('import status', imp.status, JSON.stringify(imp.json).slice(0, 200));
  }
  // Tach test/san xuat tuyet doi trong pool cuc bo ben (.data khong reset):
  // go khoa khong thuoc dedicated (vd J0sQ con sot) khoi pool test,
  // giu nguyen so quota/cooldown cua khoa dedicated.
  let snap = await (await fetch(`${BASE}/api/key-pool`)).json();
  let poolKeys: any[] = snap?.keys ?? snap?.pool?.keys ?? [];
  for (const k of poolKeys) {
    const tail = String(k.maskedKey ?? '').slice(-4);
    if (!dedicatedTails.includes(tail)) {
      const del = await fetch(`${BASE}/api/key-pool/${k.id}`, { method: 'DELETE' });
      console.log(`removed non-dedicated key tail=${tail} status=${del.status}`);
      if (!del.ok) throw new Error(`POOL_SEPARATION_FAIL khong go duoc khoa tail=${tail}`);
    }
  }
  // Cau hinh model Saint chot 18/12/2026: sinh 3.5, du phong 3.1, sua 3.5.
  // Pool ben co the con fallback cu (gemma) trong .data -> ep ve cau hinh moi.
  const modelsRes = await fetch(`${BASE}/api/key-pool/models`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      defaultModel: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-3.1-flash-lite',
      customSupportedModels: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
    }),
  });
  console.log('model config 3.5/3.1 status', modelsRes.status);
  if (!modelsRes.ok) throw new Error(`MODEL_CONFIG_FAIL HTTP ${modelsRes.status}`);
  snap = await (await fetch(`${BASE}/api/key-pool`)).json();
  poolKeys = snap?.keys ?? snap?.pool?.keys ?? [];
  const poolTails = poolKeys.map((k: any) => String(k.maskedKey ?? '').slice(-4)).sort();
  const diag = await (await fetch(`${BASE}/api/ai-diagnostics`)).json();
  console.log('diagnostics', JSON.stringify(diag));
  // Khong smoke that: kiem so quota + cooldown tu snapshot.
  const quotaLedger: any[] = snap?.quotaLedger ?? [];
  const now = Date.now();
  const keyStates = poolKeys.map((k: any) => ({
    tail: String(k.maskedKey ?? '').slice(-4),
    status: k.status,
    modelCooldowns: k.modelCooldowns ?? {},
    flashLiteCoolingUntil: k.modelCooldowns?.['gemini-3.5-flash-lite'] ?? null,
  }));
  const usable = keyStates.filter(
    (k: any) => k.status === 'ready' && !(k.flashLiteCoolingUntil > now),
  );
  const quotaSummary = quotaLedger.map((e: any) => ({
    projectKey: e.projectKey, model: e.model, pacificDate: e.pacificDate,
    attempts: e.attempts, cap: e.cap,
    remaining: e.cap === null ? null : Math.max(0, e.cap - e.attempts),
  }));
  // Ngan sach flash 18/12/2026: sinh+sua chung gemini-3.5-flash-lite
  // RPD 500/project, du phong 3.1 RPD 500 rieng. Tran 90 attempt flash/la
  // gom moi nhanh (sinh/repair/regen/fallback, ledger dem moi attempt).
  const FLASH_BUDGET_PER_CHART = Number(process.env.GOI_C_FLASH_BUDGET_PER_CHART ?? 90);
  const flashEntries = quotaSummary.filter((e: any) => e.model === 'gemini-3.5-flash-lite');
  const projectsSeen = [...new Set(flashEntries.map((e: any) => e.projectKey))];
  const projectsAssumed = Math.max(projectsSeen.length, Math.min(dedicatedTails.length, 2));
  const flashRemaining = flashEntries.reduce((t: number, e: any) => t + Math.max(0, 500 - e.attempts), 0)
    + Math.max(0, projectsAssumed - projectsSeen.length) * 500;
  const flashBudget = { perChart: FLASH_BUDGET_PER_CHART, remainingEstimate: flashRemaining, projectsAssumed };
  const preflightOk =
    JSON.stringify(poolTails) === JSON.stringify([...dedicatedTails].sort()) &&
    !poolTails.includes('J0sQ') &&
    usable.length > 0 &&
    flashRemaining >= FLASH_BUDGET_PER_CHART;
  writeFileSync(
    `${OUT_DIR}/quota-preflight-goic.json`,
    JSON.stringify({ at: new Date().toISOString(), diag, dedicatedTails, poolTails, keyStates, quotaSummary, flashBudget, usableCount: usable.length, preflightOk, smokeRealCalls: 0 }, null, 2),
  );
  console.log(`flash budget: remainingEstimate=${flashRemaining} perChart=${FLASH_BUDGET_PER_CHART} projectsAssumed=${projectsAssumed}`);
  if (diag.model !== 'gemini-3.5-flash-lite' || diag.defaultModel !== 'gemini-3.5-flash-lite') throw new Error(`MODEL_MISMATCH ${diag.model}/${diag.defaultModel}, dung truoc khi sinh`);
  if (!preflightOk) throw new Error(`QUOTA_PREFLIGHT_FAIL poolTails=${poolTails.join(',')} usable=${usable.length} quota=${JSON.stringify(quotaSummary)}`);
  console.log(`QUOTA_PREFLIGHT_OK dedicated=${poolTails.join(',')} usable=${usable.length} smokeRealCalls=0 quota=${JSON.stringify(quotaSummary)}`);
}

interface ChapterResult { id: string; title: string; text: string; words: number; meta: any; error?: string }

async function genSection(chart: any, sectionId: string, completedWords: number, completedIds: string[]): Promise<ChapterResult> {
  const r = await genWithRetry('/api/interpret-dossier-section', {
    chart, sectionId, completedChapterWords: completedWords, completedSectionIds: completedIds,
  }, sectionId);
  return { id: sectionId, title: sectionId, text: r.text, words: countWords(r.text), meta: r.meta, error: r.error };
}

async function genPeriod(chart: any, year: number, completedWords: number, completedIds: string[]): Promise<ChapterResult> {
  const periodContext = buildYunxianPeriodContext(chart, { mode: 'liunian', year });
  const r = await genWithRetry('/api/interpret-period', {
    chart, periodContext, completedChapterWords: completedWords, completedSectionIds: completedIds,
  }, `period_${year}`);
  return { id: year === getDossierDynamicYears().currentYear ? 'period_current' : 'period_next', title: `Vận hạn ${year}`, text: r.text, words: countWords(r.text), meta: r.meta, error: r.error };
}

async function ledgerSnapshot(): Promise<any[]> {
  const snap = await (await fetch(`${BASE}/api/key-pool`)).json();
  return snap?.quotaLedger ?? [];
}

async function runChart(key: string): Promise<void> {
  const input = chartInput(key);
  const chart = generateChart(input);
  let measureState: MeasureState | null = null;
  if (isMeasureChart(key)) {
    const manifest = loadManifest();
    measureState = loadState(manifest.sha256);
    assertOrder(manifest, measureState, key, process.env.GOI_C_RESUME === '1');
    console.log(`[${key}] manifest hash ok, order guard ok, state=${JSON.stringify(summarize(measureState))}`);
  }
  const ledgerBefore = await ledgerSnapshot();
  const dyn = getDossierDynamicYears();
  const chapters: ChapterResult[] = [];
  const doneIds: string[] = [];
  let doneWords = 0;
  const ckptPath = `${OUT_DIR}/${key}-goic-checkpoint.json`;
  const runId = process.env.GOI_C_RUN_ID ?? ''; if (!runId || ['goic-run1', 'goic-run2-saint', 'goic-run3-bhep'].includes(runId)) throw new Error('GOI_C_RUN_ID bat buoc va khac cac luot cu');
  const commit = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
  const resumeMap = new Map<string, ChapterResult>();
  if (process.env.GOI_C_RESUME === '1' && existsSync(ckptPath)) {
    const saved = JSON.parse(readFileSync(ckptPath, 'utf8'));
    if (saved.runId !== runId || saved.chart !== key) {
      throw new Error(`CHECKPOINT_MISMATCH runId/chart khong khop, dung khong resume`);
    }
    if (saved.commit !== commit) {
      // Toi uu test 2 muc G: resume qua commit moi chi khi dang ky
      // cho phep ro (GOI_C_RESUME_ALLOW_COMMIT_CHANGE=1); chuong dat
      // khoa nguyen van hash kiem duoi, chuong sinh lai dung code moi.
      if (process.env.GOI_C_RESUME_ALLOW_COMMIT_CHANGE !== '1') {
        throw new Error(`CHECKPOINT_MISMATCH commit checkpoint=${saved.commit} HEAD=${commit}, dung khong resume`);
      }
      console.log(`[${key}] resume qua commit: checkpoint=${saved.commit} HEAD=${commit} (dang ky toi uu test 2 muc G)`);
      writeFileSync(`${OUT_DIR}/${key}-goic-resume-commit-change.json`, JSON.stringify({ runId, chart: key, checkpointCommit: saved.commit, headCommit: commit, at: new Date().toISOString() }, null, 2));
    }
    if ((saved.resumeCount ?? 0) >= 2) throw new Error('RESUME_LIMIT da dung 2 lan resume, dung trinh Saint');
    for (const c of saved.chapters as ChapterResult[]) {
      if (!c.text || c.error) { console.log(`[${key}] resume: chuong ${c.id} loi ha tang, se goi lai trong cung runId`); continue; }
      const h = createHash('sha256').update(c.text).digest('hex');
      if (h !== (c as any).sha256) throw new Error(`CHECKPOINT_CORRUPT chuong ${c.id}, dung`);
      resumeMap.set(c.id, c);
    }
    console.log(`[${key}] resume: ${resumeMap.size} chapters verified from checkpoint`);
  }
  const saveCkpt = () => {
    const payload = {
      runId, chart: key, commit, model: 'gemini-3.5-flash-lite', resumeCount: Number(process.env.GOI_C_RESUME_COUNT ?? 0),
      chapters: chapters.map((c) => ({ ...c, sha256: createHash('sha256').update(c.text).digest('hex') })),
    };
    writeFileSync(ckptPath, JSON.stringify(payload, null, 2));
  };
  const push = async (c: ChapterResult) => { chapters.push(c); doneIds.push(c.id); doneWords += c.words; console.log(`[${key}] ${c.id}: ${c.words} words err=${c.error ?? '-'}`); saveCkpt(); await new Promise((res) => setTimeout(res, 25000)); };
  const genOrResume = async (id: string, gen: () => Promise<ChapterResult>): Promise<ChapterResult> => {
    const hit = resumeMap.get(id);
    if (hit) { console.log(`[${key}] ${id}: resumed from checkpoint`); return hit; }
    return gen();
  };

  for (const sid of ['chapter_overview', 'palaces_core', 'palaces_family', 'palaces_social_health']) {
    await push(await genOrResume(sid, () => genSection(chart, sid, doneWords, [...doneIds])));
  }
  await push(await genOrResume('period_current', () => genPeriod(chart, dyn.currentYear, doneWords, [...doneIds])));
  await push(await genOrResume('period_next', () => genPeriod(chart, dyn.nextYear, doneWords, [...doneIds])));
  await push(await genOrResume('horizon_5y', () => genSection(chart, 'horizon_5y', doneWords, [...doneIds])));

  // Ch.8 checklist via summary endpoint (sources 1-7); summary expects year_YYYY ids
  const summaryId = (c: ChapterResult) =>
    c.id === 'period_current' ? `year_${dyn.currentYear}` : c.id === 'period_next' ? `year_${dyn.nextYear}` : c.id;
  const src7 = chapters.map((c) => ({ id: summaryId(c), text: c.text }));
  const ch8: ChapterResult = resumeMap.get('horizon_10y') ?? await (async () => {
    const chk = await postJsonRetry('/api/interpret-dossier-summary', { chart, chapters: src7, kind: 'checklist' }, 'checklist');
    return { id: 'horizon_10y', title: 'Việc Nên Làm và Điều Cần Nhớ', text: chk.json?.text ?? '', words: countWords(chk.json?.text ?? ''), meta: chk.json?.audit ?? null, error: chk.status === 200 ? undefined : `HTTP ${chk.status}: ${chk.text.slice(0, 200)}` } as ChapterResult;
  })();
  await push(ch8);

  const src8 = chapters.map((c) => ({ id: summaryId(c), text: c.text }));
  let qc: ChapterResult = resumeMap.get('quick_conclusion') ?? await (async () => {
    const qcRes = await postJsonRetry('/api/interpret-dossier-summary', { chart, chapters: src8, kind: 'qc' }, 'qc');
    return { id: 'quick_conclusion', title: 'Kết Luận Nhanh', text: qcRes.json?.text ?? '', words: countWords(qcRes.json?.text ?? ''), meta: qcRes.json?.audit ?? null, error: qcRes.status === 200 ? undefined : `HTTP ${qcRes.status}: ${qcRes.text.slice(0, 200)}` } as ChapterResult;
  })();
  chapters.push(qc); saveCkpt(); chapters.pop();
  console.log(`[${key}] quick_conclusion: ${qc.words} words err=${qc.error ?? '-'}`);


  // Thiet ke test toi uu 15/12/2026 (panel 5 ghe): sinh lai dich danh
  // chuong truot, khoa chuong dat, QC sinh lai cuoi cung. Tran 2 vong
  // qua GOI_C_TARGETED_REGEN; mac dinh 0 giu hanh vi cu.
  const REGEN_ROUNDS = Math.min(2, Math.max(0, Number(process.env.GOI_C_TARGETED_REGEN ?? 0)));
  const REGEN_CFG: Record<string, { sectionId: string; chapterMode: string; bandKey: string }> = {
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
  // Audit V6 du truong qua endpoint server (0 LLM): KP-3/proxy/ratio/
  // R-03/R-05/checklist/styleScore tung chuong. Trigger regen = verdict
  // trigger (nghiem trong hoac CL-03 QC/ch8 hoac >=2), score nghiem trong
  // nang hon hinh thuc de giu ban it loi hon.
  const auditV6 = async (all: ChapterResult[]): Promise<any> => {
    const body = {
      chart,
      referenceYear: dyn.currentYear,
      chapters: all.map((c) => ({ id: summaryId(c), text: stripTail(c.text) })),
    };
    const r = await postJson('/api/audit-dossier', body);
    if (r.status !== 200) throw new Error(`AUDIT_V6_FAIL HTTP ${r.status}: ${r.text.slice(0, 200)}`);
    return r.json;
  };
  const verdictOf = (audit: any, c: ChapterResult): any => {
    const v = audit?.verdicts?.[summaryId(c)];
    if (!v || c.error || !c.text) return { passedV6: false, trigger: true, seriousCount: 999, formalCount: 0 };
    return v;
  };
  const scoreOf = (v: any) => (v.seriousCount >= 999 ? 99999 : v.seriousCount * 100 + v.formalCount);
  const regenChapter = async (id: string): Promise<ChapterResult> => {
    const others = chapters.filter((c) => c.id !== id);
    const words = others.reduce((t, c) => t + c.words, 0);
    const ids = others.map((c) => c.id);
    if (id === 'period_current') return genPeriod(chart, dyn.currentYear, words, ids);
    if (id === 'period_next') return genPeriod(chart, dyn.nextYear, words, ids);
    if (id === 'horizon_10y') {
      const src = chapters.slice(0, 7).map((c) => ({ id: summaryId(c), text: c.text }));
      const chk = await postJsonRetry('/api/interpret-dossier-summary', { chart, chapters: src, kind: 'checklist' }, 'checklist-regen');
      return { id, title: 'Việc Nên Làm và Điều Cần Nhớ', text: chk.json?.text ?? '', words: countWords(chk.json?.text ?? ''), meta: chk.json?.audit ?? null, error: chk.status === 200 ? undefined : `HTTP ${chk.status}` };
    }
    return genSection(chart, id, words, ids);
  };
  const regenQc = async (): Promise<ChapterResult> => {
    const src = chapters.map((c) => ({ id: summaryId(c), text: c.text }));
    const r = await postJsonRetry('/api/interpret-dossier-summary', { chart, chapters: src, kind: 'qc' }, 'qc-regen');
    return { id: 'quick_conclusion', title: 'Kết Luận Nhanh', text: r.json?.text ?? '', words: countWords(r.json?.text ?? ''), meta: r.json?.audit ?? null, error: r.status === 200 ? undefined : `HTTP ${r.status}` };
  };
  const regenLog: any[] = [];
  // Panel F08 22/12/2026 (4C-1A): chan cung tran 90 tu F09. Truoc moi
  // regen chuong/QC doc ledger; da dung >=78 thi dung regen (du phong
  // ~12 attempt/chuong), giu ban hien co. Vuot 90 o verdict cuoi thi
  // khong LOCK (text-fail ngan sach), khong thay la du phong.
  const flashUsedNow = async (): Promise<number> =>
    flashAttemptTotal(diffAttempts(ledgerBefore, await ledgerSnapshot()));
  let budgetGuardStopped = false;
  for (let round = 1; round <= REGEN_ROUNDS; round++) {
    const audit = await auditV6([qc, ...chapters]);
    const failed = [qc, ...chapters].filter((c) => verdictOf(audit, c).trigger).map((c) => c.id);
    console.log(`[${key}] targeted-regen round ${round}: failed=${failed.join(',') || 'none'}`);
    if (failed.length === 0) break;
    let chaptersChanged = false;
    for (const id of failed.filter((x) => x !== 'quick_conclusion')) {
      const usedBeforeRegen = await flashUsedNow();
      if (usedBeforeRegen >= 78) {
        budgetGuardStopped = true;
        regenLog.push({ round, id, skipped: 'budget-guard', flashUsed: usedBeforeRegen });
        console.log(`[${key}] budget-guard: dung regen ${id}, flash da dung ${usedBeforeRegen}/90`);
        continue;
      }
      const idx = chapters.findIndex((c) => c.id === id);
      const beforeV = verdictOf(audit, chapters[idx]);
      const fresh = await regenChapter(id);
      const afterAudit = await auditV6([qc, ...chapters.map((c, i) => (i === idx ? fresh : c))]);
      const afterV = verdictOf(afterAudit, fresh);
      const keep = scoreOf(afterV) < scoreOf(beforeV);
      regenLog.push({ round, id, before: { serious: beforeV.seriousCount, formal: beforeV.formalCount }, after: { serious: afterV.seriousCount, formal: afterV.formalCount }, kept: keep });
      console.log(`[${key}] regen ${id}: serious ${beforeV.seriousCount}->${afterV.seriousCount} formal ${beforeV.formalCount}->${afterV.formalCount} kept=${keep}`);
      if (keep) { chapters[idx] = fresh; chaptersChanged = true; }
      await new Promise((res) => setTimeout(res, 25000));
    }
    if ((failed.includes('quick_conclusion') || chaptersChanged) && !budgetGuardStopped) {
      const usedBeforeQc = await flashUsedNow();
      if (usedBeforeQc >= 78) {
        budgetGuardStopped = true;
        regenLog.push({ round, id: 'quick_conclusion', skipped: 'budget-guard', flashUsed: usedBeforeQc });
        console.log(`[${key}] budget-guard: dung regen QC, flash da dung ${usedBeforeQc}/90`);
      } else {
      const beforeAudit = await auditV6([qc, ...chapters]);
      const beforeV = verdictOf(beforeAudit, qc);
      const fresh = await regenQc();
      const afterAudit = await auditV6([fresh, ...chapters]);
      const afterV = verdictOf(afterAudit, fresh);
      const keep = scoreOf(afterV) < scoreOf(beforeV);
      regenLog.push({ round, id: 'quick_conclusion', before: { serious: beforeV.seriousCount, formal: beforeV.formalCount }, after: { serious: afterV.seriousCount, formal: afterV.formalCount }, kept: keep });
      console.log(`[${key}] regen quick_conclusion: serious ${beforeV.seriousCount}->${afterV.seriousCount} kept=${keep}`);
      if (keep) qc = fresh;
      }
    }
    saveCkpt();
  }
  if (REGEN_ROUNDS > 0) writeFileSync(`${OUT_DIR}/${key}-goic-regen-log.json`, JSON.stringify(regenLog, null, 2));

  // Appendix
  const allTexts = [qc.text, ...chapters.map((c) => c.text)];
  const app = await postJson('/api/dossier-appendix', { chart, chapterTexts: allTexts, referenceYear: dyn.currentYear });
  const appendix = app.json;
  const appendixMd = appendix ? renderAppendixMarkdown(appendix) : '(appendix failed)';

  // Assemble MD
  const titles: Record<string, string> = {
    chapter_overview: '1. Tổng Quan Mệnh Cục', palaces_core: '2. Công Việc, Tiền Bạc và Di Chuyển',
    palaces_family: '3. Gia Đạo và Nội Lực', palaces_social_health: '4. Quan Hệ và Sức Khỏe',
    period_current: `5. Vận Hạn ${dyn.currentYear}`, period_next: `6. Vận Hạn ${dyn.nextYear}`,
    horizon_5y: `7. Giai Đoạn ${dyn.horizonStartYear}–${dyn.horizonEndYear}`, horizon_10y: '8. Việc Nên Làm và Điều Cần Nhớ',
  };
  const md = [`# Hồ Sơ Tử Vi — ${input.name} (Gói C live 1.13.0, ban do C-3)`, '', '## Kết Luận Nhanh', '', qc.text, '',
    ...chapters.flatMap((c) => [`## ${titles[c.id] ?? c.id}`, '', c.text, '']),
    appendixMd].join('\n');
  writeFileSync(`${OUT_DIR}/${key}-goic.md`, md);

  // Gates — mirror server audit options (body only, net word count)
  const AUDIT_CFG: Record<string, { sectionId: string; chapterMode: string; bandKey: string }> = {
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
  const mainText = [qc.text, ...chapters.map((c) => stripTail(c.text))].join('\n');
  const audits: Record<string, any> = {};
  let totalNet = 0;
  for (const c of [qc, ...chapters]) {
    try {
      const cfg = AUDIT_CFG[c.id];
      const band = (DOSSIER_V3_WORD_BANDS as any)[cfg.bandKey];
      const a: any = auditChapterStyle(stripTail(c.text), {
        sectionId: cfg.sectionId, chapterMode: cfg.chapterMode,
        expectedMinWords: band.min, expectedMaxWords: band.max, chart,
      } as any);
      totalNet += a.wordCount;
      audits[c.id] = {
        words: a.wordCount, rawWords: c.words, band,
        inBand: a.wordCount >= band.min && a.wordCount <= band.max,
        r01: a.r01Violations, r02: (a.longSentenceCount ?? 0) + (a.longBulletSentenceCount ?? 0),
        ky: a.kyLinesS3?.length ?? 0, kyLabel: a.kyLabelViolations, tuHoa: a.tuHoaViolations,
        clarity: (a.clarityViolations ?? []).map((v: any) => ({ rule: v.rule, sentence: String(v.sentence ?? '').slice(0, 160) })),
        clarityWarnings: (a.clarityWarnings ?? []).length,
        omission: a.omissionViolations ?? null,
        passed: a.passed, styleScore: a.styleScore,
      };
    } catch (e: any) {
      audits[c.id] = { words: c.words, auditError: String(e?.message ?? e).slice(0, 200) };
    }
  }
  // B2 machine check
  const b2 = buildAppendixB2(chart, dyn.currentYear);
  let b2ok = 0;
  for (const row of b2.rows) {
    const stem = getYearStemIndex(row.year);
    const got = [row.liuNianSiHua.loc, row.liuNianSiHua.quyen, row.liuNianSiHua.khoa, row.liuNianSiHua.ky].map((x) => x.starNameVi);
    const rec = getSiHuaByStem(stem);
    const exp = [rec['禄'], rec['权'], rec['科'], rec['忌']].map((s) => translateStarName(s));
    if (JSON.stringify(got) === JSON.stringify(exp)) b2ok++;
  }
  const result = {
    chart: key, dyn, totalMainWords: totalNet,
    chapters: chapters.map((c) => ({ id: c.id, words: c.words, error: c.error ?? null })),
    qc: { words: qc.words, error: qc.error ?? null },
    audits, b2MachineOk: b2ok, appendixStatus: app.status,
    advisorySentences: classifyAdvisorySentences(mainText).length,
  };
  writeFileSync(`${OUT_DIR}/${key}-goic-audit.json`, JSON.stringify(result, null, 2));
  const gateFailures: string[] = [];
  if (result.totalMainWords < 5500 || result.totalMainWords > 6500) gateFailures.push(`totalWords=${result.totalMainWords}`);
  for (const [cid, a] of Object.entries<any>(audits)) {
    if (!a.passed) gateFailures.push(`${cid}:passed=false clarity=${JSON.stringify(a.clarity ?? a.auditError ?? '')}`);
  }
  if (b2ok !== 10) gateFailures.push(`b2=${b2ok}/10`);
  const bankInsertionsTotal = countCl08BankInsertions(mainText);
  const bankInsertionsPerChapter: Record<string, number> = {};
  for (const c of [qc, ...chapters]) {
    bankInsertionsPerChapter[c.id] = countCl08BankInsertions(c.text);
    if (bankInsertionsPerChapter[c.id] > 3) gateFailures.push(`${c.id}:bankInsertions=${bankInsertionsPerChapter[c.id]}>3`);
  }
  if (bankInsertionsTotal > 9) gateFailures.push(`bankInsertionsTotal=${bankInsertionsTotal}>9`);
  (result as any).bankInsertionsTotal = bankInsertionsTotal;
  (result as any).bankInsertionsPerChapter = bankInsertionsPerChapter;
  writeFileSync(`${OUT_DIR}/${key}-goic-audit.json`, JSON.stringify(result, null, 2));
  if (app.status !== 200) gateFailures.push(`appendixStatus=${app.status}`);
  for (const c of [qc, ...chapters]) if (c.error || !c.text) gateFailures.push(`${c.id}:error=${c.error ?? 'empty'}`);
  // Verdict V6 chinh thuc (panel 18/12/2026): LOCK / text-fail / infra.
  // text-fail la mau do hop le, khong throw; infra thay la du phong.
  let auditV6Final: any = null;
  let auditOk = true;
  try { auditV6Final = await auditV6([qc, ...chapters]); } catch (e: any) { auditOk = false; gateFailures.push(`auditV6=${e.message}`); }
  const ledgerAfter = await ledgerSnapshot();
  const attemptsDiff = diffAttempts(ledgerBefore, ledgerAfter);
  const flashAttempts = flashAttemptTotal(attemptsDiff);
  const verdictRaw = classifyRunVerdict({
    lockV6: !!auditV6Final?.lockV6,
    chapterErrors: [qc, ...chapters].map((c) => ({ id: c.id, error: c.error ?? null, textEmpty: !c.text })),
    auditOk,
  });
  // Panel F08 22/12/2026: tu F09 vuot tran 90 thi khong LOCK.
  const verdict = verdictRaw === 'LOCK' && flashAttempts > 90 ? 'text-fail' : verdictRaw;
  const bandWarnings = auditV6Final ? bandWarningCount(auditV6Final.verdicts ?? {}) : 0;
  const verdictPayload = {
    runId, chart: key, commit, verdict,
    lockV6: !!auditV6Final?.lockV6, lockFailures: auditV6Final?.lockFailures ?? gateFailures,
    verdictsV6: auditV6Final?.verdicts ?? null,
    totalWords: auditV6Final?.totalWords ?? result.totalMainWords,
    b2Ok: auditV6Final?.b2Ok ?? b2ok, bandWarnings10to30: bandWarnings,
    attemptsDiff, flashAttempts, flashBudgetPerChart: 90,
    flashBudgetExceeded: flashAttempts > 90,
    gateFailuresOld: gateFailures, at: new Date().toISOString(),
  };
  writeFileSync(`${OUT_DIR}/${key}-goic-VERDICT.json`, JSON.stringify(verdictPayload, null, 2));
  if (verdict === 'LOCK') {
    const mdSha = createHash('sha256').update(md).digest('hex');
    writeFileSync(`${OUT_DIR}/${key}-goic-LOCK.json`, JSON.stringify({ runId, chart: key, commit, model: 'gemini-3.5-flash-lite', fallbackModel: 'gemini-3.1-flash-lite', repairModel: 'gemini-3.5-flash-lite', runDir: RUN_DIR, file: `${key}-goic.md`, sha256: mdSha, lockedAt: new Date().toISOString(), totalMainWords: result.totalMainWords, b2MachineOk: b2ok, bankInsertionsTotal, bankInsertionsPerChapter }, null, 2));
    console.log(`[${key}] GATE_OK V6 locked sha256=${mdSha}`);
  }
  if (measureState) {
    const next = recordResult(measureState, key, verdict, RUN_DIR);
    writeFileSync(STATE_PATH, JSON.stringify(next, null, 2));
    console.log(`[${key}] measure state ${JSON.stringify(summarize(next))}`);
  }
  console.log(`[${key}] VERDICT=${verdict} flashAttempts=${flashAttempts}/90 bandWarnings=${bandWarnings} totalWords=${verdictPayload.totalWords} b2ok=${b2ok}`);
}

async function main() {
  const which = process.argv[2] ?? 'all';
  const commit = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
  // CL-08-B: preflight commit sach (tru verify-engine-output.json timestamp
  // co san) + ghi hash file pipeline vao OUT_DIR truoc khi sinh.
  const harnessDirty = execSync('git status --porcelain -- scripts/goi-c-live.ts scripts/goi-c-harness-lib.ts', { encoding: 'utf8' }).trim();
  if (harnessDirty) throw new Error('HARNESS_DIRTY harness chua commit, dung truoc khi sinh');
  const trackedDirty = execSync('git status --porcelain --untracked-files=no', { encoding: 'utf8' })
    .split('\n').filter((l) => l.trim() && !l.includes('scripts/verify-engine-output.json'));
  if (trackedDirty.length > 0) throw new Error('TRACKED_DIRTY ' + trackedDirty.join(' | ') + ', dung truoc khi sinh');
  const pipelineFiles = [
    'src/lib/dossier-v3/cl-dictionaries.ts',
    'src/lib/dossier-v3/structured-cl.ts',
    'src/lib/dossier-v3/cl-repair.ts',
    'server/knowledge-base/clarity-gate.ts',
    'server/chapter-retry.ts',
    'server/dossier-summary.ts',
    'server.ts',
    'scripts/goi-c-live.ts',
    'scripts/goi-c-harness-lib.ts',
  ];
  const pipelineHashes: Record<string, string> = {};
  for (const f of pipelineFiles) {
    pipelineHashes[f] = createHash('sha256').update(readFileSync(f)).digest('hex');
  }
  writeFileSync(`${OUT_DIR}/preflight-cl08b.json`, JSON.stringify({ commit, pipelineHashes, at: new Date().toISOString() }, null, 2));
  console.log(`HEAD ${commit} preflight CL-08-B sach, hash pipeline da ghi`);
  if (DRY_RUN) {
    // Dry-run mock 0 API: manifest/order/verdict/attempt-diff san sang,
    // khong spawn server, khong cham state do that.
    const manifest = loadManifest();
    const state = loadState(manifest.sha256);
    assertOrder(manifest, state, which, false);
    const input = chartInput(which);
    const mockVerdict = classifyRunVerdict({ lockV6: true, chapterErrors: [], auditOk: true });
    const mockInfra = classifyRunVerdict({ lockV6: false, chapterErrors: [{ id: 'x', error: 'HTTP 503', textEmpty: true }], auditOk: true });
    const diff = diffAttempts([], [{ projectKey: 'mock', model: 'gemini-3.5-flash-lite', pacificDate: '2026-12-19', attempts: 42, cap: 500 }]);
    const payload = { dryRun: true, chart: which, input, manifestSha256: manifest.sha256, stateSummary: summarize(state), mockVerdict, mockInfra, mockFlashAttempts: flashAttemptTotal(diff), apiCalls: 0, at: new Date().toISOString() };
    writeFileSync(`${OUT_DIR}/dry-run-${which}.json`, JSON.stringify(payload, null, 2));
    console.log(`DRY_RUN_OK ${which} apiCalls=0 verdictMock=${mockVerdict}/${mockInfra}`);
    return;
  }
  // Gói 1 mục 5: KHÔNG reset/đổi tên .data mỗi run — sổ quota +
  // cooldown phải sống qua các run để không import lại khóa cạn
  // thành ready 100. Tách test/sản xuất xử lý trong importKeys.
  const server: ChildProcess = spawn('node_modules/.bin/tsx', ['server.ts'], {
    env: { ...process.env, NODE_ENV: 'production' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout?.on('data', (d) => process.stdout.write(`[srv] ${d}`));
  server.stderr?.on('data', (d) => process.stderr.write(`[srv!] ${d}`));
  try {
    await waitServer();
    await importKeys();
    if (process.env.GOI_B_MODEL) throw new Error('GOI_B_MODEL bi cam o Gói C phuong an A (model khoa gemini-3.5-flash-lite)');
    if (false) {
      const r = await fetch(`${BASE}/api/key-pool/models`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultModel: process.env.GOI_B_MODEL, fallbackModel: 'gemma-4-31b-it', customSupportedModels: [process.env.GOI_B_MODEL] }),
      });
      console.log('model config status', r.status, (await r.text()).slice(0, 200));
    }
    if (which === 'all') throw new Error('argv all bi cam CL-08-B: chay tung la, Saint truoc An sau khi co LOCK');
    if (which === 'an') {
      const lockPath = `${OUT_DIR}/saint-goic-LOCK.json`;
      if (!existsSync(lockPath)) throw new Error('ORDER_GUARD chua co LOCK Saint CL-08-B cung run dir, khong sinh An');
      const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
      const mdHash = createHash('sha256').update(readFileSync(`${OUT_DIR}/saint-goic.md`)).digest('hex');
      if (mdHash !== lock.sha256) throw new Error('ORDER_GUARD hash van Saint khong khop LOCK, dung');
      console.log('order guard: LOCK Saint CL-08-B hop le');
    }
    if (which === 'saint' || which === 'an' || isMeasureChart(which)) await runChart(which);
    else throw new Error(`ARGV_UNKNOWN ${which}`);
  } finally {
    server.kill('SIGTERM');
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error('HARNESS FAIL', e); process.exit(1); });
