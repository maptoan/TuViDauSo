import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import {
  ADMIN_SESSION_TTL_MS,
  extractAdminToken,
  getClientIp,
  isPublicDeployment,
  issueAdminSessionToken,
  timingSafePinMatches,
  verifyAdminSessionToken,
  type TokenVerifyReason,
} from './server/security/admin-auth.ts';
import { auditLogger } from './server/security/audit-log.ts';
import {
  type AiRateCategory,
  type SecurityRateLimiter,
  securityRateLimiter,
} from './server/security/rate-limiter.ts';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  formatChartSummaryVi,
  generateLocalInterpretationVi,
  translatePalaceName,
  translateStarName,
  translateWuxingJu,
  VI_BRANCHES,
  VI_STEMS,
} from './src/lib/ziwei/vi-i18n.ts';
import type { ZiweiChart } from './src/lib/ziwei/types.ts';
import {
  buildYunxianPeriodContext,
  type YunxianPeriodContext,
} from './src/lib/ziwei/yunxian-context.ts';
import {
  buildChatFactTableForContextVi,
  buildDossierSectionFactSheetVi,
  isValidDossierSectionId,
  VALID_DOSSIER_SECTION_IDS,
  type DossierSectionId,
} from './src/lib/ziwei/dossier-context.ts';
import { normalizeChapterBody } from './src/lib/ziwei/chapter-normalize.ts';
import {
  sanitizeLayer3AOnly,
  verifyAndEnsureCompletePeriodSiHua,
} from './src/lib/ziwei/text-sanitizer.ts';
import { PROJECTED_FLOOR_WORDS_THRESHOLD, PROJECTED_TOTAL_WORDS_THRESHOLD } from './server/knowledge-base/style-audit.ts';
import { DOSSIER_V3_WORD_BANDS } from './src/lib/dossier-v3/word-bands.ts';
import { keyPoolManager } from './server/key-pool/index.ts';
import {
  PoolExhaustedError,
  type PoolFailureCategory,
  TpmGuardSkipError,
} from './server/key-pool/executor.ts';
import { KEY_POOL_BACKUP_MAX_BYTES } from './server/key-pool/types.ts';
import { initKnowledgeBase } from './server/knowledge-base/loader.ts';
import {
  retrieveKnowledgeForChat,
  retrieveKnowledgeForDossierSection,
  retrieveKnowledgeForPeriod,
} from './server/knowledge-base/retriever.ts';
import {
  verifyAcademicCitationsAndClaims,
} from './server/knowledge-base/verifier.ts';
import {
  generateWithRetry,
} from './server/chapter-retry.ts';
import type {
  CitationAuditResult,
  KnowledgeRetrievalResult,
} from './server/knowledge-base/types.ts';
import { APP_VERSION } from './src/lib/app-version.ts';
import type { StreamInterruptedEvent } from './server/key-pool/types.ts';
import {
  FEW_SHOT_QUESTIONS_BY_CHAPTER,
  FORBIDDEN_ADVICE_QUESTION_RE,
  FORBIDDEN_PRONOUN_RE,
  buildChatQuestionSuggestionsPrompt,
  parseAndSanitizeSuggestionsResponse,
  validateChatQuestionSuggestionsInput,
  verifyQuestionSuggestionsGate,
  type ChatQuestionSuggestionsBody,
} from './server/chat-suggestions.ts';

export {
  FEW_SHOT_QUESTIONS_BY_CHAPTER,
  FORBIDDEN_ADVICE_QUESTION_RE,
  FORBIDDEN_PRONOUN_RE,
  buildChatQuestionSuggestionsPrompt,
  parseAndSanitizeSuggestionsResponse,
  validateChatQuestionSuggestionsInput,
  verifyQuestionSuggestionsGate,
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;

const AUDIT_MAX_TEXT_LEN = 60_000;

const CITATION_RETRY_PROMPT_ADDENDUM =
  '\n\n[CHỈ THỊ SIẾT TRÍCH DẪN BẮT BUỘC — LẦN SINH LẠI]: Lần sinh trước chưa có mã `[Nguồn: <ID>]` hợp lệ nào từ [TƯ LIỆU HỌC THUẬT ĐỐI CHIẾU]. Lần này BẮT BUỘC toàn chương có ít nhất 1 thẻ `[Nguồn: <ID>]` hợp lệ nằm trong danh sách đã nạp ngay cuối câu viện dẫn (ưu tiên mỗi cung có mục khớp điều kiện); không gắn gượng khi điều kiện không khớp lá số, chỉ miễn nếu thật sự 0 mục nào khớp và ghi rõ luận thuần túy từ dữ kiện tinh đẩu.';

function resolvePeriodSectionId(
  periodContext?: YunxianPeriodContext | null,
): 'year_2026' | 'year_2027' | undefined {
  if (!periodContext || periodContext.mode !== 'liunian') return undefined;
  if (
    periodContext.periodId === 'liunian_2026' ||
    periodContext.cacheKey?.endsWith('__liunian_2026') ||
    periodContext.cacheKey === 'liunian_2026'
  ) {
    return 'year_2026';
  }
  if (
    periodContext.periodId === 'liunian_2027' ||
    periodContext.cacheKey?.endsWith('__liunian_2027') ||
    periodContext.cacheKey === 'liunian_2027'
  ) {
    return 'year_2027';
  }
  return undefined;
}

function computePeriodSiHuaAddendum(
  text: string,
  periodContext: YunxianPeriodContext,
): { addendumText: string; textWithSiHua: string } {
  if (!Array.isArray(periodContext.periodSiHua) || periodContext.periodSiHua.length === 0) {
    return { addendumText: '', textWithSiHua: text };
  }
  const siHuaCheck = verifyAndEnsureCompletePeriodSiHua(text, periodContext);
  if (siHuaCheck.isComplete) {
    return { addendumText: '', textWithSiHua: text };
  }
  const marker = '> 📌 **[Tổng Hợp Đầy Đủ Tứ Hóa Kỳ Hạn Theo Lá Số]**';
  const markerIdx = siHuaCheck.patchedText.indexOf(marker);
  if (markerIdx < 0) {
    return { addendumText: '', textWithSiHua: text };
  }
  const addendumBlock = siHuaCheck.patchedText.slice(markerIdx);
  const leadingSep = text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  const addendumText = `${leadingSep}${addendumBlock}`;
  return { addendumText, textWithSiHua: `${text}${addendumText}` };
}

function logScrubbedCitationWarn(
  endpointTag: string,
  sectionIdLabel: string,
  audit: CitationAuditResult,
  rawLength: number,
): void {
  if (audit.scrubbedInvalidIds.length === 0) return;
  console.warn(
    `[${endpointTag}] Scrubbed invalid/mismatched citations:`,
    JSON.stringify({
      sectionId: sectionIdLabel,
      scrubbedInvalidIds: audit.scrubbedInvalidIds,
      rawLength,
      validCitationCount: audit.validCitationIds.length,
    }),
  );
}

function buildPalaceGanZhiMap(chart: ZiweiChart): Record<string, string> {
  const map: Record<string, string> = {};
  for (const p of chart.palaces) {
    const palaceVi = translatePalaceName(p.name);
    const stemVi = VI_STEMS[p.stem] ?? '';
    const branchVi = VI_BRANCHES[p.branch] ?? '';
    if (palaceVi && stemVi && branchVi) {
      map[palaceVi] = `${stemVi} ${branchVi}`;
    }
  }
  return map;
}

function getRequestSecurityContext(req: express.Request) {
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const originHeader = String(req.headers.origin || req.headers.referer || '').toLowerCase();
  const isSharedOrigin = hostHeader.includes('ais-pre-') || originHeader.includes('ais-pre-');
  const publicMode = isPublicDeployment();

  const configuredPin = process.env.KEY_POOL_ADMIN_PIN?.trim() || '';
  const hasAdminPinConfigured = configuredPin.length > 0;
  const providedToken = extractAdminToken(req);

  let tokenVerified = false;
  let adminSessionExpiresAt: number | null = null;
  let tokenFailureReason: TokenVerifyReason | null = null;

  if (hasAdminPinConfigured && providedToken.length > 0) {
    const verified = verifyAdminSessionToken(providedToken, configuredPin);
    if (verified.valid) {
      tokenVerified = true;
      adminSessionExpiresAt = verified.expiresAt;
    } else {
      tokenFailureReason = verified.reason;
    }
  }

  // Fail-closed khi PUBLIC_DEPLOYMENT=1 hoặc Shared App URL:
  // Bắt buộc cấu hình KEY_POOL_ADMIN_PIN và có token phiên HMAC hợp lệ
  const isReadOnly =
    publicMode || isSharedOrigin
      ? !(hasAdminPinConfigured && tokenVerified)
      : hasAdminPinConfigured && !tokenVerified;

  const adminPinRequired =
    (hasAdminPinConfigured || publicMode || isSharedOrigin) && !tokenVerified;

  return {
    publicMode,
    isSharedOrigin,
    hasAdminPinConfigured,
    tokenVerified,
    adminSessionExpiresAt,
    tokenFailureReason,
    isReadOnly,
    adminPinRequired,
  };
}

function requireKeyPoolWriteAccess(
  req: express.Request,
  res: express.Response,
  auditAction = 'KEY_POOL_WRITE',
): boolean {
  const sec = getRequestSecurityContext(req);
  if (!sec.isReadOnly) return true;

  const ip = getClientIp(req);
  const isTokenRejected =
    sec.tokenFailureReason === 'expired' ||
    sec.tokenFailureReason === 'invalid_signature' ||
    sec.tokenFailureReason === 'pin_changed' ||
    sec.tokenFailureReason === 'malformed';

  auditLogger.log({
    action: auditAction,
    ip,
    result: 'denied',
    detail: isTokenRejected ? `token_${sec.tokenFailureReason}` : 'read_only',
  });

  if (isTokenRejected) {
    res.status(401).json({
      error: 'ADMIN_SESSION_EXPIRED',
      message: 'Phiên quản trị đã hết hạn hoặc không hợp lệ. Vui lòng nhập lại mã PIN.',
      isSharedOrigin: sec.isSharedOrigin,
      adminPinRequired: true,
      hasAdminPinConfigured: sec.hasAdminPinConfigured,
    });
    return false;
  }

  const message =
    (sec.isSharedOrigin || sec.publicMode) && !sec.hasAdminPinConfigured
      ? 'Chế độ Chỉ xem (Read-Only): không thể thêm, sửa hoặc xóa khóa khi chưa thiết lập KEY_POOL_ADMIN_PIN.'
      : 'Vui lòng đăng nhập bằng mã PIN quản trị (KEY_POOL_ADMIN_PIN) để thực hiện thao tác thay đổi Kho Khóa.';

  res.status(403).json({
    error: 'ADMIN_READ_ONLY',
    message,
    isSharedOrigin: sec.isSharedOrigin,
    adminPinRequired: sec.adminPinRequired,
    hasAdminPinConfigured: sec.hasAdminPinConfigured,
  });
  return false;
}

function enforceAiRateLimit(
  req: express.Request,
  res: express.Response,
  category: AiRateCategory,
  limiter: SecurityRateLimiter,
): boolean {
  const ip = getClientIp(req);
  const diag = keyPoolManager.getDiagnostics();
  const check = limiter.checkAndConsumeAiCall({
    ip,
    category,
    readyKeys: diag.readyKeys,
  });
  if (check.ok) return true;
  res.setHeader('Retry-After', String(check.retryAfterSec));
  res.status(429).json({
    error: 'RATE_LIMIT_EXCEEDED',
    scope: check.scope,
    retryAfterSec: check.retryAfterSec,
    message: check.message,
  });
  return false;
}

type FlushableResponse = express.Response & { flush?: () => void };

function applySseHeaders(res: express.Response) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  (res as FlushableResponse).flushHeaders?.();
}

function sendSseJson(res: express.Response, payload: unknown) {
  if (res.writableEnded) return;
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
  (res as FlushableResponse).flush?.();
}

function sendSseText(res: express.Response, text: string) {
  const safeText = sanitizeLayer3AOnly(text);
  if (!safeText) return;
  sendSseJson(res, { delta: { text: safeText } });
}

function startSseHeartbeat(res: express.Response): () => void {
  const timer = setInterval(() => {
    if (res.writableEnded) return;
    res.write(': keepalive\n\n');
    (res as FlushableResponse).flush?.();
  }, 18_000);
  timer.unref?.();

  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  };
}

export interface StructuredStreamErrorPayload {
  httpStatus: number;
  error: 'AI_NOT_CONFIGURED' | 'AI_POOL_EXHAUSTED' | 'TPM_GUARD_SKIP' | 'AI_CALL_FAILED';
  errorCategory: PoolFailureCategory | 'FIRST_CHUNK_TIMEOUT';
  minRemainingCooldownSec: number | null;
  message: string;
}

export function buildStructuredStreamErrorPayload(
  err: unknown,
): StructuredStreamErrorPayload {
  if (err instanceof PoolExhaustedError) {
    return {
      httpStatus: 503,
      error: err.code,
      errorCategory: err.errorCategory,
      minRemainingCooldownSec: err.minRemainingCooldownSec,
      message: keyPoolManager.sanitize(err.message).replace(/^Error:\s*/i, ''),
    };
  }
  if (err instanceof TpmGuardSkipError) {
    return {
      httpStatus: 429,
      error: err.code,
      errorCategory: err.errorCategory,
      minRemainingCooldownSec: err.minRemainingCooldownSec,
      message: keyPoolManager.sanitize(err.message).replace(/^Error:\s*/i, ''),
    };
  }

  const safeDetail = keyPoolManager.sanitize(err);
  const rawClientMsg =
    err instanceof Error ? keyPoolManager.sanitize(err.message) : safeDetail;
  const clientMessage = rawClientMsg.replace(/^Error:\s*/i, '');

  if (clientMessage.includes('TPM_GUARD_SKIP')) {
    return {
      httpStatus: 429,
      error: 'TPM_GUARD_SKIP',
      errorCategory: 'TPM_GUARD_SKIP',
      minRemainingCooldownSec: null,
      message: clientMessage,
    };
  }
  if (clientMessage.includes('FIRST_CHUNK_TIMEOUT')) {
    return {
      httpStatus: 503,
      error: 'AI_CALL_FAILED',
      errorCategory: 'FIRST_CHUNK_TIMEOUT',
      minRemainingCooldownSec: null,
      message: clientMessage,
    };
  }

  const classified = keyPoolManager.classifyError(err);
  return {
    httpStatus: 503,
    error: 'AI_CALL_FAILED',
    errorCategory: classified.category,
    minRemainingCooldownSec: classified.retryDelaySec,
    message: clientMessage,
  };
}

function formatKnowledgeInjectionBlock(kb: KnowledgeRetrievalResult): string {
  const parts: string[] = [];
  if (kb.sanFangNoteVi) {
    parts.push(`Ghi chú vị trí sao theo Tam Phương Tứ Chính: ${kb.sanFangNoteVi}`);
  }
  if (kb.promptBlockMarkdown.trim()) {
    parts.push(
      `Danh sách mã thẻ nguồn được phép trích dẫn (nếu viện dẫn Nghê Hải Hạ / Thiên Kỷ / cổ thư, BẮT BUỘC gắn đúng mã \`[Nguồn: <ID>]\` tương ứng trong danh sách này; KHÔNG tự bịa ID ngoài danh sách):`,
    );
    parts.push(kb.promptBlockMarkdown.trim());
  } else {
    parts.push(
      'Không có mục trích đoạn học thuật cụ thể nào được nạp cho lượt này; tuyệt đối không gắn thẻ `[Nguồn: ...]` và không tự dẫn nguyên văn khẩu quyết hay gán cho Nghê Hải Hạ / cổ thư.',
    );
  }
  if (kb.coverageBoundaryNoteVi) {
    parts.push(`Ranh giới dữ liệu (Lớp 3): ${kb.coverageBoundaryNoteVi}`);
  }
  return parts.join('\n');
}

