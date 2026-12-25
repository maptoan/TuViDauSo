export const DOSSIER_TEMPLATE_VERSION_V3 = "v3-2tier" as const;
export const DOSSIER_PERIOD_PROMPT_VERSION_V3 = "v3" as const;

export type DossierTemplateVersion = typeof DOSSIER_TEMPLATE_VERSION_V3;
export type DossierRecordKind = "v3-2tier" | "legacy" | "mixed";

export const QC_SOURCE_CHAPTER_IDS = [
  "chapter_overview",
  "palaces_core",
  "palaces_family",
  "palaces_social_health",
  "year_2026",
  "year_2027",
  "horizon_5y",
  "horizon_10y",
] as const;

export const CHECKLIST_SOURCE_CHAPTER_IDS = [
  "chapter_overview",
  "palaces_core",
  "palaces_family",
  "palaces_social_health",
  "year_2026",
  "year_2027",
  "horizon_5y",
] as const;

export interface SummaryAuditResult {
  passed: boolean;
  kind: "qc" | "checklist";
  wordCount: number;
  starPalaceRatio: number;
  starPalaceSentenceWordRatio?: number;
  clarityIssueCount: number;
  clarityIssues: Array<{ ruleId: string; message: string }>;
  unmatchedSourceTokens: string[];
  kyViolations: number;
  r03Violations?: number;
  checklistViolations: number;
  vagueConclusionCount?: number;
  vagueConclusionLines?: string[];
}

export interface StoredQuickConclusionState {
  text: string;
  sourceHash: string;
  updatedAt: number;
  templateVersion?: string;
  audit?: SummaryAuditResult;
}

export interface DossierSectionLike {
  status?: string;
  text?: string;
  incompleteText?: string;
  templateVersion?: string;
}

export interface DossierRecordLike {
  templateVersion?: string;
  sections?: Record<string, DossierSectionLike | undefined>;
  quickConclusion?: StoredQuickConclusionState;
}

export function computeDossierSourceHash(
  chapters: ReadonlyArray<{ id: string; text: string }>,
): string {
  const orderMap = new Map<string, number>();
  QC_SOURCE_CHAPTER_IDS.forEach((id, idx) => orderMap.set(id, idx));
  const sorted = [...chapters].sort((a, b) => {
    const oa = orderMap.get(a.id) ?? 999;
    const ob = orderMap.get(b.id) ?? 999;
    if (oa !== ob) return oa - ob;
    return a.id.localeCompare(b.id);
  });
  const canonical = sorted
    .map((c) => c.id + ":" + c.text.trim())
    .join("\n---\n");

  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  const primes = [0x01000193, 0x01000193, 0x01000193, 0x01000193];
  const h = [...seeds];
  for (let i = 0; i < canonical.length; i += 1) {
    const code = canonical.charCodeAt(i);
    for (let lane = 0; lane < 4; lane += 1) {
      h[lane] ^= (code + lane * 31) & 0xffff;
      h[lane] = Math.imul(h[lane], primes[lane]) >>> 0;
    }
  }
  return h.map((x) => x.toString(16).padStart(8, "0")).join("");
}

/**
 * Provenance thật (panel xuất nháp 26/12/2026): templateVersion cấp hồ sơ
 * chỉ suy từ chương có nội dung — mọi chương có nội dung đều v3 mới là v3;
 * thiếu dấu ở bất kỳ chương nào = không đóng dấu v3 cấp hồ sơ.
 */
export function deriveRecordTemplateVersion(
  sections: Record<string, DossierSectionLike | undefined> | null | undefined,
): typeof DOSSIER_TEMPLATE_VERSION_V3 | undefined {
  if (!sections) return undefined;
  let contentCount = 0;
  for (const sec of Object.values(sections)) {
    if (!sec) continue;
    const hasContent =
      (sec.status === "completed" && Boolean(sec.text?.trim())) ||
      (sec.status === "incomplete" && Boolean(sec.incompleteText?.trim()));
    if (!hasContent) continue;
    contentCount += 1;
    if (sec.templateVersion !== DOSSIER_TEMPLATE_VERSION_V3) return undefined;
  }
  return contentCount > 0 ? DOSSIER_TEMPLATE_VERSION_V3 : undefined;
}

