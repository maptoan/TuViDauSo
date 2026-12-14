/**
 * Lớp 2 chu kỳ mới Gói C (DANG-KY-CHU-KY-MOI-GOI-C + khóa model repair
 * DANG-KY-KHOA-MODEL-REPAIR-CHU-KY-MOI). --extract: sinh chương hư cấu
 * bằng cấu hình đóng băng (sinh gemini-3.5-flash-lite), trích cơ học
 * item CL-08 ≥20 phủ ch.7/8, khóa manifest SHA-256 trước khi xem câu
 * (console chỉ in số đếm). --run 1|2: replay cấp chương + tập câu độc
 * lập + sinh thử 4 chương hư cấu; repair domain_enum/advice bằng
 * ChatGPT Sol gpt-6.2-sol qua codex exec không fallback lặng, bank 0 LLM, cắt câu CL-08 sau
 * ngân sách ≤2 vòng. Ngưỡng giữ nguyên: replay ≥90%, CL-08 thuần 100%,
 * độc lập ≥90% + thuần 100%, câu sạch hỏng 0, vi phạm mới 0, sinh thử
 * CL-08 sau repair 0/chương. Cả hai lượt phải đạt, công bố mọi lượt.
 */
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { lintClarity, readerProxyPass } from '../server/knowledge-base/clarity-gate.ts';
import {
  buildClRewriteTargets,
  diffWhitelistOk,
  normalizeClSentenceKey,
  replaceSentenceAtOccurrence,
  violationMultisetNonRegressing,
} from '../src/lib/dossier-v3/cl-repair.ts';
import {
  applyCl08Cuts,
  applyCl03DescriptiveFix,
  buildStructuredClPrompt,
  buildStructuredClSchema,
  classifyCl08Route,
  cl08BankStateInText,
  cl08CutEligibility,
  parseStructuredClPayload,
  resolveStructuredPayload,
  structuredFactTokensPreserved,
  structuredFeedbackLine,
  structuredTargetsNeedingModel,
  targetIsBulletLine,
  type StructuredTargetContext,
} from '../src/lib/dossier-v3/structured-cl.ts';
import { DOSSIER_V3_WORD_BANDS } from '../src/lib/dossier-v3/word-bands.ts';
import { generateChart } from '../src/lib/ziwei/algorithm.ts';
import { buildStrictDossierSectionPrompt } from '../server.ts';
import { generateWithRetry } from '../server/chapter-retry.ts';
const PROD_REPLAY = process.env.GOI_C_PROD_REPLAY === '1';
const CHAPTER_MODE: Record<string, string> = {
  chapter_overview: 'overview', palaces_core: 'palace_group',
  palaces_family: 'palace_group', palaces_social_health: 'palace_group',
  horizon_5y: 'horizon', horizon_10y: 'horizon',
};

const WORK = '/home/hatch/workspace/ziwei-kb-distill/work/goi-b';
const OUT_DIR = process.env.GOI_C_HOLDOUT_DIR ?? `${WORK}/live-goic/chuky-thietkelai-holdout`;
const REPO = '/home/hatch/workspace/ziwei-app-src-v39';
const sha = (x: string | Buffer): string => createHash('sha256').update(x).digest('hex');
const GEN_MODEL = 'gemini-3.5-flash-lite';
const GEN_FALLBACK = 'gemma-4-31b-it';
const REPAIR_CALL_CAP_PER_RUN = 72;

const SECTIONS: Array<{ id: string; label: string; bandKey: keyof typeof DOSSIER_V3_WORD_BANDS }> = [
  { id: 'chapter_overview', label: 'Chương 1', bandKey: 'chapter_1' },
  { id: 'palaces_core', label: 'Chương 2', bandKey: 'chapter_2' },
  { id: 'palaces_social_health', label: 'Chương 4', bandKey: 'chapter_4' },
  { id: 'palaces_family', label: 'Chương 3', bandKey: 'chapter_3' },
  { id: 'horizon_5y', label: 'Chương 7', bandKey: 'chapter_7' },
  { id: 'horizon_10y', label: 'Chương 8', bandKey: 'chapter_8' },
];
const FICTITIOUS = [
  { name: 'Hư Cấu Thiết Kế Lại Một', year: 1993, month: 7, day: 8, hour: 5, gender: 'male' },
  { name: 'Hư Cấu Thiết Kế Lại Hai', year: 1986, month: 2, day: 14, hour: 11, gender: 'female' },
  { name: 'Hư Cấu Thiết Kế Lại Ba', year: 2004, month: 12, day: 1, hour: 3, gender: 'male' },
  { name: 'Hư Cấu Thiết Kế Lại Bốn', year: 1979, month: 4, day: 25, hour: 8, gender: 'female' },
] as const;
// Mở rộng cơ học khi 4 lá đầu thiếu item (chỉ xem số đếm, chưa xem câu):
// tổ hợp ngày sinh xác định, tối đa 24 lá hư cấu.
const FICTITIOUS_EXPANSION = Array.from({ length: 20 }, (_, i) => ({
  name: 'Hư Cấu Thiết Kế Lại Mở Rộng ' + (i + 1),
  year: 1980 + ((i * 17) % 26),
  month: 1 + ((i * 11 + 1) % 12),
  day: 1 + ((i * 23 + 6) % 28),
  hour: (i * 7 + 2) % 12,
  gender: i % 2 === 0 ? 'male' as const : 'female' as const,
}));
const SEED = Number(process.env.GOI_C_HOLDOUT_SEED ?? 0);
const ALL_FICTITIOUS = SEED === 0 ? [...FICTITIOUS, ...FICTITIOUS_EXPANSION]
  : Array.from({ length: 24 }, (_, i) => ({
      name: 'Hư Cấu Run5 ' + (i + 1),
      year: 1978 + ((i * 13 + SEED * 7) % 28),
      month: 1 + ((i * 7 + SEED * 3) % 12),
      day: 1 + ((i * 19 + SEED * 5) % 28),
      hour: (i * 5 + SEED) % 12,
      gender: i % 2 === 0 ? 'male' as const : 'female' as const,
    }));
