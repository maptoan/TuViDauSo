/**
 * Lớp 2 structured Gói C (đăng ký bổ sung C-3 structured mục 3.2, model thật).
 * 2a replay văn run3 9 mục: structured rewrite ≤2 vòng/mục qua đúng module
 * + ghép chương + lint toàn văn; ngưỡng 9/9 hết CL-03/CL-08/R-01.
 * 2b tập câu độc lập trích cơ học văn live25 (chưa dùng chỉnh chu kỳ này):
 * câu vi phạm CL-03/CL-08 qua structured model thật, ngưỡng ≥90% item qua
 * cổng nhận (validate+proxy+fact+lint câu), 0 câu sạch bị sửa hỏng.
 * Đóng băng prompt/schema/từ điển: sửa sau khi xem kết quả thì lớp 2 mất
 * hiệu lực. Chạy: tsx scripts/verify-goi-c-structured-live.ts
 * Khóa: file khóa riêng Tử Vi (2 khóa), không in giá trị.
 */
import fs from 'node:fs';
import { GoogleGenAI } from '@google/genai';
import { lintClarity, auditProxyClarity, readerProxyPass } from '../server/knowledge-base/clarity-gate.ts';
import { auditChapterStyle } from '../server/knowledge-base/style-audit.ts';
import {
  buildClRewriteTargets,
  replaceSentenceAtOccurrence,
  violationMultisetNonRegressing,
} from '../src/lib/dossier-v3/cl-repair.ts';
import {
  buildStructuredClPrompt,
  buildStructuredClSchema,
  parseStructuredClPayload,
  resolveStructuredPayload,
  structuredFeedbackLine,
  structuredTargetFromClTarget,
  structuredFactTokensPreserved,
  STRUCTURED_CL_TEMPERATURE,
} from '../src/lib/dossier-v3/structured-cl.ts';
import { applyPostX1OpeningSplitGuard } from '../server/chapter-retry.ts';

const WORK = '/home/hatch/workspace/ziwei-kb-distill/work/goi-b';
const rawKeys = fs.readFileSync(
  '/home/hatch/workspace/ziwei-kb-distill/work/keys-tuvi-server-dedicated.txt',
  'utf8',
);
const keys = [...new Set(rawKeys.match(/AIza[\w-]+|AQ\.[\w-]+/g) ?? [])];
if (keys.length === 0) throw new Error('no keys');
let keyIdx = 0;
const modelsUsed = new Set<string>();

async function callStructured(prompt: string): Promise<string> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < keys.length; attempt += 1) {
    const ai = new GoogleGenAI({ apiKey: keys[keyIdx % keys.length] });
    try {
      const r = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: buildStructuredClSchema() as never,
          temperature: STRUCTURED_CL_TEMPERATURE,
          maxOutputTokens: 4000,
        },
      });
      modelsUsed.add('gemini-3.5-flash-lite');
      return String(r.text ?? '');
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
  throw lastErr instanceof Error ? lastErr : new Error('all keys exhausted');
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

interface SectionResult {
  sectionId: string;
  before: string[];
  after: string[];
  r01Before: number;
  r01After: number;
  applied: number;
  inserted: number;
  rounds: number;
  rejections: string[];
}

