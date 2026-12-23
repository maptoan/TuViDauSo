import type { ZiweiChart } from '../src/lib/ziwei/types.ts';
import { formatChartSummaryVi } from '../src/lib/ziwei/vi-i18n.ts';
import { ALL_PALACE_NAMES } from '../src/lib/ziwei/chapter-normalize.ts';
import {
  CHECKLIST_SOURCE_CHAPTER_IDS,
  QC_SOURCE_CHAPTER_IDS,
  type SummaryAuditResult,
} from '../src/lib/dossier-v3/migration.ts';
import {
  MAX_STAR_PALACE_WORD_RATIO,
  PALACE_TOKENS_VI,
  STAR_PALACE_TOKENS_VI,
  STAR_TOKENS_VI,
  countWords,
  splitSentences,
} from '../src/lib/dossier-v3/measure-spec.ts';
import { DOSSIER_V3_WORD_BANDS } from '../src/lib/dossier-v3/word-bands.ts';
import { CAN_CU_MAX_WORDS, CAN_CU_PREFIX, CAN_CU_SYNTAX_SPEC } from '../src/lib/dossier-v3/can-cu-syntax.ts';
import { BRIGHTNESS_4_LEVELS } from '../src/lib/dossier-v3/brightness-map.ts';
import { CL00_REPLACEMENTS, CL_ACTION_VERBS, CL_LIFE_DOMAIN_NOUNS } from '../src/lib/dossier-v3/cl-dictionaries.ts';
import { applyCl00Normalize, auditProxyClarity, classifyAdvisorySentences, lintClarity, readerProxyPass } from './knowledge-base/clarity-gate.ts';
import {
  STAR_PALACE_RATIO_THRESHOLDS,
  auditChapterStyle,
  extractKyLinesS3,
  extractKySentencesForLabelAudit,
  measureCh8ChecklistViolations,
} from './knowledge-base/style-audit.ts';
import {
  buildClRewriteTargets,
  clFactTokensPreserved,
  clViolationsHaveNew,
  normalizeClSentenceKey,
  diffWhitelistOk,
  locateSentenceOccurrence,
  repairClarityDeterministicFallback,
  repairProxySentenceDeterministic,
  replaceSentenceAtOccurrence,
  replaceSentencePreservingPunct,
  violationMultisetNonRegressing,
} from '../src/lib/dossier-v3/cl-repair.ts';
import { compactHorizon10yCanCuLines, compactQcCanCuBrightness } from '../src/lib/dossier-v3/can-cu-builder.ts';
import {
  STRUCTURED_CL_REPAIR_MODEL,
  STRUCTURED_CL_TEMPERATURE,
  applyCl08Cuts,
  applyCl03DescriptiveFix,
  buildStructuredClPrompt,
  buildStructuredClSchema,
  parseStructuredClPayload,
  resolveStructuredPayload,
  cl08BankStateInText,
  structuredFactTokensPreserved,
  structuredFeedbackLine,
  structuredTargetFromClTarget,
  structuredTargetsNeedingModel,
  targetIsBulletLine,
} from '../src/lib/dossier-v3/structured-cl.ts';
import {
  LIFE_FILLER_POOL,
  normalizePalaceConclusionMarkers,
  repairR03Deterministic,
  restoreMissingSourceTags,
  shortenPureStarListingDeterministic,
  splitGeneralLifeVerbOrCommaDeterministic,
} from './chapter-retry.ts';
import {
  buildGateRepairPrompt,
  collectGateTargets,
  deterministicSplitCandidate,
  numbersPreservedSubset,
  parseGateRepairPayload,
} from './gate-repair.ts';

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
      missingFields?: string[];
    };

// C-1 pre-check: dữ kiện đầu vào kiểm trước khi gọi model; thiếu/sai miền thì
// báo lỗi lộ kèm danh sách trường, không điền mặc định. Chỉ kiểm trường
// formatChartSummaryVi thật đọc + chương nguồn bắt buộc.
function collectChartMissingFields(chart: ZiweiChart | undefined): string[] {
  const missing: string[] = [];
  const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const inRange = (v: unknown, lo: number, hi: number): boolean =>
    isNum(v) && Number.isInteger(v) && v >= lo && v <= hi;
  if (!chart || typeof chart !== 'object') return ['chart'];
  const birth = chart.birthInfo as unknown as Record<string, unknown> | undefined;
  if (!birth || typeof birth !== 'object') {
    missing.push('chart.birthInfo');
  } else {
    if (!inRange(birth.year, 1000, 9999)) missing.push('chart.birthInfo.year');
    if (!inRange(birth.month, 1, 12)) missing.push('chart.birthInfo.month');
    if (!inRange(birth.day, 1, 31)) missing.push('chart.birthInfo.day');
    if (!inRange(birth.hour, 0, 11)) missing.push('chart.birthInfo.hour');
  }
  const lunar = chart.lunarInfo as unknown as Record<string, unknown> | undefined;
  if (!lunar || typeof lunar !== 'object') {
    missing.push('chart.lunarInfo');
  } else {
    if (!isNum(lunar.lunarYear)) missing.push('chart.lunarInfo.lunarYear');
    // Tháng nhuận âm lịch mang dấu âm trong types.ts: chỉ cấm 0/thiếu.
    if (!isNum(lunar.lunarMonth) || lunar.lunarMonth === 0) missing.push('chart.lunarInfo.lunarMonth');
    if (!inRange(lunar.lunarDay, 1, 31)) missing.push('chart.lunarInfo.lunarDay');
    if (!inRange(lunar.yearStem, 0, 9)) missing.push('chart.lunarInfo.yearStem');
    if (!inRange(lunar.yearBranch, 0, 11)) missing.push('chart.lunarInfo.yearBranch');
  }
  if (!inRange(chart.mingGongBranch, 0, 11)) missing.push('chart.mingGongBranch');
  if (!inRange(chart.shenGongBranch, 0, 11)) missing.push('chart.shenGongBranch');
  if (typeof chart.wuxingJuName !== 'string' || !chart.wuxingJuName.trim()) {
    missing.push('chart.wuxingJuName');
  }
  if (!isNum(chart.currentAge) || chart.currentAge < 0) missing.push('chart.currentAge');
  if (!Array.isArray(chart.daXians)) missing.push('chart.daXians');
  if (!Array.isArray(chart.palaces) || chart.palaces.length !== 12) {
    missing.push('chart.palaces');
  } else {
    chart.palaces.forEach((palace, idx) => {
      const p = palace as unknown as Record<string, unknown> | undefined;
      if (!p || typeof p !== 'object') {
        missing.push('chart.palaces[' + idx + ']');
        return;
      }
      if (typeof p.name !== 'string' || !p.name.trim()) missing.push('chart.palaces[' + idx + '].name');
      if (!inRange(p.stem, 0, 9)) missing.push('chart.palaces[' + idx + '].stem');
      if (!inRange(p.branch, 0, 11)) missing.push('chart.palaces[' + idx + '].branch');
      if (!Array.isArray(p.stars)) missing.push('chart.palaces[' + idx + '].stars');
    });
  }
  return missing;
}