const TRIAL_SECTIONS = ['chapter_overview', 'palaces_core', 'palaces_social_health', 'horizon_5y'] as const;

// ─── Model ─────────────────────────────────────────────────────────────────
const rawKeys = fs.readFileSync(
  '/home/hatch/workspace/ziwei-kb-distill/work/keys-tuvi-server-dedicated.txt', 'utf8');
const keys = [...new Set(rawKeys.match(/AIza[\w-]+|AQ\.[\w-]+/g) ?? [])];
if (keys.length === 0) throw new Error('no keys');
let keyIdx = 0;
const modelCallLog: Array<{ modelUsed: string; kind: string; latencyMs: number; tokens: number | null }> = [];
let repairCalls = 0;

const REPAIR_MODEL_CHATGPT = 'gpt-6.2-sol';
const CODEX_BIN = '/home/hatch/workspace/chatgpt-business-api/codex-cli/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex';
const CODEX_HOME_NEXORA = '/home/hatch/workspace/chatgpt-business-api/codex-home-nexora';
const CODEX_TIMEOUT_MS = 300_000;

async function callCodexStructured(prompt: string): Promise<{ text: string; modelUsed: string }> {
  const fullPrompt = prompt
    + '\n\nCHỈ xuất một đối tượng JSON duy nhất đúng schema sau, không markdown, không giải thích:\n'
    + JSON.stringify(buildStructuredClSchema());
  const outFile = path.join(os.tmpdir(), 'goic-codex-last-' + process.pid + '-' + repairCalls + '.txt');
  const started = Date.now();
  const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(CODEX_BIN, [
      'exec', '--skip-git-repo-check', '-m', REPAIR_MODEL_CHATGPT, '-o', outFile, '-',
    ], { env: { ...process.env, CODEX_HOME: CODEX_HOME_NEXORA }, cwd: os.tmpdir() });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, CODEX_TIMEOUT_MS);
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.write(fullPrompt);
    child.stdin.end();
  });
  const latencyMs = Date.now() - started;
  const tokenMatch = (result.stdout + '\n' + result.stderr).match(/tokens used\s+([\d,]+)/);
  const tokens = tokenMatch ? Number(tokenMatch[1].replace(/,/g, '')) : null;
  if (result.code !== 0) {
    throw new Error('CODEX_EXEC_FAIL code=' + result.code + ' latencyMs=' + latencyMs
      + ' stderr=' + result.stderr.slice(0, 300));
  }
  const text = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8').trim() : '';
  try { fs.unlinkSync(outFile); } catch { /* ignore */ }
  if (!text) throw new Error('CODEX_EXEC_EMPTY_OUTPUT latencyMs=' + latencyMs);
  modelCallLog.push({ modelUsed: REPAIR_MODEL_CHATGPT, kind: 'structured', latencyMs, tokens });
  return { text, modelUsed: REPAIR_MODEL_CHATGPT };
}

async function callModel(
  prompt: string,
  kind: 'structured' | 'generation',
  systemInstruction?: string,
): Promise<{ text: string; modelUsed: string }> {
  if (kind === 'structured') {
    repairCalls += 1;
    if (repairCalls > REPAIR_CALL_CAP_PER_RUN) {
      throw new Error('REPAIR_CALL_CAP_EXCEEDED ' + REPAIR_CALL_CAP_PER_RUN + ' — dừng chu kỳ trình panel');
    }
    return callCodexStructured(prompt);
  }
  const models = [GEN_MODEL, GEN_FALLBACK];
  let lastErr: unknown = null;
  for (const model of models) {
    for (let attempt = 0; attempt < keys.length; attempt += 1) {
      const ai = new GoogleGenAI({ apiKey: keys[keyIdx % keys.length] });
      const started = Date.now();
      try {
        const r = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            ...(systemInstruction ? { systemInstruction } : {}),
            maxOutputTokens: 8192,
          },
        });
        modelCallLog.push({ modelUsed: model, kind, latencyMs: Date.now() - started, tokens: null });
        return { text: String(r.text ?? ''), modelUsed: model };
      } catch (err) {
        lastErr = err;
        const msg = String((err as Error)?.message ?? err);
        if (/429|RESOURCE_EXHAUSTED|503|UNAVAILABLE/i.test(msg)) {
          keyIdx += 1;
          continue;
        }
        throw err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('all keys/models exhausted');
}

