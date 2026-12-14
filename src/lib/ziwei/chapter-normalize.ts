import type { DaXian, SiHua, ZiweiChart } from "./types.ts";
import { formatCanonicalPalaceHeading } from "./dossier-context.ts";
import { getLiuNianSiHua } from "./sihua.ts";
import { enforceCanonicalPalaceGroupHeadings } from "./text-sanitizer.ts";
import { CN_TO_VI_STEM, VI_STEMS, translatePalaceName, translateStarName } from "./vi-i18n.ts";


const U4A_PREDICATE_VERBS =
  "(?:là|có|mang|giúp|tạo|khiến|gặp|chứa|tọa thủ|tọa|trùng|đóng tại|đóng|hội tụ|hội|xung|chiếu|nhập|gánh|chịu|nằm|xuất hiện|hình thành|đòi hỏi|kết hợp|thường|sẽ|đã|được|thể hiện|phản ánh|thúc đẩy|mở ra|đem lại|dẫn đến|làm|giữ|bảo|sinh|khắc|vướng|trải|bước|chuyển|hóa|tác động|ảnh hưởng|hỗ trợ|nhắc nhở|yêu cầu|tập trung|gây ra|vô chính diệu|an tại|mượn|cảnh báo|quy tụ|cho thấy|cư|quyết định|ưu tiên|hướng tới|đặt|giúp ích|hạn chế|tránh)";
const U4A_PREDICATE_VERB_RE = new RegExp(`(?<!\\p{L})${U4A_PREDICATE_VERBS}(?!\\p{L})`, "iu");
const U4A_SUBORD_START_RE = /^(?:Tuy nhiên,\s*)?(?:do|vì|bởi vì|nếu|dù|mặc dù)(?!\p{L})/iu;
const U4A_RIGHT_SUBORD_START_RE = /^(?:dù|mặc dù|vì|do|bởi vì|nếu)(?!\p{L})/iu;

function isInsideBracketsOrParens(text: string, index: number): boolean {
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < index; i += 1) {
    const ch = text[i];
    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
  }
  return parenDepth > 0 || bracketDepth > 0;
}

function capitalizeFirstVi(text: string): string {
  const trimmed = text.trimStart();
  if (!trimmed) return trimmed;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

interface U4aCandidate {
  tier: 1 | 2 | 3 | 4;
  leftText: string;
  rightText: string;
  distFromMid: number;
}

function countVisibleWordsWithoutTags(text: string): number {
  const stripped = text.replace(/\s*\[Nguồn:[^\]]*\]/giu, " ").trim();
  return countWordsSimple(stripped);
}