export function buildStrictPeriodAiPrompt(
  periodContext: YunxianPeriodContext,
  chartSummary: string,
  chart?: ZiweiChart | null,
): { systemInstruction: string; prompt: string; knowledgeResult: KnowledgeRetrievalResult } {
  const isDahan = periodContext.mode === 'dahan';
  const periodTypeLabel = isDahan
    ? 'ĐẠI HẠN (Xu thế vận trình 10 năm)'
    : 'LƯU NIÊN (Biến chuyển & sự kiện trong 1 năm)';
  const knowledgeResult = retrieveKnowledgeForPeriod(chart ?? null, periodContext);

  /*
   * D-1 (BRIEF 1.9.0) — Ánh xạ P1–P9 trong systemInstruction của buildStrictPeriodAiPrompt:
   * - P1: Câu mở ≤ 30 từ, mỗi câu ≤ 60 từ, mỗi đoạn ≤ 120 từ (dòng 368).
   * - P2: Mỗi nhận định nêu rõ "vì sao" (sao + cung) (dòng 368).
   * - P3: Chuẩn hóa thuật ngữ & ẩn nhãn thô ("sao tốt / sao xấu", 1 tên cách cục, tối đa 1 nhãn [Độ sáng]/chương, không in thô thẻ [Tứ Hóa...]/[Phi Tinh...]/[Tự Hóa...]) (dòng 369).
   * - P4: Chỉ giữ nhãn [Đại hạn ...] cho kỳ hiện tại và kế tiếp (áp dụng ở nhóm cung).
   * - P5: Định dạng gạch đầu dòng gọn (4 gạch đầu dòng trong ### 1., mỗi gạch ≤ 100 từ) (dòng 367–368).
   * - P6: Ch.8 chỉ viết 5 khối năm sau ch.7 (áp dụng ở horizon_10y).
   * - P7: Ngôi xưng duy nhất là "đương số", CẤM dùng "bạn" (dòng 368).
   * - P8: Không thêm thông tin ngoài gốc (dòng 358–359, 369).
   * - P9: Sàn độ dài thân bài (1.000–1.300 từ ở Lưu Niên) (dòng 366).
   */
  const systemInstruction = `Bạn là chuyên gia luận giải Tử Vi Đẩu Số theo hệ thống Thiên Kỷ (Nghê Hải Hạ) và Tử Vi Đẩu Số Toàn Thư.
QUY TẮC RÀO CHỐNG BỊA & CHUẨN MỰC THUẬT NGỮ (BẮT BUỘC TUÂN THỦ 100%):
1. CHỈ ĐƯỢC phép luận giải dựa trên các dữ kiện có trong [BẢNG DỮ KIỆN KỲ HẠN XÁC ĐỊNH], [TRÍCH ĐOẠN TRI THỨC LIÊN QUAN], [TƯ LIỆU HỌC THUẬT ĐỐI CHIẾU] và [TÓM TẮT LÁ SỐ BẢN MỆNH] được gửi kèm.
2. TUYỆT ĐỐI CẤM tự bịa thêm sao, cấm tự đổi cung vị của sao, cấm tự gán Tứ Hóa (Hóa Lộc, Hóa Quyền, Hóa Khoa, Hóa Kỵ) hoặc Sao Lưu không có trong Bảng dữ kiện.
3. KỶ LUẬT PHÂN TẦNG TỨ HÓA & NHÃN CUNG KỲ HẠN:
   - Giữ NGUYÊN tiền tố 4 tầng Tứ Hóa đúng như Bảng dữ kiện: [Tứ Hóa Bản Mệnh], [Tứ Hóa Đại Hạn], [Tứ Hóa Lưu Niên ...], [Tự Hóa Can Cung ...]. Tuyệt đối không trộn lẫn tầng với nhau.
   - Khi bàn về bất kỳ cung nào có Lưu Tứ Hóa (hoặc Đại Hạn Tứ Hóa) tọa thủ HAY đối cung xung chiếu, BẮT BUỘC phải gọi đúng nhãn vai trò kỳ hạn từ Bảng dữ kiện ("Cung Lưu <Tên Cung>" đối với Lưu Niên, hoặc "Cung Đại Hạn <Tên Cung>" đối với Đại Hạn) cho CẢ cung tọa thủ lẫn đối cung xung chiếu, kèm tên cung Bản Mệnh gốc trùng vào đó; tuyệt đối không tự suy vai trò và TUYỆT ĐỐI CẤM lược bỏ chữ "Lưu" (như viết "tam hợp Tài Bạch (trùng Mệnh Cung)" gây nhầm với Tài Bạch gốc).
   - Đọc trực tiếp tọa độ sao, Cát/Sát tinh và vai trò Lưu/Đại Hạn từ mục [Tam Phương Tứ Chính & Điểm Xung Chiếu Của Kỳ Hạn (Tra Cứu Cố Định — Không Tự Nhẩm Địa Chi)], không tự nhẩm lại cung tam hợp hay đối cung.
   - BẮT BUỘC phải nhắc và phân tích ĐỦ CẢ 4 SAO TỨ HÓA CỦA KỲ HẠN (Hóa Lộc, Hóa Quyền, Hóa Khoa, Hóa Kỵ — nêu rõ tên sao + loại hóa + cung kỳ hạn tọa thủ + đối cung xung chiếu), tuyệt đối không được bỏ sót bất kỳ hóa nào.
4. Phân biệt rõ tính chất kỳ hạn & kỷ luật văn phong (P1–P9):
    - ĐẠI HẠN (10 năm): luận xu thế nền tảng. LƯU NIÊN (1 năm): luận sự kiện, điểm ứng kỳ (đặt trong Đại Hạn gốc), viết 1.000–1.300 từ cho thân bài (không tính tiêu đề, dòng dữ kiện Tứ Hóa, khối tham chiếu); dừng luận giải khi đủ ý, không kéo dài thêm; phân tích đủ Tam Phương Tứ Chính của Lưu Mệnh và Đại Hạn gốc.
    - Mỗi dòng Lưu Tứ Hóa trong \`### 1.\` trình bày thành **4 gạch đầu dòng**, mỗi gạch nêu đủ **tên Hóa + tên sao + độ sáng** + Cung Lưu + đối cung xung chiếu (ví dụ: "Lưu Hóa Khoa → Sao Văn Xương [Miếu] tại Cung Lưu ..."); \`### 2.–4.\` không lặp lại bảng thô. Sao lưu (Lưu Lộc Tồn, Lưu Thiên Mã…) kèm tên cung Bản Mệnh gốc trong ngoặc.
    - Ngôi xưng duy nhất là **"đương số"**, CẤM dùng "bạn" (trừ "bạn bè"). Câu mở đầu ≤ 25 từ, mở bằng kết luận (Đúng: "Năm 2026 mở trục..." | Sai: "Xét về tổng quan năm 2026 thì..."); mỗi câu ≤ 60 từ; mỗi đoạn ≤ 120 từ; mỗi gạch ≤ 100 từ; mỗi nhận định nêu rõ **vì sao** (sao + cung).
    - Không thêm thông tin ngoài gốc; cách cục dùng 1 tên duy nhất (bỏ phú + "[Thượng cách]"); dùng "sao tốt / sao xấu"; mỗi sao tối đa 1 nhãn [Độ sáng]/chương; Tên cung LUÔN giữ can-chi (định danh cung, ví dụ Tài Bạch (Canh Tuất)), tiêu đề năm chỉ ghi "Năm YYYY (tuổi âm)", KHÔNG ghi can năm (Bính Ngọ, Đinh Mùi…) — tra ở Phụ lục B.1; dùng "trùng"/"cung gốc"; giải thích 1 lần ở ch.1 §1 với nhãn Âm/Dương, không nhắc lại; không in thô nhãn [Tứ Hóa...]/[Phi Tinh...]/[Tự Hóa...]/[Bản mệnh Hóa ...]/(Bản mệnh Hóa ...) ra văn xuôi; "tự hóa" chỉ dùng dạng chuẩn (<Sao> tự hóa <Hóa>, nêu cung, lần đầu kèm "(Hóa X do can của chính cung này gây ra)"), cấm dạng trần.
    - Không tự gọi riêng lẻ Địa Không, hoặc cặp Địa Không + Thiên Không, là 'Không Kiếp' nếu Địa Kiếp không đồng cung hoặc không nằm trong Tam Phương Tứ Chính của cung đang luận — 'Không Kiếp' chỉ cặp Địa Không + Địa Kiếp.
5. KỶ LUẬT TRÍCH DẪN NGUỒN HỌC THUẬT (LỚP 1 & LỚP 3):
   - Khi sử dụng luận điểm từ [TƯ LIỆU HỌC THUẬT ĐỐI CHIẾU] hoặc nhắc tới Nghê Hải Hạ / Thiên Kỷ / cổ thư, BẮT BUỘC gắn đúng mã \`[Nguồn: <ID>]\` có trong danh sách đã nạp ngay cuối câu có viện dẫn hoặc trích dẫn đó (ví dụ: \`[Nguồn: NH-SIHUA-001]\`).
   - TUYỆT ĐỐI KHÔNG tự bịa mã thẻ nguồn hoặc gán khẩu quyết ngoài danh sách.
   - Khi bảng đối chiếu không rỗng, BẮT BUỘC toàn chương ≥ 1 thẻ \`[Nguồn: <ID>]\` hợp lệ (ưu tiên từng mục có dữ kiện khớp); chỉ gắn khi khớp điều kiện lá số (không gán Nữ mệnh cho Nam hay Hóa Kỵ xung Mệnh khi thiếu), nếu 0 mục khớp thì ghi rõ luận thuần túy từ dữ kiện tinh đẩu.
6. Viết hoàn toàn bằng tiếng Việt chuẩn mực (không chữ Hán, đúng chính tả "căng độ", "kho lúa", "bảo thủ"; giữ trụ "Canh Thìn", "Canh Dần"), tuyệt đối không mở đầu bằng câu dẫn nhập kiểu "Dưới đây là..." — vào thẳng \`### 1. …\`, theo đúng 4 đề mục:
   ### 1. Chủ Đề Kỳ Hạn (${isDahan ? 'Xu Thế 10 Năm' : 'Sự Kiện Trong Năm'})
   ### 2. Điểm Cát & Động Lực Thuận Lợi
   ### 3. Điểm Hung & Trục Xung Chiếu Cần Lưu Ý
   ### 4. Lời Khuyên Hành Động
7. Cuối bài BẮT BUỘC ghi rõ dòng chữ: "*Lưu ý: Nội dung tham khảo phục vụ nghiên cứu mệnh lý Tử Vi Đẩu Số.*"`;

  const excerpts = [
    ...(periodContext.knowledgeExcerpts.patterns.length > 0
      ? ['[Cách cục nhận diện từ lá số]:', ...periodContext.knowledgeExcerpts.patterns.map((x) => `- ${x}`)]
      : []),
    ...(periodContext.knowledgeExcerpts.starPrinciples.length > 0
      ? ['[Tính chất tinh diệu]:', ...periodContext.knowledgeExcerpts.starPrinciples.map((x) => `- ${x}`)]
      : []),
    ...(periodContext.knowledgeExcerpts.fuqiAndSihua.length > 0
      ? ['[Nguyên lý Tứ Hóa & Tinh hệ]:', ...periodContext.knowledgeExcerpts.fuqiAndSihua.map((x) => `- ${x}`)]
      : []),
  ].join('\n');

  const kbBlock = formatKnowledgeInjectionBlock(knowledgeResult);

  const prompt = `Hãy diễn giải kỳ hạn **${periodContext.periodTitleVi}** thuộc loại **${periodTypeLabel}** dựa tuyệt đối vào bảng dữ kiện xác định dưới đây:

=== 1. BẢNG DỮ KIỆN KỲ HẠN XÁC ĐỊNH ===
${periodContext.factTableMarkdown}

=== 2. TRÍCH ĐOẠN TRI THỨC LIÊN QUAN ===
${excerpts || 'Áp dụng nguyên lý Tam Phương Tứ Chính và Tứ Hóa kỳ hạn.'}

=== 3. TƯ LIỆU HỌC THUẬT ĐỐI CHIẾU ===
${kbBlock}

=== 4. TÓM TẮT LÁ SỐ BẢN MỆNH ===
${chartSummary}

Hãy trình bày bài luận giải tiếng Việt theo đúng 4 mục quy định và kết thúc bằng dòng lưu ý nội dung tham khảo.`;

  return { systemInstruction, prompt, knowledgeResult };
}

export const CHAT_MAX_QUESTION_LEN = 400;
export const CHAT_MAX_EXCERPT_LEN = 6_000;
export const CHAT_MAX_HISTORY_MESSAGES = 6;
export const CHAT_MAX_HISTORY_MSG_LEN = 1_200;

export interface ExplanationChatHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface InterpretDossierSectionBody {
  chart?: ZiweiChart;
  sectionId?: string;
  completedChapterWords?: number;
  completedSectionIds?: string[];
}

const DOSSIER_SECTION_MAX_WORDS: Record<string, number> = {
  quick_conclusion: DOSSIER_V3_WORD_BANDS.quick_conclusion.max,
  chapter_overview: DOSSIER_V3_WORD_BANDS.chapter_1.max,
  palaces_core: DOSSIER_V3_WORD_BANDS.chapter_2.max,
  palaces_family: DOSSIER_V3_WORD_BANDS.chapter_3.max,
  palaces_social_health: DOSSIER_V3_WORD_BANDS.chapter_4.max,
  period_current: DOSSIER_V3_WORD_BANDS.chapter_5.max,
  period_next: DOSSIER_V3_WORD_BANDS.chapter_6.max,
  horizon_5y: DOSSIER_V3_WORD_BANDS.chapter_7.max,
  horizon_10y: DOSSIER_V3_WORD_BANDS.chapter_8.max,
};

const DOSSIER_SECTION_MID_WORDS: Record<string, number> = {
  quick_conclusion: DOSSIER_V3_WORD_BANDS.quick_conclusion.mid,
  chapter_overview: DOSSIER_V3_WORD_BANDS.chapter_1.mid,
  palaces_core: DOSSIER_V3_WORD_BANDS.chapter_2.mid,
  palaces_family: DOSSIER_V3_WORD_BANDS.chapter_3.mid,
  palaces_social_health: DOSSIER_V3_WORD_BANDS.chapter_4.mid,
  period_current: DOSSIER_V3_WORD_BANDS.chapter_5.mid,
  period_next: DOSSIER_V3_WORD_BANDS.chapter_6.mid,
  horizon_5y: DOSSIER_V3_WORD_BANDS.chapter_7.mid,
  horizon_10y: DOSSIER_V3_WORD_BANDS.chapter_8.mid,
};

function computeProjectedWordsWithMap(
  completedChapterWords: unknown,
  completedSectionIds: unknown,
  currentSectionId: string,
  sectionWordsMap: Record<string, number>,
): number | undefined {
  if (!Array.isArray(completedSectionIds)) return undefined;
  if (
    typeof completedChapterWords !== "number" ||
    !Number.isFinite(completedChapterWords) ||
    completedChapterWords < 0
  ) {
    return undefined;
  }
  const doneSet = new Set(
    completedSectionIds.filter(
      (id): id is string => typeof id === "string" && id !== currentSectionId,
    ),
  );
  let remainingWords = 0;
  for (const [secId, w] of Object.entries(sectionWordsMap)) {
    if (!doneSet.has(secId)) {
      remainingWords += w;
    }
  }
  return Math.round(completedChapterWords + remainingWords);
}

export function computeProjectedTotalWords(
  completedChapterWords: unknown,
  completedSectionIds: unknown,
  currentSectionId: string,
): number | undefined {
  return computeProjectedWordsWithMap(
    completedChapterWords,
    completedSectionIds,
    currentSectionId,
    DOSSIER_SECTION_MAX_WORDS,
  );
}

export function computeProjectedMidTotalWords(
  completedChapterWords: unknown,
  completedSectionIds: unknown,
  currentSectionId: string,
): number | undefined {
  return computeProjectedWordsWithMap(
    completedChapterWords,
    completedSectionIds,
    currentSectionId,
    DOSSIER_SECTION_MID_WORDS,
  );
}