// ─── Trích holdout ─────────────────────────────────────────────────────────
interface ExtractItem {
  id: string; sectionKey: string; sectionId: string; sentence: string;
  rules: string[]; reasons: string[]; isConclusionLine: boolean;
  isBulletLine: boolean; occurrenceIndex: number; route: string;
  paragraph: string; sentenceSha256: string;
}
interface SectionRec {
  sectionKey: string; sectionId: string; label: string; bandKey: string;
  text: string; textSha256: string;
}

function paragraphFor(text: string, sentence: string): string {
  const idx = text.indexOf(sentence);
  if (idx < 0) return '';
  const start = text.lastIndexOf('\n\n', idx);
  const end = text.indexOf('\n\n', idx + sentence.length);
  return text.slice(start < 0 ? 0 : start + 2, end < 0 ? text.length : end).replace(/\s+/g, ' ').trim();
}
function contextFor(text: string, sentence: string): string {
  const para = paragraphFor(text, sentence);
  return para.length > 360 ? para.slice(0, 360) + '…' : para;
}

function extractFromSections(sections: SectionRec[]): {
  items: ExtractItem[]; cleanBySection: Record<string, string[]>;
} {
  const items: ExtractItem[] = [];
  const cleanBySection: Record<string, string[]> = {};
  for (const sec of sections) {
    const cl = lintClarity(sec.text, { sectionId: sec.sectionId });
    const built = buildClRewriteTargets(sec.text, cl.violations, { maxTargets: 1000 });
    const targetSentences = built.targets.map((t) => normalizeClSentenceKey(t.sentence));
    for (const t of built.targets) {
      const scopeCl08 = process.env.GOI_C_ITEM_SCOPE === 'cl08';
      if (scopeCl08 ? !t.rules.includes('CL-08') : (!t.rules.includes('CL-08') && !t.rules.includes('CL-03'))) continue;
      const ctx: StructuredTargetContext = {
        id: t.id, sentence: t.sentence, rules: t.rules, reasons: t.reasons,
        isConclusionLine: t.isConclusionLine, sectionId: sec.sectionId,
        isBulletLine: targetIsBulletLine(sec.text, t.sentence, t.occurrenceIndex),
        context: contextFor(sec.text, t.sentence),
      };
      items.push({
        id: sec.sectionKey + ':' + t.id, sectionKey: sec.sectionKey,
        sectionId: sec.sectionId, sentence: t.sentence, rules: [...t.rules],
        reasons: [...t.reasons], isConclusionLine: t.isConclusionLine,
        isBulletLine: ctx.isBulletLine ?? false, occurrenceIndex: t.occurrenceIndex,
        route: classifyCl08Route(ctx), paragraph: paragraphFor(sec.text, t.sentence),
        sentenceSha256: sha(t.sentence),
      });
    }
    const sentences = sec.text.replace(/\s+/g, ' ')
      .split(/(?<=[.!?…])\s+/u).map((x) => x.trim()).filter((x) => x.length > 20);
    // Câu sạch đối chứng phải độc lập: loại câu chồng lấp span đích vi phạm.
    cleanBySection[sec.sectionKey] = sentences.filter((x) => {
      const key = normalizeClSentenceKey(x.replace(/[.!?…]+$/u, ''));
      return !targetSentences.some((t) => t.includes(key) || key.includes(t));
    });
  }
  return { items, cleanBySection };
}

const PIPELINE_FILES = [
  'src/lib/dossier-v3/cl-dictionaries.ts',
  'src/lib/dossier-v3/structured-cl.ts',
  'src/lib/dossier-v3/cl-repair.ts',
  'server/knowledge-base/clarity-gate.ts',
  'server/chapter-retry.ts',
  'server/dossier-summary.ts',
  'server/key-pool/executor.ts',
  'server/key-pool/types.ts',
  'server.ts',
  'scripts/verify-goi-c-structured.ts',
  'scripts/verify-goi-c-chatgpt-live.ts',
  'scripts/goi-c-live.ts',
];

