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
  ALL_PALACE_NAMES,
  CH8_STAR_SOURCE,
} from "../src/lib/ziwei/chapter-normalize.ts";
import {
  auditChapterStyle,
  buildStyleRetryAddendum,
  extractLongSentencesOver60,
  isBadOpeningSentenceText,
  locateOpeningSentenceSpan,
  replaceOpeningSentenceSpan,
  type ChapterStyleAuditResult,
} from "./knowledge-base/style-audit.ts";

export type ChapterRetryReason =
  | "citations"
  | "critical_flags"
  | "citations+critical_flags"
  | "style"
  | "citations+style"
  | "critical_flags+style"
  | "citations+critical_flags+style"
  | "opening_rewrite"
  | "long_sentence_rewrite";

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
    style.tuHoaViolations +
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

const FACT_STAR_RE = new RegExp(`(?<!\\p{L})(${CH8_STAR_SOURCE})(?!\\p{L})`, "giu");
const FACT_PALACE_ALT = [...ALL_PALACE_NAMES]
  .sort((a, b) => b.length - a.length)
  .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");
const FACT_PALACE_RE = new RegExp(`(?<!\\p{L})(${FACT_PALACE_ALT})(?!\\p{L})`, "giu");
const FACT_CAN_CHI_RE =
  /(?<!\p{L})(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)\s+(?:Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)(?!\p{L})/giu;
const FACT_NUM_RE = /\d+(?:[.,–-]\d+)*/gu;

function extractFactTokenMultiset(text: string): string[] {
  const tokens: string[] = [];
  for (const m of text.matchAll(/\[([^\]]+)\]/gu)) {
    tokens.push(`B:${m[1].replace(/\s+/g, " ").trim().toLowerCase()}`);
  }
  for (const m of text.matchAll(/\(([^()]+)\)/gu)) {
    tokens.push(`P:${m[1].replace(/\s+/g, " ").trim().toLowerCase()}`);
  }
  for (const m of text.matchAll(FACT_STAR_RE)) {
    tokens.push(`S:${m[1].replace(/\s+/g, " ").trim().toLowerCase()}`);
  }
  for (const m of text.matchAll(FACT_PALACE_RE)) {
    const p = m[1].trim().toLowerCase();
    tokens.push(`L:${p === "mệnh" ? "mệnh cung" : p}`);
  }
  for (const m of text.matchAll(FACT_CAN_CHI_RE)) {
    tokens.push(`G:${m[0].replace(/\s+/g, " ").trim().toLowerCase()}`);
  }
  for (const m of text.matchAll(FACT_NUM_RE)) {
    tokens.push(`N:${m[0]}`);
  }
  return tokens.sort();
}

function sameFactTokenMultiset(a: string, b: string): boolean {
  const ta = extractFactTokenMultiset(a);
  const tb = extractFactTokenMultiset(b);
  if (ta.length !== tb.length) return false;
  for (let i = 0; i < ta.length; i += 1) {
    if (ta[i] !== tb[i]) return false;
  }
  return true;
}

function stripRewriteFences(raw: string): string {
  return raw
    .replace(/^```[a-zA-Z]*\s*/u, "")
    .replace(/```\s*$/u, "")
    .trim();
}