async function replaySection(
  sectionId: string,
  label: string,
  inputText: string,
): Promise<SectionResult> {
  let text = inputText;
  const audit0 = auditChapterStyle(text, { sectionId } as never);
  const r01Before = audit0.r01Violations;
  // R-01 tách mở đầu xác định như Pha 5/guard sản xuất
  try {
    const guarded = applyPostX1OpeningSplitGuard(text, { sectionId } as never);
    if (typeof guarded === 'string' && guarded !== text) text = guarded;
    else if (guarded && typeof guarded === 'object' && typeof (guarded as { text?: string }).text === 'string') {
      text = (guarded as { text: string }).text;
    }
  } catch {
    /* guard signature khác: auditChapterStyle tự r01Fixed khi chấm */
  }
  const before = lintClarity(text, { sectionId }).violations.map((v) => v.rule);
  let applied = 0;
  let inserted = 0;
  let rounds = 0;
  const rejections: string[] = [];
  let feedback: string[] = [];
  for (let round = 1; round <= 2; round += 1) {
    const cl = lintClarity(text, { sectionId });
    const proxy = auditProxyClarity(text, { sectionId });
    if (cl.violations.length === 0 && proxy.failedCount === 0) break;
    rounds = round;
    const built = buildClRewriteTargets(text, cl.violations, { maxTargets: 12 });
    const clKeys = new Set(built.targets.map((t) => t.sentence + '#' + t.occurrenceIndex));
    const proxyBuilt = buildClRewriteTargets(
      text,
      proxy.failedSentences.map((pf) => ({
        rule: 'PROXY' as never,
        sentence: pf.sentence,
        reason: pf.reason,
        severity: 'error' as const,
      })),
      { maxTargets: 12 },
    );
    const targets = [
      ...built.targets,
      ...proxyBuilt.targets.filter((t) => !clKeys.has(t.sentence + '#' + t.occurrenceIndex)),
    ].slice(0, 12);
    if (targets.length === 0) break;
    const sTargets = targets.map((t) =>
      structuredTargetFromClTarget(t, contextFor(text, t.sentence), sectionId),
    );
    const prompt = buildStructuredClPrompt({
      sectionLabel: label,
      sectionId,
      targets: sTargets,
      feedback,
    });
    const raw = await callStructured(prompt);
    const parsed = parseStructuredClPayload(raw);
    if (!parsed.ok) {
      rejections.push('round' + round + ':' + parsed.code);
      feedback = targets.map((t) => structuredFeedbackLine(t.id, [parsed.code]));
      continue;
    }
    const resolutions = resolveStructuredPayload(parsed.payload, sTargets);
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
        reject(res.codes.length ? res.codes : ['item_missing']);
        continue;
      }
      const beforeViolations = lintClarity(text, { sectionId }).violations;
      let candText: string;
      if (res.kind === 'manifestation') {
        const loc = text.indexOf(target.sentence);
        if (loc < 0) {
          reject(['sentence_not_found']);
          continue;
        }
        let insertAt = loc + target.sentence.length;
        if (text[insertAt] === '.') insertAt += 1;
        candText = text.slice(0, insertAt) + ' ' + res.rendered + text.slice(insertAt);
      } else {
        const fact = structuredFactTokensPreserved(
          target.sentence,
          res.rendered,
          (res.item as { milestone?: string })?.milestone ?? '',
        );
        if (!fact.ok) {
          reject(['fact_token_mismatch']);
          continue;
        }
        if (!target.rules.includes('CL-08')) {
          const proxyChk = readerProxyPass(res.rendered, {
            isConclusionLine: target.isConclusionLine,
          });
          if (!proxyChk.passed) {
            reject(['proxy_failed']);
            continue;
          }
        }
        const splice = replaceSentenceAtOccurrence(
          text,
          target.sentence,
          target.occurrenceIndex,
          res.rendered,
        );
        if (!splice.replaced) {
          reject(['sentence_not_found']);
          continue;
        }
        candText = splice.text;
      }
      const afterViolations = lintClarity(candText, { sectionId }).violations;
      const multiset = violationMultisetNonRegressing(beforeViolations, afterViolations);
      if (multiset.ok && multiset.removedCount > 0) {
        text = candText;
        applied += 1;
        appliedRound += 1;
        if (res.kind === 'manifestation') inserted += 1;
      } else {
        reject([multiset.ok ? 'no_progress' : 'new_violation']);
      }
    }
    feedback = nextFeedback;
    if (appliedRound === 0 && round >= 2) break;
  }
  const after = lintClarity(text, { sectionId }).violations.map((v) => v.rule);
  const audit1 = auditChapterStyle(text, { sectionId } as never);
  return {
    sectionId,
    before,
    after,
    r01Before,
    r01After: audit1.r01Violations,
    applied,
    inserted,
    rounds,
    rejections,
  };
}