function findBestU4aSplit(sent: string): U4aCandidate | null {
  const totalWords = countVisibleWordsWithoutTags(sent);
  if (totalWords <= 60) return null;

  const candidates: U4aCandidate[] = [];
  const midChar = sent.length / 2;

  const pushIfValid = (
    tier: 1 | 2 | 3 | 4,
    splitIdx: number,
    rawLeft: string,
    rawRight: string,
    stripSubordPrefix: boolean,
  ) => {
    if (isInsideBracketsOrParens(sent, splitIdx)) return;
    let left = rawLeft.trim().replace(/[,;:\s]+$/u, "");
    let right = rawRight.trim();
    if (!left || !right) return;
    if (stripSubordPrefix) {
      const subMatch = left.match(/^(?:Tuy nhiên,\s*do|Vì|Do|Bởi vì)\s+/iu);
      if (subMatch) {
        left = capitalizeFirstVi(left.slice(subMatch[0].length));
      }
    } else if (U4A_SUBORD_START_RE.test(left)) {
      return;
    }
    const leftWc = countVisibleWordsWithoutTags(left);
    const rightWc = countVisibleWordsWithoutTags(right);
    if (leftWc < 5 || rightWc < 8) return;
    if (leftWc >= totalWords || rightWc >= totalWords) return;
    if (!U4A_PREDICATE_VERB_RE.test(left)) return;
    candidates.push({
      tier,
      leftText: left.endsWith(".") || left.endsWith("!") || left.endsWith("?") ? left : `${left}.`,
      rightText: right,
      distFromMid: Math.abs(splitIdx - midChar),
    });
  };

  // Tầng A: liên từ độc lập
  const tierAPatterns = [
    "; ",
    ", tuy nhiên ",
    ", do đó ",
    ", vì vậy ",
    ", đồng thời ",
    ", dẫu vậy ",
    ", dù vậy ",
    ", bên cạnh đó ",
    ", ngoài ra ",
    ", ngược lại ",
    ", trái lại ",
    ", nhưng ",
    ", nên ",
  ];
  for (const marker of tierAPatterns) {
    const re = new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
    let m: RegExpExecArray | null;
    while ((m = re.exec(sent)) !== null) {
      const rawLeft = sent.slice(0, m.index);
      const rawRight = sent.slice(m.index + m[0].length);
      if (U4A_RIGHT_SUBORD_START_RE.test(rawRight.trim())) continue;
      pushIfValid(1, m.index, rawLeft, capitalizeFirstVi(rawRight), marker === ", nên ");
    }
  }

  // Tầng B: phân từ / kết quả
  const tierBKeep = [", kết hợp với ", ", kết hợp cùng ", ", cùng với "];
  for (const marker of tierBKeep) {
    const re = new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
    let m: RegExpExecArray | null;
    while ((m = re.exec(sent)) !== null) {
      const rawLeft = sent.slice(0, m.index);
      const rawRight = sent.slice(m.index + 2);
      pushIfValid(2, m.index, rawLeft, capitalizeFirstVi(rawRight), false);
    }
  }

  const tierBSubject = [
    ", cho thấy ",
    ", đánh dấu ",
    ", đòi hỏi ",
    ", giúp ",
    ", hình thành ",
    ", tạo thành ",
    ", tạo nên ",
    ", tạo ra ",
    ", mang lại ",
    ", đem lại ",
    ", thúc đẩy ",
    ", dễ sinh ",
    ", khiến ",
    ", xung chiếu ",
    ", hội chiếu ",
    ", nhập cung ",
    ", tọa thủ ",
    ", đồng cung ",
    ", tam hợp ",
    ", giáp cung ",
    ", chiếu thẳng ",
    ", cảnh báo ",
  ];
  for (const marker of tierBSubject) {
    const re = new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
    let m: RegExpExecArray | null;
    while ((m = re.exec(sent)) !== null) {
      const rawLeft = sent.slice(0, m.index);
      const rawRight = `Điều này ${sent.slice(m.index + 2).trimStart()}`;
      pushIfValid(2, m.index, rawLeft, rawRight, false);
    }
  }

  // Tầng B mở rộng (X2 ch.8): tách sau dấu phẩy ngoài ngoặc trước <Sao> Hóa <X> tại
  const ch8HuaCommaRe = new RegExp(
    `,\\s+(?=(?:${CH8_STAR_SOURCE})\\s+Hóa\\s+(?:Lộc|Quyền|Khoa|Kỵ)\\s+tại(?!\\p{L}))`,
    "giu",
  );
  let mHua: RegExpExecArray | null;
  while ((mHua = ch8HuaCommaRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mHua.index);
    const rawRight = sent.slice(mHua.index + mHua[0].length);
    if (!rawRight) continue;
    pushIfValid(2, mHua.index, rawLeft, capitalizeFirstVi(rawRight), false);
  }

  // Tầng B mở rộng: tách tại " cho thấy " (không cần dấu phẩy) khi vế trái đã có vị ngữ
  const noCommaChoThayRe = /\s+cho\s+thấy\s+/giu;
  let mct: RegExpExecArray | null;
  while ((mct = noCommaChoThayRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mct.index);
    const afterChoThay = sent.slice(mct.index + mct[0].length).trimStart();
    if (!afterChoThay) continue;
    const rawRight = `Điều này cho thấy ${afterChoThay}`;
    pushIfValid(2, mct.index, rawLeft, rawRight, false);
  }

  // P2-1a: gạch hai Hóa — tách tại " phản ánh " / " tạo động lực " chèn "Điều này" khi vế trái >= 30 từ và chứa >= 2 <Sao> Hóa <X> tại
  const twoHuaAtRe = new RegExp(
    `(?:${CH8_STAR_SOURCE})\\s+Hóa\\s+(?:Lộc|Quyền|Khoa|Kỵ)\\s+tại(?!\\p{L})`,
    "giu",
  );
  const phanAnhDongLucRe = /\s+(phản\s+ánh|tạo\s+động\s+lực)\s+/giu;
  let mPadl: RegExpExecArray | null;
  while ((mPadl = phanAnhDongLucRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mPadl.index);
    if (countVisibleWordsWithoutTags(rawLeft) < 30) continue;
    if ((rawLeft.match(twoHuaAtRe) ?? []).length < 2) continue;
    const after = sent.slice(mPadl.index + mPadl[0].length).trimStart();
    if (!after) continue;
    pushIfValid(2, mPadl.index, rawLeft, `Điều này ${mPadl[1].toLowerCase()} ${after}`, false);
  }

  // P2-1b: tách " và <Sao> Hóa <X> tại" khi vế trái >= 25 từ và vế phải có động từ chính sau cụm sao (ĐK-V2A-03)
  const vaStarHuaRe = new RegExp(
    `\\s+và\\s+(?=(?:${CH8_STAR_SOURCE})\\s+Hóa\\s+(?:Lộc|Quyền|Khoa|Kỵ)\\s+tại(?!\\p{L}))`,
    "giu",
  );
  const stripStarHuaTaiPrefixRe = new RegExp(
    `^(?:${CH8_STAR_SOURCE})\\s+Hóa\\s+(?:Lộc|Quyền|Khoa|Kỵ)\\s+tại\\s+`,
    "iu",
  );
  let mVaHua: RegExpExecArray | null;
  while ((mVaHua = vaStarHuaRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mVaHua.index);
    if (countVisibleWordsWithoutTags(rawLeft) < 25) continue;
    const trimmedRight = sent.slice(mVaHua.index + mVaHua[0].length).trimStart();
    if (!trimmedRight) continue;
    const afterStarHuaTai = trimmedRight.replace(stripStarHuaTaiPrefixRe, "");
    if (afterStarHuaTai === trimmedRight || !U4A_PREDICATE_VERB_RE.test(afterStarHuaTai)) continue;
    pushIfValid(2, mVaHua.index, rawLeft, capitalizeFirstVi(trimmedRight), false);
  }

  // P2-2: tách ", đối cung xung chiếu" -> ". Đối cung xung chiếu..."
  const doiCungRe = /,\s+đối\s+cung\s+xung\s+chiếu(?!\p{L})/giu;
  let mDoiCung: RegExpExecArray | null;
  while ((mDoiCung = doiCungRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mDoiCung.index);
    const rawRight = sent.slice(mDoiCung.index + 2).trimStart();
    if (!rawRight) continue;
    pushIfValid(2, mDoiCung.index, rawLeft, capitalizeFirstVi(rawRight), false);
  }

  // P2-4a: gạch năm ch.8 — tách " mang lại " (không dấu phẩy) chèn "Điều này" khi vế trái >= 30 từ
  const noCommaMangLaiRe = /\s+mang\s+lại\s+/giu;
  let mMangLai: RegExpExecArray | null;
  while ((mMangLai = noCommaMangLaiRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mMangLai.index);
    if (/[,;]$/.test(rawLeft.trim())) continue;
    if (countVisibleWordsWithoutTags(rawLeft) < 30) continue;
    const after = sent.slice(mMangLai.index + mMangLai[0].length).trimStart();
    if (!after) continue;
    pushIfValid(2, mMangLai.index, rawLeft, `Điều này mang lại ${after}`, false);
  }

  // Tầng B/C mở rộng: chèn chủ ngữ mang theo hoặc biến đổi ", nơi"
  const noiCommaRe = /,\s+nơi(?:\s+mà)?\s+/giu;
  let mNoi: RegExpExecArray | null;
  while ((mNoi = noiCommaRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mNoi.index);
    const afterNoi = sent.slice(mNoi.index + mNoi[0].length).trimStart();
    if (!afterNoi || !canTransformNoiClause(rawLeft, afterNoi)) continue;
    pushIfValid(2, mNoi.index, rawLeft, `Tại cung này, ${afterNoi}`, false);
  }

  const carriedTriggerRe =
    /,\s+(?:nhưng\s+(?=lại\s+chịu(?!\p{L})))?(?=(?:kết hợp|lắng nghe|tham vấn|cân nhắc|trao đổi|phòng ngừa|lại thêm|lại gặp|lại chịu|thường\s+phải|thể hiện|báo hiệu|chịu|đóng vai trò|định hình|hội tụ|phản ánh|hạn chế|tránh|ưu tiên|hướng tới|giúp ích|kích thích|chú trọng|để\s+\p{L}+)(?!\p{L}))/giu;
  let mCarry: RegExpExecArray | null;
  while ((mCarry = carriedTriggerRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mCarry.index);
    const rawRight = sent.slice(mCarry.index + mCarry[0].length).trimStart();
    if (!rawRight) continue;
    const carried = resolveU4aCarriedSubject(rawLeft, rawRight);
    if (!carried) continue;
    const nextRight = `${carried.subject} ${rawRight.charAt(0).toLowerCase()}${rawRight.slice(1)}`;
    if (
      countVisibleWordsWithoutTags(rawLeft) > 60 ||
      countVisibleWordsWithoutTags(nextRight) > 60
    ) {
      continue;
    }
    pushIfValid(2, mCarry.index, rawLeft, nextRight, carried.stripSubord);
  }

  // Tầng C: chủ ngữ mới (, <NP> của đương số | , đương số) khi vế phải có động từ chính
  const tierCTruncatedObjRe =
    /(?<!\p{L})(?:cho thấy|thể hiện|báo hiệu|phản ánh)(?:\s+(?:rằng\s+)?(?:trong|khi|với|ở|tại|qua|nhờ|do|về|dưới|trên|giữa|sau|trước)\s+[^,.!?]{1,100})?$/iu;
  const tierCRe = /,\s+((?:[\p{L}]+\s+){0,4}(?:của\s+)?đương số)(?!\p{L})/giu;
  let mc: RegExpExecArray | null;
  while ((mc = tierCRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mc.index);
    const rawRight = sent.slice(mc.index + 1).trimStart();
    if (tierCTruncatedObjRe.test(rawLeft.trim())) continue;
    if (!U4A_PREDICATE_VERB_RE.test(rawRight)) continue;
    pushIfValid(3, mc.index, rawLeft, capitalizeFirstVi(rawRight), true);
  }

  // B3: tách tại " và " với guard tên sao / giới từ / chủ ngữ vế phải
  const b3LeftStarRe = new RegExp(
    `(?<!\\p{L})(?:${CH8_STAR_SOURCE})(?:\\s*\\[[^\\]]+\\])?$`,
    "iu",
  );
  const b3LeftPrepRe = /(?<!\p{L})(?:của|với|giữa|từ|tại|trong)$/iu;
  const b3RightSubjRe = new RegExp(
    `(?<!\\p{L})(?:cung|bản cung|đương số|bản mệnh|mệnh|mệnh chủ|tài bạch|quan lộc|thiên di|phu thê|tử nữ|điền trạch|phúc đức|phụ mẫu|huynh đệ|giao hữu|tật ách|lưu|đại hạn|tiểu hạn|hệ thống|khả năng|xu hướng|yếu tố|sự|nền tảng|cấu trúc|trục|sao|bộ|cặp|${CH8_STAR_SOURCE})(?!\\p{L})`,
    "iu",
  );
  const vaRe = /\s+và\s+/giu;
  let mVa: RegExpExecArray | null;
  while ((mVa = vaRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mVa.index);
    const rawRight = sent.slice(mVa.index + mVa[0].length);
    const trimmedLeft = rawLeft.trim();
    const trimmedRight = rawRight.trim();
    if (!trimmedLeft || !trimmedRight) continue;
    if (b3LeftStarRe.test(trimmedLeft) || b3LeftPrepRe.test(trimmedLeft)) continue;
    const first5Right = trimmedRight.split(/\s+/u).slice(0, 5).join(" ");
    if (!b3RightSubjRe.test(first5Right)) continue;
    if (!U4A_PREDICATE_VERB_RE.test(trimmedRight)) continue;
    pushIfValid(3, mVa.index, rawLeft, capitalizeFirstVi(trimmedRight), true);
  }

  // N3 (Saint ch.7): tách " nhưng " không dấu phẩy thành ". Tuy nhiên, " khi vế phải là khuyến nghị vô nhân xưng hoặc có chủ ngữ tường minh
  const noCommaNhungRe = /\s+nhưng\s+/giu;
  const nhungRecommendRe =
    /^cần\s+(?:lưu\s+ý|chú\s+ý|đề\s+phòng|thận\s+trọng|cẩn\s+trọng|kiểm\s+soát|tránh)(?!\p{L})/iu;
  const nhungStarStartRe = new RegExp(`^(?:${CH8_STAR_SOURCE})(?!\\p{L})`, "iu");
  let mNhung: RegExpExecArray | null;
  while ((mNhung = noCommaNhungRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mNhung.index);
    const trimmedLeft = rawLeft.trim();
    if (!trimmedLeft || /[,;]$/.test(trimmedLeft)) continue;
    const rawRight = sent.slice(mNhung.index + mNhung[0].length);
    const trimmedRight = rawRight.trim();
    if (!trimmedRight) continue;
    const isRecommend = nhungRecommendRe.test(trimmedRight);
    const first5Right = trimmedRight.split(/\s+/u).slice(0, 5).join(" ");
    const hasExplicitSubj =
      b3RightSubjRe.test(first5Right) && U4A_PREDICATE_VERB_RE.test(trimmedRight);
    if (!isRecommend && !hasExplicitSubj) continue;
    const rightBody = nhungStarStartRe.test(trimmedRight)
      ? trimmedRight
      : `${trimmedRight.charAt(0).toLowerCase()}${trimmedRight.slice(1)}`;
    pushIfValid(1, mNhung.index, rawLeft, `Tuy nhiên, ${rightBody}`, false);
  }

  // P2-4b: tách ", song <Sao>" (hoặc ", song " có vị ngữ) -> ". Tuy nhiên, ..."
  const songCommaRe = /,\s+song\s+/giu;
  let mSong: RegExpExecArray | null;
  while ((mSong = songCommaRe.exec(sent)) !== null) {
    const rawLeft = sent.slice(0, mSong.index);
    const trimmedRight = sent.slice(mSong.index + mSong[0].length).trimStart();
    if (!trimmedRight || U4A_RIGHT_SUBORD_START_RE.test(trimmedRight)) continue;
    if (!U4A_PREDICATE_VERB_RE.test(trimmedRight)) continue;
    const rightBody = nhungStarStartRe.test(trimmedRight)
      ? trimmedRight
      : `${trimmedRight.charAt(0).toLowerCase()}${trimmedRight.slice(1)}`;
    pushIfValid(1, mSong.index, rawLeft, `Tuy nhiên, ${rightBody}`, false);
  }

  // Tầng D: hai chấm dự phòng
  if (candidates.length === 0) {
    const colonRe = /:\s+/gu;
    let md: RegExpExecArray | null;
    while ((md = colonRe.exec(sent)) !== null) {
      const rawLeft = sent.slice(0, md.index);
      const rawRight = sent.slice(md.index + md[0].length);
      if (!U4A_PREDICATE_VERB_RE.test(rawRight)) continue;
      pushIfValid(4, md.index, rawLeft, capitalizeFirstVi(rawRight), false);
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.tier - b.tier || a.distFromMid - b.distFromMid);
  return candidates[0];
}

function resolveU4aCarriedSubject(
  rawLeft: string,
  rawRight: string,
): { subject: string; stripSubord: boolean } | null {
  const trimmedLeft = rawLeft.trim();
  const isLaiNhom = /^(?:lại\s+thêm|lại\s+gặp|lại\s+chịu)(?!\p{L})/iu.test(rawRight);
  const isThuongPhai = /^thường\s+phải(?!\p{L})/iu.test(rawRight);
  const recentLeft = trimmedLeft.slice(Math.max(0, trimmedLeft.length - 80));
  const hasOtherPersonNearComma =
    /(?<!\p{L})(?:cha\s+mẹ|anh\s+em|bạn\s+bè|vợ\s+chồng|con\s+cái)(?!\p{L})/iu.test(recentLeft) &&
    !/(?<!\p{L})đương số(?!\p{L})/iu.test(recentLeft);
  if (isThuongPhai) {
    return hasOtherPersonNearComma ? null : { subject: "Đương số", stripSubord: true };
  }
  const isHumanActionVerb = /^(?:hạn\s+chế|tránh|ưu\s+tiên|hướng\s+tới|giúp\s+ích|chú\s+trọng|tham\s+vấn|cân\s+nhắc|lắng\s+nghe|trao\s+đổi)(?!\p{L})/iu.test(rawRight);
  const hasDuongSo = /(?<!\p{L})đương số(?!\p{L})/iu.test(trimmedLeft);
  if (isHumanActionVerb) {
    return hasDuongSo && !hasOtherPersonNearComma ? { subject: "Đương số", stripSubord: true } : null;
  }
  const palaceSubjectRe = new RegExp(
    `(?:^|,\\s*|^(?:vì|do|bởi\\s+vì)\\s+)cung\\s+(?:${ALL_PALACE_NAMES.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}|lưu\\s+[\\p{L}\\s]{1,20})(?!\\p{L})`,
    "iu",
  );
  const starOrPalaceCauseRe = new RegExp(
    `^(?:vì|do|bởi\s+vì)\\s+(?:cung\\s+|sao\\s+|${CH8_STAR_SOURCE})(?!\\p{L})`,
    "iu",
  );
  if (hasDuongSo && !isLaiNhom) {
    return { subject: "Đương số", stripSubord: true };
  }
  if (palaceSubjectRe.test(trimmedLeft) || (isLaiNhom && starOrPalaceCauseRe.test(trimmedLeft))) {
    return { subject: "Cung này", stripSubord: true };
  }
  if (!isLaiNhom && !/^(?:khi|nếu|để|nhằm|vì|do|bởi\s+vì|dù|mặc\s+dù)(?!\p{L})/iu.test(trimmedLeft)) {
    return { subject: "Điều này", stripSubord: false };
  }
  return null;
}


const NOI_RIGHT_VERB_START_RE =
  /^(?:hội tụ|quy tụ|tập trung|tọa thủ|tọa lạc|chứa|có|là|mang|đóng|nằm|diễn ra|xảy ra|gặp|tạo|hình thành|ảnh hưởng|tác động|mở ra|đem lại|dẫn đến|giúp|khiến|kết hợp|bao gồm|gồm|chiếu|xung|an|đặt)(?!\p{L})/iu;
const NOI_PREDICATE_RE =
  /(?<!\p{L})(?:ngự trị|tọa lạc|tọa thủ|tọa|an tại|an|đóng tại|đóng|nằm|diễn ra|xảy ra|là|có|mang|giúp|tạo|khiến|gặp|chứa|hội tụ|hội|xung|chiếu|nhập|gánh|chịu|xuất hiện|hình thành|đòi hỏi|thường|sẽ|đã|được|thể hiện|phản ánh|thúc đẩy|mở ra|đem lại|dẫn đến|làm|giữ|tác động|ảnh hưởng|biến|trở thành|quyết định|chi phối)(?!\p{L})/iu;

export function canTransformNoiClause(rawLeft: string, afterNoi: string): boolean {
  const left = rawLeft.trim();
  const right = afterNoi.trim();
  if (!left || !right) return false;
  const nonPalaceLeftSubjRe = new RegExp(
    `^(?:năm\\s+\\d{4}|(?:sao\\s+)?(?:${CH8_STAR_SOURCE}))(?!\\p{L})`,
    "iu",
  );
  if (nonPalaceLeftSubjRe.test(left)) return false;
  if (NOI_RIGHT_VERB_START_RE.test(right)) return false;
  if (!NOI_PREDICATE_RE.test(right)) return false;
  const palaceAlt = ALL_PALACE_NAMES.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const palaceMatches = left.match(new RegExp(`(?<!\\p{L})cung\\s+(?:${palaceAlt})(?!\\p{L})`, "giu")) ?? [];
  if (palaceMatches.length !== 1) return false;
  const tailPalaceRe = new RegExp(
    `(?:^|\\s)(?:tại|ở|vào|thuộc|của)?\\s*cung\\s+(?:${palaceAlt})(?:\\s*\\([^)]*\\))?(?:\\s*\\[[^\\]]*\\])?$`,
    "iu",
  );
  return tailPalaceRe.test(left);
}

function splitSingleLongSentenceU4a(sent: string, depth = 0): string[] {
  if (depth >= 3 || countVisibleWordsWithoutTags(sent) <= 60) return [sent];
  const best = findBestU4aSplit(sent);
  if (!best) return [sent];
  const leftParts = splitSingleLongSentenceU4a(best.leftText, depth + 1);
  const rightParts = splitSingleLongSentenceU4a(best.rightText, depth + 1);
  const combined = [...leftParts, ...rightParts];
  if (combined.some((part) => countVisibleWordsWithoutTags(part) > 60) && depth === 2) {
    return [sent];
  }
  return combined;
}

/**
 * U4a: Tách xác định câu văn xuôi > 60 từ theo tầng A/B/C/D (chạy sau T3).
 */
export function splitLongSentencesR02(text: string): string {
  const lines = text.split("\n");
  return lines
    .map((rawLine) => {
      const trimmed = rawLine.trim();
      if (isR02ParagraphBreakLine(trimmed, rawLine)) return rawLine;
      if (/^\*\*.*\*\*$/u.test(trimmed)) return rawLine;
      if (trimmed.startsWith(">")) return rawLine;
      const sents = splitProseIntoSentencesR02(trimmed);
      if (!sents.some((sent) => countVisibleWordsWithoutTags(sent) > 60)) return rawLine;
      const expanded = sents.flatMap((sent) => splitSingleLongSentenceU4a(sent, 0));
      return expanded.join(" ");
    })
    .join("\n");
}

export interface NormalizeChapterBodyOptions {
  sectionId?: string;
  chapterMode?: string;
  chart?: ZiweiChart;
}

export const PALACE_TO_CHAPTER: Record<string, number> = {
  "Mệnh": 2,
  "Mệnh Cung": 2,
  "Quan Lộc": 2,
  "Tài Bạch": 2,
  "Thiên Di": 2,
  "Phu Thê": 3,
  "Tử Nữ": 3,
  "Điền Trạch": 2,
  "Phúc Đức": 3,
  "Phụ Mẫu": 4,
  "Huynh Đệ": 4,
  "Giao Hữu": 4,
  "Tật Ách": 4,
};

export const SECTION_EXPECTED_PALACES: Record<string, readonly string[]> = {
  chapter_overview: ["Mệnh Cung"],
  palaces_core: ["Quan Lộc", "Tài Bạch", "Điền Trạch", "Thiên Di"],
  palaces_family: ["Phu Thê", "Tử Nữ", "Phúc Đức"],
  palaces_social_health: ["Phụ Mẫu", "Huynh Đệ", "Giao Hữu", "Tật Ách"],
};

export const ALL_PALACE_NAMES = [
  "Mệnh Cung",
  "Mệnh",
  "Phụ Mẫu",
  "Phúc Đức",
  "Điền Trạch",
  "Quan Lộc",
  "Giao Hữu",
  "Nô Bộc",
  "Thiên Di",
  "Tật Ách",
  "Tài Bạch",
  "Tử Nữ",
  "Phu Thê",
  "Huynh Đệ",
] as const;

export const CH8_STAR_SOURCE =
  "(?:Thiên (?:Cơ|Đồng|Lương|Phủ|Tướng|Việt|Khôi|Mã|Hình|Không|Hư|Sứ|Nguyệt|Tài|Thương)|" +
  "Thái (?:Âm|Dương)|Vũ Khúc|Tử Vi|Tham Lang|Liêm Trinh|Phá Quân|Cự Môn|" +
  "Văn (?:Xương|Khúc)|Tả Phù|Hữu Bật|Kình Dương|Đà La|Linh Tinh|Hỏa Tinh|" +
  "Địa (?:Không|Kiếp)|Long Trì|Giải Thần|Thiên (?:Khốc|Phúc)|Đài Phụ|Long Đức|" +
  "Phó (?:Tuần|Triệt)|Triệt Không|Tuần Không|Hoa Cái|Tam Đài|Bát Tọa|Phong Cáo|" +
  "Phi Liêm|Phá Toái)";

export const CH8_STAR_RE = new RegExp(CH8_STAR_SOURCE);

const PALACE_GROUP_SECTIONS = new Set([
  "palaces_core",
  "palaces_family",
  "palaces_social_health",
]);

function isPalaceGroupMode(options?: NormalizeChapterBodyOptions): boolean {
  if (options?.chapterMode === "palace_group") return true;
  if (options?.sectionId && PALACE_GROUP_SECTIONS.has(options.sectionId)) return true;
  return false;
}

function resolvePalaceCanonicalName(rawName: string): string {
  const n = rawName.trim();
  if (n === "Mệnh") return "Mệnh Cung";
  if (n === "Nô Bộc") return "Giao Hữu";
  return n;
}

function findChartPalaceByViName(chart: ZiweiChart, nameVi: string) {
  const target = resolvePalaceCanonicalName(nameVi).toLowerCase();
  return chart.palaces.find((p) => {
    const pName = translatePalaceName(p.name);
    return pName && pName.toLowerCase() === target;
  });
}

function isBlockBoundaryLine(trimmed: string): boolean {
  return trimmed === "***" || trimmed.startsWith("### ") || trimmed === "###";
}

function isLeadingChapterMetaLine(trimmed: string): boolean {
  return (
    !trimmed ||
    trimmed.startsWith("## ") ||
    trimmed === "---" ||
    /^Đọc trong\s+\d+\s+phút/iu.test(trimmed)
  );
}

/**
 * T4: Sắp xếp khối cung thiếu tiêu đề `### Cung ...` khi:
 * - Dòng văn xuôi đầu khối khớp `^Cung <CungKỳVọng>\b`
 * - Có dòng in đậm thuần bắt đầu `**Cung <CùngCung>` trong 3 dòng không trống đầu khối.
 */
function reorderPalaceGroupBlocks(
  text: string,
  options?: NormalizeChapterBodyOptions,
): string {
  const chart = options?.chart;
  if (!chart?.palaces?.length) return text;

  const expectedList =
    options?.sectionId && SECTION_EXPECTED_PALACES[options.sectionId]
      ? SECTION_EXPECTED_PALACES[options.sectionId]
      : ALL_PALACE_NAMES;
  const sortedExpected = [...expectedList].sort((a, b) => b.length - a.length);
  const expectedPattern = sortedExpected
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const firstProseRe = new RegExp(`^Cung\\s+(${expectedPattern})(?!\\p{L})`, "u");

  const lines = text.split("\n");
  const blocks: string[][] = [];
  let current: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (isBlockBoundaryLine(trimmed)) {
      if (current.length > 0) {
        blocks.push(current);
        current = [];
      }
      blocks.push([line]);
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    blocks.push(current);
  }

  const outLines: string[] = [];
  for (const block of blocks) {
    if (block.length === 1 && isBlockBoundaryLine(block[0].trim())) {
      outLines.push(block[0]);
      continue;
    }

    // Tìm dòng không trống đầu tiên sau các dòng tiêu đề chương / metadata đầu chương
    const nonBlankIndices: number[] = [];
    for (let i = 0; i < block.length; i += 1) {
      const t = block[i].trim();
      if (!t) continue;
      if (nonBlankIndices.length === 0 && isLeadingChapterMetaLine(t)) {
        continue;
      }
      nonBlankIndices.push(i);
    }

    if (nonBlankIndices.length < 2) {
      outLines.push(...block);
      continue;
    }

    const firstIdx = nonBlankIndices[0];
    const firstTrimmed = block[firstIdx].trim();
    const proseMatch = firstTrimmed.match(firstProseRe);
    if (!proseMatch) {
      outLines.push(...block);
      continue;
    }

    const matchedPalace = proseMatch[1];
    const canonicalPalace = resolvePalaceCanonicalName(matchedPalace);
    const samePalaceAliases =
      canonicalPalace === "Mệnh Cung" ? ["Mệnh Cung", "Mệnh"] : [matchedPalace];
    const boldPrefixRe = new RegExp(
      `^\\*\\*Cung\\s+(?:${samePalaceAliases.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?!\\p{L}).*\\*\\*$`,
      "u",
    );

    let boldIdx = -1;
    const checkLimit = Math.min(3, nonBlankIndices.length);
    for (let k = 1; k < checkLimit; k += 1) {
      const idx = nonBlankIndices[k];
      if (boldPrefixRe.test(block[idx].trim())) {
        boldIdx = idx;
        break;
      }
    }

    if (boldIdx === -1) {
      outLines.push(...block);
      continue;
    }

    const palaceObj = findChartPalaceByViName(chart, canonicalPalace);
    if (!palaceObj) {
      outLines.push(...block);
      continue;
    }

    const heading = formatCanonicalPalaceHeading(palaceObj, {
      chart,
      onlyCurrentAndNextDaXian: true,
    });
    const boldLine = block[boldIdx].trim();

    const rebuilt: string[] = [];
    for (let i = 0; i < block.length; i += 1) {
      if (i === firstIdx) {
        rebuilt.push(heading);
        rebuilt.push(boldLine);
        rebuilt.push("");
        rebuilt.push(block[i]);
      } else if (i === boldIdx) {
        // Bỏ qua dòng trống liền trước hoặc liền sau dòng in đậm đã di chuyển để tránh 2 dòng trống liên tiếp
        if (rebuilt.length > 0 && rebuilt[rebuilt.length - 1] === "") {
          rebuilt.pop();
        }
      } else {
        rebuilt.push(block[i]);
      }
    }
    outLines.push(...rebuilt);
  }

  return outLines.join("\n");
}

/**
 * T4: Gộp kết luận 2 dòng chỉ tại vị trí R-03 (dòng không trống đầu tiên sau `### Cung ...`).
 */
function mergeTwoLinePalaceConclusions(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    out.push(line);
    if (/^###\s+Cung\s+/u.test(line.trim())) {
      let j = i + 1;
      while (j < lines.length && lines[j].trim() === "") {
        out.push(lines[j]);
        j += 1;
      }
      if (
        j + 1 < lines.length &&
        /^\*\*[^*]*$/u.test(lines[j].trim()) &&
        lines[j + 1].includes("**")
      ) {
        out.push(`${lines[j].trimEnd()} ${lines[j + 1].trimStart()}`);
        i = j + 2;
        continue;
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return out.join("\n");
}

function isAtSentenceStart(text: string, offset: number): boolean {
  const before = text.slice(0, offset);
  const lastNewline = before.lastIndexOf("\n");
  const linePrefix = before.slice(lastNewline + 1);
  if (/^(?:[#>*-]|\d+\.)*\s*(?:\*\*)?\s*$/u.test(linePrefix)) {
    return true;
  }
  if (/[.!?…]\s*(?:\*\*|"|\(|\[)?\s*$/u.test(before)) {
    return true;
  }
  return false;
}

function replaceWithSentenceCase(
  text: string,
  regex: RegExp,
  lowerRepl: string,
  upperRepl: string,
): string {
  return text.replace(regex, (_match, ...args) => {
    const offset = args[args.length - 2] as number;
    return isAtSentenceStart(text, offset) ? upperRepl : lowerRepl;
  });
}

/**
 * T2: Thay thế xác định thuật ngữ R-05 (cát tinh -> sao tốt, sát tinh -> sao xấu,
 * tự hóa dạng trần -> tự phát động; giữ nguyên dạng chuẩn "tự hóa Lộc/Quyền/Khoa/Kỵ").
 */
const PHI_TINH_TARGETS_ALT = Array.from(
  new Set([
    "Giáp",
    "Ất",
    "Bính",
    "Đinh",
    "Mậu",
    "Kỷ",
    "Canh",
    "Tân",
    "Nhâm",
    "Quý",
    ...ALL_PALACE_NAMES,
    "Đại Hạn",
    "Lưu Niên",
    "bản mệnh",
  ]),
)
  .sort((a, b) => b.length - a.length)
  .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");

const PHI_TINH_CAN_RE = new RegExp(
  `(?<!\\p{L})phi tinh(?:\\s+từ)?\\s+can\\s+(?:cung\\s+)?(${PHI_TINH_TARGETS_ALT})(?!\\p{L})`,
  "giu",
);

const PHI_TINH_TU_CUNG_RE = new RegExp(
  `(?<!thị\\s+)(?<!\\p{L})phi tinh\\s+từ\\s+cung\\s+(${PHI_TINH_TARGETS_ALT})(?!\\p{L})`,
  "giu",
);

const PHI_TINH_TU_RE = new RegExp(
  `(?<!thị\\s+)(?<!\\p{L})phi tinh\\s+từ\\s+(${PHI_TINH_TARGETS_ALT})(?!\\p{L})`,
  "giu",
);

const PHI_TINH_BARE_VERB_RE =
  /(?<!\p{L})phi tinh\s+(khiến|tác động|đưa|nhập|chiếu)(?!\p{L})/giu;

function isOffsetInsideBrackets(text: string, offset: number): boolean {
  const bracketRe = /\[[^\]\n]*\]/gu;
  let m: RegExpExecArray | null;
  while ((m = bracketRe.exec(text)) !== null) {
    if (offset >= m.index && offset < m.index + m[0].length) {
      return true;
    }
    if (m.index > offset) break;
  }
  return false;
}


const SELF_HUA_GLOSS_RE =
  /\s*\(Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)\s+do\s+can\s+của\s+chính\s+cung\s+này\s+gây\s+ra\)/giu;

export function stripSelfHuaGlossOutsideBrackets(text: string): string {
  if (!text) return text;
  return text.replace(SELF_HUA_GLOSS_RE, (match, offset: number) => {
    if (isOffsetInsideBrackets(text, offset)) return match;
    return "";
  });
}

export function normalizeTerminologyR05(text: string): string {
  let out = text;
  out = replaceWithSentenceCase(
    out,
    /(?<!\p{L})cát tinh(?!\p{L})/giu,
    "sao tốt",
    "Sao tốt",
  );
  out = replaceWithSentenceCase(
    out,
    /(?<!\p{L})sát tinh(?!\p{L})/giu,
    "sao xấu",
    "Sao xấu",
  );
  const normalizeCanonicalTuHoa = (input: string): string => {
    const normalizeHua = (h: string) =>
      h.toLowerCase() === "kỵ" ? "Kỵ" : h.charAt(0).toUpperCase() + h.slice(1).toLowerCase();
    let res = input.replace(
      /(?<!\p{L})(tự)\s+hóa\s+Hóa\s+(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/giu,
      (match, tu: string, hua: string, offset: number) => {
        if (isOffsetInsideBrackets(input, offset)) return match;
        const prefix = tu.charAt(0) === "T" || isAtSentenceStart(input, offset) ? "Tự" : "tự";
        return `${prefix} hóa ${normalizeHua(hua)}`;
      },
    );
    res = res.replace(
      /(?<!\p{L})(tự)\s+hóa\s+(?:thành|ra)\s+(?:Hóa\s+)?(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/giu,
      (match, tu: string, hua: string, offset: number) => {
        if (isOffsetInsideBrackets(res, offset)) return match;
        const prefix = tu.charAt(0) === "T" || isAtSentenceStart(res, offset) ? "Tự" : "tự";
        return `${prefix} hóa ${normalizeHua(hua)}`;
      },
    );
    return res;
  };
  out = normalizeCanonicalTuHoa(out);
  out = replaceWithSentenceCase(
    out,
    /(?<!\p{L})tự hóa(?!\p{L})(?!\s+giải)(?!\s+(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L}))/giu,
    "tự phát động",
    "Tự phát động",
  );
  const beforeTuPhatDongDup = out;
  const tuPhatDongDupRe = new RegExp(`(?<!\\p{L})tự\\s+phát\\s+động\\s+(?:sao\\s+)?(${CH8_STAR_SOURCE})\\s+tự\\s+hóa\\s+(Lộc|Quyền|Khoa|Kỵ)(?!\\p{L})`, "giu");
  out = beforeTuPhatDongDup.replace(tuPhatDongDupRe, (match, star: string, hua: string, offset: number) => {
    if (isOffsetInsideBrackets(beforeTuPhatDongDup, offset)) return match;
    const nh = hua.toLowerCase() === "kỵ" ? "Kỵ" : hua.charAt(0).toUpperCase() + hua.slice(1).toLowerCase();
    return `${star} tự hóa ${nh}`;
  });
  const beforePhiTinh = out;
  out = beforePhiTinh.replace(PHI_TINH_CAN_RE, (match, target: string, offset: number) => {
    if (isOffsetInsideBrackets(beforePhiTinh, offset)) {
      return match;
    }
    return isAtSentenceStart(beforePhiTinh, offset) ? `Can ${target}` : `can ${target}`;
  });
  const beforePhiTinhTuCung = out;
  out = beforePhiTinhTuCung.replace(PHI_TINH_TU_CUNG_RE, (match, target: string, offset: number) => {
    if (isOffsetInsideBrackets(beforePhiTinhTuCung, offset)) {
      return match;
    }
    return isAtSentenceStart(beforePhiTinhTuCung, offset)
      ? `Từ cung ${target}`
      : `từ cung ${target}`;
  });
  const beforePhiTinhTu = out;
  out = beforePhiTinhTu.replace(PHI_TINH_TU_RE, (match, target: string, offset: number) => {
    if (isOffsetInsideBrackets(beforePhiTinhTu, offset)) {
      return match;
    }
    return isAtSentenceStart(beforePhiTinhTu, offset) ? `Từ ${target}` : `từ ${target}`;
  });
  const beforeBarePhiTinh = out;
  out = beforeBarePhiTinh.replace(PHI_TINH_BARE_VERB_RE, (match, verb: string, offset: number) => {
    if (isOffsetInsideBrackets(beforeBarePhiTinh, offset)) {
      return match;
    }
    return isAtSentenceStart(beforeBarePhiTinh, offset) ? capitalizeFirstVi(verb) : verb;
  });
  // B6-fix12h17: bare "phi tinh" leftovers ("hệ thống phi tinh",
  // "chiều hướng phi tinh") are still R-05 violations; map to "sao lưu"
  // after the structured phi-tinh rewrites above (live16 An palaces_core).
  {
    // B6-fix12h21: protect bracketed tags ("[Phi Tinh Can ...]") and
    // "thị phi tinh thần" (R-05 measure already excludes the thị prefix).
    const beforeBareLeftover = out;
    out = beforeBareLeftover.replace(
      /(?<!thị\s+)(?<!\p{L})phi tinh(?!\p{L})/giu,
      (match, offset: number) => {
        if (isOffsetInsideBrackets(beforeBareLeftover, offset)) return match;
        return isAtSentenceStart(beforeBareLeftover, offset) ? "Sao lưu" : "sao lưu";
      },
    );
  }
  return out;
}

const HUA_TERM_RE = /Hóa\s+(?:Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/u;
const BAN_MENH_HUA_TAG_RE = /Bản\s*mệnh\s+Hóa\s+(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/iu;
const PALACE_NAME_IN_PAREN_RE = new RegExp(
  `(?<!\\p{L})(?:${ALL_PALACE_NAMES.join("|")}|Cung)(?!\\p{L})`,
  "u",
);
const CAN_CHI_IN_PAREN_RE =
  /(?<!\p{L})(?:Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý|Tý|Sửu|Dần|Mão|Thìn|Tỵ|Ngọ|Mùi|Thân|Dậu|Tuất|Hợi)(?!\p{L})/u;
const LUU_IN_PAREN_RE = /(?<!\p{L})Lưu(?!\p{L})/u;

function isYearBlockProseLine(trimmed: string): boolean {
  return (
    Boolean(trimmed) &&
    !trimmed.startsWith("#") &&
    !trimmed.startsWith("-") &&
    !trimmed.startsWith("•") &&
    !trimmed.startsWith("*") &&
    !trimmed.startsWith("|")
  );
}

function cleanProseSpacing(s: string): string {
  return s
    .replace(/\(\s*\)/g, "")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/ {2,}/g, " ")
    .trim();
}

function processSingleYearBlock(block: string): string {
  const lines = block.split("\n");
  const hasExistingBullet = lines.some((ln) =>
    ln.trim().startsWith("- **Bản mệnh Hóa của sao năm**:"),
  );
  const extractedBullets: string[] = [];

  // Bước 1: Gỡ thẻ [...] và (...) chứa thuật ngữ Hóa trên các dòng văn xuôi
  const step1Lines = lines.map((line) => {
    const trimmed = line.trim();
    if (!isYearBlockProseLine(trimmed)) return line;

    // Tách câu theo dấu chấm/hỏi/chấm than (không tách giữa chữ số) để lấy tên sao của câu chứa thẻ
    const parts = line.split(/(?<=[.!?])\s+/u);
    const cleanedParts = parts.map((sent) => {
      const starMatch = sent.match(
        new RegExp(
          `(${CH8_STAR_SOURCE})(?:\\s*\\[[^\\]]*\\])?\\s+Hóa\\s+(?:Lộc|Quyền|Khoa|Kỵ)`,
          "u",
        ),
      );
      const sentStar = starMatch ? starMatch[1] : null;

      let s = sent.replace(/\[([^\]]+)\]/gu, (full, inner: string) => {
        if (/^Nguồn:/iu.test(inner.trim())) return full;
        if (!HUA_TERM_RE.test(inner)) return full;
        const bmMatch = inner.match(BAN_MENH_HUA_TAG_RE);
        if (bmMatch) {
          const hua = bmMatch[1];
          extractedBullets.push(
            sentStar ? `${sentStar} (Hóa ${hua})` : `Bản mệnh Hóa ${hua}`,
          );
        }
        return "";
      });

      // Gỡ ngoặc tròn lặp từ trong ra ngoài trên mẫu \([^()]*\)
      let changed = true;
      while (changed) {
        changed = false;
        s = s.replace(/\(([^()]*)\)/gu, (full, inner: string) => {
          if (
            HUA_TERM_RE.test(inner) &&
            !/^\s*trùng\b/iu.test(inner) &&
            !PALACE_NAME_IN_PAREN_RE.test(inner) &&
            !CAN_CHI_IN_PAREN_RE.test(inner) &&
            !LUU_IN_PAREN_RE.test(inner)
          ) {
            changed = true;
            const bmMatch = inner.match(BAN_MENH_HUA_TAG_RE);
            if (bmMatch) {
              const hua = bmMatch[1];
              extractedBullets.push(
                sentStar ? `${sentStar} (Hóa ${hua})` : `Bản mệnh Hóa ${hua}`,
              );
            }
            return "";
          }
          return full;
        });
      }

      return cleanProseSpacing(s);
    });

    return cleanedParts.filter(Boolean).join(" ");
  });

  // Bước 1b (U1): Cắt mệnh đề đuôi chéo Hóa + chuyển xuống gạch + tái gắn nhãn nếu Hóa Y về 0
  const yearHeaderMatch = lines[0]?.match(/^#### Năm (\d{4})\b/);
  const blockYear = yearHeaderMatch ? Number(yearHeaderMatch[1]) : null;
  const HUA_VI_TO_KEY: Record<string, SiHua> = {
    "Lộc": "禄",
    "Quyền": "权",
    "Khoa": "科",
    "Kỵ": "忌",
  };

  interface SentRef {
    lineIdx: number;
    sentIdx: number;
    text: string;
  }
  const lineSentences: string[][] = step1Lines.map((ln) => {
    if (!isYearBlockProseLine(ln.trim())) return [];
    return ln.split(/(?<=[.!?])\s+/u).filter(Boolean);
  });

  const allSents: SentRef[] = [];
  lineSentences.forEach((sents, lineIdx) => {
    sents.forEach((text, sentIdx) => {
      allSents.push({ lineIdx, sentIdx, text });
    });
  });

  const cutCrossHuaTrailingClause = (sent: string): { prefix: string; punct: string; hua: string } | null => {
    const punctMatch = sent.match(/([.!?])$/);
    const punct = punctMatch ? punctMatch[1] : "";
    const body = punctMatch ? sent.slice(0, -1) : sent;

    const commaMatch = body.match(/,\s*trùng\s+(?:bản\s+mệnh\s+)?Hóa\s+(Lộc|Quyền|Khoa|Kỵ)\s*$/iu);
    if (commaMatch && commaMatch.index !== undefined) {
      return {
        prefix: body.slice(0, commaMatch.index).trimEnd(),
        punct,
        hua: commaMatch[1],
      };
    }

    const parenMatch = body.match(/(?:,\s*|\s+)\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*$/u);
    if (parenMatch && parenMatch.index !== undefined) {
      const inner = parenMatch[1];
      const innerHua = inner.match(/trùng\s+(?:bản\s+mệnh\s+)?Hóa\s+(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/iu)
        || (/Hóa\s+(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/iu.test(inner) && /trùng/iu.test(inner) ? inner.match(/Hóa\s+(Lộc|Quyền|Khoa|Kỵ)(?!\p{L})/iu) : null);
      if (innerHua) {
        return {
          prefix: body.slice(0, parenMatch.index).trimEnd(),
          punct,
          hua: innerHua[1],
        };
      }
    }
    return null;
  };

  for (let globalIdx = 0; globalIdx < allSents.length; globalIdx += 1) {
    const ref = allSents[globalIdx];
    const parsed = cutCrossHuaTrailingClause(ref.text);
    if (!parsed) continue;
    const { prefix, punct, hua } = parsed;
    const huaCanon = hua.charAt(0).toUpperCase() + hua.slice(1).toLowerCase();
    const huaLabel = `Hóa ${huaCanon === "Kỵ" || huaCanon === "kỵ" ? "Kỵ" : huaCanon}`;
    const huaRe = new RegExp(`Hóa\\s+${huaCanon}(?!\\p{L})`, "iu");

    // Ca Y == Hóa đầu câu: chỉ cắt khi câu đã chứa Hóa Y ở mệnh đề chính
    const leadHuaMatch = prefix.match(
      new RegExp(`^(${CH8_STAR_SOURCE})(?:\\s*\\[[^\\]]*\\])?\\s+Hóa\\s+(Lộc|Quyền|Khoa|Kỵ)(?!\\p{L})`, "iu"),
    );
    if (leadHuaMatch && leadHuaMatch[2].toLowerCase() === huaCanon.toLowerCase() && !huaRe.test(prefix)) {
      continue;
    }

    // Kiểm tra Hóa Y có còn xuất hiện trong văn xuôi khối sau khi cắt không
    const stillExistsInProse =
      huaRe.test(prefix) ||
      allSents.some((other, idx) => idx !== globalIdx && huaRe.test(other.text));

    let targetCandidate: SentRef | undefined;
    let targetStarVi = "";
    if (!stillExistsInProse) {
      if (blockYear !== null) {
        const siHuaKey = HUA_VI_TO_KEY[huaCanon] ?? HUA_VI_TO_KEY[hua];
        if (siHuaKey) {
          const lnSiHua = getLiuNianSiHua(blockYear);
          const rawStar = lnSiHua.transforms[siHuaKey];
          targetStarVi = translateStarName(rawStar, false);
        }
      }
      if (targetStarVi) {
        const starEsc = targetStarVi.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const starRe = new RegExp(`(?<!\\p{L})${starEsc}(?!\\p{L})`, "u");
        const candidates = allSents.filter(
          (s, idx) => (idx === globalIdx ? starRe.test(prefix) : starRe.test(s.text)),
        );
        targetCandidate =
          candidates.find((s) => /tại\s+(?:Cung\s+)?Lưu/iu.test(s.lineIdx === ref.lineIdx && s.sentIdx === ref.sentIdx ? prefix : s.text)) ??
          candidates[0];
      }
      // Không có câu sao đích và mệnh đề là lần xuất hiện duy nhất của Y -> không cắt
      if (!targetCandidate) {
        continue;
      }
    }

    // Thực hiện cắt + trích mục gạch
    const firstStarMatch = prefix.match(new RegExp(`(${CH8_STAR_SOURCE})`, "u"));
    const bulletItem = firstStarMatch
      ? `${firstStarMatch[1]} (${huaLabel})`
      : `Bản mệnh ${huaLabel}`;
    extractedBullets.push(bulletItem);

    const cutSentence = cleanProseSpacing(`${prefix}${punct}`);
    ref.text = cutSentence;
    lineSentences[ref.lineIdx][ref.sentIdx] = cutSentence;

    // Tái gắn nhãn nếu Hóa Y vừa về 0
    if (!stillExistsInProse && targetCandidate && targetStarVi) {
      const starEsc = targetStarVi.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const insertRe = new RegExp(
        `((?<!\\p{L})${starEsc}(?!\\p{L})(?:\\s*\\[[^\\]]*\\])?)`,
        "u",
      );
      const baseText = targetCandidate.text;
      if (!huaRe.test(baseText)) {
        const relabeled = cleanProseSpacing(baseText.replace(insertRe, `$1 ${huaLabel}`));
        targetCandidate.text = relabeled;
        lineSentences[targetCandidate.lineIdx][targetCandidate.sentIdx] = relabeled;
      }
    }
  }

  // Bước 2: Trung hoà câu lý giải không phải câu mẫu

  const huas = ["Lộc", "Quyền", "Khoa", "Kỵ"] as const;
  const templateIndexByHua = new Map<string, number>();

  for (const x of huas) {
    const huaLabel = `Hóa ${x}`;
    let foundIdx = allSents.findIndex(
      (s) => s.text.includes(huaLabel) && /trùng\s+bản\s+mệnh/iu.test(s.text),
    );
    if (foundIdx === -1) {
      const fallbackRe = new RegExp(
        `${CH8_STAR_SOURCE}(?:\\s*\\[[^\\]]*\\])?\\s+Hóa\\s+${x}\\s+tại\\s+(?:Cung\\s+)?Lưu`,
        "u",
      );
      foundIdx = allSents.findIndex((s) => fallbackRe.test(s.text));
    }
    if (foundIdx !== -1) {
      templateIndexByHua.set(x, foundIdx);
    }
  }

  for (let globalIdx = 0; globalIdx < allSents.length; globalIdx += 1) {
    const ref = allSents[globalIdx];
    let updated = ref.text;
    for (const x of huas) {
      const tmplIdx = templateIndexByHua.get(x);
      if (tmplIdx === undefined || tmplIdx === globalIdx) continue;
      const neutralizeRe = new RegExp(
        `(${CH8_STAR_SOURCE})(\\s*\\[[^\\]]*\\])?\\s+Hóa\\s+${x}(?!\\p{L})`,
        "gu",
      );
      updated = updated.replace(neutralizeRe, "$1$2");
      const biXungRe = new RegExp(
        `(?<!\\p{L})(bị)\\s+Hóa\\s+${x}\\s+(xung\\s+chiếu)(?!\\p{L})`,
        "giu",
      );
      updated = updated.replace(biXungRe, "$1 $2");
      if (globalIdx === tmplIdx + 1) {
        const huaChieuRe = new RegExp(
          `(?<!\\p{L})Hóa\\s+${x}\\s+chiếu(?!\\p{L})`,
          "giu",
        );
        updated = updated.replace(huaChieuRe, (_m, offset: number) =>
          offset === 0 ? "Sao này chiếu" : "sao này chiếu",
        );
      }
    }
    lineSentences[ref.lineIdx][ref.sentIdx] = cleanProseSpacing(updated);
  }

  const finalLines = step1Lines.map((ln, idx) => {
    if (!isYearBlockProseLine(ln.trim())) return ln;
    return lineSentences[idx].filter(Boolean).join(" ");
  });

  if (extractedBullets.length > 0) {
    const BULLET_PREFIX = "- **Bản mệnh Hóa của sao năm**:";
    const existingIdx = finalLines.findIndex((ln) => ln.trim().startsWith(BULLET_PREFIX));
    const existingItems: string[] = [];
    const seenKeys = new Set<string>();
    const pushDedup = (item: string) => {
      const trimmed = item.trim();
      if (!trimmed) return;
      const key = trimmed.replace(/\s+/g, " ").toLowerCase();
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      existingItems.push(trimmed);
    };
    if (existingIdx !== -1) {
      const rawTail = finalLines[existingIdx].trim().slice(BULLET_PREFIX.length).trim();
      for (const part of rawTail.split(";")) {
        pushDedup(part);
      }
    }
    for (const item of extractedBullets) {
      pushDedup(item);
    }
    const mergedLine = `${BULLET_PREFIX} ${existingItems.join("; ")}`;
    if (existingIdx !== -1) {
      finalLines[existingIdx] = mergedLine;
    } else if (!hasExistingBullet) {
      let insertAt = finalLines.length;
      while (insertAt > 0 && finalLines[insertAt - 1].trim() === "") {
        insertAt -= 1;
      }
      finalLines.splice(insertAt, 0, mergedLine);
    }
  }

  return finalLines.join("\n");
}

/**
 * T1: Chuẩn hoá khối `#### Năm YYYY` trong `horizon_5y`.
 */
function normalizeHorizonSectionHeadings(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (const raw of lines) {
    const tr = raw.trim();
    const yearMatch = tr.match(/^(#{2,4}\s*Năm\s+\d{4}(?:\s*\([^)]+\))?)\s*[:–—-]?\s+([A-ZÀ-ỸĐ].+)$/u);
    if (yearMatch) {
      out.push(yearMatch[1].trim(), yearMatch[2].trim());
      continue;
    }
    const secMatch = tr.match(/^((?:#{2,4}\s*)?\d+\.\s*(?:Toàn cảnh|Tổng quan|Bức tranh|Xu thế|Mốc chuyển|Chuyển đại hạn|Đại hạn|Các năm|Năm trọng điểm|Tác động|Cơ hội|Rủi ro|Khuyến nghị|Kết luận|Định hướng)[^:\n]{0,80}?)\s*[:–—]\s+(.+)$/iu);
    if (secMatch) {
      out.push(secMatch[1].trim(), secMatch[2].trim());
      continue;
    }
    out.push(raw);
  }
  return out.join("\n");
}
function normalizeHorizon5yYearBlocks(text: string): string {
  const blockRe = /^#### Năm \d{4}\b[\s\S]*?(?=^#### |^### |(?![\s\S]))/gm;
  return text.replace(blockRe, (block) => processSingleYearBlock(block));
}

function countWordsSimple(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/u).length;
}

function isR02ParagraphBreakLine(trimmed: string, rawLine: string): boolean {
  if (!trimmed) return true;
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("|") ||
    trimmed.startsWith("- ") ||
    rawLine.startsWith("  - ") ||
    /^\d+\.\s+\*\*/.test(trimmed) ||
    trimmed === "---" ||
    trimmed === "***" ||
    trimmed === "___"
  ) {
    return true;
  }
  return false;
}

function isStandaloneAnchorLine(trimmed: string): boolean {
  return trimmed === "***" || trimmed === "---" || trimmed === "___";
}

/**
 * Tách một đoạn văn xuôi thành các câu theo `[.!?…]+`, giữ chặn số (`1.100`).
 */
function splitProseIntoSentencesR02(paragraph: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  const re = /[.!?…]+|(?<!\d):(?=\s|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(paragraph)) !== null) {
    const endIdx = m.index + m[0].length;
    const prevChar = m.index > 0 ? paragraph[m.index - 1] : "";
    const nextChar = endIdx < paragraph.length ? paragraph[endIdx] : "";
    // Chặn số: không ngắt giữa chữ số + "." + chữ số (vd 1.100)
    if (m[0] === "." && /\d/.test(prevChar) && /\d/.test(nextChar)) {
      continue;
    }
    if (m[0] === ":" && /\d/.test(prevChar) && /\d/.test(nextChar)) {
      continue;
    }
    if (isInsideBracketsOrParens(paragraph, m.index)) {
      continue;
    }
    const piece = paragraph.slice(start, endIdx).trim();
    if (piece) {
      sentences.push(piece);
    }
    start = endIdx;
  }
  const tail = paragraph.slice(start).trim();
  if (tail) {
    sentences.push(tail);
  }
  const merged: string[] = [];
  for (const piece of sentences) {
    // B6-fix12h11: a bare conclusion marker piece ("Khuyên:" split at the
    // colon) must stay glued to the following piece; otherwise paragraph
    // chunking can strand the marker at a chunk end (smoke19 QC item 2).
    if (merged.length > 0 && /^(?:Khuyên|Tóm lại|Căn cứ|Căn cứ ngắn):$/iu.test(merged[merged.length - 1])) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${piece}`.trim();
      continue;
    }
    const tagMatch = piece.match(/^(\[Nguồn:[^\]]*\](?:[.!?…]*)?)(?:\s+(.*))?$/iu);
    if (tagMatch && merged.length > 0) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${tagMatch[1]}`.trim();
      if (tagMatch[2]?.trim()) {
        merged.push(tagMatch[2].trim());
      }
    } else {
      merged.push(piece);
    }
  }
  return merged;
}

function splitSingleLongParagraph(
  paraLines: string[],
  anchorWordOffset: number,
): string[] {
  const joined = paraLines.map((l) => l.trim()).join(" ");
  const totalWords = countWordsSimple(joined) + anchorWordOffset;
  if (totalWords <= 120) {
    return paraLines;
  }

  const sents = splitProseIntoSentencesR02(joined);
  if (sents.length <= 1) {
    return paraLines;
  }

  const chunks: string[][] = [];
  let cur: string[] = [];
  let curWords = anchorWordOffset;

  for (let i = 0; i < sents.length; i += 1) {
    const s = sents[i];
    const sw = countWordsSimple(s);
    const hasCitation = /\[Nguồn:/iu.test(s);

    // B6-fix12h19: conclusion/Căn cứ marker sentences always start a new
    // chunk line; joining them onto the previous line inflates the R-03
    // conclusion-line word count (live18 An QC Tóm lại+Khuyên 49w).
    if (cur.length > 0 && /^(?:[-*]\s*)?(?:Tóm lại|Khuyên|Căn cứ|Căn cứ ngắn):/iu.test(s.trim())) {
      chunks.push(cur);
      cur = [s];
      curWords = sw;
      continue;
    }

    if (cur.length === 0) {
      cur.push(s);
      curWords += sw;
      continue;
    }

    if (curWords + sw <= 120) {
      cur.push(s);
      curWords += sw;
      continue;
    }

    // Vượt 120 từ
    if (hasCitation) {
      // Keo trích dẫn: không ngắt ngay trước câu chứa [Nguồn:]
      if (cur.length >= 2) {
        const prev = cur.pop()!;
        chunks.push(cur);
        cur = [prev, s];
        curWords = countWordsSimple(prev) + sw;
      } else {
        cur.push(s);
        curWords += sw;
      }
    } else {
      chunks.push(cur);
      cur = [s];
      curWords = sw;
    }
  }
  if (cur.length > 0) {
    chunks.push(cur);
  }

  if (chunks.length <= 1) {
    return paraLines;
  }

  const result: string[] = [];
  chunks.forEach((chunk, idx) => {
    if (idx > 0) result.push("");
    result.push(chunk.join(" "));
  });
  return result;
}

/**
 * T3: Tách đoạn dài > 120 từ theo định nghĩa R-02.
 */
function splitLongParagraphsR02(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let paraLines: string[] = [];
  let anchorOffsetForNextPara = 0;

  const flushPara = () => {
    if (paraLines.length === 0) return;
    out.push(...splitSingleLongParagraph(paraLines, anchorOffsetForNextPara));
    paraLines = [];
    anchorOffsetForNextPara = 0;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (isStandaloneAnchorLine(trimmed)) {
      flushPara();
      if (out.length > 0 && out[out.length - 1].trim() !== "") {
        out.push("");
      }
      out.push(raw);
      anchorOffsetForNextPara = 1;
      continue;
    }

    if (isR02ParagraphBreakLine(trimmed, raw)) {
      flushPara();
      out.push(raw);
      if (!trimmed) {
        // Giữ anchorOffsetForNextPara nếu dòng trống ngay sau mỏ neo
      } else {
        anchorOffsetForNextPara = 0;
      }
      continue;
    }

    paraLines.push(raw);
  }
  flushPara();

  return out.join("\n");
}

/**
 * Hàm thuần chuẩn hoá thân bài chương theo thứ tự:
 * 1. Canonicalizer tiêu đề cung (nhóm cung)
 * 2. T4 sắp xếp khối cung (nhóm cung)
 * 3. T4 gộp kết luận 2 dòng (nhóm cung)
 * 4. T2 thay thuật ngữ R-05
 * 5. T1 khối năm (horizon_5y)
 * 6. T3 tách đoạn R-02
 */
function resolveDaXianStemVi(dx: DaXian | null, chart: ZiweiChart): string | null {
  if (!dx) return null;
  const mapStem = (raw?: string): string | null => {
    if (!raw) return null;
    const t = raw.trim();
    if (CN_TO_VI_STEM[t]) return CN_TO_VI_STEM[t];
    const found = VI_STEMS.find((v) => v.toLowerCase() === t.toLowerCase());
    return found ?? null;
  };
  const fromSiHua = mapStem(dx.siHua?.stemName);
  if (fromSiHua) return fromSiHua;
  const fromName = mapStem(dx.stemName);
  if (fromName) return fromName;
  if (typeof dx.stemIndex === "number" && dx.stemIndex >= 0 && dx.stemIndex < 10) {
    return VI_STEMS[dx.stemIndex] ?? null;
  }
  if (Array.isArray(chart.palaces) && typeof dx.palaceBranch === "number") {
    const pal = chart.palaces.find((pl) => pl.branch === dx.palaceBranch) ?? chart.palaces[dx.palaceBranch];
    if (pal && typeof pal.stem === "number" && pal.stem >= 0 && pal.stem < 10) {
      return VI_STEMS[pal.stem] ?? null;
    }
  }
  return null;
}

export function resolveDaXianKyTargets(chart?: ZiweiChart): {
  currentPalaceVi: string | null;
  currentChapter: number | null;
  currentAgeRange: string | null;
  currentStem: string | null;
  nextPalaceVi: string | null;
  nextChapter: number | null;
  nextAgeRange: string | null;
  nextStem: string | null;
} {
  if (!chart || !Array.isArray(chart.daXians) || chart.daXians.length === 0) {
    return {
      currentPalaceVi: null,
      currentChapter: null,
      currentAgeRange: null,
      currentStem: null,
      nextPalaceVi: null,
      nextChapter: null,
      nextAgeRange: null,
      nextStem: null,
    };
  }
  const idx =
    typeof chart.currentDaXianIndex === "number" &&
    chart.currentDaXianIndex >= 0 &&
    chart.currentDaXianIndex < chart.daXians.length
      ? chart.currentDaXianIndex
      : -1;
  const cur = idx >= 0 ? chart.daXians[idx] : null;
  const nxt = idx >= 0 && idx + 1 < chart.daXians.length ? chart.daXians[idx + 1] : null;
  const currentPalaceVi = cur ? translatePalaceName(cur.palaceName) : null;
  const nextPalaceVi = nxt ? translatePalaceName(nxt.palaceName) : null;
  const currentAgeRange =
    cur && typeof cur.startAge === "number" && typeof cur.endAge === "number"
      ? `${cur.startAge}–${cur.endAge}`
      : null;
  const nextAgeRange =
    nxt && typeof nxt.startAge === "number" && typeof nxt.endAge === "number"
      ? `${nxt.startAge}–${nxt.endAge}`
      : null;
  return {
    currentPalaceVi,
    currentChapter: currentPalaceVi ? (PALACE_TO_CHAPTER[currentPalaceVi] ?? null) : null,
    currentAgeRange,
    currentStem: resolveDaXianStemVi(cur, chart),
    nextPalaceVi,
    nextChapter: nextPalaceVi ? (PALACE_TO_CHAPTER[nextPalaceVi] ?? null) : null,
    nextAgeRange,
    nextStem: resolveDaXianStemVi(nxt, chart),
  };
}

const KY_PALACE_ALT_NORM = [...ALL_PALACE_NAMES]
  .sort((a, b) => b.length - a.length)
  .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");

const KY_GOVERNING_PALACE_NORM_RE = new RegExp(
  `(?:đóng[^\\n,;]*?tại\\s+(?:cung\\s+)?|chuyển\\s+dịch\\s+vào\\s+cung\\s+|(?:đóng|tọa|ở|tại)\\s+(?:tại\\s+)?(?:cung\\s+)?)(${KY_PALACE_ALT_NORM})(?!\\p{L})`,
  "iu",
);

function normPalaceAliasKy(name: string): string {
  const n = name.trim();
  if (n === "Mệnh") return "Mệnh Cung";
  if (n === "Nô Bộc") return "Giao Hữu";
  return n;
}

const KY_GOVERNING_PALACE_NORM_GLOBAL_RE = new RegExp(
  KY_GOVERNING_PALACE_NORM_RE.source,
  "giu",
);

function repairSingleKyClause(
  clause: string,
  targets: ReturnType<typeof resolveDaXianKyTargets>,
): { text: string; changed: boolean; indeterminate: boolean } {
  const headMatch = clause.match(/((?:Kỳ\s+)?Đại\s+Hạn\s+)(hiện\s+tại|kế\s+tiếp)/iu);
  if (!headMatch) {
    const hasAges = /(\d{1,3})\s*[–-]\s*(\d{1,3})\s*tuổi/u.test(clause);
    return { text: clause, changed: false, indeterminate: hasAges };
  }
  const palMatches = Array.from(clause.matchAll(KY_GOVERNING_PALACE_NORM_GLOBAL_RE));
  const distinctPalaces = Array.from(
    new Set(palMatches.map((m) => normPalaceAliasKy(m[1]).toLowerCase())),
  );
  if (distinctPalaces.length === 0) {
    const hasCurrentLabel = /hiện\s+tại/iu.test(clause);
    const hasNextLabel = /kế\s+tiếp/iu.test(clause);
    if (hasCurrentLabel === hasNextLabel) {
      return { text: clause, changed: false, indeterminate: true };
    }
    if (/(?<!\p{L})(?:so\s+với|khác\s+với|tiếp\s+nối)(?!\p{L})/iu.test(clause)) {
      return { text: clause, changed: false, indeterminate: true };
    }
    const ages = Array.from(clause.matchAll(/(\d{1,3})\s*[–-]\s*(\d{1,3})\s*tuổi/gu)).map(
      (m) => `${m[1]}–${m[2]}`,
    );
    const distinctAges = Array.from(new Set(ages));
    if (distinctAges.length !== 1) {
      return { text: clause, changed: false, indeterminate: true };
    }
    const clauseAge = distinctAges[0];
    if (targets.currentAgeRange && targets.nextAgeRange && targets.currentAgeRange === targets.nextAgeRange) {
      return { text: clause, changed: false, indeterminate: true };
    }
    let agePeriod: "current" | "next" | null = null;
    if (targets.currentAgeRange && clauseAge === targets.currentAgeRange && clauseAge !== targets.nextAgeRange) {
      agePeriod = "current";
    } else if (targets.nextAgeRange && clauseAge === targets.nextAgeRange && clauseAge !== targets.currentAgeRange) {
      agePeriod = "next";
    }
    if (!agePeriod) {
      return { text: clause, changed: false, indeterminate: true };
    }
    const expectedStem = agePeriod === "current" ? targets.currentStem : targets.nextStem;
    const stemMatch = clause.match(/(?:với\s+)?can\s+(Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)(?!\p{L})/iu);
    if (stemMatch && expectedStem && stemMatch[1].toLowerCase() !== expectedStem.toLowerCase()) {
      return { text: clause, changed: false, indeterminate: false };
    }
    const targetLabel = agePeriod === "current" ? "hiện tại" : "kế tiếp";
    let nextClause = clause;
    if (headMatch[2].toLowerCase() !== targetLabel) {
      nextClause = nextClause.replace(
        /((?:Kỳ\s+)?Đại\s+Hạn\s+)(?:hiện\s+tại|kế\s+tiếp)/iu,
        `$1${targetLabel}`,
      );
    }
    return { text: nextClause, changed: nextClause !== clause, indeterminate: false };
  }
  if (distinctPalaces.length !== 1) {
    return { text: clause, changed: false, indeterminate: true };
  }
  const clausePalace = distinctPalaces[0];
  const curPal = targets.currentPalaceVi ? normPalaceAliasKy(targets.currentPalaceVi).toLowerCase() : "";
  const nxtPal = targets.nextPalaceVi ? normPalaceAliasKy(targets.nextPalaceVi).toLowerCase() : "";
  if (curPal && nxtPal && curPal === nxtPal) {
    return { text: clause, changed: false, indeterminate: true };
  }
  let period: "current" | "next" | null = null;
  if (curPal && clausePalace === curPal) {
    period = "current";
  } else if (nxtPal && clausePalace === nxtPal) {
    period = "next";
  }
  if (!period) {
    return { text: clause, changed: false, indeterminate: true };
  }
  const expectedStem = period === "current" ? targets.currentStem : targets.nextStem;
  const expectedAgeRange = period === "current" ? targets.currentAgeRange : targets.nextAgeRange;
  if (!expectedAgeRange) {
    return { text: clause, changed: false, indeterminate: true };
  }
  const stemMatch = clause.match(/(?:với\s+)?can\s+(Giáp|Ất|Bính|Đinh|Mậu|Kỷ|Canh|Tân|Nhâm|Quý)(?!\p{L})/iu);
  if (stemMatch && expectedStem && stemMatch[1].toLowerCase() !== expectedStem.toLowerCase()) {
    return { text: clause, changed: false, indeterminate: false };
  }
  const ages = Array.from(clause.matchAll(/(\d{1,3})\s*[–-]\s*(\d{1,3})\s*tuổi/gu)).map(
    (m) => `${m[1]}–${m[2]}`,
  );
  const distinctAges = Array.from(new Set(ages));
  if (distinctAges.length !== 1) {
    return { text: clause, changed: false, indeterminate: true };
  }

  let nextClause = clause;
  const targetLabel = period === "current" ? "hiện tại" : "kế tiếp";
  if (headMatch[2].toLowerCase() !== targetLabel) {
    nextClause = nextClause.replace(
      /((?:Kỳ\s+)?Đại\s+Hạn\s+)(?:hiện\s+tại|kế\s+tiếp)/iu,
      `$1${targetLabel}`,
    );
  }
  if (distinctAges[0] !== expectedAgeRange) {
    nextClause = nextClause.replace(
      /(\d{1,3})\s*[–-]\s*(\d{1,3})(\s*tuổi)/gu,
      `${expectedAgeRange}$3`,
    );
  }
  return { text: nextClause, changed: nextClause !== clause, indeterminate: false };
}

export function repairDaXianKyLabels(text: string, chart?: ZiweiChart): string {
  if (!text || !chart) return text;
  const targets = resolveDaXianKyTargets(chart);
  if (!targets.currentAgeRange && !targets.nextAgeRange) return text;
  const lines = text.split("\n");
  let changed = false;
  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(">") || trimmed.startsWith("|")) {
      return line;
    }
    if (/^-\s*\*\*Đại\s+hạn/iu.test(trimmed)) return line;
    if (!/Kỳ\s+Đại\s+Hạn/iu.test(line) && !/Đại\s+Hạn\s+(?:hiện\s+tại|kế\s+tiếp)/iu.test(line)) {
      return line;
    }
    const ages = Array.from(line.matchAll(/(\d{1,3})\s*[–-]\s*(\d{1,3})\s*tuổi/gu)).map(
      (m) => `${m[1]}–${m[2]}`,
    );
    const distinctAges = Array.from(new Set(ages));
    if (distinctAges.length === 0) return line;

    if (distinctAges.length !== 1) {
      const parts = line.split(/(,\s+còn\s+|;\s+còn\s+|;\s+|\.\s+)/iu);
      let lineChanged = false;
      const repairedParts = parts.map((part, idx) => {
        if (idx % 2 === 1) return part;
        if (!/(?:Kỳ\s+)?Đại\s+Hạn\s+(?:hiện\s+tại|kế\s+tiếp)/iu.test(part)) return part;
        const res = repairSingleKyClause(part, targets);
        if (res.indeterminate) {
          console.warn("[repairDaXianKyLabels] Giữ nguyên mệnh đề đa khoảng tuổi không xác định được cung/kỳ:", part.trim());
        }
        if (res.changed) lineChanged = true;
        return res.text;
      });
      if (lineChanged) {
        changed = true;
        return repairedParts.join("");
      }
      return line;
    }

    const allPalaces = Array.from(line.matchAll(KY_GOVERNING_PALACE_NORM_GLOBAL_RE)).map((m) =>
      normPalaceAliasKy(m[1]).toLowerCase(),
    );
    const distinctAllPalaces = Array.from(new Set(allPalaces));
    const curPal = targets.currentPalaceVi ? normPalaceAliasKy(targets.currentPalaceVi).toLowerCase() : "";
    const nxtPal = targets.nextPalaceVi ? normPalaceAliasKy(targets.nextPalaceVi).toLowerCase() : "";
    if (
      distinctAllPalaces.length >= 2 &&
      curPal &&
      nxtPal &&
      curPal !== nxtPal &&
      distinctAllPalaces.includes(curPal) &&
      distinctAllPalaces.includes(nxtPal)
    ) {
      return line;
    }

    const splitIdx = line.search(/(?:,|;)\s*còn\s+/iu);
    const headClause = splitIdx >= 0 ? line.slice(0, splitIdx) : line;
    const tailClause = splitIdx >= 0 ? line.slice(splitIdx) : "";
    const headRes = repairSingleKyClause(headClause, targets);
    if (headRes.changed) {
      changed = true;
      return `${headRes.text}${tailClause}`;
    }
    return line;
  });
  return changed ? out.join("\n") : text;
}

export function normalizeChapterBody(
  text: string,
  options?: NormalizeChapterBodyOptions,
): string {
  if (!text) return text;
  let result = text;
  result = result.replace(/\[\[\/?MỤC\s+\d+\]\]/giu, "");
  const isPalaceGroup = isPalaceGroupMode(options);

  if (isPalaceGroup && options?.chart) {
    result = enforceCanonicalPalaceGroupHeadings(result, options.chart);
    result = reorderPalaceGroupBlocks(result, options);
  }
  if (isPalaceGroup) {
    result = mergeTwoLinePalaceConclusions(result);
  }

  result = normalizeTerminologyR05(result);
  result = stripSelfHuaGlossOutsideBrackets(result);
  if (options?.chart) {
    result = repairDaXianKyLabels(result, options.chart);
  }

  if (options?.sectionId === "horizon_5y" || options?.sectionId === "horizon_10y") {
    result = normalizeHorizonSectionHeadings(result);
  }
  if (options?.sectionId === "horizon_5y") {
    result = normalizeHorizon5yYearBlocks(result);
  }

  result = splitLongParagraphsR02(result);
  result = splitInlineBulletListR02(result);
  result = splitLongSentencesR02(result);
  result = splitLongBulletsR02(result);

  return result;
}

/**
 * W4: Tách xác định gạch đầu dòng > 100 từ có >= 2 câu tại ranh giới câu.
 * Không tách gạch chứa [Nguồn:] hoặc "- **Bản mệnh Hóa của sao năm**".
 */

export function splitInlineBulletListR02(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (
      isR02ParagraphBreakLine(trimmed, rawLine) ||
      trimmed.startsWith(">") ||
      trimmed.startsWith("* ") ||
      !trimmed.includes("•")
    ) {
      out.push(rawLine);
      continue;
    }

    let parenDepth = 0;
    let bracketDepth = 0;
    const splitIndices: number[] = [];
    for (let i = 0; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (ch === "(") {
        parenDepth += 1;
        continue;
      }
      if (ch === ")") {
        if (parenDepth > 0) parenDepth -= 1;
        continue;
      }
      if (ch === "[") {
        bracketDepth += 1;
        continue;
      }
      if (ch === "]") {
        if (bracketDepth > 0) bracketDepth -= 1;
        continue;
      }
      if (ch === "•" && parenDepth === 0 && bracketDepth === 0) {
        if (!/\s/u.test(trimmed[i + 1] ?? "")) continue;
        if (i === 0) {
          splitIndices.push(i);
          continue;
        }
        const beforeTrimmed = trimmed.slice(0, i).trimEnd();
        const prevChar = beforeTrimmed.slice(-1);
        if (prevChar === ":" || prevChar === "." || prevChar === "!" || prevChar === "?" || prevChar === "…" || prevChar === ";") {
          splitIndices.push(i);
        }
      }
    }

    if (splitIndices.length === 0) {
      out.push(rawLine);
      continue;
    }

    const lead = trimmed.slice(0, splitIndices[0]).trim();
    if (lead) {
      out.push(lead);
    }
    for (let k = 0; k < splitIndices.length; k += 1) {
      const start = splitIndices[k] + 1;
      const end = k + 1 < splitIndices.length ? splitIndices[k + 1] : trimmed.length;
      const item = trimmed.slice(start, end).trim();
      if (item) {
        out.push(`- ${item}`);
      }
    }
  }
  return out.join("\n");
}

export function splitLongBulletsR02(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const isBullet =
      trimmed.startsWith("- ") ||
      trimmed.startsWith("* ") ||
      /^\d+\.\s+\*\*/u.test(trimmed);
    if (!isBullet) {
      out.push(rawLine);
      continue;
    }
    if (trimmed.startsWith("- **Bản mệnh Hóa của sao năm**")) {
      out.push(rawLine);
      continue;
    }
    const markerMatch = trimmed.match(/^([-*]|\d+\.)\s+(.*)$/u);
    if (!markerMatch) {
      out.push(rawLine);
      continue;
    }
    const firstMarker = `${markerMatch[1]} `;
    const contMarker = markerMatch[1] === "*" ? "* " : "- ";
    const body = markerMatch[2];
    const rawSents = splitProseIntoSentencesR02(body);
    let effectiveRawSents = rawSents;
    let hasLongBulletSent = effectiveRawSents.some((sent) => countVisibleWordsWithoutTags(sent) > 60);
    if (!hasLongBulletSent && countVisibleWordsWithoutTags(trimmed) <= 100) {
      const dotSents = body
        .split(/(?<=[.!?…])\s+/u)
        .map((seg) => seg.trim())
        .filter(Boolean);
      if (dotSents.some((sent) => countVisibleWordsWithoutTags(sent) > 60)) {
        effectiveRawSents = dotSents;
        hasLongBulletSent = true;
      }
    }
    if (countVisibleWordsWithoutTags(trimmed) <= 100 && !hasLongBulletSent) {
      out.push(rawLine);
      continue;
    }
    const splitOriginFlags: boolean[] = [];
    const sents: string[] = [];
    for (const rawSent of effectiveRawSents) {
      if (countVisibleWordsWithoutTags(rawSent) > 60) {
        const parts = splitSingleLongSentenceU4a(rawSent, 0);
        for (let pi = 0; pi < parts.length; pi += 1) {
          sents.push(parts[pi]);
          splitOriginFlags.push(pi > 0);
        }
      } else {
        sents.push(rawSent);
        splitOriginFlags.push(false);
      }
    }
    if (sents.length < 2) {
      out.push(rawLine);
      continue;
    }
    const isDiemDangChuY = /^[-*]\s*(?:\*\*)?Điểm đáng chú ý/iu.test(trimmed);
    const groups: string[][] = [];
    let cur: string[] = [];
    for (let si = 0; si < sents.length; si += 1) {
      const sent = sents[si];
      const mkr = groups.length === 0 ? firstMarker : contMarker;
      const cand = `${mkr}${[...cur, sent].join(" ")}`;
      const canBreakForDiemDangChuY =
        !isDiemDangChuY || groups.length > 0 || CH8_STAR_RE.test(cur.join(" "));
      const shouldBreak =
        cur.length > 0 &&
        canBreakForDiemDangChuY &&
        (countVisibleWordsWithoutTags(cand) > 100 || splitOriginFlags[si]);
      if (shouldBreak) {
        groups.push(cur);
        cur = [sent];
      } else {
        cur.push(sent);
      }
    }
    if (cur.length > 0) {
      groups.push(cur);
    }
    if (groups.length <= 1) {
      out.push(rawLine);
      continue;
    }
    const indent = rawLine.slice(0, rawLine.length - rawLine.trimStart().length);
    for (let i = 0; i < groups.length; i += 1) {
      const mkr = i === 0 ? firstMarker : contMarker;
      out.push(`${indent}${mkr}${groups[i].join(" ")}`);
    }
  }
  return out.join("\n");
}
