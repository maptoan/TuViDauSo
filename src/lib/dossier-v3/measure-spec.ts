import { PALACE_NAMES_ORDER } from "../ziwei/constants.ts";
import { CN_TO_VI_PALACE, CN_TO_VI_STAR } from "../ziwei/vi-i18n.ts";

export const MEASURE_TARGET_SECTION = "main_body" as const;
export const INCLUDE_CAN_CU_IN_RATIO = true as const;
export const EXCLUDE_HEADINGS_FROM_SENTENCE_RATIO = true as const;
export const NGRAM_REPEAT_SIZE = 4 as const;
export const MAX_STAR_PALACE_WORD_RATIO = 0.18 as const;

export const PALACE_TOKENS_VI: readonly string[] = Array.from(
  new Set([
    ...PALACE_NAMES_ORDER.map((cn) => CN_TO_VI_PALACE[cn] ?? cn),
    ...Object.values(CN_TO_VI_PALACE),
    "Nô Bộc",
  ])
).sort((a, b) => b.length - a.length);

export const STAR_TOKENS_VI: readonly string[] = Array.from(
  new Set(Object.values(CN_TO_VI_STAR))
).sort((a, b) => b.length - a.length);

export const STAR_PALACE_TOKENS_VI: readonly string[] = Array.from(
  new Set([...STAR_TOKENS_VI, ...PALACE_TOKENS_VI])
).sort((a, b) => b.length - a.length);

export const HEADING_LINE_RE = /^#{1,6}\s+/u;

export function countWords(text: string): number {
  const normalized = text.normalize("NFC").trim();
  if (!normalized) return 0;
  return normalized.split(/\s+/u).filter(Boolean).length;
}

export function isHeadingLine(line: string): boolean {
  const trimmed = line.normalize("NFC").trim();
  if (!trimmed) return false;
  if (HEADING_LINE_RE.test(trimmed)) return true;
  if (/^Chương\s+\d+\s*[—–-]/u.test(trimmed)) return true;
  if (/^Kết Luận Nhanh$/u.test(trimmed)) return true;
  if (/^\d+\.\s+/u.test(trimmed) && !/[.!?…]$/u.test(trimmed) && countWords(trimmed) <= 14) {
    return true;
  }
  return false;
}

export function splitSentences(text: string): string[] {
  const normalized = text.normalize("NFC").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const sentences: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (EXCLUDE_HEADINGS_FROM_SENTENCE_RATIO && isHeadingLine(line)) continue;

    const parts = line.split(/(?<=[.!?…])\s+/u);
    for (const part of parts) {
      const cleaned = part.trim();
      if (cleaned) sentences.push(cleaned);
    }
  }

  return sentences;
}

export function computeNgramRepeatRatio(text: string, n: number = NGRAM_REPEAT_SIZE): number {
  const normalized = text.normalize("NFC").toLowerCase().trim();
  if (!normalized || n <= 0) return 0;
  const words = normalized.split(/\s+/u).filter(Boolean);
  if (words.length < n) return 0;

  const totalNgrams = words.length - n + 1;
  const counts = new Map<string, number>();
  for (let i = 0; i < totalNgrams; i += 1) {
    const gram = words.slice(i, i + n).join(" ");
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }

  let repeatedOccurrences = 0;
  for (const count of counts.values()) {
    if (count > 1) {
      repeatedOccurrences += count - 1;
    }
  }

  return Number((repeatedOccurrences / totalNgrams).toFixed(4));
}
