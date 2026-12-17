// Sinh lại đích danh (targeted regen) + cổng nghiêm trọng V6 — panel
// 17/12/2026 (PANEL-REGEN-SAN-PHAM-20261217 + DANG-KY-DO-TIN-CAY-20261217).
// Module thuần: không React, không import server. Phân loại severity nằm ở
// server/gate-severity.ts; ở đây chỉ giữ verdict, quy tắc giữ bản, chọn
// chương và vòng điều phối để client + script kiểm chứng dùng chung.
// KHÔNG đổi nghĩa `passed` hiện hữu: V6 là lớp cổng riêng, repair trong
// chương giữ nguyên hành vi.

export interface SeverityVerdict {
  id: string;
  /** Mã vi phạm nghiêm trọng, 1 phần tử/1 lần vi phạm (vd "CL-08"). */
  serious: string[];
  /** Mã vi phạm hình thức, 1 phần tử/1 lần vi phạm. */
  formal: string[];
  seriousCount: number;
  formalCount: number;
  cl03Count: number;
  /** Kích hoạt regen (rộng hơn cổng cứng một nấc CL-03 có điều kiện). */
  trigger: boolean;
  triggerReasons: string[];
  /** Sạch lỗi nghiêm trọng (cổng V6 của chương). */
  passedV6: boolean;
  wordCount: number;
  /** 0 khi trong band; >0 là tỷ lệ lệch ngoài band (0,11 = lệch 11%). */
  bandDeviationPct: number;
}

/** Trần vòng regen/hồ sơ (bác vòng 3, phiếu 4-1). */
export const REGEN_MAX_ROUNDS = 2;
/** Trần tổng lần gọi endpoint regen/hồ sơ, đếm cả lỗi, gồm QC. */
export const REGEN_MAX_ENDPOINT_CALLS = 8;
/** Ngân sách attempt/hồ sơ/ngày Pacific theo đăng ký đo (đếm cả lỗi/probe). */
export const REGEN_HYDROGEN_ATTEMPT_CAP = 18;
export const REGEN_FLASH_ATTEMPT_CAP = 90;
/** Điểm nghiêm trọng của chương rỗng/lỗi hạ tầng: bản thật luôn thắng. */
export const REGEN_ERROR_SERIOUS_COUNT = 999;

/**
 * Quy tắc giữ bản ứng viên: không sinh mã nghiêm trọng MỚI so với bản cũ,
 * và (ít nghiêm trọng hơn) hoặc (bằng nghiêm trọng, ít hình thức hơn).
 * Ứng viên rỗng/lỗi (999) không bao giờ thắng bản thật; bản thật luôn
 * thắng bản cũ rỗng/lỗi. Hòa toàn bộ thì giữ bản cũ.
 */
export function isRegenCandidateBetter(
  before: SeverityVerdict,
  after: SeverityVerdict,
): boolean {
  if (after.seriousCount >= REGEN_ERROR_SERIOUS_COUNT) return false;
  if (before.seriousCount >= REGEN_ERROR_SERIOUS_COUNT) return true;
  const beforeCodes = new Set(before.serious);
  for (const code of after.serious) {
    if (!beforeCodes.has(code)) return false;
  }
  if (after.seriousCount < before.seriousCount) return true;
  if (after.seriousCount === before.seriousCount) {
    return after.formalCount < before.formalCount;
  }
  return false;
}

/**
 * Chọn chương cần regen trong một vòng (không gồm QC — QC sinh lại cuối
 * riêng). Ưu tiên chương nghiêm trọng (nhiều lỗi trước), rồi chương chỉ
 * kích hoạt có điều kiện CL-03. Chương không trigger = khóa, không đụng.
 * remainingCalls do nơi gọi tính (đã trừ phần dự phòng QC nếu cần).
 */
export function selectRegenTargets(
  verdicts: SeverityVerdict[],
  remainingCalls: number,
): string[] {
  if (remainingCalls <= 0) return [];
  const triggered = verdicts.filter(
    (v) => v.id !== 'quick_conclusion' && v.trigger,
  );
  triggered.sort((a, b) => {
    const aSerious = a.seriousCount > 0 ? 1 : 0;
    const bSerious = b.seriousCount > 0 ? 1 : 0;
    if (aSerious !== bSerious) return bSerious - aSerious;
    if (a.seriousCount !== b.seriousCount) return b.seriousCount - a.seriousCount;
    return b.formalCount - a.formalCount;
  });
  return triggered.slice(0, remainingCalls).map((v) => v.id);
}

