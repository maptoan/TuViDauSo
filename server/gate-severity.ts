// Phân loại severity cổng V6 (panel 17/12/2026): nghiêm trọng = cổng cứng
// giao/đo + kích hoạt regen; hình thức = cảnh báo/ghi sổ, không chặn,
// không kích hoạt regen riêng. Trigger regen rộng hơn cổng một nấc:
// CL-03 ở QC/ch.8 hoặc CL-03 >=2/chương.
// KHÔNG sửa nghĩa `passed` hiện hữu của auditChapterStyle/
// auditDossierSummaryText/lintClarity — repair trong chương (Pha 5/7,
// converge) giữ nguyên; V6 là lớp verdict riêng đọc từ cùng số audit.
import type { ChapterStyleAuditResult } from './knowledge-base/style-audit.ts';
import type { SummaryAuditResult } from '../src/lib/dossier-v3/migration.ts';
import {
  REGEN_ERROR_SERIOUS_COUNT,
  REGEN_MAX_ROUNDS,
  type SeverityVerdict,
} from '../src/lib/dossier-v3/targeted-regen.ts';

export { isRegenCandidateBetter } from '../src/lib/dossier-v3/targeted-regen.ts';
export type { SeverityVerdict } from '../src/lib/dossier-v3/targeted-regen.ts';

/**
 * Cờ env fail-closed: chỉ đúng chuỗi "1" mới bật; thiếu/khác/lỗi cấu hình
 * đều tắt, hành vi cũ nguyên vẹn. Trần vòng kẹp 0..2 (bác vòng 3).
 */
export function resolveTargetedRegenFlag(
  env: Record<string, string | undefined> = process.env,
): { enabled: boolean; maxRounds: number } {
  const enabled = env.ZIWEI_TARGETED_REGEN === '1';
  if (!enabled) return { enabled: false, maxRounds: 0 };
  const raw = Number(env.ZIWEI_TARGETED_REGEN_ROUNDS);
  const maxRounds = Number.isFinite(raw) && env.ZIWEI_TARGETED_REGEN_ROUNDS !== undefined
    ? Math.min(REGEN_MAX_ROUNDS, Math.max(0, Math.floor(raw)))
    : REGEN_MAX_ROUNDS;
  return { enabled: true, maxRounds };
}

export interface ChapterSeverityInput {
  id: string;
  sectionId: string;
  wordCount: number;
  band: { min: number; max: number };
  emptyOrError?: boolean;
  clarityViolations: Array<{ rule: string }>;
  tuHoaViolations: number;
  kyLabelViolationCount: number;
  omissionCount: number;
  missingPalaceSectionCount: number;
  unmatchedSourceTokenCount?: number;
  vagueConclusionCount?: number;
  kp3CriticalCodes?: string[];
  r01Violations?: number;
  longSentenceCount?: number;
  longBulletSentenceCount?: number;
  r03Violations?: number;
  r05Violations?: number;
  ratioExceeded?: boolean;
  proxyFailedCount?: number;
  styleScore?: number;
  checklistViolationCount?: number;
  repeatedSentenceCount?: number;
  kyExcessCount?: number;
  r04MissingCount?: number;
  ch7HuaViolations?: number;
  cl00RewriteRecommended?: boolean;
}

const pushN = (arr: string[], code: string, n: number | undefined) => {
  const count = Math.max(0, Math.floor(n ?? 0));
  for (let i = 0; i < count; i += 1) arr.push(code);
};

