/**
 * Offline lớp 1 chu kỳ structured-output slot Khuyên Gói C (đăng ký bổ sung
 * C-3 mục 3.1, khóa trước live 13/12/2026). KHÔNG sinh live, KHÔNG model
 * thật: item mẫu đóng vai model cho 23 câu trượt thật ba lượt live
 * (run1 2 + run2 10 + run3 11 câu, audit live-goic/run1-saint-truot,
 * run2-saint, run3-bhep-saint; câu CL-08 ch.6 run3 lấy nguyên văn mở đầu
 * chương trong saint-goic.md vì GATE-FAIL cắt cụt câu).
 *
 * Ngưỡng khóa: 23/23 render hết vi phạm luật đích + giữ dự kiện + diff
 * whitelist (manifestation chỉ chèn tại biên câu đích); ca âm structured
 * 100% bị loại đúng mã; đối chứng âm câu sạch byte-identical; R-01 ch.6
 * run3 về 0 không sinh vi phạm mới. Lớp 2 model thật replay do điều phối
 * chạy sau qua resolveStructuredPayload/buildStructuredClPrompt.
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
import { CL_ACTION_VERBS, CL_DOC_CHECK_ITEMS } from '../src/lib/dossier-v3/cl-dictionaries.ts';
import {
  STRUCTURED_CL_TEMPERATURE,
  buildStructuredClPrompt,
  buildStructuredClSchema,
  isValidMilestone,
  parseStructuredClPayload,
  resolveStructuredPayload,
  structuredFactTokensPreserved,
  validateStructuredAdviceItem,
  validateStructuredManifestationItem,
  type StructuredAdviceItem,
  type StructuredManifestationItem,
  type StructuredTargetContext,
} from '../src/lib/dossier-v3/structured-cl.ts';
import { generateWithRetry, MAX_CHAPTER_LLM_CALLS } from '../server/chapter-retry.ts';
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
  manifestation?: [manifestation: string, anchor: string];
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
    manifestation: [
      'Biểu hiện là đương số nhận thêm trách nhiệm quản lý nhóm và chốt hạn bàn giao công việc trong quý này',
      'công việc',
    ],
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
    manifestation: [
      'Biểu hiện là đương số bất đồng với đồng nghiệp về hạn bàn giao và số tiền góp chung',
      'đồng nghiệp',
    ],
  },
  {
    run: 'run2', sectionId: 'horizon_5y', rule: 'CL-08',
    sentence: 'Ngược lại, rủi ro tập trung vào các năm chuyển giao đại hạn và năm 2031, dễ dẫn đến quyết định tài chính vội vàng hoặc bất ổn về thể trạng do lo nghĩ thái quá',
    manifestation: [
      'Biểu hiện là đương số ký quyết định tài chính vội vàng và mất ngủ vì lo nghĩ thái quá',
      'tài chính',
    ],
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
    manifestation: [
      'Biểu hiện là đương số đối mặt bất đồng với đồng nghiệp và khoản chi phát sinh trong công việc',
      'công việc',
    ],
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

function manifestationItemOf(c: Layer1Case, id = 'clt-test-0'): StructuredManifestationItem {
  return { id, manifestation: c.manifestation![0], anchor: c.manifestation![1] };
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
      const result = c.manifestation
        ? validateStructuredManifestationItem(manifestationItemOf(c), target)
        : validateStructuredAdviceItem(adviceItemOf(c), target);
      assert.ok(
        result.ok && result.rendered,
        c.run + '/' + c.sectionId + ' item mẫu bị loại ' + result.codes.join('+') + ': ' + c.sentence,
      );
      const rendered = result.rendered!;
      if (c.manifestation) {
        assert.ok(
          rendered.startsWith(c.sentence),
          'manifestation phải giữ nguyên 100% câu gốc: ' + rendered,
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

  await check('Schema enum một nguồn từ điển + prompt thực đơn mốc/phản hồi ID', () => {
    const schema = buildStructuredClSchema() as {
      properties: {
        advice: { items: { properties: { verb: { enum: string[] }; docItems: { items: { enum: string[] } } } } };
      };
    };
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

  await check('Ca âm structured: 100% bị loại đúng mã, không fallback tự do', () => {
    const base = LAYER1[12]; // Khuyên trò chuyện
    const baseTarget = targetOf(base);
    const baseItem = adviceItemOf(base);
    const negatives: Array<[string, () => string[]]> = [
      ['object_abstract', () => validateStructuredAdviceItem({ ...baseItem, object: 'kỷ luật và hòa khí' }, baseTarget).codes],
      ['milestone_no_number', () => validateStructuredAdviceItem({ ...baseItem, milestone: 'định kỳ mỗi tuần' }, baseTarget).codes],
      ['anchor_mismatch', () => validateStructuredAdviceItem({ ...baseItem, anchor: 'bác sĩ' }, baseTarget).codes],
      ['verb_not_in_enum', () => validateStructuredAdviceItem({ ...baseItem, verb: 'duy trì' }, baseTarget).codes],
      ['polarity_mismatch', () => validateStructuredAdviceItem({ ...baseItem, polarity: 'negative' }, baseTarget).codes],
      ['object_star_palace', () => validateStructuredAdviceItem({ ...baseItem, object: 'Địa Không tại cung Quan Lộc' }, baseTarget).codes],
      ['object_forbidden_chars', () => validateStructuredAdviceItem({ ...baseItem, object: 'người thân: trò chuyện' }, baseTarget).codes],
      ['object_attitude_head', () => validateStructuredAdviceItem({ ...baseItem, object: 'duy trì kỷ luật người thân' }, baseTarget).codes],
      ['condition_missing', () => validateStructuredAdviceItem(
        { ...adviceItemOf(LAYER1[0]), condition: '' }, targetOf(LAYER1[0]),
      ).codes],
      ['doc_items_required', () => validateStructuredAdviceItem(
        { ...adviceItemOf(LAYER1[4]), docItems: ['số tiền'] }, targetOf(LAYER1[4]),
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
      ['manifestation_modal', () => validateStructuredManifestationItem(
        { id: 'clt-test-0', manifestation: 'Đương số nên ghi khoản chi phát sinh trong công việc', anchor: 'công việc' },
        targetOf(LAYER1[1]),
      ).codes],
      ['manifestation_new_fact_token', () => validateStructuredManifestationItem(
        { id: 'clt-test-0', manifestation: 'Biểu hiện là đương số ghi khoản chi 5 triệu đồng trong công việc', anchor: 'công việc' },
        targetOf(LAYER1[1]),
      ).codes],
      ['manifestation_no_marker', () => validateStructuredManifestationItem(
        { id: 'clt-test-0', manifestation: 'Biểu hiện là đương số nghĩ về công việc và gia đình', anchor: 'công việc' },
        targetOf(LAYER1[1]),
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
      { advice: [], manifestations: [{ id: baseTarget.id, manifestation: 'Biểu hiện là đương số gặp người thân', anchor: 'người thân' }] },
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
        structured?: { responseMimeType: string; temperature: number; maxContinuations: number; responseSchema: unknown };
      }) => {
        if (attempt.structured) {
          structuredCalls += 1;
          assert.equal(attempt.structured.responseMimeType, 'application/json');
          assert.equal(attempt.structured.temperature, STRUCTURED_CL_TEMPERATURE);
          assert.equal(attempt.structured.maxContinuations, 0);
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

  console.log('\nStructured lớp 1: ' + pass + ' PASS / ' + failures.length + ' FAIL');
  if (failures.length > 0) {
    for (const f of failures) console.error('FAIL:', f);
    process.exit(1);
  }
}

void main();