export function validateDossierSummaryInput(
  body: DossierSummaryRequestBody | undefined,
): DossierSummaryValidationResult {
  const missingFields = collectChartMissingFields(body?.chart);
  if (!body || missingFields.length > 0) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_INPUT',
      message:
        'Thiếu dữ liệu lá số Tử Vi hợp lệ: ' +
        (missingFields.length > 0 ? missingFields.join(', ') : 'chart'),
      missingFields: missingFields.length > 0 ? missingFields : ['chart'],
    };
  }

  if (body.kind !== 'qc' && body.kind !== 'checklist') {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_INPUT',
      message: 'Trường kind phải là "qc" hoặc "checklist".',
      missingFields: ['kind'],
    };
  }

  const kind: DossierSummaryKind = body.kind;
  const requiredIds: readonly string[] =
    kind === 'qc' ? QC_SOURCE_CHAPTER_IDS : CHECKLIST_SOURCE_CHAPTER_IDS;

  const chapterMap = new Map<string, string>();
  const duplicateChapterIds: string[] = [];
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
          const existing = chapterMap.get(id);
          if (existing !== undefined && existing !== text) {
            if (!duplicateChapterIds.includes(id)) duplicateChapterIds.push(id);
          } else {
            chapterMap.set(id, text);
          }
        }
      }
    }
  }
  if (duplicateChapterIds.length > 0) {
    const fields = duplicateChapterIds.map((id) => 'chapters.' + id + '.duplicate');
    return {
      ok: false,
      status: 400,
      error: 'INVALID_INPUT',
      message: 'Chương nguồn trùng id xung đột nội dung: ' + duplicateChapterIds.join(', '),
      missingFields: fields,
    };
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
      missingFields: missingChapterIds.map((id) => 'chapters.' + id),
    };
  }

  const chapters: DossierSummaryChapterInput[] = requiredIds.map((id) => ({
    id,
    text: chapterMap.get(id) ?? '',
  }));

  return {
    ok: true,
    // collectChartMissingFields rỗng ở trên bảo đảm chart đủ trường.
    chart: body.chart as ZiweiChart,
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
    '   - Câu khuyên tối đa 35 từ. Khuyên/Tóm lại khóa mẫu: một hành động + một đối tượng + một mốc số/đơn vị, tối đa 20 từ; cấm chấm phẩy nối hai hành động; cấm động từ chung chung gắn mốc bề mặt.',
    '   - Mỗi dòng "Khuyên:"/"Tóm lại:" chỉ một hành động chính kèm đối tượng cụ thể và một mốc thời gian/tần suất cụ thể (khuôn: "Khuyên: <động từ> <đối tượng cụ thể> <mốc số/đơn vị>."; ví dụ hình thức: "Khuyên: Khám sức khỏe tổng quát 6 tháng một lần." — chỉ mượn khuôn, không sao chép nội dung khi không hợp miền đời sống của mục).',
    '   - Không viết hai hành động ngăn bởi dấu chấm phẩy trong một dòng Khuyên/Tóm lại: chọn hành động chính cho dòng kết luận, hành động phụ viết ở thân mục. Không dùng "định kỳ/đều đặn/thường xuyên" thay cho mốc cụ thể.',
    '   - Số lượng và thời lượng viết dạng chữ số (ví dụ: 30 phút, 10 triệu đồng, 6 tháng).',
    '   - Cấm mở đầu câu văn xuôi bằng "Điểm cần lưu ý là": viết thẳng cảnh báo kèm đối tượng và mốc cụ thể, hoặc chuyển thành câu hành động.',
    '   - Lời khuyên văn bản/hợp tác mở đầu bằng động từ hành động (Ghi/Kiểm tra/Chốt) rồi mới liệt kê ít nhất 2 mục phải ghi (số tiền, hạn chót, điều kiện rút lui, người ký); cấm mở đầu bằng danh sách danh từ. Mốc miền này là hạn chót/trước khi ký, không bịa mốc số. Sai: "Hạn chót, điều kiện rút lui cùng chữ ký xác nhận vào hợp đồng trước khi ký kết." Đúng: "Ghi hạn chót và điều kiện rút lui vào hợp đồng trước khi ký." Chỉ mượn khuôn.',
    '   - KHUÔN CÂU XU HƯỚNG BẮT BUỘC (CL-08-B): đủ ngay trong câu hướng+miền+biểu hiện quan sát được (chi tiêu, hợp đồng, giấy tờ, nhà cửa); ẩn dụ giải thích bằng biểu hiện trong câu/câu kề cùng đoạn. Hư cấu: Sai: "Năm tới tài chính khó khăn." Đúng: "Năm tới tài chính khó khăn ở chi nhà cửa, dòng tiền tài khoản." Sai: "Công việc biến chuyển rõ." Đúng: "Công việc biến chuyển rõ khi ký hợp đồng dự án, ghi thu nhập sổ sách."',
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

// ─── Gói C C-1: C-S1 tái dùng câu chương nguồn + C-S2 một hành động một mốc ───
// Đăng ký DANG-KY-GOI-C.md mục 3. Cấm nhận «định kỳ/thường xuyên» làm mốc;
// các từ đó chỉ là dấu hiệu mơ hồ khi mệnh đề thiếu mốc hợp lệ.

const CONCLUSION_LINE_RE =
  /^\s*(?:[-*•]\s*)?(?:\*\*)?(Khuyên|Tóm lại)(?:\*\*)?:\s*(.+)$/iu;
const VAGUE_FREQUENCY_RE =
  /(?<!\p{L})(?:định kỳ|đều đặn|điều độ|thường xuyên)(?!\p{L})/iu;
const DOC_ITEM_PHRASES: readonly string[] = [
  'số tiền', 'hạn chót', 'người ký', 'chữ ký', 'điều kiện rút lui', 'điều kiện',
  'trách nhiệm', 'số lượng', 'người liên quan', 'hạn', 'giá', 'mốc',
];
const RECIPIENT_PHRASES: readonly string[] = [
  'cha mẹ', 'người thân', 'con cái', 'vợ chồng', 'bạn đời', 'đồng nghiệp',
  'đối tác', 'bác sĩ', 'anh chị em', 'bạn bè', 'người phối hợp', 'người liên quan',
  'gia đình', 'con', 'vợ', 'chồng',
];
const EXTRA_ACTION_VERBS: readonly string[] = [
  'hỏi thăm', 'đi khám', 'đặt lịch', 'thăm', 'vận động',
];
const ALL_C1_VERBS: readonly string[] = Array.from(
  new Set([...CL_ACTION_VERBS, ...EXTRA_ACTION_VERBS].map((v) => v.normalize('NFC').toLowerCase())),
).sort((a, b) => b.length - a.length);
const TIME_NOUNS: ReadonlySet<string> = new Set(['ngày', 'tuần', 'tháng', 'giờ', 'lịch']);

function c1Norm(s: string): string {
  return (s || '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function c1HasPhrase(text: string, phrase: string): boolean {
  const re = new RegExp(
    '(?<!\\p{L})' + escapeRegexLiteral(phrase.normalize('NFC').toLowerCase()) + '(?!\\p{L})',
    'iu',
  );
  return re.test(c1Norm(text));
}

function c1PhrasesIn(text: string, phrases: readonly string[]): string[] {
  return phrases.filter((p) => c1HasPhrase(text, p));
}

// Chữ ký mốc hợp lệ; «định kỳ/thường xuyên/đều đặn/điều độ» không bao giờ là mốc.
export function conclusionMilestoneSignatures(clause: string): string[] {
  const s = c1Norm(clause);
  const sigs = new Set<string>();
  const numWord: Record<string, string> = {
    'một': '1', 'hai': '2', 'ba': '3', 'bốn': '4', 'năm': '5',
    'sáu': '6', 'bảy': '7', 'tám': '8', 'chín': '9', 'mười': '10',
  };
  for (const m of s.matchAll(/(\d+(?:[.,]\d+)?|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)\s*(phút|giờ|ngày|tuần|tháng|năm|quý|lần)(?!\p{L})/giu)) {
    const num = numWord[m[1]] ?? m[1];
    // «năm» đứng một mình dễ là danh từ năm; chỉ nhận khi có số đi kèm (đã có).
    sigs.add('dur:' + num + ':' + m[2]);
  }
  for (const m of s.matchAll(/(?:mỗi|hàng|hằng)\s+(ngày|tuần|tháng|năm|quý|sáng|tối)(?!\p{L})/giu)) {
    sigs.add('freq:' + m[1]);
  }
  for (const m of s.matchAll(/thứ\s+(hai|ba|tư|năm|sáu|bảy)(?!\p{L})/giu)) {
    sigs.add('weekday:' + m[1]);
  }
  if (/(?<!\p{L})chủ nhật(?!\p{L})/iu.test(s)) sigs.add('weekday:chủ nhật');
  for (const m of s.matchAll(/(?<!\d)(?<!\p{L})ngày\s+(\d{1,2})(?!\d)(?!\s*(?:phút|giờ|tuần|tháng|năm|lần))/giu)) {
    sigs.add('date:' + m[1]);
  }
  for (const m of s.matchAll(/(trước|sau)\s+(\d+(?:[.,]\d+)?)\s*(phút|giờ|ngày|tuần|tháng|năm)(?!\p{L})/giu)) {
    sigs.add('rel:' + m[1] + ':' + m[2] + ':' + m[3]);
  }
  for (const m of s.matchAll(/trong\s+(ngày|tuần|tháng)(?!\p{L})/giu)) {
    sigs.add('within:' + m[1]);
  }
  for (const m of s.matchAll(/(cuối|đầu)\s+(tuần|tháng|năm)(?!\p{L})/giu)) {
    sigs.add('edge:' + m[1] + ':' + m[2]);
  }
  if (c1HasPhrase(s, 'hạn chót')) sigs.add('deadline');
  return Array.from(sigs);
}

function c1HasMilestone(clause: string): boolean {
  return conclusionMilestoneSignatures(clause).length > 0;
}

function c1HasConcreteObject(clause: string): boolean {
  if (/\d/.test(clause)) return true;
  if (CL_LIFE_DOMAIN_NOUNS.some((n) => !TIME_NOUNS.has(n) && c1HasPhrase(clause, n))) return true;
  return c1PhrasesIn(clause, DOC_ITEM_PHRASES).length > 0;
}

function c1VerbsIn(clause: string): string[] {
  return ALL_C1_VERBS.filter((v) => c1HasPhrase(clause, v));
}

// Tách mệnh đề hành động: chấm phẩy, rồi «và» khi vế phải mở đầu bằng động từ.
export function splitConclusionClauses(body: string): string[] {
  const semi = body.split(/\s*;\s*/u).map((c) => c.trim()).filter(Boolean);
  const out: string[] = [];
  for (const part of semi) {
    let rest = part;
    for (;;) {
      const m = /\s+và\s+/iu.exec(rest);
      if (!m || m.index === undefined) break;
      const left = rest.slice(0, m.index).trim();
      const right = rest.slice(m.index + m[0].length).trim();
      const rightHead = right.split(/\s+/u).slice(0, 2).join(' ');
      const rightStartsVerb = ALL_C1_VERBS.some((v) =>
        new RegExp('^' + escapeRegexLiteral(v) + '(?!\\p{L})', 'iu').test(c1Norm(right)),
      ) || /^(?:đương số\s+)?(?:cần|nên|phải|hãy)\s+\p{L}/iu.test(rightHead + ' ' + right.split(/\s+/u)[2]);
      if (!rightStartsVerb || c1VerbsIn(left).length === 0) break;
      out.push(left);
      rest = right;
    }
    out.push(rest);
  }
  return out.map((c) => c.replace(/[.!?…]+$/u, '').trim()).filter(Boolean);
}

export function parseConclusionLine(line: string): { label: string; body: string } | null {
  const m = CONCLUSION_LINE_RE.exec(line.trim());
  if (!m) return null;
  return { label: m[1], body: m[2].replace(/\*\*\s*$/u, '').trim() };
}

// Predicate mơ hồ dùng chung trigger C-S1 / pha C-S2 / audit văn cuối (panel C-1).
// Theo cl06-v3: đối tượng cụ thể HOẶC mốc hợp lệ là đủ; mơ hồ khi mệnh đề đầu
// chứa từ tần suất mơ hồ mà thiếu mốc, hoặc thiếu cả hai, hoặc proxy/strict trượt
// vì hành động/đối tượng (không tính trượt độ dài hình thức).
export function isVagueConclusionLine(line: string): boolean {
  const parsed = parseConclusionLine(line);
  if (!parsed || !parsed.body) return false;
  const clauses = splitConclusionClauses(parsed.body);
  const first = clauses[0] ?? parsed.body;
  if (VAGUE_FREQUENCY_RE.test(first) && !c1HasMilestone(first)) return true;
  if (!c1HasConcreteObject(first) && !c1HasMilestone(first)) return true;
  const proxy = readerProxyPass(line, { isConclusionLine: true });
  if (
    !proxy.passed &&
    proxy.reason !== 'sentence_over_35w' &&
    proxy.reason !== 'khuyen_clause_over_20w' &&
    proxy.reason !== 'clause_over_25w'
  ) {
    return true;
  }
  return false;
}

export function findVagueConclusionLines(text: string): string[] {
  return (text || '')
    .normalize('NFC')
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .filter((l) => parseConclusionLine(l) !== null && isVagueConclusionLine(l));
}

// C-4 đợt mới 23/12/2026 (panel 2 vai): câu khuyên văn bản QC/ch.8 mở đầu
// bằng danh sách danh từ, thiếu động từ hành động đầu câu. Động từ chôn
// trong cụm danh từ (chữ ký xác nhận) không tính.
export function findNominalizedDocAdvice(text: string): string[] {
  const out: string[] = [];
  for (const raw of (text || '').normalize('NFC').split(/(?<=[.!?…])\s+/u)) {
    const s = raw.replace(/^\s*(?:\d+\.\s+[^:\n]+:\s*|[-*•]\s*)/u, '').trim();
    if (!s || /^(?:Khuyên|Tóm lại|Căn cứ)/iu.test(s)) continue;
    if (c1PhrasesIn(s, DOC_ITEM_PHRASES).length < 2) continue;
    if (!DOC_ITEM_PHRASES.some((p) => c1Norm(s).startsWith(p))) continue;
    if (!/(?<!\p{L})(?:hợp đồng|văn bản|giấy tờ)(?!\p{L})/iu.test(s)) continue;
    const head = c1Norm(s).replace(/^(?:khi\s+[^,]+,\s*)?(?:đương số\s+)?(?:cần\s+|nên\s+|phải\s+|hãy\s+)?/u, '');
    if (ALL_C1_VERBS.some((v) => new RegExp('^' + escapeRegexLiteral(v) + '(?!\\p{L})', 'iu').test(head))) continue;
    out.push(s.replace(/[.!?…]+$/u, '').trim());
  }
  return out;
}

export function applyNominalizedDocFix(text: string): { text: string; fixes: string[] } {
  let current = text;
  const fixes: string[] = [];
  for (const sent of findNominalizedDocAdvice(text)) {
    if (!/(?<!\p{L})(?:vào|trong)\s+(?:mọi\s+)?(?:hợp đồng|văn bản)/iu.test(sent)) continue;
    const fixed = 'Ghi ' + sent.charAt(0).toLowerCase() + sent.slice(1);
    if (current.includes(sent)) {
      current = current.replace(sent, fixed);
      fixes.push(fixed);
    }
  }
  return { text: current, fixes };
}

export function auditDossierSummaryText(
  text: string,
  chapters: ReadonlyArray<{ id: string; text: string }>,
  kind: DossierSummaryKind,
): SummaryAuditResult {
  const normalizedText = text.normalize('NFC').trim();
  const styleAudit = auditChapterStyle(normalizedText, {
    sectionId: kind === "qc" ? "quick_conclusion" : "horizon_10y",
  });
  const wordCount = styleAudit.wordCount;
  const clarity = lintClarity(normalizedText, {
    sectionId: kind === "qc" ? "quick_conclusion" : "horizon_10y",
  });
  const starPalaceSentenceWordRatio = styleAudit.starPalaceSentenceWordRatio;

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

  const r03Violations = kind === 'qc' ? styleAudit.r03Violations : 0;

  const band =
    kind === 'qc'
      ? DOSSIER_V3_WORD_BANDS.quick_conclusion
      : DOSSIER_V3_WORD_BANDS.chapter_8;

  // C-1: dòng Khuyên/Tóm lại mơ hồ còn lại là lỗi audit lộ, không báo đạt giả.
  const vagueConclusionLines = [
    ...findVagueConclusionLines(normalizedText),
    ...findNominalizedDocAdvice(normalizedText),
  ];

  const passed =
    wordCount >= band.min &&
    wordCount <= band.max &&
    clarity.violations.length === 0 &&
    starPalaceRatio <= MAX_STAR_PALACE_WORD_RATIO &&
    (kind !== "qc" || starPalaceSentenceWordRatio <= STAR_PALACE_RATIO_THRESHOLDS.quick_conclusion) &&
    unmatchedSourceTokens.length === 0 &&
    vagueConclusionLines.length === 0 &&
    (kind === 'qc' ? kyViolations === 0 && r03Violations === 0 : checklistViolations === 0);

  return {
    passed,
    kind,
    wordCount,
    starPalaceSentenceWordRatio,
    starPalaceRatio,
    clarityIssueCount: clarity.violations.length,
    clarityIssues: clarity.violations.map((v) => ({
      ruleId: v.rule,
      message: v.reason,
    })),
    unmatchedSourceTokens,
    kyViolations,
    r03Violations,
    checklistViolations,
    vagueConclusionCount: vagueConclusionLines.length,
    vagueConclusionLines,
  };
}

export interface ConclusionReuseTrace {
  kind: DossierSummaryKind;
  sourceChapterId: string;
  domainChapterId: string;
  targetLine: string;
  replacementLine: string;
}

export interface ConclusionReuseState {
  usedBySource: Map<string, number>;
  total: number;
  trace: ConclusionReuseTrace[];
}

export function createConclusionReuseState(): ConclusionReuseState {
  return { usedBySource: new Map(), total: 0, trace: [] };
}

const CHAPTER_ORDER: readonly string[] = [
  'chapter_overview', 'palaces_core', 'palaces_family', 'palaces_social_health',
  'year_2026', 'year_2027', 'horizon_5y', 'horizon_10y',
];
const DOMAIN_KEYWORDS: ReadonlyArray<{ chapterId: string; keywords: readonly string[] }> = [
  { chapterId: 'palaces_core', keywords: ['công việc', 'tiền bạc', 'tài chính', 'thu nhập', 'chi tiêu', 'ngân sách', 'hợp đồng', 'giao dịch', 'di chuyển', 'lịch trình', 'chuyến đi', 'dòng tiền', 'tiến độ', 'bàn giao'] },
  { chapterId: 'palaces_family', keywords: ['gia đình', 'gia đạo', 'vợ chồng', 'con cái', 'người thân', 'cha mẹ', 'hôn nhân', 'nhà cửa', 'nội lực', 'lo nghĩ', 'tâm lý'] },
  { chapterId: 'palaces_social_health', keywords: ['sức khỏe', 'khám', 'bác sĩ', 'bệnh', 'giấc ngủ', 'ngủ', 'vận động', 'thể dục', 'đồng nghiệp', 'bạn bè', 'quan hệ', 'xã giao', 'huyết áp', 'thiền', 'đi bộ', 'thể lực'] },
  { chapterId: 'year_2026', keywords: ['2026'] },
  { chapterId: 'year_2027', keywords: ['2027'] },
  { chapterId: 'horizon_5y', keywords: ['2028', '2029', '2030', '2031', '2032', '2033', '2034', '2035', 'trung hạn', 'giai đoạn'] },
  { chapterId: 'chapter_overview', keywords: ['tổng quan', 'mệnh cục', 'nền tảng', 'kỷ luật', 'dài hạn'] },
];

function c1DomainChapterId(line: string, context: string): string {
  let best = 'chapter_overview';
  let bestScore = 0;
  for (const domain of DOMAIN_KEYWORDS) {
    let score = 0;
    for (const kw of domain.keywords) {
      if (c1HasPhrase(line, kw)) score += 2;
      else if (c1HasPhrase(context, kw)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = domain.chapterId;
    }
  }
  return best;
}

function c1ClauseConcrete(clause: string): boolean {
  if (c1VerbsIn(clause).length === 0) return false;
  if (countWords(clause) > 20) return false;
  if (c1PhrasesIn(clause, DOC_ITEM_PHRASES).length >= 2) return true;
  return c1HasConcreteObject(clause) && c1HasMilestone(clause);
}

const VERB_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['khám', 'đi khám', 'đặt lịch'],
  ['gọi', 'thăm', 'hỏi thăm', 'hỏi'],
  ['tập', 'vận động', 'đi bộ', 'thiền', 'chạy', 'bơi'],
  ['ghi', 'viết', 'lập'],
  ['kiểm tra', 'rà soát', 'soát', 'đối chiếu'],
];
const OBJECT_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['vận động', 'thể dục', 'đi bộ', 'thiền', 'chạy', 'bơi', 'thể lực'],
  ['sức khỏe', 'thể lực', 'huyết áp', 'giấc ngủ'],
  ['tiền', 'tiền bạc', 'dòng tiền', 'thu nhập', 'chi tiêu', 'ngân sách', 'tài chính'],
  ['cha mẹ', 'người thân', 'gia đình'],
];

function c1ActionMatch(targetClause: string, candClause: string): boolean {
  const targetVerbs = c1VerbsIn(targetClause);
  const candVerbs = c1VerbsIn(candClause);
  if (targetVerbs.some((v) => candVerbs.includes(v))) return true;
  return VERB_SYNONYM_GROUPS.some(
    (group) =>
      targetVerbs.some((v) => group.includes(v)) &&
      candVerbs.some((v) => group.includes(v)),
  );
}

function c1ObjectMatch(targetClause: string, candClause: string): boolean {
  const objectPhrases = [
    ...CL_LIFE_DOMAIN_NOUNS.filter((n) => !TIME_NOUNS.has(n)),
    ...DOC_ITEM_PHRASES,
  ];
  const targetObjects = c1PhrasesIn(targetClause, objectPhrases);
  const candObjects = c1PhrasesIn(candClause, objectPhrases);
  if (targetObjects.some((o) => candObjects.includes(o))) return true;
  return OBJECT_SYNONYM_GROUPS.some(
    (group) =>
      group.some((p) => c1HasPhrase(targetClause, p)) &&
      group.some((p) => c1HasPhrase(candClause, p)),
  );
}

function c1ConditionSegment(clause: string): string | null {
  const m = /(?<!\p{L})(?:khi|nếu|trước khi|sau khi|trong trường hợp)\s+(.+)$/iu.exec(c1Norm(clause));
  return m ? m[1].trim() : null;
}

function c1ContentTokens(text: string): Set<string> {
  const stop = new Set(['đương', 'số', 'cần', 'nên', 'phải', 'hãy', 'trong', 'trước', 'sau', 'khi', 'nếu', 'mỗi', 'hàng', 'hằng', 'với', 'cho', 'của', 'và', 'hoặc', 'để', 'thì', 'là', 'có', 'không']);
  return new Set(
    c1Norm(text).split(/[^a-zà-ỹ0-9]+/iu).filter((t) => t.length >= 3 && !stop.has(t)),
  );
}

// Khớp chặt một mệnh đề đích với một mệnh đề ứng viên (panel C-1 mục 2).
function c1ClauseMatch(targetClause: string, candClause: string): boolean {
  if (!c1ClauseConcrete(candClause)) return false;
  const neg = (s: string) => /(?<!\p{L})(?:không|đừng|chưa)(?!\p{L})/iu.test(s);
  if (neg(targetClause) !== neg(candClause)) return false;
  const years = (s: string) => Array.from(new Set(s.match(/\b\d{4}\b/g) ?? [])).sort().join('|');
  if (years(targetClause) !== years(candClause)) return false;
  const targetRecipients = c1PhrasesIn(targetClause, RECIPIENT_PHRASES);
  const candRecipients = c1PhrasesIn(candClause, RECIPIENT_PHRASES);
  if (candRecipients.length > 0) {
    if (targetRecipients.length === 0) return false;
    if (!candRecipients.every((r) => targetRecipients.includes(r))) return false;
  }
  const targetCond = c1ConditionSegment(targetClause);
  const candCond = c1ConditionSegment(candClause);
  if ((targetCond === null) !== (candCond === null)) return false;
  if (targetCond && candCond) {
    const targetTokens = c1ContentTokens(targetCond);
    const candTokens = c1ContentTokens(candCond);
    if (!Array.from(candTokens).some((t) => targetTokens.has(t))) return false;
  }
  // Mốc sẵn có ở đích phải tương thích; khác tần suất/giá trị cùng hành động thì loại.
  const candSigs = new Set(conclusionMilestoneSignatures(candClause));
  for (const sig of conclusionMilestoneSignatures(targetClause)) {
    if (candSigs.has(sig)) continue;
    const [type, a] = sig.split(':');
    if (type === 'freq' && Array.from(candSigs).some((s) => s.startsWith('freq:'))) return false;
    if (type === 'dur' && a && Array.from(candSigs).some((s) => s.startsWith('dur:') && s.endsWith(':' + sig.split(':')[2]))) return false;
    if (type === 'weekday' && Array.from(candSigs).some((s) => s.startsWith('weekday:'))) return false;
    if (type === 'date' && Array.from(candSigs).some((s) => s.startsWith('date:'))) return false;
    // Mốc đích không có ở ứng viên: chỉ chấp nhận khi ứng viên có mốc khác loại
    // cụ thể hóa (ví dụ đích «mỗi ngày», ứng viên «30 phút» + «mỗi ngày» đã khớp ở trên).
    if (type === 'freq' || type === 'weekday' || type === 'date') return false;
  }
  return c1ActionMatch(targetClause, candClause) && c1ObjectMatch(targetClause, candClause);
}

interface C1Candidate {
  body: string;
  clauses: string[];
  order: number;
}

function c1ExtractCandidates(chapter: { id: string; text: string }): C1Candidate[] {
  const units: Array<{ body: string; order: number }> = [];
  const lines = chapter.text.normalize('NFC').split(/\r?\n/u);
  lines.forEach((rawLine, idx) => {
    const parsed = parseConclusionLine(rawLine.trim());
    if (parsed && parsed.body) units.push({ body: parsed.body, order: idx * 100 });
  });
  const advisory = classifyAdvisorySentences(chapter.text, { sectionId: chapter.id });
  advisory.forEach((adv, idx) => {
    if (adv.isConclusionLine) return;
    const body = adv.text.replace(/^(?:Khuyên|Tóm lại):\s*/iu, '').trim();
    if (body) units.push({ body, order: idx * 100 + 50 });
  });
  return units
    .sort((a, b) => a.order - b.order)
    .map((u) => ({
      body: u.body.replace(/[.!?…]+$/u, '').trim(),
      clauses: splitConclusionClauses(u.body),
      order: u.order,
    }))
    .filter((c) => c.body && c.clauses.length > 0);
}

function c1CandidateMatchesTarget(
  candidate: C1Candidate,
  targetBody: string,
  targetContext: string,
  kind: DossierSummaryKind,
): boolean {
  if (countWords(candidate.body) > 40) return false;
  if (isVagueConclusionLine('Khuyên: ' + candidate.body + '.')) return false;
  if (kind === 'qc' && /(?<!\p{L})Kỳ\s+(?:Đại Hạn|\d)/iu.test(candidate.body)) return false;
  // Sao/cung ứng viên đưa vào phải đã có trong dòng đích hoặc ngữ cảnh mục đích;
  // chi tiết thiếu căn cứ ở đích thì giữ câu đích.
  const starPalaceRe = buildTokenRegex(STAR_PALACE_TOKENS_VI);
  const candTokens = candidate.body.match(starPalaceRe) ?? [];
  const contextNorm = c1Norm(targetBody + ' ' + targetContext);
  for (const tok of candTokens) {
    if (!contextNorm.includes(c1Norm(tok))) return false;
  }
  const targetClauses = splitConclusionClauses(targetBody);
  // Mọi mệnh đề ứng viên khớp một mệnh đề đích và mọi mệnh đề đích được bao phủ.
  const candMatched = candidate.clauses.map((cc) =>
    targetClauses.some((tc) => c1ClauseMatch(tc, cc)),
  );
  if (!candMatched.every(Boolean)) return false;
  const targetMatched = targetClauses.map((tc) =>
    candidate.clauses.some((cc) => c1ClauseMatch(tc, cc)),
  );
  return targetMatched.every(Boolean);
}

function c1SectionContext(lines: string[], lineIdx: number): string {
  let start = 0;
  for (let i = lineIdx; i >= 0; i -= 1) {
    if (/^\d+\.\s+/u.test(lines[i].trim())) {
      start = i;
      break;
    }
  }
  let end = lines.length;
  for (let i = lineIdx + 1; i < lines.length; i += 1) {
    if (/^\d+\.\s+/u.test(lines[i].trim())) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function c1ErrorSets(
  text: string,
  chapters: ReadonlyArray<{ id: string; text: string }>,
  kind: DossierSummaryKind,
): { audit: SummaryAuditResult; errors: Set<string>; proxyFailed: Set<string> } {
  const audit = auditDossierSummaryText(text, chapters, kind);
  const sectionId = kind === 'qc' ? 'quick_conclusion' : 'horizon_10y';
  const clarity = lintClarity(text, { sectionId });
  const errors = new Set<string>([
    ...clarity.violations.map((v) => 'cl:' + v.rule + ':' + c1Norm(v.sentence)),
    ...audit.unmatchedSourceTokens.map((t) => 'unmatched:' + c1Norm(t)),
    ...(audit.vagueConclusionLines ?? []).map((l) => 'vague:' + c1Norm(l)),
  ]);
  const proxyFailed = new Set(
    auditProxyClarity(text, { sectionId }).failedSentences.map((f) => c1Norm(f.sentence)),
  );
  return { audit, errors, proxyFailed };
}

// Chấp nhận thay thế chỉ khi không phát sinh lỗi mới theo danh tính (panel C-1 mục 4).
export function conclusionFixNonRegressing(
  currentText: string,
  candText: string,
  chapters: ReadonlyArray<{ id: string; text: string }>,
  kind: DossierSummaryKind,
  options?: { phase?: 'early' | 'late' },
): boolean {
  const cur = c1ErrorSets(currentText, chapters, kind);
  const cand = c1ErrorSets(candText, chapters, kind);
  for (const e of cand.errors) if (!cur.errors.has(e)) return false;
  for (const p of cand.proxyFailed) if (!cur.proxyFailed.has(p)) return false;
  if (cand.audit.kyViolations > cur.audit.kyViolations) return false;
  if ((cand.audit.r03Violations ?? 0) > (cur.audit.r03Violations ?? 0)) return false;
  if (cand.audit.checklistViolations > cur.audit.checklistViolations) return false;
  if (cand.audit.starPalaceRatio > cur.audit.starPalaceRatio + 1e-9) return false;
  if (
    (cand.audit.starPalaceSentenceWordRatio ?? 0) >
    (cur.audit.starPalaceSentenceWordRatio ?? 0) + 1e-9
  ) {
    return false;
  }
  const band = kind === 'qc' ? DOSSIER_V3_WORD_BANDS.quick_conclusion : DOSSIER_V3_WORD_BANDS.chapter_8;
  if (options?.phase === 'late' && cand.audit.wordCount > band.max) return false;
  const curDist = distanceToSummaryBand(cur.audit.wordCount, band.min, band.max);
  const candDist = distanceToSummaryBand(cand.audit.wordCount, band.min, band.max);
  const delta = Math.abs(cand.audit.wordCount - cur.audit.wordCount);
  if (candDist > curDist + delta) return false;
  return true;
}


// L6 (C-2): kiểm không phát sinh lỗi CL mới theo danh tính câu khi nhận
// bản sửa QC/ch.8. Hẹp hơn conclusionFixNonRegressing (dành C-S1): không
// xét tỉ lệ sao/cung/dải từ/proxy vì các cổng đó đã có điều kiện riêng tại
// từng điểm nhận; chỉ chặn trường hợp giảm tổng lỗi nhưng tạo lỗi CL mới
// (vd CL-08 mới) mà so tổng số không bắt được.
export function clarityErrorsNonRegressing(
  currentText: string,
  candText: string,
  kind: DossierSummaryKind,
): boolean {
  const sectionId = kind === 'qc' ? 'quick_conclusion' : 'horizon_10y';
  // Mảnh câu sau tách xác định còn trượt cùng mã không tính lỗi mới (1.6).
  return !clViolationsHaveNew(
    lintClarity(currentText, { sectionId }).violations,
    lintClarity(candText, { sectionId }).violations,
  );
}

// C-S1: tái dùng nguyên văn câu cụ thể chương nguồn tại QC/ch.8 (đăng ký mục 3).
export function applyConclusionSourceReuse(
  text: string,
  chapters: ReadonlyArray<{ id: string; text: string }>,
  kind: DossierSummaryKind,
  options?: {
    state?: ConclusionReuseState;
    phase?: 'early' | 'late';
    accept?: (candText: string) => boolean;
  },
): { text: string; changed: boolean; replacements: ConclusionReuseTrace[] } {
  const state = options?.state ?? createConclusionReuseState();
  const replacements: ConclusionReuseTrace[] = [];
  let current = text.normalize('NFC');
  const chapterById = new Map(chapters.map((c) => [c.id, c]));
  const candidatesByChapter = new Map<string, C1Candidate[]>();

  for (;;) {
    if (state.total >= 3) break;
    const lines = current.split(/\r?\n/u);
    let applied = false;
    for (let li = 0; li < lines.length && !applied; li += 1) {
      const rawLine = lines[li];
      const parsed = parseConclusionLine(rawLine.trim());
      if (!parsed || !isVagueConclusionLine(rawLine.trim())) continue;
      const context = c1SectionContext(lines, li);
      const domainChapterId = c1DomainChapterId(parsed.body, context);
      const pairOther = kind === 'qc' ? 'horizon_10y' : 'quick_conclusion';
      const priority: string[] = [];
      for (const id of [domainChapterId, pairOther, ...CHAPTER_ORDER]) {
        if (chapterById.has(id) && !priority.includes(id)) priority.push(id);
      }
      for (const sourceId of priority) {
        if ((state.usedBySource.get(sourceId) ?? 0) >= 1) continue;
        if (!candidatesByChapter.has(sourceId)) {
          candidatesByChapter.set(sourceId, c1ExtractCandidates(chapterById.get(sourceId)!));
        }
        for (const candidate of candidatesByChapter.get(sourceId)!) {
          if (c1Norm(candidate.body) === c1Norm(parsed.body)) continue;
          // Không nhân bản nguyên văn quá một lần trong cùng chương đích.
          const bodyNorm = c1Norm(candidate.body);
          const occurrences = c1Norm(current).split(bodyNorm).length - 1;
          if (occurrences > 0) continue;
          if (!c1CandidateMatchesTarget(candidate, parsed.body, context, kind)) continue;
          const replacementLine =
            parsed.label + ': ' + candidate.body.charAt(0).toUpperCase() + candidate.body.slice(1) + '.';
          const candLines = [...lines];
          candLines[li] = replacementLine;
          const candText = candLines.join('\n');
          const accept = options?.accept
            ? options.accept(candText)
            : conclusionFixNonRegressing(current, candText, chapters, kind, { phase: options?.phase });
          if (!accept) continue;
          const trace: ConclusionReuseTrace = {
            kind,
            sourceChapterId: sourceId,
            domainChapterId,
            targetLine: rawLine.trim(),
            replacementLine,
          };
          state.usedBySource.set(sourceId, (state.usedBySource.get(sourceId) ?? 0) + 1);
          state.total += 1;
          state.trace.push(trace);
          replacements.push(trace);
          current = candText;
          applied = true;
          break;
        }
        if (applied) break;
      }
    }
    if (!applied) break;
  }
  return { text: current, changed: replacements.length > 0, replacements };
}

// C-S2 pha xác định (panel C-1 mục 5): chỉ hai ca an toàn, còn lại giữ nguyên.
export function repairConclusionOneAction(
  text: string,
  chapters: ReadonlyArray<{ id: string; text: string }>,
  kind: DossierSummaryKind,
  options?: {
    phase?: 'early' | 'late';
    accept?: (candText: string) => boolean;
    excludeBodies?: ReadonlySet<string>;
  },
): { text: string; changed: boolean; repairedLines: string[] } {
  let current = text.normalize('NFC');
  const repairedLines: string[] = [];
  for (;;) {
    const lines = current.split(/\r?\n/u);
    let applied = false;
    for (let li = 0; li < lines.length && !applied; li += 1) {
      const rawLine = lines[li].trim();
      const parsed = parseConclusionLine(rawLine);
      if (!parsed) continue;
      if (options?.excludeBodies?.has(c1Norm(parsed.body))) continue;
      const clauses = splitConclusionClauses(parsed.body);
      if (clauses.length < 2) continue;
      const concreteFlags = clauses.map((c) => c1ClauseConcrete(c));
      let candLines: string[] | null = null;
      let newLine = '';
      const firstVague =
        (VAGUE_FREQUENCY_RE.test(clauses[0]) && !c1HasMilestone(clauses[0])) ||
        (!c1HasConcreteObject(clauses[0]) && !c1HasMilestone(clauses[0]));
      if (firstVague) {
        // (a) Mệnh đề cụ thể sau bao phủ mệnh đề mơ hồ đầu cùng hành động/đối tượng.
        const concreteIdx = clauses
          .map((c, idx) => ({ c, idx }))
          .filter(({ idx }) => idx > 0 && concreteFlags[idx]);
        if (concreteIdx.length === 1) {
          const main = concreteIdx[0].c;
          const othersSubsumed = clauses.every(
            (c, idx) => idx === concreteIdx[0].idx || c1ClauseMatch(c, main),
          );
          if (othersSubsumed && c1ClauseMatch(clauses[0], main)) {
            newLine = parsed.label + ': ' + main.charAt(0).toUpperCase() + main.slice(1) + '.';
            candLines = [...lines];
            candLines[li] = newLine;
          }
        }
      } else if (
        concreteFlags.every(Boolean) &&
        (countWords(parsed.body) > 35 || clauses.some((c) => countWords(c) > 20))
      ) {
        // (b) Hai mệnh đề đều cụ thể nhưng vượt giới hạn hình thức: chính ở dòng
        // Khuyên, phụ cụ thể chuyển xuống thân chương ngay trước dòng Khuyên.
        const main = clauses[0];
        const secondary = clauses.slice(1).map(
          (c) => c.charAt(0).toUpperCase() + c.slice(1) + '.',
        );
        const alreadyPresent = secondary.some((s) =>
          c1Norm(current).includes(c1Norm(s.replace(/[.!?…]+$/u, ''))),
        );
        if (!alreadyPresent) {
          newLine = parsed.label + ': ' + main.charAt(0).toUpperCase() + main.slice(1) + '.';
          candLines = [...lines];
          candLines.splice(li, 1, ...secondary, newLine);
        }
      }
      if (!candLines) continue;
      const candText = candLines.join('\n');
      const accept = options?.accept
        ? options.accept(candText)
        : conclusionFixNonRegressing(current, candText, chapters, kind, { phase: options?.phase });
      if (!accept) continue;
      current = candText;
      repairedLines.push(newLine);
      applied = true;
    }
    if (!applied) break;
  }
  return { text: current, changed: repairedLines.length > 0, repairedLines };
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

export function stripQcNumberedPrefix(line: string): string {
  const tr = line.trim();
  const qcNumMatch = tr.match(/^\d+\.\s+([^:\n]+):\s*(.*)$/u);
  if (qcNumMatch) {
    const prefix = qcNumMatch[1].trim();
    const prefixWords = prefix.split(/\s+/).filter(Boolean);
    if (
      prefix.length <= 60 &&
      prefixWords.length > 0 &&
      prefixWords.length <= 10 &&
      !/[.!?…]/u.test(prefix) &&
      !/\[Nguồn:/iu.test(prefix)
    ) {
      return (qcNumMatch[2] ?? "").trim();
    }
  }
  if (/^\d+\.\s+/.test(tr)) {
    return tr.replace(/^\d+\.\s+/, "").trim();
  }
  return tr;
}

export function splitOrRewriteQcPalaceHeadingFragments(text: string): { text: string; changed: boolean } {
  const palaceTokens = Array.from(
    new Set([
      ...ALL_PALACE_NAMES,
      "Mệnh Cung",
      "Cung Mệnh",
      "Thân Cung",
      "Cung Thân",
      "Nô Bộc",
      "Mệnh",
      "Thân",
    ]),
  ).sort((a, b) => b.length - a.length);
  const palaceAlt = palaceTokens
    .map((p) => p.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const palaceTokRe = new RegExp("(?<!\\p{L})(?:" + palaceAlt + ")(?!\\p{L})", "iu");
  const headFragRe = new RegExp(
    "^((?:Cung\\s+)?(?:" +
      palaceAlt +
      ")(?:\\s*(?:,|và|&|/)\\s*(?:Cung\\s+)?(?:" +
      palaceAlt +
      "))*(?:\\s*\\([^)\\n]{1,40}\\))?)",
    "iu",
  );
  const lines = text.split(/\r?\n/);
  let changed = false;

  for (let li = 0; li < lines.length; li += 1) {
    const tr = lines[li].trim();
    const numM = tr.match(/^(\d+\.\s+)(.+)$/u);
    if (!numM) continue;
    const prefix = numM[1];
    const rest = numM[2].trim();
    if (/^(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại):/iu.test(rest)) continue;

    // Case A: explicit colon/dash separator after short palace head
    const sepM = rest.match(/^([^.!?\n:–—-]{2,80}?)\s*[:–—-]\s*(.+)$/u);
    if (sepM && palaceTokRe.test(sepM[1])) {
      const head = sepM[1].trim();
      const tail = sepM[2].trim();
      const headWords = head.replace(/\([^)]*\)/g, " ").trim().split(/\s+/).filter(Boolean);
      const nonPalaceWords = headWords.filter(
        (w) => !/^(?:cung|và|&|\/|-)$/iu.test(w) && !palaceTokRe.test(w),
      );
      const restWordsUpper = nonPalaceWords.every((w) => /^\p{Lu}/u.test(w));
      if (tail) {
        if (/^\p{Ll}/u.test(tail)) {
          const capTail = tail.charAt(0).toUpperCase() + tail.slice(1);
          lines[li] = prefix + capTail;
          changed = true;
          continue;
        }
        if (restWordsUpper && /^\p{Lu}/u.test(tail)) {
          lines[li] = prefix + head + ". " + tail;
          changed = true;
          continue;
        }
      }
    }

    // Case B: space-separated palace fragment followed by prose
    const hm = rest.match(headFragRe);
    if (hm) {
      const head = hm[1].trim();
      const tail = rest.slice(hm[0].length).trim();
      if (tail && countWords(tail) >= 4) {
        if (/^\p{Ll}/u.test(tail)) {
          const startsWithVerb = /^(?:có|đang|mang|giúp|khiến|tạo|là|gặp|chủ|cần|nên|dễ)\b/iu.test(tail);
          const rewritten = startsWithVerb
            ? "Định hướng chung " + tail
            : tail.charAt(0).toUpperCase() + tail.slice(1);
          lines[li] = prefix + rewritten;
          changed = true;
        } else if (/^\p{Lu}/u.test(tail)) {
          lines[li] = prefix + head + ". " + tail;
          changed = true;
        }
      }
    }
  }
  return { text: changed ? lines.join("\n") : text, changed };
}

const SUMMARY_RATIO_CAP_BY_KIND: Record<DossierSummaryKind, number> = {
  qc: 0.37,
  checklist: 0.16,
};

const QC_HARD_FACT_RE =
  /(?:thế mạnh|khá|trung bình|thế yếu|Hóa Lộc|Hóa Quyền|Hóa Khoa|Hóa Kỵ|tự hóa|mượn sao|Vô Chính Diệu)/iu;
const QC_CANCHI_RE =
  /\b(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)\s+(?:Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)\b/u;
const QC_YEAR_RANGE_RE =
  /\b\d{4}\s*[–—-]\s*\d{4}\b|\b\d{1,3}\s*[–—-]\s*\d{1,3}\s*tuổi\b/gu;

function escRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const QC_STAR_ONLY_RE = new RegExp(
  "(?<!\\p{L})(?:" + STAR_TOKENS_VI.map((t) => escRegExp(t.normalize("NFC"))).join("|") + ")(?!\\p{L})",
  "giu",
);
const QC_PALACE_ONLY_RE = new RegExp(
  "(?<!\\p{L})(?:" + PALACE_TOKENS_VI.map((t) => escRegExp(t.normalize("NFC"))).join("|") + ")(?!\\p{L})",
  "giu",
);
const QC_STAR_GROUP_SRC = STAR_TOKENS_VI.map((t) => escRegExp(t.normalize("NFC"))).join("|");

function extractHardFactPairs(s: string): {
  stars: string[];
  palaces: string[];
  huaPairs: string[];
  brightPairs: string[];
  tuHoaPairs: string[];
  canchi: string[];
  years: string[];
} {
  QC_STAR_ONLY_RE.lastIndex = 0;
  QC_PALACE_ONLY_RE.lastIndex = 0;
  const stars = Array.from(new Set((s.match(QC_STAR_ONLY_RE) ?? []).map((x) => x.normalize("NFC"))));
  const palaces = Array.from(new Set((s.match(QC_PALACE_ONLY_RE) ?? []).map((x) => x.normalize("NFC"))));
  const huaPairs: string[] = [];
  const brightPairs: string[] = [];
  const tuHoaPairs: string[] = [];
  for (const m of s.matchAll(new RegExp("(" + QC_STAR_GROUP_SRC + ")\\s*\\(([^)]*)\\)", "giu"))) {
    const h = m[2].match(/(?:Hóa\s+)?(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/iu);
    if (h) huaPairs.push(m[1] + "||" + h[1]);
    const b = m[2].match(/(thế mạnh|khá|trung bình|thế yếu)/iu);
    if (b) brightPairs.push(m[1] + "||" + b[1]);
  }
  for (const m of s.matchAll(
    new RegExp("(" + QC_STAR_GROUP_SRC + ")\\s+(?:\\([^)]*\\)\\s*)?tự hóa\\s+(Lộc|Quyền|Khoa|Kỵ)", "giu"),
  )) {
    tuHoaPairs.push(m[1] + "||" + m[2]);
  }
  for (const m of s.matchAll(/(?:Hóa\s+)?(Lộc|Quyền|Khoa|Kỵ)\s*\(([^)]*)\)/giu)) {
    QC_STAR_ONLY_RE.lastIndex = 0;
    const sm = m[2].match(QC_STAR_ONLY_RE);
    if (sm) huaPairs.push(sm[0] + "||" + m[1]);
  }
  const canchi = s.match(new RegExp(QC_CANCHI_RE.source, "gu")) ?? [];
  const years = s.match(QC_YEAR_RANGE_RE) ?? [];
  return { stars, palaces, huaPairs, brightPairs, tuHoaPairs, canchi, years };
}

function isPairAnchoredInText(pair: string, anchorText: string): boolean {
  const parts = pair.split("||");
  const star = parts[0] ?? "";
  const val = parts[1] ?? "";
  const ap = extractHardFactPairs(anchorText);
  if ([...ap.huaPairs, ...ap.brightPairs, ...ap.tuHoaPairs].some((p) => p.toLowerCase() === pair.toLowerCase())) {
    return true;
  }
  for (const sent of anchorText.split(/(?<=[.!?…])\s+/)) {
    if (new RegExp(escRegExp(star), "iu").test(sent) && new RegExp(escRegExp(val), "iu").test(sent)) {
      return true;
    }
  }
  return false;
}

function isSentenceFactAnchored(sent: string, anchorText: string): boolean {
  const hp = extractHardFactPairs(sent);
  const low = anchorText.toLowerCase();
  for (const st of hp.stars) if (!low.includes(st.toLowerCase())) return false;
  for (const p of hp.palaces) if (!low.includes(p.toLowerCase())) return false;
  for (const p of [...hp.huaPairs, ...hp.tuHoaPairs]) if (!isPairAnchoredInText(p, anchorText)) return false;
  for (const p of hp.brightPairs) if (!isPairAnchoredInText(p, anchorText)) return false;
  for (const c of hp.canchi) if (!low.includes(c.toLowerCase())) return false;
  for (const y of hp.years) if (!low.includes(y.toLowerCase().replace(/\s+/g, " "))) return false;
  return true;
}

function getNumberMultisetKey(text: string): string {
  return (text.match(/\d+(?:[.,]\d+)?/g) ?? []).sort().join("|");
}

function getSourceTagMultisetKey(text: string): string {
  return (text.match(/\[(?:Nguồn|KB):[^\]]+\]/giu) ?? []).map((t) => t.trim()).sort().join("|");
}

function getHardFactPairMultisetKey(text: string): string {
  const hp = extractHardFactPairs(text);
  const all = [
    ...hp.stars.map((x) => "s:" + x.toLowerCase()),
    ...hp.palaces.map((x) => "p:" + x.toLowerCase()),
    ...hp.huaPairs.map((x) => "h:" + x.toLowerCase()),
    ...hp.brightPairs.map((x) => "b:" + x.toLowerCase()),
    ...hp.tuHoaPairs.map((x) => "t:" + x.toLowerCase()),
    ...hp.canchi.map((x) => "c:" + x.toLowerCase()),
    ...hp.years.map((x) => "y:" + x.toLowerCase()),
  ];
  return all.sort().join("|");
}

export function applySummaryRatioFiller(
  inText: string,
  inAudit: SummaryAuditResult,
  chapters: ReadonlyArray<{ id: string; text: string }>,
  kind: DossierSummaryKind,
  maxWords: number,
  normalizeBody: (raw: string) => string = (x) => x,
  options?: { targetWords?: number },
): { text: string; audit: SummaryAuditResult; insertedCount: number } {
  const ratioCap = SUMMARY_RATIO_CAP_BY_KIND[kind];
  const targetWords = options?.targetWords;
  const needsRatio = (inAudit.starPalaceSentenceWordRatio ?? 0) > ratioCap;
  const needsWords = typeof targetWords === "number" && inAudit.wordCount < targetWords;
  if (!needsRatio && !needsWords) {
    return { text: inText, audit: inAudit, insertedCount: 0 };
  }
  const sectionId = kind === "qc" ? "quick_conclusion" : "horizon_10y";
  let curText = inText;
  let curAudit = inAudit;
  let insertedCount = 0;

  const findNumberedSectionRanges = (lines: string[]): Array<{ start: number; end: number }> => {
    const starts: number[] = [];
    let inAppendix = false;
    for (let i = 0; i < lines.length; i += 1) {
      const tr = lines[i].trim();
      if (/^##\s*Phụ lục\b/iu.test(tr) || /^>\s*📌/iu.test(tr)) {
        inAppendix = true;
        continue;
      }
      if (inAppendix) {
        if (/^##\s+(?!Phụ lục\b)/iu.test(tr)) inAppendix = false;
        else continue;
      }
      if (/^\d+\.\s+/.test(tr)) starts.push(i);
    }
    const ranges: Array<{ start: number; end: number }> = [];
    for (let s = 0; s < starts.length; s += 1) {
      const start = starts[s];
      let end = s + 1 < starts.length ? starts[s + 1] : lines.length;
      for (let k = start + 1; k < end; k += 1) {
        const kt = lines[k].trim();
        if (/^(?:\*\s*Lưu ý|##\s*Phụ lục|>\s*📌)/iu.test(kt)) {
          end = k;
          break;
        }
      }
      ranges.push({ start, end });
    }
    return ranges;
  };

  const findInsertLineIdx = (lines: string[], range: { start: number; end: number }): number => {
    for (let k = range.start + 1; k < range.end; k += 1) {
      if (/^(?:Khuyên|Tóm lại):/iu.test(lines[k].trim())) {
        return k;
      }
    }
    let lastContent = range.start + 1;
    for (let k = range.start + 1; k < range.end; k += 1) {
      if (lines[k].trim()) lastContent = k + 1;
    }
    return lastContent;
  };

  let fillerIdx = 0;
  const maxRounds = 3;
  const fillerDone = () =>
    (curAudit.starPalaceSentenceWordRatio ?? 0) <= ratioCap &&
    (typeof targetWords !== "number" || curAudit.wordCount >= targetWords);
  for (let round = 0; round < maxRounds; round += 1) {
    if (fillerDone()) break;
    const initRanges = findNumberedSectionRanges(curText.split(/\r?\n/));
    if (initRanges.length === 0) break;
    let addedInRound = 0;

    for (let secSlot = 0; secSlot < initRanges.length; secSlot += 1) {
      if (fillerDone()) break;
      const lines = curText.split(/\r?\n/);
      const ranges = findNumberedSectionRanges(lines);
      const range = ranges[secSlot];
      if (!range) continue;

      let chosenFiller: string | null = null;
      let tried = 0;
      while (tried < LIFE_FILLER_POOL.length) {
        const f = LIFE_FILLER_POOL[fillerIdx % LIFE_FILLER_POOL.length];
        fillerIdx += 1;
        tried += 1;
        if (curText.includes(f)) continue;
        if (curAudit.wordCount + countWords(f) > maxWords) continue;
        chosenFiller = f;
        break;
      }
      if (!chosenFiller) continue;

      const insertAt = findInsertLineIdx(lines, range);
      const nextLines = [...lines];
      nextLines.splice(insertAt, 0, chosenFiller);
      const candRaw = nextLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      const candText = applyCl00Normalize(normalizeBody(candRaw)).text;
      const candAudit = auditDossierSummaryText(candText, chapters, kind);
      const curProxyCount = auditProxyClarity(curText, { sectionId }).failedCount;
      const candProxyCount = auditProxyClarity(candText, { sectionId }).failedCount;

      const ratioProgress =
        (candAudit.starPalaceSentenceWordRatio ?? 1) < (curAudit.starPalaceSentenceWordRatio ?? 1) ||
        (typeof targetWords === "number" &&
          candAudit.wordCount > curAudit.wordCount &&
          (candAudit.starPalaceSentenceWordRatio ?? 1) <= ratioCap);
      if (
        ratioProgress &&
        candAudit.clarityIssueCount <= curAudit.clarityIssueCount &&
        candAudit.checklistViolations <= curAudit.checklistViolations &&
        countNumberedChecklistItems(candText) >= countNumberedChecklistItems(curText) &&
        candAudit.unmatchedSourceTokens.length <= curAudit.unmatchedSourceTokens.length &&
        candProxyCount <= curProxyCount &&
        (candAudit.r03Violations ?? 0) <= (curAudit.r03Violations ?? 0) &&
        candAudit.wordCount <= maxWords
      ) {
        curText = candText;
        curAudit = candAudit;
        insertedCount += 1;
        addedInRound += 1;
      }
    }
    if (addedInRound === 0) break;
  }

  if (insertedCount > 0) {
    console.info(
      "[dossier-summary] Applied ratio filler (" +
        kind +
        "): inserted=" +
        insertedCount +
        ", ratio=" +
        (inAudit.starPalaceSentenceWordRatio ?? 0).toFixed(4) +
        "->" +
        (curAudit.starPalaceSentenceWordRatio ?? 0).toFixed(4),
    );
  }
  return { text: curText, audit: curAudit, insertedCount };
}

/**
 * Gói 1 mục 2: trần tường minh cho QC/checklist. Trước Pha 7 tối đa
 * ky 2 + clarity 2 + band 2 + ratio 1 + proxy 2 = 9 lượt logic;
 * Pha 7 (≤2) nằm trong trần 11 logic / 22 API thật, không +2 ngoài trần.
 */
export const MAX_SUMMARY_LLM_CALLS = 11;
export const MAX_SUMMARY_API_CALLS = 22;
export const SUMMARY_PHA7_MAX_TURNS = 2;

export async function convergeDossierSummaryBand(params: {
  initialText: string;
  chapters: ReadonlyArray<{ id: string; text: string }>;
  kind: DossierSummaryKind;
  systemInstruction: string;
  normalizeBody: (raw: string) => string;
  generateRewrite: (
    prompt: string,
    systemInstruction: string,
    opts?: {
      /** Ngân sách API thật còn lại của summary (trần 22 cộng failover). */
      apiCallBudgetRemaining?: number;
      /** Lượt structured-output QC/ch.8: schema/mime/temperature/maxContinuations=0. */
      structured?: {
        responseSchema: Record<string, unknown>;
        responseMimeType: string;
        temperature: number;
        maxContinuations: number;
        model: string;
      };
    },
  ) => Promise<string | { text: string | null; modelUsed?: string | null; apiCalls?: number } | null>;
}): Promise<{
  text: string;
  audit: SummaryAuditResult;
  metrics?: {
    proxyFailedBefore: number;
    proxyFailedAfter: number;
    phaseCallCounts: { ratio: number; proxy: number };
    llmCallCount?: number;
    apiCallCount?: number;
    conclusionReuse?: ConclusionReuseTrace[];
    vagueConclusionCount?: number;
    clRewriteAudit?: Array<{
      round: number;
      targetIds: string[];
      overflowTargetIds: string[];
      modelUsed: string | null;
      outcome: string;
      insertions?: Array<{ targetId: string; domainId?: string; variantId?: string }>;
      warnings?: string[];
      cuts?: Array<{ targetId: string; rules: string[] }>;
    }>;
    clOverflowTargetCount?: number;
  };
}> {
  const band =
    params.kind === 'qc'
      ? DOSSIER_V3_WORD_BANDS.quick_conclusion
      : DOSSIER_V3_WORD_BANDS.chapter_8;
  let currentText = applyNominalizedDocFix(
    applyCl00Normalize(params.normalizeBody(params.initialText)).text,
  ).text;
  let currentAudit = auditDossierSummaryText(currentText, params.chapters, params.kind);
  const clRewriteAudit: Array<{
    round: number;
    targetIds: string[];
    overflowTargetIds: string[];
    modelUsed: string | null;
    outcome: string;
    insertions?: Array<{ targetId: string; domainId?: string; variantId?: string }>;
    warnings?: string[];
    cuts?: Array<{ targetId: string; rules: string[] }>;
  }> = [];
  let clOverflowTargetCount = 0;
  let summaryLlmCallCount = 0;
  let summaryApiCallCount = 0;
  const callGenerateRewrite = async (
    prompt: string,
    opts?: Parameters<typeof params.generateRewrite>[2],
  ): Promise<{ text: string | null; modelUsed: string | null }> => {
    if (
      summaryLlmCallCount >= MAX_SUMMARY_LLM_CALLS ||
      summaryApiCallCount >= MAX_SUMMARY_API_CALLS
    ) {
      return { text: null, modelUsed: null };
    }
    summaryLlmCallCount += 1;
    const raw = await params.generateRewrite(prompt, params.systemInstruction, {
      ...opts,
      apiCallBudgetRemaining: MAX_SUMMARY_API_CALLS - summaryApiCallCount,
    });
    if (raw && typeof raw === 'object') {
      summaryApiCallCount +=
        typeof raw.apiCalls === 'number' && Number.isFinite(raw.apiCalls) && raw.apiCalls >= 0
          ? Math.floor(raw.apiCalls)
          : 1;
      return { text: raw.text ?? null, modelUsed: raw.modelUsed ?? null };
    }
    summaryApiCallCount += 1;
    return { text: raw ?? null, modelUsed: null };
  };

  const summarySectionOpts = { sectionId: params.kind === "qc" ? "quick_conclusion" : "horizon_10y" };
  // Đột biến sau structured (trim/hội tụ dải từ/fallback): chỉ nhận khi đa
  // tập vi phạm CL không xấu đi sau lint toàn văn (đăng ký mục 1.5).
  const initialProxyFailedCount = auditProxyClarity(currentText, summarySectionOpts).failedCount;
  const clMultisetOk = (beforeText: string, afterText: string): boolean =>
    violationMultisetNonRegressing(
      lintClarity(beforeText, summarySectionOpts).violations,
      lintClarity(afterText, summarySectionOpts).violations,
    ).ok;
  const bandDist = (wc: number) => (wc < band.min ? band.min - wc : wc > band.max ? wc - band.max : 0);
  // QC cũng chạy sửa CL mô tả trước các bước hội tụ có thể thay câu gốc.
  if (params.kind === 'qc') {
    const fix = applyCl03DescriptiveFix(currentText, summarySectionOpts.sectionId);
    if (fix.fixes.length > 0 && fix.fixes.every((f) => f.route === 'idiom')) {
      const candidate = applyCl00Normalize(params.normalizeBody(fix.text)).text;
      const audit = auditDossierSummaryText(candidate, params.chapters, params.kind);
      if (clMultisetOk(currentText, candidate) &&
          audit.clarityIssueCount <= currentAudit.clarityIssueCount &&
          audit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
          audit.kyViolations <= currentAudit.kyViolations &&
          bandDist(audit.wordCount) <= bandDist(currentAudit.wordCount) + 60) {
        currentText = candidate;
        currentAudit = audit;
        clRewriteAudit.push({ round: 0, targetIds: fix.fixes.map((f) => f.targetId), overflowTargetIds: [], modelUsed: null, outcome: 'cl03_fix_' + fix.fixes.length });
      }
    }
  }
  const markerNorm = normalizePalaceConclusionMarkers(currentText);
  if (markerNorm.changed) {
    const candText = applyCl00Normalize(params.normalizeBody(markerNorm.text)).text;
    const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
    const curProxy = auditProxyClarity(currentText, summarySectionOpts).failedCount;
    const candProxy = auditProxyClarity(candText, summarySectionOpts).failedCount;
    const improved =
      (candAudit.r03Violations ?? 0) < (currentAudit.r03Violations ?? 0) ||
      candAudit.clarityIssueCount < currentAudit.clarityIssueCount;
    const nonRegressing =
      candAudit.clarityIssueCount <= currentAudit.clarityIssueCount &&
      candProxy <= curProxy &&
      candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
      candAudit.kyViolations <= currentAudit.kyViolations &&
      candAudit.checklistViolations <= currentAudit.checklistViolations &&
      bandDist(candAudit.wordCount) <= bandDist(currentAudit.wordCount);
    if (improved && nonRegressing) {
      currentText = candText;
      currentAudit = candAudit;
    }
  }

  const applyHorizon10yCanCuCompact = () => {
    if (params.kind !== 'checklist') return;
    const comp = compactHorizon10yCanCuLines(currentText);
    if (!comp.changed) return;
    const candText = applyCl00Normalize(params.normalizeBody(comp.text)).text;
    const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
    if (
      candAudit.clarityIssueCount <= currentAudit.clarityIssueCount &&
      candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
      candAudit.checklistViolations <= currentAudit.checklistViolations &&
      (candAudit.starPalaceSentenceWordRatio ?? 1) <= (currentAudit.starPalaceSentenceWordRatio ?? 1)
    ) {
      currentText = candText;
      currentAudit = candAudit;
    }
  };
  applyHorizon10yCanCuCompact();

  // Gói C C-1: C-S1 tái dùng câu chương nguồn + C-S2 pha xác định, áp sớm và
  // cuối với giới hạn/vết lũy kế; chấp nhận theo tập lỗi danh tính trên văn cuối.
  const conclusionReuseState = createConclusionReuseState();
  const runConclusionFixes = (phase: 'early' | 'late') => {
    const acceptNormalized = (candRaw: string): boolean => {
      const candText = applyCl00Normalize(params.normalizeBody(candRaw)).text;
      return conclusionFixNonRegressing(currentText, candText, params.chapters, params.kind, { phase });
    };
    const stateSnapshot = {
      usedBySource: new Map(conclusionReuseState.usedBySource),
      total: conclusionReuseState.total,
      traceLength: conclusionReuseState.trace.length,
    };
    const reuse = applyConclusionSourceReuse(currentText, params.chapters, params.kind, {
      state: conclusionReuseState,
      phase,
      accept: acceptNormalized,
    });
    if (reuse.changed) {
      const candText = applyCl00Normalize(params.normalizeBody(reuse.text)).text;
      if (conclusionFixNonRegressing(currentText, candText, params.chapters, params.kind, { phase })) {
        currentText = candText;
        currentAudit = auditDossierSummaryText(currentText, params.chapters, params.kind);
      } else {
        conclusionReuseState.usedBySource = stateSnapshot.usedBySource;
        conclusionReuseState.total = stateSnapshot.total;
        conclusionReuseState.trace.length = stateSnapshot.traceLength;
      }
    }
    const excludeBodies = new Set(
      conclusionReuseState.trace.map((t) =>
        c1Norm(parseConclusionLine(t.replacementLine)?.body ?? t.replacementLine),
      ),
    );
    const oneAction = repairConclusionOneAction(currentText, params.chapters, params.kind, {
      phase,
      accept: acceptNormalized,
      excludeBodies,
    });
    if (oneAction.changed) {
      const candText = applyCl00Normalize(params.normalizeBody(oneAction.text)).text;
      if (conclusionFixNonRegressing(currentText, candText, params.chapters, params.kind, { phase })) {
        currentText = candText;
        currentAudit = auditDossierSummaryText(currentText, params.chapters, params.kind);
      }
    }
  };
  runConclusionFixes('early');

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

    const rawKyRewrite = (await callGenerateRewrite(kyPrompt)).text;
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
        candidateRaw = replaceSentencePreservingPunct(candidateRaw, orig, rep).text;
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

  // Gói C mục 6.1/6.3–6.5: pha sửa CL theo câu cho QC/ch.8 tương đương Pha 5
  // chương — tối đa 2 vòng, target (offset, occurrence) + ID ổn định, hai
  // khuôn CL-03/CL-08, nhận theo đa tập vi phạm + diff whitelist + bảo toàn
  // token dự kiện; vượt trần target ghi audit, không bỏ lặng.
  let prevClFeedback: string[] = [];
  for (let clRound = 1; clRound <= 2 && currentAudit.clarityIssueCount > 0; clRound += 1) {
    const sectionId = params.kind === 'qc' ? 'quick_conclusion' : 'horizon_10y';
    const clRes = lintClarity(currentText, { sectionId });
    const built = buildClRewriteTargets(currentText, clRes.violations, { maxTargets: 12 });
    const targets = built.targets;
    if (built.overflow.length > 0) {
      clOverflowTargetCount += built.overflow.length;
      console.info(
        '[dossier-summary] CL target overflow (' + params.kind + ' round ' + clRound + '): ' +
          built.overflow.map((t) => t.id).join(','),
      );
    }
    if (targets.length === 0) break;

    const contextFor = (t: (typeof targets)[number]): string => {
      const loc = locateSentenceOccurrence(currentText, t.sentence, t.occurrenceIndex);
      if (!loc) return '';
      const paraStart = currentText.lastIndexOf('\n\n', loc.start);
      const paraEnd = currentText.indexOf('\n\n', loc.start + loc.length);
      const para = currentText
        .slice(paraStart < 0 ? 0 : paraStart + 2, paraEnd < 0 ? currentText.length : paraEnd)
        .replace(/\s+/g, ' ')
        .trim();
      return para.length > 360 ? para.slice(0, 360) + '…' : para;
    };
    // Dedupe trong từng mục theo khóa chuẩn hóa (bảng phủ cổng QC+ch.8):
    // câu trùng nhiều occurrence chỉ hỏi model một item, bản render áp cho
    // từng occurrence qua pipeline nhận; phơi nhiễm vẫn đếm đủ target.
    const uniqueTargets: typeof targets = [];
    const seenSentenceKeys = new Set<string>();
    for (const t of targets) {
      const key = normalizeClSentenceKey(t.sentence);
      if (seenSentenceKeys.has(key)) continue;
      seenSentenceKeys.add(key);
      uniqueTargets.push(t);
    }
    const bankState = cl08BankStateInText(currentText);
    const structuredTargets = uniqueTargets.map((t) =>
      structuredTargetFromClTarget(t, contextFor(t), sectionId, {
        isBulletLine: targetIsBulletLine(currentText, t.sentence, t.occurrenceIndex),
        bankInsertionsInChapter: bankState.count,
        usedBankVariantIds: bankState.usedVariantIds,
      }),
    );
    // CL-08-B: bank 0 lượt LLM; chỉ advice + thiếu miền enum gọi model.
    // Lỗi model/parse tính vòng cho target cần model, bank vẫn áp.
    let structuredPayload: { advice: never[]; manifestations: never[] } | Extract<ReturnType<typeof parseStructuredClPayload>, { ok: true }>['payload'] =
      { advice: [], manifestations: [] };
    let modelUsed: string | null = null;
    let modelFailureCode: string | null = null;
    if (structuredTargetsNeedingModel(structuredTargets).length > 0) {
      const clPrompt = buildStructuredClPrompt({
        sectionLabel: params.kind === 'qc' ? 'Kết Luận Nhanh (QC)' : 'Chương 8 (Checklist)',
        sectionId,
        targets: structuredTargets,
        feedback: prevClFeedback,
      });
      const rewriteResult = await callGenerateRewrite(clPrompt, {
        structured: {
          responseSchema: buildStructuredClSchema(),
          responseMimeType: 'application/json',
          temperature: STRUCTURED_CL_TEMPERATURE,
          maxContinuations: 0,
          model: STRUCTURED_CL_REPAIR_MODEL,
        },
      });
      modelUsed = rewriteResult.modelUsed;
      const rawClRewrite = rewriteResult.text;
      if (!rawClRewrite || !rawClRewrite.trim()) {
        modelFailureCode = 'json_parse';
      } else {
        const parsedStructured = parseStructuredClPayload(rawClRewrite);
        if (!parsedStructured.ok) modelFailureCode = parsedStructured.code;
        else structuredPayload = parsedStructured.payload;
      }
    }
    const auditInsertions: Array<{ targetId: string; domainId?: string; variantId?: string }> = [];
    const auditWarnings: string[] = [];
    const resolutionBySentenceKey = new Map<
      string,
      { rendered: string | null; codes: string[]; kind: 'advice' | 'manifestation'; milestone: string }
    >();
    for (const resolution of resolveStructuredPayload(structuredPayload, structuredTargets)) {
      const uniqueTarget = uniqueTargets.find((t) => t.id === resolution.id);
      if (!uniqueTarget) continue;
      for (const w of resolution.warnings) auditWarnings.push(resolution.id + ':' + w);
      if (resolution.ok && resolution.insertedSentence) {
        auditInsertions.push({
          targetId: resolution.id,
          domainId: resolution.domainId,
          variantId: resolution.variantId,
        });
      }
      resolutionBySentenceKey.set(normalizeClSentenceKey(uniqueTarget.sentence), {
        rendered: resolution.ok ? resolution.rendered : null,
        codes: resolution.codes,
        kind: resolution.kind,
        milestone:
          resolution.kind === 'advice' && resolution.item && 'milestone' in resolution.item
            ? resolution.item.milestone
            : '',
      });
    }
    let appliedInRound = 0;
    const appliedBySentenceKey = new Map<string, number>();
    const nextClFeedback: string[] = [];
    for (const target of targets) {
      const resolution = resolutionBySentenceKey.get(normalizeClSentenceKey(target.sentence));
      const rep = resolution?.rendered?.trim();
      const reject = (feedback: string) => nextClFeedback.push('[' + target.id + '] ' + feedback);
      if (!rep) {
        const baseCodes = resolution?.codes ?? ['item_missing'];
        const codes =
          modelFailureCode && baseCodes.includes('item_missing')
            ? [modelFailureCode]
            : baseCodes;
        nextClFeedback.push(structuredFeedbackLine(target.id, codes));
        continue;
      }
      if (
        resolution?.kind === 'manifestation' &&
        cl08BankStateInText(currentText).count >= 3
      ) {
        nextClFeedback.push(structuredFeedbackLine(target.id, ['bank_cap_exceeded']));
        continue;
      }
      if (rep === target.sentence) {
        reject('Không đổi — hãy điền trường structured theo schema.');
        continue;
      }
      if (
        resolution?.kind === 'manifestation' &&
        !rep.startsWith(target.sentence.replace(/[.!?…]+$/u, ''))
      ) {
        reject('Bị loại (manifestation không giữ nguyên câu gốc) — chỉ chèn câu biểu hiện sau câu gốc.');
        continue;
      }
      if (target.isConclusionLine && rep.includes(';')) {
        reject('Bị loại (dấu chấm phẩy trong dòng Khuyên/Tóm lại) — chỉ một hành động, một đối tượng, một mốc.');
        continue;
      }
      const factCheck = structuredFactTokensPreserved(
        target.sentence,
        rep,
        resolution?.milestone ?? '',
      );
      if (!factCheck.ok) {
        reject('Bị loại (lệch token dự kiện: ' + [...factCheck.missing, ...factCheck.extra].join(', ') + ') — giữ nguyên năm/số/thẻ nguồn/sao/cung/Hóa/hướng.');
        continue;
      }
      // Mục 6.3: cấm readerProxyPass làm cổng nhận manifestation CL-08;
      // advice vẫn qua proxy.
      if (resolution?.kind !== 'manifestation') {
        const proxyChk = readerProxyPass(rep, { isConclusionLine: target.isConclusionLine });
        if (!proxyChk.passed) {
          reject('Bị loại (' + (proxyChk.reason ?? 'proxy_failed') + ') — động từ hành vi cụ thể + tân ngữ đời sống + mốc số/đơn vị.');
          continue;
        }
      }
      // Câu trùng đã áp occurrence trước thì occurrence còn lại dịch xuống.
      const sentenceKey = normalizeClSentenceKey(target.sentence);
      const effectiveOccurrence =
        target.occurrenceIndex - (appliedBySentenceKey.get(sentenceKey) ?? 0);
      const splice = replaceSentenceAtOccurrence(currentText, target.sentence, effectiveOccurrence, rep);
      if (!splice.replaced || !diffWhitelistOk(currentText, splice.text, splice.start, splice.length, rep)) {
        reject('Bị loại (diff ngoài span câu đích hoặc không định vị được occurrence) — chỉ sửa đúng câu đích.');
        continue;
      }
      const candText = applyCl00Normalize(params.normalizeBody(splice.text)).text;
      const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
      const multiset = violationMultisetNonRegressing(
        lintClarity(currentText, { sectionId }).violations,
        lintClarity(candText, { sectionId }).violations,
      );
      const checklistOk =
        params.kind !== 'checklist' ||
        (candAudit.checklistViolations <= currentAudit.checklistViolations &&
          countNumberedChecklistItems(candText) >= countNumberedChecklistItems(currentText));
      if (
        multiset.ok &&
        multiset.removedCount > 0 &&
        candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
        candAudit.kyViolations <= currentAudit.kyViolations &&
        checklistOk
      ) {
        currentText = candText;
        currentAudit = candAudit;
        appliedInRound += 1;
        appliedBySentenceKey.set(sentenceKey, (appliedBySentenceKey.get(sentenceKey) ?? 0) + 1);
      } else {
        reject(
          'Bị loại sau cổng (' +
            (!multiset.ok ? 'lỗi mới ' + multiset.newViolations.join('+') : 'không giảm vi phạm') +
            ') — giữ sạch CL và không phát sinh lỗi mới.',
        );
      }
    }
    clRewriteAudit.push({
      round: clRound,
      targetIds: targets.map((t) => t.id),
      overflowTargetIds: built.overflow.map((t) => t.id),
      modelUsed,
      outcome: 'applied_' + appliedInRound,
      ...(auditInsertions.length > 0 ? { insertions: auditInsertions } : {}),
      ...(auditWarnings.length > 0 ? { warnings: auditWarnings } : {}),
    });
    prevClFeedback = nextClFeedback;
    if (appliedInRound === 0 && clRound >= 2) break;
  }
  // Chu kỳ mới panel mục 1: cắt câu CL-08 QC/ch.8 sau 2 vòng structured,
  // rào Khuyên/Tóm lại/Căn cứ/bullet/dự kiện duy nhất trong applyCl08Cuts;
  // nhận khi audit không xấu đi + band khoảng cách không tăng quá 8 từ.
  if (currentAudit.clarityIssueCount > 0) {
    const sectionId = params.kind === 'qc' ? 'quick_conclusion' : 'horizon_10y';
    const cutResult = applyCl08Cuts(currentText, sectionId);
    if (cutResult.cuts.length > 0 && cutResult.text !== currentText) {
      const candText = applyCl00Normalize(params.normalizeBody(cutResult.text)).text;
      const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
      if (
        candAudit.clarityIssueCount < currentAudit.clarityIssueCount &&
        candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
        candAudit.kyViolations <= currentAudit.kyViolations &&
        clarityErrorsNonRegressing(currentText, candText, params.kind) &&
        clMultisetOk(currentText, candText) &&
        bandDist(candAudit.wordCount) <= bandDist(currentAudit.wordCount) + 60
      ) {
        currentText = candText;
        currentAudit = candAudit;
        clRewriteAudit.push({
          round: 2,
          targetIds: cutResult.cuts.map((c) => c.targetId),
          overflowTargetIds: [],
          modelUsed: null,
          outcome: 'cl08_cut_' + cutResult.cuts.length,
          cuts: cutResult.cuts.map((c) => ({ targetId: c.targetId, rules: c.rules })),
        });
      }
    }
  }
  // Chu kỳ tiếp run5 panel 5/5: CL-03/CL-05 câu mô tả QC/ch.8.
  if (currentAudit.clarityIssueCount > 0) {
    const sectionId = params.kind === 'qc' ? 'quick_conclusion' : 'horizon_10y';
    const fixResult = applyCl03DescriptiveFix(currentText, sectionId);
    if (fixResult.fixes.length > 0 && fixResult.text !== currentText) {
      const candText = applyCl00Normalize(params.normalizeBody(fixResult.text)).text;
      const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
      if (
        candAudit.clarityIssueCount < currentAudit.clarityIssueCount &&
        candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
        candAudit.kyViolations <= currentAudit.kyViolations &&
        clarityErrorsNonRegressing(currentText, candText, params.kind) &&
        clMultisetOk(currentText, candText) &&
        bandDist(candAudit.wordCount) <= bandDist(currentAudit.wordCount) + 60
      ) {
        currentText = candText;
        currentAudit = candAudit;
        clRewriteAudit.push({
          round: 2,
          targetIds: fixResult.fixes.map((c) => c.targetId),
          overflowTargetIds: [],
          modelUsed: null,
          outcome: 'cl03_fix_' + fixResult.fixes.length,
          cuts: fixResult.fixes.map((c) => ({ targetId: c.targetId, rules: c.rules })),
        });
      }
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
        fbAudit.kyViolations <= currentAudit.kyViolations &&
        clarityErrorsNonRegressing(currentText, fbText, params.kind) &&
        clMultisetOk(currentText, fbText)
      ) {
        currentText = fbText;
        currentAudit = fbAudit;
      }
    }
  }

  const maxTries = currentAudit.wordCount >= band.min && currentAudit.wordCount <= band.max ? 0 : 2;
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
          '- Cắt câu lặp ý và giải thích dài dòng; câu khuyên <= 35 từ; số lượng/thời lượng viết dạng chữ số. Khuyên/Tóm lại khóa mẫu: một hành động + một đối tượng + một mốc số/đơn vị, tối đa 20 từ; cấm chấm phẩy nối hai hành động; cấm động từ chung chung gắn mốc bề mặt.',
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
          '- Câu khuyên <= 35 từ. Khuyên/Tóm lại khóa mẫu: một hành động + một đối tượng + một mốc số/đơn vị, tối đa 20 từ; cấm chấm phẩy nối hai hành động; cấm động từ chung chung gắn mốc bề mặt.',
          '',
          '--- BẢN HIỆN TẠI ---',
          currentText,
        ].join('\n');

    const rawRewrite = (await callGenerateRewrite(rewritePrompt)).text;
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
      // Hội tụ dải từ sau structured: đa tập CL không xấu đi (mục 1.5).
      clMultisetOk(currentText, candText) &&
      candAudit.clarityIssueCount <= currentAudit.clarityIssueCount &&
      candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
      candAudit.kyViolations <= currentAudit.kyViolations &&
      checklistPreserved
    ) {
      currentText = candText;
      currentAudit = candAudit;
    }
  }


  const trimSummaryToBand = (
    inText: string,
    inAudit: SummaryAuditResult,
  ): { text: string; audit: SummaryAuditResult } => {
    if (inAudit.wordCount <= band.max) return { text: inText, audit: inAudit };
    const starPalaceRe = buildTokenRegex(STAR_PALACE_TOKENS_VI);
    const proxyOpts = { sectionId: params.kind === "qc" ? "quick_conclusion" : "horizon_10y" };
    const chapterAnchorText = params.chapters
      .map((c) =>
        c.text
          .split(/\r?\n/)
          .filter(
            (l) =>
              /^(?:#{1,6}\s|\d+\.\s|(?:[-*]\s*)?(?:Căn cứ|Căn cứ ngắn):)/iu.test(l.trim()) ||
              /(?:Căn cứ|Căn cứ ngắn):/iu.test(l),
          )
          .join(" "),
      )
      .join(" ");

    const rawLines = inText.split(/\r?\n/);
    const linePrefixes: string[] = [];
    const lineSentences: Array<string[] | null> = [];
    const lineSectionIds: number[] = [];
    const lineIsWitnessFallback: boolean[] = [];
    const sentInfos: Array<{
      lineIdx: number;
      sentIdx: number;
      sec: number;
      sent: string;
      words: number;
      hasStar: boolean;
      hasHard: boolean;
      hasTag: boolean;
      isWitness: boolean;
    }> = [];
    const candidates: Array<{
      lineIdx: number;
      sentIdx: number;
      sec: number;
      sent: string;
      words: number;
      priority: number;
      hasStar: boolean;
      hasHard: boolean;
      isWitness: boolean;
    }> = [];
    let skipCanCuTrim = false;
    let curSectionIdx = 0;

    for (let li = 0; li < rawLines.length; li += 1) {
      const trimmed = rawLines[li].trim();
      if (!trimmed) {
        skipCanCuTrim = false;
        linePrefixes.push("");
        lineSentences.push(null);
        lineSectionIds.push(curSectionIdx);
        lineIsWitnessFallback.push(false);
        continue;
      }
      if (skipCanCuTrim) {
        linePrefixes.push("");
        lineSentences.push(null);
        lineSectionIds.push(curSectionIdx);
        lineIsWitnessFallback.push(true);
        continue;
      }
      if (/^(?:Căn cứ|Căn cứ ngắn):\s*$/iu.test(trimmed)) {
        skipCanCuTrim = true;
        linePrefixes.push("");
        lineSentences.push(null);
        lineSectionIds.push(curSectionIdx);
        lineIsWitnessFallback.push(true);
        continue;
      }
      const numM = trimmed.match(/^(\d+\.\s+)(.+)$/u);
      if (numM) curSectionIdx += 1;
      const isPureShortHeading =
        (/^\d+\.\s+/.test(trimmed) &&
          trimmed.split(/\s+/).length <= 14 &&
          ![".", "!", "?", "…"].includes(trimmed.slice(-1))) ||
        (params.kind !== "qc" && /^\d+\.\s*Cung\s+/iu.test(trimmed));
      const isExcludedLine =
        /^#{1,6}\s/.test(trimmed) ||
        isPureShortHeading ||
        /^\*\*[^*\n]+\*\*:?\s*$/u.test(trimmed) ||
        /^\|/.test(trimmed) ||
        /^(?:Căn cứ|Căn cứ ngắn|Tóm lại|Khuyên):/iu.test(trimmed);
      if (isExcludedLine) {
        linePrefixes.push("");
        lineSentences.push(null);
        lineSectionIds.push(curSectionIdx);
        lineIsWitnessFallback.push(/^(?:Căn cứ|Căn cứ ngắn):/iu.test(trimmed));
        continue;
      }
      const linePrefix = numM ? numM[1] : "";
      const bodyToSplit = numM ? numM[2].trim() : trimmed;
      linePrefixes.push(linePrefix);
      lineSectionIds.push(curSectionIdx);
      lineIsWitnessFallback.push(false);

      const maskedTags: string[] = [];
      const safeLine = bodyToSplit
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

      const isTitleFrag0 =
        sents.length >= 2 &&
        countWords(sents[0]) <= 12 &&
        (/^(?:Cung\s+)?(?:Mệnh|Phụ Mẫu|Phúc Đức|Điền Trạch|Quan Lộc|Giao Hữu|Nô Bộc|Thiên Di|Tật Ách|Tài Bạch|Tử Nữ|Phu Thê|Huynh Đệ)/iu.test(
          sents[0],
        ) ||
          !/[.!?…]$/u.test(sents[0]));
      const firstProseSi = isTitleFrag0 ? 1 : numM ? 0 : -1;

      let inAdvisorySegment = false;
      for (let si = 0; si < sents.length; si += 1) {
        const s = sents[si];
        starPalaceRe.lastIndex = 0;
        const hasStar = starPalaceRe.test(s);
        const wc = countWords(s);
        const hasHard = QC_HARD_FACT_RE.test(s) || QC_CANCHI_RE.test(s);
        const hasTag = /\[(?:Nguồn|KB):/iu.test(s);
        const isWitness =
          /^(?:Căn cứ|Căn cứ ngắn):/iu.test(s) ||
          (/^[A-ZÀ-Ỹ][^:.]{0,30}:\s/u.test(s) && hasStar && wc <= 16) ||
          (hasStar && wc <= 12 && QC_HARD_FACT_RE.test(s) && !/đương số/iu.test(s));

        sentInfos.push({
          lineIdx: li,
          sentIdx: si,
          sec: curSectionIdx,
          sent: s,
          words: wc,
          hasStar,
          hasHard,
          hasTag,
          isWitness,
        });

        if (/^(?:Khuyên|Tóm lại|Căn cứ|Căn cứ ngắn):/iu.test(s.trim())) {
          inAdvisorySegment = true;
          continue;
        }
        if (inAdvisorySegment) continue;
        if (si === 0 && (isTitleFrag0 || /^(?:[-*•])\s+/.test(trimmed))) continue;
        // B6-fix12h15: tagged prose sentences may trim when their hard facts
        // are anchored in the source chapters (QC items whose only prose
        // sentences carry [Nguồn:] tags otherwise leave no trim candidates,
        // live15 An QC 521w / Saint QC 472w).
        if (hasTag && !isSentenceFactAnchored(s, chapterAnchorText)) continue;
        // B6-fix12h15: QC items often have a single tagged prose sentence;
        // protecting it leaves no trim candidates. The per-section
        // ">=1 prose sentence >=8w" guard below already protects viability.
        if (si === firstProseSi && params.kind !== "qc") continue;
        if (params.kind !== "qc" && hasHard) continue;
        if (wc < 2) continue;

        candidates.push({
          lineIdx: li,
          sentIdx: si,
          sec: curSectionIdx,
          sent: s,
          words: wc,
          priority: 0,
          hasStar,
          hasHard,
          isWitness,
        });
      }
    }

    const normDupSent = (s: string) =>
      s
        .replace(/^(?:Khuyên|Tóm lại):\s*/iu, "")
        .replace(/\[(?:Nguồn|KB):[^\]]+\]/giu, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
    const dupCounts = new Map<string, number>();
    for (const info of sentInfos) {
      const k = normDupSent(info.sent);
      dupCounts.set(k, (dupCounts.get(k) ?? 0) + 1);
    }

    const removedKeys = new Set<string>();
    const keptTextSec = (sec: number, exclKey?: string): string => {
      const parts: string[] = [];
      for (let li = 0; li < rawLines.length; li += 1) {
        if (lineSectionIds[li] !== sec) continue;
        const sents = lineSentences[li];
        if (!sents) {
          if (lineIsWitnessFallback[li]) parts.push(rawLines[li]);
          continue;
        }
        for (let si = 0; si < sents.length; si += 1) {
          const key = li + ":" + si;
          if (key === exclKey || removedKeys.has(key)) continue;
          parts.push(sents[si]);
        }
      }
      return parts.join(" ");
    };
    const witnessCountSec = (sec: number, exclKey?: string): number => {
      let cnt = 0;
      for (let li = 0; li < rawLines.length; li += 1) {
        if (lineSectionIds[li] === sec && lineIsWitnessFallback[li]) cnt += 1;
      }
      for (const info of sentInfos) {
        if (info.sec !== sec || !info.isWitness) continue;
        const key = info.lineIdx + ":" + info.sentIdx;
        if (key === exclKey || removedKeys.has(key)) continue;
        cnt += 1;
      }
      return cnt;
    };
    const secWords = (sec: number, exclKey?: string): number => {
      let total = 0;
      for (let li = 0; li < rawLines.length; li += 1) {
        if (lineSectionIds[li] !== sec) continue;
        const sents = lineSentences[li];
        if (!sents) {
          if (rawLines[li].trim()) total += countWords(rawLines[li]);
          continue;
        }
        for (let si = 0; si < sents.length; si += 1) {
          const key = li + ":" + si;
          if (key === exclKey || removedKeys.has(key)) continue;
          total += countWords(sents[si]);
        }
      }
      return total;
    };

    const filteredCandidates = candidates.filter((cand) => {
      if (params.kind !== "qc") return true;
      const key = cand.lineIdx + ":" + cand.sentIdx;
      if (cand.isWitness) {
        return witnessCountSec(cand.sec) >= 2 && isSentenceFactAnchored(cand.sent, chapterAnchorText + " " + keptTextSec(cand.sec, key));
      }
      if (cand.hasStar || cand.hasHard) {
        return isSentenceFactAnchored(cand.sent, chapterAnchorText + " " + keptTextSec(cand.sec, key));
      }
      return true;
    });

    for (const cand of filteredCandidates) {
      const hasDigit = /\d/.test(cand.sent);
      const hasActionVerb = readerProxyPass(cand.sent, { isConclusionLine: false }).passed;
      if (params.kind === "qc") {
        const isDup = (dupCounts.get(normDupSent(cand.sent)) ?? 0) >= 2;
        cand.priority = cand.hasStar && !cand.isWitness ? 0 : cand.isWitness ? 1 : isDup ? 2 : 3;
      } else {
        const prioritizeStarTrim =
          (inAudit.starPalaceSentenceWordRatio ?? 0) > STAR_PALACE_RATIO_THRESHOLDS.quick_conclusion;
        cand.priority = prioritizeStarTrim
          ? cand.hasStar
            ? 0
            : hasDigit
              ? 2
              : 1
          : cand.hasStar || hasDigit
            ? 1
            : !hasActionVerb
              ? 0
              : 0;
      }
    }

    filteredCandidates.sort((a, b) => (a.priority - b.priority) || (b.words - a.words));
    let trimText = inText;
    let trimAudit = inAudit;
    let trimProxyFailed = auditProxyClarity(trimText, proxyOpts).failedCount;
    let trimmedCount = 0;
    const kindRatioCap = SUMMARY_RATIO_CAP_BY_KIND[params.kind];

    for (const cand of filteredCandidates) {
      if (trimAudit.wordCount <= band.max) break;
      const candKey = cand.lineIdx + ":" + cand.sentIdx;

      if (params.kind === "qc" && cand.sec > 0) {
        if (cand.isWitness && witnessCountSec(cand.sec, candKey) < 1) continue;
        if (
          (cand.hasStar || cand.hasHard) &&
          !isSentenceFactAnchored(cand.sent, chapterAnchorText + " " + keptTextSec(cand.sec, candKey))
        ) {
          continue;
        }
        if (secWords(cand.sec, candKey) < 45) continue;
      }

      removedKeys.add(candKey);

      // Protect >= 1 prose sentence >= 8 words per numbered section in QC
      if (params.kind === "qc" && cand.sec > 0) {
        let hasGe8 = false;
        for (let li = 0; li < rawLines.length; li += 1) {
          if (lineSectionIds[li] !== cand.sec) continue;
          const sents = lineSentences[li];
          if (!sents) continue;
          for (let si = 0; si < sents.length; si += 1) {
            if (removedKeys.has(li + ":" + si)) continue;
            if (countWords(sents[si]) >= 8) {
              hasGe8 = true;
              break;
            }
          }
          if (hasGe8) break;
        }
        if (!hasGe8) {
          removedKeys.delete(candKey);
          continue;
        }
      }

      const rebuiltLines: string[] = [];
      for (let li = 0; li < rawLines.length; li += 1) {
        const sents = lineSentences[li];
        if (!sents) {
          rebuiltLines.push(rawLines[li]);
          continue;
        }
        const kept = sents.filter((_, si) => !removedKeys.has(li + ":" + si));
        if (kept.length > 0) {
          rebuiltLines.push((linePrefixes[li] ?? "") + kept.join(" "));
        }
      }
      const candText = rebuiltLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
      const candProxyFailed = auditProxyClarity(candText, proxyOpts).failedCount;
      const checklistPreserved =
        params.kind !== "checklist" ||
        (candAudit.checklistViolations <= trimAudit.checklistViolations &&
          countNumberedChecklistItems(candText) >= countNumberedChecklistItems(trimText));
      const candRatio = candAudit.starPalaceSentenceWordRatio ?? 0;
      const trimRatio = trimAudit.starPalaceSentenceWordRatio ?? 1;
      const ratioOk =
        params.kind === "qc"
          ? cand.hasStar
            ? candRatio <= trimRatio
            : candRatio <= kindRatioCap
          : candRatio <= kindRatioCap || candRatio <= trimRatio;
      if (
        // Trim sau structured: đa tập CL không xấu đi (mục 1.5).
        violationMultisetNonRegressing(
          lintClarity(trimText, proxyOpts).violations,
          lintClarity(candText, proxyOpts).violations,
        ).ok &&
        candAudit.clarityIssueCount <= trimAudit.clarityIssueCount &&
        candAudit.unmatchedSourceTokens.length <= trimAudit.unmatchedSourceTokens.length &&
        candAudit.kyViolations <= trimAudit.kyViolations &&
        (candAudit.r03Violations ?? 0) <= (trimAudit.r03Violations ?? 0) &&
        candProxyFailed <= trimProxyFailed &&
        checklistPreserved &&
        ratioOk &&
        candAudit.wordCount < trimAudit.wordCount
      ) {
        trimText = candText;
        trimAudit = candAudit;
        trimProxyFailed = candProxyFailed;
        trimmedCount += 1;
      } else {
        removedKeys.delete(candKey);
      }
    }

    if (trimmedCount > 0 && trimAudit.wordCount < inAudit.wordCount) {
      return { text: trimText, audit: trimAudit };
    }
    return { text: inText, audit: inAudit };
  };
  if (params.kind !== "qc") {
    const preTrimRes = trimSummaryToBand(currentText, currentAudit);
    currentText = preTrimRes.text;
    currentAudit = preTrimRes.audit;
    applyHorizon10yCanCuCompact();
    const chkFillRes = applySummaryRatioFiller(
      currentText,
      currentAudit,
      params.chapters,
      params.kind,
      band.max,
      params.normalizeBody,
      { targetWords: Math.floor((band.min + band.max) / 2) },
    );
    if (chkFillRes.insertedCount > 0) {
      currentText = chkFillRes.text;
      currentAudit = chkFillRes.audit;
      const postChkTrim = trimSummaryToBand(currentText, currentAudit);
      currentText = postChkTrim.text;
      currentAudit = postChkTrim.audit;
    }
  }
  const qcRatioCap = STAR_PALACE_RATIO_THRESHOLDS.quick_conclusion;
  const qcPhaseCallCounts = { ratio: 0, proxy: 0 };
  let qcProxyFailedBefore = initialProxyFailedCount;
  let qcProxyFailedAfter = 0;
  if (params.kind === "qc") {
    // 1. Normalize broken Can Cu lines in QC before split/ratio target collection
    const normalizeBrokenQcCanCu = (txt: string): string => {
      const lines = txt.split(/\r?\n/);
      const out: string[] = [];
      for (let li = 0; li < lines.length; li += 1) {
        const tr = lines[li].trim();
        if (/^(?:[-*]\s*)?(?:Căn cứ|Căn cứ ngắn):\s*$/iu.test(tr) && li + 1 < lines.length) {
          let nextIdx = li + 1;
          while (nextIdx < lines.length && !lines[nextIdx].trim()) nextIdx += 1;
          if (
            nextIdx < lines.length &&
            !/^(?:#{1,6}\s|\d+\.\s|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|>|\|)/iu.test(lines[nextIdx].trim())
          ) {
            out.push(tr + " " + lines[nextIdx].trim());
            li = nextIdx;
            continue;
          }
        }
        out.push(lines[li]);
      }
      return out.join("\n");
    };
    const normBroken = normalizeBrokenQcCanCu(currentText);
    if (normBroken !== currentText) {
      const normAudit = auditDossierSummaryText(normBroken, params.chapters, params.kind);
      if (normAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length) {
        currentText = normBroken;
        currentAudit = normAudit;
      }
    }

    // 2a. Split palace heading fragments / rewrite lowercase-continuing palace prose
    const splitHeadRes = splitOrRewriteQcPalaceHeadingFragments(currentText);
    if (splitHeadRes.changed) {
      const headText = applyCl00Normalize(params.normalizeBody(splitHeadRes.text)).text;
      const headAudit = auditDossierSummaryText(headText, params.chapters, params.kind);
      if (
        headAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
        headAudit.kyViolations <= currentAudit.kyViolations
      ) {
        currentText = headText;
        currentAudit = headAudit;
      }
    }

    // S6 step 1: Prose sentence split for QC (S5 acceptance: numbers, tags, fact-pairs, ratio<, CL/proxy/r03<=)
    const runQcDeterministicSplitPass = (useS6RatioAccept: boolean) => {
      const starPalaceRe = buildTokenRegex(STAR_PALACE_TOKENS_VI);
      const qcLines = currentText.split(/\r?\n/);
      let curProxyCount = auditProxyClarity(currentText, { sectionId: "quick_conclusion" }).failedCount;
      for (const rawLine of qcLines) {
        const tr = rawLine.trim();
        if (!tr || /^(?:#{1,6}\s|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|>|\|)/iu.test(tr)) continue;
        const stripped = stripQcNumberedPrefix(tr);
        if (!stripped) continue;
        const sents = splitSentences(stripped);
        for (const s of sents) {
          const orig = s.trim();
          if (!orig || countWords(orig) < 6) continue;
          if (/^(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại):/iu.test(orig)) continue;
          starPalaceRe.lastIndex = 0;
          if (!starPalaceRe.test(orig)) continue;
          let rep: string | null = null;
          const r1 = splitGeneralLifeVerbOrCommaDeterministic(orig);
          if (r1.changed && r1.text.trim() !== orig) rep = r1.text.trim();
          if (!rep) {
            const r2 = shortenPureStarListingDeterministic(orig);
            if (r2.changed && r2.text.trim() !== orig) rep = r2.text.trim();
          }
          if (!rep || !currentText.includes(orig)) continue;
          if (getNumberMultisetKey(orig) !== getNumberMultisetKey(rep)) continue;
          if (getSourceTagMultisetKey(orig) !== getSourceTagMultisetKey(rep)) continue;
          if (getHardFactPairMultisetKey(orig) !== getHardFactPairMultisetKey(rep)) continue;
          const candRaw = replaceSentencePreservingPunct(currentText, orig, rep).text;
          const candText = applyCl00Normalize(params.normalizeBody(candRaw)).text;
          const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
          const candProxyCount = auditProxyClarity(candText, { sectionId: "quick_conclusion" }).failedCount;
          const candRatio = candAudit.starPalaceSentenceWordRatio ?? 1;
          const curRatio = currentAudit.starPalaceSentenceWordRatio ?? 1;
          const ratioAccept = useS6RatioAccept
            ? (candAudit.wordCount < currentAudit.wordCount && candRatio <= qcRatioCap) || candRatio < curRatio
            : candRatio < curRatio;
          if (
            ratioAccept &&
            candAudit.clarityIssueCount <= currentAudit.clarityIssueCount &&
            candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
            candAudit.kyViolations <= currentAudit.kyViolations &&
            (candAudit.r03Violations ?? 0) <= (currentAudit.r03Violations ?? 0) &&
            candProxyCount <= curProxyCount
          ) {
            currentText = candText;
            currentAudit = candAudit;
            curProxyCount = candProxyCount;
          }
        }
      }
    };
    runQcDeterministicSplitPass(false);

    // S6 step 2: Trim neo before ratio phase
    {
      const preRatioTrimRes = trimSummaryToBand(currentText, currentAudit);
      currentText = preRatioTrimRes.text;
      currentAudit = preRatioTrimRes.audit;
    }

    // S6 step 3: Deterministic ratio shorten/split when (words > max && ratio > 0.30) || ratio > cap
    const shouldRunQcRatioPhase = (aud: SummaryAuditResult): boolean =>
      (aud.starPalaceSentenceWordRatio ?? 0) > qcRatioCap ||
      (aud.wordCount > band.max && (aud.starPalaceSentenceWordRatio ?? 0) > 0.30);

    if (shouldRunQcRatioPhase(currentAudit)) {
      runQcDeterministicSplitPass(true);
      const midDetTrimRes = trimSummaryToBand(currentText, currentAudit);
      currentText = midDetTrimRes.text;
      currentAudit = midDetTrimRes.audit;
    }

    let prevQcRatioFeedback: string[] = [];
    for (
      let qcRatioTry = 1;
      qcRatioTry <= 3 && shouldRunQcRatioPhase(currentAudit);
      qcRatioTry += 1
    ) {
      const starPalaceRe = buildTokenRegex(STAR_PALACE_TOKENS_VI);
      const rawLines = currentText.split(/\r?\n/);
      const ratioTargets: string[] = [];
      for (const ln of rawLines) {
        let tr = ln.trim();
        if (!tr || /^(?:#{1,6}\s|Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại|>|\|)/iu.test(tr)) continue;
        tr = stripQcNumberedPrefix(tr);
        if (!tr) continue;
        for (const s of splitSentences(tr)) {
          const st = s.trim();
          if (!st || countWords(st) < 6) continue;
          if (/^(?:Căn cứ|Căn cứ ngắn|Khuyên|Tóm lại):/iu.test(st)) continue;
          starPalaceRe.lastIndex = 0;
          if (starPalaceRe.test(st)) {
            ratioTargets.push(st);
            if (ratioTargets.length >= 12) break;
          }
        }
        if (ratioTargets.length >= 12) break;
      }
      if (ratioTargets.length === 0) break;
      const hadPrevFeedback = prevQcRatioFeedback.length > 0;
      const ratioPrompt = [
        "[GIẢM TỈ LỆ TÊN SAO/CUNG TRONG KẾT LUẬN NHANH (<= " + qcRatioCap + ")]:",
        "Hãy viết lại CHỈ các câu dưới đây sang ngôn ngữ đời sống (công việc, tiền bạc, gia đình, sức khỏe), BỎ tên sao và tên cung:",
        "- Giữ nguyên ý nghĩa, con số, mốc thời gian, động từ hành vi cụ thể và thẻ [Nguồn: ...] / [KB:...].",
        "- Mỗi câu <= 35 từ, đạt chuẩn rõ nghĩa (CL-01..CL-07).",
        "- Trả về đúng thứ tự theo định dạng [1] ..., [2] ...:",
        ...(hadPrevFeedback
          ? ["", "[PHẢN HỒI LỖI LƯỢT TRƯỚC — HÃY SỬA ĐÚNG CÁC LỖI NÀY]:", ...prevQcRatioFeedback]
          : []),
        "",
        ...ratioTargets.map((s, idx) => "[" + (idx + 1) + "] " + s),
      ].join("\n");
      qcPhaseCallCounts.ratio += 1;
      const rawRatio = (await callGenerateRewrite(ratioPrompt)).text;
      if (!rawRatio || !rawRatio.trim()) break;
      const cleanedR = rawRatio.replace(/^```[a-zA-Z]*\s*|```$/g, "").trim();
      const lineItems = new Map<number, string>();
      const itemRe = /^\[(\d+)\]\s*(.+)$/gm;
      let m: RegExpExecArray | null;
      while ((m = itemRe.exec(cleanedR)) !== null) {
        const idxNum = Number(m[1]);
        const body = m[2].trim();
        if (idxNum >= 1 && idxNum <= ratioTargets.length && body) lineItems.set(idxNum, body);
      }
      if (lineItems.size === 0) {
        prevQcRatioFeedback = ratioTargets.map(
          (_t, idx) => `[${idx + 1}] Không nhận được dòng viết lại hợp lệ — trả đúng định dạng [${idx + 1}] ...`,
        );
        continue;
      }
      let appliedInTurn = 0;
      const nextQcRatioFeedback: string[] = [];
      for (let i = 0; i < ratioTargets.length; i += 1) {
        const repRaw = lineItems.get(i + 1)?.trim();
        const orig = ratioTargets[i];
        if (!repRaw || repRaw === orig || !currentText.includes(orig)) {
          nextQcRatioFeedback.push(`[${i + 1}] Bỏ trống hoặc không đổi — hãy viết lại bằng ngôn ngữ đời sống.`);
          continue;
        }
        const tagRes = restoreMissingSourceTags(orig, repRaw);
        if (!tagRes.text) {
          nextQcRatioFeedback.push(`[${i + 1}] Bị loại (bịa thẻ [Nguồn:...]) — chỉ giữ thẻ gốc.`);
          continue;
        }
        let rep = tagRes.text;
        const origNums = (orig.match(/\d+(?:[.,]\d+)?/g) ?? []).sort();
        const repNums = (rep.match(/\d+(?:[.,]\d+)?/g) ?? []).sort();
        if (origNums.join("|") !== repNums.join("|")) {
          nextQcRatioFeedback.push(`[${i + 1}] Bị loại (lệch con số) — giữ nguyên toàn bộ số từ câu gốc.`);
          continue;
        }
        const origKbTags = (orig.match(/\[KB:[^\]]*\]/giu) ?? []).sort();
        const repKbTags = (rep.match(/\[KB:[^\]]*\]/giu) ?? []).sort();
        if (origKbTags.join("|") !== repKbTags.join("|")) {
          nextQcRatioFeedback.push(`[${i + 1}] Bị loại (lệch thẻ [KB:...]) — giữ nguyên thẻ gốc.`);
          continue;
        }
        const candRaw = replaceSentencePreservingPunct(currentText, orig, rep).text;
        const candText = applyCl00Normalize(params.normalizeBody(candRaw)).text;
        const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
        const candRatio = candAudit.starPalaceSentenceWordRatio ?? 1;
        const curRatio = currentAudit.starPalaceSentenceWordRatio ?? 1;
        const s6RatioOk = (candAudit.wordCount < currentAudit.wordCount && candRatio <= qcRatioCap) || candRatio < curRatio;
        const bandOk = candAudit.wordCount < currentAudit.wordCount || candAudit.wordCount <= band.max;
        const reasons: string[] = [];
        if (!s6RatioOk) reasons.push("ratio_not_reduced");
        if (candAudit.clarityIssueCount > currentAudit.clarityIssueCount) reasons.push("clarity");
        // Đột biến tỉ lệ sau structured: đa tập CL không xấu đi (mục 1.5).
        if (!clMultisetOk(currentText, candText)) reasons.push("cl_multiset");
        if (candAudit.unmatchedSourceTokens.length > currentAudit.unmatchedSourceTokens.length) reasons.push("unmatched_source");
        if (candAudit.kyViolations > currentAudit.kyViolations) reasons.push("ky");
        if ((candAudit.r03Violations ?? 0) > (currentAudit.r03Violations ?? 0)) reasons.push("r03");
        if (!bandOk) reasons.push("band");
        if (reasons.length === 0) {
          currentText = candText;
          currentAudit = candAudit;
          appliedInTurn += 1;
        } else {
          nextQcRatioFeedback.push(`[${i + 1}] Bị loại (${reasons.join("+")}) — bỏ tên sao/cung, giữ gọn từ và không thêm lỗi CL.`);
        }
      }
      prevQcRatioFeedback = nextQcRatioFeedback;
      if (appliedInTurn === 0 && prevQcRatioFeedback.length === 0) break;
    }

    // 3. Strip brightness from QC Can Cu keeping Hua parens + CanChi
    {
      const compQc = compactQcCanCuBrightness(currentText);
      if (compQc.changed) {
        const compText = applyCl00Normalize(params.normalizeBody(compQc.text)).text;
        const compAudit = auditDossierSummaryText(compText, params.chapters, params.kind);
        if (
          compAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
          compAudit.kyViolations <= currentAudit.kyViolations &&
          (compAudit.starPalaceSentenceWordRatio ?? 1) <= (currentAudit.starPalaceSentenceWordRatio ?? 1)
        ) {
          currentText = compText;
          currentAudit = compAudit;
        }
      }
    }

    // 4. Trim QC after ratio rewrite & Can Cu compact
    {
      const midTrimRes = trimSummaryToBand(currentText, currentAudit);
      currentText = midTrimRes.text;
      currentAudit = midTrimRes.audit;
    }

    // 5. Proxy clarity repair for QC (per-sentence deterministic + up to 2 LLM turns + post-LLM fallback)
    const qcSectionOpts = { sectionId: "quick_conclusion" };
    const qcProxyInit = auditProxyClarity(currentText, qcSectionOpts);
    const usedQcProxyTemplates = new Set<string>();
    const runQcProxyDetPass = () => {
      const curP = auditProxyClarity(currentText, qcSectionOpts);
      for (const pf of curP.failedSentences) {
        const rep = repairProxySentenceDeterministic(pf.sentence, {
          isConclusionLine: pf.isConclusionLine,
          sectionId: "quick_conclusion",
          usedTemplates: usedQcProxyTemplates,
          chapterText: currentText,
        });
        if (!rep || rep === pf.sentence || !currentText.includes(pf.sentence)) continue;
        let detText = applyCl00Normalize(params.normalizeBody(replaceSentencePreservingPunct(currentText, pf.sentence, rep).text)).text;
        let detAudit = auditDossierSummaryText(detText, params.chapters, params.kind);
        if (detAudit.wordCount > band.max) {
          const trimmedDet = trimSummaryToBand(detText, detAudit);
          if (trimmedDet.audit.wordCount <= band.max) {
            detText = trimmedDet.text;
            detAudit = trimmedDet.audit;
          }
        }
        const ratioCapOk =
          (detAudit.starPalaceSentenceWordRatio ?? 1) <=
          Math.max(qcRatioCap, currentAudit.starPalaceSentenceWordRatio ?? 0);
        const bandOk = detAudit.wordCount <= band.max || detAudit.wordCount <= currentAudit.wordCount + 8;
        if (
          detAudit.clarityIssueCount <= currentAudit.clarityIssueCount &&
          detAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
          detAudit.kyViolations <= currentAudit.kyViolations &&
          (detAudit.r03Violations ?? 0) <= (currentAudit.r03Violations ?? 0) &&
          ratioCapOk &&
          bandOk &&
          clarityErrorsNonRegressing(currentText, detText, params.kind)
        ) {
          currentText = detText;
          currentAudit = detAudit;
        }
      }
    };
    if (qcProxyInit.failedCount > 0) {
      runQcProxyDetPass();
    }
    for (let qcProxyTry = 1; qcProxyTry <= 2; qcProxyTry += 1) {
      const qcProxyCur = auditProxyClarity(currentText, qcSectionOpts);
      if (qcProxyCur.failedCount === 0) break;
      const cl08SentenceKeys = new Set(
        lintClarity(currentText, qcSectionOpts)
          .violations.filter((v) => v.rule === 'CL-08')
          .map((v) => v.sentence.trim()),
      );
      const proxyEligible = qcProxyCur.failedSentences.filter(
        (t) => !cl08SentenceKeys.has(t.sentence.trim()),
      );
      if (proxyEligible.length > 12) clOverflowTargetCount += proxyEligible.length - 12;
      const targets = proxyEligible.slice(0, 12);
      if (targets.length === 0) break;
      // Proxy QC cũng đi structured-output slot Khuyên như Pha 5/CL loop:
      // item JSON theo ID, render xác định, không văn tự do.
      const proxyBuilt = buildClRewriteTargets(
        currentText,
        targets.map((t) => ({
          rule: 'PROXY' as never,
          sentence: t.sentence,
          reason: t.reason,
          severity: 'error' as const,
        })),
        { maxTargets: 12 },
      );
      const proxyStructuredTargets = proxyBuilt.targets.map((t) =>
        structuredTargetFromClTarget(t, '', 'quick_conclusion'),
      );
      const proxyPrompt = buildStructuredClPrompt({
        sectionLabel: 'Kết Luận Nhanh (QC) — câu hành động đời sống',
        sectionId: 'quick_conclusion',
        targets: proxyStructuredTargets,
      });
      qcPhaseCallCounts.proxy += 1;
      const rawProxy = (
        await callGenerateRewrite(proxyPrompt, {
          structured: {
            responseSchema: buildStructuredClSchema(),
            responseMimeType: 'application/json',
            temperature: STRUCTURED_CL_TEMPERATURE,
            maxContinuations: 0,
            model: STRUCTURED_CL_REPAIR_MODEL,
          },
        })
      ).text;
      if (!rawProxy || !rawProxy.trim()) break;
      const parsedProxy = parseStructuredClPayload(rawProxy);
      if (!parsedProxy.ok) break;
      const lineItems = new Map<string, string>();
      for (const resolution of resolveStructuredPayload(
        parsedProxy.payload,
        proxyStructuredTargets,
      )) {
        const builtTarget = proxyBuilt.targets.find((t) => t.id === resolution.id);
        if (builtTarget && resolution.ok && resolution.rendered) {
          lineItems.set(normalizeClSentenceKey(builtTarget.sentence), resolution.rendered);
        }
      }
      let appliedAny = false;
      for (let i = 0; i < targets.length; i += 1) {
        const rep = lineItems.get(normalizeClSentenceKey(targets[i].sentence));
        const orig = targets[i].sentence;
        if (!rep || !currentText.includes(orig)) continue;
        if (!readerProxyPass(rep, { isConclusionLine: targets[i].isConclusionLine }).passed) continue;
        if (
          lintClarity(rep, { ...qcSectionOpts, disabledRules: new Set(['CL-08' as const]) })
            .violations.length > 0
        )
          continue;
        const candText = applyCl00Normalize(params.normalizeBody(replaceSentencePreservingPunct(currentText, orig, rep).text)).text;
        const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
        const ratioCapOk =
          (candAudit.starPalaceSentenceWordRatio ?? 1) <=
          Math.max(qcRatioCap, currentAudit.starPalaceSentenceWordRatio ?? 0);
        const bandOk = candAudit.wordCount <= band.max || candAudit.wordCount <= currentAudit.wordCount + 8;
        if (
          candAudit.clarityIssueCount <= currentAudit.clarityIssueCount &&
          candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
          candAudit.kyViolations <= currentAudit.kyViolations &&
          (candAudit.r03Violations ?? 0) <= (currentAudit.r03Violations ?? 0) &&
          ratioCapOk &&
          bandOk &&
          clarityErrorsNonRegressing(currentText, candText, params.kind) &&
          clMultisetOk(currentText, candText)
        ) {
          currentText = candText;
          currentAudit = candAudit;
          appliedAny = true;
        }
      }
      if (!appliedAny) break;
    }
    if (auditProxyClarity(currentText, qcSectionOpts).failedCount > 0) {
      runQcProxyDetPass();
    }
    qcProxyFailedAfter = auditProxyClarity(currentText, qcSectionOpts).failedCount;

    if ((currentAudit.r03Violations ?? 0) > 0) {
      const r03Res = repairR03Deterministic(currentText);
      if (r03Res.changed) {
        const r03Text = applyCl00Normalize(params.normalizeBody(r03Res.text)).text;
        const r03Audit = auditDossierSummaryText(r03Text, params.chapters, params.kind);
        if (
          (r03Audit.r03Violations ?? 0) < (currentAudit.r03Violations ?? 0) &&
          r03Audit.clarityIssueCount <= currentAudit.clarityIssueCount &&
          r03Audit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
          r03Audit.kyViolations <= currentAudit.kyViolations
        ) {
          currentText = r03Text;
          currentAudit = r03Audit;
        }
      }
    }

    const qcFillRes = applySummaryRatioFiller(
      currentText,
      currentAudit,
      params.chapters,
      params.kind,
      band.max,
      params.normalizeBody,
      { targetWords: Math.floor((band.min + band.max) / 2) },
    );
    if (qcFillRes.insertedCount > 0) {
      currentText = qcFillRes.text;
      currentAudit = qcFillRes.audit;
    }

    // Re-run trim after QC ratio + proxy + filler
    const postTrimRes = trimSummaryToBand(currentText, currentAudit);
    currentText = postTrimRes.text;
    currentAudit = postTrimRes.audit;

    // Proxy repairs rejected earlier for band headroom may fit after trim.
    if (auditProxyClarity(currentText, qcSectionOpts).failedCount > 0) {
      runQcProxyDetPass();
      const postProxyTrimRes = trimSummaryToBand(currentText, currentAudit);
      currentText = postProxyTrimRes.text;
      currentAudit = postProxyTrimRes.audit;
      qcProxyFailedAfter = auditProxyClarity(currentText, qcSectionOpts).failedCount;
    }
  } else if (params.kind === 'checklist') {
    const chkSectionOpts = { sectionId: 'horizon_10y' };
    const chkRatioCap = STAR_PALACE_RATIO_THRESHOLDS.horizon_10y;
    const chkProxyInit = auditProxyClarity(currentText, chkSectionOpts);
    let curChkProxyCount = chkProxyInit.failedCount;
    const usedChkProxyTemplates = new Set<string>();
    if (chkProxyInit.failedCount > 0) {
      for (const pf of chkProxyInit.failedSentences) {
        const rep = repairProxySentenceDeterministic(pf.sentence, {
          isConclusionLine: pf.isConclusionLine,
          sectionId: 'horizon_10y',
          usedTemplates: usedChkProxyTemplates,
          chapterText: currentText,
        });
        if (!rep || rep === pf.sentence) continue;
        const repRes = replaceSentencePreservingPunct(currentText, pf.sentence, rep);
        if (!repRes.replaced) continue;
        const detText = applyCl00Normalize(params.normalizeBody(repRes.text)).text;
        const detAudit = auditDossierSummaryText(detText, params.chapters, params.kind);
        const postProxyCount = auditProxyClarity(detText, chkSectionOpts).failedCount;
        const checklistOk =
          detAudit.checklistViolations <= currentAudit.checklistViolations &&
          countNumberedChecklistItems(detText) >= countNumberedChecklistItems(currentText);
        const ratioCapOk =
          (detAudit.starPalaceSentenceWordRatio ?? 1) <=
          Math.max(chkRatioCap, currentAudit.starPalaceSentenceWordRatio ?? 0);
        const bandOk =
          (detAudit.wordCount <= band.max || detAudit.wordCount <= currentAudit.wordCount + 8) &&
          (currentAudit.wordCount < band.min || detAudit.wordCount >= band.min);
        if (
          postProxyCount < curChkProxyCount &&
          checklistOk &&
          detAudit.clarityIssueCount <= currentAudit.clarityIssueCount &&
          detAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
          detAudit.kyViolations <= currentAudit.kyViolations &&
          (detAudit.r03Violations ?? 0) <= (currentAudit.r03Violations ?? 0) &&
          ratioCapOk &&
          bandOk &&
          clarityErrorsNonRegressing(currentText, detText, params.kind)
        ) {
          currentText = detText;
          currentAudit = detAudit;
          curChkProxyCount = postProxyCount;
        }
      }
    }
    qcProxyFailedAfter = auditProxyClarity(currentText, chkSectionOpts).failedCount;
  }

  // Final marker normalization: LLM rewrite rounds can reintroduce dangling
  // Tóm lại/Khuyên markers after the initial pass (live13 An QC).
  const finalMarkerNorm = normalizePalaceConclusionMarkers(currentText);
  if (finalMarkerNorm.changed) {
    let candText = applyCl00Normalize(params.normalizeBody(finalMarkerNorm.text)).text;
    // B6-fix12h19: splitting a joined Tóm lại+Khuyên line can expose a
    // standalone conclusion sentence that now fails CL/proxy; repair those
    // sentences deterministically before judging the marker candidate.
    const markerRepairTemplates = new Set<string>();
    for (let mrRound = 0; mrRound < 4; mrRound += 1) {
      const mrProxy = auditProxyClarity(candText, summarySectionOpts);
      const mrCl = lintClarity(candText, summarySectionOpts).violations;
      if (mrProxy.failedCount === 0 && mrCl.length === 0) break;
      const mrTargets = new Map<string, { sentence: string; isConclusionLine: boolean }>();
      for (const f of mrProxy.failedSentences) mrTargets.set(f.sentence.trim(), { sentence: f.sentence.trim(), isConclusionLine: f.isConclusionLine });
      for (const v of mrCl) {
        const s = v.sentence.trim();
        if (s && !mrTargets.has(s)) mrTargets.set(s, { sentence: s, isConclusionLine: /^(?:Khuyên|Tóm lại):/iu.test(s) });
      }
      let mrChanged = false;
      for (const t of mrTargets.values()) {
        const rep = repairProxySentenceDeterministic(t.sentence, {
          isConclusionLine: t.isConclusionLine,
          sectionId: summarySectionOpts.sectionId,
          usedTemplates: markerRepairTemplates,
          chapterText: candText,
        });
        if (rep && candText.includes(t.sentence)) {
          candText = candText.replace(t.sentence, rep.replace(/[.!?…]+$/u, ""));
          mrChanged = true;
        }
      }
      if (!mrChanged) break;
    }
    const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
    const curProxy = auditProxyClarity(currentText, summarySectionOpts).failedCount;
    const candProxy = auditProxyClarity(candText, summarySectionOpts).failedCount;
    const improved =
      (candAudit.r03Violations ?? 0) < (currentAudit.r03Violations ?? 0) ||
      candAudit.clarityIssueCount < currentAudit.clarityIssueCount ||
      candProxy < curProxy;
    const nonRegressing =
      candAudit.clarityIssueCount <= currentAudit.clarityIssueCount &&
      candProxy <= curProxy &&
      candAudit.unmatchedSourceTokens.length <= currentAudit.unmatchedSourceTokens.length &&
      candAudit.kyViolations <= currentAudit.kyViolations &&
      candAudit.checklistViolations <= currentAudit.checklistViolations &&
      bandDist(candAudit.wordCount) <= bandDist(currentAudit.wordCount);
    if (improved && nonRegressing) {
      currentText = candText;
      currentAudit = candAudit;
      qcProxyFailedAfter = candProxy;
    }
  }

  const dotFixed = currentText.replace(/(?<!\.)\.\.(?!\.)/g, ".");
  if (dotFixed !== currentText) {
    currentText = dotFixed;
    currentAudit = auditDossierSummaryText(currentText, params.chapters, params.kind);
  }

  // C-1 điểm áp cuối: bắt pha LLM viết lại làm dòng kết luận mơ hồ trở lại.
  runConclusionFixes('late');
  currentAudit = auditDossierSummaryText(currentText, params.chapters, params.kind);

  // Pha 7 (panel chiến lược run27 b+d): QC/checklist còn trượt ratio/câu
  // dài sau filler (hết chỗ band) thì giảm tử số đích danh: tách xác định
  // trước, repair model tối đa 2 lượt, nhận chỉ khi ratio giảm và không
  // hồi quy clarity/token lạ/Kỵ/checklist/mơ hồ/band/proxy.
  {
    const ratioCap =
      params.kind === 'qc'
        ? STAR_PALACE_RATIO_THRESHOLDS.quick_conclusion
        : STAR_PALACE_RATIO_THRESHOLDS.horizon_10y;
    const gateAcceptSummary = (candText: string): boolean => {
      if (!candText || candText === currentText) return false;
      const candAudit = auditDossierSummaryText(candText, params.chapters, params.kind);
      const ratioProgress =
        (candAudit.starPalaceSentenceWordRatio ?? 1) <
        (currentAudit.starPalaceSentenceWordRatio ?? 1) - 0.0001;
      if (!ratioProgress && !candAudit.passed) return false;
      if (candAudit.clarityIssueCount > currentAudit.clarityIssueCount) return false;
      if (candAudit.unmatchedSourceTokens.length > currentAudit.unmatchedSourceTokens.length) return false;
      if (candAudit.kyViolations > currentAudit.kyViolations) return false;
      if (candAudit.checklistViolations > currentAudit.checklistViolations) return false;
      if ((candAudit.vagueConclusionCount ?? 0) > (currentAudit.vagueConclusionCount ?? 0)) return false;
      if ((candAudit.r03Violations ?? 0) > (currentAudit.r03Violations ?? 0)) return false;
      if (bandDist(candAudit.wordCount) > bandDist(currentAudit.wordCount)) return false;
      if (
        auditProxyClarity(candText, summarySectionOpts).failedCount >
        auditProxyClarity(currentText, summarySectionOpts).failedCount
      )
        return false;
      currentText = candText;
      currentAudit = candAudit;
      return true;
    };
    const summaryTargets = () =>
      collectGateTargets({
        text: currentText,
        ratioExceeded:
          (currentAudit.starPalaceSentenceWordRatio ?? 0) > ratioCap,
      });
    const gate7Eligible =
      !currentAudit.passed &&
      currentAudit.clarityIssueCount === 0 &&
      currentAudit.unmatchedSourceTokens.length === 0 &&
      currentAudit.kyViolations === 0 &&
      currentAudit.checklistViolations === 0 &&
      (currentAudit.vagueConclusionCount ?? 0) === 0 &&
      bandDist(currentAudit.wordCount) === 0 &&
      (currentAudit.starPalaceSentenceWordRatio ?? 0) > ratioCap;
    if (gate7Eligible) {
      for (let round = 0; round < 3 && !currentAudit.passed; round += 1) {
        let progressed = false;
        for (const t of summaryTargets()) {
          const cand = deterministicSplitCandidate(t.sentence);
          if (!cand || !currentText.includes(t.sentence)) continue;
          if (gateAcceptSummary(currentText.replace(t.sentence, cand))) {
            progressed = true;
            if (currentAudit.passed) break;
          }
        }
        if (!progressed) break;
      }
    }
    let gateFeedback: string[] = [];
    for (let turn = 1; turn <= SUMMARY_PHA7_MAX_TURNS && gate7Eligible && !currentAudit.passed && summaryLlmCallCount < MAX_SUMMARY_LLM_CALLS && summaryApiCallCount < MAX_SUMMARY_API_CALLS; turn += 1) {
      const targets = summaryTargets();
      if (targets.length === 0) break;
      qcPhaseCallCounts.ratio += 1;
      const { text: raw } = await callGenerateRewrite(
        buildGateRepairPrompt(targets, gateFeedback),
        {
          structured: {
            responseSchema: {
              type: 'object',
              properties: {
                items: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      replacement: { type: 'string' },
                    },
                    required: ['id', 'replacement'],
                  },
                },
              },
              required: ['items'],
            },
            responseMimeType: 'application/json',
            temperature: STRUCTURED_CL_TEMPERATURE,
            maxContinuations: 0,
            model: STRUCTURED_CL_REPAIR_MODEL,
          },
        },
      );
      const payload = raw ? parseGateRepairPayload(raw) : null;
      if (!payload) {
        gateFeedback = ['Bản trước không phải JSON đúng dạng {"items":[{"id":...,"replacement":...}]}.'];
        continue;
      }
      gateFeedback = [];
      let applied = 0;
      for (const t of targets) {
        if (currentAudit.passed) break;
        const rep = payload.get(t.id)?.trim();
        if (!rep) {
          gateFeedback.push('[' + t.id + '] thiếu bản thay thế.');
          continue;
        }
        if (countWords(rep) > t.maxWords) {
          gateFeedback.push('[' + t.id + '] bản thay thế vượt trần ' + t.maxWords + ' từ; rút ngắn thêm.');
          continue;
        }
        if (!numbersPreservedSubset(t.sentence, rep)) {
          gateFeedback.push('[' + t.id + '] bản thay thế chứa số không có trong câu gốc; bỏ số mới.');
          continue;
        }
        if (!currentText.includes(t.sentence)) continue;
        if (gateAcceptSummary(currentText.replace(t.sentence, rep))) {
          applied += 1;
        } else {
          gateFeedback.push(
            '[' + t.id + '] bản thay thế bị audit từ chối (ratio không giảm hoặc sinh lỗi clarity/proxy/token lạ); rút ngắn hơn nữa, giữ nguyên tên sao/cung/Hóa, câu đời sống rõ chủ thể + động từ.',
          );
        }
      }
      console.info(
        '[dossier-summary] gate7 (' + params.kind + ') turn=' + turn +
          ' applied=' + applied + ' ratio=' +
          (currentAudit.starPalaceSentenceWordRatio ?? 0).toFixed(4) +
          '/' + ratioCap + ' passed=' + currentAudit.passed,
      );
      if (applied === 0 && gateFeedback.length === 0) break;
    }
    qcProxyFailedAfter = auditProxyClarity(currentText, summarySectionOpts).failedCount;
  }
  // Vết chỉ tính thay thế còn tồn tại trong văn cuối.
  const finalTrace = conclusionReuseState.trace.filter((t) =>
    c1Norm(currentText).includes(c1Norm(t.replacementLine)),
  );
  if (finalTrace.length > 0) {
    console.info(
      '[dossier-summary] C-S1 conclusion reuse (' + params.kind + '): ' +
        finalTrace.map((t) => t.sourceChapterId + '->' + params.kind).join(', '),
    );
  }

  return {
    text: currentText,
    audit: currentAudit,
    metrics: {
      proxyFailedBefore: qcProxyFailedBefore,
      proxyFailedAfter: qcProxyFailedAfter,
      phaseCallCounts: qcPhaseCallCounts,
      llmCallCount: summaryLlmCallCount,
      apiCallCount: summaryApiCallCount,
      conclusionReuse: finalTrace,
      vagueConclusionCount: currentAudit.vagueConclusionCount ?? 0,
      ...(clRewriteAudit.length > 0 ? { clRewriteAudit } : {}),
      ...(clOverflowTargetCount > 0 ? { clOverflowTargetCount } : {}),
    },
  };
}