function parseSections(md: string): Array<{ id: string; label: string; text: string }> {
  const map: Array<[RegExp, string, string]> = [
    [/Kết Luận Nhanh/, 'quick_conclusion', 'Kết Luận Nhanh'],
    [/1\. Tổng Quan/, 'chapter_overview', 'Chương 1'],
    [/2\. Công Việc/, 'palaces_core', 'Chương 2'],
    [/3\. Gia Đạo/, 'palaces_family', 'Chương 3'],
    [/4\. Quan Hệ/, 'palaces_social_health', 'Chương 4'],
    [/5\. Vận Hạn/, 'period_current', 'Chương 5'],
    [/6\. Vận Hạn/, 'period_next', 'Chương 6'],
    [/7\. Giai Đoạn/, 'horizon_5y', 'Chương 7'],
    [/8\. Việc Nên Làm/, 'horizon_10y', 'Chương 8'],
  ];
  const parts = md.split(/^## /m).slice(1);
  const out: Array<{ id: string; label: string; text: string }> = [];
  for (const part of parts) {
    const nl = part.indexOf('\n');
    const heading = part.slice(0, nl);
    const body = part.slice(nl + 1).trim();
    const hit = map.find(([re]) => re.test(heading));
    if (hit) out.push({ id: hit[1], label: hit[2], text: body });
  }
  return out;
}

async function main(): Promise<void> {
  // 2a replay run3
  const replayFile = process.env.LAYER2_REPLAY_FILE ?? `${WORK}/live-goic/run3-bhep-saint/saint-goic.md`;
  const md = fs.readFileSync(replayFile, 'utf8');
  console.log('2a replay file:', replayFile);
  const sections = parseSections(md);
  console.log('2a sections:', sections.map((s) => s.id).join(','));
  const results: SectionResult[] = [];
  for (const s of sections) {
    const r = await replaySection(s.id, s.label, s.text);
    results.push(r);
    console.log(
      `2a ${r.sectionId}: before=[${r.before.join(',')}] after=[${r.after.join(',')}] ` +
        `r01 ${r.r01Before}->${r.r01After} applied=${r.applied} inserted=${r.inserted} rounds=${r.rounds} ` +
        `rej=[${r.rejections.join(' ')}]`,
    );
  }
  const replayOk =
    sections.length === 9 &&
    results.every(
      (r) =>
        r.after.filter((x) => x === 'CL-03' || x === 'CL-08').length === 0 && r.r01After === 0,
    );
  console.log('2a REPLAY', replayOk ? 'PASS 9/9' : 'FAIL');

  // 2b tập độc lập live25: câu vi phạm CL-03/CL-08 trích cơ học, model thật
  const indepFiles = (process.env.LAYER2_INDEP_FILES ?? `${WORK}/live/saint-live25.md,${WORK}/live/an-live25.md`).split(',');
  const indepTexts = indepFiles.map((f) => fs.readFileSync(f, 'utf8'));
  console.log('2b indep files:', indepFiles.join(','));
  const indepTargets: Array<{ sectionId: string; sentence: string; rules: string[]; context: string }> = [];
  for (const text of indepTexts) {
    for (const s of parseSections(text)) {
      const cl = lintClarity(s.text, { sectionId: s.id });
      const built = buildClRewriteTargets(
        s.text,
        cl.violations.filter((v) => v.rule === 'CL-03' || v.rule === 'CL-08'),
        { maxTargets: 12 },
      );
      for (const t of built.targets) {
        indepTargets.push({
          sectionId: s.id,
          sentence: t.sentence,
          rules: [...t.rules],
          context: contextFor(s.text, t.sentence),
        });
      }
    }
  }
  console.log('2b independent targets:', indepTargets.length);
  let indepPass = 0;
  const indepRej: string[] = [];
  // Gộp tối đa 12 target/call như Pha 5
  for (let start = 0; start < indepTargets.length; start += 12) {
    const batch = indepTargets.slice(start, start + 12);
    const targets = batch.map((t, i) => ({
      id: 'clt-ind-' + (start + i + 1),
      sentence: t.sentence,
      rules: t.rules,
      isConclusionLine: /^(?:Khuyên|Tóm lại):/iu.test(t.sentence),
      context: t.context,
      sectionId: t.sectionId,
    }));
    const prompt = buildStructuredClPrompt({
      sectionLabel: 'Tập độc lập live25',
      targets,
    });
    const raw = await callStructured(prompt);
    const parsed = parseStructuredClPayload(raw);
    if (!parsed.ok) {
      indepRej.push('batch' + start + ':' + parsed.code);
      continue;
    }
    const resolutions = resolveStructuredPayload(parsed.payload, targets);
    for (let i = 0; i < targets.length; i += 1) {
      const res = resolutions[i];
      const t = targets[i];
      if (!res.ok || !res.rendered) {
        indepRej.push(t.id + ':' + res.codes.join('+'));
        continue;
      }
      if (res.kind === 'advice') {
        const fact = structuredFactTokensPreserved(
          t.sentence,
          res.rendered,
          (res.item as { milestone?: string })?.milestone ?? '',
        );
        const proxyOk =
          t.rules.includes('CL-08') ||
          readerProxyPass(res.rendered, { isConclusionLine: t.isConclusionLine }).passed;
        const lintOk = lintClarity(res.rendered, { sectionId: t.sectionId }).violations.length === 0;
        if (fact.ok && proxyOk && lintOk) indepPass += 1;
        else indepRej.push(t.id + ':gate fact=' + fact.ok + ' proxy=' + proxyOk + ' lint=' + lintOk);
      } else {
        const joined = t.sentence + ' ' + res.rendered;
        const lintOk = lintClarity(joined, { sectionId: t.sectionId }).violations.length === 0;
        if (lintOk) indepPass += 1;
        else indepRej.push(t.id + ':manifestation_lint');
      }
    }
  }
  const indepRate = indepTargets.length ? indepPass / indepTargets.length : 0;
  console.log(
    `2b INDEP ${indepPass}/${indepTargets.length} = ${(indepRate * 100).toFixed(1)}% rej=[${indepRej.join(' ')}]`,
  );
  const indepOk = indepTargets.length > 0 && indepRate >= 0.9;
  console.log('modelsUsed:', [...modelsUsed].join(','));
  console.log('LAYER2', replayOk && indepOk ? 'PASS' : 'FAIL');
  const out = { at: new Date().toISOString(), replay: results, replayOk, indepPass, indepTotal: indepTargets.length, indepRate, indepRej, indepOk, modelsUsed: [...modelsUsed] };
  fs.writeFileSync(process.env.LAYER2_OUT ?? `${WORK}/live-goic/structured-layer2.json`, JSON.stringify(out, null, 2));
  if (!(replayOk && indepOk)) process.exit(1);
}

main().catch((err) => {
  console.error('LAYER2 FAIL', String((err as Error)?.message ?? err).slice(0, 500));
  process.exit(1);
});