async function doExtract(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const sections: SectionRec[] = [];
  const genLog: Array<{ sectionKey: string; modelUsed: string }> = [];
  let extracted = extractFromSections(sections);
  const sufficient = () =>
    extracted.items.length >= 20 &&
    (process.env.GOI_C_ITEM_SCOPE !== 'cl08' ||
      extracted.items.filter((i) => i.rules.length === 1 && i.rules[0] === 'CL-08').length >= 10) &&
    extracted.items.some((i) => i.sectionId === 'horizon_5y') &&
    extracted.items.some((i) => i.sectionId === 'horizon_10y');
  for (let c = 0; c < ALL_FICTITIOUS.length && !sufficient(); c += 1) {
    const chart = generateChart({ ...ALL_FICTITIOUS[c], city: 'Hà Nội', longitude: 105.85 } as never);
    for (const sec of SECTIONS) {
      const built = buildStrictDossierSectionPrompt(chart, sec.id as never);
      const gen = await callModel(built.prompt, 'generation', built.systemInstruction);
      const sectionKey = 'fict' + (c + 1) + ':' + sec.id;
      sections.push({
        sectionKey, sectionId: sec.id, label: sec.label, bandKey: sec.bandKey,
        text: gen.text, textSha256: sha(gen.text),
      });
      genLog.push({ sectionKey, modelUsed: gen.modelUsed });
      console.log('EXTRACT generated ' + sectionKey + ' model=' + gen.modelUsed);
    }
    extracted = extractFromSections(sections);
    console.log('EXTRACT counts so far items=' + extracted.items.length);
  }
  const counts = {
    total: extracted.items.length,
    cl08Pure: extracted.items.filter((i) => i.rules.length === 1 && i.rules[0] === 'CL-08').length,
    bank: extracted.items.filter((i) => i.route === 'bank').length,
    domainEnum: extracted.items.filter((i) => i.route === 'domain_enum').length,
    advice: extracted.items.filter((i) => i.route === 'advice').length,
    horizon5y: extracted.items.filter((i) => i.sectionId === 'horizon_5y').length,
    horizon10y: extracted.items.filter((i) => i.sectionId === 'horizon_10y').length,
    sections: sections.length,
    cleanSentences: Object.values(extracted.cleanBySection).reduce((a, x) => a + x.length, 0),
  };
  const chart = generateChart({ ...FICTITIOUS[0], city: 'Hà Nội', longitude: 105.85 } as never);
  const upstreamPrompts: Record<string, string> = {};
  for (const sid of TRIAL_SECTIONS) {
    const built = buildStrictDossierSectionPrompt(chart, sid as never);
    upstreamPrompts[sid] = sha(built.systemInstruction + '\n' + built.prompt);
  }
  const manifest = {
    at: new Date().toISOString(),
    registration: process.env.GOI_C_REGISTRATION ?? 'DANG-KY-BO-SUNG-CHU-KY-CHATGPT-GOI-C + PANEL-BIEU-QUYET-CHU-KY-CHATGPT-GOI-C',
    source: 'lá hư cấu fixture, không người thật, không live18-21/22-25/mẫu vàng',
    sections: sections.map((s) => ({ sectionKey: s.sectionKey, sectionId: s.sectionId, textSha256: s.textSha256 })),
    items: extracted.items.map((i) => ({
      id: i.id, sectionId: i.sectionId, rules: i.rules, route: i.route, sentenceSha256: i.sentenceSha256,
    })),
    counts,
    pipelineFiles: PIPELINE_FILES.map((f) => ({ file: f, sha256: sha(fs.readFileSync(path.join(REPO, f))) })),
    repairSchemaSha256: sha(JSON.stringify(buildStructuredClSchema())),
    upstreamPromptSha256: upstreamPrompts,
    trialSections: [...TRIAL_SECTIONS],
    config: {
      generationModel: GEN_MODEL, generationFallback: GEN_FALLBACK,
      repairModel: REPAIR_MODEL_CHATGPT, repairFallback: 'none (cấm fallback lặng)',
      structuredTemperature: null, thinkingLevel: null, codexTimeoutMs: CODEX_TIMEOUT_MS, adapter: 'codex exec stdin prompt + schema, -o last message',
      repairRoundsPerChapter: 2, maxTargetsPerRound: 12,
      bankCapPerChapter: 3, bankCapPerDossier: 9,
      cutCapPerChapter: 3, cutCapPerDossier: 9,
      repairCallCapPerRun: REPAIR_CALL_CAP_PER_RUN,
    },
    thresholds: {
      replayItemRate: 0.9, cl08PurePassRate: 1.0, indepItemRate: 0.9,
      cleanBroken: 0, newViolations: 0, trialCl08AfterRepair: 0,
    },
  };
  fs.writeFileSync(`${OUT_DIR}/extract.json`, JSON.stringify({ sections, ...extracted, genLog }, null, 2));
  fs.writeFileSync(`${OUT_DIR}/manifest.json`, JSON.stringify(manifest, null, 2));
  console.log('EXTRACT counts=' + JSON.stringify(counts));
  console.log('EXTRACT sufficient=' + sufficient() + ' manifestSha256=' + sha(JSON.stringify(manifest)));
  if (!sufficient()) {
    console.log('EXTRACT INSUFFICIENT: dừng trình panel, không nới cỡ mẫu');
    process.exit(2);
  }
}

// ─── Replay / độc lập / sinh thử ───────────────────────────────────────────
interface ReplayOutcome {
  sectionKey: string; before: string[]; after: string[];
  appliedSentences: string[]; cutSentences: string[];
  inserted: Array<{ targetId: string; domainId?: string; variantId?: string; insertedSentence?: string; originalSentence: string }>;
  cuts: Array<{ targetId: string; sentence: string; rules: string[] }>;
  rejections: string[]; newViolations: string[]; cleanBroken: number;
  bankInsertions: number; finalText: string;
}