/** QC sinh lại cuối khi QC tự kích hoạt hoặc có chương nguồn đã đổi bản. */
export function shouldRegenQc(
  qc: SeverityVerdict | undefined,
  chaptersChanged: boolean,
): boolean {
  if (!qc) return chaptersChanged;
  return qc.trigger || chaptersChanged;
}

export interface RegenCandidateResult {
  text: string;
  error?: string;
  /** Lỗi hạ tầng kiểu 503/unavailable — tính vào fail-fast. */
  unavailable?: boolean;
}

export interface RegenAuditSnapshot {
  verdicts: Record<string, SeverityVerdict>;
  totalWords: number;
  lockV6: boolean;
}

export interface TargetedRegenDeps {
  enabled: boolean;
  maxRounds?: number;
  maxEndpointCalls?: number;
  audit: () => Promise<RegenAuditSnapshot>;
  auditCandidate: (id: string, text: string) => Promise<SeverityVerdict>;
  regenChapter: (id: string) => Promise<RegenCandidateResult>;
  regenQc: () => Promise<RegenCandidateResult>;
  applyChapter: (id: string, text: string) => void | Promise<void>;
  applyQc: (text: string) => void | Promise<void>;
  onProgress?: (msg: string) => void;
  shouldStop?: () => boolean;
}

export type TargetedRegenStopReason =
  | 'disabled'
  | 'no_trigger'
  | 'rounds_done'
  | 'call_cap'
  | 'user_stop'
  | 'infra_unavailable'
  | 'audit_error';

export interface TargetedRegenResult {
  enabled: boolean;
  roundsRun: number;
  endpointCalls: number;
  kept: Array<{ round: number; id: string; beforeSerious: number; afterSerious: number }>;
  rejected: Array<{ round: number; id: string; reason: string }>;
  /** Chương còn lỗi nghiêm trọng sau vòng regen — cấm giao im lặng. */
  remainingSerious: Array<{ id: string; codes: string[] }>;
  formalWarningCount: number;
  lockV6: boolean;
  totalWords: number;
  stoppedReason: TargetedRegenStopReason;
  log: string[];
}

function summarize(
  verdicts: Record<string, SeverityVerdict>,
): Pick<TargetedRegenResult, 'remainingSerious' | 'formalWarningCount'> {
  const remainingSerious: TargetedRegenResult['remainingSerious'] = [];
  let formalWarningCount = 0;
  for (const v of Object.values(verdicts)) {
    formalWarningCount += v.formalCount;
    if (v.seriousCount > 0) {
      remainingSerious.push({ id: v.id, codes: [...new Set(v.serious)] });
    }
  }
  return { remainingSerious, formalWarningCount };
}

/**
 * Vòng regen đích danh ≤2 vòng, trần gọi endpoint, khóa chương đạt,
 * QC cuối, giữ bản ít vi phạm nghiêm trọng hơn. Không ném lỗi ra ngoài:
 * lỗi audit/hạ tầng ghi vào stoppedReason + log, bản đã giữ vẫn nguyên.
 */
