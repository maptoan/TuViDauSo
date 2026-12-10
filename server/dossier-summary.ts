import type { ZiweiChart } from '../src/lib/ziwei/types.ts';
import { formatChartSummaryVi } from '../src/lib/ziwei/vi-i18n.ts';
import {
  CHECKLIST_SOURCE_CHAPTER_IDS,
  QC_SOURCE_CHAPTER_IDS,
  type SummaryAuditResult,
} from '../src/lib/dossier-v3/migration.ts';
import {
  MAX_STAR_PALACE_WORD_RATIO,
  STAR_PALACE_TOKENS_VI,
  countWords,
} from '../src/lib/dossier-v3/measure-spec.ts';
import { DOSSIER_V3_WORD_BANDS } from '../src/lib/dossier-v3/word-bands.ts';
import { CAN_CU_MAX_WORDS, CAN_CU_PREFIX, CAN_CU_SYNTAX_SPEC } from '../src/lib/dossier-v3/can-cu-syntax.ts';
import { BRIGHTNESS_4_LEVELS } from '../src/lib/dossier-v3/brightness-map.ts';
import { CL00_REPLACEMENTS } from '../src/lib/dossier-v3/cl-dictionaries.ts';
import { applyCl00Normalize, lintClarity } from './knowledge-base/clarity-gate.ts';
import {
  auditChapterStyle,
  extractKyLinesS3,
  extractKySentencesForLabelAudit,
  measureCh8ChecklistViolations,
} from './knowledge-base/style-audit.ts';
import { repairClarityDeterministicFallback } from '../src/lib/dossier-v3/cl-repair.ts';

export type DossierSummaryKind = 'qc' | 'checklist';

export interface DossierSummaryChapterInput {
  id: string;
  text: string;
}

export interface DossierSummaryRequestBody {
  chart?: ZiweiChart;
  chapters?: unknown;
  kind?: unknown;
}

export type DossierSummaryValidationResult =
  | {
      ok: true;
      chart: ZiweiChart;
      kind: DossierSummaryKind;
      chapters: DossierSummaryChapterInput[];
    }
  | {
      ok: false;
      status: 400;
      error: 'INVALID_INPUT' | 'MISSING_SOURCE_CHAPTERS';
      message: string;
      missingChapterIds?: string[];
    };

export function validateDossierSummaryInput(
  body: DossierSummaryRequestBody | undefined,
): DossierSummaryValidationResult {
  if (
    !body ||
    !body.chart ||
    !Array.isArray(body.chart.palaces) ||
    body.chart.palaces.length !== 12 ||
    !body.chart.lunarInfo
  ) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_INPUT',
      message: 'Thiếu dữ liệu lá số Tử Vi 12 cung hợp lệ.',
    };
  }

  if (body.kind !== 'qc' && body.kind !== 'checklist') {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_INPUT',
      message: 'Trường kind phải là "qc" hoặc "checklist".',
    };
  }

  const kind: DossierSummaryKind = body.kind;
  const requiredIds: readonly string[] =
    kind === 'qc' ? QC_SOURCE_CHAPTER_IDS : CHECKLIST_SOURCE_CHAPTER_IDS;

  const chapterMap = new Map<string, string>();
  if (Array.isArray(body.chapters)) {
    for (const item of body.chapters) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as { id?: unknown }).id === 'string' &&
        typeof (item as { text?: unknown }).text === 'string'
      ) {
        const id = (item as { id: string }).id.trim();
        const text = (item as { text: string }).text.trim();
        if (id && text) {
          chapterMap.set(id, text);
        }
      }
    }
  }

  const missingChapterIds = requiredIds.filter((id) => !chapterMap.has(id));
  if (missingChapterIds.length > 0) {
    return {
      ok: false,
      status: 400,
      error: 'MISSING_SOURCE_CHAPTERS',
      message:
        'Thiếu chương nguồn bắt buộc cho ' +
        (kind === 'qc' ? 'Kết Luận Nhanh' : 'Checklist hành động') +
        ': ' +
        missingChapterIds.join(', '),
      missingChapterIds,
    };
  }

  const chapters: DossierSummaryChapterInput[] = requiredIds.map((id) => ({
    id,
    text: chapterMap.get(id) ?? '',
  }));

  return {
    ok: true,
    chart: body.chart,
    kind,
    chapters,
  };
}