/** Phân loại một chương theo bảng V6 đã chốt. Nguồn sự thật duy nhất. */
export function classifySeverity(input: ChapterSeverityInput): SeverityVerdict {
  const { id, sectionId, wordCount, band } = input;
  if (input.emptyOrError || wordCount <= 0) {
    return {
      id,
      serious: ['EMPTY_OR_ERROR'],
      formal: [],
      seriousCount: REGEN_ERROR_SERIOUS_COUNT,
      formalCount: 0,
      cl03Count: 0,
      trigger: true,
      triggerReasons: ['serious'],
      passedV6: false,
      wordCount: Math.max(0, wordCount),
      bandDeviationPct: 1,
    };
  }

  const serious: string[] = [];
  const formal: string[] = [];

  // Nghiêm trọng: sai/thiếu dữ kiện, bịa token, xu hướng rỗng CL-08.
  for (const code of input.kp3CriticalCodes ?? []) serious.push(`KP3:${code}`);
  pushN(serious, 'TU_HOA', input.tuHoaViolations);
  pushN(serious, 'KY_LABEL', input.kyLabelViolationCount);
  pushN(serious, 'OMISSION', input.omissionCount + input.missingPalaceSectionCount);
  pushN(serious, 'UNMATCHED_TOKEN', input.unmatchedSourceTokenCount);

  let cl03Count = 0;
  for (const v of input.clarityViolations) {
    if (v.rule === 'CL-08') {
      serious.push('CL-08');
    } else if (v.rule === 'CL-03') {
      cl03Count += 1;
      formal.push('CL-03');
    } else if (
      v.rule === 'CL-00' ||
      v.rule === 'CL-01' ||
      v.rule === 'CL-02' ||
      v.rule === 'CL-04' ||
      v.rule === 'CL-05' ||
      v.rule === 'CL-07'
    ) {
      formal.push(v.rule);
    } else {
      // Mã CL lạ (tương lai): hình thức cho tới khi panel phân loại,
      // không tự nâng nghiêm trọng.
      formal.push(v.rule);
    }
  }
  if (input.cl00RewriteRecommended) formal.push('CL-00');

  // Band: lệch >30% ngoài dải nghiêm trọng, <=30% hình thức
  // (Saint chốt 10:57 17/12/2026, nới từ >10%; lệch tính so cận gần nhất,
  // đúng 30% là hình thức). Tổng từ + omission vẫn cổng cứng riêng.
  let bandDeviationPct = 0;
  if (wordCount < band.min) bandDeviationPct = (band.min - wordCount) / band.min;
  else if (wordCount > band.max) bandDeviationPct = (wordCount - band.max) / band.max;
  if (bandDeviationPct > 0.3) serious.push('BAND_GT30');
  else if (bandDeviationPct > 0) formal.push('BAND_LE30');

  // Hình thức: đọc kém hơn, không sai dữ kiện.
  pushN(formal, 'R01', input.r01Violations);
  pushN(formal, 'R02', (input.longSentenceCount ?? 0) + (input.longBulletSentenceCount ?? 0));
  pushN(formal, 'R03', input.r03Violations);
  pushN(formal, 'R05', input.r05Violations);
  if (input.ratioExceeded) formal.push('RATIO');
  pushN(formal, 'PROXY', input.proxyFailedCount);
  if ((input.styleScore ?? 0) > 3) formal.push('STYLE_SCORE');
  pushN(formal, 'CHECKLIST', input.checklistViolationCount);
  pushN(formal, 'REPEATED', input.repeatedSentenceCount);
  pushN(formal, 'KY_EXCESS', input.kyExcessCount);
  pushN(formal, 'R04', input.r04MissingCount);
  pushN(formal, 'VAGUE_CONCLUSION', input.vagueConclusionCount);
  pushN(formal, 'CH7_HUA', input.ch7HuaViolations);

  const triggerReasons: string[] = [];
  if (serious.length > 0) triggerReasons.push('serious');
  const isActionChapter =
    sectionId === 'quick_conclusion' || sectionId === 'horizon_10y';
  if (cl03Count > 0 && isActionChapter) triggerReasons.push('cl03_qc_ch8');
  if (cl03Count >= 2) triggerReasons.push('cl03_ge2');

  return {
    id,
    serious,
    formal,
    seriousCount: serious.length,
    formalCount: formal.length,
    cl03Count,
    trigger: triggerReasons.length > 0,
    triggerReasons,
    passedV6: serious.length === 0,
    wordCount,
    bandDeviationPct,
  };
}

