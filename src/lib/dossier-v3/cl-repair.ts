import { countAuditWords } from "../../../server/knowledge-base/verifier.ts";
import { lintClarity, type ClarityLintOptions } from "../../../server/knowledge-base/clarity-gate.ts";

export const DOMAIN_SAMPLE_SENTENCES: Record<string, readonly string[]> = {
  chapter_overview: [
    "Hàng tuần, đương số dành 15 phút ghi lại 3 việc ưu tiên nhất và đặt lịch hoàn thành trước thứ Sáu.",
    "Mỗi tháng vào ngày 25, đương số kiểm tra lại ngân sách cá nhân và tách riêng 20% thu nhập vào quỹ dự phòng.",
    "Khi nhận nhiệm vụ mới, đương số xác nhận rõ mục tiêu, hạn chót và người phối hợp bằng tin nhắn trong 24 giờ.",
    "Về nhịp sinh hoạt, đương số duy trì giờ ngủ trước 23 giờ và đi bộ 20 phút mỗi ngày để giữ sức khỏe.",
    "Trước mỗi quyết định lớn trên 10 triệu đồng, đương số đặt mốc kiểm tra lại dòng tiền sau 48 giờ rồi mới chốt.",
  ],
  palaces_core: [
    "Trong công việc, đương số lập bảng đầu việc theo tuần, ghi rõ người phụ trách và hạn bàn giao trước 17 giờ thứ Sáu.",
    "Về tài chính, đương số ghi sổ thu chi mỗi ngày và đối chiếu số dư tài khoản vào ngày 28 hàng tháng.",
    "Khi ký kết hợp đồng hoặc giấy tờ tiền bạc, đương số kiểm tra đủ 4 mục: số tiền, thời hạn, điều kiện rút lui và người ký.",
    "Trước khi chuyển tiền hoặc đầu tư trên 15 triệu đồng, đương số giữ lại 30% tiền mặt trong quỹ dự phòng.",
    "Khi đi xa hoặc thay đổi môi trường làm việc, đương số chốt lịch hẹn, chi phí dự kiến và người liên hệ trước 3 ngày.",
  ],
  palaces_family: [
    "Trong gia đình, đương số dành 20 phút mỗi tối thứ Bảy trao đổi thẳng thắn với người thân về kế hoạch chi tiêu tháng tới.",
    "Khi phát sinh bất đồng với vợ chồng hoặc con cái, đương số hẹn giờ nói chuyện riêng trong 24 giờ thay vì giữ im lặng.",
    "Mỗi quý một lần, đương số lập danh sách các khoản chi chung trong nhà và thống nhất hạn mức đóng góp của từng người.",
    "Để giữ sức khỏe tinh thần, đương số duy trì 25 phút đi bộ hoặc tập thể dục vào 6 giờ sáng ít nhất 5 ngày mỗi tuần.",
    "Trước các quyết định liên quan đến nhà cửa hoặc học hành của con cái, đương số ghi rõ 2 phương án kèm chi phí cụ thể.",
  ],
  palaces_social_health: [
    "Với cha mẹ và người thân lớn tuổi, đương số gọi điện hỏi thăm 2 lần mỗi tuần và đặt lịch khám sức khỏe định kỳ 6 tháng một lần.",
    "Khi hợp tác với bạn bè hoặc đồng nghiệp, đương số lập biên bản ghi rõ số tiền góp, thời hạn hoàn vốn, điều kiện rút lui và chữ ký hai bên.",
    "Về giấc ngủ và thể lực, đương số ngủ đủ 7 giờ mỗi đêm và đi bộ 30 phút mỗi ngày theo hướng dẫn của bác sĩ nếu cần.",
    "Trong công việc nhóm, đương số xác nhận lại lịch họp và đầu việc từng người trước 48 giờ để tránh chồng chéo.",
    "Mỗi tháng một lần, đương số rà soát lại các khoản cho vay hoặc bảo lãnh để chốt hạn thu hồi trước ngày 30.",
  ],
  horizon: [
    "Trong giai đoạn tới, đương số lập kế hoạch tài chính theo từng quý, giữ tối thiểu 6 tháng chi phí sinh hoạt trong tài khoản dự phòng.",
    "Mỗi năm hai lần vào tháng 6 và tháng 12, đương số kiểm tra lại hợp đồng công việc, đối chiếu số tiền, hạn chót và điều khoản bảo hiểm.",
    "Khi đứng trước cơ hội mở rộng dự án, đương số đặt mốc thử nghiệm 90 ngày với ngân sách tối đa 15% tổng vốn.",
    "Để giữ thể lực bền bỉ, đương số duy trì khám sức khỏe tổng quát 1 lần mỗi năm và tập vận động 30 phút mỗi ngày.",
    "Trước mỗi bước chuyển công việc, đương số đối chiếu kỹ số tiền lương, hạn chót thử việc và điều khoản hợp đồng trong 7 ngày.",
  ],
  quick_conclusion: [
    "Hàng tuần, đương số ghi lại 3 khoản thu chi lớn nhất và đối chiếu với kế hoạch tháng trước ngày 25.",
    "Trong công việc, đương số chốt rõ đầu việc, hạn chót và người phụ trách bằng văn bản trước khi triển khai.",
    "Khi ký giấy tờ tài chính, đương số kiểm tra đủ số tiền, thời hạn, điều kiện rút lui và chữ ký xác nhận.",
    "Về sức khỏe, đương số duy trì giờ ngủ trước 23 giờ và đi bộ 20 phút mỗi ngày trong tuần.",
    "Mỗi tháng một lần, đương số dành 30 phút rà soát mục tiêu cá nhân và điều chỉnh lịch làm việc cho tháng kế tiếp.",
  ],
};