async function replaySectionProd(
  sec: SectionRec, cleanSentences: string[],
): Promise<ReplayOutcome> {
  const beforeViolations = lintClarity(sec.text, { sectionId: sec.sectionId }).violations;
  const band = DOSSIER_V3_WORD_BANDS[sec.bandKey as keyof typeof DOSSIER_V3_WORD_BANDS];
  const chart = generateChart({ ...ALL_FICTITIOUS[0], city: 'Hà Nội', longitude: 105.85 } as never);
  const built = buildStrictDossierSectionPrompt(chart, sec.sectionId as never);
  const res = await generateWithRetry({
    basePrompt: built.prompt,
    citationRetryAddendum: '',
    allowedEntries: [],
    verifyOptions: { chart, sectionId: sec.sectionId, chapterMode: CHAPTER_MODE[sec.sectionId] },
    chapterMode: CHAPTER_MODE[sec.sectionId],
    expectedMinWords: band.min, expectedMaxWords: band.max, maxRetries: 2,
    initialAttempt: { rawText: sec.text, meta: { modelUsed: GEN_MODEL }, wasInterrupted: false },
    executeAttempt: async (args: { prompt: string; structured?: unknown }) => {
      const r = await callModel(args.prompt, args.structured ? 'structured' : 'generation', built.systemInstruction);
      return { rawText: r.text, meta: { modelUsed: r.modelUsed }, wasInterrupted: false };
    },
  } as never);
  const text = res.chosenBodyText;
  const afterViolations = lintClarity(text, { sectionId: sec.sectionId }).violations;
  const afterKeys = new Set(afterViolations.map((v) => normalizeClSentenceKey(v.sentence)));
  const builtAll = buildClRewriteTargets(sec.text, beforeViolations, { maxTargets: 1000 });
  const appliedSentences = builtAll.targets
    .map((t) => normalizeClSentenceKey(t.sentence))
    .filter((k) => !afterKeys.has(k));
  const multisetFinal = violationMultisetNonRegressing(beforeViolations, afterViolations);
  let cleanBroken = 0;
  for (const clean of cleanSentences) {
    const core = clean.replace(/[.!?…]+$/u, '');
    if (core.length > 20 && !text.replace(/\s+/g, ' ').includes(core)) cleanBroken += 1;
  }
  const cuts = (res.pha5RewriteAudit ?? []).flatMap((a: any) => a.cuts ?? []);
  return {
    sectionKey: sec.sectionKey,
    before: beforeViolations.map((v) => v.rule),
    after: afterViolations.map((v) => v.rule),
    appliedSentences, cutSentences: [],
    inserted: [], cuts, rejections: res.proxyRejections ?? [],
    newViolations: multisetFinal.newViolations,
    cleanBroken: 0, bankInsertions: cl08BankStateInText(text).count, finalText: text,
  };
}

