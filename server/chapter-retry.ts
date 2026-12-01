import type {
  CitationAuditResult,
  DeterministicRepairRecord,
  DistilledKnowledgeEntry,
  Kp3AuditFlag,
} from "./knowledge-base/types.ts";
import {
  applyDeterministicCriticalFlagRepairs,
  buildCriticalFlagRetryAddendum,
  chooseBetterAudit,
  countAuditWords,
  hasDeterministicRepairHandler,
  shouldRetryForCriticalFlags,
  shouldRetryForZeroCitations,
  type UnrepairableCriticalCase,
  type VerifyCitationAuditOptions,
  verifyAcademicCitationsAndClaims,
} from "./knowledge-base/verifier.ts";
import {
  auditChapterStyle,
  buildStyleRetryAddendum,
  type ChapterStyleAuditResult,
} from "./knowledge-base/style-audit.ts";

export type ChapterRetryReason =
  | "citations"
  | "critical_flags"
  | "citations+critical_flags"
  | "style"
  | "citations+style"
  | "critical_flags+style"
  | "citations+critical_flags+style";

export interface ChapterAttemptResult<TMeta = unknown> {
  rawText: string;
  meta?: TMeta;
  wasInterrupted: boolean;
  error?: unknown;
}

export interface TransformedChapterAttempt {
  bodyText: string;
  pendingAddendumToStream: string;
  bodyChangedByNormalization?: boolean;
}

export interface GenerateWithRetryParams<TMeta = unknown> {
  basePrompt: string;
  citationRetryAddendum: string;
  allowedEntries: readonly DistilledKnowledgeEntry[];
  verifyOptions: VerifyCitationAuditOptions;
  chapterMode: "overview" | "palace_group" | "period" | "horizon" | "chat";
  expectedMinWords?: number;
  expectedMaxWords?: number;
  maxRetries?: number;
  initialAttempt?: ChapterAttemptResult<TMeta>;
  executeAttempt: (args: {
    prompt: string;
    attemptIndex: number;
    reason: ChapterRetryReason | null;
  }) => Promise<ChapterAttemptResult<TMeta>>;
  transformTextBeforeAudit?: (rawText: string) => TransformedChapterAttempt;
  onRetrying?: (info: {
    attemptIndex: number;
    reason: ChapterRetryReason;
    retryingForCitations: boolean;
    retryingForFlags: boolean;
    retryingForStyle?: boolean;
    message: string;
  }) => void;
  isAborted?: () => boolean;
}

export interface GenerateWithRetryResult<TMeta = unknown> {
  chosenBodyText: string;
  chosenMeta?: TMeta;
  chosenAudit: CitationAuditResult | null;
  chosenStyleAudit?: ChapterStyleAuditResult | null;
  allowedEntriesCount: number;
  initialAuditFlags: Kp3AuditFlag[];
  pendingAddendumToStream: string;
  replacedFromInitial: boolean;
  wasInterrupted: boolean;
  retryCount: number;
  retryReasons: ChapterRetryReason[];
  deterministicRepairs: DeterministicRepairRecord[];
  unrepairableCases: UnrepairableCriticalCase[];
  wordCounts: {
    initial: number;
    chosen: number;
    attempts: number[];
  };
}

function defaultTransform(rawText: string): TransformedChapterAttempt {
  return {
    bodyText: rawText,
    pendingAddendumToStream: "",
    bodyChangedByNormalization: false,
  };
}

function buildRetryReason(
  retryingForCitations: boolean,
  retryingForFlags: boolean,
  retryingForStyle: boolean,
): ChapterRetryReason {
  const parts: string[] = [];
  if (retryingForCitations) parts.push("citations");
  if (retryingForFlags) parts.push("critical_flags");
  if (retryingForStyle) parts.push("style");
  return (parts.join("+") || "style") as ChapterRetryReason;
}