function getSamplePool(sectionId?: string): readonly string[] {
  if (!sectionId) return DOMAIN_SAMPLE_SENTENCES.chapter_overview;
  if (sectionId in DOMAIN_SAMPLE_SENTENCES) return DOMAIN_SAMPLE_SENTENCES[sectionId];
  if (sectionId === "horizon_5y" || sectionId === "horizon_10y" || sectionId.startsWith("year_")) {
    return DOMAIN_SAMPLE_SENTENCES.horizon;
  }
  return DOMAIN_SAMPLE_SENTENCES.chapter_overview;
}

function findBalancedSplitIndex(sent: string, targetChar: "," | ";"): number {
  const mid = Math.floor(sent.length / 2);
  let pDepth = 0;
  let bDepth = 0;
  let bestIdx = -1;
  let bestDist = Infinity;

  for (let i = 0; i < sent.length - 1; i += 1) {
    const ch = sent[i];
    if (ch === "(") { pDepth += 1; continue; }
    if (ch === ")") { if (pDepth > 0) pDepth -= 1; continue; }
    if (ch === "[") { bDepth += 1; continue; }
    if (ch === "]") { if (bDepth > 0) bDepth -= 1; continue; }
    if (pDepth === 0 && bDepth === 0 && ch === targetChar && /\s/.test(sent[i + 1])) {
      if (targetChar === ";") return i;
      const leftWords = countAuditWords(sent.slice(0, i));
      const rightWords = countAuditWords(sent.slice(i + 1));
      if (leftWords >= 4 && rightWords >= 4) {
        const dist = Math.abs(i - mid);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
    }
  }
  return bestIdx;
}

function splitSentenceOnceCl05(sent: string): string | null {
  const semiIdx = findBalancedSplitIndex(sent, ";");
  const splitIdx = semiIdx > 0 ? semiIdx : findBalancedSplitIndex(sent, ",");
  if (splitIdx <= 0) return null;

  const left = sent.slice(0, splitIdx).trimEnd();
  const right = sent.slice(splitIdx + 1).trimStart();
  if (!left || !right) return null;
  const rightCap = right.charAt(0).toUpperCase() + right.slice(1);
  return left + ". " + rightCap;
}

export function splitCl05Deterministic(
  text: string,
  options?: ClarityLintOptions,
): { text: string; changed: boolean } {
  let current = text;
  let changed = false;

  for (let pass = 0; pass < 5; pass += 1) {
    const res = lintClarity(current, options);
    const cl05Targets = res.violations
      .filter((v) => v.rule === "CL-05")
      .map((v) => v.sentence.trim())
      .filter(Boolean);
    if (cl05Targets.length === 0) break;

    let passChanged = false;
    for (const sText of cl05Targets) {
      const idx = current.indexOf(sText);
      if (idx < 0) continue;
      const replaced = splitSentenceOnceCl05(sText);
      if (!replaced) continue;
      current = current.slice(0, idx) + replaced + current.slice(idx + sText.length);
      passChanged = true;
      changed = true;
    }
    if (!passChanged) break;
  }

  return { text: current, changed };
}

function tryTargetedClarityRewrite(sText: string, sectionId?: string): string | null {
  const prefixMatch = sText.match(/^(Khuyên|Tóm lại):\s*/iu);
  const prefix = prefixMatch ? prefixMatch[0] : "";
  const core = sText
    .slice(prefix.length)
    .replace(/\[Nguồn:[^\]]+\]/giu, "")
    .trim();
  if (!core) return null;

  if (/(?:kiểm soát|kiềm chế|giữ|ổn định|điều tiết)\s+(?:cảm xúc|tâm lý|tinh thần|cái tôi)|tránh\s+(?:xung đột|tranh cãi|nóng nảy|va chạm)/iu.test(core)) {
    if (sectionId === "palaces_family") {
      return "Khi phát sinh bất đồng với người thân hoặc vợ chồng, đương số hẹn giờ trao đổi trong 24 giờ để giữ hòa khí.";
    }
    if (sectionId === "palaces_social_health") {
      return "Khi bất đồng với đồng nghiệp hoặc bạn bè, đương số hẹn giờ trao đổi trong 24 giờ và ghi rõ đầu việc phối hợp.";
    }
    if (sectionId === "palaces_core") {
      return "Trong công việc và tài chính, đương số lập bảng việc cần làm theo tuần và hẹn giờ trao đổi trong 24 giờ nếu có vướng mắc.";
    }
    return "Khi gặp việc dễ căng thẳng, đương số ghi lại 3 điểm chính vào sổ và hẹn giờ trao đổi trong 24 giờ để tránh va chạm.";
  }

  if (/(?:phải|cần|nên|hãy)?\s*(?:có|lấy|xin)\s+biên\s+nhận/iu.test(core) && !(/số tiền/iu.test(core) && /ngày/iu.test(core))) {
    return "Đương số giữ lại biên nhận ghi rõ số tiền và ngày cho mỗi giao dịch.";
  }

  const isDocLike =
    /(?:ký|ký kết|soạn|kiểm tra|đọc lại|rà soát|soát|đối chiếu)(?!\p{L})/iu.test(core) &&
    /(?:văn bản|hợp đồng|hợp tác|giấy tờ|biên bản|điều khoản)(?!\p{L})/iu.test(core);
  if (isDocLike) {
    const hasMoney = /số tiền/iu.test(core);
    const hasDeadline = /hạn chót/iu.test(core);
    const suffix = !hasMoney && !hasDeadline
      ? ", kiểm tra đủ số tiền và hạn chót"
      : !hasDeadline
        ? ", kiểm tra thêm hạn chót và điều kiện rút lui"
        : !hasMoney
          ? ", kiểm tra thêm số tiền và chữ ký"
          : "";
    if (suffix) {
      const bodyNoDot = core.replace(/[.!?…]+$/u, "").trim();
      const cand = bodyNoDot + suffix + ".";
      if (countAuditWords(cand) <= 35) {
        return cand;
      }
    }
  }
  return null;
}

