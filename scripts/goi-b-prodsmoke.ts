// Gói B-6 live harness (coordinator glue code, not app code).
// Run: node_modules/.bin/tsx scripts/goi-b-live.ts <chartKey: saint|an|all>
import { spawn, ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs';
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

const BASE = 'http://127.0.0.1:3000';
const OUT_DIR = '/home/hatch/workspace/ziwei-kb-distill/work/goi-b/live-prodsmoke';
mkdirSync(OUT_DIR, { recursive: true });

const CHARTS: Record<string, any> = {
  saint: { name: 'Đỗ Vũ Toàn', year: 1977, month: 7, day: 26, hour: 5, gender: 'male', city: 'Hà Nội', longitude: 105.85 },
  an: { name: 'Nguyễn Văn An', year: 1995, month: 8, day: 16, hour: 5, gender: 'male', city: 'Hà Nội', longitude: 105.85 },
};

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

async function genWithRetry(path: string, body: unknown, label: string) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const r = await postSse(path, body);
    if (!r.error || !/429|503|TPM_GUARD|cooldown|terminated|TypeError|fetch failed/i.test(r.error)) return r;
    const m = /"minRemainingCooldownSec":\s*(\d+)/.exec(r.error);
    const waitSec = Math.min((m ? Number(m[1]) : 20) + 8, 120);
    console.log(`[${label}] retry ${attempt} after ${waitSec}s (${r.error.slice(0, 80)})`);
    await new Promise((res) => setTimeout(res, waitSec * 1000));
  }
  return postSse(path, body);
}

async function postJsonRetry(path: string, body: unknown, label: string) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const r = await postJson(path, body);
    if (r.status !== 429 && r.status !== 503) return r;
    const m = /"minRemainingCooldownSec":\s*(\d+)/.exec(r.text ?? '');
    const waitSec = Math.min((m ? Number(m[1]) : 20) + 8, 120);
    console.log(`[${label}] retry ${attempt} after ${waitSec}s (HTTP ${r.status})`);
    await new Promise((res) => setTimeout(res, waitSec * 1000));
  }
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
  console.log(`keys found: ${keys.length} tails=${keys.map((k) => k.slice(-4)).join(',')}`);
  const prev = await postJson('/api/key-pool/preview', { rawInput: keys.join('\n') });
  console.log('preview status', prev.status, 'recognized', prev.json?.recognizedCount);
  if (prev.json?.previewSessionId) {
    const imp = await postJson('/api/key-pool/import', { previewSessionId: prev.json.previewSessionId });
    console.log('import status', imp.status, JSON.stringify(imp.json).slice(0, 200));
  }
  const diag = await (await fetch(`${BASE}/api/ai-diagnostics`)).json();
  console.log('diagnostics', JSON.stringify(diag));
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

async function runChart(key: string): Promise<void> {
  const chart = generateChart(CHARTS[key]);
  const dyn = getDossierDynamicYears();
  const chapters: ChapterResult[] = [];
  const doneIds: string[] = [];
  let doneWords = 0;
  const ckptPath = `${OUT_DIR}/${key}-checkpoint.json`;
  const resumeMap = new Map<string, ChapterResult>();
  if (process.env.GOI_B_RESUME === '1' && existsSync(ckptPath)) {
    try {
      const saved = JSON.parse(readFileSync(ckptPath, 'utf8')) as ChapterResult[];
      for (const c of saved) if (c.text && !c.error) resumeMap.set(c.id, c);
      console.log(`[${key}] resume: ${resumeMap.size} chapters from checkpoint`);
    } catch {}
  }
  const saveCkpt = () => { try { writeFileSync(ckptPath, JSON.stringify(chapters, null, 2)); } catch {} };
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
  const qc: ChapterResult = resumeMap.get('quick_conclusion') ?? await (async () => {
    const qcRes = await postJsonRetry('/api/interpret-dossier-summary', { chart, chapters: src8, kind: 'qc' }, 'qc');
    return { id: 'quick_conclusion', title: 'Kết Luận Nhanh', text: qcRes.json?.text ?? '', words: countWords(qcRes.json?.text ?? ''), meta: qcRes.json?.audit ?? null, error: qcRes.status === 200 ? undefined : `HTTP ${qcRes.status}: ${qcRes.text.slice(0, 200)}` } as ChapterResult;
  })();
  try { writeFileSync(ckptPath, JSON.stringify([...chapters, qc], null, 2)); } catch {}
  console.log(`[${key}] quick_conclusion: ${qc.words} words err=${qc.error ?? '-'}`);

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
  const md = [`# Hồ Sơ Tử Vi — ${CHARTS[key].name} (Gói B live 1.13.0)`, '', '## Kết Luận Nhanh', '', qc.text, '',
    ...chapters.flatMap((c) => [`## ${titles[c.id] ?? c.id}`, '', c.text, '']),
    appendixMd].join('\n');
  writeFileSync(`${OUT_DIR}/${key}.md`, md);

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
  writeFileSync(`${OUT_DIR}/${key}-audit.json`, JSON.stringify(result, null, 2));
  console.log(`[${key}] DONE totalMainWords=${result.totalMainWords} b2ok=${b2ok}`);
}

async function main() {
  const which = process.argv[2] ?? 'all';
  if (existsSync('.data')) renameSync('.data', `.data.bak-b6-${Date.now()}`);
  const server: ChildProcess = spawn('node_modules/.bin/tsx', ['server.ts'], {
    env: { ...process.env, NODE_ENV: 'production' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout?.on('data', (d) => process.stdout.write(`[srv] ${d}`));
  server.stderr?.on('data', (d) => process.stderr.write(`[srv!] ${d}`));
  try {
    await waitServer();
    await importKeys();
    if (process.env.GOI_B_MODEL) {
      const r = await fetch(`${BASE}/api/key-pool/models`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultModel: process.env.GOI_B_MODEL, fallbackModel: 'gemma-4-31b-it', customSupportedModels: [process.env.GOI_B_MODEL] }),
      });
      console.log('model config status', r.status, (await r.text()).slice(0, 200));
    }
    if (which === 'all' || which === 'saint') await runChart('saint');
    if (which === 'all' || which === 'an') await runChart('an');
  } finally {
    server.kill('SIGTERM');
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error('HARNESS FAIL', e); process.exit(1); });