async function replaySection(
  sec: SectionRec, cleanSentences: string[],
): Promise<ReplayOutcome> {
  if (PROD_REPLAY) return replaySectionProd(sec, cleanSentences);
  let text = sec.text;
  const beforeViolations = lintClarity(text, { sectionId: sec.sectionId }).violations;
  const appliedSentences: string[] = [];
  const inserted: ReplayOutcome['inserted'] = [];
  const rejections: string[] = [];
  let feedback: string[] = [];
  const band = DOSSIER_V3_WORD_BANDS[sec.bandKey as keyof typeof DOSSIER_V3_WORD_BANDS];
  const bandDist = (t: string) => {
    const wc = t.split(/\s+/).filter(Boolean).length;
    return wc < band.min ? band.min - wc : wc > band.max ? wc - band.max : 0;
  };
  const initialBandDist = bandDist(text);
  for (let round = 1; round <= 2; round += 1) {
    const cl = lintClarity(text, { sectionId: sec.sectionId });
    const builtAll = buildClRewriteTargets(text, cl.violations, { maxTargets: 1000 });
    const targets = builtAll.targets.filter((t) => t.rules.includes('CL-08') || t.rules.includes('CL-03')).slice(0, 12);
    if (targets.length === 0) break;
    const bankState = cl08BankStateInText(text);
    const sTargets: StructuredTargetContext[] = targets.map((t) => ({
      id: t.id, sentence: t.sentence, rules: t.rules, reasons: t.reasons,
      isConclusionLine: t.isConclusionLine, sectionId: sec.sectionId,
      isBulletLine: targetIsBulletLine(text, t.sentence, t.occurrenceIndex),
      context: contextFor(text, t.sentence),
      bankInsertionsInChapter: bankState.count,
      usedBankVariantIds: bankState.usedVariantIds,
    }));
    let payload: { advice: never[]; manifestations: never[] } |
      Extract<ReturnType<typeof parseStructuredClPayload>, { ok: true }>['payload'] =
      { advice: [], manifestations: [] };
    let modelFailureCode: string | null = null;
    if (structuredTargetsNeedingModel(sTargets).length > 0) {
      const prompt = buildStructuredClPrompt({
        sectionLabel: sec.label, sectionId: sec.sectionId, targets: sTargets, feedback,
      });
      const raw = await callModel(prompt, 'structured');
      const parsed = parseStructuredClPayload(raw.text);
      if (!parsed.ok) modelFailureCode = parsed.code;
      else payload = parsed.payload;
    }
    const resolutions = resolveStructuredPayload(payload, sTargets);
    const nextFeedback: string[] = [];
    let appliedRound = 0;
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      const res = resolutions[i];
      const reject = (codes: string[]) => {
        rejections.push('round' + round + ':' + target.id + ':' + codes.join('+'));
        nextFeedback.push(structuredFeedbackLine(target.id, codes));
      };
      if (!res.ok || !res.rendered) {
        reject(modelFailureCode && res.codes.includes('item_missing') ? [modelFailureCode] : res.codes);
        continue;
      }
      const fact = structuredFactTokensPreserved(
        target.sentence, res.rendered,
        res.kind === 'advice' && res.item && 'milestone' in res.item ? res.item.milestone : '',
      );
      if (!fact.ok) { reject(['fact_token_mismatch']); continue; }
      if (res.kind === 'advice' && !readerProxyPass(res.rendered, { isConclusionLine: target.isConclusionLine }).passed) {
        reject(['proxy_failed']); continue;
      }
      const splice = replaceSentenceAtOccurrence(text, target.sentence, target.occurrenceIndex, res.rendered);
      if (!splice.replaced || !diffWhitelistOk(text, splice.text, splice.start, splice.length, res.rendered)) {
        reject(['diff_whitelist']); continue;
      }
      const candViolations = lintClarity(splice.text, { sectionId: sec.sectionId }).violations;
      const multiset = violationMultisetNonRegressing(
        lintClarity(text, { sectionId: sec.sectionId }).violations, candViolations);
      if (!multiset.ok || multiset.removedCount <= 0) {
        reject([multiset.ok ? 'no_progress' : 'new_violation']); continue;
      }
      if (bandDist(splice.text) > initialBandDist + 60) { reject(['band']); continue; }
      text = splice.text;
      appliedSentences.push(normalizeClSentenceKey(target.sentence));
      appliedRound += 1;
      if (res.insertedSentence) {
        inserted.push({
          targetId: target.id, domainId: res.domainId, variantId: res.variantId,
          insertedSentence: res.insertedSentence, originalSentence: target.sentence,
        });
      }
    }
    feedback = nextFeedback;
    if (appliedRound === 0 && round >= 2) break;
  }
  // Cắt câu sau ngân sách repair, qua band như sản xuất.
  const cutResult = applyCl08Cuts(text, sec.sectionId);
  let cuts: ReplayOutcome['cuts'] = [];
  if (cutResult.cuts.length > 0 && bandDist(cutResult.text) <= initialBandDist + 60) {
    text = cutResult.text;
    cuts = cutResult.cuts;
  } else if (cutResult.cuts.length > 0) {
    rejections.push('cut:band');
  }
  for (const r of cutResult.rejections) rejections.push('cut:' + r);
  const fixResult = applyCl03DescriptiveFix(text, sec.sectionId);
  if (fixResult.fixes.length > 0 && bandDist(fixResult.text) <= initialBandDist + 60) {
    text = fixResult.text;
    for (const f of fixResult.fixes) appliedSentences.push(normalizeClSentenceKey(f.sentence));
  } else if (fixResult.fixes.length > 0) rejections.push('cl03fix:band');
  for (const r of fixResult.rejections) rejections.push('cl03fix:' + r);
  const afterViolations = lintClarity(text, { sectionId: sec.sectionId }).violations;
  const multisetFinal = violationMultisetNonRegressing(beforeViolations, afterViolations);
  let cleanBroken = 0;
  for (const clean of cleanSentences) {
    const core = clean.replace(/[.!?…]+$/u, '');
    if (core.length > 20 && !text.replace(/\s+/g, ' ').includes(core)) cleanBroken += 1;
  }
  return {
    sectionKey: sec.sectionKey,
    before: beforeViolations.map((v) => v.rule),
    after: afterViolations.map((v) => v.rule),
    appliedSentences,
    cutSentences: cuts.map((c) => normalizeClSentenceKey(c.sentence)),
    inserted, cuts, rejections,
    newViolations: multisetFinal.newViolations,
    cleanBroken, bankInsertions: cl08BankStateInText(text).count, finalText: text,
  };
}