function buildSummaryClGuidance(): string {
  const lines = CL00_REPLACEMENTS.map(
    (entry) =>
      '   - [' +
      entry.id +
      '] CẤM "' +
      entry.forbidden +
      '" -> thay bằng "' +
      entry.replacement +
      '"',
  );
  return [
    'QUY TẮC RÕ NGHĨA & CỤM CẤM (CL-00):',
    ...lines,
    '   - Mỗi câu tư vấn phải có động từ hành vi + tân ngữ cụ thể (không viết lời khuyên chung chung).',
    '   - Câu chứa cặp đối lập phải nêu tiêu chí phân tách rõ ràng (hạn chót, con số, người liên quan).',
    '   - Câu khuyên tối đa 35 từ; mỗi vế của dòng "Khuyên:" ngăn bởi dấu chấm phẩy tối đa 20 từ.',
    '   - Số lượng và thời lượng viết dạng chữ số (ví dụ: 30 phút, 10 triệu đồng, 6 tháng).',
    '   - Cấm mở đầu câu văn xuôi bằng "Điểm cần lưu ý là": viết thẳng cảnh báo kèm đối tượng và mốc cụ thể, hoặc chuyển thành câu hành động.',
    '   - Lời khuyên văn bản/hợp tác phải nêu ít nhất 2 mục phải ghi (số tiền, hạn, điều kiện rút lui, người ký).',
  ].join("\n");
}

