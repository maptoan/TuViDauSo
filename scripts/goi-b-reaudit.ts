import { readFileSync } from 'node:fs';
import { auditChapterStyle } from '../server/knowledge-base/style-audit.ts';
import { DOSSIER_V3_WORD_BANDS } from '../src/lib/dossier-v3/word-bands.ts';
import { generateChart } from '../src/lib/ziwei/algorithm.ts';

const chart = generateChart({ name: 'Đỗ Vũ Toàn', year: 1977, month: 7, day: 26, hour: 5, gender: 'male', city: 'Hà Nội', longitude: 105.85 } as any);

const md = readFileSync(process.argv[2], 'utf8');
const sections: Record<string, { sectionId: string; chapterMode: string; band: any }> = {
  quick_conclusion: { sectionId: 'quick_conclusion', chapterMode: 'overview', band: DOSSIER_V3_WORD_BANDS.quick_conclusion },
  chapter_overview: { sectionId: 'chapter_overview', chapterMode: 'overview', band: DOSSIER_V3_WORD_BANDS.chapter_1 },
  palaces_core: { sectionId: 'palaces_core', chapterMode: 'palace_group', band: DOSSIER_V3_WORD_BANDS.chapter_2 },
  palaces_family: { sectionId: 'palaces_family', chapterMode: 'palace_group', band: DOSSIER_V3_WORD_BANDS.chapter_3 },
  palaces_social_health: { sectionId: 'palaces_social_health', chapterMode: 'palace_group', band: DOSSIER_V3_WORD_BANDS.chapter_4 },
  period_current: { sectionId: 'year_2026', chapterMode: 'period', band: DOSSIER_V3_WORD_BANDS.chapter_5 },
  period_next: { sectionId: 'year_2027', chapterMode: 'period', band: DOSSIER_V3_WORD_BANDS.chapter_6 },
  horizon_5y: { sectionId: 'horizon_5y', chapterMode: 'horizon', band: DOSSIER_V3_WORD_BANDS.chapter_7 },
  horizon_10y: { sectionId: 'horizon_10y', chapterMode: 'horizon', band: DOSSIER_V3_WORD_BANDS.chapter_8 },
};

function stripTail(text: string): string {
  const marker = '*Lưu ý: Nội dung tham khảo';
  const i = text.indexOf(marker);
  if (i < 0) return text;
  const lineEnd = text.indexOf('\n', i);
  return lineEnd < 0 ? text : text.slice(0, lineEnd);
}

const TITLES: Record<string, string> = {
  quick_conclusion: '## Kết Luận Nhanh',
  chapter_overview: '## 1. Tổng Quan Mệnh Cục',
  palaces_core: '## 2. Công Việc, Tiền Bạc và Di Chuyển',
  palaces_family: '## 3. Gia Đạo và Nội Lực',
  palaces_social_health: '## 4. Quan Hệ và Sức Khỏe',
  period_current: '## 5. Vận Hạn 2026',
  period_next: '## 6. Vận Hạn 2027',
  horizon_5y: '## 7. Giai Đoạn 2028–2035',
  horizon_10y: '## 8. Việc Nên Làm và Điều Cần Nhớ',
};
let total = 0;
for (const [key, cfg] of Object.entries(sections)) {
  const title = TITLES[key];
  const start = md.indexOf(title);
  if (start < 0) { console.log(key, 'MISSING'); continue; }
  const rest = md.slice(start + title.length);
  const nextIdx = rest.search(/\n## /);
  const raw = nextIdx < 0 ? rest : rest.slice(0, nextIdx);
  const body = stripTail(raw);
  const a: any = auditChapterStyle(body, {
    sectionId: cfg.sectionId, chapterMode: cfg.chapterMode,
    expectedMinWords: cfg.band.min, expectedMaxWords: cfg.band.max, chart,
  } as any);
  total += a.wordCount;
  console.log(`${key}: net=${a.wordCount} band=${cfg.band.min}-${cfg.band.max} inBand=${a.wordCount >= cfg.band.min && a.wordCount <= cfg.band.max} r01=${a.r01Violations} r02=${a.longSentenceCount} ky=${a.kyLinesS3.length} tuHoa=${a.tuHoaViolations} clarity=${a.clarityViolations.length} warn=${a.clarityWarnings.length} omission=${a.omissionViolations.length} passed=${a.passed} score=${a.styleScore}`);
  for (const v of a.clarityViolations.slice(0, 3)) console.log(`   CL ${v.rule}: ${v.sentence.slice(0, 100)}`);
  for (const o of a.omissionViolations.slice(0, 3)) console.log(`   OM ${o.palace}: ${o.missingItem}`);
}
console.log('TOTAL NET', total);
