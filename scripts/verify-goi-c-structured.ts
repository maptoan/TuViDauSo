/**
 * Offline lớp 1 CL-08-B Gói C (đăng ký bổ sung DANG-KY-BO-SUNG-C3-CL08-B
 * mục 3.2, Saint chốt hướng b 00:19 14/12/2026). KHÔNG model thật:
 * ngân hàng đóng từng mục, phân tuyến bank/domain_enum/advice, nới tiền
 * kiểm + cổng cuối doc/health, trần 3/chương + chống trùng, 4 vị trí
 * chèn, 23 câu run1–run3 hồi quy, tích hợp Pha5/QC/executor, khuôn
 * prompt thượng nguồn. Lớp 2 tập giữ riêng live20/21 chạy riêng sau khi
 * khóa manifest SHA-256.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lintClarity, readerProxyPass } from '../server/knowledge-base/clarity-gate.ts';
import {
  auditChapterStyle,
  repairR01R02Deterministic,
  trySplitOpeningSentenceDeterministic,
} from '../server/knowledge-base/style-audit.ts';
import {
  buildClRewriteTargets,
  clViolationsHaveNew,
  diffWhitelistOk,
  repairClarityDeterministicFallback,
  replaceSentenceAtOccurrence,
  violationMultisetNonRegressing,
} from '../src/lib/dossier-v3/cl-repair.ts';
import {
  CL_ACTION_VERBS,
  CL_DOC_CHECK_ITEMS,
  CL08_BANK_DOMAINS,
  CL08_BANK_DOMAIN_IDS,
  CL08_BANK_TIME_NOUNS,
  CL08_DOMAIN_NOUNS,
} from '../src/lib/dossier-v3/cl-dictionaries.ts';
import {
  STRUCTURED_CL_REPAIR_MODEL,
  STRUCTURED_CL_TEMPERATURE,
  applyCl08Cuts,
  applyCl03DescriptiveFix,
  cl08CutEligibility,
  buildStructuredClPrompt,
  buildStructuredClSchema,
  isValidMilestone,
  parseStructuredClPayload,
  resolveStructuredPayload,
  structuredFactTokensPreserved,
  classifyCl08Route,
  cl08BankStateInText,
  countCl08BankInsertions,
  structuredTargetsNeedingModel,
  validateCl08BankVariant,
  validateStructuredAdviceItem,
  validateStructuredManifestationItem,
  type StructuredAdviceItem,
  type StructuredManifestationItem,
  type StructuredTargetContext,
} from '../src/lib/dossier-v3/structured-cl.ts';
import { generateWithRetry, MAX_CHAPTER_LLM_CALLS } from '../server/chapter-retry.ts';
import {
  buildGateRepairPrompt,
  collectGateTargets,
  deterministicOpeningShorten,
  deterministicSplitCandidate,
  numbersPreservedSubset,
  parseGateRepairPayload,
} from '../server/gate-repair.ts';
import { convergeDossierSummaryBand } from '../server/dossier-summary.ts';
import { generateChart } from '../src/lib/ziwei/algorithm.ts';
import { KeyPoolManager } from '../server/key-pool/index.ts';

let pass = 0;
const failures: string[] = [];
function check(label: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      pass += 1;
      console.log('PASS:', label);
    })
    .catch((err) => {
      failures.push(label + ': ' + (err instanceof Error ? err.message : String(err)));
      console.error('FAIL:', label, '-', err instanceof Error ? err.message : String(err));
    });
}

const NEIGHBOR =
  'Mỗi tuần, đương số ghi 3 đầu việc ưu tiên vào sổ và chốt hạn bàn giao trước 17 giờ thứ Sáu.';

type AdviceFields = [
  verb: string,
  object: string,
  milestone: string,
  anchor: string,
  polarity: 'affirmative' | 'negative',
  condition: string,
  docItems: string[],
];

interface Layer1Case {
  run: string;
  sectionId: string;
  rule: string;
  sentence: string;
  advice?: AdviceFields;
  bank?: boolean;
}

const TRO_CHUYEN: AdviceFields = [
  'gặp', 'người thân trò chuyện tại nhà cửa', '15 phút mỗi tuần', 'người thân',
  'affirmative', '', [],
];
const TRANH_LUAN: AdviceFields = [
  'trao đổi', 'kéo dài tranh luận với người thân', 'quá 15 phút', 'tranh luận',
  'negative', 'khi bất đồng quan điểm', [],
];

const LAYER1: Layer1Case[] = [
  // run1 (2 câu)
  {
    run: 'run1', sectionId: 'palaces_core', rule: 'CL-03',
    sentence: 'Khuyên: Kiểm tra hạn sử dụng trên vé xe; ghi lại số điện thoại nhà xe trước khi khởi hành',
    advice: ['ghi', 'số điện thoại nhà xe vào lịch', 'trước 1 ngày', 'nhà xe', 'affirmative', 'trước khi khởi hành', []],
  },
  {
    run: 'run1', sectionId: 'period_current', rule: 'CL-08',
    sentence: '(Sự Kiện Trong Năm) Năm 2026 mở trục công việc gắn với những điều chỉnh cấu trúc tổ chức và trách nhiệm quản lý lâu năm',
    bank: true,
  },
  // run2 (10 câu)
  {
    run: 'run2', sectionId: 'chapter_overview', rule: 'CL-03',
    sentence: 'Khuyên: Tránh tranh luận kéo dài quá 15 phút khi bất đồng quan điểm; ghi lại nguyên nhân và người liên quan vào sổ tay để rút kinh nghiệm',
    advice: TRANH_LUAN,
  },
  {
    run: 'run2', sectionId: 'palaces_core', rule: 'CL-03',
    sentence: 'Đương số cần duy trì kỷ luật làm việc nghiêm ngặt, kiểm tra kỹ lưỡng các điều khoản hợp đồng trong vòng 7 ngày trước khi ký kết',
    advice: ['kiểm tra', 'hạn chót và mốc của hợp đồng', 'trong vòng 7 ngày', 'hợp đồng', 'affirmative', 'trước khi ký kết', ['hạn chót', 'mốc']],
  },
  {
    run: 'run2', sectionId: 'palaces_core', rule: 'CL-03',
    sentence: 'Khuyên: Giữ vững nguyên tắc làm việc cẩn trọng; rà soát kỹ văn bản trước khi ký hợp đồng trong 7 ngày',
    advice: ['rà soát', 'số tiền và hạn chót văn bản', 'trong 7 ngày', 'văn bản', 'affirmative', 'trước khi ký hợp đồng', ['số tiền', 'hạn chót']],
  },
  {
    run: 'run2', sectionId: 'palaces_core', rule: 'CL-03',
    sentence: 'Đương số cần kiểm soát chặt chẽ các khoản đầu tư rủi ro cao, không rót vốn vượt quá 20 triệu đồng vào các kênh chưa rõ pháp lý trong 3 tháng tới',
    advice: ['đầu tư', 'vốn rủi ro cao vào quỹ', 'quá 20 triệu đồng trong 3 tháng tới', 'đầu tư', 'negative', '', []],
  },
  {
    run: 'run2', sectionId: 'palaces_core', rule: 'CL-03',
    sentence: 'Đương số nên hoàn tất các thủ tục pháp lý liên quan đến nhà cửa trong vòng 6 tháng tới để tránh tranh chấp phát sinh',
    advice: ['nộp', 'thủ tục pháp lý nhà cửa vào lịch', 'trong vòng 6 tháng tới', 'nhà cửa', 'affirmative', '', []],
  },
  {
    run: 'run2', sectionId: 'palaces_core', rule: 'CL-03',
    sentence: 'Khuyên: Lên kế hoạch di chuyển trước 2 ngày; kiểm tra kỹ giấy tờ xe và hành lý trước mỗi chuyến đi',
    advice: ['kiểm tra', 'giấy tờ xe và hạn chót lịch', 'trước 2 ngày', 'giấy tờ', 'affirmative', '', ['hạn chót', 'ngày']],
  },
  {
    run: 'run2', sectionId: 'palaces_social_health', rule: 'CL-08',
    sentence: 'Mối quan hệ bạn bè, đồng nghiệp mang tính cạnh tranh cao, quyết liệt và dễ xảy ra va chạm gay gắt',
    advice: ['gặp', 'đồng nghiệp trao đổi hạn bàn giao', '15 phút mỗi tuần', 'đồng nghiệp', 'affirmative', '', []],
  },
  {
    run: 'run2', sectionId: 'horizon_5y', rule: 'CL-08',
    sentence: 'Ngược lại, rủi ro tập trung vào các năm chuyển giao đại hạn và năm 2031, dễ dẫn đến quyết định tài chính vội vàng hoặc bất ổn về thể trạng do lo nghĩ thái quá',
    bank: true,
  },
  {
    run: 'run2', sectionId: 'horizon_10y', rule: 'CL-03',
    sentence: 'Khuyên: Hoàn thành việc gấp trước 17 giờ; không để dồn việc sang tuần sau',
    advice: ['hoãn', 'việc gấp sang tuần sau', 'trước 17 giờ mỗi ngày', 'việc gấp', 'negative', '', []],
  },
  {
    run: 'run2', sectionId: 'horizon_10y', rule: 'CL-03',
    sentence: 'Khuyên: Tránh tranh luận kéo dài quá 15 phút khi bất đồng quan điểm; ghi lại nguyên nhân và người liên quan vào sổ tay để rút kinh nghiệm',
    advice: TRANH_LUAN,
  },
  // run3 (11 câu)
  {
    run: 'run3', sectionId: 'quick_conclusion', rule: 'CL-03',
    sentence: 'Khuyên: Trò chuyện cùng người thân 15 phút mỗi tuần để thấu hiểu',
    advice: TRO_CHUYEN,
  },
  {
    run: 'run3', sectionId: 'chapter_overview', rule: 'CL-03',
    sentence: 'Đương số cần duy trì kỷ luật quản trị tài chính và dòng tiền chặt chẽ trong mọi giai đoạn biến động',
    advice: ['ghi', 'dòng tiền trong giai đoạn biến động', '3 lần mỗi tuần', 'dòng tiền', 'affirmative', '', []],
  },
  {
    run: 'run3', sectionId: 'palaces_core', rule: 'CL-03',
    sentence: 'Trước khi ký hợp đồng mua bán hoặc sửa chữa nhà, đương số phải rà soát 2 mốc thời gian bàn giao và giấy tờ sở hữu gốc',
    advice: ['rà soát', '2 mốc bàn giao và hạn chót', 'trước 3 ngày', 'hợp đồng', 'affirmative', 'trước khi ký hợp đồng mua bán', ['mốc', 'hạn chót']],
  },
  {
    run: 'run3', sectionId: 'palaces_core', rule: 'CL-03',
    sentence: 'Khi tham gia đàm phán hợp đồng ở phương xa, đương số phải chốt rõ 2 điều khoản về thời gian thực hiện và mức phạt vi phạm trước khi ký kết',
    advice: ['chốt', '2 điều khoản và hạn chót hợp đồng', 'trước 3 ngày', 'hợp đồng', 'affirmative', 'khi đàm phán hợp đồng ở phương xa', ['hạn chót', 'ngày']],
  },
  {
    run: 'run3', sectionId: 'palaces_family', rule: 'CL-03',
    sentence: 'Phúc phần dòng họ và nội lực tinh thần có phần suy giảm, đòi hỏi đương số phải chủ động vun đắp sự bình an nội tâm',
    advice: ['gặp', 'người thân khi tinh thần suy giảm', '20 phút mỗi tuần', 'dòng họ', 'affirmative', '', []],
  },
  {
    run: 'run3', sectionId: 'period_current', rule: 'CL-03',
    sentence: 'Quan hệ gia đình và xã hội có một vài điểm cọ xát nhỏ, cần sự mềm mỏng để dung hòa',
    advice: ['trao đổi', 'việc gia đình với người thân', '20 phút mỗi tuần', 'gia đình', 'affirmative', '', []],
  },
  {
    run: 'run3', sectionId: 'period_current', rule: 'CL-03',
    sentence: 'Đương số cần cảnh giác với các quyết định tài chính vội vã do ảnh hưởng của Địa Không và Lưu Kình Dương tại cung Quan Lộc',
    advice: ['ghi', 'quyết định tài chính vào sổ sách', 'trước 48 giờ', 'tài chính', 'affirmative', '', []],
  },
  {
    run: 'run3', sectionId: 'period_next', rule: 'CL-03',
    sentence: 'Các mối quan hệ đồng nghiệp hoặc đối tác dễ nảy sinh bất đồng, đòi hỏi sự kiên nhẫn để tránh tranh chấp pháp lý hay thị phi không đáng có',
    advice: ['hẹn', 'giờ trao đổi với đồng nghiệp', 'trong 24 giờ', 'đồng nghiệp', 'affirmative', '', []],
  },
  {
    run: 'run3', sectionId: 'period_next', rule: 'CL-03',
    sentence: 'Đương số cần duy trì kỷ luật cao trong quản lý tài chính và ứng xử xã hội suốt năm Đinh Mùi để vượt qua các rào cản từ sao xấu',
    advice: ['ghi', 'sổ sách tài chính và lịch ứng xử', '3 lần mỗi tuần', 'tài chính', 'affirmative', '', []],
  },
  {
    run: 'run3', sectionId: 'period_next', rule: 'CL-08',
    sentence: 'Năm 2027 mở trục biến động mạnh tại Cung Lưu Mệnh Cung (trùng Bản Mệnh gốc Giao Hữu (Đinh Mùi)) với Liêm Trinh [Lợi], Thất Sát [Miếu] cùng Lưu Kình Dương và Lưu Tuế Kiến, khiến đương số đối mặt nhiều thử thách quan hệ và công việc',
    advice: ['gặp', 'đồng nghiệp quanh dự án công việc', '15 phút mỗi tuần', 'công việc', 'affirmative', 'khi vào năm 2027', []],
  },
  {
    run: 'run3', sectionId: 'horizon_10y', rule: 'CL-03',
    sentence: 'Khuyên: Trò chuyện cùng người thân 15 phút mỗi tuần để thấu hiểu',
    advice: TRO_CHUYEN,
  },
];

function targetOf(c: Layer1Case, id = 'clt-test-0'): StructuredTargetContext {
  return {
    id,
    sentence: c.sentence,
    rules: [c.rule],
    isConclusionLine: /^(?:Khuyên|Tóm lại):/iu.test(c.sentence),
    context: NEIGHBOR,
    sectionId: c.sectionId,
  };
}

function adviceItemOf(c: Layer1Case, id = 'clt-test-0'): StructuredAdviceItem {
  const [verb, object, milestone, anchor, polarity, condition, docItems] = c.advice!;
  return { id, verb, object, milestone, anchor, polarity, condition, docItems: [...docItems] };
}

function bankTargetOf(c: Layer1Case, id = 'clt-test-0'): StructuredTargetContext {
  return targetOf(c, id);
}

async function main(): Promise<void> {
  await check('Lớp 1: 23/23 câu trượt run1/run2/run3 render hết vi phạm, giữ dự kiện, diff whitelist', () => {
    assert.equal(LAYER1.length, 23);
    assert.equal(LAYER1.filter((c) => c.run === 'run1').length, 2);
    assert.equal(LAYER1.filter((c) => c.run === 'run2').length, 10);
    assert.equal(LAYER1.filter((c) => c.run === 'run3').length, 11);
    for (const c of LAYER1) {
      const alone = lintClarity(c.sentence + '.', { sectionId: c.sectionId }).violations;
      assert.ok(
        alone.some((v) => v.rule === c.rule),
        c.run + '/' + c.sectionId + ' câu gốc phải trượt ' + c.rule + ': ' + c.sentence,
      );
      const target = targetOf(c);
      const result = c.bank
        ? validateStructuredManifestationItem(null, target)
        : validateStructuredAdviceItem(adviceItemOf(c), target);
      assert.ok(
        result.ok && result.rendered,
        c.run + '/' + c.sectionId + ' item mẫu bị loại ' + result.codes.join('+') + ': ' + c.sentence,
      );
      const rendered = result.rendered!;
      if (c.bank) {
        assert.equal(result.route, 'bank', 'CL-08 thuần một miền phải đi bank: ' + c.sentence);
        assert.ok(
          rendered.startsWith(c.sentence),
          'bank phải giữ nguyên 100% câu gốc: ' + rendered,
        );
      } else {
        assert.ok(
          readerProxyPass(rendered, { isConclusionLine: target.isConclusionLine }).passed,
          'proxy trượt: ' + rendered,
        );
        assert.ok(!rendered.includes(';'), 'render còn chấm phẩy: ' + rendered);
      }
      const beforeText = NEIGHBOR + '\n' + c.sentence + '.\n' + NEIGHBOR;
      const beforeViolations = lintClarity(beforeText, { sectionId: c.sectionId }).violations;
      const splice = replaceSentenceAtOccurrence(beforeText, c.sentence, 0, rendered);
      assert.ok(splice.replaced, 'không định vị được câu đích: ' + c.sentence);
      assert.ok(
        diffWhitelistOk(beforeText, splice.text, splice.start, splice.length, rendered),
        'diff ngoài span câu đích: ' + c.sentence,
      );
      const afterViolations = lintClarity(splice.text, { sectionId: c.sectionId }).violations;
      assert.equal(
        afterViolations.length,
        0,
        c.run + '/' + c.sectionId + ' sau render còn vi phạm ' +
          JSON.stringify(afterViolations) + ' | ' + rendered,
      );
      const multiset = violationMultisetNonRegressing(
        beforeViolations.length > 0 ? beforeViolations : alone,
        afterViolations,
      );
      assert.ok(multiset.ok && multiset.removedCount > 0, 'đa tập không tiến triển: ' + c.sentence);
      const fact = structuredFactTokensPreserved(
        c.sentence,
        rendered,
        c.advice ? c.advice[2] : '',
      );
      assert.ok(fact.ok, 'lệch token dự kiện ' + JSON.stringify(fact) + ': ' + rendered);
    }
  });

  await check('Schema enum một nguồn từ điển (verb/docItems/domainId) + prompt enum miền/phản hồi ID', () => {
    const schema = buildStructuredClSchema() as {
      properties: {
        advice: { items: { properties: { verb: { enum: string[] }; docItems: { items: { enum: string[] } } } } };
        manifestations: { items: { properties: { domainId: { enum: string[] } } } };
      };
    };
    assert.deepEqual(
      schema.properties.manifestations.items.properties.domainId.enum,
      [...CL08_BANK_DOMAIN_IDS],
    );
    assert.deepEqual(schema.properties.advice.items.properties.verb.enum, [...CL_ACTION_VERBS]);
    assert.deepEqual(
      schema.properties.advice.items.properties.docItems.items.enum,
      [...CL_DOC_CHECK_ITEMS],
    );
    const prompt = buildStructuredClPrompt({
      sectionLabel: 'palaces_core',
      sectionId: 'palaces_core',
      targets: [{ ...targetOf(LAYER1[3]), reasons: ['thiếu mốc'] }],
      feedback: ['[clt-test-0] Bị loại (milestone_no_number) — mốc số+đơn vị.'],
    });
    assert.ok(prompt.includes('Thực đơn mốc theo miền'), 'prompt thiếu thực đơn mốc');
    assert.ok(prompt.includes('15 phút mỗi tuần'), 'prompt thiếu ví dụ mốc số+đơn vị');
    assert.ok(prompt.includes('[PHẢN HỒI LỖI LƯỢT TRƯỚC THEO ID'), 'prompt thiếu phản hồi ID');
    assert.equal(STRUCTURED_CL_TEMPERATURE, 0.2);
    assert.ok(isValidMilestone('15 phút mỗi tuần'));
    assert.ok(!isValidMilestone('định kỳ mỗi tuần'), 'mốc không số phải bị loại');
    assert.ok(!isValidMilestone('mỗi tuần'), 'mốc thiếu chữ số phải bị loại');
  });

  await check('Fallback xác định polarity/milestone panel 14/12: warning + render đạt cổng cuối', () => {
    const base = LAYER1[12];
    const r1 = validateStructuredAdviceItem(
      {
        id: 'clt-test-0', verb: 'gặp', object: 'người thân trò chuyện tại nhà cửa',
        milestone: 'định kỳ mỗi tuần', anchor: 'người thân',
        polarity: 'negative', condition: '', docItems: [],
      },
      {
        id: 'clt-test-0', sentence: 'Khuyên: nên gặp người thân trò chuyện nhiều hơn',
        rules: ['CL-03', 'CL-08'], isConclusionLine: true, sectionId: 'palaces_family',
      },
    );
    assert.ok(r1.warnings.includes('milestone_fallback'), 'thiếu warning milestone_fallback');
    assert.ok(r1.warnings.includes('polarity_corrected'), 'thiếu warning polarity_corrected');
    assert.ok(r1.ok && r1.rendered, 'fallback phải render đạt: ' + r1.codes.join(','));
    assert.ok(/\d/u.test(r1.rendered ?? ''), 'render fallback thiếu chữ số mốc');
    const r2 = validateStructuredAdviceItem(
      { ...adviceItemOf(base), milestone: '15 phút mỗi tuần' }, targetOf(base),
    );
    assert.ok(!r2.warnings.includes('milestone_fallback'), 'mốc hợp lệ không được fallback');
  });

  await check('Ca âm structured: 100% bị loại đúng mã, không fallback tự do', () => {
    const base = LAYER1[12]; // Khuyên trò chuyện
    const baseTarget = targetOf(base);
    const baseItem = adviceItemOf(base);
    const negatives: Array<[string, () => string[]]> = [
      ['verb_not_in_enum', () => validateStructuredAdviceItem({ ...baseItem, verb: 'duy trì' }, baseTarget).codes],
      ['object_star_palace', () => validateStructuredAdviceItem({ ...baseItem, object: 'Địa Không tại cung Quan Lộc' }, baseTarget).codes],
      ['object_forbidden_chars', () => validateStructuredAdviceItem({ ...baseItem, object: 'người thân: trò chuyện' }, baseTarget).codes],
      ['object_attitude_head', () => validateStructuredAdviceItem({ ...baseItem, object: 'duy trì kỷ luật người thân' }, baseTarget).codes],
      ['condition_missing', () => validateStructuredAdviceItem(
        { ...adviceItemOf(LAYER1[0]), condition: '' }, targetOf(LAYER1[0]),
      ).codes],
      ['doc_items_required', () => validateStructuredAdviceItem(
        { ...adviceItemOf(LAYER1[4]), object: 'văn bản hợp đồng', docItems: [] }, targetOf(LAYER1[4]),
      ).codes],
      ['health_duration_missing', () => validateStructuredAdviceItem(
        {
          id: 'clt-test-0', verb: 'khám', object: 'sức khỏe tại bệnh viện',
          milestone: 'quá 5 triệu đồng', anchor: 'sức khỏe',
          polarity: 'affirmative', condition: '', docItems: [],
        },
        {
          id: 'clt-test-0', sentence: 'Đương số cần khám sức khỏe và giữ thể trạng ổn định',
          rules: ['CL-03'], isConclusionLine: false, sectionId: 'palaces_social_health',
        },
      ).codes],
      ['domain_id_unknown', () => validateStructuredManifestationItem(
        { id: 'clt-test-0', domainId: 'mien_la', anchor: 'biến chuyển' },
        { id: 'clt-test-0', sentence: 'Năm 2027 xu hướng biến chuyển rõ rệt', rules: ['CL-08'], isConclusionLine: false, sectionId: 'period_next' },
      ).codes],
      ['anchor_mismatch', () => validateStructuredManifestationItem(
        { id: 'clt-test-0', domainId: 'tai_chinh', anchor: 'không có' },
        { id: 'clt-test-0', sentence: 'Năm 2027 xu hướng biến chuyển rõ rệt', rules: ['CL-08'], isConclusionLine: false, sectionId: 'period_next' },
      ).codes],
      ['condition_unexpected', () => validateStructuredAdviceItem(
        { ...baseItem, condition: 'khi trời mưa lớn ngoài phố' }, baseTarget,
      ).codes],
      ['bank_cap_exceeded', () => validateStructuredManifestationItem(
        null,
        { ...targetOf(LAYER1[1]), bankInsertionsInChapter: 3 },
      ).codes],
    ];
    for (const [expected, run] of negatives) {
      const codes = run();
      assert.ok(codes.includes(expected), 'ca âm phải loại đúng mã ' + expected + ', nhận ' + codes.join('+'));
    }
    const truncated = parseStructuredClPayload('{"advice":[{"id":"clt-test-0","verb":"ghi"');
    assert.ok(!truncated.ok && truncated.code === 'json_parse', 'JSON cụt phải json_parse');
    const wrongShape = parseStructuredClPayload('{"advice":"ghi 3 việc","manifestations":[]}');
    assert.ok(!wrongShape.ok && wrongShape.code === 'schema_shape', 'văn tự do phải schema_shape');
    const missing = resolveStructuredPayload({ advice: [], manifestations: [] }, [baseTarget]);
    assert.deepEqual(missing[0].codes, ['item_missing']);
    const wrongSlot = resolveStructuredPayload(
      { advice: [], manifestations: [{ id: baseTarget.id, domainId: 'gia_dinh', anchor: 'người thân' }] },
      [baseTarget],
    );
    assert.deepEqual(wrongSlot[0].codes, ['wrong_slot']);
  });

  await check('Đối chứng âm: câu sạch không bị target, byte-identical qua sửa xác định', () => {
    const cleanText = [
      NEIGHBOR,
      'Khuyên: Ghi rõ 3 việc ưu tiên vào sổ trước 17 giờ thứ Sáu.',
      'Năm 2026 mở trục công việc khi đương số nhận thêm trách nhiệm quản lý nhóm và đối chiếu dòng tiền mỗi tuần.',
    ].join('\n');
    const violations = lintClarity(cleanText, { sectionId: 'palaces_core' }).violations;
    assert.equal(violations.length, 0, 'văn sạch còn vi phạm: ' + JSON.stringify(violations));
    assert.equal(buildClRewriteTargets(cleanText, violations).targets.length, 0);
    const repaired = repairClarityDeterministicFallback(cleanText, { sectionId: 'palaces_core' });
    assert.equal(repaired.text, cleanText, 'câu sạch bị sửa hỏng');
    assert.equal(repaired.poolSubstitutions, 0);
    assert.deepEqual(resolveStructuredPayload({ advice: [], manifestations: [] }, []), []);
  });

  await check('Ca sức khỏe/văn bản/colon/thái độ dương: render sạch, không colon/chấm phẩy', () => {
    const health = validateStructuredAdviceItem(
      {
        id: 'clt-h', verb: 'ngủ', object: 'giấc ngủ tại nhà cửa', milestone: '7 giờ mỗi đêm',
        anchor: 'ngủ đủ', polarity: 'affirmative', condition: '', docItems: [],
      },
      {
        id: 'clt-h', sentence: 'Đương số cần ngủ đủ giấc mỗi đêm để giữ sức khỏe',
        rules: ['CL-03'], isConclusionLine: false, sectionId: 'palaces_social_health',
      },
    );
    assert.ok(health.ok, 'ca sức khỏe bị loại: ' + health.codes.join('+'));
    const colon = validateStructuredAdviceItem(
      {
        id: 'clt-c', verb: 'kiểm tra', object: 'số tiền và hạn chót hợp đồng',
        milestone: 'trước 3 ngày', anchor: 'hợp đồng', polarity: 'affirmative',
        condition: '', docItems: ['số tiền', 'hạn chót'],
      },
      {
        id: 'clt-c', sentence: 'Đương số cần kiểm tra hợp đồng: kiểm tra hợp đồng kỹ lưỡng',
        rules: ['CL-03'], isConclusionLine: false, sectionId: 'palaces_core',
      },
    );
    assert.ok(colon.ok && colon.rendered && !colon.rendered.includes(':'), 'ca colon: ' + colon.codes.join('+'));
    const attitude = validateStructuredAdviceItem(adviceItemOf(LAYER1[13]), targetOf(LAYER1[13]));
    assert.ok(attitude.ok && attitude.rendered!.startsWith('Ghi '), 'ca thái độ duy trì phải render động từ hành vi');
  });

  await check('R-01 hồi quy ch.6 run3: tách mở đầu về 0, không vi phạm mới', () => {
    const opening = LAYER1[21].sentence + '.';
    const beforeAudit = auditChapterStyle(opening, { sectionId: 'period_next' } as never);
    assert.equal(beforeAudit.r01Violations, 1, 'câu mở ch.6 run3 phải trượt R-01 trước sửa');
    const split = trySplitOpeningSentenceDeterministic(opening);
    assert.ok(split.changed, 'tách mở đầu xác định phải áp được ca ch.6 run3');
    assert.ok(split.leftWords <= 30, 'câu mở sau tách còn quá 30 từ: ' + split.leftWords);
    const afterAudit = auditChapterStyle(split.text, { sectionId: 'period_next' } as never);
    assert.equal(afterAudit.r01Violations, 0, 'R-01 phải về 0 sau tách');
    const beforeCl = lintClarity(opening, { sectionId: 'period_next' }).violations;
    const afterCl = lintClarity(split.text, { sectionId: 'period_next' }).violations;
    assert.ok(!clViolationsHaveNew(beforeCl, afterCl), 'tách R-01 sinh vi phạm CL mới');
    const repaired = repairR01R02Deterministic(opening);
    assert.ok(repaired.changed && repaired.r01Fixed, 'repairR01R02 phải sửa ca run3');
  });


  await check('CL-08-B ngân hàng: phân hoạch miền, từng mục đạt miền+biểu hiện+liên kết, 0 token cấm, hai sắc thái hướng', () => {
    const grouped = CL08_BANK_DOMAINS.flatMap((d) => [...d.nouns]);
    assert.equal(new Set(grouped).size, grouped.length, 'danh từ miền trùng nhóm');
    for (const noun of CL08_DOMAIN_NOUNS) {
      assert.ok(
        grouped.includes(noun) || CL08_BANK_TIME_NOUNS.includes(noun),
        'danh từ CL08 chưa phân nhóm: ' + noun,
      );
    }
    let total = 0;
    for (const domain of CL08_BANK_DOMAINS) {
      const core = ['cong_viec', 'tai_chinh', 'quan_he', 'suc_khoe', 'gia_dinh'].includes(domain.domainId);
      assert.equal(domain.variants.length, core ? 4 : 3, domain.domainId + ' số biến thể');
      for (const variant of domain.variants) {
        total += 1;
        assert.deepEqual(
          validateCl08BankVariant(domain.domainId, variant),
          [],
          domain.domainId + ' mục ngân hàng trượt: ' + variant,
        );
        for (const direction of ['thuận lợi', 'khó khăn']) {
          const trend = 'Năm 2027 xu hướng ' + domain.label + ' ' + direction + ' rõ.';
          const pair = trend + ' ' + variant;
          assert.equal(
            lintClarity(pair, { sectionId: 'period_next' }).violations.length,
            0,
            domain.domainId + '/' + direction + ' cặp câu còn vi phạm: ' + pair,
          );
        }
      }
    }
    assert.equal(total, 26);
    // Mutation giả lập: cài token cấm vào mục ngân hàng phải đỏ đúng mã.
    assert.ok(validateCl08BankVariant('tai_chinh', 'Điều này biểu hiện ở chi tiêu 5 triệu trong tài chính.').includes('bank_digit'));
    assert.ok(validateCl08BankVariant('suc_khoe', 'Điều này biểu hiện ở mất ngủ và sức khỏe.').includes('bank_specific_event'));
    assert.ok(validateCl08BankVariant('cong_viec', 'Điều này nên biểu hiện ở công tác trong công việc.').includes('bank_modal'));
  });

  await check('CL-08-B phân tuyến: bank/domain_enum/advice đúng đăng ký', () => {
    const t = (sentence: string, extra: Partial<StructuredTargetContext> = {}): StructuredTargetContext => ({
      id: 'clt-route', sentence, rules: ['CL-08'], isConclusionLine: false,
      sectionId: 'period_next', ...extra,
    });
    assert.equal(classifyCl08Route(t('Năm 2027 xu hướng tài chính khó khăn rõ')), 'bank');
    assert.equal(classifyCl08Route(t('Năm 2027 xu hướng biến chuyển rõ rệt')), 'domain_enum');
    assert.equal(classifyCl08Route(t('Năm 2027 xu hướng tài chính và công việc khó khăn')), 'advice', 'đa miền');
    assert.equal(classifyCl08Route(t('Năm 2027 tài chính sóng gió khó khăn')), 'advice', 'ẩn dụ');
    assert.equal(classifyCl08Route(t('Khuyên: Năm 2027 xu hướng tài chính khó khăn', { isConclusionLine: true })), 'advice', 'Khuyên');
    assert.equal(classifyCl08Route(t('Năm 2027 xu hướng tài chính khó khăn', { isBulletLine: true })), 'advice', 'bullet');
    assert.equal(classifyCl08Route(t('Năm 2027 xu hướng tài chính khó khăn', { rules: ['CL-08', 'CL-03'] })), 'advice', 'CL-03 đồng thời');
    assert.equal(classifyCl08Route(t('Năm 2027 xu hướng tài chính khó khăn', { sectionId: 'horizon_10y' })), 'advice', 'ch.8');
    assert.equal(classifyCl08Route(t('Quan hệ dễ xảy ra va chạm gay gắt')), 'advice', 'ẩn dụ thiếu hướng');
    assert.equal(structuredTargetsNeedingModel([t('Năm 2027 xu hướng tài chính khó khăn rõ')]).length, 0, 'bank 0 lượt LLM');
  });

  await check('CL-08-B thiếu miền enum: dương + anchor duy nhất + miền khớp ngữ cảnh', () => {
    const target: StructuredTargetContext = {
      id: 'clt-dom', sentence: 'Năm 2027 xu hướng biến chuyển rõ rệt', rules: ['CL-08'],
      isConclusionLine: false, sectionId: 'period_next',
      context: 'Dòng tiền và chi tiêu của đương số được ghi trong sổ sách mỗi tuần.',
    };
    const ok = validateStructuredManifestationItem(
      { id: 'clt-dom', domainId: 'tai_chinh', anchor: 'biến chuyển' }, target,
      { allTargets: [target] },
    );
    assert.ok(ok.ok && ok.route === 'domain_enum' && ok.rendered?.startsWith(target.sentence), 'domain_enum dương: ' + ok.codes.join('+'));
    const other: StructuredTargetContext = { ...target, id: 'clt-dom-2', sentence: 'Năm 2028 xu hướng biến chuyển khác' };
    const notUnique = validateStructuredManifestationItem(
      { id: 'clt-dom', domainId: 'tai_chinh', anchor: 'biến chuyển' }, target,
      { allTargets: [target, other] },
    );
    assert.ok(notUnique.codes.includes('anchor_not_unique'), 'anchor khớp 2 câu phải loại');
    const mismatch = validateStructuredManifestationItem(
      { id: 'clt-dom', domainId: 'gia_dinh', anchor: 'biến chuyển' }, target,
      { allTargets: [target] },
    );
    assert.ok(mismatch.codes.includes('domain_context_mismatch'), 'miền lệch ngữ cảnh phải loại');
  });

  await check('CL-08-B trần 3/chương + chống trùng biến thể + đếm toàn lá', () => {
    const targets: StructuredTargetContext[] = [1, 2, 3, 4].map((n) => ({
      id: 'clt-cap-' + n,
      sentence: 'Năm 202' + n + ' xu hướng tài chính khó khăn ở chặng ' + n,
      rules: ['CL-08'], isConclusionLine: false, sectionId: 'period_next',
    }));
    const res = resolveStructuredPayload({ advice: [], manifestations: [] }, targets);
    assert.equal(res.filter((r) => r.ok).length, 3, 'trần 3 chèn/chương');
    assert.ok(res[3].codes.includes('bank_cap_exceeded'), 'item dư trượt trần, không bỏ qua âm thầm');
    const variants = res.filter((r) => r.ok).map((r) => r.variantId);
    assert.equal(new Set(variants).size, 3, 'biến thể trùng trong chương: ' + variants.join(','));
    const joined = res.filter((r) => r.rendered).map((r) => r.rendered).join(' ');
    assert.equal(countCl08BankInsertions(joined), 3);
    assert.equal(cl08BankStateInText(joined).count, 3);
  });

  await check('CL-08-B chèn 4 vị trí qua toàn bộ lint: giữa đoạn, cuối đoạn, Khuyên, bullet', () => {
    const trend = 'Năm 2027 xu hướng tài chính khó khăn rõ.';
    const bankTarget: StructuredTargetContext = {
      id: 'clt-pos', sentence: trend.replace(/\.$/, ''), rules: ['CL-08'],
      isConclusionLine: false, sectionId: 'period_next',
    };
    const bank = validateStructuredManifestationItem(null, bankTarget);
    assert.ok(bank.ok && bank.rendered, 'bank vị trí: ' + bank.codes.join('+'));
    const mid = NEIGHBOR + ' ' + bank.rendered + ' ' + NEIGHBOR;
    assert.equal(lintClarity(mid, { sectionId: 'period_next' }).violations.length, 0, 'giữa đoạn còn vi phạm');
    const endPara = NEIGHBOR + '\n\n' + bank.rendered + '\n\n' + NEIGHBOR;
    assert.equal(lintClarity(endPara, { sectionId: 'period_next' }).violations.length, 0, 'cuối đoạn còn vi phạm');
    assert.ok(endPara.includes(bank.insertedSentence! + '\n\n'), 'câu chèn phải cùng đoạn, không đẩy sang đoạn mới');
    const khuyen: StructuredTargetContext = {
      id: 'clt-kh', sentence: 'Khuyên: Năm 2027 xu hướng tài chính khó khăn',
      rules: ['CL-08'], isConclusionLine: true, sectionId: 'period_next',
    };
    assert.equal(classifyCl08Route(khuyen), 'advice');
    const khuyenFix = validateStructuredAdviceItem(
      { id: 'clt-kh', verb: 'ghi', object: 'chi tiêu dòng tiền tài chính', milestone: '15 phút mỗi tuần', anchor: 'tài chính', polarity: 'affirmative', condition: 'khi vào năm 2027', docItems: [] },
      khuyen,
    );
    assert.ok(khuyenFix.ok, 'Khuyên advice: ' + khuyenFix.codes.join('+'));
    assert.equal(lintClarity(khuyenFix.rendered!, { sectionId: 'period_next' }).violations.length, 0);
    const bullet: StructuredTargetContext = { ...bankTarget, isBulletLine: true };
    assert.equal(classifyCl08Route(bullet), 'advice');
    const bulletFix = validateStructuredAdviceItem(
      { id: 'clt-pos', verb: 'ghi', object: 'chi tiêu dòng tiền tài chính', milestone: '15 phút mỗi tuần', anchor: 'tài chính', polarity: 'affirmative', condition: 'khi vào năm 2027', docItems: [] },
      bullet,
    );
    assert.ok(bulletFix.ok, 'bullet advice: ' + bulletFix.codes.join('+'));
    assert.equal(lintClarity('- ' + bulletFix.rendered!, { sectionId: 'period_next' }).violations.length, 0);
  });

  await check('Nới tiền kiểm dương: object miền 66, anchor cảnh báo, condition neo, doc/health căn render, fact tách lớp', () => {
    const baseTarget: StructuredTargetContext = {
      id: 'clt-loose', sentence: 'Khuyên: Trò chuyện cùng người thân 15 phút mỗi tuần để thấu hiểu',
      rules: ['CL-03'], isConclusionLine: true, sectionId: 'quick_conclusion',
    };
    for (const object of ['chi tiêu gia đình', 'quan hệ gia đình', 'dòng tiền tài chính']) {
      const r = validateStructuredAdviceItem(
        { id: 'clt-loose', verb: 'ghi', object, milestone: '15 phút mỗi tuần', anchor: 'người thân', polarity: 'affirmative', condition: '', docItems: [] },
        baseTarget,
      );
      assert.ok(r.ok, 'object miền 66 bị loại oan ' + object + ': ' + r.codes.join('+'));
    }
    const anchorWarn = validateStructuredAdviceItem(
      { id: 'clt-loose', verb: 'gặp', object: 'người thân trò chuyện tại nhà cửa', milestone: '15 phút mỗi tuần', anchor: 'bốn từ không khớp', polarity: 'affirmative', condition: '', docItems: [] },
      baseTarget,
    );
    assert.ok(anchorWarn.ok && anchorWarn.warnings.includes('anchor_mismatch'), 'anchor advice phải cảnh báo, không loại');
    const abstractWarn = validateStructuredAdviceItem(
      { id: 'clt-loose', verb: 'gặp', object: 'kỷ luật và hòa khí', milestone: '15 phút mỗi tuần', anchor: 'người thân', polarity: 'affirmative', condition: '', docItems: [] },
      baseTarget,
    );
    assert.ok(abstractWarn.warnings.includes('object_abstract'), 'object trừu tượng phải cảnh báo');
    const condSeq = validateStructuredAdviceItem(
      { id: 'clt-loose', verb: 'rà soát', object: 'số tiền và hạn chót hợp đồng', milestone: 'trong 7 ngày', anchor: 'hợp đồng', polarity: 'affirmative', condition: 'trước khi ký kết', docItems: [] },
      { id: 'clt-loose', sentence: 'Đương số cần rà soát hợp đồng trong 7 ngày', rules: ['CL-03'], isConclusionLine: false, sectionId: 'palaces_core' },
    );
    assert.ok(condSeq.ok && condSeq.warnings.includes('condition_unexpected_anchored'), 'condition trình tự neo: ' + condSeq.codes.join('+'));
    const docInObject = validateStructuredAdviceItem(
      { id: 'clt-loose', verb: 'rà soát', object: 'số tiền hạn chót hợp đồng', milestone: 'trong 7 ngày', anchor: 'hợp đồng', polarity: 'affirmative', condition: '', docItems: [] },
      { id: 'clt-loose', sentence: 'Đương số cần rà soát hợp đồng trong 7 ngày', rules: ['CL-03'], isConclusionLine: false, sectionId: 'palaces_core' },
    );
    assert.ok(docInObject.ok, 'docItems có sẵn trong object, danh sách rỗng phải qua cổng cuối: ' + docInObject.codes.join('+'));
    const docLeft = validateStructuredAdviceItem(
      { id: 'clt-loose', verb: 'ghi', object: 'lịch công việc dự án', milestone: 'trong 7 ngày', anchor: 'hợp đồng', polarity: 'affirmative', condition: '', docItems: [] },
      { id: 'clt-loose', sentence: 'Đương số cần rà soát hợp đồng trong 7 ngày', rules: ['CL-03'], isConclusionLine: false, sectionId: 'palaces_core' },
    );
    assert.ok(docLeft.ok, 'render rời miền văn bản không bị doc trigger gốc: ' + docLeft.codes.join('+'));
    const healthLeft = validateStructuredAdviceItem(
      { id: 'clt-loose', verb: 'ghi', object: 'chi tiêu tiền quỹ', milestone: 'quá 5 triệu đồng', anchor: 'sức khỏe', polarity: 'affirmative', condition: '', docItems: [] },
      { id: 'clt-loose', sentence: 'Đương số cần giữ sức khỏe và chi tiêu ổn định', rules: ['CL-03'], isConclusionLine: false, sectionId: 'palaces_social_health' },
    );
    assert.ok(healthLeft.ok, 'render rời miền sức khỏe không bị health trigger gốc: ' + healthLeft.codes.join('+'));
    // Fact tách lớp: bỏ DIR được, marker nội tại không tự loại, ngược hướng chặn.
    assert.ok(structuredFactTokensPreserved('Khuyên: giảm rủi ro chi tiêu', 'Khuyên: Ghi chi tiêu tiền quỹ 15 phút mỗi tuần', '15 phút mỗi tuần').ok, 'bỏ từ hướng phải được');
    assert.ok(structuredFactTokensPreserved('Năm 2027 tài chính khó khăn', 'Năm 2027 tài chính khó khăn. Điều này biểu hiện ở áp lực chi tiêu và bệnh viện cùng bác sĩ.', '').ok, 'marker nội tại áp lực/bệnh viện/bác sĩ không tự loại');
    const opposite = structuredFactTokensPreserved('Năm 2027 thu nhập tăng rõ', 'Năm 2027 thu nhập giảm rõ', '');
    assert.ok(!opposite.ok && opposite.extra.includes('DIR:giảm'), 'hướng ngược phải chặn');
    const newNum = structuredFactTokensPreserved('Khuyên: ghi chi tiêu', 'Khuyên: Ghi chi tiêu 9 triệu đồng', '');
    assert.ok(!newNum.ok, 'số mới ngoài milestone phải chặn');
  });

  await check('Khuôn prompt thượng nguồn CL-08-B có ở chương 1–7 + QC/ch.8', () => {
    const serverTs = fs.readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
    const summaryTs = fs.readFileSync(new URL('../server/dossier-summary.ts', import.meta.url), 'utf8');
    for (const [label, text] of [['server.ts', serverTs], ['dossier-summary.ts', summaryTs]] as const) {
      assert.ok(text.includes('KHUÔN CÂU XU HƯỚNG BẮT BUỘC (CL-08-B)'), label + ' thiếu khuôn xu hướng');
      assert.ok(text.includes('Hư cấu'), label + ' thiếu ví dụ Bad→Good hư cấu');
      assert.ok(text.includes('ngay trong câu'), label + ' thiếu đủ hướng+miền+biểu hiện trong câu');
    }
  });

  await check('Pha 5 tích hợp structured: JSON theo ID hết CL, cờ structured truyền đúng, ≤2 lượt', async () => {
    const chart = generateChart({
      name: 'Kiểm Chứng', year: 1977, month: 7, day: 26, hour: 5,
      gender: 'male', city: 'Hà Nội', longitude: 105.85,
    } as never);
    const chapterText = [
      '1. Tổng quan', '', NEIGHBOR, LAYER1[3].sentence + '.', NEIGHBOR, LAYER1[2].sentence + '.',
    ].join('\n');
    const itemByOrig = new Map<string, AdviceFields>([
      [LAYER1[3].sentence, LAYER1[3].advice!],
      [LAYER1[2].sentence, LAYER1[2].advice!],
    ]);
    let structuredCalls = 0;
    const res = await generateWithRetry({
      basePrompt: '',
      citationRetryAddendum: '',
      initialAttempt: { rawText: chapterText, meta: {}, wasInterrupted: false },
      executeAttempt: async (attempt: {
        prompt: string;
        structured?: { responseMimeType: string; temperature: number; maxContinuations: number; responseSchema: unknown; model: string };
      }) => {
        if (attempt.structured) {
          structuredCalls += 1;
          assert.equal(attempt.structured.responseMimeType, 'application/json');
          assert.equal(attempt.structured.temperature, STRUCTURED_CL_TEMPERATURE);
          assert.equal(attempt.structured.maxContinuations, 0);
          assert.equal(attempt.structured.model, 'gemini-3.5-flash-lite', 'repair flash-lite 3.5 Saint chot 18/12');
          assert.ok(attempt.structured.responseSchema, 'thiếu responseSchema');
          const advice: StructuredAdviceItem[] = [];
          for (const line of attempt.prompt.split('\n')) {
            const m = line.match(/^\[(clt-[^\]]+)\] \([^)]*\) (.+)$/);
            if (!m) continue;
            const fields = itemByOrig.get(m[2].trim());
            if (!fields) continue;
            const [verb, object, milestone, anchor, polarity, condition, docItems] = fields;
            advice.push({ id: m[1], verb, object, milestone, anchor, polarity, condition, docItems: [...docItems] });
          }
          return {
            rawText: JSON.stringify({ advice, manifestations: [] }),
            meta: { modelUsed: 'mock-structured' },
            wasInterrupted: false,
          };
        }
        return { rawText: chapterText, meta: { modelUsed: 'mock-structured' }, wasInterrupted: false };
      },
      allowedEntries: [],
      verifyOptions: { chart, sectionId: 'chapter_overview', chapterMode: 'overview' },
      chapterMode: 'overview',
      expectedMinWords: 20,
      expectedMaxWords: 400,
      maxRetries: 2,
    } as never);
    assert.ok(structuredCalls >= 1 && structuredCalls <= 2, 'lượt structured Pha 5: ' + structuredCalls);
    assert.ok(res.llmCallCount <= MAX_CHAPTER_LLM_CALLS, 'vượt trần lượt gọi');
    assert.equal(
      res.chosenStyleAudit?.clarityViolations.length,
      0,
      'sau Pha 5 structured còn CL: ' + JSON.stringify(res.chosenStyleAudit?.clarityViolations),
    );
  });


  await check('Pha 5 CL-08-B bank tích hợp: 0 lượt LLM, chèn cùng đoạn, audit miền/biến thể', async () => {
    const chart = generateChart({
      name: 'Kiểm Chứng', year: 1977, month: 7, day: 26, hour: 5,
      gender: 'male', city: 'Hà Nội', longitude: 105.85,
    } as never);
    const chapterText = [
      '1. Tổng quan', '',
      'Phần mở đầu nêu mạch luận giải chung của chương này. Năm 2027 xu hướng tài chính khó khăn rõ. Phần tiếp nối giữ cùng mạch luận giải chung ấy.',
    ].join('\n');
    let structuredCalls = 0;
    const res = await generateWithRetry({
      basePrompt: '',
      citationRetryAddendum: '',
      initialAttempt: { rawText: chapterText, meta: {}, wasInterrupted: false },
      executeAttempt: async (attempt: { prompt: string; structured?: unknown }) => {
        if (attempt.structured) structuredCalls += 1;
        return { rawText: chapterText, meta: { modelUsed: 'mock' }, wasInterrupted: false };
      },
      allowedEntries: [],
      verifyOptions: { chart, sectionId: 'period_next', chapterMode: 'period' },
      chapterMode: 'period',
      expectedMinWords: 20,
      expectedMaxWords: 400,
      maxRetries: 2,
    } as never);
    assert.equal(structuredCalls, 0, 'bank thuần phải tốn 0 lượt LLM, nhận ' + structuredCalls);
    assert.equal(
      res.chosenStyleAudit?.clarityViolations.length, 0,
      'sau bank còn CL: ' + JSON.stringify(res.chosenStyleAudit?.clarityViolations),
    );
    const insertions = (res.pha5RewriteAudit ?? []).flatMap((a) => a.insertions ?? []);
    assert.ok(insertions.length >= 1 && insertions[0].domainId === 'tai_chinh', 'audit chèn thiếu miền/biến thể');
  });

  await check('QC structured tích hợp: dedupe câu trùng trong mục, một item áp mọi occurrence', async () => {
    const qcText = [
      '1. Tổng quan thu nhập và công việc của đương số trong giai đoạn hiện tại với nhiều biến động cần theo dõi sát sao mỗi tuần.',
      'Căn cứ: Mệnh: Thiên Cơ (Khoa), Thái Âm (Lộc).',
      'Khuyên: Trò chuyện cùng người thân 15 phút mỗi tuần để thấu hiểu.',
      '2. Quan hệ gia đình và xã hội của đương số có nhiều điểm cần dung hòa bằng trao đổi thẳng thắn với người thân trong nhà.',
      'Căn cứ: Phu Thê: Thái Dương | Giao Hữu: Liêm Trinh, Thất Sát.',
      'Khuyên: Trò chuyện cùng người thân 15 phút mỗi tuần để thấu hiểu.',
    ].join('\n');
    let structuredCalls = 0;
    let promptTargetCount = 0;
    let troChuyenTargetCount = 0;
    const res = await convergeDossierSummaryBand({
      initialText: qcText,
      chapters: [{ id: 'chapter_overview', text: NEIGHBOR }],
      kind: 'qc',
      systemInstruction: 'mock',
      normalizeBody: (raw: string) => raw,
      generateRewrite: async (
        prompt: string,
        _sys: string,
        opts?: { structured?: { maxContinuations: number; responseMimeType: string } },
      ) => {
        if (!opts?.structured) return null;
        structuredCalls += 1;
        assert.equal(opts.structured.maxContinuations, 0);
        assert.equal(opts.structured.responseMimeType, 'application/json');
        const advice: StructuredAdviceItem[] = [];
        for (const line of prompt.split('\n')) {
          const m = line.match(/^\[(clt-[^\]]+)\] \([^)]*\) (.+)$/);
          if (!m) continue;
          promptTargetCount += 1;
          if (m[2].includes('Trò chuyện cùng người thân')) troChuyenTargetCount += 1;
          const [verb, object, milestone, anchor, polarity, condition, docItems] = TRO_CHUYEN;
          advice.push({ id: m[1], verb, object, milestone, anchor, polarity, condition, docItems: [...docItems] });
        }
        return { text: JSON.stringify({ advice, manifestations: [] }), modelUsed: 'mock-structured' };
      },
    } as never);
    assert.ok(structuredCalls >= 1, 'QC chưa gọi structured');
    assert.equal(troChuyenTargetCount, 1, 'dedupe trong mục: câu trùng chỉ một target hỏi model, nhận ' + troChuyenTargetCount + '/' + promptTargetCount);
    assert.ok(
      !res.text.includes('Trò chuyện cùng người thân 15 phút mỗi tuần để thấu hiểu'),
      'câu trùng chưa được sửa hết occurrence: ' + res.text,
    );
    assert.ok(
      (res.text.match(/Gặp người thân trò chuyện tại nhà cửa 15 phút mỗi tuần/g) ?? []).length >= 2,
      'render dedupe phải áp cả hai occurrence',
    );
  });

  await check('Executor passthrough structured + cấm continuation JSON; lượt thường không đổi', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ziwei-structured-exec-'));
    const mgr = new KeyPoolManager(tmpDir);
    const fakeKey = 'AIza' + 'S'.repeat(35);
    const preview = mgr.previewBatchImport(fakeKey);
    mgr.confirmBatchImport(preview.previewSessionId);
    const schema = buildStructuredClSchema();
    const seenConfigs: Array<Record<string, unknown>> = [];
    let calls = 0;
    const factory = () => ({
      models: {
        async generateContentStream(params: { config?: Record<string, unknown> }) {
          calls += 1;
          seenConfigs.push(params.config ?? {});
          async function* gen() {
            yield { text: '{"advice":[],"manifestations":[]}' };
          }
          return gen();
        },
        async generateContent() {
          return { text: 'OK' };
        },
      },
    });
    let collected = '';
    await mgr.executeStream({
      prompt: 'structured',
      responseSchema: schema,
      responseMimeType: 'application/json',
      temperature: STRUCTURED_CL_TEMPERATURE,
      maxContinuations: 0,
      onChunk: (t: string) => { collected += t; },
      clientFactory: factory as never,
      disableJitter: true,
    });
    assert.equal(collected, '{"advice":[],"manifestations":[]}');
    assert.deepEqual(seenConfigs[0].responseSchema, schema);
    assert.equal(seenConfigs[0].responseMimeType, 'application/json');
    assert.equal(seenConfigs[0].temperature, STRUCTURED_CL_TEMPERATURE);

    // Lượt thường: không schema/mime/temperature trong config.
    seenConfigs.length = 0;
    await mgr.executeStream({
      prompt: 'thường',
      onChunk: () => {},
      clientFactory: factory as never,
      disableJitter: true,
    });
    assert.ok(!('responseSchema' in seenConfigs[0]), 'lượt thường bị gắn responseSchema');
    assert.ok(!('temperature' in seenConfigs[0]), 'lượt thường bị gắn temperature');

    // Đứt giữa JSON: cấm continuation nối văn xuôi, chỉ một call, interrupted.
    calls = 0;
    const brokenFactory = () => ({
      models: {
        async generateContentStream() {
          calls += 1;
          async function* gen() {
            yield { text: '{"advice":[{"id":"clt-1"' };
            throw Object.assign(new Error('503 UNAVAILABLE'), { status: 503 });
          }
          return gen();
        },
        async generateContent() {
          return { text: 'OK' };
        },
      },
    });
    const meta = await mgr.executeStream({
      prompt: 'structured đứt',
      responseSchema: schema,
      responseMimeType: 'application/json',
      temperature: STRUCTURED_CL_TEMPERATURE,
      onChunk: () => {},
      clientFactory: brokenFactory as never,
      disableJitter: true,
    });
    assert.equal(calls, 1, 'structured đứt giữa JSON không được continuation');
    assert.ok(meta.interrupted, 'lượt structured đứt phải interrupted để tính vòng rewrite');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });


  await check('Chu kỳ mới cắt câu CL-08: 4 vị trí + rào dự kiện duy nhất/trần/câu sạch', () => {
    const bad = 'Giai đoạn này xu hướng biến chuyển rõ rệt';
    const neighbor = 'Phần mở đầu nêu mạch luận giải chung của chương này theo trình tự đã định sẵn.';
    // Giữa đoạn + cuối đoạn: cắt được, câu sạch byte-identical còn nguyên.
    for (const text of [
      neighbor + ' ' + bad + '. ' + neighbor,
      neighbor + ' ' + bad + '.',
    ]) {
      const before = lintClarity(text, { sectionId: 'horizon_5y' }).violations;
      assert.ok(before.some((v) => v.rule === 'CL-08'), 'câu mẫu phải trượt CL-08: ' + JSON.stringify(before));
      const res = applyCl08Cuts(text, 'horizon_5y');
      assert.equal(res.cuts.length, 1, 'phải cắt đúng 1: ' + JSON.stringify(res));
      assert.ok(!res.text.includes(bad), 'câu CL-08 còn sau cắt');
      assert.ok(res.text.includes(neighbor), 'câu sạch bị hỏng khi cắt');
      assert.equal(lintClarity(res.text, { sectionId: 'horizon_5y' }).violations.filter((v) => v.rule === 'CL-08').length, 0);
    }
    // Khuyên + bullet: rào cứng không cắt.
    for (const [sentence, isConclusionLine, isBulletLine, code] of [
      ['Khuyên: ' + bad, true, false, 'cut_conclusion_line'],
      [bad, false, true, 'cut_bullet_line'],
      ['Căn cứ: ' + bad, false, false, 'cut_conclusion_line'],
    ] as const) {
      const e = cl08CutEligibility({
        sentence, rules: ['CL-08'], isConclusionLine, isBulletLine,
        paragraph: neighbor + ' ' + sentence + '. ' + neighbor, cutsInChapter: 0,
      });
      assert.equal(e.eligible, false); assert.equal(e.code, code);
    }
    // Dự kiện duy nhất: năm 2027 chỉ nằm trong câu đích.
    const sole = cl08CutEligibility({
      sentence: 'Năm 2027 xu hướng biến chuyển rõ rệt', rules: ['CL-08'],
      isConclusionLine: false, paragraph: neighbor + ' Năm 2027 xu hướng biến chuyển rõ rệt. ' + neighbor,
      cutsInChapter: 0,
    });
    assert.equal(sole.code, 'cut_sole_fact');
    // Câu đứng một mình trong đoạn, không dự kiện cứng: cắt được (chu kỳ tiếp).
    const solePara = applyCl08Cuts(neighbor + '\n\n' + bad + '.\n\n' + neighbor, 'horizon_5y');
    assert.equal(solePara.cuts.length, 1, 'sole paragraph phải cắt được: ' + JSON.stringify(solePara));
    assert.ok(!solePara.text.includes(bad) && solePara.text.includes(neighbor));
    // Trần 3/chương + không phải CL-08.
    assert.equal(cl08CutEligibility({
      sentence: bad, rules: ['CL-08'], isConclusionLine: false,
      paragraph: neighbor + ' ' + bad + '. ' + neighbor, cutsInChapter: 3,
    }).code, 'cut_cap_exceeded');
    assert.equal(cl08CutEligibility({
      sentence: bad, rules: ['CL-03'], isConclusionLine: false,
      paragraph: neighbor + ' ' + bad + '. ' + neighbor, cutsInChapter: 0,
    }).code, 'cut_not_cl08');
  });

  await check('Run15 CL-08 giữ dự kiện và nối biểu hiện đúng miền', () => {
    const samples = [
      '(Sự Kiện Trong Năm) Năm 2027 mở trục biến động mạnh mẽ tại nơi Cung Lưu Mệnh Cung tọa thủ, tác động trực tiếp đến nhịp sống nghề nghiệp và các mối quan hệ xã giao của đương số.',
      'Năm 2027 sức khỏe có xu hướng biến động mạnh mẽ trong giai đoạn này.',
      'Năm 2027 tài chính có xu hướng biến động mạnh mẽ trong giai đoạn này.',
    ];
    for (const original of samples) {
      const before = lintClarity(original, { sectionId: 'period_next' }).violations;
      assert.ok(before.some((v) => v.rule === 'CL-08'), JSON.stringify(before));
      const res = applyCl08Cuts(original, 'period_next');
      assert.equal(res.cuts.length, 1, JSON.stringify(res));
      assert.ok(res.text.includes(original.slice(0, -1)), res.text);
      assert.ok(res.text.includes(', thể hiện qua '), res.text);
      assert.ok(lintClarity(res.text, { sectionId: 'period_next' }).violations.length < before.length, res.text);
      assert.equal(applyCl08Cuts(original, 'period_next', 3).text, original);
    }
    const noDomain = 'Năm 2027 xu hướng biến chuyển rõ rệt.';
    assert.equal(applyCl08Cuts(noDomain, 'period_next').text, noDomain);
  });

  await check('Chu kỳ mới indicatorId enum + gợi ý miền ngữ cảnh + fallback hash', () => {
    const schema = JSON.stringify(buildStructuredClSchema());
    assert.ok(schema.includes('indicatorId') && schema.includes('cong_viec#0'), 'schema thiếu indicatorId enum');
    const target: StructuredTargetContext = {
      id: 'clt-ind', sentence: 'Giai đoạn này xu hướng biến chuyển rõ rệt',
      rules: ['CL-08'], isConclusionLine: false, sectionId: 'horizon_5y',
      context: 'Đương số bàn dự án với đồng nghiệp quanh hạn chót. Giai đoạn này xu hướng biến chuyển rõ rệt.',
    };
    const prompt = buildStructuredClPrompt({ sectionLabel: 'Chương 7', sectionId: 'horizon_5y', targets: [target] });
    assert.ok(prompt.includes('Miền phát hiện trong ngữ cảnh') && prompt.includes('cong_viec'), 'prompt thiếu gợi ý miền ngữ cảnh');
    assert.ok(prompt.includes('indicatorId'), 'prompt thiếu indicatorId');
    const ok = validateStructuredManifestationItem(
      { id: 'clt-ind', domainId: 'cong_viec', anchor: 'biến chuyển', indicatorId: 'cong_viec#2' },
      target, { allTargets: [target] },
    );
    assert.ok(ok.ok && ok.variantId === 'cong_viec#2', 'indicator hợp lệ phải được chọn: ' + JSON.stringify(ok));
    const wrongDomain = validateStructuredManifestationItem(
      { id: 'clt-ind', domainId: 'cong_viec', anchor: 'biến chuyển', indicatorId: 'tai_chinh#1' },
      target, { allTargets: [target] },
    );
    assert.ok(wrongDomain.ok && wrongDomain.variantId?.startsWith('cong_viec#'), 'indicator sai miền phải fallback hash cùng miền');
    assert.ok(wrongDomain.warnings.includes('indicator_fallback'), 'thiếu warning indicator_fallback');
    const mismatch = validateStructuredManifestationItem(
      { id: 'clt-ind', domainId: 'tai_chinh', anchor: 'biến chuyển', indicatorId: 'tai_chinh#1' },
      target, { allTargets: [target] },
    );
    assert.ok(!mismatch.ok && mismatch.codes.includes('domain_context_mismatch'), 'validator miền ngữ cảnh phải giữ cứng');
  });

  await check('Chu kỳ mới Pha 5 cắt sau repair thất bại + audit cuts', async () => {
    const chart = generateChart({
      name: 'Kiểm Chứng', year: 1977, month: 7, day: 26, hour: 5,
      gender: 'male', city: 'Hà Nội', longitude: 105.85,
    } as never);
    const chapterText = [
      '7. Giai đoạn', '',
      'Phần mở đầu nêu mạch luận giải chung của chương này theo trình tự đã định sẵn. Giai đoạn này xu hướng biến chuyển rõ rệt. Phần tiếp nối giữ cùng mạch luận giải chung ấy theo trình tự.',
    ].join('\n');
    let structuredCalls = 0;
    const res = await generateWithRetry({
      basePrompt: '', citationRetryAddendum: '',
      initialAttempt: { rawText: chapterText, meta: {}, wasInterrupted: false },
      executeAttempt: async (attempt: { structured?: { model: string } }) => {
        if (attempt.structured) {
          structuredCalls += 1;
          assert.equal(attempt.structured.model, 'gemini-3.5-flash-lite');
          return { rawText: JSON.stringify({ advice: [], manifestations: [] }), meta: { modelUsed: STRUCTURED_CL_REPAIR_MODEL }, wasInterrupted: false };
        }
        return { rawText: chapterText, meta: { modelUsed: 'mock' }, wasInterrupted: false };
      },
      allowedEntries: [],
      verifyOptions: { chart, sectionId: 'horizon_5y', chapterMode: 'horizon' },
      chapterMode: 'horizon', expectedMinWords: 20, expectedMaxWords: 400, maxRetries: 2,
    } as never);
    assert.ok(structuredCalls >= 1 && structuredCalls <= 2, 'repair tối đa 2 vòng: ' + structuredCalls);
    assert.ok(!res.chosenBodyText.includes('xu hướng biến chuyển rõ rệt'), 'câu CL-08 phải bị cắt sau repair thất bại');
    const cuts = (res.pha5RewriteAudit ?? []).flatMap((a) => a.cuts ?? []);
    assert.ok(cuts.length >= 1, 'audit cuts thiếu');
  });


  await check('Run19 không xóa hành động và sự kiện trong checkpoint run18', () => {
    const checkpoint = '/home/hatch/workspace/ziwei-kb-distill/work/goi-b/live-goic/run18-capbu/saint-goic-checkpoint.json';
    const data = JSON.parse(fs.readFileSync(checkpoint, 'utf8')) as { chapters: Array<{ id: string; text: string }> };
    const cases: Array<[string, string[]]> = [
      ['chapter_overview', ['Ghi chép rõ ràng mọi thỏa thuận cá nhân', 'hoàn tất cam kết trước 17 giờ']],
      ['palaces_social_health', ['va chạm', 'cạnh tranh ngầm']],
      ['horizon_10y', ['kiểm tra kỹ điều khoản hợp đồng nhà cửa', 'giữ lại các hóa đơn bảo trì', '30 phút mỗi ngày trò chuyện']],
      ['quick_conclusion', ['vận hành ổn định nhờ năng lực', 'đối mặt với áp lực tái cấu trúc']],
    ];
    for (const [id, phrases] of cases) {
      const chapter = data.chapters.find((item) => item.id === id);
      assert.ok(chapter, id);
      const cut = applyCl08Cuts(chapter.text, id);
      const fix = applyCl03DescriptiveFix(cut.text, id);
      for (const phrase of phrases) assert.ok(fix.text.includes(phrase), id + ': ' + phrase);
    }
  });

  await check('Run18 giữ áp lực, hành động và số liệu run17', () => {
    const cases = [
      ['horizon_5y', 'Đương số đối mặt với áp lực tâm lý và các vấn đề sức khỏe tiềm ẩn, cần chú ý điều chỉnh nhịp độ sinh hoạt để duy trì thể lực.', ['đối mặt với áp lực tâm lý và các vấn đề sức khỏe tiềm ẩn', 'đi bộ 20 phút mỗi ngày']],
      ['horizon_10y', 'Việc xử lý hồ sơ pháp lý đòi hỏi kiểm tra sẵn 2 bản sao hồ sơ và hạn chót nộp giấy tờ để tránh tranh chấp ở hợp đồng dự án, ghi thu nhập sổ sách.', ['2 bản sao hồ sơ', 'hạn chót nộp giấy tờ', 'để tránh tranh chấp ở hợp đồng dự án', 'ghi thu nhập sổ sách']],
      ['horizon_10y', 'Công việc chuyên môn biến chuyển rõ khi ký hợp đồng dự án, ghi thu nhập sổ sách nhờ sự hỗ trợ của các sao tốt hội chiếu tại nơi làm việc.', ['biến chuyển rõ khi ký hợp đồng dự án', 'hạn chót và người ký trước 3 ngày', 'ghi thu nhập vào sổ sách mỗi 1 tháng']],
    ] as const;
    for (const [section, sentence, expected] of cases) {
      const result = applyCl03DescriptiveFix(sentence, section);
      for (const phrase of expected) assert.ok(result.text.includes(phrase), result.text);
      assert.equal(lintClarity(result.text, { sectionId: section }).violations.filter(v => v.rule === 'CL-03' || v.rule === 'CL-05').length, 0, result.text);
      assert.ok(!/số tiền và người ký|sao tốt/u.test(result.text), result.text);
    }
    const contract = applyCl03DescriptiveFix(cases[2][1], 'horizon_10y');
    assert.equal(contract.text, 'Công việc chuyên môn biến chuyển rõ khi ký hợp đồng dự án, theo hạn chót và người ký trước 3 ngày. Đương số ghi thu nhập vào sổ sách mỗi 1 tháng.');
    assert.equal(lintClarity(contract.text, { sectionId: 'horizon_10y' }).violations.length, 0, contract.text);
    const negative = 'Năm 2029 đương số đối mặt với áp lực tâm lý và các vấn đề sức khỏe tiềm ẩn do công việc, cần chú ý điều chỉnh nhịp độ sinh hoạt để duy trì thể lực.';
    const result = applyCl03DescriptiveFix(negative, 'horizon_5y');
    assert.ok(result.text.includes('2029') && result.text.includes('áp lực tâm lý') && result.text.includes('do công việc'), result.text);
  });

  await check('Chu kỳ run5 tuyến A trung hòa modal thành ngữ CL-03/CL-05', () => {
    const text = 'Công danh của đương số giữ được sự ổn định nhờ Thiên Lương thế mạnh, Lộc Tồn và Thiên Quý đóng tại cung, dẫu đôi lúc vấp phải Địa Không và Thiên Không gây biến động bất ngờ. Đương số kiểm tra giấy tờ trong 7 ngày.';
    const r = applyCl03DescriptiveFix(text, 'palaces_core');
    assert.equal(r.fixes.length, 1);
    assert.equal(r.fixes[0].route, 'idiom');
    assert.ok(r.text.includes('gặp Địa Không'));
    assert.ok(r.text.includes('Thiên Lương'));
  });

  await check('Chu kỳ run5 tuyến C fallback mốc câu khuyên thật thiếu mốc', () => {
    const text = 'Đương số cần phân tách rõ việc nội bộ gia đình và việc xã hội để tránh rối trí.';
    const r = applyCl03DescriptiveFix(text, 'horizon_5y');
    assert.equal(r.fixes.length, 1);
    assert.equal(r.fixes[0].route, 'milestone');
    assert.ok(r.text.includes('trong 7 ngày'));
  });

  await check('Chu kỳ run5 âm tính: câu khuyên thật không bị cắt, Khuyên không sửa', () => {
    const advice = 'Đương số lên lịch hẹn gặp trực tiếp, đối chiếu điều khoản hợp đồng và phân công rõ công việc cho từng thành viên tham gia dự án. Câu kề giữ mạch chương này theo trình tự đã định sẵn từ trước.';
    const r1 = applyCl03DescriptiveFix(advice, 'horizon_10y');
    assert.ok(r1.fixes.length >= 1, 'tuyến cuối xử lý câu khuyên thật còn vi phạm');
    const khuyen = 'Khuyên: Đương số cần cân nhắc kỹ lưỡng mọi việc.';
    const r2 = applyCl03DescriptiveFix(khuyen, 'palaces_core');
    assert.ok(r2.fixes.every((f) => f.route !== 'cut'), 'Khuyên không bị cắt');
    assert.ok(r2.text.startsWith('Khuyên:'), 'giữ tiền tố Khuyên');
  });


  await check('Chu kỳ run6 tuyến template advice xác định', () => {
    const text = 'Đương số nên chủ động sắp xếp lại không gian sống và bàn làm việc để tạo ra nguồn năng lượng tích cực, hỗ trợ tốt hơn cho công việc hằng ngày [Nguồn: NH-METH-03]. Câu kề giữ mạch chương này theo trình tự đã định sẵn.';
    const r = applyCl03DescriptiveFix(text, 'year_2027');
    assert.equal(r.fixes.length, 1);
    assert.equal(r.fixes[0].route, 'template');
    assert.ok(r.text.includes('trong 7 ngày'));
  });


  await check('Chu kỳ run7 template Khuyên/Tóm lại + idiom sức khỏe', () => {
    const t1 = 'Khuyên: Trò chuyện 30 phút mỗi tối với vợ.';
    const r1 = applyCl03DescriptiveFix(t1, 'horizon_10y');
    assert.equal(r1.fixes[0]?.route, 'template');
    assert.ok(r1.text.startsWith('Khuyên:'));
    const t2 = 'Thể chất và sức khỏe tạng phủ của đương số cần được chăm sóc kỹ lưỡng do Tả Phù, Văn Khúc.';
    const r2 = applyCl03DescriptiveFix(t2, 'palaces_social_health');
    assert.equal(r2.fixes[0]?.route, 'idiom');
  });


  await check('Chu kỳ run8 tách câu CL-05 dài + idiom ưu tiên sức khỏe', () => {
    const t1 = 'Đương số cần lập biên bản ghi rõ 3 triệu đồng là mức tối đa, thời hạn chuyển khoản trước ngày 10, kèm điều kiện điểm số đạt loại khá và chữ ký xác nhận của con.';
    const r1 = applyCl03DescriptiveFix(t1, 'palaces_family');
    assert.ok(r1.fixes.length >= 1);
    const t2 = 'Năm 2035 gia đạo có tin vui, tuy nhiên sức khỏe cá nhân cần được ưu tiên hàng đầu, tránh làm việc quá sức gây kiệt quệ.';
    const r2 = applyCl03DescriptiveFix(t2, 'horizon_5y');
    assert.ok(r2.fixes.length >= 1);
  });

  await check('Run12: ba câu An và âm tính object miền', () => {
    const sentences = [
      'Khuyên: Đương số tự lập tài chính, không nhờ người thân đứng tên văn bản.',
      'Đương số cần phân định rõ rệt giới hạn công việc và tài chính khi hợp tác chung.',
      'Đương số cần kiểm chứng kỹ năng lực và uy tín của đối tác trước khi giao phó công việc trong dài.',
    ];
    for (const sentence of sentences) {
      const before = lintClarity(sentence, { sectionId: 'palaces_core' }).violations;
      const result = applyCl03DescriptiveFix(sentence, 'palaces_core');
      const after = lintClarity(result.text, { sectionId: 'palaces_core' }).violations;
      assert.ok(result.fixes.some((f) => f.route === 'template' || f.route === 'milestone'), sentence);
      assert.ok(result.fixes.every((f) => f.route !== 'cut'), sentence);
      assert.equal(after.length, 0, result.text);
      assert.ok(violationMultisetNonRegressing(before, after).ok);
      if (sentence.startsWith('Khuyên:')) assert.ok(result.text.startsWith('Khuyên:'));
    }
    const vague = 'Khuyên: Đương số cần cân nhắc kỹ lưỡng mọi việc.';
    const result = applyCl03DescriptiveFix(vague, 'palaces_core');
    assert.ok(result.fixes.every((f) => f.route !== 'template'));
  });

  await check('Run13: template đối thoại và biến thể có object miền', () => {
    const sentences = [
      'Tóm lại: Đương số đối thoại trực tiếp với vợ mỗi tối 15 phút về chi tiêu gia đình.',
      'Tóm lại: Đương số tâm sự trực tiếp với vợ mỗi tối 15 phút về chi tiêu gia đình.',
      'Tóm lại: Đương số bàn bạc trực tiếp với vợ mỗi tối 15 phút về chi tiêu gia đình.',
    ];
    for (const sentence of sentences) {
      const before = lintClarity(sentence, { sectionId: 'palaces_core' }).violations;
      const result = applyCl03DescriptiveFix(sentence, 'palaces_core');
      const after = lintClarity(result.text, { sectionId: 'palaces_core' }).violations;
      assert.ok(before.length > 0, sentence);
      assert.equal(result.fixes[0]?.route, 'template', sentence);
      assert.ok(result.text.startsWith('Tóm lại:'), result.text);
      assert.equal(after.length, 0, result.text);
      assert.ok(violationMultisetNonRegressing(before, after).ok);
    }
    const vague = 'Tóm lại: Đương số đối thoại trực tiếp mỗi tối 15 phút.';
    const result = applyCl03DescriptiveFix(vague, 'palaces_core');
    assert.ok(result.fixes.every((f) => f.route !== 'template'), result.text);
  });

  await check('Run14: bốn câu hồi quy và âm tính ánh xạ', () => {
    const sentences = [
      'Tóm lại: Rà soát lại tất cả 10 hóa đơn chi tiêu trong tháng, giữ lại các biên lai quan trọng trước ngày 5 hàng tháng.',
      'Việc tích lũy điền sản và quản lý gia đạo có nền móng vững chắc nhưng cần đề phòng tranh chấp pháp lý nhỏ.',
      'Năm hai nghìn không trăm hai mươi chín, công việc chuyên môn đòi hỏi sự tập trung cao độ để tránh sai sót giấy tờ; sức khỏe cá nhân cần được quan tâm đúng mức.',
    ];
    for (const sentence of sentences) {
      const before = lintClarity(sentence, { sectionId: 'horizon_10y' }).violations;
      const result = applyCl03DescriptiveFix(sentence, 'horizon_10y');
      const after = lintClarity(result.text, { sectionId: 'horizon_10y' }).violations;
      assert.ok(before.length > 0, sentence);
      assert.ok(result.fixes.length > 0, sentence);
      assert.equal(after.length, 0, result.text);
      assert.ok(violationMultisetNonRegressing(before, after).ok, result.text);
    }
    const trend = 'Cơ hội công việc và tài lộc của đương số trong dài hạn này biến động đan xen giữa tích lũy điền sản và ngoại giao xã.';
    const paragraph = NEIGHBOR + ' ' + trend + ' ' + NEIGHBOR;
    const before = lintClarity(paragraph, { sectionId: 'horizon_10y' }).violations;
    assert.ok(before.some((v) => v.sentence.includes('tích lũy điền sản')));
    const cut = applyCl08Cuts(paragraph, 'horizon_10y');
    const fixed = applyCl03DescriptiveFix(cut.text, 'horizon_10y');
    const after = lintClarity(fixed.text, { sectionId: 'horizon_10y' }).violations;
    assert.ok(cut.cuts.length + fixed.fixes.length > 0);
    assert.equal(after.length, 0, fixed.text);
    assert.ok(violationMultisetNonRegressing(before, after).ok);
    const control = 'Tóm lại: Đương số kiểm soát chi tiêu gia đình và ghi chép mỗi tối 15 phút.';
    const controlResult = applyCl03DescriptiveFix(control, 'palaces_core');
    assert.ok(!controlResult.fixes.some((f) => f.route === 'template') || controlResult.text.includes('kiểm soát'), controlResult.text);
    const vague = 'Tóm lại: Đương số rà soát kỹ lưỡng mọi việc mỗi tuần.';
    assert.ok(applyCl03DescriptiveFix(vague, 'palaces_core').fixes.every((f) => f.route !== 'template'));
  });

  await check('Run19 giữ hai hành động trong lời khuyên ghi chép', () => {
    const original = 'Khuyên: Ghi chép rõ ràng mọi thỏa thuận cá nhân, hoàn tất cam kết trước 17 giờ hằng ngày.';
    const result = applyCl03DescriptiveFix(original, 'chapter_overview');
    assert.match(result.text, /Ghi chép rõ ràng mọi thỏa thuận cá nhân và hoàn tất cam kết trước 17 giờ hằng ngày/);
    assert.deepEqual(lintClarity(result.text, { sectionId: 'chapter_overview' }).violations, []);
    assert.ok(result.fixes.some((fix) => fix.route === 'template'));
  });

  await check('Run16 replay năm câu run15 và ca âm', () => {
    const cases = [
      ['quick_conclusion', 'Thể trạng và sức khỏe duy trì ổn định nhưng đòi hỏi đương số chú trọng bảo dưỡng cơ thể khi bước sang chu kỳ mới của tuổi trung niên'],
      ['chapter_overview', 'Tóm lại: Đương số sở hữu nội tâm sâu sắc, trí tuệ minh mẫn nhưng đôi khi tự gánh vác áp lực tình cảm thái quá'],
      ['period_next', 'Khuyên: Quyết định ngay các khoản chi dưới 5 triệu đồng, giữ lại các khoản lớn để rà soát sau 3 ngày'],
      ['horizon_5y', 'Tóm lại: Chuyển Đại Hạn sang Tật Ách, đương số cần ưu tiên bảo dưỡng sức khỏe'],
      ['horizon_5y', 'Góc Tây Nam thuần âm đòi hỏi sự thận trọng, không nên để người lớn tuổi ở một mình tại vị trí này nhằm tránh cảm giác cô độc và hỗ trợ tốt cho các mối quan hệ H'],
    ];
    for (const [sectionId, sentence] of cases) {
      const before = lintClarity(sentence, { sectionId }).violations;
      const result = applyCl03DescriptiveFix(sentence, sectionId);
      const after = lintClarity(result.text, { sectionId }).violations;
      assert.ok(before.some((v) => v.rule === 'CL-03'), sentence);
      assert.ok(result.fixes.length > 0, sentence);
      assert.equal(after.length, 0, result.text);
      assert.ok(violationMultisetNonRegressing(before, after).ok, result.text);
      assert.ok(result.fixes.every((f) => f.route !== 'cut'), sentence);
      if (sectionId === 'period_next') {
        assert.match(result.text, /dưới 5 triệu đồng/);
        assert.match(result.text, /sau 3 ngày/);
        assert.match(result.text, /giữ lại các khoản lớn/);
      }
      if (sentence.startsWith('Góc Tây Nam')) assert.match(result.text, /không nên để người lớn tuổi ở một mình/iu);
      if (sentence.startsWith('Tóm lại:')) assert.ok(result.text.startsWith('Tóm lại:'));
    }
    const negative = 'Tóm lại: Đương số cân nhắc mọi việc thật kỹ lưỡng.';
    const result = applyCl03DescriptiveFix(negative, 'chapter_overview');
    assert.ok(result.fixes.every((f) => f.route !== 'cut' && f.route !== 'template'));
    const numeric = 'Khuyên: Quyết định các khoản chi dưới 5 triệu đồng và rà soát sau 3 ngày.';
    const guarded = applyCl03DescriptiveFix(numeric, 'period_next');
    assert.ok(guarded.text.includes('5 triệu') && guarded.text.includes('3 ngày'));
  });

  await check('Run16 QC áp dụng sửa mô tả CL-03', async () => {
    const sentence = 'Thể trạng và sức khỏe duy trì ổn định nhưng đòi hỏi đương số chú trọng bảo dưỡng cơ thể khi bước sang chu kỳ mới của tuổi trung niên';
    const res = await convergeDossierSummaryBand({
      initialText: sentence + '.', chapters: [], kind: 'qc', systemInstruction: 'mock',
      normalizeBody: (raw: string) => raw, generateRewrite: async () => null,
    });
    assert.ok(!res.text.includes(sentence), res.text);
    assert.ok(res.metrics?.clRewriteAudit?.some((a) => a.outcome.startsWith('cl03_fix_')));
  });

  await check('Run17 replay Saint toàn chương và rào C-S1', () => {
    const checkpoint = '/home/hatch/workspace/ziwei-kb-distill/work/goi-b/live-goic/run16-capbu/saint-goic-checkpoint.json';
    if (fs.existsSync(checkpoint)) {
      const data = JSON.parse(fs.readFileSync(checkpoint, 'utf8')) as { chapters: Array<{ id: string; text: string }> };
      for (const chapter of data.chapters) {
        const cut = applyCl08Cuts(chapter.text, chapter.id);
        const fix = applyCl03DescriptiveFix(cut.text, chapter.id);
        assert.deepEqual(lintClarity(fix.text, { sectionId: chapter.id }).violations, [], chapter.id);
        assert.ok(fix.fixes.length <= 3, chapter.id);
        if (chapter.id === 'period_next') {
          assert.ok(fix.text.includes('Năm 2027 (51 tuổi) mở trục biến động tại Cung Lưu Mệnh Cung (Đinh Mùi) trùng cung Giao Hữu gốc, thể hiện qua '));
        }
      }
    }
    const original = 'Năm 2027 (51 tuổi) mở trục biến động tại Cung Lưu Mệnh Cung (Đinh Mùi) trùng cung Giao Hữu gốc';
    for (const prefix of ['', '- ']) {
      const data = JSON.parse(fs.readFileSync(checkpoint, 'utf8')) as { chapters: Array<{ id: string; text: string }> };
      const chapter = data.chapters.find((item) => item.id === 'period_next');
      assert.ok(chapter);
      const text = prefix + chapter.text;
      const result = applyCl08Cuts(text, 'period_next');
      assert.ok(result.text.startsWith(prefix + original + ', thể hiện qua '), result.text);
      assert.ok(result.text.split('\n')[0].startsWith(prefix + original + ', thể hiện qua '));
      assert.ok(!lintClarity(result.text, { sectionId: 'period_next' }).violations.some((v) => v.rule === 'CL-08'));
    }
    const body = 'Đương số ghi 2 khoản chi vào sổ mỗi tuần.';
    const first = 'Tóm lại: Dòng tiền và hậu phương ổn định nhờ sao tốt hỗ trợ kịp thời.';
    const second = 'Tóm lại: Thị phi giấy tờ và chi phí bất ngờ gây căng thẳng dòng tiền.';
    const dedup = applyCl03DescriptiveFix(body + '\n\n' + first + '\n\n' + second, 'period_next');
    assert.equal((dedup.text.match(/Tóm lại: Đương số ghi 2 khoản chi vào sổ mỗi tuần/gu) ?? []).length, 1);
    const otherChapter = applyCl03DescriptiveFix(first, 'chapter_overview');
    assert.ok(!otherChapter.text.includes('Đương số ghi 3 mục tiêu công việc vào sổ mỗi tuần'), 'không tái dụng câu thân từ chương khác');
    const isolated = 'Tóm lại: Đương số cân nhắc mọi việc thật kỹ lưỡng.';
    assert.ok(applyCl03DescriptiveFix(isolated, 'chapter_overview').fixes.every((fix) => fix.route !== 'template'));
    const abstract = 'Đương số cần duy trì thái độ thận trọng trong gia đình.\n\nTóm lại: Đương số cân nhắc mọi việc thật kỹ lưỡng.';
    assert.ok(!applyCl03DescriptiveFix(abstract, 'chapter_overview').text.includes('Tóm lại: Đương số cần duy trì thái độ'));
    assert.equal(applyCl03DescriptiveFix('Tóm lại: Đương số cân nhắc mọi việc thật kỹ lưỡng.', 'period_next', 3).fixes.length, 0);
  });

  await check('Run22 khử câu CL-08 trùng nguyên văn, giữ bản đầu', () => {
    const dup = 'Đương số bước vào giai đoạn chuyển dịch bước ngoặt khi Đại Hạn dần khép lại để bước sang Đại Hạn mới tại Tật Ách.';
    const text = dup + ' ' + dup;
    const before = lintClarity(text, { sectionId: 'horizon_5y' }).violations;
    const result = applyCl03DescriptiveFix(text, 'horizon_5y');
    const after = lintClarity(result.text, { sectionId: 'horizon_5y' }).violations;
    assert.equal(result.text.split(dup).length - 1, 1, result.text);
    assert.ok(after.length < before.length, JSON.stringify({ before, after }));
    assert.ok(result.fixes.some((f) => f.targetId === 'run22-dedupe'));
    const clean = 'Đương số ghi 2 khoản chi vào sổ mỗi tuần.';
    assert.equal(applyCl03DescriptiveFix(clean + ' ' + clean, 'horizon_5y').text, clean + ' ' + clean);
  });

  await check('Run23 idiom sức khỏe tách hành động + đọc điều khoản trước khi ký', () => {
    const cases = [
      ['palaces_social_health', 'Đương số cần duy trì chế độ ăn uống đúng giờ, ngủ đủ 7 tiếng mỗi đêm và đi khám sức khỏe tổng quát định kỳ vào tháng 6 hằng năm để kiểm soát ổn định các chỉ số cơ thể.'],
      ['horizon_5y', 'Năm 2033 (Quý Sửu, 57 tuổi) công việc nội bộ và giấy tờ liên quan đến nhà cửa tại cung Huynh Đệ (Sửu) cần kiểm tra kỹ các điều khoản cam kết.'],
    ];
    for (const [sectionId, sentence] of cases) {
      const result = applyCl03DescriptiveFix(sentence, sectionId);
      assert.deepEqual(lintClarity(result.text, { sectionId }).violations, [], result.text);
      assert.ok(result.fixes.length > 0, sentence);
    }
  });

  await check('Run24 tách Khuyên đa hành động social_health', () => {
    const cases = [
      'Khuyên: Giữ lại toàn bộ biên lai giấy tờ và hồ sơ nhà đất của gia đình trong tủ khóa có chìa riêng, lập bảng kê chi tiết các khoản giao dịch tài chính với trưởng bối trước ngày 15 hàng tháng.',
      'Khuyên: Lập danh sách 5 người thân thiết để giữ liên lạc định kỳ qua điện thoại vào ngày cuối tuần, không vay mượn tiền bạc với người ngoài mà không có giấy cam kết trả nợ trong 30 ngày.',
      'Khuyên: Rà soát lại danh sách đối tác làm ăn trước ngày 20 hằng tháng, chấm dứt hợp tác với 2 cá nhân có biểu hiện gian dối tài chính hoặc chậm trễ bàn giao công việc quá 7 ngày.',
    ];
    for (const sentence of cases) {
      const result = applyCl03DescriptiveFix(sentence, 'palaces_social_health');
      assert.deepEqual(lintClarity(result.text, { sectionId: 'palaces_social_health' }).violations, [], result.text);
      assert.ok(result.fixes.length > 0, sentence);
    }
  });

  await check('Run25 idiom tranh chấp họ hàng + bullet điều khoản', () => {
    const cases = [
      ['chapter_overview', 'Khi đối diện với các tranh chấp họ hàng, đương số ghi rõ 2 nguyên tắc ứng xử và giới hạn thời gian giải quyết trong 7 ngày để tránh tranh cãi kéo dài [Nguồn: Nghê Hải Hạ].'],
      ['horizon_10y', '3. Ghi rõ 3 điều khoản: tổng tiền 50 triệu đồng, hạn 6 tháng, điều kiện phạt cọc trên giấy tờ.'],
    ];
    for (const [sectionId, sentence] of cases) {
      const result = applyCl03DescriptiveFix(sentence, sectionId);
      assert.deepEqual(lintClarity(result.text, { sectionId }).violations, [], result.text);
      assert.ok(result.fixes.length > 0, sentence);
    }
  });

  await check('Run33 mô tả dài trung hòa thành ngữ và tách câu', () => {
    const cases = [
      'Sự kết hợp giữa các hóa tinh tạo nên quỹ đạo cuộc đời hanh thông, danh vọng và tài lộc luôn song hành dù đôi khi phải đối mặt với thử thách bất ngờ từ bên ngoài.',
      'Bức tranh sự nghiệp của đương số có nhiều cơ hội phát triển thuận lợi trong tương lai, công việc và thu nhập thường song hành dù đôi khi phải đối mặt với những thay đổi bất ngờ từ môi trường bên ngoài.',
      'Các sao trong cung Quan Lộc đem đến nhiều cơ hội phát triển thuận lợi cho công việc của đương số trong cuộc sống, danh vọng và thu nhập vẫn song hành dù đôi khi phải đối mặt với những thay đổi bất ngờ từ môi trường làm việc bên ngoài.',
    ];
    for (const sentence of cases) {
      const before = lintClarity(sentence, { sectionId: 'chapter_overview' }).violations;
      assert.ok(before.some(v => v.rule === 'CL-03') && before.some(v => v.rule === 'CL-05'), sentence);
      const result = applyCl03DescriptiveFix(sentence, 'chapter_overview');
      assert.ok(result.fixes.length > 0, sentence);
      assert.deepEqual(lintClarity(result.text, { sectionId: 'chapter_overview' }).violations, [], result.text);
      assert.equal(result.text, sentence.replace('phải đối mặt với', 'gặp').replace(', ', '. ').replace(/\. (\p{L})/u, (_, c: string) => '. ' + c.toUpperCase()));
    }
    const clean = 'Danh vọng và tài lộc luôn song hành dù đôi khi gặp thử thách từ bên ngoài.';
    assert.deepEqual(lintClarity(clean, { sectionId: 'chapter_overview' }).violations, []);
    assert.equal(applyCl03DescriptiveFix(clean, 'chapter_overview').text, clean);
    const advice = 'Đương số cần chuẩn bị kế hoạch cho công việc và gia đình trong thời gian sắp tới, khi phải đối mặt với những thay đổi bất ngờ từ môi trường bên ngoài và các mối quan hệ xung quanh.';
    assert.ok(applyCl03DescriptiveFix(advice, 'chapter_overview').fixes.every(f => f.route !== 'idiom'));
  });

  await check('Run30 kế hoạch phân công giữ các việc và hạn', () => {
    const cases = [
      'Đương số lập danh sách việc họ tộc cần xử lý, phân công rõ người phụ trách và ấn định hạn hoàn thành trong 10 ngày.',
      'Đương số lập danh sách việc gia tộc cần xử lý, phân công rõ người phụ trách và ấn định hạn hoàn thành trong 14 ngày.',
    ];
    for (const sentence of cases) {
      assert.ok(lintClarity(sentence, { sectionId: 'chapter_overview' }).violations.some(v => v.rule === 'CL-03'), sentence);
      const result = applyCl03DescriptiveFix(sentence, 'chapter_overview');
      assert.equal(result.text, sentence.replace(', phân công', ' và phân công'));
      assert.ok(!lintClarity(result.text, { sectionId: 'chapter_overview' }).violations.some(v => v.rule === 'CL-03'), result.text);
      for (const part of sentence.replace(/[.,]/gu, '').split(/\s+/u)) assert.ok(result.text.includes(part), result.text);
    }
    const clean = 'Đương số ghi 2 khoản chi vào sổ mỗi tuần.';
    assert.equal(applyCl03DescriptiveFix(clean, 'chapter_overview').text, clean);
    const cleanPlan = 'Đương số lập danh sách công việc cần xử lý, phân công rõ người phụ trách và ấn định hạn hoàn thành trong 14 ngày.';
    assert.equal(applyCl03DescriptiveFix(cleanPlan, 'chapter_overview').text, cleanPlan);
  });

  await check('Run30 câu đa hành động QC/Tóm lại/checklist tách giữ dự kiện', () => {
    const cases: [string, string, string[]][] = [
      ['quick_conclusion', '4. Vận hạn và sức khỏe: Đương số ghi 2 đầu việc vào sổ mỗi tuần. Đương số duy trì chế độ sinh hoạt điều độ, kiểm soát chặt chẽ các chi phí sửa sang nhà cửa và giấy tờ giao dịch.', ['sinh hoạt điều độ', 'chi phí sửa sang nhà cửa', 'giấy tờ giao dịch']],
      ['chapter_overview', 'Tóm lại: Đương số giữ vững tinh thần hướng thiện, phân loại hồ sơ gia tộc và giải quyết dứt điểm từng việc theo danh sách.', ['tinh thần hướng thiện', 'hồ sơ gia tộc', 'danh sách']],
      ['horizon_10y', '2. Điều hành công việc và chuyên môn: Đương số lập bảng đầu việc theo tuần, ghi rõ người phụ trách và hạn bàn giao trước 17 giờ thứ Sáu khi ký hợp đồng dự án, ghi thu nhập sổ sách.', ['bảng đầu việc theo tuần', 'người phụ trách', '17 giờ thứ Sáu', 'hợp đồng dự án', 'thu nhập']],
    ];
    for (const [sectionId, text, keep] of cases) {
      assert.ok(lintClarity(text, { sectionId }).violations.length > 0, text);
      const result = applyCl03DescriptiveFix(text, sectionId);
      assert.deepEqual(lintClarity(result.text, { sectionId }).violations, [], result.text);
      for (const part of keep) assert.ok(result.text.includes(part), result.text);
    }
  });

  await check('Run26 CL-01 kèm CL-03 vào ứng viên + idiom horizon', () => {
    const cases = [
      ['palaces_core', 'Điểm cần lưu ý là sự xuất hiện của Thiên Đồng tự hóa Kỵ, khiến cho các kế hoạch tài chính dễ bị thay đổi vào phút chót.'],
      ['horizon_5y', 'Năm 2031 (Tân Hợi, 55 tuổi) quan hệ xã giao và hợp tác bên ngoài mở rộng nhưng tiềm ẩn rủi ro tranh chấp giấy tờ, dòng tiền đầu tư cần kiểm soát chặt chẽ.'],
      ['horizon_5y', 'Năm 2033 (Quý Sửu, 57 tuổi) công việc và tài chính có chiều hướng khởi sắc nhờ sự hỗ trợ từ người thân, tuy nhiên các khoản chi lớn cần có kế hoạch dự phòng.'],
    ];
    for (const [sectionId, sentence] of cases) {
      const result = applyCl03DescriptiveFix(sentence, sectionId);
      assert.deepEqual(lintClarity(result.text, { sectionId }).violations, [], result.text);
      assert.ok(result.fixes.length > 0, sentence);
    }
  });

  await check('Run27 Pha7 gate-repair: đích danh r01/long/ratio + tách xác định + parse', () => {
    const text = [
      'Sự nghiệp và tài chính của đương số trong đại hạn hiện tại chịu sự chi phối mạnh mẽ từ các biến động tiền bạc và sự hỗ trợ ngầm của bộ sao phúc thiện, đòi hỏi sự cẩn trọng cao độ trong đầu tư.',
      '',
      '1. Tại Tý và Phúc Đức tại Thìn phản ánh đời sống tình cảm và nội tâm dễ phát sinh bất hòa, lo nghĩ thái quá.',
      'Căn cứ: Phúc Đức: Cự Môn (thế yếu, Kỵ).',
      'Khuyên: Dành 15 phút trò chuyện trực tiếp mỗi tối với vợ.',
    ].join('\n');
    const targets = collectGateTargets({
      text,
      openingSentence: text.split('\n')[0],
      openingWords: 45,
      ratioExceeded: true,
    });
    assert.ok(targets.some((t) => t.kind === 'opening' && t.maxWords === 32), JSON.stringify(targets));
    assert.ok(targets.some((t) => t.kind === 'ratio'), JSON.stringify(targets));
    assert.ok(!targets.some((t) => t.sentence.startsWith('Căn cứ') || t.sentence.startsWith('Khuyên')));
    const split = deterministicSplitCandidate(
      'Tại Tý và Phúc Đức tại Thìn phản ánh đời sống tình cảm và nội tâm dễ phát sinh bất hòa, lo nghĩ thái quá.',
    );
    assert.ok(split && split.includes('. Lo nghĩ thái quá.'), String(split));
    const prompt = buildGateRepairPrompt(targets, ['[g-opening] quá dài']);
    assert.ok(prompt.includes('g-opening') && prompt.includes('PHẢN HỒI'));
    const parsed = parseGateRepairPayload('{"items":[{"id":"g-opening","replacement":"Đương số cần cẩn trọng khi đầu tư."}]}');
    assert.equal(parsed?.get('g-opening'), 'Đương số cần cẩn trọng khi đầu tư.');
    assert.equal(parseGateRepairPayload('không phải json'), null);
    assert.ok(numbersPreservedSubset('Năm 2027 đương số 51 tuổi.', 'Năm 2027 đương số cần ghi sổ.'));
    const famOpen = 'Hôn nhân của đương số trải qua nhiều giai đoạn thử thách và khoảng cách tình cảm do sao Thái Dương thế yếu tọa thủ hãm địa hội cùng Giải Thần gây ra [Nguồn: NH-STAR-012].';
    const shortened = deterministicOpeningShorten(famOpen);
    assert.ok(shortened && shortened.split('.')[0].split(/\s+/).length <= 25, String(shortened));
    assert.deepEqual(lintClarity(shortened!, { sectionId: 'palaces_family' }).violations, []);
    const breath = applyCl03DescriptiveFix('Khuyên: Hít thở sâu 15 phút mỗi sáng sớm.', 'quick_conclusion');
    assert.deepEqual(lintClarity(breath.text, { sectionId: 'quick_conclusion' }).violations, [], breath.text);
    assert.ok(breath.text.includes('15 phút') && breath.fixes.length > 0, breath.text);
    assert.ok(!numbersPreservedSubset('Năm 2027 đương số 51 tuổi.', 'Năm 2028 đương số cần ghi sổ.'));
  });

  await check('Tối ưu test 2: det-first trước Pha5 + repair 503 fail-fast không vòng 2', async () => {
    const chart = generateChart({
      name: 'Kiểm Chứng', year: 1977, month: 7, day: 26, hour: 5,
      gender: 'male', city: 'Hà Nội', longitude: 105.85,
    } as never);
    const chapterText = [
      '1. Tổng quan', '',
      'Phần mở đầu nêu mạch luận giải chung của chương này. Năm 2027 xu hướng tài chính khó khăn rõ. Đương số cần phân tách rõ việc nội bộ gia đình và việc xã hội để tránh rối trí. Phần tiếp nối giữ cùng mạch luận giải chung ấy.',
    ].join('\n');
    let structuredCalls = 0;
    const res = await generateWithRetry({
      basePrompt: '',
      citationRetryAddendum: '',
      initialAttempt: { rawText: chapterText, meta: {}, wasInterrupted: false },
      executeAttempt: async (attempt: { prompt: string; structured?: unknown }) => {
        if (attempt.structured) {
          structuredCalls += 1;
          throw new Error('503 MODEL_UNAVAILABLE high demand');
        }
        return { rawText: chapterText, meta: { modelUsed: 'mock' }, wasInterrupted: false };
      },
      allowedEntries: [],
      verifyOptions: { chart, sectionId: 'horizon_5y', chapterMode: 'horizon' },
      chapterMode: 'horizon',
      expectedMinWords: 20,
      expectedMaxWords: 400,
      maxRetries: 2,
    } as never);
    assert.ok(structuredCalls <= 1, 'repair 503 phải fail-fast tối đa 1 lượt structured, nhận ' + structuredCalls);
    const outcomes = (res.pha5RewriteAudit ?? []).map((a) => a.outcome);
    assert.ok(
      outcomes.some((o) => o.includes('det_first')) || structuredCalls === 0,
      'thiếu audit det-first hoặc structured 0 lượt: ' + outcomes.join(','),
    );
  });

  console.log('\nCL-08-B lớp 1: ' + pass + ' PASS / ' + failures.length + ' FAIL');
  if (failures.length > 0) {
    for (const f of failures) console.error('FAIL:', f);
    process.exit(1);
  }
}

void main();