function buildRetryNoticeMessage(
  retryingForCitations: boolean,
  retryingForFlags: boolean,
  retryingForStyle = false,
): string {
  if (retryingForCitations && retryingForFlags && retryingForStyle) {
    return "Đang sinh lại để sửa lỗi nghiêm trọng, bổ sung trích dẫn và chuẩn hóa văn phong...";
  }
  if (retryingForFlags && retryingForStyle) {
    return "Đang sinh lại để sửa lỗi nghiêm trọng và chuẩn hóa văn phong...";
  }
  if (retryingForCitations && retryingForStyle) {
    return "Đang sinh lại để bổ sung trích dẫn học thuật và chuẩn hóa văn phong...";
  }
  if (retryingForCitations && retryingForFlags) {
    return "Đang sinh lại để sửa lỗi nghiêm trọng và bổ sung trích dẫn học thuật hợp lệ...";
  }
  if (retryingForFlags) {
    return "Đang sinh lại để sửa lỗi nghiêm trọng theo dữ kiện lá số...";
  }
  if (retryingForCitations) {
    return "Đang sinh lại để bổ sung trích dẫn học thuật hợp lệ...";
  }
  return "Đang sinh lại để chuẩn hóa văn phong và cấu trúc chương...";
}

export function countHardStyleViolations(
  style?: ChapterStyleAuditResult | null,
): number {
  if (!style) return 0;
  const extraKyLines = Math.max(0, style.kyLinesS3.length - style.allowedKyLines);
  return (
    style.ch7HuaViolations +
    style.ch7TableYears.length +
    extraKyLines +
    style.r03Violations +
    style.missingCh8Sections.length +
    style.ch8R04MissingYears.length
  );
}

export function buildDynamicCitationRetryAddendum(
  allowedEntries: readonly DistilledKnowledgeEntry[],
): string {
  const ids = allowedEntries.map((e) => `[Nguồn: ${e.id}]`).join(", ");
  return (
    "\n\n[YÊU CẦU BỔ SUNG TRÍCH DẪN HỌC THUẬT — BẮT BUỘC]:\n" +
    `- Bản nháp vừa rồi chưa có thẻ trích dẫn hợp lệ nào. Bắt buộc gắn ít nhất 1 mã nguồn hợp lệ trong danh sách được phép sau đây ngay cuối câu viện dẫn phù hợp: ${ids}.\n` +
    "- Tuyệt đối không tự bịa mã nguồn ngoài danh sách trên và không gán sai điều kiện lá số."
  );
}

/**
 * 1.5.9 (§3.1) + 1.10.2: Vòng lặp sinh lại thống nhất + lượt trích dẫn riêng (T6)
 * + chuẩn hoá hậu sửa xác định.
 */