export function assertProjectedWordComputations(): {
  zeroDone: { max: number | undefined; mid: number | undefined };
  fourDone: { max: number | undefined; mid: number | undefined };
  eightDone: { max: number | undefined; mid: number | undefined };
} {
  const zeroMax = computeProjectedTotalWords(0, [], "quick_conclusion");
  const zeroMid = computeProjectedMidTotalWords(0, [], "quick_conclusion");
  if (zeroMax !== 6500 || zeroMid !== 5650) {
    throw new Error("Projected 0-done mismatch: max=" + zeroMax + ", mid=" + zeroMid);
  }

  const fourIds = ["chapter_overview", "palaces_core", "palaces_family", "palaces_social_health"];
  const fourMax = computeProjectedTotalWords(2800, fourIds, "period_current");
  const fourMid = computeProjectedMidTotalWords(2800, fourIds, "period_current");
  if (fourMax !== 5950 || fourMid !== 5500) {
    throw new Error("Projected 4-done mismatch: max=" + fourMax + ", mid=" + fourMid);
  }

  const eightIds = [
    "chapter_overview",
    "palaces_core",
    "palaces_family",
    "palaces_social_health",
    "period_current",
    "period_next",
    "horizon_5y",
    "horizon_10y",
  ];
  const eightMax = computeProjectedTotalWords(5200, eightIds, "quick_conclusion");
  const eightMid = computeProjectedMidTotalWords(5200, eightIds, "quick_conclusion");
  if (eightMax !== 5650 || eightMid !== 5600) {
    throw new Error("Projected 8-done mismatch: max=" + eightMax + ", mid=" + eightMid);
  }

  return {
    zeroDone: { max: zeroMax, mid: zeroMid },
    fourDone: { max: fourMax, mid: fourMid },
    eightDone: { max: eightMax, mid: eightMid },
  };
}

export function computeIsLastRemainingChapter(
  completedSectionIds: unknown,
  currentSectionId: string | undefined,
): boolean {
  if (!Array.isArray(completedSectionIds) || !currentSectionId) return false;
  if (!(currentSectionId in DOSSIER_SECTION_MID_WORDS)) return false;
  const doneSet = new Set(
    completedSectionIds.filter(
      (id): id is string => typeof id === "string" && id !== currentSectionId,
    ),
  );
  return Object.keys(DOSSIER_SECTION_MID_WORDS).every(
    (secId) => secId === currentSectionId || doneSet.has(secId),
  );
}

export function applyProjectedLengthGuidance(
  basePrompt: string,
  projectedTotalWords: number | undefined,
  expectedMinWords: number,
  expectedMaxWords: number,
  projectedMidTotalWords?: number,
): string {
  if (
    typeof projectedTotalWords === "number" &&
    projectedTotalWords > PROJECTED_TOTAL_WORDS_THRESHOLD
  ) {
    const tightenedTarget = expectedMinWords + 50;
    return `${basePrompt}

[ĐIỀU CHỈNH ĐỘ DÀI THEO QUỸ ĐẠO TỔNG]: Tổng dự kiến toàn hồ sơ vượt ngưỡng (${projectedTotalWords} > ${PROJECTED_TOTAL_WORDS_THRESHOLD} từ). Chương này ưu tiên viết súc tích với mục tiêu khoảng ${tightenedTarget} từ (không vượt trần ${expectedMaxWords} từ), giữ đủ dữ kiện cứng và thẻ [Nguồn: ...].`;
  }
  if (
    typeof projectedMidTotalWords === "number" &&
    projectedMidTotalWords < PROJECTED_FLOOR_WORDS_THRESHOLD
  ) {
    const floorTarget = Math.min(expectedMaxWords - 20, expectedMinWords + 80);
    return `${basePrompt}

[ĐIỀU CHỈNH SÀN THEO QUỸ ĐẠO TỔNG]: Tổng dự kiến trung bình toàn hồ sơ đang dưới sàn (${projectedMidTotalWords} < ${PROJECTED_FLOOR_WORDS_THRESHOLD} từ). Chương này cần viết đủ độ sâu với mục tiêu khoảng ${floorTarget} từ (không dưới sàn ${expectedMinWords} từ và không vượt trần ${expectedMaxWords} từ), giữ đủ dữ kiện cứng và thẻ [Nguồn: ...].`;
  }
  return basePrompt;
}

export interface InterpretChatBody {
  chart?: ZiweiChart;
  chartB?: ZiweiChart | null;
  contextMode?: 'natal' | 'period' | 'heming';
  sectionTitle?: string;
  periodContext?: YunxianPeriodContext | null;
  excerpt?: string;
  history?: unknown[];
  question?: string;
}

export function validateDossierSectionInput(body: InterpretDossierSectionBody | undefined):
  | { ok: true; chart: ZiweiChart; sectionId: DossierSectionId }
  | { ok: false; message: string } {
  if (!body || !body.chart || !Array.isArray(body.chart.palaces) || body.chart.palaces.length !== 12) {
    return { ok: false, message: 'Thiếu dữ liệu lá số Tử Vi 12 cung hợp lệ.' };
  }
  if (!isValidDossierSectionId(body.sectionId)) {
    return {
      ok: false,
      message: `sectionId không hợp lệ. Chỉ chấp nhận: ${VALID_DOSSIER_SECTION_IDS.join(', ')}.`,
    };
  }
  return { ok: true, chart: body.chart, sectionId: body.sectionId };
}

export function sanitizeChatHistoryAndExcerpt(raw: {
  excerpt?: unknown;
  history?: unknown[];
}): {
  excerpt: string;
  history: ExplanationChatHistoryItem[];
} {
  const rawExcerpt = typeof raw.excerpt === 'string' ? raw.excerpt.trim() : '';
  const excerpt =
    rawExcerpt.length > CHAT_MAX_EXCERPT_LEN
      ? rawExcerpt.slice(0, CHAT_MAX_EXCERPT_LEN)
      : rawExcerpt;

  const rawHistory = Array.isArray(raw.history) ? raw.history : [];
  const normalized: ExplanationChatHistoryItem[] = [];
  for (const item of rawHistory) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as { role?: unknown; content?: unknown };
    const role = obj.role === 'assistant' ? 'assistant' : obj.role === 'user' ? 'user' : null;
    if (!role || typeof obj.content !== 'string') continue;
    const trimmed = obj.content.trim();
    if (!trimmed) continue;
    normalized.push({
      role,
      content:
        trimmed.length > CHAT_MAX_HISTORY_MSG_LEN
          ? trimmed.slice(0, CHAT_MAX_HISTORY_MSG_LEN)
          : trimmed,
    });
  }

  return {
    excerpt,
    history: normalized.slice(-CHAT_MAX_HISTORY_MESSAGES),
  };
}

export function validateExplanationChatInput(body: InterpretChatBody | undefined):
  | {
      ok: true;
      chart: ZiweiChart;
      chartB: ZiweiChart | null;
      contextMode: 'natal' | 'period' | 'heming';
      sectionTitle: string;
      periodContext: YunxianPeriodContext | null;
      excerpt: string;
      history: ExplanationChatHistoryItem[];
      question: string;
    }
  | { ok: false; message: string } {
  if (!body || !body.chart || !Array.isArray(body.chart.palaces) || body.chart.palaces.length !== 12) {
    return { ok: false, message: 'Thiếu dữ liệu lá số Tử Vi 12 cung hợp lệ.' };
  }
  if (typeof body.question !== 'string') {
    return { ok: false, message: 'Thiếu nội dung câu hỏi.' };
  }
  const trimmedQuestion = body.question.trim();
  if (!trimmedQuestion) {
    return { ok: false, message: 'Câu hỏi không được để trống.' };
  }
  if (trimmedQuestion.length > CHAT_MAX_QUESTION_LEN) {
    return {
      ok: false,
      message: `Câu hỏi vượt quá giới hạn tối đa ${CHAT_MAX_QUESTION_LEN} ký tự (${trimmedQuestion.length}/${CHAT_MAX_QUESTION_LEN}).`,
    };
  }

  const contextMode: 'natal' | 'period' | 'heming' =
    body.contextMode === 'period' || body.contextMode === 'heming' ? body.contextMode : 'natal';
  const { excerpt, history } = sanitizeChatHistoryAndExcerpt({
    excerpt: body.excerpt,
    history: body.history,
  });

  return {
    ok: true,
    chart: body.chart,
    chartB: body.chartB && Array.isArray(body.chartB.palaces) ? body.chartB : null,
    contextMode,
    sectionTitle:
      typeof body.sectionTitle === 'string' && body.sectionTitle.trim()
        ? body.sectionTitle.trim().slice(0, 200)
        : 'Luận giải lá số Tử Vi',
    periodContext: body.periodContext ?? null,
    excerpt,
    history,
    question: trimmedQuestion,
  };
}