export function buildDossierSummaryPrompt(params: {
  chart: ZiweiChart;
  chapters: DossierSummaryChapterInput[];
  kind: DossierSummaryKind;
}): { systemInstruction: string; prompt: string; minWords: number; maxWords: number } {
  const chartSummary = formatChartSummaryVi(params.chart);
  const clGuidance = buildSummaryClGuidance();
  const canCuWordLimit = params.kind === "qc" ? 12 : CAN_CU_MAX_WORDS;
  const canCuRule =
    "Dòng \"" +
    CAN_CU_PREFIX +
    "\" (nếu viện dẫn sao/cung): tối đa " +
    canCuWordLimit +
    " từ, chỉ liệt kê sao/cung thật sự được trích trong mục đó kèm độ sáng 4 mức (" +
    BRIGHTNESS_4_LEVELS.join(" / ") +
    ") và Hóa bản mệnh nếu có; bỏ sao phụ không được trích, giữ ít nhất 1 sao/cung thật và đủ dữ kiện cứng bắt buộc.";

  const band =
    params.kind === 'qc'
      ? DOSSIER_V3_WORD_BANDS.quick_conclusion
      : DOSSIER_V3_WORD_BANDS.chapter_8;

  const roleText =
    params.kind === 'qc'
      ? 'Bạn đang tổng hợp Kết Luận Nhanh (QC) tầng 1 cho Hồ Sơ Toàn Diện Tử Vi Thiên Kỷ v3.'
      : 'Bạn đang tổng hợp Chương 8 — Checklist Hành Động thực tế từ Chương 1–7 cho Hồ Sơ Toàn Diện Tử Vi Thiên Kỷ v3.';

  const modeRules =
    params.kind === 'qc'
      ? [
          "1. ĐỘ DÀI MỤC TIÊU: " + band.min + "–" + band.max + " từ (trần 450 từ ròng là CỨNG, trọng tâm " + band.mid + " từ). Văn xuôi mỗi mục tối đa 120 từ; Căn cứ mỗi mục tối đa 12 từ.",
          "2. KHÔNG KHẲNG ĐỊNH KỸ THUẬT MỚI: Chỉ tổng hợp, cô đọng lại các kết luận, sao, cung, Tứ Hóa và nhận định ĐÃ CÓ trong 8 chương nguồn bên dưới. CẤM tự suy diễn thêm sao, cung hoặc luận điểm kỹ thuật mới chưa xuất hiện ở chương nguồn.",
          "3. TRÍCH DẪN KẾ THỪA: Nếu giữ lại luận điểm có mã nguồn [Nguồn: ...] hoặc [KB:...] từ chương nguồn thì kế thừa đúng mã đó, tuyệt đối không bịa mã mới.",
          "4. KỲ MỨC 0: KHÔNG viết dòng Kỳ Đại Hạn, nhãn [Tứ Hóa Đại Hạn Kỳ...] hay nhãn Kỳ/Đại Hạn dạng \"Kỳ ...\" trong Kết Luận Nhanh (nêu năm và tuổi cụ thể thay cho nhãn kỳ).",
          "5. CẤU TRÚC & TỈ LỆ SAO/CUNG: Trình bày theo các đề mục đánh số \"N. <Trọng tâm>: ...\", tên sao/cung trong văn xuôi chỉ nêu ở câu đầu của mỗi mục và tối đa 1 câu ngắn, các câu sau dùng ngôn ngữ đời sống (công việc, tiền, sức khỏe, gia đình), kết mỗi mục bằng \"Tóm lại:\" hoặc \"Khuyên:\" (<= 40 từ). " + canCuRule,
          "6. ĐỊNH DẠNG CĂN CỨ: Dòng Căn cứ viết trọn trên một dòng bắt đầu bằng \"Căn cứ:\", không xuống dòng giữa chừng.",
        ].join("\n")
      : [
          '1. ĐỘ DÀI MỤC TIÊU: ' + band.min + '–' + band.max + ' từ (trọng tâm ' + band.mid + ' từ).',
          '2. MỖI MỤC MỘT HÀNH ĐỘNG CỤ THỂ: Tổng hợp từ Chương 1–7 thành các mục đánh số "N. <Nhóm việc>: ...". Mỗi mục phải có động từ hành vi + tân ngữ cụ thể (việc nên làm, ngưỡng thời gian hoặc dấu hiệu kiểm chứng), không viết lời khuyên mơ hồ.',
          '3. KHÔNG KHẲNG ĐỊNH KỸ THUẬT MỚI: Mọi sao/cung/Tứ Hóa nhắc tới phải có trong Chương 1–7 nguồn.',
          '4. KẾT MỤC: Kết mỗi mục bằng dòng "Khuyên:" hoặc "Tóm lại:" (<= 40 từ) và dòng "' + CAN_CU_PREFIX + '" khi viện dẫn sao/cung. ' + canCuRule,
        ].join("\n");

  const systemInstruction = [
    'Bạn là chuyên gia Tử Vi Đẩu Số hệ thống Thiên Kỷ (Nghê Hải Hạ).',
    roleText,
    'NGUYÊN TẮC BẮT BUỘC:',
    modeRules,
    clGuidance,
    'Chỉ xuất văn bản tiếng Việt chuẩn mực, không chữ Hán, không mở đầu rào đón.',
  ].join("\n\n");

  const chaptersBlock = params.chapters
    .map((c) => "=== CHƯƠNG NGUỒN: " + c.id + " ===\n" + c.text)
    .join("\n\n");

  const prompt = [
    '=== TÓM TẮT LÁ SỐ XÁC ĐỊNH ===',
    chartSummary,
    '=== NỘI DUNG CÁC CHƯƠNG NGUỒN ===',
    chaptersBlock,
    '=== YÊU CẦU XUẤT BẢN ===',
    params.kind === 'qc'
      ? 'Hãy viết Kết Luận Nhanh (' + band.min + '–' + band.max + ' từ) tổng hợp trung thực từ 8 chương nguồn trên.'
      : 'Hãy viết Checklist Hành Động (' + band.min + '–' + band.max + ' từ) tổng hợp trung thực từ Chương 1–7 trên.',
  ].join("\n\n");

  return {
    systemInstruction,
    prompt,
    minWords: band.min,
    maxWords: band.max,
  };
}

const SI_HUA_TOKENS_VI: readonly string[] = [
  'Hóa Lộc',
  'Hóa Quyền',
  'Hóa Khoa',
  'Hóa Kỵ',
];

function escapeRegexLiteral(s: string): string {
  const specials = new Set(['.', '*', '+', '?', '^', '(', ')', '{', '}', '|', '[', ']', '\\']);
  let out = '';
  for (const ch of s) {
    out += specials.has(ch) ? '\\' + ch : ch;
  }
  return out;
}

function buildTokenRegex(tokens: readonly string[]): RegExp {
  const escaped = tokens.map((t) => escapeRegexLiteral(t.normalize('NFC')));
  return new RegExp('(?<!\\p{L})(?:' + escaped.join('|') + ')(?!\\p{L})', 'giu');
}

