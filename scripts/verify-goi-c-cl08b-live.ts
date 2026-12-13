/**
 * Lớp 2 CL-08-B Gói C (đăng ký DANG-KY-BO-SUNG-C3-CL08-B mục 3.3).
 * --extract: trích cơ học tập giữ riêng saint/an live20+live21 (thiếu mẫu
 * mở rộng saint-live19, an-live19, saint-live18, an-live18 theo thứ tự),
 * khóa manifest SHA-256 trước khi xem câu; console chỉ in số đếm.
 * --run 1|2: hai lượt độc lập cùng tập đã khóa: (a) replay cấp chương
 * ≤2 vòng, (b) tập câu độc lập model thật, (c) sinh thử 4 chương hư cấu
 * prompt thượng nguồn mới. Ngưỡng khóa: 100% CL-08 thuần hết vi phạm,
 * ≥90% item tổng qua cổng nhận (từng phần a/b), 0 câu sạch sửa hỏng,
 * 0 vi phạm mới, chương sinh thử sau repair CL-08=0 trong ngân sách.
 * Khóa riêng Tử Vi 2 khóa, không in giá trị/đuôi khóa.
 */
import fs from 'node:fs';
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
  buildStructuredClPrompt,
  buildStructuredClSchema,
  classifyCl08Route,
  cl08BankStateInText,
  parseStructuredClPayload,
  resolveStructuredPayload,
  structuredFactTokensPreserved,
  structuredFeedbackLine,
  structuredTargetFromClTarget,
  structuredTargetsNeedingModel,
  targetIsBulletLine,
  STRUCTURED_CL_TEMPERATURE,
  type StructuredTargetContext,
} from '../src/lib/dossier-v3/structured-cl.ts';
import {
  CL08_BANK_DOMAINS,
  CL08_DOMAIN_NOUNS,
  CL08_MANIFESTATION_MARKERS,
} from '../src/lib/dossier-v3/cl-dictionaries.ts';
import { DOSSIER_V3_WORD_BANDS } from '../src/lib/dossier-v3/word-bands.ts';
import { generateChart } from '../src/lib/ziwei/algorithm.ts';
import { buildStrictDossierSectionPrompt } from '../server.ts';

const WORK = '/home/hatch/workspace/ziwei-kb-distill/work/goi-b';
const OUT_DIR = `${WORK}/live-goic/cl08b-holdout`;
const REPO = '/home/hatch/workspace/ziwei-app-src-v39';
const sha = (x: string | Buffer): string => createHash('sha256').update(x).digest('hex');

const SECTION_MAP: Array<[RegExp, string, string, keyof typeof DOSSIER_V3_WORD_BANDS]> = [
  [/Kết Luận Nhanh/, 'quick_conclusion', 'Kết Luận Nhanh', 'quick_conclusion'],
  [/1\. Tổng Quan/, 'chapter_overview', 'Chương 1', 'chapter_1'],
  [/2\. Công Việc/, 'palaces_core', 'Chương 2', 'chapter_2'],
  [/3\. Gia Đạo/, 'palaces_family', 'Chương 3', 'chapter_3'],
  [/4\. Quan Hệ/, 'palaces_social_health', 'Chương 4', 'chapter_4'],
  [/5\. Vận Hạn/, 'period_current', 'Chương 5', 'chapter_5'],
  [/6\. Vận Hạn/, 'period_next', 'Chương 6', 'chapter_6'],
  [/7\. Giai Đoạn/, 'horizon_5y', 'Chương 7', 'chapter_7'],
  [/8\. Việc Nên Làm/, 'horizon_10y', 'Chương 8', 'chapter_8'],
];