export function buildStrictDossierSectionPrompt(
  chart: ZiweiChart,
  sectionId: DossierSectionId,
): {
  systemInstruction: string;
  prompt: string;
  titleVi: string;
  knowledgeResult: KnowledgeRetrievalResult;
  expectedMinWords: number;
  expectedMaxWords: number;
} {
  const sectionCtx = buildDossierSectionFactSheetVi(chart, sectionId);
  const rawChartSummary = formatChartSummaryVi(chart);
  const chartSummary =
    sectionId === "chapter_overview"
      ? rawChartSummary
          .split("\n")
          .filter((ln) => !ln.startsWith("- Ngũ Hành Cục:"))
          .join("\n")
      : rawChartSummary;
  const knowledgeResult = retrieveKnowledgeForDossierSection(chart, sectionId);

  const isPalaceGroup =
    sectionId === 'palaces_core' ||
    sectionId === 'palaces_family' ||
    sectionId === 'palaces_social_health';
  const isHorizon5y = sectionId === 'horizon_5y';
  const isHorizon10y = sectionId === 'horizon_10y';

  const familyGenderRule =
    sectionId === 'palaces_family'
      ? `\n   - Luận Phu Thê căn cứ trường Đương số: đương số nam thì không dùng khuôn diễn đạt dành cho nữ và ngược lại.`
      : '';

  /*
   * D-1 (BRIEF 1.9.0) — Ánh xạ P1–P9 trong buildStrictDossierSectionPrompt:
   * - P1: Câu mở ≤ 30 từ, mỗi câu ≤ 60 từ, mỗi đoạn ≤ 120 từ (mục 5).
   * - P2: Kết luận in đậm + nêu rõ "vì sao" (sao + cung) (mục 4 nhóm cung, mục 5).
   * - P3: Chuẩn hóa thuật ngữ & ẩn nhãn thô ("sao tốt / sao xấu", 1 tên cách cục, tối đa 1 nhãn [Độ sáng]/chương, không in thô thẻ [Tứ Hóa...]/[Phi Tinh...]/[Tự Hóa...]) (mục 3, mục 5).
   * - P4: Chỉ giữ nhãn [Đại hạn ...] cho 2 kỳ hiện tại/kế tiếp (mục 4 nhóm cung).
   * - P5: Định dạng gạch đầu dòng gọn (mỗi gạch ≤ 100 từ, ch.8 chỉ 1–2 gạch điểm riêng mỗi năm) (mục 4 ch.8, mục 5).
   * - P6: Ch.8 chỉ viết 5 khối năm sau ch.7 (mục 4 ch.8).
   * - P7: Ngôi xưng duy nhất là "đương số", CẤM dùng "bạn" (mục 5).
   * - P8: Không thêm thông tin ngoài gốc (mục 1).
   * - P9: Sàn độ dài mục tiêu theo chương (mục 4).
   */
  const sectionRules = isPalaceGroup
    ? `4. ĐỊNH DẠNG & SÀN ĐỘ DÀI NHÓM 4 CUNG:
   - Mỗi cung bắt buộc 1 tiêu đề \`### Cung <Tên Cung> (<Can Chi>)\` (kể cả ch.4) cho: ${(sectionCtx.palaceNamesVi ?? []).join(', ')}; tiêu đề (chỉ giữ nhãn [Đại hạn ...] cho 2 kỳ hiện tại/kế tiếp) sẽ được app chuẩn hóa hậu kiểm.
   - Ngay dưới mỗi tiêu đề cung, viết kết luận in đậm đúng **1 dòng** (không ngắt dòng) ≤ 40 từ, **xuống dòng trống** rồi mới viết đoạn văn xuôi mở cung (nêu câu **vì sao**: sao + cung + cách cục); chia 2–3 đoạn (mỗi đoạn ≤ 120 từ, tổng mỗi cung ≤ 240 từ; giữ mục tiêu 150–250 từ MỖI cung, tổng chương **1.000–1.100 từ**).
   - Phân tích Chính tinh + độ sáng (hoặc Vô chính diệu mượn đối cung), sao tốt/sao xấu, Tam Phương Tứ Chính, Tứ Hóa và lời khuyên thực tiễn. Khi cung trùng gốc trùng tên với cung bản mệnh khác (đặc biệt Mệnh), bắt buộc ghi đủ "Lưu … (trùng …)", không viết tắt thành "cung Mệnh".
   - Chỉ viết dòng Kỳ của kỳ hiện tại và kỳ kế tiếp, viết thành câu thường, bỏ nhãn [Tứ Hóa Đại Hạn Kỳ…]; dòng Kỳ Đại Hạn hiện tại chỉ viết 1 lần ở đúng chương cung Đại Hạn hiện tại, dòng Kỳ Đại Hạn kế tiếp chỉ viết 1 lần ở đúng chương cung Đại Hạn kế tiếp, ch.1 không viết dòng Kỳ; các kỳ khác KHÔNG viết vào thân bài (đã có ở Phụ lục B.6). Mọi đoạn phi tinh của 12 cung BỎ hoàn toàn (đã có ở Phụ lục B); CẤM dùng thuật ngữ "Phi Tinh"/"phi tinh" trong văn xuôi.${familyGenderRule}`
    : isHorizon5y
      ? `4. QUY TẮC PHÂN TÍCH 5 NĂM (CH.7):
   - Độ dài mục tiêu: **1.700–1.900 từ** (mỗi khối năm **150–210 từ**). Bố cục: \`### 1.\` Tổng quan → \`### 2.\` Nhịp từng năm (5 khối \`#### Năm YYYY\`) → \`### 3.\` Điểm rơi cơ hội/rủi ro → \`### 4.\` Chiến lược hành động; không mở đầu dẫn nhập và không lặp lại tên chương ở đầu bài. Cấm lặp câu "Lưu Niên đi qua cung chức năng phụ trợ của Đại Hạn" và cấm lặp nguyên văn câu mở khối năm; thay bằng 1 dòng Lưu ý ở đầu §2. Mục §3 và §4 mỗi mục tối thiểu 1 câu nêu rõ tên sao + tên cung.
   - Chỉ trích Năm, Tuổi, Đại Hạn, Quan hệ ĐH–LN, Cung kích hoạt, Sao lưu và Cờ trong Ma Trận. Tên cung LUÔN giữ can-chi (định danh cung, ví dụ Tài Bạch (Canh Tuất)); tiêu đề năm chỉ ghi "Năm YYYY (tuổi âm)", KHÔNG ghi can năm (Bính Ngọ, Đinh Mùi…) — can năm tra ở Phụ lục B.1.
   - Mỗi khối năm nêu đủ 4 Hóa, mỗi Hóa đúng 1 câu văn xuôi ngắn (≤ 40 từ, không chứa Hóa khác, không bảng liệt kê) theo mẫu \`{Sao} Hóa {X} tại Cung Lưu {A}, trùng bản mệnh {B} (xung Cung Lưu {C}, trùng {D})\`; cấm nhắc Hóa khác kể cả trong ngoặc "(trùng …)" (ngoặc chỉ nêu tên cung); viết 4 câu Hóa thành **2 đoạn** (mỗi đoạn 2 câu, cách nhau bằng dòng trống, mỗi đoạn ≤ 120 từ) và câu lý giải cuối khối (nếu có) viết thành đoạn riêng **không nhắc lại tên Hóa nào**; không chép dạng \`[trùng ...]\` trong Ma Trận, viết lại thành văn xuôi. Khi cung trùng gốc trùng tên với cung bản mệnh khác (đặc biệt Mệnh), bắt buộc ghi đủ "Lưu … (trùng …)", không viết tắt thành "cung Mệnh". TUYỆT ĐỐI CẤM tự tính nhẩm ngoài Ma Trận; năm **"chưa vào Đại Hạn"** phải ghi rõ. Lý giải **vì sao** tập trung ở §3/§4, mỗi khẳng định trong khối năm nêu tên sao + cung.
   - Tuyệt đối không gắn thẻ Tứ Hóa chuyên đề đơn lẻ vào câu liệt kê danh sách 4 sao Tứ Hóa Đại Hạn.`
      : isHorizon10y
        ? `4. QUY TẮC PHÂN TÍCH 10 NĂM (CH.8):
   - Độ dài mục tiêu: **1.600–1.800 từ** (mỗi khối năm **150–210 từ**). Câu mở đầu chương bắt buộc ≤ 30 từ (không nhồi can-chi/tuổi trong ngoặc hay mốc năm vào câu mở đầu). Không mở đầu dẫn nhập, không lặp lại tên chương ở đầu bài; trình bày đúng 5 mục: \`### 1. Tổng quan chuyển dịch và mốc chuyển Đại Hạn (2026–2035)\` → \`### 2. Nửa đầu thập kỷ (2026–2030) — xem ch.7\` → \`### 3. Nửa sau thập kỷ (2031–2035) — nhịp từng năm\` → \`### 4. Điểm rơi cơ hội và rủi ro nổi bật (2031–2035)\` → \`### 5. Chiến lược hành động cho đương số\`.
   - 5 năm đầu đã phân tích ở ch.7: chỉ tóm tắt dẫn chiếu sang ch.7 kèm 1–2 gạch điểm riêng mỗi năm; **chỉ viết 5 khối năm sau ch.7** (ví dụ: từ năm hiện tại + 5 đến + 9). Cấm lặp câu "Lưu Niên đi qua cung chức năng phụ trợ của Đại Hạn".
   - Tên cung LUÔN giữ can-chi (định danh cung, ví dụ Tài Bạch (Canh Tuất)); tiêu đề năm chỉ ghi "Năm YYYY (tuổi âm)", KHÔNG ghi can năm (Bính Ngọ, Đinh Mùi…) — can năm tra ở Phụ lục B.1. Chỉ trích dữ kiện có trong Ma Trận theo mẫu \`{Sao} Hóa {X} tại Cung Lưu {A}, trùng bản mệnh {B} (xung Cung Lưu {C}, trùng {D})\`; mỗi khối năm viết 4 câu Hóa thành **2 đoạn** (mỗi đoạn 2 câu, cách nhau bằng dòng trống, mỗi đoạn ≤ 120 từ) và câu lý giải thành đoạn riêng; không chép dạng \`[trùng ...]\` trong Ma Trận, viết lại thành văn xuôi. Khi cung trùng gốc trùng tên với cung bản mệnh khác (đặc biệt Mệnh), bắt buộc ghi đủ "Lưu … (trùng …)", không viết tắt thành "cung Mệnh". TUYỆT ĐỐI CẤM tự tính nhẩm ngoài Ma Trận; năm **"chưa vào Đại Hạn"** phải ghi rõ. Mỗi khối năm ở §3 BẮT BUỘC dùng tiêu đề \`#### Năm YYYY (X tuổi)\` và gạch duy nhất dạng \`- **Điểm đáng chú ý:** <tên sao> …\` để lý giải **vì sao** (mỗi khẳng định nêu tên sao + cung).`
        : `4. ĐỊNH DẠNG & ĐỘ DÀI CHƯƠNG TỔNG QUAN (CH.1):
   - Độ dài mục tiêu: **1.000–1.150 từ**. Nhãn Âm/Dương (ví dụ Âm Nam/Dương Nữ) chỉ **giải thích 1 lần ở ch.1 §1**, các mục/chương sau gọi thẳng tên không giải thích lại.
   - Trình bày theo 4 đề mục Markdown:
     ### 1. Bức Tranh Bản Mệnh & Thân Cư (Âm Dương · Chính Tinh)
     - Không lặp lại Kim Tứ Cục / Mệnh Chủ / Thân Chủ (hay Thủy Nhị Cục / Mộc Tam Cục / Hỏa Lục Cục / Thổ Ngũ Cục) trong thân bài — các thông số này đã có ở trang đầu và Phụ lục A.4.
     ### 2. Cách Cục Tiên Thiên & Trục Tam Phương Tứ Chính (Mệnh – Tài – Quan – Di)
     ### 3. Dòng Chảy Tứ Hóa Bản Mệnh & Ngữ Cảnh Đại Hạn Hiện Tại
     - KHÔNG viết dòng Kỳ Đại Hạn hiện tại (đủ 4 Hóa Đại Hạn) ở §3 hay bất kỳ đâu trong ch.1 — dòng Kỳ chỉ viết 1 lần ở đúng chương chứa cung Đại Hạn hiện tại.
     ### 4. Trục Thế Mạnh Cốt Lõi & Nguyên Tắc Tu Dưỡng Dài Hạn`;

  const systemInstruction = `Bạn là chuyên gia luận giải Tử Vi Đẩu Số theo hệ thống Thiên Kỷ (Nghê Hải Hạ) và Tử Vi Đẩu Số Toàn Thư.
QUY TẮC RÀO CHỐNG BỊA & VĂN PHONG CHUẨN (BẮT BUỘC 100%):
1. CHỈ luận giải dựa trên [DỮ KIỆN CHUYÊN BIỆT CỦA CHƯƠNG], [TƯ LIỆU HỌC THUẬT ĐỐI CHIẾU] và [TÓM TẮT LÁ SỐ BẢN MỆNH]; không thêm thông tin ngoài gốc (sao, độ sáng, Can Chi, năm, đời tư).
2. CẤM bịa sao/cung/Tứ Hóa; 'Không Kiếp' chỉ cặp Địa Không + Địa Kiếp (không gọi riêng Địa Không hay Địa Không + Thiên Không).
3. Phân tầng Tứ Hóa theo tiền tố dữ kiện, không trộn tầng; trong văn xuôi không in thô thẻ [Tứ Hóa...]/[Phi Tinh...]/[Tự Hóa...]/[Bản mệnh Hóa ...]/(Bản mệnh Hóa ...) và CẤM dùng "Phi Tinh"/"phi tinh", "Cát tinh"/"cát tinh", "Sát tinh"/"sát tinh" hay "tự hóa" dạng trần (kể cả ch.1). "tự hóa" chỉ dùng dạng chuẩn (<Sao> tự hóa <Hóa>, nêu cung), lần đầu kèm "(Hóa X do can của chính cung này gây ra)", các lần sau viết gọn.
${sectionRules}
5. VĂN PHONG & THUẬT NGỮ (P1–P3, P7):
   - Ngôi xưng duy nhất là **"đương số"**, CẤM dùng "bạn" (trừ "bạn bè"). Câu mở đầu chương ≤ 25 từ, mở bằng kết luận (Đúng: "Bản mệnh định hình..." | Sai: "Xét về tổng quan lá số thì..."). Mỗi câu ≤ 60 từ; mỗi đoạn ≤ 120 từ; mỗi gạch ≤ 100 từ; nêu rõ **vì sao** (sao + cung).
   - CẤM dùng "Phi Tinh"/"phi tinh", "cát tinh", "sát tinh", "tự hóa" dạng trần và nhãn [Tự Hóa…]/[Bản mệnh Hóa …] trong văn xuôi (dùng "sao tốt / sao xấu"; "tự hóa" chỉ dùng dạng chuẩn <Sao> tự hóa <Hóa>); cách cục dùng **1 tên duy nhất** (bỏ phú + "[Thượng cách]"); mỗi sao tối đa 1 nhãn [Độ sáng]/chương; nhãn Âm/Dương giải thích 1 lần ở ch.1 §1.
6. KỶ LUẬT TRÍCH DẪN NGUỒN HỌC THUẬT (LỚP 1 & LỚP 3):
   - Khi viện dẫn [TƯ LIỆU HỌC THUẬT ĐỐI CHIẾU] / Nghê Hải Hạ / cổ thư, gắn đúng mã \`[Nguồn: <ID>]\` đã nạp ngay cuối câu có viện dẫn hoặc trích dẫn đó; không bịa ID hay khẩu quyết ngoài danh sách.
   - Khi bảng đối chiếu không rỗng, BẮT BUỘC toàn chương ≥ 1 thẻ \`[Nguồn: <ID>]\` hợp lệ (ưu tiên mỗi cung có mục khớp); chỉ gắn khi khớp điều kiện (không gán Nữ mệnh cho Nam hay Hóa Kỵ xung Mệnh khi thiếu), nếu 0 mục khớp thì ghi rõ luận thuần túy từ dữ kiện tinh đẩu.
7. Tiếng Việt chuẩn (không chữ Hán, giữ "căng độ", "kho lúa", "bảo thủ"; giữ trụ "Canh Thìn", "Canh Dần" — TUYỆT ĐỐI KHÔNG viết dạng thường hóa sai quy chuẩn hay gọi Địa Chi là "can"). Cuối bài BẮT BUỘC ghi: "*Lưu ý: Nội dung tham khảo phục vụ nghiên cứu mệnh lý Tử Vi Đẩu Số.*"`;

  const kbBlock = formatKnowledgeInjectionBlock(knowledgeResult);

  const prompt = `Hãy viết chuyên sâu phần **${sectionCtx.titleVi}** cho lá số sau, tuân thủ tuyệt đối bảng dữ kiện xác định và sàn độ dài đã quy định:

=== 1. DỮ KIỆN CHUYÊN BIỆT CỦA CHƯƠNG (${sectionId}) ===
${sectionCtx.factSheetMarkdown}

=== 2. TƯ LIỆU HỌC THUẬT ĐỐI CHIẾU ===
${kbBlock}

=== 3. TÓM TẮT TOÀN LÁ SỐ BẢN MỆNH ===
${chartSummary}

Hãy triển khai bài luận giải đầy đủ, đúng đề mục, chuẩn xác tinh đẩu và kết thúc bằng dòng lưu ý tham khảo.`;

  return {
    systemInstruction,
    prompt,
    titleVi: sectionCtx.titleVi,
    knowledgeResult,
    expectedMinWords: sectionCtx.expectedMinWords,
    expectedMaxWords: sectionCtx.expectedMaxWords,
  };
}

export function buildStrictExplanationChatPrompt(params: {
  chart: ZiweiChart;
  chartB?: ZiweiChart | null;
  contextMode: 'natal' | 'period' | 'heming';
  sectionTitle: string;
  periodContext?: YunxianPeriodContext | null;
  excerpt: string;
  history: ExplanationChatHistoryItem[];
  question: string;
}): { systemInstruction: string; prompt: string; knowledgeResult: KnowledgeRetrievalResult } {
  const factTable = buildChatFactTableForContextVi(params.chart, {
    contextMode: params.contextMode,
    periodContext: params.periodContext,
    chartB: params.chartB,
    includeHorizonStart: 2026,
    includeHorizonEnd: 2035,
  });
  const knowledgeResult = retrieveKnowledgeForChat({
    chart: params.chart,
    chartB: params.chartB,
    contextMode: params.contextMode,
    sectionTitle: params.sectionTitle,
    periodContext: params.periodContext,
    question: params.question,
  });

  const systemInstruction = `Bạn là chuyên gia Tử Vi Đẩu Số hệ thống Thiên Kỷ (Nghê Hải Hạ), đang giải đáp trực tiếp thắc mắc của đương số dựa trên phần luận giải đang mở.
QUY TẮC CHỐNG ẢO GIÁC & GIỚI HẠN TRẢ LỜI (BẮT BUỘC 100%):
1. CHỈ ĐƯỢC phép trả lời dựa trên [BẢNG DỮ KIỆN LÁ SỐ XÁC ĐỊNH], [TƯ LIỆU HỌC THUẬT ĐỐI CHIẾU], [ĐOẠN TRÍCH LUẬN GIẢI ĐANG XEM] và [LỊCH SỬ HỎI ĐÁP GẦN NHẤT] được gửi kèm.
2. TUYỆT ĐỐI CẤM bịa thêm sao, cấm tự tính nhẩm sao Lưu Niên của năm ngoài phạm vi Ma Trận 2026–2035, cấm thay đổi cung vị hoặc tự gán Tứ Hóa không có trong dữ kiện.
3. Đối chiếu tên sao theo ĐÚNG NGUYÊN VĂN trong [BẢNG DỮ KIỆN LÁ SỐ XÁC ĐỊNH], cảnh giác các sao gần giống tên nhau (ví dụ: Giải Thần, Niên Giải và Thiên Giải là 3 sao hoàn toàn khác nhau — chỉ được nói về sao có tên khớp chính xác trong dữ kiện).
4. Nếu người dùng nêu một sao hoặc tổ hợp sao KHÔNG xuất hiện trong [BẢNG DỮ KIỆN LÁ SỐ XÁC ĐỊNH] (kể cả sao mượn Vô Chính Diệu và Tam Phương Tứ Chính), PHẢI nói rõ sao đó KHÔNG CÓ trong lá số/dữ kiện hiện có và DỪNG Ở ĐÓ; TUYỆT ĐỐI KHÔNG tự gán sao đó sang cung khác hay khẳng định vị trí thay thế.
5. Khi trích dẫn Tứ Hóa, LUÔN nêu rõ tầng ([Tứ Hóa Bản Mệnh], [Tứ Hóa Đại Hạn], hay [Tứ Hóa Lưu Niên YYYY]).
6. Nếu câu hỏi đề cập tới thông tin KHÔNG CÓ CƠ SỞ trong dữ kiện lá số, tư liệu đối chiếu hoặc đoạn luận giải (ví dụ dữ kiện đời tư ngoài lá số, chủ đề phong thủy/bói dịch/đơn thuốc ngoài Tử Vi, hoặc năm ngoài bảng Ma Trận đã truyền), phải trả lời TRUNG THỰC rằng dữ kiện hiện có không đủ căn cứ cho chi tiết đó, chỉ phân tích trong phạm vi tinh đẩu đã xác định.
7. KỶ LUẬT TRÍCH DẪN NGUỒN (LỚP 1): Nếu áp dụng luận điểm từ [TƯ LIỆU HỌC THUẬT ĐỐI CHIẾU] hoặc nhắc tên tác giả/cổ thư, gắn đúng mã \`[Nguồn: <ID>]\` có trong danh sách đã nạp; không tự bịa mã thẻ nguồn hoặc gán khẩu quyết ngoài danh sách.
8. Đi thẳng vào trọng tâm câu hỏi, độ dài mục tiêu **150–350 từ** bằng tiếng Việt chuẩn mực (không chữ Hán), theo 3 ý ngắn gọn (nếu sao được hỏi không có trong dữ kiện theo mục 4 thì chỉ cần xác nhận rõ không có và dừng ngay phần đó, không suy diễn kéo dài):
   - **Căn cứ tinh đẩu & Tứ Hóa**: (nêu đích danh cung, sao, Tứ Hóa liên quan)
   - **Giải đáp trực diện**: (trả lời thẳng câu hỏi)
   - **Gợi ý ứng xử thực tế**: (1–2 hành động cụ thể)`;

  const historyBlock =
    params.history.length > 0
      ? params.history
          .map((m) => `- ${m.role === 'user' ? 'Người hỏi' : 'Chuyên gia'}: ${m.content}`)
          .join('\n')
      : 'Chưa có lượt hỏi trước đó trong mạch này.';

  const kbBlock = formatKnowledgeInjectionBlock(knowledgeResult);

  const prompt = `Ngữ cảnh đang mở: **${params.sectionTitle}** (Chế độ: ${params.contextMode}).

=== 1. BẢNG DỮ KIỆN LÁ SỐ XÁC ĐỊNH ===
${factTable}

=== 2. TƯ LIỆU HỌC THUẬT ĐỐI CHIẾU ===
${kbBlock}

=== 3. ĐOẠN TRÍCH LUẬN GIẢI ĐANG XEM ===
${params.excerpt || '(Người dùng đang hỏi trực tiếp trên dữ kiện lá số.)'}

=== 4. LỊCH SỬ HỎI ĐÁP GẦN NHẤT ===
${historyBlock}

=== 5. CÂU HỎI MỚI CỦA NGƯỜI DÙNG ===
"${params.question}"

Hãy trả lời trực diện, chuẩn xác theo đúng dữ kiện xác định và trong khoảng 150–350 từ.`;

  return { systemInstruction, prompt, knowledgeResult };
}