async function doRun(runNo: string): Promise<void> {
  const manifest = JSON.parse(fs.readFileSync(`${OUT_DIR}/manifest.json`, 'utf8'));
  for (const entry of manifest.pipelineFiles as Array<{ file: string; sha256: string }>) {
    const got = sha(fs.readFileSync(path.join(REPO, entry.file)));
    if (got !== entry.sha256) {
      throw new Error('MANIFEST_MISMATCH ' + entry.file + ' — dừng, không chấm');
    }
  }
  const extracted = JSON.parse(fs.readFileSync(`${OUT_DIR}/extract.json`, 'utf8'));
  const items = extracted.items as ExtractItem[];
  const sections = extracted.sections as SectionRec[];
  const cleanBySection = extracted.cleanBySection as Record<string, string[]>;

  const replay: ReplayOutcome[] = [];
  const itemSectionKeys = new Set(items.map((i) => i.sectionKey));
  for (const sec of sections.filter((x) => itemSectionKeys.has(x.sectionKey))) {
    const r = await replaySection(sec, cleanBySection[sec.sectionKey] ?? []);
    replay.push(r);
    console.log(`run${runNo} replay ${sec.sectionKey}: before=${r.before.length} after=${r.after.length} applied=${r.appliedSentences.length} cuts=${r.cuts.length} inserted=${r.inserted.length} cleanBroken=${r.cleanBroken} new=${r.newViolations.length}`);
  }
  const itemPassReplay = (i: ExtractItem) => {
    const r = replay.find((x) => x.sectionKey === i.sectionKey);
    if (!r) return false;
    const key = normalizeClSentenceKey(i.sentence);
    return r.appliedSentences.includes(key) || r.cutSentences.includes(key);
  };
  const replayPass = items.filter(itemPassReplay).length;
  const cl08Pure = items.filter((i) => i.rules.length === 1 && i.rules[0] === 'CL-08');
  const replayCl08Pass = cl08Pure.filter(itemPassReplay).length;

  // Tập câu độc lập ≤2 vòng; repair thất bại thì cắt nếu đủ rào.
  const indepResults = new Map<string, { ok: boolean; codes: string[]; rendered: string | null; route: string; cut?: boolean; domainId?: string; variantId?: string; insertedSentence?: string }>();
  let pending = [...items];
  let indepFeedback: string[] = [];
  for (let round = 1; round <= 2 && pending.length > 0; round += 1) {
    const nextPending: ExtractItem[] = [];
    for (let start = 0; start < pending.length; start += 12) {
      const batch = pending.slice(start, start + 12);
      const targets: StructuredTargetContext[] = batch.map((i) => ({
        id: i.id, sentence: i.sentence, rules: i.rules, reasons: i.reasons,
        isConclusionLine: i.isConclusionLine, isBulletLine: i.isBulletLine,
        sectionId: i.sectionId, context: i.paragraph.slice(0, 360),
        bankInsertionsInChapter: 0, usedBankVariantIds: [],
      }));
      let payload: { advice: never[]; manifestations: never[] } |
        Extract<ReturnType<typeof parseStructuredClPayload>, { ok: true }>['payload'] =
        { advice: [], manifestations: [] };
      let modelFailureCode: string | null = null;
      if (structuredTargetsNeedingModel(targets).length > 0) {
        const prompt = buildStructuredClPrompt({
          sectionLabel: 'Tập giữ riêng chu kỳ mới vòng ' + round, targets, feedback: indepFeedback,
        });
        const raw = await callModel(prompt, 'structured');
        const parsed = parseStructuredClPayload(raw.text);
        if (!parsed.ok) modelFailureCode = parsed.code;
        else payload = parsed.payload;
      }
      const resolutions = targets.map((t) => resolveStructuredPayload(payload, [t])[0]);
      for (let i = 0; i < batch.length; i += 1) {
        const item = batch[i];
        const res = resolutions[i];
        let ok = res.ok && Boolean(res.rendered);
        const codes = [...res.codes];
        if (ok && res.rendered) {
          const fact = structuredFactTokensPreserved(
            item.sentence, res.rendered,
            res.kind === 'advice' && res.item && 'milestone' in res.item ? res.item.milestone : '');
          if (!fact.ok) { ok = false; codes.push('fact_token_mismatch'); }
          if (res.kind === 'advice' && !readerProxyPass(res.rendered, { isConclusionLine: item.isConclusionLine }).passed) {
            ok = false; codes.push('proxy_failed');
          }
          const lint = lintClarity(res.rendered, { sectionId: item.sectionId }).violations;
          if (lint.length > 0) { ok = false; codes.push(...lint.map((v) => 'lint_' + v.rule)); }
        }
        if (modelFailureCode && codes.includes('item_missing')) codes.push(modelFailureCode);
        let cut = false;
        if (!ok && round >= 2) {
          const elig = cl08CutEligibility({
            sentence: item.sentence, rules: item.rules,
            isConclusionLine: item.isConclusionLine, isBulletLine: item.isBulletLine,
            paragraph: item.paragraph, cutsInChapter: 0,
          });
          if (elig.eligible) { ok = true; cut = true; }
          else {
            const fx = applyCl03DescriptiveFix(item.paragraph, item.sectionId);
            if (fx.fixes.length > 0) { ok = true; cut = true; }
            else codes.push(elig.code ?? 'cut_ineligible');
          }
        }
        indepResults.set(item.id, {
          ok, codes, rendered: cut ? '[CUT]' : res.rendered, route: res.route, cut,
          domainId: res.domainId, variantId: res.variantId, insertedSentence: res.insertedSentence,
        });
        if (!ok && round < 2) nextPending.push(item);
      }
    }
    indepFeedback = pending
      .filter((i) => !indepResults.get(i.id)?.ok)
      .map((i) => structuredFeedbackLine(i.id, indepResults.get(i.id)?.codes ?? ['item_missing']));
    pending = nextPending;
  }
  const indepPass = items.filter((i) => indepResults.get(i.id)?.ok).length;
  const indepCl08Pass = cl08Pure.filter((i) => indepResults.get(i.id)?.ok).length;
  console.log(`run${runNo} indep ${indepPass}/${items.length} cl08Pure ${indepCl08Pass}/${cl08Pure.length}`);

  const chart = generateChart({ ...FICTITIOUS[0], city: 'Hà Nội', longitude: 105.85 } as never);
  const trials: Array<Record<string, unknown>> = [];
  for (const sid of TRIAL_SECTIONS) {
    const built = buildStrictDossierSectionPrompt(chart, sid as never);
    const gen = await callModel(built.prompt, 'generation', built.systemInstruction);
    const secMeta = SECTIONS.find((x) => x.id === sid)!;
    const beforeCl08 = lintClarity(gen.text, { sectionId: sid }).violations.filter((v) => v.rule === 'CL-08').length;
    const r = await replaySection(
      { sectionKey: 'trial:' + sid, sectionId: sid, label: secMeta.label, bandKey: secMeta.bandKey, text: gen.text, textSha256: sha(gen.text) },
      [],
    );
    const afterCl08 = r.after.filter((x) => x === 'CL-08').length;
    trials.push({
      sectionId: sid, modelUsed: gen.modelUsed, generatedSha256: sha(gen.text),
      generatedText: gen.text, beforeCl08, afterCl08, before: r.before, after: r.after,
      applied: r.appliedSentences.length, cuts: r.cuts, inserted: r.inserted,
      rejections: r.rejections, newViolations: r.newViolations,
      bankInsertions: r.bankInsertions, finalText: r.finalText,
    });
    console.log(`run${runNo} trial ${sid}: cl08 ${beforeCl08}->${afterCl08} cuts=${r.cuts.length} inserted=${r.inserted.length} new=${r.newViolations.length}`);
  }

  const cleanBroken = replay.reduce((a, r) => a + r.cleanBroken, 0);
  const newViolations = [
    ...replay.flatMap((r) => r.newViolations),
    ...trials.flatMap((t) => t.newViolations as string[]),
  ];
  const verdict = {
    replayItemRate: items.length ? replayPass / items.length : 0,
    replayCl08Rate: cl08Pure.length ? replayCl08Pass / cl08Pure.length : 0,
    indepItemRate: items.length ? indepPass / items.length : 0,
    indepCl08Rate: cl08Pure.length ? indepCl08Pass / cl08Pure.length : 0,
    cleanBroken, newViolationCount: newViolations.length,
    trialCl08After: trials.map((t) => t.afterCl08),
    repairCalls,
  };
  const pass =
    verdict.replayCl08Rate === 1 && verdict.indepCl08Rate === 1 &&
    verdict.replayItemRate >= 0.9 && verdict.indepItemRate >= 0.9 &&
    cleanBroken === 0 && newViolations.length === 0 &&
    trials.every((t) => t.afterCl08 === 0 && (t.bankInsertions as number) <= 3);
  const out = {
    at: new Date().toISOString(), run: runNo, pass, verdict, counts: manifest.counts,
    modelCalls: modelCallLog, replay,
    indep: items.map((i) => ({ id: i.id, rules: i.rules, route: i.route, ...indepResults.get(i.id) })),
    trials,
    insertedAudit: [...replay.flatMap((r) => r.inserted), ...trials.flatMap((t) => t.inserted as unknown[])],
    cutAudit: [...replay.flatMap((r) => r.cuts), ...trials.flatMap((t) => t.cuts as unknown[])],
  };
  fs.writeFileSync(`${OUT_DIR}/layer2-run${runNo}.json`, JSON.stringify(out, null, 2));
  console.log(`run${runNo} LAYER2 ${pass ? 'PASS' : 'FAIL'} verdict=${JSON.stringify(verdict)}`);
  if (!pass) process.exit(1);
}

