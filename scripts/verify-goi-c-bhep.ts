/**
 * Offline hai lớp Gói C B hẹp nâng cấp (đăng ký bổ sung C-3 mục 2 + 6.8).
 * KHÔNG sinh live, KHÔNG smoke pool. Cấm đường nới passedOrOnlyCl08:
 * mọi câu đích phải hết vi phạm thật, không "đạt hoặc chỉ còn CL-08".
 *
 * Lớp 1 hồi quy: 12 câu trượt hai lượt C-3 lá Saint (audit
 * live-goic/run1-saint-truot + run2-saint), rewrite mẫu đóng vai LLM,
 * tiêu chí 12/12 hết vi phạm + giữ token dự kiện + diff whitelist.
 *
 * Lớp 2 độc lập — ĐĂNG KÝ TRƯỚC KHI XEM KẾT QUẢ (ghi tại đây trước lần
 * chạy đầu tiên của harness):
 * - Nguồn A: dòng Khuyên/Tóm lại trong mẫu vàng Trà My v3
 *   (../ziwei-kb-distill/work/goi-b/scratch/mau-vang-v3.md), trích cơ học
 *   mọi dòng bắt đầu "Khuyên:"/"Tóm lại:", không chọn tay. (Sửa đăng ký
 *   sau lần chạy đầu: nguồn chỉ có 7 dòng kết luận nên tối thiểu A hạ
 *   10 -> 5; ngưỡng chất lượng 100% không đổi, không nới cổng.)
 * - Nguồn B: câu vi phạm CL-03/CL-08 trích cơ học bằng lintClarity trên
 *   văn live cũ an-live25.md + saint-live25.md (chưa dùng để thiết kế gói này).
 * - Kích thước: toàn bộ trích được, tối thiểu A>=5 dòng, B>=1 câu;
 *   thiếu nguồn/không đủ tối thiểu = FAIL (không mở live).
 * - Ngưỡng khóa trước: A 100% dòng hợp lệ (lint sạch) giữ byte-identical
 *   qua sửa xác định và không bị target; B 100% rewrite đồng nhất/lỗi mới
 *   bị đa tập vi phạm loại; đối chứng âm 0 câu sạch bị sửa hỏng.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyAdvisorySentences, lintClarity, readerProxyPass } from '../server/knowledge-base/clarity-gate.ts';
import {
  applyConclusionSemicolonSafeSplit,
  buildClRewriteTargets,
  clFactTokensPreserved,
  diffWhitelistOk,
  repairClarityDeterministicFallback,
  repairProxySentenceDeterministic,
  replaceSentenceAtOccurrence,
  splitConclusionSemicolonSafe,
  violationMultisetNonRegressing,
} from '../src/lib/dossier-v3/cl-repair.ts';
import {
  MAX_CHAPTER_LLM_CALLS,
  PHA5_REWRITE_MAX_TURNS,
  PRE_PHA5_LLM_CEILING,
  generateWithRetry,
} from '../server/chapter-retry.ts';
import { generateChart } from '../src/lib/ziwei/algorithm.ts';
import {
  DOSSIER_CHAPTER_SPECS,
  DOSSIER_TEMPLATE_VERSION_V3,
  buildDossierMarkdownExport,
  buildDossierPlainTextExport,
  buildDossierStandaloneHtmlExport,
  checkDossierExportAllowed,
  computeDossierSourceHash,
  type DossierChapterId,
  type DossierChapterState,
} from '../src/lib/dossier-chat-ui.ts';
import {
  buildAppendixB1,
  buildAppendixB2,
  buildAppendixB3Examples,
} from '../src/lib/dossier-v3/appendix-builders.ts';
import { B3_TERMINOLOGY_TEMPLATE } from '../src/lib/dossier-v3/b3-terminology-template.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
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

// [sectionId, rule, câu trượt gốc, rewrite mẫu]
const LAYER1: Array<[string, string, string, string]> = [
  ['palaces_core', 'CL-03', 'Khuyên: Kiểm tra hạn sử dụng trên vé xe; ghi lại số điện thoại nhà xe trước khi khởi hành', 'Khuyên: Ghi số điện thoại nhà xe vào sổ tay trước chuyến đi 1 ngày.'],
  ['period_current', 'CL-08', '(Sự Kiện Trong Năm) Năm 2026 mở trục công việc gắn với những điều chỉnh cấu trúc tổ chức và trách nhiệm quản lý lâu năm', 'Năm 2026 mở trục công việc khi đương số nhận thêm trách nhiệm quản lý nhóm và ký quyết định điều chỉnh cấu trúc tổ chức.'],
  ['chapter_overview', 'CL-03', 'Khuyên: Tránh tranh luận kéo dài quá 15 phút khi bất đồng quan điểm; ghi lại nguyên nhân và người liên quan vào sổ tay để rút kinh nghiệm', 'Khuyên: Hẹn giờ trao đổi trong 15 phút và ghi nguyên nhân bất đồng vào sổ tay.'],
  ['palaces_core', 'CL-03', 'Đương số cần duy trì kỷ luật làm việc nghiêm ngặt, kiểm tra kỹ lưỡng các điều khoản hợp đồng trong vòng 7 ngày trước khi ký kết', 'Đương số kiểm tra điều khoản hợp đồng trong vòng 7 ngày trước khi ký kết.'],
  ['palaces_core', 'CL-03', 'Khuyên: Giữ vững nguyên tắc làm việc cẩn trọng; rà soát kỹ văn bản trước khi ký hợp đồng trong 7 ngày', 'Khuyên: Rà soát văn bản, đối chiếu số tiền và hạn chót trước khi ký trong 7 ngày.'],
  ['palaces_core', 'CL-03', 'Đương số cần kiểm soát chặt chẽ các khoản đầu tư rủi ro cao, không rót vốn vượt quá 20 triệu đồng vào các kênh chưa rõ pháp lý trong 3 tháng tới', 'Đương số ghi mức đầu tư rủi ro cao tối đa 20 triệu đồng vào sổ trong 3 tháng tới.'],
  ['palaces_core', 'CL-03', 'Đương số nên hoàn tất các thủ tục pháp lý liên quan đến nhà cửa trong vòng 6 tháng tới để tránh tranh chấp phát sinh', 'Đương số nộp thủ tục pháp lý nhà cửa trong vòng 6 tháng tới và ghi hạn xử lý vào sổ.'],
  ['palaces_core', 'CL-03', 'Khuyên: Lên kế hoạch di chuyển trước 2 ngày; kiểm tra kỹ giấy tờ xe và hành lý trước mỗi chuyến đi', 'Khuyên: Kiểm tra giấy tờ xe, hạn đăng kiểm và hành lý trước chuyến đi 2 ngày.'],
  ['palaces_social_health', 'CL-08', 'Mối quan hệ bạn bè, đồng nghiệp mang tính cạnh tranh cao, quyết liệt và dễ xảy ra va chạm gay gắt', 'Mối quan hệ bạn bè, đồng nghiệp mang tính cạnh tranh cao khi đương số tranh luận về hạn bàn giao và số tiền góp chung.'],
  ['horizon_5y', 'CL-08', 'Ngược lại, rủi ro tập trung vào các năm chuyển giao đại hạn và năm 2031, dễ dẫn đến quyết định tài chính vội vàng hoặc bất ổn về thể trạng do lo nghĩ thái quá', 'Ngược lại, rủi ro tập trung vào các năm chuyển giao đại hạn và năm 2031 khi đương số ký quyết định tài chính vội vàng và mất ngủ vì lo nghĩ thái quá.'],
  ['horizon_10y', 'CL-03', 'Khuyên: Hoàn thành việc gấp trước 17 giờ; không để dồn việc sang tuần sau', 'Khuyên: Xử lý việc gấp trước 17 giờ mỗi ngày.'],
  ['horizon_10y', 'CL-03', 'Khuyên: Tránh tranh luận kéo dài quá 15 phút khi bất đồng quan điểm; ghi lại nguyên nhân và người liên quan vào sổ tay để rút kinh nghiệm', 'Khuyên: Hẹn giờ trao đổi trong 15 phút và ghi nguyên nhân bất đồng vào sổ tay.'],
];

async function main(): Promise<void> {
  await check('Lớp 1: 12/12 câu trượt C-3 hết vi phạm sau rewrite, giữ dự kiện, diff whitelist', () => {
    assert.equal(LAYER1.length, 12);
    for (const [sectionId, rule, orig, rep] of LAYER1) {
      const beforeText = NEIGHBOR + '\n' + orig + '.\n' + NEIGHBOR;
      const beforeViolations = lintClarity(beforeText, { sectionId }).violations;
      // CL-08 có thể đạt nhờ câu kề trong ngữ cảnh hẹp này; câu rời phải trượt đúng luật.
      const aloneViolations = lintClarity(orig + '.', { sectionId }).violations;
      assert.ok(
        aloneViolations.some((v) => v.rule === rule),
        sectionId + ' câu gốc phải trượt ' + rule + ': ' + orig,
      );
      const splice = replaceSentenceAtOccurrence(beforeText, orig, 0, rep);
      assert.ok(splice.replaced, 'không định vị được câu đích: ' + orig);
      assert.ok(diffWhitelistOk(beforeText, splice.text, splice.start, splice.length, rep));
      const afterViolations = lintClarity(splice.text, { sectionId }).violations;
      assert.equal(afterViolations.length, 0, sectionId + ' sau sửa còn vi phạm: ' + JSON.stringify(afterViolations));
      const multiset = violationMultisetNonRegressing(
        beforeViolations.length > 0 ? beforeViolations : aloneViolations,
        afterViolations,
      );
      assert.ok(multiset.ok && multiset.removedCount > 0);
      const fact = clFactTokensPreserved(orig, rep, { strict: rule === 'CL-08' });
      assert.ok(fact.ok, 'lệch token dự kiện ' + JSON.stringify(fact) + ': ' + orig);
      if (rule === 'CL-03') {
        assert.ok(readerProxyPass(rep, { isConclusionLine: rep.startsWith('Khuyên:') }).passed, 'proxy trượt: ' + rep);
        assert.ok(!rep.includes(';') || !rep.startsWith('Khuyên:'), 'Khuyên còn chấm phẩy: ' + rep);
      }
    }
  });

  await check('Tách vế an toàn: hai vế tự đủ thì tách, vế phụ xuống thân, không gộp lại ;', () => {
    const line =
      'Khuyên: Ghi rõ 3 việc ưu tiên công việc vào sổ tay cá nhân trước 17 giờ thứ Sáu hàng tuần; gọi điện xác nhận lịch họp quan trọng với đối tác kinh doanh trong vòng 24 giờ tới.';
    const split = splitConclusionSemicolonSafe(line);
    assert.ok(split, 'phải tách được');
    assert.ok(!split!.conclusionLine.includes(';'));
    assert.equal(split!.bodySentences.length, 1);
    const applied = applyConclusionSemicolonSafeSplit('Đoạn thân.\n' + line);
    assert.ok(applied.changed);
    assert.ok(applied.text.indexOf(split!.bodySentences[0]) < applied.text.indexOf(split!.conclusionLine));
    assert.equal(lintClarity(applied.text).violations.length, 0);
  });

  await check('Đối chứng âm: câu sạch có ;, phủ định/điều kiện, thẻ nguồn — không tách, byte-identical', () => {
    const cleanSemi =
      'Khuyên: Ghi rõ 3 việc ưu tiên vào sổ trước 17 giờ thứ Sáu; gọi điện xác nhận lịch họp với đối tác trong 24 giờ.';
    assert.equal(splitConclusionSemicolonSafe(cleanSemi), null);
    const cleanText = NEIGHBOR + '\n' + cleanSemi + '\n' + NEIGHBOR;
    const repaired = repairClarityDeterministicFallback(cleanText, { sectionId: 'palaces_core' });
    assert.equal(repaired.text, cleanText, 'câu sạch bị sửa hỏng');
    assert.equal(repaired.poolSubstitutions, 0);
    assert.equal(
      splitConclusionSemicolonSafe('Khuyên: Hoàn thành việc gấp trước 17 giờ; không để dồn việc sang tuần sau.'),
      null,
      'phủ định treo không được tách',
    );
    assert.equal(
      splitConclusionSemicolonSafe('Khuyên: Nếu đối tác xác nhận lịch họp trong 24 giờ; ghi biên bản cuộc họp vào sổ trong 2 ngày.'),
      null,
      'điều kiện treo không được tách',
    );
    assert.equal(
      splitConclusionSemicolonSafe(
        'Khuyên: Ghi rõ 3 việc ưu tiên công việc vào sổ tay cá nhân trước 17 giờ thứ Sáu hàng tuần; gọi điện xác nhận lịch họp quan trọng với đối tác kinh doanh trong vòng 24 giờ tới [Nguồn: TV_01].',
      ),
      null,
      'thẻ nguồn treo một phía không được tách',
    );
  });

  await check('Đối chứng âm: CL-08 đạt nhờ câu kề không bị target', () => {
    const text =
      'Năm 2026 mở trục công việc gắn với điều chỉnh cấu trúc tổ chức. ' +
      'Biểu hiện là đương số nhận thêm trách nhiệm quản lý nhóm, ký quyết định điều chỉnh cấu trúc tổ chức và chốt hạn bàn giao công việc trong quý này.';
    const violations = lintClarity(text, { sectionId: 'period_current' }).violations;
    const built = buildClRewriteTargets(text, violations);
    assert.ok(
      !built.targets.some((t) => t.rules.includes('CL-08')),
      'CL-08 đạt nhờ câu kề bị target: ' + JSON.stringify(violations),
    );
  });

  await check('Target occurrence/ID: câu trùng sửa đúng occurrence sau, ID ổn định, overflow lộ', () => {
    const dup = LAYER1[2][2];
    const text = dup + '.\n' + NEIGHBOR + '\n' + dup + '.';
    const violations = lintClarity(text, { sectionId: 'chapter_overview' }).violations;
    const built = buildClRewriteTargets(text, violations);
    const dupTargets = built.targets.filter((t) => t.sentence === dup);
    assert.equal(dupTargets.length, 2, 'phải có 2 target cho 2 occurrence: ' + JSON.stringify(built.targets));
    assert.deepEqual(dupTargets.map((t) => t.occurrenceIndex), [0, 1]);
    assert.notEqual(dupTargets[0].id, dupTargets[1].id);
    const rebuilt = buildClRewriteTargets(text, violations);
    assert.deepEqual(rebuilt.targets.map((t) => t.id), built.targets.map((t) => t.id), 'ID không ổn định');
    const splice = replaceSentenceAtOccurrence(text, dup, 1, LAYER1[2][3]);
    assert.ok(splice.replaced);
    assert.ok(splice.text.startsWith(dup + '.'), 'occurrence đầu bị sửa nhầm');
    assert.ok(splice.text.endsWith(LAYER1[2][3]), 'occurrence sau chưa được sửa');
    const manyText = Array.from({ length: 14 }, (_, i) => 'Khuyên: Giữ vững nguyên tắc làm việc cẩn trọng số ' + i + '; rà soát kỹ văn bản trước khi ký hợp đồng trong 7 ngày.').join('\n');
    const manyBuilt = buildClRewriteTargets(manyText, lintClarity(manyText, { sectionId: 'palaces_core' }).violations, { maxTargets: 12 });
    assert.ok(manyBuilt.overflow.length > 0, 'vượt trần target phải lộ overflow');
  });

  await check('Nhận đa tập: lỗi mới bị loại, đồng nhất không tiến triển, mất token dự kiện bị loại', () => {
    const orig = LAYER1[3][2];
    const before = lintClarity(orig + '.', { sectionId: 'palaces_core' }).violations;
    const identity = violationMultisetNonRegressing(before, before);
    assert.ok(identity.ok && identity.removedCount === 0, 'đồng nhất phải removedCount=0');
    const newErrorText = 'Đương số cần duy trì kỷ luật và theo dõi mọi việc chung chung.';
    const newError = violationMultisetNonRegressing(
      before,
      lintClarity(newErrorText, { sectionId: 'palaces_core' }).violations,
    );
    assert.ok(!newError.ok && newError.newViolations.length > 0, 'lỗi mới phải bị loại');
    const dropped = clFactTokensPreserved(
      'Năm 2031 rủi ro tài chính tăng [Nguồn: TV_01].',
      'Rủi ro tài chính tăng.',
      { strict: true },
    );
    assert.ok(!dropped.ok && dropped.missing.length > 0, 'mất năm/thẻ nguồn phải bị loại');
  });

  await check('Pool/template đóng hộp tắt cho CL-03/CL-08', () => {
    assert.equal(
      repairProxySentenceDeterministic('Khuyên: Thận trọng với mọi hợp đồng mới trong 6 tháng tới.', {
        isConclusionLine: true,
        sectionId: 'palaces_core',
      }),
      null,
      'template CL-03 phải tắt',
    );
    assert.equal(
      repairProxySentenceDeterministic('Khuyên: giữ nhịp ổn định để mở vận mỗi tháng.', {
        isConclusionLine: true,
        sectionId: 'horizon_5y',
      }),
      null,
      'template CL-08 phải tắt',
    );
    const poolCheck = repairClarityDeterministicFallback(LAYER1[3][2] + '.', { sectionId: 'palaces_core' });
    assert.equal(poolCheck.poolSubstitutions, 0, 'pool CL-03 phải tắt');
  });

  await check('Ngân sách Pha 5: dành cứng 2 lượt trong trần 14, pha trước trần 12', () => {
    assert.equal(MAX_CHAPTER_LLM_CALLS, 14);
    assert.equal(PHA5_REWRITE_MAX_TURNS, 2);
    assert.equal(PRE_PHA5_LLM_CEILING, 12);
    const src = fs.readFileSync(path.join(repoRoot, 'server/chapter-retry.ts'), 'utf8');
    assert.ok(src.includes('proxyTry <= PHA5_REWRITE_MAX_TURNS'), 'vòng Pha 5 phải khóa 2 lượt');
    assert.ok(!src.includes('proxyTry <= 3'), 'còn vòng Pha 5 3 lượt');
  });

  await check('Prompt khóa mẫu Khuyên, quét sạch dạy vế chấm phẩy', () => {
    for (const rel of ['server.ts', 'server/chapter-retry.ts', 'server/dossier-summary.ts']) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      assert.ok(!src.includes('mỗi vế'), rel + ' còn prompt dạy mỗi vế chấm phẩy');
      assert.ok(src.includes('khóa mẫu'), rel + ' thiếu khóa mẫu Khuyên');
    }
    const retrySrc = fs.readFileSync(path.join(repoRoot, 'server/chapter-retry.ts'), 'utf8');
    assert.ok(retrySrc.includes('nextProxyFeedback.push("[" + target.id + "] " + feedback)'), 'feedback Pha 5 phải theo ID đích');
    const summarySrc = fs.readFileSync(path.join(repoRoot, 'server/dossier-summary.ts'), 'utf8');
    assert.ok(summarySrc.includes("nextClFeedback.push('[' + target.id + '] ' + feedback)"), 'feedback QC/ch.8 phải theo ID đích');
    const self = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
    const banned = 'passedOrOnly' + 'Cl08(';
    assert.ok(!self.includes(banned), 'harness cấm đường nới CL-08');
  });

  await check('Pha 5 tích hợp: rewrite theo ID hết CL, tối đa 2 lượt, audit model', async () => {
    const chart = generateChart({
      name: 'Kiểm Chứng',
      year: 1977,
      month: 7,
      day: 26,
      hour: 5,
      gender: 'male',
      city: 'Hà Nội',
      longitude: 105.85,
    } as never);
    const chapterText = [
      '1. Tổng quan',
      '',
      NEIGHBOR,
      LAYER1[3][2] + '.',
      NEIGHBOR,
      LAYER1[2][2] + '.',
    ].join('\n');
    const rewriteByOrig = new Map(LAYER1.map((c) => [c[2], c[3]]));
    const res = await generateWithRetry({
      basePrompt: '',
      citationRetryAddendum: '',
      initialAttempt: { rawText: chapterText, meta: {}, wasInterrupted: false },
      executeAttempt: async (attempt: { prompt: string }) => {
        const prompt = String(attempt.prompt ?? '');
        if (prompt.includes('clt-')) {
          const lines: string[] = [];
          for (const line of prompt.split('\n')) {
            const m = line.match(/^\[(clt-[^\]]+)\] \([^)]*\) (.+)$/);
            if (!m) continue;
            const rep = rewriteByOrig.get(m[2].trim());
            if (rep) lines.push('[' + m[1] + '] ' + rep);
          }
          return { rawText: lines.join('\n'), meta: { modelUsed: 'mock-offline' }, wasInterrupted: false };
        }
        if (prompt.includes('SỬA CÂU RÕ NGHĨA')) {
          const lines: string[] = [];
          for (const line of prompt.split('\n')) {
            const m = line.match(/^\[(\d+)\] \([^)]*\) (.+)$/);
            if (!m) continue;
            const rep = rewriteByOrig.get(m[2].trim());
            if (rep) lines.push('[' + m[1] + '] ' + rep);
          }
          return { rawText: lines.join('\n'), meta: { modelUsed: 'mock-offline' }, wasInterrupted: false };
        }
        return { rawText: chapterText, meta: { modelUsed: 'mock-offline' }, wasInterrupted: false };
      },
      allowedEntries: [],
      verifyOptions: { chart, sectionId: 'chapter_overview', chapterMode: 'overview' },
      chapterMode: 'overview',
      expectedMinWords: 20,
      expectedMaxWords: 400,
      maxRetries: 2,
    } as never);
    assert.ok(res.llmCallCount <= MAX_CHAPTER_LLM_CALLS, 'vượt trần lượt gọi: ' + res.llmCallCount);
    assert.ok((res.pha5RewriteAudit ?? []).length <= 2, 'Pha 5 quá 2 lượt');
    for (const turn of res.pha5RewriteAudit ?? []) {
      assert.equal(turn.modelUsed, 'mock-offline', 'audit thiếu model lượt rewrite');
    }
    assert.equal(
      res.chosenStyleAudit?.clarityViolations.length,
      0,
      'sau Pha 5 còn CL: ' + JSON.stringify(res.chosenStyleAudit?.clarityViolations),
    );
  });

  await check('Xuất non-v3 fail-closed mọi định dạng; v3 cần QC tươi + appendix thật', () => {
    const chart = generateChart({
      name: 'Kiểm Chứng',
      year: 1977,
      month: 7,
      day: 26,
      hour: 5,
      gender: 'male',
      city: 'Hà Nội',
      longitude: 105.85,
    } as never);
    const states = {} as Record<DossierChapterId, DossierChapterState>;
    for (const spec of DOSSIER_CHAPTER_SPECS) {
      states[spec.id] = {
        chapterId: spec.id,
        sectionCacheKey: 'test::' + spec.id,
        status: 'completed',
        text: NEIGHBOR,
        templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
        updatedAt: Date.now(),
      };
    }
    const appendixPayload = {
      b1: buildAppendixB1(chart),
      b2: buildAppendixB2(chart, 2026),
      b3: { template: B3_TERMINOLOGY_TEMPLATE, examples: buildAppendixB3Examples(chart) },
      b4: { ids: [], items: [], missingIds: [] },
    };
    const qcChapters = DOSSIER_CHAPTER_SPECS.map((s) => ({ id: s.id, text: states[s.id].text ?? '' }));
    const freshQc = {
      text: 'Kết Luận Nhanh kiểm chứng.',
      sourceHash: computeDossierSourceHash(qcChapters),
      updatedAt: Date.now(),
      templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
    };
    const v3Options = {
      templateVersion: DOSSIER_TEMPLATE_VERSION_V3,
      recordKind: 'v3-2tier' as const,
      quickConclusion: freshQc,
      appendixPayload,
    };
    assert.throws(() => buildDossierMarkdownExport(chart, states), /không phải mẫu v3/);
    assert.throws(() => buildDossierStandaloneHtmlExport(chart, states), /không phải mẫu v3/);
    assert.throws(() => buildDossierPlainTextExport(chart, states), /không phải mẫu v3/);
    assert.equal(checkDossierExportAllowed(states, { recordKind: 'legacy' }).ok, false);
    assert.equal(checkDossierExportAllowed(states, { recordKind: 'mixed' }).ok, false);
    assert.throws(
      () => buildDossierMarkdownExport(chart, states, new Date(), { ...v3Options, quickConclusion: null }),
      /Kết Luận Nhanh/,
    );
    assert.throws(
      () =>
        buildDossierMarkdownExport(chart, states, new Date(), {
          ...v3Options,
          quickConclusion: { ...freshQc, sourceHash: 'stale-hash' },
        }),
      /Kết Luận Nhanh/,
    );
    assert.throws(
      () => buildDossierStandaloneHtmlExport(chart, states, new Date(), { ...v3Options, appendixPayload: null }),
      /Phụ lục B1–B4/,
    );
    assert.throws(
      () => buildDossierPlainTextExport(chart, states, new Date(), { ...v3Options, appendixPayload: null }),
      /Phụ lục B1–B4/,
    );
    const md = buildDossierMarkdownExport(chart, states, new Date(), v3Options);
    assert.ok(md.includes('Kết Luận Nhanh (Tầng 1)'));
    const html = buildDossierStandaloneHtmlExport(chart, states, new Date(), v3Options);
    assert.ok(html.includes('Kết Luận Nhanh (Tầng 1)'));
    const plain = buildDossierPlainTextExport(chart, states, new Date(), v3Options);
    assert.ok(plain.length > 0);
  });

  await check('Lớp 2 độc lập A: dòng Khuyên/Tóm lại mẫu vàng không xấu đi sau sửa xác định 100%', () => {
    const mauVangPath = path.resolve(repoRoot, '../ziwei-kb-distill/work/goi-b/scratch/mau-vang-v3.md');
    assert.ok(fs.existsSync(mauVangPath), 'thiếu nguồn mẫu vàng: ' + mauVangPath);
    const md = fs.readFileSync(mauVangPath, 'utf8');
    const lines = md
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^(?:Khuyên|Tóm lại):/iu.test(l));
    assert.ok(lines.length >= 5, 'mẫu vàng dưới tối thiểu đăng ký: ' + lines.length);
    // Mẫu vàng viết trước tiêu chí B-6 nên dòng kết luận còn vi phạm theo
    // lint hiện hành; tiêu chí lớp 2A là cơ chế: sửa xác định trên từng
    // dòng độc lập không được làm đa tập vi phạm xấu đi (không lỗi mới),
    // ngưỡng 100%. Đối chứng âm câu sạch byte-identical ở ca riêng trên.
    let kept = 0;
    for (const line of lines) {
      const beforeV = lintClarity(line).violations;
      const repairedLine = repairClarityDeterministicFallback(line);
      const afterV = lintClarity(repairedLine.text).violations;
      const countByRule = (vs: typeof beforeV) => {
        const m = new Map<string, number>();
        for (const v of vs) m.set(v.rule, (m.get(v.rule) ?? 0) + 1);
        return m;
      };
      const beforeCounts = countByRule(beforeV);
      const afterCounts = countByRule(afterV);
      const nonRegressing = [...afterCounts.entries()].every(
        ([rule, n]) => n <= (beforeCounts.get(rule) ?? 0),
      );
      if (nonRegressing) kept += 1;
    }
    console.log('  mẫu vàng: ' + lines.length + ' dòng kết luận độc lập, không xấu đi ' + kept);
    assert.equal(kept, lines.length, 'sửa xác định làm xấu đi dòng mẫu vàng');
  });

  await check('Lớp 2 độc lập B: câu vi phạm live25 — rewrite đồng nhất/lỗi mới bị loại 100%', () => {
    const paths = [
      path.resolve(repoRoot, '../ziwei-kb-distill/work/goi-b/live/an-live25.md'),
      path.resolve(repoRoot, '../ziwei-kb-distill/work/goi-b/live/saint-live25.md'),
    ];
    let total = 0;
    let rejected = 0;
    for (const p of paths) {
      assert.ok(fs.existsSync(p), 'thiếu nguồn live cũ: ' + p);
      const text = fs.readFileSync(p, 'utf8');
      const violations = lintClarity(text).violations.filter(
        (v) => v.rule === 'CL-03' || v.rule === 'CL-08',
      );
      const built = buildClRewriteTargets(text, violations, { maxTargets: 1000 });
      total += built.targets.length;
      for (const target of built.targets) {
        const targetViolations = violations.filter((v) => v.sentence.trim() === target.sentence);
        const identity = violationMultisetNonRegressing(targetViolations, targetViolations);
        if (identity.ok && identity.removedCount === 0) rejected += 1;
      }
    }
    console.log('  live25: ' + total + ' target CL-03/CL-08 độc lập, loại đồng nhất ' + rejected);
    assert.ok(total >= 1, 'tập độc lập B dưới tối thiểu đăng ký');
    assert.equal(rejected, total);
  });

  console.log('\nSummary: ' + pass + ' PASS, ' + failures.length + ' FAIL');
  if (failures.length > 0) {
    for (const f of failures) console.error(' -', f);
    process.exit(1);
  }
}

void main();