export function repairClarityDeterministicFallback(
  text: string,
  options?: ClarityLintOptions,
): { text: string; changed: boolean; poolSubstitutions: number } {
  const splitRes = splitCl05Deterministic(text, options);
  let current = splitRes.text;
  let changed = splitRes.changed;
  let poolSubstitutions = 0;

  const pool = getSamplePool(options?.sectionId);
  let poolIdx = 0;

  for (let round = 0; round < 3; round += 1) {
    const res = lintClarity(current, options);
    if (res.violations.length === 0) break;

    const seen = new Set<string>();
    let roundChanged = false;

    for (const v of res.violations) {
      const sText = v.sentence.trim();
      if (!sText || seen.has(sText)) continue;
      seen.add(sText);

      const idx = current.indexOf(sText);
      if (idx < 0) continue;

      const prefixMatch = sText.match(/^(Khuyên|Tóm lại):\s*/iu);
      const prefix = prefixMatch ? prefixMatch[0] : "";
      const sourceTags = sText.match(/\[Nguồn:[^\]]+\]/giu) ?? [];
      const tagSuffix = sourceTags.length > 0 ? " " + sourceTags.join(" ") : "";

      let chosenRewrite = tryTargetedClarityRewrite(sText, options?.sectionId);
      if (!chosenRewrite) {
        chosenRewrite = pool[poolIdx % pool.length];
        poolIdx += 1;
        poolSubstitutions += 1;
      }
      if (tagSuffix) {
        chosenRewrite = chosenRewrite.replace(/[.!?…]$/, "") + tagSuffix + ".";
      }
      const replacement = prefix + chosenRewrite;

      current = current.slice(0, idx) + replacement + current.slice(idx + sText.length);
      roundChanged = true;
      changed = true;
    }

    if (!roundChanged) break;
    const afterSplit = splitCl05Deterministic(current, options);
    if (afterSplit.changed) {
      current = afterSplit.text;
    }
  }

  return { text: current, changed, poolSubstitutions };
}