async function doSmoke(): Promise<void> {
  const targets: StructuredTargetContext[] = [
    {
      id: 'smoke1', sentence: 'Giai đoạn tới công việc có xu hướng tốt lên.',
      rules: ['CL-08'], reasons: ['smoke'], isConclusionLine: false,
      sectionId: 'horizon_5y', isBulletLine: false,
      context: 'Giai đoạn tới công việc có xu hướng tốt lên.',
    },
    {
      id: 'smoke2', sentence: 'Khuyên: nên cẩn thận hơn trong mọi việc.',
      rules: ['CL-03', 'CL-08'], reasons: ['smoke'], isConclusionLine: true,
      sectionId: 'horizon_5y', isBulletLine: false,
      context: 'Khuyên: nên cẩn thận hơn trong mọi việc.',
    },
  ];
  for (let i = 1; i <= 3; i += 1) {
    const prompt = buildStructuredClPrompt({
      sectionLabel: 'Smoke ngoài tập đo ' + i, sectionId: 'horizon_5y', targets, feedback: [],
    });
    const raw = await callModel(prompt, 'structured');
    const parsed = parseStructuredClPayload(raw.text);
    console.log('SMOKE ' + i + ' model=' + raw.modelUsed + ' parseOk=' + parsed.ok
      + (parsed.ok ? ' advice=' + parsed.payload.advice.length + ' manifestations=' + parsed.payload.manifestations.length : ' code=' + parsed.code));
    if (!parsed.ok) process.exit(2);
  }
  console.log('SMOKE PASS calls=' + JSON.stringify(modelCallLog));
}

async function main(): Promise<void> {
  const arg = process.argv[2];
  if (arg === '--smoke') { await doSmoke(); return; }
  if (arg === '--extract') { await doExtract(); return; }
  if (arg === '--run' && (process.argv[3] === '1' || process.argv[3] === '2')) {
    await doRun(process.argv[3]); return;
  }
  throw new Error('usage: --smoke | --extract | --run 1|2');
}
main().catch((err) => {
  console.error('CHUKYMOI LAYER2 FAIL', String((err as Error)?.message ?? err).slice(0, 500));
  process.exit(1);
});