export function auditDossierSummaryText(
  text: string,
  chapters: ReadonlyArray<{ id: string; text: string }>,
  kind: DossierSummaryKind,
): SummaryAuditResult {
  const normalizedText = text.normalize('NFC').trim();
  const wordCount = auditChapterStyle(normalizedText, {
    sectionId: kind === 'qc' ? 'quick_conclusion' : 'horizon_10y',
  }).wordCount;

  const clarity = lintClarity(normalizedText, {
    sectionId: kind === 'qc' ? 'quick_conclusion' : 'horizon_10y',
  });

  const starPalaceRe = buildTokenRegex(STAR_PALACE_TOKENS_VI);
  const starPalaceMatches = normalizedText.match(starPalaceRe) ?? [];
  const starPalaceRatio = Number(
    (starPalaceMatches.length / Math.max(1, wordCount)).toFixed(4),
  );

  const sourceConcat = chapters
    .map((c) => c.text.normalize('NFC'))
    .join("\n")
    .toLowerCase();

  const factTokens = [...STAR_PALACE_TOKENS_VI, ...SI_HUA_TOKENS_VI];
  const factRe = buildTokenRegex(factTokens);
  const foundTokens = normalizedText.match(factRe) ?? [];
  const seenLower = new Set<string>();
  const unmatchedSourceTokens: string[] = [];

  for (const tok of foundTokens) {
    const lower = tok.normalize('NFC').toLowerCase();
    if (seenLower.has(lower)) continue;
    seenLower.add(lower);
    const singleRe = buildTokenRegex([tok]);
    if (!singleRe.test(sourceConcat)) {
      unmatchedSourceTokens.push(tok);
    }
  }

  let kyViolations = 0;
  if (kind === 'qc') {
    const kySet = new Set<string>([
      ...extractKyLinesS3(normalizedText),
      ...extractKySentencesForLabelAudit(normalizedText),
    ]);
    kyViolations = kySet.size;
  }

  const checklistViolations =
    kind === 'checklist' ? measureCh8ChecklistViolations(normalizedText).length : 0;

  const band =
    kind === 'qc'
      ? DOSSIER_V3_WORD_BANDS.quick_conclusion
      : DOSSIER_V3_WORD_BANDS.chapter_8;

  const passed =
    wordCount >= band.min &&
    wordCount <= band.max &&
    clarity.violations.length === 0 &&
    starPalaceRatio <= MAX_STAR_PALACE_WORD_RATIO &&
    unmatchedSourceTokens.length === 0 &&
    (kind === 'qc' ? kyViolations === 0 : checklistViolations === 0);

  return {
    passed,
    kind,
    wordCount,
    starPalaceRatio,
    clarityIssueCount: clarity.violations.length,
    clarityIssues: clarity.violations.map((v) => ({
      ruleId: v.rule,
      message: v.reason,
    })),
    unmatchedSourceTokens,
    kyViolations,
    checklistViolations,
  };
}

function distanceToSummaryBand(wordCount: number, min: number, max: number): number {
  if (wordCount < min) return min - wordCount;
  if (wordCount > max) return wordCount - max;
  return 0;
}

function countNumberedChecklistItems(text: string): number {
  const matches = text.match(/^\s*\d+\.\s+/gm);
  return matches ? matches.length : 0;
}