function isAuditVectorNonRegressing(
  prev: ChapterStyleAuditResult,
  next: ChapterStyleAuditResult,
): boolean {
  if (countHardStyleViolations(next) > countHardStyleViolations(prev)) return false;
  if (next.r03Violations > prev.r03Violations) return false;
  if (next.r05Violations > prev.r05Violations) return false;
  if (next.kyLabelViolations.length > prev.kyLabelViolations.length) return false;
  if (next.ch7HuaViolations > prev.ch7HuaViolations) return false;
  if (next.tuHoaViolations > prev.tuHoaViolations) return false;
  if (next.longParagraphCount > prev.longParagraphCount) return false;
  if (prev.passed && !next.passed) return false;
  return true;
}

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

  // U3: Lượt viết lại câu mở chương (sau T6 và sau sửa xác định)
  const openingSpanForU3 = styleEnabled ? locateOpeningSentenceSpan(chosenBodyText) : null;
  const needsU3OpeningRewrite = Boolean(
    styleEnabled &&
      !(params.isAborted?.() ?? false) &&
      chosenStyleAudit &&
      openingSpanForU3 &&
      (chosenStyleAudit.r01Violations > 0 || isBadOpeningSentenceText(openingSpanForU3.sentence)),
  );

  if (needsU3OpeningRewrite && chosenStyleAudit && openingSpanForU3) {
    const u3Prompt = [
      `[VIẾT LẠI CÂU MỞ CHƯƠNG — ${params.verifyOptions.sectionId ?? params.chapterMode}]:`,
      `Câu mở hiện tại (${openingSpanForU3.words} từ):`,
      `"${openingSpanForU3.sentence}"`,
      "",
      "Yêu cầu bắt buộc:",
      "- Viết lại thành 1 hoặc 2 câu ngắn gọn (khuyến khích tách thành 2 câu; câu đầu <= 30 từ, mỗi câu <= 60 từ).",
      "- Mở trực tiếp bằng luận điểm/kết luận, TUYỆT ĐỐI KHÔNG mở bằng định nghĩa ('X là...', 'X được định nghĩa...').",
      "- Giữ nguyên 100% dữ kiện gốc: can-chi, năm, tuổi, tên sao, tên cung, thẻ [...], ngoặc (...), và mọi mã [Nguồn: ...]. Không thêm dữ kiện mới.",
      "- Chỉ trả về 1–2 câu đã viết lại, không giải thích thêm.",
    ].join("\n");

    const u3AttemptIdx = retryCount + 1;
    params.onRetrying?.({
      attemptIndex: u3AttemptIdx,
      reason: "opening_rewrite",
      retryingForCitations: false,
      retryingForFlags: false,
      retryingForStyle: true,
      message: "Đang viết lại câu mở đầu chương ngắn gọn hơn...",
    });

    let u3Attempt: ChapterAttemptResult<TMeta>;
    try {
      u3Attempt = await params.executeAttempt({
        prompt: u3Prompt,
        attemptIndex: u3AttemptIdx,
        reason: "opening_rewrite",
      });
    } catch (err) {
      u3Attempt = { rawText: "", wasInterrupted: true, error: err };
    }

    if (
      !u3Attempt.wasInterrupted &&
      u3Attempt.error === undefined &&
      u3Attempt.rawText.trim() &&
      !(params.isAborted?.() ?? false)
    ) {
      const rewrittenOpening = stripRewriteFences(u3Attempt.rawText);
      const rewrittenSents = rewrittenOpening.split(/(?<=[.!?…])\s+/u).filter(Boolean);
      const validSentenceShape =
        rewrittenSents.length >= 1 &&
        rewrittenSents.length <= 2 &&
        countAuditWords(rewrittenSents[0]) <= 30 &&
        rewrittenSents.every((st) => countAuditWords(st) <= 60);

      if (validSentenceShape && sameFactTokenMultiset(openingSpanForU3.sentence, rewrittenOpening)) {
        const candidateRaw = replaceOpeningSentenceSpan(chosenBodyText, rewrittenOpening);
        const u3Transformed = transform(candidateRaw);
        const u3Audit = verifyAcademicCitationsAndClaims(
          u3Transformed.bodyText,
          params.allowedEntries,
          params.verifyOptions,
        );
        const u3WordCount = countAuditWords(u3Transformed.bodyText);
        attemptWordCounts.push(u3WordCount);
        const u3StyleAudit = auditChapterStyle(u3Transformed.bodyText, styleAuditOptions);
        const postSpan = locateOpeningSentenceSpan(u3Transformed.bodyText);

        const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical");
        const prevCritCodes = new Set(prevCrit.map((f) => f.code));
        const newCrit = u3Audit.auditFlags.filter((f) => f.severity === "critical");
        const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));

        const minW = params.expectedMinWords;
        const prevDeficit =
          typeof minW === "number" ? Math.max(0, minW - chosenStyleAudit.wordCount) : 0;
        const newDeficit =
          typeof minW === "number" ? Math.max(0, minW - u3StyleAudit.wordCount) : 0;
        const wordDelta = u3WordCount - chosenWordCount;

        const prevCiteSet = new Set(chosenAudit.validCitationIds);
        const newCiteSet = new Set(u3Audit.validCitationIds);
        const citationsPreserved =
          (chosenAudit.validCitationIds.length === 0 || u3Audit.validCitationIds.length > 0) &&
          Array.from(prevCiteSet).every((id) => newCiteSet.has(id));

        const accepted =
          u3StyleAudit.r01Violations === 0 &&
          (!postSpan || !isBadOpeningSentenceText(postSpan.sentence)) &&
          u3StyleAudit.styleScore < chosenStyleAudit.styleScore &&
          isAuditVectorNonRegressing(chosenStyleAudit, u3StyleAudit) &&
          u3StyleAudit.longSentenceCount <= chosenStyleAudit.longSentenceCount &&
          newDeficit <= prevDeficit &&
          wordDelta >= -30 &&
          wordDelta <= 15 &&
          !u3StyleAudit.isTooLong &&
          citationsPreserved &&
          u3Audit.v2UncitedBlocks.length <= chosenAudit.v2UncitedBlocks.length &&
          !hasNewCritCode &&
          newCrit.length <= prevCrit.length;

        if (accepted) {
          chosenBodyText = u3Transformed.bodyText;
          chosenMeta = u3Attempt.meta ?? chosenMeta;
          chosenAudit = u3Audit;
          chosenStyleAudit = u3StyleAudit;
          chosenNormalizedChanged = Boolean(u3Transformed.bodyChangedByNormalization);
          replacedFromInitial = true;
          pendingAddendumToStream = "";
          retryCount += 1;
          retryReasons.push("opening_rewrite");
          chosenWordCount = u3WordCount;
        }
      }
    }
  }

  // U4b: Lượt viết lại câu dài > 60 từ còn sót (sau U3)
  if (
    styleEnabled &&
    !(params.isAborted?.() ?? false) &&
    chosenStyleAudit &&
    chosenStyleAudit.longSentenceCount > 0
  ) {
    const longSents = extractLongSentencesOver60(chosenBodyText);
    if (longSents.length > 0) {
      const u4bPrompt = [
        `[TÁCH CÂU DÀI > 60 TỪ — ${params.verifyOptions.sectionId ?? params.chapterMode}]:`,
        "Các câu sau đang vượt 60 từ. Hãy viết lại MỖI câu thành 2–3 câu rõ ràng, mỗi câu <= 60 từ.",
        "- Giữ nguyên 100% dữ kiện: can-chi, năm, tuổi, tên sao, tên cung, thẻ [...], ngoặc (...), và mọi mã [Nguồn: ...].",
        "- Trả về đúng thứ tự theo định dạng [1] ..., [2] ...:",
        "",
        ...longSents.map((item, idx) => `[${idx + 1}] ${item.sentence}`),
      ].join("\n");

      const u4bAttemptIdx = retryCount + 1;
      params.onRetrying?.({
        attemptIndex: u4bAttemptIdx,
        reason: "long_sentence_rewrite",
        retryingForCitations: false,
        retryingForFlags: false,
        retryingForStyle: true,
        message: "Đang tách các câu dài vượt 60 từ...",
      });

      let u4bAttempt: ChapterAttemptResult<TMeta>;
      try {
        u4bAttempt = await params.executeAttempt({
          prompt: u4bPrompt,
          attemptIndex: u4bAttemptIdx,
          reason: "long_sentence_rewrite",
        });
      } catch (err) {
        u4bAttempt = { rawText: "", wasInterrupted: true, error: err };
      }

      if (
        !u4bAttempt.wasInterrupted &&
        u4bAttempt.error === undefined &&
        u4bAttempt.rawText.trim() &&
        !(params.isAborted?.() ?? false)
      ) {
        const cleanedU4b = stripRewriteFences(u4bAttempt.rawText);
        const replacements = new Map<number, string>();
        const blockRe = /\[(\d+)\]\s*([\s\S]*?)(?=\n\[\d+\]|$)/g;
        let bm: RegExpExecArray | null;
        while ((bm = blockRe.exec(cleanedU4b)) !== null) {
          replacements.set(Number(bm[1]) - 1, bm[2].trim());
        }
        if (replacements.size === 0 && longSents.length === 1) {
          replacements.set(0, cleanedU4b);
        }

        let candidateRaw = chosenBodyText;
        let appliedAny = false;
        let tokensValid = true;
        for (let i = 0; i < longSents.length; i += 1) {
          const rep = replacements.get(i);
          if (!rep) continue;
          if (!sameFactTokenMultiset(longSents[i].sentence, rep)) {
            tokensValid = false;
            break;
          }
          if (candidateRaw.includes(longSents[i].sentence)) {
            candidateRaw = candidateRaw.replace(longSents[i].sentence, rep);
            appliedAny = true;
          }
        }

        if (tokensValid && appliedAny) {
          const u4bTransformed = transform(candidateRaw);
          const u4bAudit = verifyAcademicCitationsAndClaims(
            u4bTransformed.bodyText,
            params.allowedEntries,
            params.verifyOptions,
          );
          const u4bWordCount = countAuditWords(u4bTransformed.bodyText);
          attemptWordCounts.push(u4bWordCount);
          const u4bStyleAudit = auditChapterStyle(u4bTransformed.bodyText, styleAuditOptions);

          const prevCrit = chosenAudit.auditFlags.filter((f) => f.severity === "critical");
          const prevCritCodes = new Set(prevCrit.map((f) => f.code));
          const newCrit = u4bAudit.auditFlags.filter((f) => f.severity === "critical");
          const hasNewCritCode = newCrit.some((f) => !prevCritCodes.has(f.code));

          const minW = params.expectedMinWords;
          const prevDeficit =
            typeof minW === "number" ? Math.max(0, minW - chosenStyleAudit.wordCount) : 0;
          const newDeficit =
            typeof minW === "number" ? Math.max(0, minW - u4bStyleAudit.wordCount) : 0;
          const wordDelta = u4bWordCount - chosenWordCount;

          const prevCiteSet = new Set(chosenAudit.validCitationIds);
          const newCiteSet = new Set(u4bAudit.validCitationIds);
          const citationsPreserved =
            (chosenAudit.validCitationIds.length === 0 || u4bAudit.validCitationIds.length > 0) &&
            Array.from(prevCiteSet).every((id) => newCiteSet.has(id));

          const accepted =
            u4bStyleAudit.longSentenceCount < chosenStyleAudit.longSentenceCount &&
            isAuditVectorNonRegressing(chosenStyleAudit, u4bStyleAudit) &&
            u4bStyleAudit.r01Violations <= chosenStyleAudit.r01Violations &&
            u4bStyleAudit.ch7R04Count >= chosenStyleAudit.ch7R04Count &&
            newDeficit <= prevDeficit &&
            wordDelta >= -30 &&
            wordDelta <= 15 &&
            !u4bStyleAudit.isTooLong &&
            citationsPreserved &&
            u4bAudit.v2UncitedBlocks.length <= chosenAudit.v2UncitedBlocks.length &&
            !hasNewCritCode &&
            newCrit.length <= prevCrit.length;

          if (accepted) {
            chosenBodyText = u4bTransformed.bodyText;
            chosenMeta = u4bAttempt.meta ?? chosenMeta;
            chosenAudit = u4bAudit;
            chosenStyleAudit = u4bStyleAudit;
            chosenNormalizedChanged = Boolean(u4bTransformed.bodyChangedByNormalization);
            replacedFromInitial = true;
            pendingAddendumToStream = "";
            retryCount += 1;
            retryReasons.push("long_sentence_rewrite");
            chosenWordCount = u4bWordCount;
          }
        }
      }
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