export async function runTargetedRegenLoop(
  deps: TargetedRegenDeps,
): Promise<TargetedRegenResult> {
  const log: string[] = [];
  const base: TargetedRegenResult = {
    enabled: deps.enabled,
    roundsRun: 0,
    endpointCalls: 0,
    kept: [],
    rejected: [],
    remainingSerious: [],
    formalWarningCount: 0,
    lockV6: false,
    totalWords: 0,
    stoppedReason: 'disabled',
    log,
  };
  if (!deps.enabled) {
    log.push('targeted-regen disabled (flag off, fail-closed): 0 calls');
    return base;
  }
  const maxRounds = Math.min(
    REGEN_MAX_ROUNDS,
    Math.max(0, Math.floor(deps.maxRounds ?? REGEN_MAX_ROUNDS)),
  );
  const maxCalls = Math.min(
    REGEN_MAX_ENDPOINT_CALLS,
    Math.max(0, Math.floor(deps.maxEndpointCalls ?? REGEN_MAX_ENDPOINT_CALLS)),
  );

  let snapshot: RegenAuditSnapshot;
  try {
    snapshot = await deps.audit();
  } catch (err) {
    log.push(`audit_error: ${err instanceof Error ? err.message : String(err)}`);
    return { ...base, stoppedReason: 'audit_error' };
  }
  let verdicts = { ...snapshot.verdicts };
  base.totalWords = snapshot.totalWords;
  base.lockV6 = snapshot.lockV6;

  let attempts = 0;
  let unavailableCount = 0;
  let stopped: TargetedRegenStopReason | null = null;

  const failFastTripped = (): boolean =>
    attempts >= 4 && unavailableCount / attempts > 0.5;

  for (let round = 1; round <= maxRounds && !stopped; round += 1) {
    const qcVerdict = verdicts['quick_conclusion'];
    const anyTrigger =
      Object.values(verdicts).some((v) => v.trigger);
    if (!anyTrigger) {
      stopped = 'no_trigger';
      break;
    }
    base.roundsRun = round;
    // Dự phòng 1 lượt cho QC cuối nếu QC đang kích hoạt; chương đổi bản
    // cũng kéo QC theo nhưng chỉ khi còn trần sau chương.
    const reserveQc = qcVerdict?.trigger ? 1 : 0;
    const chapterBudget = Math.max(
      0,
      maxCalls - base.endpointCalls - reserveQc,
    );
    const targets = selectRegenTargets(Object.values(verdicts), chapterBudget);
    const allTriggered = Object.values(verdicts).filter(
      (v) => v.id !== 'quick_conclusion' && v.trigger,
    ).length;
    if (allTriggered > targets.length && chapterBudget <= 0) {
      stopped = 'call_cap';
      log.push(`round ${round}: call cap reached before chapters`);
      break;
    }
    deps.onProgress?.(
      `Vòng ${round}/${maxRounds}: sinh lại ${targets.length} chương chưa đạt`,
    );
    log.push(`round ${round}: targets=${targets.join(',') || 'none'}`);

    let chaptersChanged = false;
    for (const id of targets) {
      if (deps.shouldStop?.()) {
        stopped = 'user_stop';
        break;
      }
      if (base.endpointCalls >= maxCalls) {
        stopped = 'call_cap';
        break;
      }
      const before = verdicts[id];
      deps.onProgress?.(`Vòng ${round}: đang sinh lại chương ${id}`);
      let candidate: RegenCandidateResult;
      try {
        candidate = await deps.regenChapter(id);
      } catch (err) {
        candidate = {
          text: '',
          error: err instanceof Error ? err.message : String(err),
          unavailable: true,
        };
      }
      base.endpointCalls += 1;
      attempts += 1;
      if (candidate.unavailable) unavailableCount += 1;
      if (candidate.error || !candidate.text.trim()) {
        base.rejected.push({
          round,
          id,
          reason: candidate.error ?? 'empty_candidate',
        });
        log.push(`round ${round} ${id}: candidate error, keep before`);
      } else {
        let after: SeverityVerdict;
        try {
          after = await deps.auditCandidate(id, candidate.text);
        } catch (err) {
          base.rejected.push({
            round,
            id,
            reason: `audit_candidate_error: ${err instanceof Error ? err.message : String(err)}`,
          });
          log.push(`round ${round} ${id}: audit candidate error, keep before`);
          if (failFastTripped()) {
            stopped = 'infra_unavailable';
            break;
          }
          continue;
        }
        if (isRegenCandidateBetter(before, after)) {
          await deps.applyChapter(id, candidate.text);
          verdicts = { ...verdicts, [id]: after };
          chaptersChanged = true;
          base.kept.push({
            round,
            id,
            beforeSerious: before.seriousCount,
            afterSerious: after.seriousCount,
          });
          log.push(
            `round ${round} ${id}: kept serious ${before.seriousCount}->${after.seriousCount} formal ${before.formalCount}->${after.formalCount}`,
          );
        } else {
          base.rejected.push({ round, id, reason: 'not_better' });
          log.push(
            `round ${round} ${id}: rejected serious ${before.seriousCount}->${after.seriousCount} formal ${before.formalCount}->${after.formalCount}`,
          );
        }
      }
      if (failFastTripped()) {
        stopped = 'infra_unavailable';
        log.push(
          `fail-fast: ${unavailableCount}/${attempts} unavailable >50% after >=4 attempts`,
        );
        break;
      }
    }
    if (stopped) break;

    // QC sinh lại cuối cùng, chỉ khi QC kích hoạt hoặc chương nguồn đổi.
    if (shouldRegenQc(verdicts['quick_conclusion'], chaptersChanged)) {
      if (deps.shouldStop?.()) {
        stopped = 'user_stop';
        break;
      }
      if (base.endpointCalls >= maxCalls) {
        base.rejected.push({ round, id: 'quick_conclusion', reason: 'call_cap' });
        stopped = 'call_cap';
        log.push(`round ${round}: QC skipped, call cap`);
        break;
      }
      const beforeQc = verdicts['quick_conclusion'];
      deps.onProgress?.(`Vòng ${round}: đang sinh lại Kết Luận Nhanh`);
      let candidate: RegenCandidateResult;
      try {
        candidate = await deps.regenQc();
      } catch (err) {
        candidate = {
          text: '',
          error: err instanceof Error ? err.message : String(err),
          unavailable: true,
        };
      }
      base.endpointCalls += 1;
      attempts += 1;
      if (candidate.unavailable) unavailableCount += 1;
      if (candidate.error || !candidate.text.trim() || !beforeQc) {
        base.rejected.push({
          round,
          id: 'quick_conclusion',
          reason: candidate.error ?? 'empty_candidate',
        });
        log.push(`round ${round} quick_conclusion: candidate error, keep before`);
      } else {
        try {
          const afterQc = await deps.auditCandidate(
            'quick_conclusion',
            candidate.text,
          );
          if (isRegenCandidateBetter(beforeQc, afterQc)) {
            await deps.applyQc(candidate.text);
            verdicts = { ...verdicts, quick_conclusion: afterQc };
            base.kept.push({
              round,
              id: 'quick_conclusion',
              beforeSerious: beforeQc.seriousCount,
              afterSerious: afterQc.seriousCount,
            });
            log.push(
              `round ${round} quick_conclusion: kept serious ${beforeQc.seriousCount}->${afterQc.seriousCount}`,
            );
          } else {
            base.rejected.push({ round, id: 'quick_conclusion', reason: 'not_better' });
            log.push(`round ${round} quick_conclusion: rejected, keep before`);
          }
        } catch (err) {
          base.rejected.push({
            round,
            id: 'quick_conclusion',
            reason: `audit_candidate_error: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
      if (failFastTripped()) {
        stopped = 'infra_unavailable';
        break;
      }
    }

    // Chấm lại toàn hồ sơ cuối vòng để verdict/tổng từ/LOCK là số thật.
    try {
      snapshot = await deps.audit();
      verdicts = { ...snapshot.verdicts };
      base.totalWords = snapshot.totalWords;
      base.lockV6 = snapshot.lockV6;
    } catch (err) {
      log.push(
        `audit_error after round ${round}: ${err instanceof Error ? err.message : String(err)}`,
      );
      stopped = 'audit_error';
      break;
    }
    if (!Object.values(verdicts).some((v) => v.trigger)) {
      stopped = 'no_trigger';
      break;
    }
    if (round === maxRounds) stopped = 'rounds_done';
  }

  if (!stopped) stopped = maxRounds === 0 ? 'rounds_done' : 'no_trigger';
  const summary = summarize(verdicts);
  base.remainingSerious = summary.remainingSerious;
  base.formalWarningCount = summary.formalWarningCount;
  base.stoppedReason = stopped;
  log.push(
    `done reason=${stopped} calls=${base.endpointCalls} kept=${base.kept.length} remainingSerious=${base.remainingSerious.map((r) => r.id).join(',') || 'none'} lockV6=${base.lockV6}`,
  );
  return base;
}