export async function convergeDossierSummaryBand(params: {
  initialText: string;
  chapters: ReadonlyArray<{ id: string; text: string }>;
  kind: DossierSummaryKind;
  systemInstruction: string;
  normalizeBody: (raw: string) => string;
  generateRewrite: (prompt: string, systemInstruction: string) => Promise<string | null>;
}): Promise<{ text: string; audit: SummaryAuditResult }> {
  const band =
    params.kind === 'qc'
      ? DOSSIER_V3_WORD_BANDS.quick_conclusion
      : DOSSIER_V3_WORD_BANDS.chapter_8;
  let currentText = applyCl00Normalize(params.normalizeBody(params.initialText)).text;
  let currentAudit = auditDossierSummaryText(currentText, params.chapters, params.kind);

  // Vòng sửa QC: khi kyViolations > 0, viết lại câu chứa nhãn Kỳ thành mốc năm/tuổi cụ thể
  for (let kyRound = 1; kyRound <= 2 && params.kind === "qc" && currentAudit.kyViolations > 0; kyRound += 1) {
    const kySet = Array.from(
      new Set<string>(
        [
          ...extractKyLinesS3(currentText),
          ...extractKySentencesForLabelAudit(currentText),
        ]
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ).slice(0, 12);
    if (kySet.length === 0) break;

    const kyPrompt = [
      "[SỬA NHÃN KỲ Ở KẾT LUẬN NHANH (QC) — BẮT BUỘC]:",
      "Kết Luận Nhanh (QC) không được dùng nhãn Kỳ/Đại Hạn dạng \"Kỳ ...\" hay \"[Tứ Hóa Đại Hạn Kỳ...]\".",
      "Hãy viết lại CHỈ các câu dưới đây thành mốc năm và tuổi cụ thể (ví dụ \"Giai đoạn 2026–2035 (49–58 tuổi)...\") mà không chứa nhãn \"Kỳ ...\" hay dòng Kỳ Đại Hạn:",
      "- Giữ nguyên ý nghĩa đời sống, tên sao/cung, độ sáng, Tứ Hóa và thẻ [Nguồn: ...] / [KB:...].",
      "- Trả về đúng thứ tự theo định dạng [1] ..., [2] ...:",
      "",
      ...kySet.map((s, idx) => "[" + (idx + 1) + "] " + s),
    ].join("\n");

    const rawKyRewrite = await params.generateRewrite(kyPrompt, params.systemInstruction);
    if (!rawKyRewrite || !rawKyRewrite.trim()) continue;

    const cleanedKy = rawKyRewrite.replace(/^```[a-zA-Z]*\s*|```$/g, "").trim();
    const kyLineItems = new Map<number, string>();
    const kyItemRe = /^\[(\d+)\]\s*(.+)$/gm;
    let kyMatch: RegExpExecArray | null;
    while ((kyMatch = kyItemRe.exec(cleanedKy)) !== null) {
      const idxNum = Number(kyMatch[1]);
      const body = kyMatch[2].trim();
      if (idxNum >= 1 && idxNum <= kySet.length && body) {
        kyLineItems.set(idxNum, body);
      }
    }
    if (kyLineItems.size === 0) continue;

    let candidateRaw = currentText;
    let replacedAny = false;
    for (let i = 0; i < kySet.length; i += 1) {
      const rep = kyLineItems.get(i + 1);
      if (!rep) continue;
      const orig = kySet[i];
      if (candidateRaw.includes(orig)) {
        candidateRaw = candidateRaw.replace(orig, rep);
        replacedAny = true;
      }
    }
    if (!replacedAny) continue;

    const candText = applyCl00Normalize(params.normalizeBody(candidateRaw)).text;
    const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
    if (
      candAudit.kyViolations < currentAudit.kyViolations &&
      candAudit.clarityIssueCount <= currentAudit.clarityIssueCount &&
      candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length
    ) {
      currentText = candText;
      currentAudit = candAudit;
    }
  }

  // Việc 5 (B6-fix3): Pha sửa CL theo câu (tối đa 2 vòng) trước hội tụ dải
  for (let clRound = 1; clRound <= 2 && currentAudit.clarityIssueCount > 0; clRound += 1) {
    const clRes = lintClarity(currentText, {
      sectionId: params.kind === 'qc' ? 'quick_conclusion' : 'horizon_10y',
    });
    const seenSents = new Set<string>();
    const targets: Array<{ sentence: string; rule: string; reason: string }> = [];
    for (const v of clRes.violations) {
      const sKey = v.sentence.trim();
      if (!sKey || seenSents.has(sKey)) continue;
      seenSents.add(sKey);
      targets.push({ sentence: sKey, rule: v.rule, reason: v.reason });
      if (targets.length >= 12) break;
    }
    if (targets.length === 0) break;

    const clPrompt = [
      '[SỬA CÂU RÕ NGHĨA (CL) — ' + (params.kind === 'qc' ? 'Kết Luận Nhanh (QC)' : 'Chương 8 (Checklist)') + ']:',
      'Hãy viết lại CHỈ các câu trượt cổng rõ nghĩa dưới đây theo đúng chuẩn:',
      '- Dùng động từ hành vi cụ thể kèm đối tượng đời sống, số/ngày hoặc mốc thời gian cụ thể.',
      '- Giữ nguyên 100% token dữ kiện: số, ngày, tên sao/cung, độ sáng, Tứ Hóa và thẻ [Nguồn: ...] / [KB:...].',
      '- Mỗi câu tư vấn <= 35 từ (mỗi vế dòng Khuyên <= 20 từ).',
      '- Cấm mở đầu câu văn xuôi bằng "Điểm cần lưu ý là": viết thẳng cảnh báo kèm đối tượng và mốc cụ thể, hoặc chuyển thành câu hành động.',
      '- Lời khuyên văn bản/hợp tác phải nêu ít nhất 2 mục phải ghi (số tiền, hạn, điều kiện rút lui, người ký).',
      '- Trả về đúng thứ tự theo định dạng [1] ..., [2] ...:',
      '',
      ...targets.map((t, idx) => '[' + (idx + 1) + '] (' + t.rule + ': ' + t.reason + ') ' + t.sentence),
    ].join('\n');

    const rawClRewrite = await params.generateRewrite(clPrompt, params.systemInstruction);
    if (!rawClRewrite || !rawClRewrite.trim()) continue;

    const cleanedCl = rawClRewrite.replace(/^```[a-zA-Z]*\s*|```$/g, '').trim();
    const lineItems = new Map<number, string>();
    const itemRe = /^\[(\d+)\]\s*(.+)$/gm;
    let match: RegExpExecArray | null;
    while ((match = itemRe.exec(cleanedCl)) !== null) {
      const idxNum = Number(match[1]);
      const body = match[2].trim();
      if (idxNum >= 1 && idxNum <= targets.length && body) {
        lineItems.set(idxNum, body);
      }
    }
    if (lineItems.size === 0) continue;

    let candidateRaw = currentText;
    let replacedAny = false;
    for (let i = 0; i < targets.length; i += 1) {
      const rep = lineItems.get(i + 1);
      if (!rep) continue;
      const orig = targets[i].sentence;
      if (candidateRaw.includes(orig)) {
        candidateRaw = candidateRaw.replace(orig, rep);
        replacedAny = true;
      }
    }
    if (!replacedAny) continue;

    const candText = applyCl00Normalize(params.normalizeBody(candidateRaw)).text;
    const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
    const checklistOk =
      params.kind !== 'checklist' ||
      (candAudit.checklistViolations <= currentAudit.checklistViolations &&
        countNumberedChecklistItems(candText) >= countNumberedChecklistItems(currentText));
    if (
      candAudit.clarityIssueCount < currentAudit.clarityIssueCount &&
      candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
      candAudit.kyViolations <= currentAudit.kyViolations &&
      checklistOk
    ) {
      currentText = candText;
      currentAudit = candAudit;
    }
  }

  if (currentAudit.clarityIssueCount > 0) {
    const clFallback = repairClarityDeterministicFallback(currentText, {
      sectionId: params.kind === 'qc' ? 'quick_conclusion' : 'horizon_10y',
    });
    if (clFallback.changed) {
      const fbText = applyCl00Normalize(params.normalizeBody(clFallback.text)).text;
      const fbAudit = auditDossierSummaryText(fbText, params.chapters, params.kind);
      if (
        fbAudit.clarityIssueCount < currentAudit.clarityIssueCount &&
        fbAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
        fbAudit.kyViolations <= currentAudit.kyViolations
      ) {
        currentText = fbText;
        currentAudit = fbAudit;
      }
    }
  }

  if (currentAudit.wordCount >= band.min && currentAudit.wordCount <= band.max) {
    return { text: currentText, audit: currentAudit };
  }

  const maxTries = 2;
  for (let i = 1; i <= maxTries; i += 1) {
    const currentDist = distanceToSummaryBand(currentAudit.wordCount, band.min, band.max);
    if (currentDist === 0) break;

    const isTooLong = currentAudit.wordCount > band.max;
    const label = params.kind === 'qc' ? 'Kết Luận Nhanh (QC)' : 'Chương 8 (Checklist Hành Động)';
    const rewritePrompt = isTooLong
      ? [
          '[HỘI TỤ DẢI TỪ — RÚT GỌN ' + label + ']:',
          'Văn bản hiện có ' + currentAudit.wordCount + ' từ, vượt trần ' + band.max + ' từ. Hãy rút gọn về trọng tâm ' + band.mid + ' từ (trong khung ' + band.min + '–' + band.max + ' từ).',
          'QUY TẮC BẮT BUỘC:',
          '- GIỮ NGUYÊN các dòng Căn cứ / Tóm lại / Khuyên, mọi thẻ [Nguồn: ...] / [KB:...], và không thêm sao/cung/Tứ Hóa mới.',
          params.kind === 'checklist'
            ? '- GIỮ ĐỦ tất cả các mục checklist đánh số "N. ..." hiện có, không làm mất mục nào.'
            : '- Giữ đủ các trọng tâm tổng hợp và không thêm dòng Kỳ Đại Hạn.',
          '- Cắt câu lặp ý và giải thích dài dòng; câu khuyên <= 35 từ (mỗi vế dòng Khuyên <= 20 từ); số lượng/thời lượng viết dạng chữ số.',
          '',
          '--- BẢN HIỆN TẠI ---',
          currentText,
        ].join('\n')
      : [
          '[HỘI TỤ DẢI TỪ — BỔ SUNG ' + label + ']:',
          'Văn bản hiện có ' + currentAudit.wordCount + ' từ, thấp hơn sàn ' + band.min + ' từ. Hãy bổ sung chi tiết đời sống cụ thể theo từng mục để đạt trọng tâm ' + band.mid + ' từ (trong khung ' + band.min + '–' + band.max + ' từ).',
          'QUY TẮC BẮT BUỘC:',
          '- Bổ sung hành vi thực tế, mốc thời gian và con số cụ thể viết dạng chữ số từ các chương nguồn.',
          '- GIỮ NGUYÊN các mục đánh số, các dòng Căn cứ / Tóm lại / Khuyên và không thêm sao/cung/Tứ Hóa ngoài chương nguồn.',
          '- Câu khuyên <= 35 từ (mỗi vế dòng Khuyên <= 20 từ).',
          '',
          '--- BẢN HIỆN TẠI ---',
          currentText,
        ].join('\n');

    const rawRewrite = await params.generateRewrite(rewritePrompt, params.systemInstruction);
    if (!rawRewrite || !rawRewrite.trim()) continue;

    const candText = applyCl00Normalize(params.normalizeBody(rawRewrite)).text;
    const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
    const nextDist = distanceToSummaryBand(candAudit.wordCount, band.min, band.max);

    const checklistPreserved =
      params.kind !== 'checklist' ||
      (candAudit.checklistViolations <= currentAudit.checklistViolations &&
        countNumberedChecklistItems(candText) >= countNumberedChecklistItems(currentText));

    if (
      nextDist < currentDist &&
      candAudit.clarityIssueCount <= currentAudit.clarityIssueCount &&
      candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
      candAudit.kyViolations <= currentAudit.kyViolations &&
      checklistPreserved
    ) {
      currentText = candText;
      currentAudit = candAudit;
    }
  }


  if (currentAudit.wordCount > band.max) {
    const starPalaceRe = buildTokenRegex(STAR_PALACE_TOKENS_VI);
    const rawLines = currentText.split(/\r?\n/);
    const lineSentences: Array<string[] | null> = [];
    const candidates: Array<{ lineIdx: number; sentIdx: number; words: number; priority: number }> = [];
    let skipCanCuTrim = false;

    for (let li = 0; li < rawLines.length; li += 1) {
      const trimmed = rawLines[li].trim();
      if (!trimmed) {
        skipCanCuTrim = false;
        lineSentences.push(null);
        continue;
      }
      if (skipCanCuTrim) {
        lineSentences.push(null);
        continue;
      }
      if (/^(?:Căn cứ|Căn cứ ngắn):\s*$/iu.test(trimmed)) {
        skipCanCuTrim = true;
        lineSentences.push(null);
        continue;
      }
      const isExcludedLine =
        /^#{1,6}\s/.test(trimmed) ||
        /^\d+\.\s*Cung\s+/iu.test(trimmed) ||
        (/^\d+\.\s+/.test(trimmed) && trimmed.split(/\s+/).length <= 10 && ![".", "!", "?", "…"].includes(trimmed.slice(-1))) ||
        /^\*\*[^*\n]+\*\*:?\s*$/u.test(trimmed) ||
        /^\|/.test(trimmed) ||
        /^(?:Căn cứ|Căn cứ ngắn|Tóm lại|Khuyên):/iu.test(trimmed) ;
      if (isExcludedLine) {
        lineSentences.push(null);
        continue;
      }
      const maskedTags: string[] = [];
      const safeLine = trimmed
        .replace(/\[(?:Nguồn|KB):[^\]]*\]/giu, (m) => {
          const idx = maskedTags.length;
          maskedTags.push(m);
          return "\uE002TRIMTAG_" + idx + "\uE003";
        })
        .replace(/(\d)\.(\d)/g, (_m, a, b) => "\uE004TRIMDEC_" + a + "_" + b + "\uE005");
      const sents = safeLine
        .split(/(?<=[.!?…])\s+/)
        .map((x) =>
          x
            .replace(/\uE004TRIMDEC_(\d+)_(\d+)\uE005/g, (_m, a, b) => a + "." + b)
            .replace(/\uE002TRIMTAG_(\d+)\uE003/g, (_m, idx) => maskedTags[Number(idx)] ?? "")
            .trim(),
        )
        .filter(Boolean);
      lineSentences.push(sents);
      for (let si = 0; si < sents.length; si += 1) {
        const s = sents[si];
        if (/^(?:[-*•]|\d+\.)\s+/.test(trimmed) && si === 0) continue;
        if (/\[(?:Nguồn|KB):/iu.test(s)) continue;
        const hasHardFact =
          /(?:thế mạnh|khá|trung bình|thế yếu|Hóa Lộc|Hóa Quyền|Hóa Khoa|Hóa Kỵ|tự hóa|mượn sao|Vô Chính Diệu)/iu.test(s) ||
          /\b(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)\s+(?:Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)\b/u.test(s);
        if (hasHardFact) continue;
        starPalaceRe.lastIndex = 0;
        const hasStar = starPalaceRe.test(s);
        const hasDigit = /\d/.test(s);
        const priority = (hasStar || hasDigit) ? 1 : 0;
        const wc = countWords(s);
        if (wc < 2) continue;
        candidates.push({ lineIdx: li, sentIdx: si, words: wc, priority });
      }
    }

    candidates.sort((a, b) => (a.priority - b.priority) || (b.words - a.words));
    const removedKeys = new Set<string>();
    let trimText = currentText;
    let trimAudit = currentAudit;
    let trimmedCount = 0;

    for (const cand of candidates) {
      if (trimAudit.wordCount <= band.max) break;
      const candKey = cand.lineIdx + ":" + cand.sentIdx;
      removedKeys.add(candKey);
      const rebuiltLines: string[] = [];
      for (let li = 0; li < rawLines.length; li += 1) {
        const sents = lineSentences[li];
        if (!sents) {
          rebuiltLines.push(rawLines[li]);
          continue;
        }
        const kept = ((sents ?? []).filter)((_, si) => !removedKeys.has(li + ":" + si));
        if (kept.length > 0) {
          rebuiltLines.push(kept.join(" "));
        }
      }
      const candText = rebuiltLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
      const checklistPreserved =
        params.kind !== "checklist" ||
        (candAudit.checklistViolations <= trimAudit.checklistViolations &&
          countNumberedChecklistItems(candText) >= countNumberedChecklistItems(trimText));
      if (
        candAudit.clarityIssueCount <= trimAudit.clarityIssueCount &&
        candAudit.unmatchedSourceTokens.length <= trimAudit.unmatchedSourceTokens.length &&
        candAudit.kyViolations <= trimAudit.kyViolations &&
        checklistPreserved &&
        candAudit.wordCount < trimAudit.wordCount
      ) {
        trimText = candText;
        trimAudit = candAudit;
        trimmedCount += 1;
      } else {
        removedKeys.delete(candKey);
      }
    }

    if (trimmedCount > 0 && trimAudit.wordCount < currentAudit.wordCount) {
      currentText = trimText;
      currentAudit = trimAudit;
    }
  }

  return { text: currentText, audit: currentAudit };
}