/** Adapter từ auditChapterStyle (chương 1-7 và nền của QC/ch.8). */
export function classifyChapterVerdict(
  id: string,
  sectionId: string,
  audit: ChapterStyleAuditResult,
  band: { min: number; max: number },
  extra?: {
    kp3CriticalCodes?: string[];
    proxyFailedCount?: number;
    emptyOrError?: boolean;
  },
): SeverityVerdict {
  const r04Missing =
    audit.palaceR04MissingCount +
    (audit.ch56R04Missing ? 1 : 0) +
    (sectionId === 'horizon_10y'
      ? Math.max(0, audit.ch8R04ExpectedCount - audit.ch8R04PassedCount)
      : 0);
  return classifySeverity({
    id,
    sectionId,
    wordCount: audit.wordCount,
    band,
    emptyOrError: extra?.emptyOrError,
    clarityViolations: audit.clarityViolations,
    tuHoaViolations: audit.tuHoaViolations,
    kyLabelViolationCount: audit.kyLabelViolations.length,
    omissionCount: audit.omissionViolations.length,
    missingPalaceSectionCount: audit.missingPalaceSections.length,
    kp3CriticalCodes: extra?.kp3CriticalCodes,
    r01Violations: audit.r01Violations,
    longSentenceCount: audit.longSentenceCount,
    longBulletSentenceCount: audit.longBulletSentenceCount,
    r03Violations: audit.r03Violations,
    r05Violations: audit.r05Violations,
    ratioExceeded:
      audit.starPalaceRatioThreshold !== null &&
      audit.starPalaceSentenceWordRatio > audit.starPalaceRatioThreshold,
    proxyFailedCount: extra?.proxyFailedCount,
    styleScore: audit.styleScore,
    checklistViolationCount: audit.ch8ChecklistViolations.length,
    repeatedSentenceCount: audit.repeatedSentenceViolations.length,
    kyExcessCount: Math.max(0, audit.kyLinesS3.length - audit.allowedKyLines),
    r04MissingCount: r04Missing,
    ch7HuaViolations: audit.ch7HuaViolations,
    cl00RewriteRecommended: audit.cl00RewriteRecommended,
  });
}

/**
 * QC/ch.8: nền style audit + token không có trong nguồn (nghiêm trọng,
 * bịa sao/cung) + dòng Khuyên/Tóm lại mơ hồ (hình thức; trigger đi qua
 * CL-03 có điều kiện của chương hành động). Clarity lấy từ style audit,
 * không cộng trùng clarityIssues của summary (cùng một lint).
 */
export function classifySummaryVerdict(
  id: 'quick_conclusion' | 'horizon_10y',
  summary: SummaryAuditResult,
  styleAudit: ChapterStyleAuditResult,
  band: { min: number; max: number },
  extra?: {
    kp3CriticalCodes?: string[];
    proxyFailedCount?: number;
    emptyOrError?: boolean;
  },
): SeverityVerdict {
  const base = classifyChapterVerdict(id, id, styleAudit, band, extra);
  if (base.seriousCount >= REGEN_ERROR_SERIOUS_COUNT) return base;
  const serious = [...base.serious];
  const formal = [...base.formal];
  pushN(serious, 'UNMATCHED_TOKEN', summary.unmatchedSourceTokens.length);
  pushN(formal, 'VAGUE_CONCLUSION', summary.vagueConclusionCount ?? 0);
  // Checklist ch.8 từ summary audit (measureCh8ChecklistViolations) là
  // hình thức; style audit đã đếm ch8ChecklistViolations riêng — lấy max
  // để không cộng trùng hai thước cùng một lỗi cấu trúc.
  const checklistExtra = Math.max(
    0,
    summary.checklistViolations - styleAudit.ch8ChecklistViolations.length,
  );
  pushN(formal, 'CHECKLIST', checklistExtra);
  const triggerReasons = [...base.triggerReasons];
  if (serious.length > 0 && !triggerReasons.includes('serious')) {
    triggerReasons.push('serious');
  }
  return {
    ...base,
    serious,
    formal,
    seriousCount: serious.length,
    formalCount: formal.length,
    trigger: triggerReasons.length > 0,
    triggerReasons,
    passedV6: serious.length === 0,
  };
}

/**
 * Cổng LOCK một lá V6: 9/9 chương sạch nghiêm trọng + tổng 5.500-6.500 từ
 * + B2 10/10. B2 sai là lỗi code/dữ kiện, chặn phát hành, không regen LLM.
 */
export function evaluateDossierV6(
  verdicts: Record<string, SeverityVerdict>,
  totalWords: number,
  b2Ok: number,
): { lockV6: boolean; failures: string[] } {
  const failures: string[] = [];
  for (const v of Object.values(verdicts)) {
    if (!v.passedV6) failures.push(`${v.id}:serious=${[...new Set(v.serious)].join('+')}`);
  }
  if (totalWords < 5500 || totalWords > 6500) {
    failures.push(`totalWords=${totalWords}`);
  }
  if (b2Ok !== 10) failures.push(`b2=${b2Ok}/10`);
  return { lockV6: failures.length === 0, failures };
}