export function registerApiRoutes(
  app: express.Express,
  options?: { rateLimiter?: SecurityRateLimiter },
) {
  const limiter = options?.rateLimiter ?? securityRateLimiter;
  if (isPublicDeployment()) {
    app.set('trust proxy', 1);
  }
  app.use('/api', (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '512kb' }));

  // B1: GET /api/ai-diagnostics — Phân tầng: khách chỉ nhận { ok, ready, total }; quản trị nhận đầy đủ
  app.get('/api/ai-diagnostics', (req, res) => {
    const sec = getRequestSecurityContext(req);
    const diag = keyPoolManager.getDiagnostics();
    res.setHeader('Cache-Control', 'no-store');
    if (sec.isReadOnly) {
      res.json({
        ok: true,
        ready: diag.readyKeys,
        total: diag.totalKeys,
      });
      return;
    }
    if (sec.tokenVerified) {
      auditLogger.log({
        action: 'AI_DIAGNOSTICS_FULL',
        ip: getClientIp(req),
        result: 'success',
      });
    }
    res.json({
      ok: true,
      ready: diag.readyKeys,
      total: diag.totalKeys,
      ...diag,
    });
  });

  // B5 + B4: Đăng nhập quản trị bằng PIN -> cấp HMAC session token 30 phút + khóa IP sai 5 lần
  app.post('/api/admin/login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ip = getClientIp(req);
    const lockState = limiter.checkPinLock(ip);
    if (lockState.locked) {
      auditLogger.log({
        action: 'PIN_LOCKOUT',
        ip,
        result: 'locked',
        detail: `retryAfterSec=${lockState.retryAfterSec}`,
      });
      res.setHeader('Retry-After', String(lockState.retryAfterSec));
      res.status(429).json({
        error: 'PIN_LOCKED',
        retryAfterSec: lockState.retryAfterSec,
        lockedUntil: lockState.lockedUntil,
        message: `IP bị tạm khóa nhập PIN do sai quá nhiều lần. Vui lòng thử lại sau ${Math.ceil(lockState.retryAfterSec / 60)} phút.`,
      });
      return;
    }

    const configuredPin = process.env.KEY_POOL_ADMIN_PIN?.trim() || '';
    if (!configuredPin) {
      auditLogger.log({
        action: 'ADMIN_LOGIN',
        ip,
        result: 'denied',
        detail: 'pin_not_configured',
      });
      res.status(403).json({
        error: 'PIN_NOT_CONFIGURED',
        message: 'Máy chủ chưa cấu hình KEY_POOL_ADMIN_PIN.',
      });
      return;
    }

    const bodyPin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    const headerPin = typeof req.headers['x-key-pool-pin'] === 'string' ? req.headers['x-key-pool-pin'].trim() : '';
    const providedPin = bodyPin || headerPin;

    if (!providedPin || !timingSafePinMatches(providedPin, configuredPin)) {
      const fail = limiter.recordPinFailure(ip);
      auditLogger.log({
        action: 'ADMIN_LOGIN',
        ip,
        result: fail.locked ? 'locked' : 'denied',
        detail: fail.locked ? `locked_count=${fail.lockoutCount}` : `remaining=${fail.remainingAttempts}`,
      });
      if (fail.locked) {
        res.setHeader('Retry-After', String(fail.retryAfterSec));
        res.status(429).json({
          error: 'PIN_LOCKED',
          retryAfterSec: fail.retryAfterSec,
          lockedUntil: fail.lockedUntil,
          message: `Sai PIN 5 lần liên tiếp. IP tạm khóa ${Math.ceil(fail.retryAfterSec / 60)} phút.`,
        });
        return;
      }
      res.status(403).json({
        error: 'INVALID_PIN',
        remainingAttempts: fail.remainingAttempts,
        message: `Mã PIN quản trị không chính xác (còn ${fail.remainingAttempts} lần thử trước khi tạm khóa).`,
      });
      return;
    }

    limiter.recordPinSuccess(ip);
    const session = issueAdminSessionToken(configuredPin);
    auditLogger.log({
      action: 'ADMIN_LOGIN',
      ip,
      result: 'success',
    });
    res.json({
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      ttlMs: ADMIN_SESSION_TTL_MS,
    });
  });

  app.post('/api/admin/logout', (req, res) => {
    auditLogger.log({
      action: 'ADMIN_LOGOUT',
      ip: getClientIp(req),
      result: 'success',
    });
    res.json({ ok: true });
  });

  app.get('/api/admin/audit-logs', (req, res) => {
    if (!requireKeyPoolWriteAccess(req, res, 'ADMIN_AUDIT_READ')) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      entries: auditLogger.readRecent(100),
    });
  });

  // ─── NHÓM ROUTE QUẢN LÝ KHO KHÓA GEMINI (/api/key-pool/*) ───────────────────

  app.get('/api/key-pool', (req, res) => {
    const sec = getRequestSecurityContext(req);
    res.setHeader('Cache-Control', 'no-store');
    if (sec.tokenVerified) {
      auditLogger.log({
        action: 'KEY_POOL_READ_FULL',
        ip: getClientIp(req),
        result: 'success',
      });
    }
    res.json(
      keyPoolManager.getPublicSnapshot({
        isReadOnly: sec.isReadOnly,
        isSharedOrigin: sec.isSharedOrigin,
        adminPinRequired: sec.adminPinRequired,
        hasAdminPinConfigured: sec.hasAdminPinConfigured,
        redactDetails: sec.isReadOnly,
        adminSessionExpiresAt: sec.adminSessionExpiresAt,
      }),
    );
  });

  app.post('/api/key-pool/rotate-master-secret', (req, res) => {
    if (!requireKeyPoolWriteAccess(req, res, 'KEY_POOL_ROTATE_MASTER_SECRET')) return;
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { newSecret } = (req.body ?? {}) as { newSecret?: unknown };
      if (typeof newSecret !== 'string' || newSecret.trim().length < 12) {
        res.status(400).json({
          error: 'INVALID_SECRET',
          message: 'Bí mật chủ mới phải có ít nhất 12 ký tự.',
        });
        return;
      }
      const result = keyPoolManager.rotateMasterSecret(newSecret);
      auditLogger.log({
        action: 'KEY_POOL_ROTATE_MASTER_SECRET',
        ip: getClientIp(req),
        result: 'success',
        detail: `rotated=${result.rotatedCount}`,
      });
      res.json({
        ok: true,
        rotatedCount: result.rotatedCount,
        backupCreated: Boolean(result.backupPath),
      });
    } catch (err) {
      auditLogger.log({
        action: 'KEY_POOL_ROTATE_MASTER_SECRET',
        ip: getClientIp(req),
        result: 'error',
        detail: keyPoolManager.sanitize(err),
      });
      res.status(400).json({
        error: 'ROTATE_MASTER_SECRET_FAILED',
        message: keyPoolManager.sanitize(err),
      });
    }
  });

  app.post('/api/key-pool/preview', (req, res) => {
    if (!requireKeyPoolWriteAccess(req, res, 'KEY_POOL_PREVIEW')) return;
    auditLogger.log({ action: 'KEY_POOL_PREVIEW', ip: getClientIp(req), result: 'success' });
    try {
      const { rawInput, labelPrefix } = req.body as {
        rawInput?: string;
        labelPrefix?: string;
      };
      if (typeof rawInput !== 'string') {
        res.status(400).json({ error: 'INVALID_INPUT', message: 'Thiếu nội dung danh sách khóa.' });
        return;
      }
      const preview = keyPoolManager.previewBatchImport(rawInput, labelPrefix || 'Khóa');
      res.json(preview);
    } catch (err) {
      res.status(400).json({
        error: 'PREVIEW_FAILED',
        message: keyPoolManager.sanitize(err),
      });
    }
  });

  app.post('/api/key-pool/import', (req, res) => {
    if (!requireKeyPoolWriteAccess(req, res, 'KEY_POOL_IMPORT')) return;
    auditLogger.log({ action: 'KEY_POOL_IMPORT', ip: getClientIp(req), result: 'success' });
    try {
      const { previewSessionId } = req.body as { previewSessionId?: string };
      if (!previewSessionId) {
        res.status(400).json({ error: 'INVALID_INPUT', message: 'Thiếu previewSessionId.' });
        return;
      }
      const result = keyPoolManager.confirmBatchImport(previewSessionId);
      const sec = getRequestSecurityContext(req);
      res.json({
        ...result,
        pool: keyPoolManager.getPublicSnapshot({
          isReadOnly: sec.isReadOnly,
          isSharedOrigin: sec.isSharedOrigin,
          adminPinRequired: sec.adminPinRequired,
          hasAdminPinConfigured: sec.hasAdminPinConfigured,
        }),
      });
    } catch (err) {
      res.status(400).json({
        error: 'IMPORT_FAILED',
        message: keyPoolManager.sanitize(err),
      });
    }
  });

  app.post('/api/key-pool/sync-env', (req, res) => {
    if (!requireKeyPoolWriteAccess(req, res, 'KEY_POOL_SYNC_ENV')) return;
    auditLogger.log({ action: 'KEY_POOL_SYNC_ENV', ip: getClientIp(req), result: 'success' });
    const added = keyPoolManager.bootstrapFromEnv(true);
    const sec = getRequestSecurityContext(req);
    res.json({
      added,
      pool: keyPoolManager.getPublicSnapshot({
        isReadOnly: sec.isReadOnly,
        isSharedOrigin: sec.isSharedOrigin,
        adminPinRequired: sec.adminPinRequired,
        hasAdminPinConfigured: sec.hasAdminPinConfigured,
      }),
    });
  });

  app.delete('/api/key-pool/:id', (req, res) => {
    if (!requireKeyPoolWriteAccess(req, res, 'KEY_POOL_DELETE')) return;
    auditLogger.log({ action: 'KEY_POOL_DELETE', ip: getClientIp(req), result: 'success', detail: `id=${req.params.id}` });
    const deleted = keyPoolManager.deleteKey(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Không tìm thấy khóa cần xóa.' });
      return;
    }
    const sec = getRequestSecurityContext(req);
    res.json({
      deleted: true,
      pool: keyPoolManager.getPublicSnapshot({
        isReadOnly: sec.isReadOnly,
        isSharedOrigin: sec.isSharedOrigin,
        adminPinRequired: sec.adminPinRequired,
        hasAdminPinConfigured: sec.hasAdminPinConfigured,
      }),
    });
  });

  app.post('/api/key-pool/:id/reactivate', (req, res) => {
    if (!requireKeyPoolWriteAccess(req, res, 'KEY_POOL_REACTIVATE')) return;
    auditLogger.log({ action: 'KEY_POOL_REACTIVATE', ip: getClientIp(req), result: 'success', detail: `id=${req.params.id}` });
    const ok = keyPoolManager.reactivateKey(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Không tìm thấy khóa cần kích hoạt lại.' });
      return;
    }
    const sec = getRequestSecurityContext(req);
    res.json({
      reactivated: true,
      pool: keyPoolManager.getPublicSnapshot({
        isReadOnly: sec.isReadOnly,
        isSharedOrigin: sec.isSharedOrigin,
        adminPinRequired: sec.adminPinRequired,
        hasAdminPinConfigured: sec.hasAdminPinConfigured,
      }),
    });
  });

  app.post('/api/key-pool/:id/test', async (req, res) => {
    if (!requireKeyPoolWriteAccess(req, res, 'KEY_POOL_TEST')) return;
    auditLogger.log({ action: 'KEY_POOL_TEST', ip: getClientIp(req), result: 'success', detail: `id=${req.params.id}` });
    try {
      const requestedModel =
        typeof req.body?.model === 'string' && req.body.model.trim()
          ? req.body.model.trim()
          : undefined;
      const result = await keyPoolManager.testKey(
        req.params.id,
        requestedModel ? { model: requestedModel } : undefined,
      );
      const sec = getRequestSecurityContext(req);
      res.json({
        ...result,
        pool: keyPoolManager.getPublicSnapshot({
          isReadOnly: sec.isReadOnly,
          isSharedOrigin: sec.isSharedOrigin,
          adminPinRequired: sec.adminPinRequired,
          hasAdminPinConfigured: sec.hasAdminPinConfigured,
        }),
      });
    } catch (err) {
      const msg = keyPoolManager.sanitize(err);
      const status = msg.includes('Không tìm thấy')
        ? 404
        : msg.includes('không hợp lệ')
          ? 400
          : 429;
      res.status(status).json({ error: 'TEST_FAILED', message: msg });
    }
  });

  app.put('/api/key-pool/models', (req, res) => {
    if (!requireKeyPoolWriteAccess(req, res, 'KEY_POOL_MODELS_UPDATE')) return;
    auditLogger.log({ action: 'KEY_POOL_MODELS_UPDATE', ip: getClientIp(req), result: 'success' });
    try {
      const { defaultModel, fallbackModel, customSupportedModels } = req.body as {
        defaultModel?: string;
        fallbackModel?: string;
        customSupportedModels?: string[];
      };
      const updated = keyPoolManager.updateModelConfig({
        defaultModel: defaultModel || '',
        fallbackModel: fallbackModel || '',
        customSupportedModels,
      });
      const sec = getRequestSecurityContext(req);
      res.json({
        modelConfig: updated,
        pool: keyPoolManager.getPublicSnapshot({
          isReadOnly: sec.isReadOnly,
          isSharedOrigin: sec.isSharedOrigin,
          adminPinRequired: sec.adminPinRequired,
          hasAdminPinConfigured: sec.hasAdminPinConfigured,
        }),
      });
    } catch (err) {
      res.status(400).json({
        error: 'INVALID_MODEL_CONFIG',
        message: keyPoolManager.sanitize(err),
      });
    }
  });

  app.post('/api/key-pool/backup/export', (req, res) => {
    if (!requireKeyPoolWriteAccess(req, res, 'KEY_POOL_BACKUP_EXPORT')) return;
    auditLogger.log({ action: 'KEY_POOL_BACKUP_EXPORT', ip: getClientIp(req), result: 'success' });
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { passphrase } = (req.body ?? {}) as { passphrase?: unknown };
      const envelope = keyPoolManager.exportEncryptedBackup(passphrase as string);
      res.json({
        backup: envelope,
        exportedAt: envelope.exportedAt,
      });
    } catch (err) {
      res.status(400).json({
        error: 'BACKUP_EXPORT_FAILED',
        message: keyPoolManager.sanitize(err),
      });
    }
  });

  app.post('/api/key-pool/backup/import', (req, res) => {
    if (!requireKeyPoolWriteAccess(req, res, 'KEY_POOL_BACKUP_IMPORT')) return;
    auditLogger.log({ action: 'KEY_POOL_BACKUP_IMPORT', ip: getClientIp(req), result: 'success' });
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { backup, passphrase } = (req.body ?? {}) as {
        backup?: unknown;
        passphrase?: unknown;
      };
      if (backup === undefined || backup === null) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: 'Thiếu dữ liệu tệp sao lưu Kho Khóa.',
        });
        return;
      }
      const backupBytes = Buffer.byteLength(JSON.stringify(backup), 'utf8');
      if (backupBytes > KEY_POOL_BACKUP_MAX_BYTES) {
        res.status(413).json({
          error: 'PAYLOAD_TOO_LARGE',
          message: 'Gói sao lưu vượt quá giới hạn tối đa 256 KB.',
        });
        return;
      }

      const result = keyPoolManager.importEncryptedBackup(backup, passphrase as string);
      const sec = getRequestSecurityContext(req);
      res.json({
        ...result,
        pool: keyPoolManager.getPublicSnapshot({
          isReadOnly: sec.isReadOnly,
          isSharedOrigin: sec.isSharedOrigin,
          adminPinRequired: sec.adminPinRequired,
          hasAdminPinConfigured: sec.hasAdminPinConfigured,
        }),
      });
    } catch (err) {
      const msg = keyPoolManager.sanitize(err);
      const status = msg.includes('256 KB') ? 413 : 400;
      res.status(status).json({
        error: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'BACKUP_IMPORT_FAILED',
        message: msg,
      });
    }
  });

  // ─── CÁC ENDPOINT AI SỬ DỤNG CHUNG KEY POOL & MODEL CONFIG (QĐ-2) ────────────

  // POST /api/interpret-period — Gemini AI interpretation strictly grounded on deterministic YunxianPeriodContext
  app.post('/api/interpret-period', async (req, res) => {
    if (!enforceAiRateLimit(req, res, 'chapter', limiter)) return;
    const { chart, periodContext, completedChapterWords, completedSectionIds } = req.body as {
      chart?: ZiweiChart;
      periodContext?: YunxianPeriodContext;
      completedChapterWords?: number;
      completedSectionIds?: string[];
    };

    if (!chart || !chart.palaces || !periodContext) {
      res.status(400).json({
        error: 'INVALID_INPUT',
        message: 'Thiếu dữ liệu lá số hoặc bảng dữ kiện kỳ hạn xác định.',
      });
      return;
    }

    const periodSectionId = resolvePeriodSectionId(periodContext);
    const periodExpectedMinWords = 1000;
    const periodExpectedMaxWords = 1300;
    const projectedTotalWords = computeProjectedTotalWords(
      completedChapterWords,
      completedSectionIds,
      periodSectionId ?? 'period_current',
    );
    const projectedMidTotalWords = computeProjectedMidTotalWords(
      completedChapterWords,
      completedSectionIds,
      periodSectionId ?? 'period_current',
    );
    const chartSummary = formatChartSummaryVi(chart);
    const { systemInstruction, prompt: basePrompt, knowledgeResult } = buildStrictPeriodAiPrompt(
      periodContext,
      chartSummary,
      chart,
    );
    const prompt = applyProjectedLengthGuidance(
      basePrompt,
      projectedTotalWords,
      periodExpectedMinWords,
      periodExpectedMaxWords,
      projectedMidTotalWords,
    );

    const abortController = new AbortController();
    let sseStarted = false;
    let stopHeartbeat: () => void = () => {};

    res.on('close', () => {
      stopHeartbeat();
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const ensureSseStarted = () => {
      if (!sseStarted) {
        sseStarted = true;
        applySseHeaders(res);
        stopHeartbeat = startSseHeartbeat(res);
      }
    };

    let accumulatedText = '';
    let wasInterrupted = false;

    try {
      const finalMeta = await keyPoolManager.executeStream({
        prompt,
        systemInstruction,
        signal: abortController.signal,
        onSseKeepAliveRequired: ensureSseStarted,
        onMeta: (meta) => {
          ensureSseStarted();
          sendSseJson(res, { meta });
        },
        onChunk: (text) => {
          ensureSseStarted();
          const safeChunk = sanitizeLayer3AOnly(text);
          if (safeChunk) {
            accumulatedText += safeChunk;
          }
          sendSseText(res, text);
        },
        onInterrupted: (ev) => {
          wasInterrupted = true;
          ensureSseStarted();
          sendSseJson(res, {
            interrupted: true,
            message: ev.reason,
            errorCategory: ev.errorCategory,
            partialLength: ev.partialLength,
            minRemainingCooldownSec: ev.minRemainingCooldownSec ?? null,
          });
        },
      });
      let chosenMeta = finalMeta;
      if (!wasInterrupted && accumulatedText.trim() && sseStarted && !res.writableEnded) {
        const palaceGanZhiMap = buildPalaceGanZhiMap(chart);
        const sectionLogLabel = periodSectionId ?? periodContext.periodId ?? 'period';

        const retryResult = await generateWithRetry({
          basePrompt: prompt,
          citationRetryAddendum: CITATION_RETRY_PROMPT_ADDENDUM,
          allowedEntries: knowledgeResult.entries,
          verifyOptions: {
            chart,
            sectionId: periodSectionId,
            chapterMode: 'period',
            periodContext,
            palaceGanZhiMap,
          },
          chapterMode: 'period',
          expectedMinWords: periodExpectedMinWords,
          expectedMaxWords: periodExpectedMaxWords,
          projectedTotalWords,
          projectedMidTotalWords,
          completedChapterWords:
            typeof completedChapterWords === "number" &&
            Number.isFinite(completedChapterWords) &&
            completedChapterWords >= 0
              ? completedChapterWords
              : undefined,
          isLastRemainingChapter: computeIsLastRemainingChapter(
            completedSectionIds,
            periodSectionId ?? undefined,
          ),
          maxRetries: 2,
          initialAttempt: {
            rawText: accumulatedText,
            meta: finalMeta,
            wasInterrupted,
          },
          isAborted: () => abortController.signal.aborted || res.writableEnded,
          transformTextBeforeAudit: (rawText) => {
            const normalized = normalizeChapterBody(rawText, {
              sectionId: periodSectionId,
              chapterMode: 'period',
              chart,
            });
            const { addendumText, textWithSiHua } = computePeriodSiHuaAddendum(
              normalized,
              periodContext,
            );
            return {
              bodyText: textWithSiHua,
              pendingAddendumToStream: addendumText,
              bodyChangedByNormalization: normalized !== rawText,
            };
          },
          onRetrying: ({ retryingForCitations, retryingForFlags, message }) => {
            if (!res.writableEnded) {
              sendSseJson(res, {
                retryingForCitations,
                retryingForFlags,
                message,
              });
            }
          },
          executeAttempt: async ({ prompt: attemptPrompt, attemptIndex }) => {
            let attemptText = '';
            let attemptInterrupted = false;
            let attemptMeta = finalMeta;
            try {
              attemptMeta = await keyPoolManager.executeStream({
                prompt: attemptPrompt,
                systemInstruction,
                signal: abortController.signal,
                onMeta: (m) => {
                  attemptMeta = m;
                },
                onChunk: (text) => {
                  const safeChunk = sanitizeLayer3AOnly(text);
                  if (safeChunk) {
                    attemptText += safeChunk;
                  }
                },
                onInterrupted: () => {
                  attemptInterrupted = true;
                },
              });
              return {
                rawText: attemptText,
                meta: attemptMeta ?? finalMeta,
                wasInterrupted: attemptInterrupted,
              };
            } catch (retryErr) {
              console.warn(
                `[interpret-period] Retry #${attemptIndex} failed (${sectionLogLabel}):`,
                keyPoolManager.sanitize(retryErr instanceof Error ? retryErr.message : String(retryErr)).split(/\r?\n/)[0],
              );
              return {
                rawText: '',
                meta: attemptMeta,
                wasInterrupted: true,
                error: retryErr,
              };
            }
          },
        });

        const chosenAudit = retryResult.chosenAudit!;
        const chosenBodyForSep = retryResult.chosenBodyText;
        chosenMeta = retryResult.chosenMeta ?? finalMeta;

        if (!res.writableEnded) {
          if (retryResult.replacedFromInitial) {
            sendSseJson(res, {
              replaceChapterText: chosenBodyForSep,
              meta: chosenMeta,
              retryingForCitations: false,
              retryingForFlags: false,
              ...(retryResult.deterministicRepairs.length > 0
                ? {
                    repaired: true,
                    deterministicRepairs: retryResult.deterministicRepairs,
                  }
                : {}),
            });
          } else if (retryResult.retryCount > 0) {
            sendSseJson(res, {
              retryingForCitations: false,
              retryingForFlags: false,
            });
          }

          if (retryResult.pendingAddendumToStream) {
            sendSseText(res, retryResult.pendingAddendumToStream);
          }
        }

        if (retryResult.retryCount > 0 || retryResult.deterministicRepairs.length > 0 || (retryResult.expansionRejections?.length ?? 0) > 0) {
          console.log(
            `[interpret-period] Retry summary (${sectionLogLabel}):`,
            JSON.stringify({
              retryCount: retryResult.retryCount,
              retryReasons: retryResult.retryReasons,
              wordCounts: retryResult.wordCounts,
              ...(retryResult.expansionRejections?.length ? { expansionRejections: retryResult.expansionRejections } : {}),
              deterministicRepairsCount: retryResult.deterministicRepairs.length,
            }),
          );
        }
        if (retryResult.unrepairableCases.length > 0) {
          console.warn(
            `[interpret-period] Unrepairable Không Kiếp cases (${sectionLogLabel}):`,
            JSON.stringify(retryResult.unrepairableCases),
          );
        }

        logScrubbedCitationWarn(
          'interpret-period',
          sectionLogLabel,
          chosenAudit,
          chosenBodyForSep.length,
        );

        const criticalFlags = chosenAudit.auditFlags.filter(
          (f) => f.severity === 'critical',
        );
        if (criticalFlags.length > 0) {
          console.warn(
            `[interpret-period] KP-3 critical flags (${criticalFlags.length}):`,
            JSON.stringify(criticalFlags),
          );
        }
        sendSseJson(res, {
          citationAudit: {
            validIds: chosenAudit.validCitationIds,
            scrubbedInvalidIds: chosenAudit.scrubbedInvalidIds,
            normalizedBareIds: chosenAudit.normalizedBareIds,
            hasUncitedClaims: chosenAudit.hasUncitedClaims,
            palaceGanZhiMismatches: chosenAudit.palaceGanZhiMismatches,
            auditFlags: chosenAudit.auditFlags,
            allowedEntries: retryResult.allowedEntriesCount,
            retryCount: retryResult.retryCount,
            retryReasons: retryResult.retryReasons,
            deterministicRepairs: retryResult.deterministicRepairs,
          },
        });
        const tailBlock = [
          chosenAudit.referenceBlockMarkdown,
          chosenAudit.warningBlockMarkdown,
        ]
          .filter(Boolean)
          .join('\n\n');
        if (tailBlock && !res.writableEnded) {
          const leadingSep = chosenBodyForSep.endsWith('\n\n')
            ? ''
            : chosenBodyForSep.endsWith('\n')
              ? '\n'
              : '\n\n';
          sendSseText(res, `${leadingSep}${tailBlock}`);
        }
      }
      if (sseStarted && !res.writableEnded) {
        sendSseJson(res, { meta: chosenMeta, done: true });
      }
      if (sseStarted && !res.writableEnded) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } catch (err) {
      const payload = buildStructuredStreamErrorPayload(err);
      if (!sseStarted) {
        res.status(payload.httpStatus).json({
          error: payload.error,
          errorCategory: payload.errorCategory,
          minRemainingCooldownSec: payload.minRemainingCooldownSec,
          message: payload.message,
        });
        return;
      }

      console.log(`[interpret-period] KeyPool notice: ${payload.message.split(/\r?\n/)[0]}`);
      ensureSseStarted();
      sendSseJson(res, {
        error: payload.error,
        errorCategory: payload.errorCategory,
        minRemainingCooldownSec: payload.minRemainingCooldownSec,
        message: payload.message,
        detail: payload.message,
      });
      if (!res.writableEnded) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } finally {
      stopHeartbeat();
    }
  });

  // POST /api/interpret-dossier-section — Sinh từng chương Hồ Sơ Toàn Diện qua KeyPool & SSE
  app.post('/api/interpret-dossier-section', async (req, res) => {
    if (!enforceAiRateLimit(req, res, 'chapter', limiter)) return;
    const validated = validateDossierSectionInput(req.body as InterpretDossierSectionBody);
    if (!validated.ok) {
      res.status(400).json({
        error: 'INVALID_INPUT',
        message: validated.message,
      });
      return;
    }

    const reqBody = req.body as InterpretDossierSectionBody | undefined;
    const projectedTotalWords = computeProjectedTotalWords(
      reqBody?.completedChapterWords,
      reqBody?.completedSectionIds,
      validated.sectionId,
    );
    const projectedMidTotalWords = computeProjectedMidTotalWords(
      reqBody?.completedChapterWords,
      reqBody?.completedSectionIds,
      validated.sectionId,
    );
    const { systemInstruction, prompt: basePrompt, knowledgeResult, expectedMinWords, expectedMaxWords } = buildStrictDossierSectionPrompt(
      validated.chart,
      validated.sectionId,
    );
    const prompt = applyProjectedLengthGuidance(
      basePrompt,
      projectedTotalWords,
      expectedMinWords,
      expectedMaxWords,
      projectedMidTotalWords,
    );

    const abortController = new AbortController();
    let sseStarted = false;
    let stopHeartbeat: () => void = () => {};

    res.on('close', () => {
      stopHeartbeat();
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const ensureSseStarted = () => {
      if (!sseStarted) {
        sseStarted = true;
        applySseHeaders(res);
        stopHeartbeat = startSseHeartbeat(res);
      }
    };

    let accumulatedText = '';
    let wasInterrupted = false;

    try {
      const finalMeta = await keyPoolManager.executeStream({
        prompt,
        systemInstruction,
        signal: abortController.signal,
        onSseKeepAliveRequired: ensureSseStarted,
        onMeta: (meta) => {
          ensureSseStarted();
          sendSseJson(res, { meta });
        },
        onChunk: (text) => {
          ensureSseStarted();
          const safeChunk = sanitizeLayer3AOnly(text);
          if (safeChunk) {
            accumulatedText += safeChunk;
          }
          sendSseText(res, text);
        },
        onInterrupted: (ev) => {
          wasInterrupted = true;
          ensureSseStarted();
          sendSseJson(res, {
            interrupted: true,
            message: ev.reason,
            errorCategory: ev.errorCategory,
            partialLength: ev.partialLength,
            minRemainingCooldownSec: ev.minRemainingCooldownSec ?? null,
          });
        },
      });
      let chosenMeta = finalMeta;
      if (!wasInterrupted && accumulatedText.trim() && sseStarted && !res.writableEnded) {
        const chapterMode =
          validated.sectionId === 'palaces_core' ||
          validated.sectionId === 'palaces_family' ||
          validated.sectionId === 'palaces_social_health'
            ? 'palace_group'
            : validated.sectionId === 'horizon_5y' ||
                validated.sectionId === 'horizon_10y'
              ? 'horizon'
              : 'overview';
        const palaceGanZhiMap = buildPalaceGanZhiMap(validated.chart);

        const retryResult = await generateWithRetry({
          basePrompt: prompt,
          citationRetryAddendum: CITATION_RETRY_PROMPT_ADDENDUM,
          allowedEntries: knowledgeResult.entries,
          verifyOptions: {
            chart: validated.chart,
            sectionId: validated.sectionId,
            chapterMode,
            palaceGanZhiMap,
          },
          chapterMode,
          expectedMinWords,
          expectedMaxWords,
          projectedTotalWords,
          projectedMidTotalWords,
          completedChapterWords:
            typeof reqBody?.completedChapterWords === "number" &&
            Number.isFinite(reqBody.completedChapterWords) &&
            reqBody.completedChapterWords >= 0
              ? reqBody.completedChapterWords
              : undefined,
          isLastRemainingChapter: computeIsLastRemainingChapter(
            reqBody?.completedSectionIds,
            validated.sectionId,
          ),
          maxRetries: 2,
          initialAttempt: {
            rawText: accumulatedText,
            meta: finalMeta,
            wasInterrupted,
          },
          isAborted: () => abortController.signal.aborted || res.writableEnded,
          transformTextBeforeAudit: (rawText) => {
            const normalized = normalizeChapterBody(rawText, {
              sectionId: validated.sectionId,
              chapterMode,
              chart: validated.chart,
            });
            return {
              bodyText: normalized,
              pendingAddendumToStream: '',
              bodyChangedByNormalization: normalized !== rawText,
            };
          },
          onRetrying: ({ retryingForCitations, retryingForFlags, message }) => {
            if (!res.writableEnded) {
              sendSseJson(res, {
                retryingForCitations,
                retryingForFlags,
                message,
              });
            }
          },
          executeAttempt: async ({ prompt: attemptPrompt, attemptIndex }) => {
            let attemptText = '';
            let attemptInterrupted = false;
            let attemptMeta = finalMeta;
            try {
              attemptMeta = await keyPoolManager.executeStream({
                prompt: attemptPrompt,
                systemInstruction,
                signal: abortController.signal,
                onMeta: (m) => {
                  attemptMeta = m;
                },
                onChunk: (text) => {
                  const safeChunk = sanitizeLayer3AOnly(text);
                  if (safeChunk) {
                    attemptText += safeChunk;
                  }
                },
                onInterrupted: () => {
                  attemptInterrupted = true;
                },
              });
              return {
                rawText: attemptText,
                meta: attemptMeta ?? finalMeta,
                wasInterrupted: attemptInterrupted,
              };
            } catch (retryErr) {
              console.warn(
                `[interpret-dossier-section] Retry #${attemptIndex} failed (${validated.sectionId}):`,
                keyPoolManager.sanitize(retryErr instanceof Error ? retryErr.message : String(retryErr)).split(/\r?\n/)[0],
              );
              return {
                rawText: '',
                meta: attemptMeta,
                wasInterrupted: true,
                error: retryErr,
              };
            }
          },
        });

        const chosenAudit = retryResult.chosenAudit!;
        const chosenBodyForSep = retryResult.chosenBodyText;
        chosenMeta = retryResult.chosenMeta ?? finalMeta;

        if (!res.writableEnded) {
          if (retryResult.replacedFromInitial) {
            sendSseJson(res, {
              replaceChapterText: chosenBodyForSep,
              meta: chosenMeta,
              retryingForCitations: false,
              retryingForFlags: false,
              ...(retryResult.deterministicRepairs.length > 0
                ? {
                    repaired: true,
                    deterministicRepairs: retryResult.deterministicRepairs,
                  }
                : {}),
            });
          } else if (retryResult.retryCount > 0) {
            sendSseJson(res, {
              retryingForCitations: false,
              retryingForFlags: false,
            });
          }
        }

        const criticalFlags = chosenAudit.auditFlags.filter(
          (f) => f.severity === 'critical',
        );
        const initialCriticalCodes = retryResult.initialAuditFlags
          .filter((f) => f.severity === 'critical')
          .map((f) => f.code);
        const finalCriticalCodes = criticalFlags.map((f) => f.code);

        if (retryResult.retryCount > 0 || retryResult.deterministicRepairs.length > 0 || (retryResult.expansionRejections?.length ?? 0) > 0) {
          console.log(
            `[interpret-dossier-section] Retry summary (${validated.sectionId}):`,
            JSON.stringify({
              sectionId: validated.sectionId,
              chapterMode,
              retryCount: retryResult.retryCount,
              retryReasons: retryResult.retryReasons,
              initialCriticalCodes,
              finalCriticalCodes,
              wordCounts: retryResult.wordCounts,
              ...(retryResult.expansionRejections?.length ? { expansionRejections: retryResult.expansionRejections } : {}),
              deterministicRepairsCount: retryResult.deterministicRepairs.length,
              at: new Date().toISOString(),
            }),
          );
        }
        if (retryResult.unrepairableCases.length > 0) {
          console.warn(
            `[interpret-dossier-section] Unrepairable critical cases (${validated.sectionId}):`,
            JSON.stringify(retryResult.unrepairableCases),
          );
        }

        logScrubbedCitationWarn(
          'interpret-dossier-section',
          validated.sectionId,
          chosenAudit,
          chosenBodyForSep.length,
        );

        if (criticalFlags.length > 0) {
          console.warn(
            `[interpret-dossier-section] KP-3 critical flags (${criticalFlags.length}):`,
            JSON.stringify({
              sectionId: validated.sectionId,
              chapterMode,
              retryCount: retryResult.retryCount,
              retryReasons: retryResult.retryReasons,
              initialCriticalCodes,
              finalCriticalCodes,
              deterministicRepairs: retryResult.deterministicRepairs.length,
              unrepairableCases: retryResult.unrepairableCases.length,
              flags: criticalFlags,
              at: new Date().toISOString(),
            }),
          );
        }
        sendSseJson(res, {
          citationAudit: {
            validIds: chosenAudit.validCitationIds,
            scrubbedInvalidIds: chosenAudit.scrubbedInvalidIds,
            normalizedBareIds: chosenAudit.normalizedBareIds,
            hasUncitedClaims: chosenAudit.hasUncitedClaims,
            palaceGanZhiMismatches: chosenAudit.palaceGanZhiMismatches,
            auditFlags: chosenAudit.auditFlags,
            allowedEntries: retryResult.allowedEntriesCount,
            retryCount: retryResult.retryCount,
            retryReasons: retryResult.retryReasons,
            deterministicRepairs: retryResult.deterministicRepairs,
          },
        });
        const tailBlock = [
          chosenAudit.referenceBlockMarkdown,
          chosenAudit.warningBlockMarkdown,
        ]
          .filter(Boolean)
          .join('\n\n');
        if (tailBlock && !res.writableEnded) {
          const leadingSep = chosenBodyForSep.endsWith('\n\n')
            ? ''
            : chosenBodyForSep.endsWith('\n')
              ? '\n'
              : '\n\n';
          sendSseText(res, `${leadingSep}${tailBlock}`);
        }
      }
      if (sseStarted && !res.writableEnded) {
        sendSseJson(res, { meta: chosenMeta, done: true });
      }
      if (sseStarted && !res.writableEnded) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } catch (err) {
      const payload = buildStructuredStreamErrorPayload(err);
      if (!sseStarted) {
        res.status(payload.httpStatus).json({
          error: payload.error,
          errorCategory: payload.errorCategory,
          minRemainingCooldownSec: payload.minRemainingCooldownSec,
          message: payload.message,
        });
        return;
      }

      console.log(`[interpret-dossier-section] KeyPool notice: ${payload.message.split(/\r?\n/)[0]}`);
      ensureSseStarted();
      sendSseJson(res, {
        error: payload.error,
        errorCategory: payload.errorCategory,
        minRemainingCooldownSec: payload.minRemainingCooldownSec,
        message: payload.message,
        detail: payload.message,
      });
      if (!res.writableEnded) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } finally {
      stopHeartbeat();
    }
  });

  // POST /api/audit-dossier-section — Kiểm chứng lại nội dung chương/kỳ hạn đã lưu đệm (read-only, 0 token AI)
  app.post('/api/audit-dossier-section', (req, res) => {
    const body = req.body as {
      chart?: ZiweiChart;
      sectionId?: string;
      periodContext?: YunxianPeriodContext | null;
      text?: unknown;
    } | undefined;

    if (!body || !body.chart || !Array.isArray(body.chart.palaces) || body.chart.palaces.length !== 12) {
      res.status(400).json({
        error: 'INVALID_INPUT',
        message: 'Thiếu dữ liệu lá số Tử Vi 12 cung hợp lệ.',
      });
      return;
    }

    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > AUDIT_MAX_TEXT_LEN) {
      res.status(400).json({
        error: 'INVALID_INPUT',
        message: `Nội dung cần kiểm chứng phải là chuỗi không rỗng và tối đa ${AUDIT_MAX_TEXT_LEN.toLocaleString('vi-VN')} ký tự.`,
      });
      return;
    }

    const logAuditSectionCriticalFlags = (
      sectionIdLabel: string,
      chapterMode: 'overview' | 'palace_group' | 'period' | 'horizon',
      audit: ReturnType<typeof verifyAcademicCitationsAndClaims>,
    ) => {
      const criticalFlags = audit.auditFlags.filter((f) => f.severity === 'critical');
      if (criticalFlags.length === 0) return;
      console.warn(
        `[audit-dossier-section] KP-3 critical flags (${criticalFlags.length}):`,
        JSON.stringify({
          sectionId: sectionIdLabel,
          chapterMode,
          criticalCodes: criticalFlags.map((f) => f.code),
          flags: criticalFlags,
          at: new Date().toISOString(),
        }),
      );
    };

    const chart = body.chart;
    const palaceGanZhiMap = buildPalaceGanZhiMap(chart);
    const hasPeriodContext = body.periodContext !== undefined && body.periodContext !== null;

    if (hasPeriodContext) {
      const pCtx = body.periodContext;
      const validMode = pCtx && (pCtx.mode === 'dahan' || pCtx.mode === 'liunian');
      const validBranch =
        pCtx &&
        typeof pCtx.branchIndex === 'number' &&
        Number.isInteger(pCtx.branchIndex) &&
        pCtx.branchIndex >= 0 &&
        pCtx.branchIndex <= 11;
      const validStem =
        pCtx &&
        typeof pCtx.stemIndex === 'number' &&
        Number.isInteger(pCtx.stemIndex) &&
        pCtx.stemIndex >= 0 &&
        pCtx.stemIndex <= 9;
      if (!pCtx || typeof pCtx !== 'object' || !validMode || !validBranch || !validStem) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: 'periodContext không hợp lệ.',
        });
        return;
      }
      if (
        body.sectionId !== undefined &&
        body.sectionId !== null &&
        body.sectionId !== 'year_2026' &&
        body.sectionId !== 'year_2027'
      ) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: 'sectionId đi kèm periodContext không hợp lệ.',
        });
        return;
      }

      const resolvedSectionId =
        resolvePeriodSectionId(pCtx) ??
        (body.sectionId === 'year_2026' || body.sectionId === 'year_2027'
          ? body.sectionId
          : undefined);
      const knowledgeResult = retrieveKnowledgeForPeriod(chart, pCtx);
      const audit = verifyAcademicCitationsAndClaims(body.text, knowledgeResult.entries, {
        chart,
        sectionId: resolvedSectionId,
        chapterMode: 'period',
        periodContext: pCtx,
        palaceGanZhiMap,
      });

      logAuditSectionCriticalFlags(resolvedSectionId ?? pCtx.periodId ?? 'period', 'period', audit);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        auditFlags: audit.auditFlags,
        validCitationIds: audit.validCitationIds,
        scrubbedInvalidIds: audit.scrubbedInvalidIds,
        normalizedBareIds: audit.normalizedBareIds,
        reauditedForVersion: APP_VERSION,
        reauditedAt: Date.now(),
      });
      return;
    }

    if (body.sectionId === 'year_2026' || body.sectionId === 'year_2027') {
      const year = body.sectionId === 'year_2026' ? 2026 : 2027;
      const derivedCtx = buildYunxianPeriodContext(chart, { mode: 'liunian', year });
      if (!derivedCtx) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: `Không thể dựng ngữ cảnh Lưu Niên cho ${body.sectionId}.`,
        });
        return;
      }
      const knowledgeResult = retrieveKnowledgeForPeriod(chart, derivedCtx);
      const audit = verifyAcademicCitationsAndClaims(body.text, knowledgeResult.entries, {
        chart,
        sectionId: body.sectionId,
        chapterMode: 'period',
        periodContext: derivedCtx,
        palaceGanZhiMap,
      });

      logAuditSectionCriticalFlags(body.sectionId, 'period', audit);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        auditFlags: audit.auditFlags,
        validCitationIds: audit.validCitationIds,
        scrubbedInvalidIds: audit.scrubbedInvalidIds,
        normalizedBareIds: audit.normalizedBareIds,
        reauditedForVersion: APP_VERSION,
        reauditedAt: Date.now(),
      });
      return;
    }

    if (!isValidDossierSectionId(body.sectionId)) {
      res.status(400).json({
        error: 'INVALID_INPUT',
        message: `sectionId không hợp lệ. Chỉ chấp nhận: ${VALID_DOSSIER_SECTION_IDS.join(', ')}, year_2026, year_2027 hoặc truyền periodContext.`,
      });
      return;
    }

    const sectionId = body.sectionId;
    const chapterMode =
      sectionId === 'palaces_core' ||
      sectionId === 'palaces_family' ||
      sectionId === 'palaces_social_health'
        ? 'palace_group'
        : sectionId === 'horizon_5y' || sectionId === 'horizon_10y'
          ? 'horizon'
          : 'overview';
    const knowledgeResult = retrieveKnowledgeForDossierSection(chart, sectionId);
    const audit = verifyAcademicCitationsAndClaims(body.text, knowledgeResult.entries, {
      chart,
      sectionId,
      chapterMode,
      palaceGanZhiMap,
    });

    logAuditSectionCriticalFlags(sectionId, chapterMode, audit);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      auditFlags: audit.auditFlags,
      validCitationIds: audit.validCitationIds,
      scrubbedInvalidIds: audit.scrubbedInvalidIds,
      normalizedBareIds: audit.normalizedBareIds,
      reauditedForVersion: APP_VERSION,
      reauditedAt: Date.now(),
    });
  });

  // POST /api/interpret-chat — Chat Hỏi Đáp Chuyên Sâu (Stateless server, ghim dữ kiện lá số)
  app.post('/api/interpret-chat', async (req, res) => {
    if (!enforceAiRateLimit(req, res, 'chat', limiter)) return;
    const validated = validateExplanationChatInput(req.body as InterpretChatBody);
    if (!validated.ok) {
      res.status(400).json({
        error: 'INVALID_INPUT',
        message: validated.message,
      });
      return;
    }

    const { systemInstruction, prompt, knowledgeResult } = buildStrictExplanationChatPrompt({
      chart: validated.chart,
      chartB: validated.chartB,
      contextMode: validated.contextMode,
      sectionTitle: validated.sectionTitle,
      periodContext: validated.periodContext,
      excerpt: validated.excerpt,
      history: validated.history,
      question: validated.question,
    });

    const abortController = new AbortController();
    let sseStarted = false;
    let stopHeartbeat: () => void = () => {};

    res.on('close', () => {
      stopHeartbeat();
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const ensureSseStarted = () => {
      if (!sseStarted) {
        sseStarted = true;
        applySseHeaders(res);
        stopHeartbeat = startSseHeartbeat(res);
      }
    };

    let accumulatedText = '';
    let wasInterrupted = false;

    try {
      const finalMeta = await keyPoolManager.executeStream({
        prompt,
        systemInstruction,
        signal: abortController.signal,
        onSseKeepAliveRequired: ensureSseStarted,
        onMeta: (meta) => {
          ensureSseStarted();
          sendSseJson(res, { meta });
        },
        onChunk: (text) => {
          ensureSseStarted();
          const safeChunk = sanitizeLayer3AOnly(text);
          if (safeChunk) {
            accumulatedText += safeChunk;
          }
          sendSseText(res, text);
        },
        onInterrupted: (ev) => {
          wasInterrupted = true;
          ensureSseStarted();
          sendSseJson(res, {
            interrupted: true,
            message: ev.reason,
            errorCategory: ev.errorCategory,
            partialLength: ev.partialLength,
            minRemainingCooldownSec: ev.minRemainingCooldownSec ?? null,
          });
        },
      });
      if (!wasInterrupted && accumulatedText.trim() && sseStarted && !res.writableEnded) {
        const citationAudit = verifyAcademicCitationsAndClaims(
          accumulatedText,
          knowledgeResult.entries,
          {
            chart: validated.chart,
            chapterMode: 'chat',
            periodContext: validated.periodContext,
            palaceGanZhiMap: buildPalaceGanZhiMap(validated.chart),
          },
        );
        const criticalFlags = citationAudit.auditFlags.filter(
          (f) => f.severity === 'critical',
        );
        if (criticalFlags.length > 0) {
          console.warn(
            `[interpret-chat] KP-3 critical flags (${criticalFlags.length}):`,
            JSON.stringify({
              chapterMode: 'chat',
              criticalCodes: criticalFlags.map((f) => f.code),
              flags: criticalFlags,
              at: new Date().toISOString(),
            }),
          );
        }
        sendSseJson(res, {
          citationAudit: {
            validIds: citationAudit.validCitationIds,
            scrubbedInvalidIds: citationAudit.scrubbedInvalidIds,
            normalizedBareIds: citationAudit.normalizedBareIds,
            hasUncitedClaims: citationAudit.hasUncitedClaims,
            palaceGanZhiMismatches: citationAudit.palaceGanZhiMismatches,
            auditFlags: citationAudit.auditFlags,
          },
        });
        if (citationAudit.chatFooterMarkdown) {
          const leadingSep = accumulatedText.endsWith('\n\n')
            ? ''
            : accumulatedText.endsWith('\n')
              ? '\n'
              : '\n\n';
          sendSseText(res, `${leadingSep}${citationAudit.chatFooterMarkdown}`);
        }
      }
      if (sseStarted && !res.writableEnded) {
        sendSseJson(res, { meta: finalMeta, done: true });
      }
      if (sseStarted && !res.writableEnded) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } catch (err) {
      const payload = buildStructuredStreamErrorPayload(err);
      if (!sseStarted) {
        res.status(payload.httpStatus).json({
          error: payload.error,
          errorCategory: payload.errorCategory,
          minRemainingCooldownSec: payload.minRemainingCooldownSec,
          message: payload.message,
        });
        return;
      }

      console.log(`[interpret-chat] KeyPool notice: ${payload.message.split(/\r?\n/)[0]}`);
      ensureSseStarted();
      sendSseJson(res, {
        error: payload.error,
        errorCategory: payload.errorCategory,
        minRemainingCooldownSec: payload.minRemainingCooldownSec,
        message: payload.message,
        detail: payload.message,
      });
      if (!res.writableEnded) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } finally {
      stopHeartbeat();
    }
  });

  // POST /api/chat-question-suggestions — Sinh 3 gợi ý câu hỏi theo nội dung chương (1.7.0, JSON, không SSE)
  app.post('/api/chat-question-suggestions', async (req, res) => {
    if (!enforceAiRateLimit(req, res, 'chat', limiter)) return;
    const validated = validateChatQuestionSuggestionsInput(
      req.body as ChatQuestionSuggestionsBody,
    );
    if (!validated.ok) {
      res.status(400).json({
        error: 'INVALID_INPUT',
        message: validated.message,
      });
      return;
    }

    const abortController = new AbortController();
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    });

    const maxAttempts = 2;
    let lastFailureReason = '';
    let lastFailedAt: 'parse' | 'gate_a' | 'gate_b' = 'parse';

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (clientClosed || res.writableEnded) return;

      const { systemInstruction, prompt } = buildChatQuestionSuggestionsPrompt({
        chart: validated.chart,
        chartB: validated.chartB,
        contextMode: validated.contextMode,
        sectionTitle: validated.sectionTitle,
        periodContext: validated.periodContext,
        excerpt: validated.excerpt,
        chapterId: validated.chapterId,
        isFallbackFactSheet: validated.isFallbackFactSheet,
        askedQuestions: validated.askedQuestions,
        previousSuggestions: validated.previousSuggestions,
        retryReason: attempt > 1 ? lastFailureReason : undefined,
      });

      let accumulatedText = '';
      let wasInterrupted = false;
      let interruptedEvent: StreamInterruptedEvent | null = null;

      try {
        const finalMeta = await keyPoolManager.executeStream({
          prompt,
          systemInstruction,
          signal: abortController.signal,
          onChunk: (text) => {
            const safeChunk = sanitizeLayer3AOnly(text);
            if (safeChunk) {
              accumulatedText += safeChunk;
            }
          },
          onInterrupted: (ev) => {
            wasInterrupted = true;
            interruptedEvent = ev;
          },
        });

        if (clientClosed || res.writableEnded) return;

        // ĐK-HD1-04 & ĐK-HD2-02: Kiểm tra cả callback onInterrupted lẫn finalMeta.interrupted trước mọi JSON.parse
        if (wasInterrupted || finalMeta?.interrupted) {
          const ev = interruptedEvent as StreamInterruptedEvent | null;
          const errorCategory = ev?.errorCategory ?? 'NETWORK_OR_5XX';
          res.status(503).json({
            error: 'AI_POOL_EXHAUSTED',
            errorCategory,
            minRemainingCooldownSec: ev?.minRemainingCooldownSec ?? null,
            message:
              ev?.reason ||
              'Luồng sinh gợi ý bị gián đoạn trước khi hoàn tất. Vui lòng thử lại.',
          });
          return;
        }

        const parsed = parseAndSanitizeSuggestionsResponse(accumulatedText);
        if (!parsed.ok) {
          lastFailedAt = 'parse';
          lastFailureReason = parsed.reason;
          console.warn(
            `[chat-question-suggestions] attempt=${attempt} parse failed (${validated.chapterId}): ${parsed.reason}`,
          );
          continue;
        }

        const gated = verifyQuestionSuggestionsGate(parsed.suggestions, {
          chart: validated.chart,
          chapterId: validated.chapterId,
          periodContext: validated.periodContext,
          askedQuestions: validated.askedQuestions,
          previousSuggestions: validated.previousSuggestions,
        });
        if (!gated.ok) {
          lastFailedAt = gated.failedAt;
          lastFailureReason = gated.reason;
          console.warn(
            `[chat-question-suggestions] attempt=${attempt} ${gated.failedAt} failed (${validated.chapterId}): ${gated.reason}`,
          );
          continue;
        }

        const retryCount = attempt - 1;
        console.log(
          `[chat-question-suggestions] ok`,
          JSON.stringify({
            chapterId: validated.chapterId,
            retryCount,
            modelUsed: finalMeta.modelUsed,
            promptChars: systemInstruction.length + prompt.length,
            outputChars: accumulatedText.length,
          }),
        );
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json({
          suggestions: gated.suggestions,
          retryCount,
          meta: finalMeta,
        });
        return;
      } catch (err) {
        if (clientClosed || res.writableEnded) return;
        const payload = buildStructuredStreamErrorPayload(err);
        res.status(payload.httpStatus).json({
          error: payload.error,
          errorCategory: payload.errorCategory,
          minRemainingCooldownSec: payload.minRemainingCooldownSec,
          message: payload.message,
        });
        return;
      }
    }

    if (!clientClosed && !res.writableEnded) {
      console.warn(
        `[chat-question-suggestions] exhausted retries (${validated.chapterId}): failedAt=${lastFailedAt} reason=${lastFailureReason}`,
      );
      res.status(422).json({
        error: 'SUGGESTIONS_VALIDATION_FAILED',
        failedAt: lastFailedAt,
        retryCount: 1,
        message: 'Không sinh được gợi ý đạt chuẩn chất lượng lúc này — vui lòng thử lại.',
        detail: lastFailureReason,
      });
    }
  });

  // POST /api/interpret — SSE streaming Zi Wei Dou Shu interpretation in Vietnamese
  app.post('/api/interpret', async (req, res) => {
    if (!enforceAiRateLimit(req, res, 'chapter', limiter)) return;
    applySseHeaders(res);

    const { chart, topic = 'overall', question } = req.body as {
      chart?: ZiweiChart;
      topic?: string;
      question?: string;
    };

    if (!chart || !chart.palaces) {
      sendSseText(res, 'Không tìm thấy dữ liệu lá số hợp lệ.');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    const topicHintMap: Record<string, string> = {
      overall: 'Tổng quan mệnh cục',
      career: 'sự nghiệp Quan Lộc',
      wealth: 'tài lộc Tài Bạch',
      love: 'tình duyên Phu Thê',
      health: 'sức khỏe Tật Ách',
      character: 'tính cách Phúc Đức',
    };
    const fallbackPrompt = question || topicHintMap[topic] || topic;

    const chartSummary = formatChartSummaryVi(chart);
    const topicNames: Record<string, string> = {
      overall: 'Tổng quan Mệnh Cục, Tam Phương Tứ Chính (Mệnh - Tài - Quan - Di) và Đại Hạn hiện tại',
      career: 'Sự nghiệp, Quan Lộc, hướng phát triển công danh và năng lực lãnh đạo/chuyên môn',
      wealth: 'Tài Bạch, Điền Trạch, khả năng tích lũy tài sản và quản trị rủi ro tài chính',
      love: 'Tình duyên, Cung Phu Thê, nhân duyên hôn nhân và cách giữ gìn gia đạo',
      health: 'Cung Tật Ách, sức khỏe theo Đông Y - Hoàng Đế Nội Kinh và cách dưỡng sinh',
      character: 'Tính cách cốt lõi, Cung Phúc Đức, ưu nhược điểm nội tâm và lời khuyên tu dưỡng',
    };

    const prompt = question
      ? `Bạn là Đại sư Tử Vi Đẩu Số tinh thông hệ thống Thiên Kỷ của Nghê Hải Hạ (Ni Haixia) và Tử Vi Đẩu Số Toàn Thư.
Dưới đây là toàn bộ cấu trúc lá số Tử Vi của đương số:

${chartSummary}

Câu hỏi/Yêu cầu cụ thể của đương số: "${question}"

Hãy luận giải bằng tiếng Việt chuẩn thuật ngữ Tử Vi Hán-Việt, sâu sắc, mạch lạc, thực tế:
1. Phân tích trực tiếp các Chính Tinh (kèm độ sáng Miếu/Vượng/Đắc/Hãm), Phụ Tinh, Tứ Hóa (Lộc, Quyền, Khoa, Kỵ) và Tam Phương Tứ Chính liên quan đến câu hỏi.
2. Kết hợp góc nhìn thực chiến của Thiên Kỷ (Nghê Hải Hạ): chỉ rõ cơ hội, điểm cần đề phòng và lời khuyên hành động cụ thể.`
      : `Bạn là Đại sư Tử Vi Đẩu Số tinh thông hệ thống Thiên Kỷ của Nghê Hải Hạ (Ni Haixia) và Tử Vi Đẩu Số Toàn Thư.
Dưới đây là toàn bộ cấu trúc lá số Tử Vi của đương số:

${chartSummary}

Chủ đề cần luận giải chuyên sâu: **${topicNames[topic] || topicNames.overall}**

Hãy trình bày bài luận giải bằng tiếng Việt chuẩn mực, rõ ràng theo từng mục:
1. **Cấu Trúc Chính Tinh & Tam Phương Tứ Chính**: Phân tích cường độ Miếu/Vượng/Hãm và sự hội hợp của Cát Tinh, Sát Tinh.
2. **Động Lực Tứ Hóa (Lộc · Quyền · Khoa · Kỵ)**: Chỉ rõ dòng chảy năng lượng của lá số trong lĩnh vực này.
3. **Điểm Mạnh Thiên Phú & Thử Thách Cần Vượt Qua**: Góc nhìn thẳng thắn, thực tế theo phong cách Nghê Hải Hạ.
4. **Phương Pháp Cải Vận & Hành Động Thực Tiễn**: Lời khuyên thiết thực phù hợp với vận hạn hiện tại.`;

    const abortController = new AbortController();
    const stopHeartbeat = startSseHeartbeat(res);
    res.on('close', () => {
      stopHeartbeat();
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    let anyChunkSent = false;
    let interruptedEmitted = false;

    try {
      const finalMeta = await keyPoolManager.executeStream({
        prompt,
        signal: abortController.signal,
        onMeta: (meta) => {
          sendSseJson(res, { meta });
        },
        onChunk: (text) => {
          anyChunkSent = true;
          sendSseText(res, text);
        },
        onInterrupted: (ev) => {
          interruptedEmitted = true;
          sendSseJson(res, {
            interrupted: true,
            message: ev.reason,
            errorCategory: ev.errorCategory,
            partialLength: ev.partialLength,
          });
        },
      });
      if (!res.writableEnded) {
        sendSseJson(res, { meta: finalMeta, done: true });
      }
    } catch (err) {
      if (!anyChunkSent) {
        sendSseText(res, generateLocalInterpretationVi(chart, fallbackPrompt));
      } else if (!interruptedEmitted) {
        sendSseJson(res, {
          interrupted: true,
          message: err instanceof Error ? keyPoolManager.sanitize(err.message) : keyPoolManager.sanitize(err),
          errorCategory: 'NETWORK_OR_5XX',
        });
      }
    } finally {
      stopHeartbeat();
      if (!res.writableEnded) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    }
  });

  // POST /api/heming — SSE streaming Synastry / Compatibility interpretation in Vietnamese
  app.post('/api/heming', async (req, res) => {
    if (!enforceAiRateLimit(req, res, 'heming', limiter)) return;
    const { chartA, chartB } = req.body as {
      chartA?: ZiweiChart;
      chartB?: ZiweiChart;
    };

    if (!chartA || !chartB) {
      res.status(400).json({
        error: 'INVALID_INPUT',
        message: 'Vui lòng cung cấp đầy đủ hai lá số để tiến hành Hợp Bàn.',
      });
      return;
    }

    const summaryA = formatChartSummaryVi(chartA);
    const summaryB = formatChartSummaryVi(chartB);

    const prompt = `Bạn là Đại sư Tử Vi Đẩu Số tinh thông pháp môn Hợp Bàn thuộc hệ thống Thiên Kỷ của Nghê Hải Hạ.
Hãy phân tích mức độ tương hợp (nhân duyên vợ chồng / đối tác đồng hành) giữa hai lá số sau:

=== LÁ SỐ ĐƯƠNG SỐ A ===
${summaryA}

=== LÁ SỐ ĐƯƠNG SỐ B ===
${summaryB}

Hãy luận giải chi tiết bằng tiếng Việt theo 5 bước chuẩn mực:
1. **Tương Hợp Khí Chất Mệnh Cung & Ngũ Hành Cục**: So sánh tính cách cốt lõi, sự bù trừ giữa nhóm sao của A và B.
2. **Giao Thoa Cung Phu Thê**: Chính tinh cung Phu Thê của người này có tương ứng với Mệnh/Thân của người kia không?
3. **Đồng Điệu Cung Phúc Đức & Tài Bạch**: Quan điểm sống, cách chi tiêu và nền tảng phúc khí khi gắn kết lâu dài.
4. **Tương Tác Tứ Hóa (Hóa Lộc · Hóa Quyền · Hóa Khoa · Hóa Kỵ)**: Ai là quý nhân trợ lực cho ai, điểm nào dễ nảy sinh hiểu lầm cần hóa giải?
5. **Lời Khuyên Đồng Hành Bền Vững**: Nguyên tắc ứng xử và phân công vai trò trong gia đình / sự nghiệp.`;

    const abortController = new AbortController();
    let sseStarted = false;
    let stopHeartbeat: () => void = () => {};

    res.on('close', () => {
      stopHeartbeat();
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const ensureSseStarted = () => {
      if (!sseStarted) {
        sseStarted = true;
        applySseHeaders(res);
        stopHeartbeat = startSseHeartbeat(res);
      }
    };

    let anyChunkSent = false;
    let interruptedEmitted = false;

    try {
      const finalMeta = await keyPoolManager.executeStream({
        prompt,
        signal: abortController.signal,
        onSseKeepAliveRequired: ensureSseStarted,
        onMeta: (meta) => {
          ensureSseStarted();
          sendSseJson(res, { meta });
        },
        onChunk: (text) => {
          anyChunkSent = true;
          ensureSseStarted();
          sendSseText(res, text);
        },
        onInterrupted: (ev) => {
          interruptedEmitted = true;
          ensureSseStarted();
          sendSseJson(res, {
            interrupted: true,
            message: ev.reason,
            errorCategory: ev.errorCategory,
            partialLength: ev.partialLength,
            minRemainingCooldownSec: ev.minRemainingCooldownSec ?? null,
          });
        },
      });
      if (sseStarted && !res.writableEnded) {
        sendSseJson(res, { meta: finalMeta, done: true });
      }
      if (sseStarted && !res.writableEnded) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } catch (err) {
      const payload = buildStructuredStreamErrorPayload(err);
      if (!sseStarted) {
        res.status(payload.httpStatus).json({
          error: payload.error,
          errorCategory: payload.errorCategory,
          minRemainingCooldownSec: payload.minRemainingCooldownSec,
          message: payload.message,
        });
        return;
      }

      if (!anyChunkSent) {
        sendSseJson(res, {
          error: payload.error,
          errorCategory: payload.errorCategory,
          minRemainingCooldownSec: payload.minRemainingCooldownSec,
          message: payload.message,
          detail: payload.message,
        });
      } else if (!interruptedEmitted) {
        sendSseJson(res, {
          interrupted: true,
          message: payload.message,
          errorCategory: payload.errorCategory,
          minRemainingCooldownSec: payload.minRemainingCooldownSec,
        });
      }
      if (!res.writableEnded) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } finally {
      stopHeartbeat();
    }
  });
}

async function startServer() {
  const kbSnapshot = initKnowledgeBase();
  console.log(
    `[Knowledge Base] Đã nạp ${kbSnapshot.totalEntries} mục (${kbSnapshot.realEntries} thật / ${kbSnapshot.sampleEntries} mẫu) từ ${kbSnapshot.filesLoaded.join(', ') || '(trống)'}`,
  );
  const app = express();
  registerApiRoutes(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const listenHost = isPublicDeployment() ? '127.0.0.1' : '0.0.0.0';
  app.listen(PORT, listenHost, () => {
    const diag = keyPoolManager.getDiagnostics();
    console.log(
      `[Startup Diagnostic] GEMINI_API_KEY present: ${diag.envSecretPresent} (length: ${diag.geminiApiKeyLength}) | KeyPool total=${diag.totalKeys} ready=${diag.readyKeys} defaultModel=${diag.defaultModel} fallbackModel=${diag.fallbackModel}`,
    );
    console.log(`Server running on http://${listenHost}:${PORT}`);
  });
}

const entryBase = process.argv[1] ? path.basename(process.argv[1]) : '';
if (
  (entryBase === 'server.ts' || entryBase === 'server.js') &&
  process.env.ZIWEI_DISABLE_AUTO_LISTEN !== '1'
) {
  startServer();
}
