// Thu vien harness do do tin cay Goi C (panel 18/12/2026): ham thuan
// manifest/verdict/attempt, dung chung goi-c-live.ts + verify offline.
// Khong doi nguong/prompt/manifest; chi doc + phan loai.
import { createHash } from 'node:crypto';

export interface ManifestChart {
  id: string; role: string; name: string;
  year: number; month: number; day: number; hour: number;
  gender: string; city: string; longitude: number;
}
export interface Manifest {
  version: number; order: string[]; reserveOrder: string[];
  charts: ManifestChart[]; sha256: string;
}
export interface MeasureState {
  manifestSha256: string;
  results: Array<{ id: string; verdict: RunVerdict; at: string; runDir: string }>;
  infraReplacements: number;
}
export type RunVerdict = 'LOCK' | 'text-fail' | 'infra';

export function parseManifest(raw: string, expectedFileSha256?: string): Manifest {
  if (expectedFileSha256) {
    const got = createHash('sha256').update(raw).digest('hex');
    if (got !== expectedFileSha256) throw new Error(`MANIFEST_HASH_MISMATCH file=${got}`);
  }
  const m = JSON.parse(raw) as Manifest;
  const ids = new Set(m.charts.map((c) => c.id));
  for (const id of [...m.order, ...m.reserveOrder]) {
    if (!ids.has(id)) throw new Error(`MANIFEST_MISSING_CHART ${id}`);
  }
  if (m.order.length !== 16 || m.reserveOrder.length !== 4) {
    throw new Error(`MANIFEST_SIZE order=${m.order.length} reserve=${m.reserveOrder.length}`);
  }
  return m;
}

export function emptyState(manifestSha256: string): MeasureState {
  return { manifestSha256, results: [], infraReplacements: 0 };
}

/** La tiep theo phai do: thu tu F01..F16, la infra duoc thay bang R01.. theo thu tu. */
export function expectedNextId(m: Manifest, s: MeasureState): string | null {
  const done = new Set(s.results.filter((r) => r.verdict !== 'infra').map((r) => r.id));
  const measured = m.order.filter((id) => done.has(id)).length
    + m.reserveOrder.filter((id) => done.has(id)).length;
  if (measured >= 16) return null;
  const nextMeasure = m.order.find((id) => !s.results.some((r) => r.id === id));
  // Con la F chua cham thi do la do; chi dung R khi F da infra.
  const infraCount = s.results.filter((r) => r.verdict === 'infra').length;
  const reservesUsed = s.results.filter((r) => m.reserveOrder.includes(r.id)).length;
  if (infraCount > reservesUsed) {
    return m.reserveOrder.find((id) => !s.results.some((r) => r.id === id)) ?? nextMeasure ?? null;
  }
  return nextMeasure ?? null;
}

export function assertOrder(m: Manifest, s: MeasureState, chartId: string, resume: boolean): void {
  if (s.manifestSha256 !== m.sha256) throw new Error('STATE_MANIFEST_MISMATCH');
  const expected = expectedNextId(m, s);
  if (expected === null) throw new Error('MEASURE_COMPLETE da du 16 la');
  if (chartId !== expected && !resume) {
    throw new Error(`ORDER_GUARD expected=${expected} got=${chartId}, khong do nhay thu tu`);
  }
  if (resume && chartId !== expected && s.results.some((r) => r.id === chartId)) {
    throw new Error(`ORDER_GUARD resume la da co verdict ${chartId}`);
  }
}

export function recordResult(s: MeasureState, id: string, verdict: RunVerdict, runDir: string): MeasureState {
  if (s.results.some((r) => r.id === id)) throw new Error(`DUPLICATE_RESULT ${id}`);
  return {
    ...s,
    results: [...s.results, { id, verdict, at: new Date().toISOString(), runDir }],
    infraReplacements: s.infraReplacements + (verdict === 'infra' ? 1 : 0),
  };
}

export function summarize(s: MeasureState): { lock: number; textFail: number; infra: number; measured: number; futility: boolean } {
  const lock = s.results.filter((r) => r.verdict === 'LOCK').length;
  const textFail = s.results.filter((r) => r.verdict === 'text-fail').length;
  const infra = s.results.filter((r) => r.verdict === 'infra').length;
  return { lock, textFail, infra, measured: lock + textFail, futility: textFail >= 5 };
}

/** Verdict mot la: loi ha tang (chuong loi/rong do 503/quota, audit hong) = infra, khong tinh mau van. */
export function classifyRunVerdict(input: {
  lockV6: boolean;
  chapterErrors: Array<{ id: string; error?: string | null; textEmpty: boolean }>;
  auditOk: boolean;
}): RunVerdict {
  const infraErr = input.chapterErrors.some((c) => c.error || c.textEmpty);
  if (infraErr || !input.auditOk) return 'infra';
  return input.lockV6 ? 'LOCK' : 'text-fail';
}

export interface LedgerEntry { projectKey: string; model: string; pacificDate: string; attempts: number; cap: number | null }

/** Chenh attempt truoc/sau theo model+project (gom retry/fallback/repair/503 vi ledger dem moi attempt). */
export function diffAttempts(before: LedgerEntry[], after: LedgerEntry[]): Array<{ model: string; projectKey: string; attempts: number }> {
  const key = (e: LedgerEntry) => `${e.model}|${e.projectKey}|${e.pacificDate}`;
  const b = new Map(before.map((e) => [key(e), e.attempts]));
  const out: Array<{ model: string; projectKey: string; attempts: number }> = [];
  for (const e of after) {
    const d = e.attempts - (b.get(key(e)) ?? 0);
    if (d !== 0) out.push({ model: e.model, projectKey: e.projectKey, attempts: d });
  }
  return out.sort((x, y) => x.model.localeCompare(y.model) || x.projectKey.localeCompare(y.projectKey));
}

export const FLASH_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
export function flashAttemptTotal(diff: Array<{ model: string; attempts: number }>): number {
  return diff.filter((d) => FLASH_MODELS.includes(d.model)).reduce((t, d) => t + d.attempts, 0);
}

/** So chuong canh bao band lech 10-30% (hinh thuc, bao cao moi luot). */
export function bandWarningCount(verdicts: Record<string, { bandDeviationPct?: number }>): number {
  return Object.values(verdicts).filter((v) => (v.bandDeviationPct ?? 0) > 0.1 && (v.bandDeviationPct ?? 0) <= 0.3).length;
}