export async function generateWithRetry<TMeta = unknown>(
  params: GenerateWithRetryParams<TMeta>,
): Promise<GenerateWithRetryResult<TMeta>> {
  const maxRetries =
    typeof params.maxRetries === "number" && params.maxRetries >= 0
      ? Math.floor(params.maxRetries)
      : 2;
  const transform = params.transformTextBeforeAudit ?? defaultTransform;

  const initialAttempt =
    params.initialAttempt ??
    (await params.executeAttempt({
      prompt: params.basePrompt,
      attemptIndex: 0,
      reason: null,
    }));

  if (initialAttempt.wasInterrupted || !initialAttempt.rawText.trim()) {
    return {
      chosenBodyText: initialAttempt.rawText,
      chosenMeta: initialAttempt.meta,
      chosenAudit: null,
      allowedEntriesCount: params.allowedEntries.length,
      initialAuditFlags: [],
      pendingAddendumToStream: "",
      replacedFromInitial: false,
      wasInterrupted: initialAttempt.wasInterrupted,
      retryCount: 0,
      retryReasons: [],
      deterministicRepairs: [],
      unrepairableCases: [],
      wordCounts: {
        initial: countAuditWords(initialAttempt.rawText),
        chosen: countAuditWords(initialAttempt.rawText),
        attempts: [countAuditWords(initialAttempt.rawText)],
      },
    };
  }

  const initialTransformed = transform(initialAttempt.rawText);
  const initialAudit = verifyAcademicCitationsAndClaims(
    initialTransformed.bodyText,
    params.allowedEntries,
    params.verifyOptions,
  );
  const initialAuditFlags = initialAudit.auditFlags.filter(
    (f) => f.severity === "critical",
  );
  const initialWordCount = countAuditWords(initialTransformed.bodyText);

  let chosenBodyText = initialTransformed.bodyText;
  let chosenMeta = initialAttempt.meta;
  let chosenAudit = initialAudit;
  let pendingAddendumToStream = initialTransformed.pendingAddendumToStream;
  let chosenNormalizedChanged = Boolean(
    initialTransformed.bodyChangedByNormalization,
  );
  let replacedFromInitial = false;
  let chosenWordCount = initialWordCount;
  const attemptWordCounts = [initialWordCount];

  const styleAuditOptions = {
    sectionId: params.verifyOptions.sectionId,
    chapterMode: params.chapterMode,
    expectedMinWords: params.expectedMinWords,
    expectedMaxWords: params.expectedMaxWords,
    chart: params.verifyOptions.chart,
  };
  const styleEnabled = params.chapterMode !== "chat";
  let chosenStyleAudit: ChapterStyleAuditResult | null = styleEnabled
    ? auditChapterStyle(chosenBodyText, styleAuditOptions)
    : null;

  let retryCount = 0;
  const retryReasons: ChapterRetryReason[] = [];
  let usedCitationRetry = false;
  let usedCriticalFlagRetry = false;
  let styleRetryCount = 0;

  while (retryCount < maxRetries && !(params.isAborted?.() ?? false)) {
    const needCitationRetry = shouldRetryForZeroCitations({
      validCitationIds: chosenAudit.validCitationIds,
      allowedEntriesCount: params.allowedEntries.length,
      chapterMode: params.chapterMode,
      wasInterrupted: false,
      alreadyRetried: usedCitationRetry,
    });
    const needFlagRetry = shouldRetryForCriticalFlags({
      auditFlags: chosenAudit.auditFlags,
      chapterMode: params.chapterMode,
      wasInterrupted: false,
      alreadyRetried: usedCriticalFlagRetry,
    });
    const needStyleRetry = Boolean(
      styleEnabled &&
        styleRetryCount < maxRetries &&
        chosenStyleAudit &&
        !chosenStyleAudit.passed,
    );

    if (!needCitationRetry && !needFlagRetry && !needStyleRetry) {
      break;
    }

    const criticalAddendum =
      needFlagRetry && params.verifyOptions.chart
        ? buildCriticalFlagRetryAddendum(
            chosenAudit.auditFlags,
            params.verifyOptions.chart,
          )
        : "";
    const styleAddendum =
      needStyleRetry && chosenStyleAudit
        ? buildStyleRetryAddendum(chosenStyleAudit, styleAuditOptions)
        : "";

    const reason = buildRetryReason(
      needCitationRetry,
      needFlagRetry,
      needStyleRetry,
    );

    if (needCitationRetry) usedCitationRetry = true;
    if (needFlagRetry) usedCriticalFlagRetry = true;
    if (needStyleRetry) styleRetryCount += 1;

    retryCount += 1;
    retryReasons.push(reason);

    // Thứ tự ưu tiên: critical > trích dẫn > style
    const retryPromptParts = [params.basePrompt];
    if (criticalAddendum) {
      retryPromptParts.push(criticalAddendum);
    }
    if (needCitationRetry) {
      retryPromptParts.push(params.citationRetryAddendum);
    }
    if (styleAddendum) {
      retryPromptParts.push(styleAddendum);
    }
    const retryPrompt = retryPromptParts.join("");

    params.onRetrying?.({
      attemptIndex: retryCount,
      reason,
      retryingForCitations: needCitationRetry,
      retryingForFlags: needFlagRetry,
      retryingForStyle: needStyleRetry,
      message: buildRetryNoticeMessage(
        needCitationRetry,
        needFlagRetry,
        needStyleRetry,
      ),
    });

    let retryAttempt: ChapterAttemptResult<TMeta>;
    try {
      retryAttempt = await params.executeAttempt({
        prompt: retryPrompt,
        attemptIndex: retryCount,
        reason,
      });
    } catch (err) {
      retryAttempt = {
        rawText: "",
        wasInterrupted: true,
        error: err,
      };
    }

    if (
      retryAttempt.wasInterrupted ||
      retryAttempt.error !== undefined ||
      !retryAttempt.rawText.trim() ||
      (params.isAborted?.() ?? false)
    ) {
      break;
    }

    const retryTransformed = transform(retryAttempt.rawText);
    const retryAudit = verifyAcademicCitationsAndClaims(
      retryTransformed.bodyText,
      params.allowedEntries,
      params.verifyOptions,
    );
    const retryWordCount = countAuditWords(retryTransformed.bodyText);
    attemptWordCounts.push(retryWordCount);

    const retryStyleAudit = styleEnabled
      ? auditChapterStyle(retryTransformed.bodyText, styleAuditOptions)
      : null;

    const decision = chooseBetterAudit(
      chosenAudit,
      retryAudit,
      chosenBodyText,
      retryTransformed.bodyText,
      chosenStyleAudit && retryStyleAudit
        ? {
            firstStyleScore: chosenStyleAudit.styleScore,
            retryStyleScore: retryStyleAudit.styleScore,
            isHorizon10y: params.verifyOptions.sectionId === "horizon_10y",
            firstWordCount: chosenStyleAudit.wordCount,
            retryWordCount: retryStyleAudit.wordCount,
            expectedMinWords: params.expectedMinWords,
            expectedMaxWords: params.expectedMaxWords,
            firstHardViolations: countHardStyleViolations(chosenStyleAudit),
            retryHardViolations: countHardStyleViolations(retryStyleAudit),
          }
        : undefined,
    );

    if (decision.winner === "retry") {
      chosenBodyText = retryTransformed.bodyText;
      chosenMeta = retryAttempt.meta ?? chosenMeta;
      chosenAudit = retryAudit;
      chosenStyleAudit = retryStyleAudit;
      chosenNormalizedChanged = Boolean(
        retryTransformed.bodyChangedByNormalization,
      );
      pendingAddendumToStream = "";
      replacedFromInitial = true;
      chosenWordCount = retryWordCount;
    }
  }

  // T6: Lượt trích dẫn riêng sau vòng lặp
  if (
    chosenAudit.validCitationIds.length === 0 &&
    params.allowedEntries.length > 0 &&
    (params.chapterMode === "palace_group" || params.chapterMode === "period") &&
    !(params.isAborted?.() ?? false)
  ) {
    const criticalAddendum =
      chosenAudit.auditFlags.some((f) => f.severity === "critical") &&
      params.verifyOptions.chart
        ? buildCriticalFlagRetryAddendum(
            chosenAudit.auditFlags,
            params.verifyOptions.chart,
          )
        : "";
    const dynamicCitationAddendum = buildDynamicCitationRetryAddendum(
      params.allowedEntries,
    );
    const styleAddendum =
      styleEnabled && chosenStyleAudit && !chosenStyleAudit.passed
        ? buildStyleRetryAddendum(chosenStyleAudit, styleAuditOptions)
        : "";

    const citePromptParts = [params.basePrompt];
    if (criticalAddendum) citePromptParts.push(criticalAddendum);
    citePromptParts.push(dynamicCitationAddendum);
    if (styleAddendum) citePromptParts.push(styleAddendum);

    const nextAttemptIdx = retryCount + 1;
    params.onRetrying?.({
      attemptIndex: nextAttemptIdx,
      reason: "citations",
      retryingForCitations: true,
      retryingForFlags: false,
      retryingForStyle: false,
      message: buildRetryNoticeMessage(true, false, false),
    });

    let citeAttempt: ChapterAttemptResult<TMeta>;
    try {
      citeAttempt = await params.executeAttempt({
        prompt: citePromptParts.join(""),
        attemptIndex: nextAttemptIdx,
        reason: "citations",
      });
    } catch (err) {
      citeAttempt = {
        rawText: "",
        wasInterrupted: true,
        error: err,
      };
    }

    if (
      !citeAttempt.wasInterrupted &&
      citeAttempt.error === undefined &&
      citeAttempt.rawText.trim() &&
      !(params.isAborted?.() ?? false)
    ) {
      const citeTransformed = transform(citeAttempt.rawText);
      const citeAudit = verifyAcademicCitationsAndClaims(
        citeTransformed.bodyText,
        params.allowedEntries,
        params.verifyOptions,
      );
      const citeWordCount = countAuditWords(citeTransformed.bodyText);
      attemptWordCounts.push(citeWordCount);
      const citeStyleAudit = styleEnabled
        ? auditChapterStyle(citeTransformed.bodyText, styleAuditOptions)
        : null;

      const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical");
      const prevCritCodes = new Set(prevCrit.map((f) => f.code));
      const newCrit = citeAudit.auditFlags.filter((f) => f.severity === "critical");
      const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));

      const prevHard = countHardStyleViolations(chosenStyleAudit);
      const newHard = countHardStyleViolations(citeStyleAudit);

      const minW = params.expectedMinWords;
      const prevDeficit =
        typeof minW === "number" && chosenStyleAudit
          ? Math.max(0, minW - chosenStyleAudit.wordCount)
          : 0;
      const newDeficit =
        typeof minW === "number" && citeStyleAudit
          ? Math.max(0, minW - citeStyleAudit.wordCount)
          : 0;

      const passedRegressed = Boolean(
        chosenStyleAudit?.passed && citeStyleAudit && !citeStyleAudit.passed,
      );

      const accepted =
        citeAudit.validCitationIds.length > 0 &&
        !hasNewCritCode &&
        newCrit.length <= prevCrit.length &&
        newHard <= prevHard &&
        newDeficit <= prevDeficit &&
        !passedRegressed;

      if (accepted) {
        chosenBodyText = citeTransformed.bodyText;
        chosenMeta = citeAttempt.meta ?? chosenMeta;
        chosenAudit = citeAudit;
        chosenStyleAudit = citeStyleAudit;
        chosenNormalizedChanged = Boolean(
          citeTransformed.bodyChangedByNormalization,
        );
        replacedFromInitial = true;
        pendingAddendumToStream = "";
        retryCount += 1;
        retryReasons.push("citations");
        chosenWordCount = citeWordCount;
      }
    }
  }

  let deterministicRepairs: DeterministicRepairRecord[] = [];
  let unrepairableCases: UnrepairableCriticalCase[] = [];

  if (
    params.verifyOptions.chart &&
    chosenAudit.auditFlags.some(
      (f) => f.severity === "critical" && hasDeterministicRepairHandler(f.code),
    )
  ) {
    const repairOutcome = applyDeterministicCriticalFlagRepairs(
      chosenBodyText,
      chosenAudit.auditFlags,
      params.verifyOptions.chart,
      {
        ...params.verifyOptions,
        validCitationIdsSetUpper: new Set(
          chosenAudit.validCitationIds.map((id) => id.toUpperCase()),
        ),
      },
    );

    deterministicRepairs = repairOutcome.repairs;
    unrepairableCases = repairOutcome.unrepairableCases;

    if (
      repairOutcome.repairs.length > 0 &&
      repairOutcome.repairedText !== chosenBodyText
    ) {
      const postRepairTransformed = transform(repairOutcome.repairedText);
      chosenBodyText = postRepairTransformed.bodyText;
      chosenAudit = verifyAcademicCitationsAndClaims(
        chosenBodyText,
        params.allowedEntries,
        params.verifyOptions,
      );
      if (styleEnabled) {
        chosenStyleAudit = auditChapterStyle(chosenBodyText, styleAuditOptions);
      }
      chosenWordCount = countAuditWords(chosenBodyText);
      pendingAddendumToStream = "";
      replacedFromInitial = true;
    }
  }

  if (chosenNormalizedChanged) {
    replacedFromInitial = true;
    pendingAddendumToStream = "";
  }

  return {
    chosenBodyText,
    chosenMeta,
    chosenAudit,
    chosenStyleAudit,
    allowedEntriesCount: params.allowedEntries.length,
    initialAuditFlags,
    pendingAddendumToStream,
    replacedFromInitial,
    wasInterrupted: false,
    retryCount,
    retryReasons,
    deterministicRepairs,
    unrepairableCases,
    wordCounts: {
      initial: initialWordCount,
      chosen: chosenWordCount,
      attempts: attemptWordCounts,
    },
  };
}