export function classifyDossierRecord(
  record: DossierRecordLike | null | undefined,
): DossierRecordKind {
  if (!record || !record.sections) {
    // Không tin cờ cấp hồ sơ khi không có chương để đối chiếu provenance.
    return "legacy";
  }
  let v3Count = 0;
  let legacyCount = 0;
  for (const sec of Object.values(record.sections)) {
    if (!sec) continue;
    const hasContent =
      (sec.status === "completed" && Boolean(sec.text?.trim())) ||
      (sec.status === "incomplete" && Boolean(sec.incompleteText?.trim()));
    if (!hasContent) continue;
    if (sec.templateVersion === DOSSIER_TEMPLATE_VERSION_V3) {
      v3Count += 1;
    } else {
      legacyCount += 1;
    }
  }
  if (v3Count > 0 && legacyCount > 0) return "mixed";
  if (v3Count > 0) return "v3-2tier";
  // legacyCount > 0 hoặc chưa có chương nội dung: không nâng cấp theo cờ hồ sơ.
  return "legacy";
}

export function getDossierRecordKindLabel(kind: DossierRecordKind): string {
  if (kind === "mixed") return "Trộn (mẫu cũ + v3)";
  if (kind === "v3-2tier") return "Mẫu v3 (2 tầng)";
  return "Mẫu cũ";
}

export function isQuickConclusionStale(
  qc: StoredQuickConclusionState | null | undefined,
  currentChapters: ReadonlyArray<{ id: string; text: string }>,
  recordKind?: DossierRecordKind,
): boolean {
  if (!qc || !qc.text?.trim()) return false;
  if (recordKind === "mixed") return true;
  if (qc.templateVersion !== DOSSIER_TEMPLATE_VERSION_V3) return true;
  const currentHash = computeDossierSourceHash(currentChapters);
  return qc.sourceHash !== currentHash;
}

export function canGenerateQuickConclusion(
  record: DossierRecordLike | null | undefined,
): { ok: boolean; missingChapterIds: string[]; nonV3ChapterIds: string[] } {
  const missingChapterIds: string[] = [];
  const nonV3ChapterIds: string[] = [];
  for (const id of QC_SOURCE_CHAPTER_IDS) {
    const sec = record?.sections?.[id];
    if (!sec || sec.status !== "completed" || !sec.text?.trim()) {
      missingChapterIds.push(id);
    } else if (sec.templateVersion !== DOSSIER_TEMPLATE_VERSION_V3) {
      nonV3ChapterIds.push(id);
    }
  }
  return {
    ok: missingChapterIds.length === 0 && nonV3ChapterIds.length === 0,
    missingChapterIds,
    nonV3ChapterIds,
  };
}

export function canGenerateChecklistChapter8(
  record: DossierRecordLike | null | undefined,
): { ok: boolean; missingChapterIds: string[]; nonV3ChapterIds: string[] } {
  const missingChapterIds: string[] = [];
  const nonV3ChapterIds: string[] = [];
  for (const id of CHECKLIST_SOURCE_CHAPTER_IDS) {
    const sec = record?.sections?.[id];
    if (!sec || sec.status !== "completed" || !sec.text?.trim()) {
      missingChapterIds.push(id);
    } else if (sec.templateVersion !== DOSSIER_TEMPLATE_VERSION_V3) {
      nonV3ChapterIds.push(id);
    }
  }
  return {
    ok: missingChapterIds.length === 0 && nonV3ChapterIds.length === 0,
    missingChapterIds,
    nonV3ChapterIds,
  };
}

export const LEGACY_CHAPTER_TITLES: Record<string, string> = {
  chapter_overview: "Chương 1 — Tổng Quan Mệnh Cục",
  palaces_core: "Chương 2 — Trục Sự Nghiệp & Tài Lộc (Mệnh · Quan · Tài · Di)",
  palaces_family: "Chương 3 — Gia Đạo, Hôn Nhân & Nội Lực",
  palaces_social_health: "Chương 4 — Quan Hệ Xã Hội, Phụ Mẫu & Sức Khỏe",
  year_2026: "Chương 5 — Vận Hạn Năm Hiện Tại",
  year_2027: "Chương 6 — Vận Hạn Năm Kế",
  horizon_5y: "Chương 7 — Bức Tranh Trung Hạn (5 Năm Tới)",
  horizon_10y: "Chương 8 — Đại Hạn & Đỉnh Cao Đời Người (10 Năm Tới)",
};

export function getChapterTitleForRecordKind(
  chapterId: string,
  v3Title: string,
  kind: DossierRecordKind,
): string {
  if (kind === "legacy" && LEGACY_CHAPTER_TITLES[chapterId]) {
    return LEGACY_CHAPTER_TITLES[chapterId];
  }
  return v3Title;
}