function parseSections(md: string): Array<{ id: string; label: string; bandKey: keyof typeof DOSSIER_V3_WORD_BANDS; text: string }> {
  const parts = md.split(/^## /m).slice(1);
  const out: Array<{ id: string; label: string; bandKey: keyof typeof DOSSIER_V3_WORD_BANDS; text: string }> = [];
  for (const part of parts) {
    const nl = part.indexOf('\n');
    const heading = part.slice(0, nl);
    const body = part.slice(nl + 1).trim();
    const hit = SECTION_MAP.find(([re]) => re.test(heading));
    if (hit) out.push({ id: hit[1], label: hit[2], bandKey: hit[3], text: body });
  }
  return out;
}

function contextFor(text: string, sentence: string): string {
  const idx = text.indexOf(sentence);
  if (idx < 0) return '';
  const start = text.lastIndexOf('\n\n', idx);
  const end = text.indexOf('\n\n', idx + sentence.length);
  const para = text
    .slice(start < 0 ? 0 : start + 2, end < 0 ? text.length : end)
    .replace(/\s+/g, ' ')
    .trim();
  return para.length > 360 ? para.slice(0, 360) + '…' : para;
}

interface ExtractItem {
  id: string;
  sourceFile: string;
  sectionId: string;
  sentence: string;
  rules: string[];
  reasons: string[];
  isConclusionLine: boolean;
  isBulletLine: boolean;
  occurrenceIndex: number;
  route: string;
  sentenceSha256: string;
}

function extractFromFiles(files: string[]): {
  items: ExtractItem[];
  sections: Array<{ sourceFile: string; sectionId: string; label: string; bandKey: string; text: string }>;
  cleanBySection: Record<string, string[]>;
} {
  const items: ExtractItem[] = [];
  const sections: Array<{ sourceFile: string; sectionId: string; label: string; bandKey: string; text: string }> = [];
  const cleanBySection: Record<string, string[]> = {};
  for (const file of files) {
    const md = fs.readFileSync(file, 'utf8');
    for (const sec of parseSections(md)) {
      const secKey = path.basename(file) + ':' + sec.id;
      sections.push({ sourceFile: file, sectionId: sec.id, label: sec.label, bandKey: sec.bandKey, text: sec.text });
      const cl = lintClarity(sec.text, { sectionId: sec.id });
      const built = buildClRewriteTargets(sec.text, cl.violations, { maxTargets: 1000 });
      const violationKeys = new Set(built.targets.map((t) => normalizeClSentenceKey(t.sentence)));
      for (const t of built.targets) {
        const ctx: StructuredTargetContext = {
          id: t.id,
          sentence: t.sentence,
          rules: t.rules,
          reasons: t.reasons,
          isConclusionLine: t.isConclusionLine,
          sectionId: sec.id,
          isBulletLine: targetIsBulletLine(sec.text, t.sentence, t.occurrenceIndex),
          context: contextFor(sec.text, t.sentence),
        };
        items.push({
          id: secKey + ':' + t.id,
          sourceFile: file,
          sectionId: sec.id,
          sentence: t.sentence,
          rules: [...t.rules],
          reasons: [...t.reasons],
          isConclusionLine: t.isConclusionLine,
          isBulletLine: ctx.isBulletLine ?? false,
          occurrenceIndex: t.occurrenceIndex,
          route: classifyCl08Route(ctx),
          sentenceSha256: sha(t.sentence),
        });
      }
      const sentences = sec.text
        .replace(/\s+/g, ' ')
        .split(/(?<=[.!?…])\s+/u)
        .map((x) => x.trim())
        .filter((x) => x.length > 20);
      cleanBySection[secKey] = sentences.filter(
        (x) => !violationKeys.has(normalizeClSentenceKey(x.replace(/[.!?…]+$/u, ''))),
      );
    }
  }
  return { items, sections, cleanBySection };
}

const PIPELINE_FILES = [
  'src/lib/dossier-v3/cl-dictionaries.ts',
  'src/lib/dossier-v3/structured-cl.ts',
  'src/lib/dossier-v3/cl-repair.ts',
  'server/knowledge-base/clarity-gate.ts',
  'server/chapter-retry.ts',
  'server/dossier-summary.ts',
  'server.ts',
  'scripts/verify-goi-c-structured.ts',
  'scripts/verify-goi-c-cl08b-live.ts',
  'scripts/goi-c-live.ts',
];

function fictitiousChart(): ReturnType<typeof generateChart> {
  return generateChart({
    name: 'Hư Cấu Kiểm Chứng', year: 1990, month: 1, day: 15, hour: 5,
    gender: 'female', city: 'Hà Nội', longitude: 105.85,
  } as never);
}

const TRIAL_SECTIONS = ['chapter_overview', 'palaces_core', 'palaces_social_health', 'horizon_5y'] as const;

function manifestObject(files: string[], items: ExtractItem[]): Record<string, unknown> {
  const chart = fictitiousChart();
  const upstreamPrompts: Record<string, string> = {};
  for (const sid of TRIAL_SECTIONS) {
    const built = buildStrictDossierSectionPrompt(chart, sid as never);
    upstreamPrompts[sid] = sha(built.systemInstruction + '\n' + built.prompt);
  }
  const repairPromptSample = buildStructuredClPrompt({
    sectionLabel: 'manifest-sample',
    sectionId: 'period_next',
    targets: [{
      id: 'clt-sample', sentence: 'Năm 2027 xu hướng biến chuyển rõ rệt',
      rules: ['CL-08'], isConclusionLine: false, sectionId: 'period_next',
    }],
  });
  return {
    at: new Date().toISOString(),
    registration: 'DANG-KY-BO-SUNG-C3-CL08-B mục 3',
    sourceFiles: files.map((f) => ({ file: f, sha256: sha(fs.readFileSync(f)) })),
    items: items.map((i) => ({
      id: i.id, sectionId: i.sectionId, rules: i.rules, route: i.route,
      sentenceSha256: i.sentenceSha256,
    })),
    counts: {
      total: items.length,
      cl08Pure: items.filter((i) => i.rules.length === 1 && i.rules[0] === 'CL-08').length,
      bank: items.filter((i) => i.route === 'bank').length,
      domainEnum: items.filter((i) => i.route === 'domain_enum').length,
      advice: items.filter((i) => i.route === 'advice').length,
    },
    pipelineFiles: PIPELINE_FILES.map((f) => ({
      file: f, sha256: sha(fs.readFileSync(path.join(REPO, f))),
    })),
    bankAuditSha256: sha(fs.readFileSync(`${WORK}/CL08-B-AUDIT-NGAN-HANG.md`)),
    dictionarySha256: sha(JSON.stringify({ CL08_DOMAIN_NOUNS, CL08_MANIFESTATION_MARKERS, CL08_BANK_DOMAINS })),
    repairSchemaSha256: sha(JSON.stringify(buildStructuredClSchema())),
    repairPromptSampleSha256: sha(repairPromptSample),
    upstreamPromptSha256: upstreamPrompts,
    trialSections: [...TRIAL_SECTIONS],
    trialChart: 'fictitious 1990-01-15 female (không phải lá Saint/An)',
    config: {
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemma-4-31b-it',
      structuredTemperature: STRUCTURED_CL_TEMPERATURE,
      generationTemperature: 'model-default (production executor không đặt)',
      maxContinuations: 0,
      repairRoundsPerChapter: 2,
      maxTargetsPerRound: 12,
      bankCapPerChapter: 3,
      bankCapPerDossier: 9,
      trialChapterCap: 4,
    },
    thresholds: {
      cl08PurePassRate: 1.0,
      totalItemPassRate: 0.9,
      cleanBroken: 0,
      newViolations: 0,
      trialCl08AfterRepair: 0,
    },
  };
}

function doExtract(): void {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const base = [
    `${WORK}/live/saint-live20.md`, `${WORK}/live/an-live20.md`,
    `${WORK}/live/saint-live21.md`, `${WORK}/live/an-live21.md`,
  ];
  const expansion = [
    `${WORK}/live/saint-live19.md`, `${WORK}/live/an-live19.md`,
    `${WORK}/live/saint-live18.md`, `${WORK}/live/an-live18.md`,
  ];
  let files = [...base];
  let extracted = extractFromFiles(files);
  const sufficient = () =>
    extracted.items.length >= 20 &&
    extracted.items.filter((i) => i.rules.length === 1 && i.rules[0] === 'CL-08').length >= 8;
  let expIdx = 0;
  while (!sufficient() && expIdx < expansion.length) {
    files = [...files, expansion[expIdx]];
    expIdx += 1;
    extracted = extractFromFiles(files);
  }
  const manifest = manifestObject(files, extracted.items);
  fs.writeFileSync(`${OUT_DIR}/extract.json`, JSON.stringify({ files, ...extracted }, null, 2));
  fs.writeFileSync(`${OUT_DIR}/manifest.json`, JSON.stringify(manifest, null, 2));
  console.log('EXTRACT files=' + files.map((f) => path.basename(f)).join(','));
  console.log('EXTRACT counts=' + JSON.stringify(manifest.counts));
  console.log('EXTRACT sufficient=' + sufficient() + ' manifestSha256=' + sha(JSON.stringify(manifest)));
  if (!sufficient()) {
    console.log('EXTRACT INSUFFICIENT: offline không đủ mở live, dừng trình Saint');
    process.exit(2);
  }
}

// ─── Model thật ─────────────────────────────────────────────────────────────
const rawKeys = fs.readFileSync('/home/hatch/workspace/ziwei-kb-distill/work/keys-tuvi-server-dedicated.txt', 'utf8');
const keys = [...new Set(rawKeys.match(/AIza[\w-]+|AQ\.[\w-]+/g) ?? [])];
if (keys.length === 0) throw new Error('no keys');
let keyIdx = 0;
const modelCallLog: Array<{ modelUsed: string; kind: string }> = [];

async function callModel(
  prompt: string,
  kind: 'structured' | 'generation',
  systemInstruction?: string,
): Promise<{ text: string; modelUsed: string }> {
  const models = ['gemini-3.5-flash-lite', 'gemma-4-31b-it'];
  let lastErr: unknown = null;
  for (const model of models) {
    for (let attempt = 0; attempt < keys.length; attempt += 1) {
      const ai = new GoogleGenAI({ apiKey: keys[keyIdx % keys.length] });
      try {
        const r = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            ...(systemInstruction ? { systemInstruction } : {}),
            ...(kind === 'structured'
              ? {
                  responseMimeType: 'application/json',
                  responseSchema: buildStructuredClSchema() as never,
                  temperature: STRUCTURED_CL_TEMPERATURE,
                }
              : {}),
            maxOutputTokens: kind === 'generation' ? 8192 : 4000,
          },
        });
        modelCallLog.push({ modelUsed: model, kind });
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

interface ReplayOutcome {
  sectionKey: string;
  before: string[];
  after: string[];
  appliedIds: string[];
  inserted: Array<{ targetId: string; domainId?: string; variantId?: string; insertedSentence?: string; originalSentence: string }>;
  rejections: string[];
  newViolations: string[];
  cleanBroken: number;
  rounds: number;
  bankInsertions: number;
  finalText: string;
}

async function replaySection(
  sectionKey: string,
  sectionId: string,
  label: string,
  bandKey: keyof typeof DOSSIER_V3_WORD_BANDS,
  inputText: string,
  cleanSentences: string[],
): Promise<ReplayOutcome> {
  let text = inputText;
  const beforeViolations = lintClarity(text, { sectionId }).violations;
  const before = beforeViolations.map((v) => v.rule);
  const appliedIds: string[] = [];
  const inserted: ReplayOutcome['inserted'] = [];
  const rejections: string[] = [];
  let feedback: string[] = [];
  let rounds = 0;
  const band = DOSSIER_V3_WORD_BANDS[bandKey];
  const bandDist = (t: string) => {
    const wc = t.split(/\s+/).filter(Boolean).length;
    return wc < band.min ? band.min - wc : wc > band.max ? wc - band.max : 0;
  };
  const initialBandDist = bandDist(text);
  for (let round = 1; round <= 2; round += 1) {
    const cl = lintClarity(text, { sectionId });
    if (cl.violations.length === 0) break;
    rounds = round;
    const built = buildClRewriteTargets(text, cl.violations, { maxTargets: 12 });
    if (built.targets.length === 0) break;
    const bankState = cl08BankStateInText(text);
    const sTargets = built.targets.map((t) =>
      structuredTargetFromClTarget(t, contextFor(text, t.sentence), sectionId, {
        isBulletLine: targetIsBulletLine(text, t.sentence, t.occurrenceIndex),
        bankInsertionsInChapter: bankState.count,
        usedBankVariantIds: bankState.usedVariantIds,
      }),
    );
    let payload: { advice: never[]; manifestations: never[] } | Extract<ReturnType<typeof parseStructuredClPayload>, { ok: true }>['payload'] =
      { advice: [], manifestations: [] };
    let modelFailureCode: string | null = null;
    if (structuredTargetsNeedingModel(sTargets).length > 0) {
      const prompt = buildStructuredClPrompt({ sectionLabel: label, sectionId, targets: sTargets, feedback });
      const raw = await callModel(prompt, 'structured');
      const parsed = parseStructuredClPayload(raw.text);
      if (!parsed.ok) modelFailureCode = parsed.code;
      else payload = parsed.payload;
    }
    const resolutions = resolveStructuredPayload(payload, sTargets);
    const nextFeedback: string[] = [];
    let appliedRound = 0;
    for (let i = 0; i < built.targets.length; i += 1) {
      const target = built.targets[i];
      const res = resolutions[i];
      const reject = (codes: string[]) => {
        rejections.push('round' + round + ':' + target.id + ':' + codes.join('+'));
        nextFeedback.push(structuredFeedbackLine(target.id, codes));
      };
      if (!res.ok || !res.rendered) {
        const codes = modelFailureCode && res.codes.includes('item_missing')
          ? [modelFailureCode]
          : res.codes;
        reject(codes.length ? codes : ['item_missing']);
        continue;
      }
      const fact = structuredFactTokensPreserved(
        target.sentence,
        res.rendered,
        res.kind === 'advice' && res.item && 'milestone' in res.item ? res.item.milestone : '',
      );
      if (!fact.ok) { reject(['fact_token_mismatch']); continue; }
      if (res.kind === 'advice' && !readerProxyPass(res.rendered, { isConclusionLine: target.isConclusionLine }).passed) {
        reject(['proxy_failed']);
        continue;
      }
      const splice = replaceSentenceAtOccurrence(text, target.sentence, target.occurrenceIndex, res.rendered);
      if (!splice.replaced || !diffWhitelistOk(text, splice.text, splice.start, splice.length, res.rendered)) {
        reject(['diff_whitelist']);
        continue;
      }
      const candViolations = lintClarity(splice.text, { sectionId }).violations;
      const multiset = violationMultisetNonRegressing(lintClarity(text, { sectionId }).violations, candViolations);
      if (!multiset.ok || multiset.removedCount <= 0) {
        reject([multiset.ok ? 'no_progress' : 'new_violation:' + multiset.newViolations.join('+')]);
        continue;
      }
      if (bandDist(splice.text) > initialBandDist + 8) {
        reject(['band']);
        continue;
      }
      text = splice.text;
      appliedIds.push(sectionKey + ':' + target.id);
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
  const afterViolations = lintClarity(text, { sectionId }).violations;
  const multisetFinal = violationMultisetNonRegressing(beforeViolations, afterViolations);
  let cleanBroken = 0;
  for (const clean of cleanSentences) {
    const core = clean.replace(/[.!?…]+$/u, '');
    if (core.length > 20 && !text.replace(/\s+/g, ' ').includes(core)) cleanBroken += 1;
  }
  return {
    sectionKey,
    before,
    after: afterViolations.map((v) => v.rule),
    appliedIds,
    inserted,
    rejections,
    newViolations: multisetFinal.newViolations,
    cleanBroken,
    rounds,
    bankInsertions: cl08BankStateInText(text).count,
    finalText: text,
  };
}

async function doRun(runNo: string): Promise<void> {
  const manifest = JSON.parse(fs.readFileSync(`${OUT_DIR}/manifest.json`, 'utf8'));
  // Khóa manifest: code/prompt/ngân hàng đổi sau trích thì tập mất hiệu lực.
  for (const entry of manifest.pipelineFiles as Array<{ file: string; sha256: string }>) {
    const got = sha(fs.readFileSync(path.join(REPO, entry.file)));
    if (got !== entry.sha256) throw new Error('MANIFEST_MISMATCH ' + entry.file + ' — tập giữ riêng mất hiệu lực, dừng trình Saint');
  }
  const extracted = JSON.parse(fs.readFileSync(`${OUT_DIR}/extract.json`, 'utf8'));
  const items = extracted.items as ExtractItem[];
  const sections = extracted.sections as Array<{ sourceFile: string; sectionId: string; label: string; bandKey: keyof typeof DOSSIER_V3_WORD_BANDS; text: string }>;
  const cleanBySection = extracted.cleanBySection as Record<string, string[]>;

  // (a) replay cấp chương
  const replay: ReplayOutcome[] = [];
  for (const sec of sections) {
    const secKey = path.basename(sec.sourceFile) + ':' + sec.sectionId;
    const r = await replaySection(secKey, sec.sectionId, sec.label, sec.bandKey, sec.text, cleanBySection[secKey] ?? []);
    replay.push(r);
    console.log(`run${runNo} replay ${secKey}: before=${r.before.length} after=${r.after.length} applied=${r.appliedIds.length} inserted=${r.inserted.length} cleanBroken=${r.cleanBroken} new=${r.newViolations.length}`);
  }
  const appliedSet = new Set(replay.flatMap((r) => r.appliedIds));
  const replayItemPass = items.filter((i) => appliedSet.has(i.id)).length;
  const cl08Pure = items.filter((i) => i.rules.length === 1 && i.rules[0] === 'CL-08');
  const replayCl08Pass = cl08Pure.filter((i) => appliedSet.has(i.id)).length;

  // (b) tập câu độc lập, lô ≤12 như Pha 5, ≤2 vòng cho item trượt
  const indepResults = new Map<string, { ok: boolean; codes: string[]; rendered: string | null; route: string; domainId?: string; variantId?: string; insertedSentence?: string }>();
  let pending = [...items];
  let indepFeedback: string[] = [];
  for (let round = 1; round <= 2 && pending.length > 0; round += 1) {
    const nextPending: ExtractItem[] = [];
    for (let start = 0; start < pending.length; start += 12) {
      const batch = pending.slice(start, start + 12);
      const targets: StructuredTargetContext[] = batch.map((i) => ({
        id: i.id, sentence: i.sentence, rules: i.rules, reasons: i.reasons,
        isConclusionLine: i.isConclusionLine, isBulletLine: i.isBulletLine,
        sectionId: i.sectionId,
        context: contextFor(
          sections.find((s) => s.sourceFile === i.sourceFile && s.sectionId === i.sectionId)?.text ?? '',
          i.sentence,
        ),
        bankInsertionsInChapter: 0,
        usedBankVariantIds: [],
      }));
      let payload: { advice: never[]; manifestations: never[] } | Extract<ReturnType<typeof parseStructuredClPayload>, { ok: true }>['payload'] =
        { advice: [], manifestations: [] };
      let modelFailureCode: string | null = null;
      if (structuredTargetsNeedingModel(targets).length > 0) {
        const prompt = buildStructuredClPrompt({
          sectionLabel: 'Tập giữ riêng CL-08-B vòng ' + round,
          targets,
          feedback: indepFeedback,
        });
        const raw = await callModel(prompt, 'structured');
        const parsed = parseStructuredClPayload(raw.text);
        if (!parsed.ok) modelFailureCode = parsed.code;
        else payload = parsed.payload;
      }
      // Cấp câu độc lập: trần 3/chương đo ở replay (a), không áp theo lô;
      // anchor thiếu miền vẫn phải khớp duy nhất trong lô.
      const resolutions = targets.map((t) => resolveStructuredPayload(payload, [t])[0]);
      for (let i = 0; i < batch.length; i += 1) {
        const res = resolutions[i];
        if (res.route === 'domain_enum' && res.item && 'anchor' in res.item) {
          const anchor = res.item.anchor;
          const matching = targets.filter((t) =>
            t.sentence.toLowerCase().includes(anchor.toLowerCase()),
          );
          if (matching.length !== 1) {
            resolutions[i] = { ...res, ok: false, codes: ['anchor_not_unique'], rendered: null };
          }
        }
      }
      for (let i = 0; i < batch.length; i += 1) {
        const item = batch[i];
        const res = resolutions[i];
        let ok = res.ok && Boolean(res.rendered);
        const codes = [...res.codes];
        if (ok && res.rendered) {
          const fact = structuredFactTokensPreserved(
            item.sentence, res.rendered,
            res.kind === 'advice' && res.item && 'milestone' in res.item ? res.item.milestone : '',
          );
          if (!fact.ok) { ok = false; codes.push('fact_token_mismatch'); }
          if (res.kind === 'advice' && !readerProxyPass(res.rendered, { isConclusionLine: item.isConclusionLine }).passed) {
            ok = false; codes.push('proxy_failed');
          }
          const lint = lintClarity(res.rendered, { sectionId: item.sectionId }).violations;
          if (lint.length > 0) { ok = false; codes.push(...lint.map((v) => 'lint_' + v.rule)); }
        }
        if (modelFailureCode && codes.includes('item_missing')) codes.push(modelFailureCode);
        indepResults.set(item.id, {
          ok, codes, rendered: res.rendered, route: res.route,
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

  // (c) sinh thử 4 chương hư cấu, prompt thượng nguồn mới
  const chart = fictitiousChart();
  const trials: Array<Record<string, unknown>> = [];
  for (const sid of TRIAL_SECTIONS) {
    const built = buildStrictDossierSectionPrompt(chart, sid as never);
    const gen = await callModel(built.prompt, 'generation', built.systemInstruction);
    const bandKey = SECTION_MAP.find(([, id]) => id === sid)![3];
    const label = SECTION_MAP.find(([, id]) => id === sid)![2];
    const beforeCl08 = lintClarity(gen.text, { sectionId: sid }).violations.filter((v) => v.rule === 'CL-08').length;
    const r = await replaySection('trial:' + sid, sid, label, bandKey, gen.text, []);
    const afterCl08 = r.after.filter((x) => x === 'CL-08').length;
    trials.push({
      sectionId: sid, modelUsed: gen.modelUsed, generatedSha256: sha(gen.text),
      generatedText: gen.text, beforeCl08, afterCl08,
      before: r.before, after: r.after, applied: r.appliedIds.length,
      inserted: r.inserted, rejections: r.rejections,
      newViolations: r.newViolations, bankInsertions: r.bankInsertions,
      finalText: r.finalText,
    });
    console.log(`run${runNo} trial ${sid}: cl08 ${beforeCl08}->${afterCl08} inserted=${r.inserted.length} new=${r.newViolations.length}`);
  }

  const cleanBroken = replay.reduce((a, r) => a + r.cleanBroken, 0);
  const newViolations = [
    ...replay.flatMap((r) => r.newViolations),
    ...trials.flatMap((t) => t.newViolations as string[]),
  ];
  const verdict = {
    replayItemRate: items.length ? replayItemPass / items.length : 0,
    replayCl08Rate: cl08Pure.length ? replayCl08Pass / cl08Pure.length : 0,
    indepItemRate: items.length ? indepPass / items.length : 0,
    indepCl08Rate: cl08Pure.length ? indepCl08Pass / cl08Pure.length : 0,
    cleanBroken,
    newViolationCount: newViolations.length,
    trialCl08After: trials.map((t) => t.afterCl08),
  };
  const pass =
    verdict.replayCl08Rate === 1 &&
    verdict.indepCl08Rate === 1 &&
    verdict.replayItemRate >= 0.9 &&
    verdict.indepItemRate >= 0.9 &&
    cleanBroken === 0 &&
    newViolations.length === 0 &&
    trials.every((t) => t.afterCl08 === 0 && (t.bankInsertions as number) <= 3);
  const out = {
    at: new Date().toISOString(), run: runNo, pass, verdict,
    counts: manifest.counts,
    modelCalls: modelCallLog,
    replay: replay.map((r) => ({ ...r })),
    indep: items.map((i) => ({ id: i.id, rules: i.rules, route: i.route, ...indepResults.get(i.id) })),
    trials,
    insertedAudit: [
      ...replay.flatMap((r) => r.inserted),
      ...trials.flatMap((t) => t.inserted as unknown[]),
    ],
  };
  fs.writeFileSync(`${OUT_DIR}/layer2-run${runNo}.json`, JSON.stringify(out, null, 2));
  console.log(`run${runNo} LAYER2 ${pass ? 'PASS' : 'FAIL'} verdict=${JSON.stringify(verdict)}`);
  if (!pass) process.exit(1);
}

async function main(): Promise<void> {
  const arg = process.argv[2];
  if (arg === '--extract') { doExtract(); return; }
  if (arg === '--run' && (process.argv[3] === '1' || process.argv[3] === '2')) {
    await doRun(process.argv[3]);
    return;
  }
  throw new Error('usage: --extract | --run 1|2');
}

main().catch((err) => {
  console.error('CL08B LAYER2 FAIL', String((err as Error)?.message ?? err).slice(0, 500));
  process.exit(1);
});
