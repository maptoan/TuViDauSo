export const CAN_CU_PREFIX = "Căn cứ:" as const;
export const CAN_CU_NGAN_PREFIX = "Căn cứ ngắn:" as const;

export const CAN_CU_MAX_WORDS = 14 as const;
export const CAN_CU_MAX_LINES_PER_SECTION = 1 as const;
export const CAN_CU_NGAN_MAX_SENTENCES = 1 as const;

export const CAN_CU_LINE_RE = /^Căn cứ:\s*(.+)/u;
export const CAN_CU_NGAN_LINE_RE = /^Căn cứ ngắn:\s*(.+)/u;

export interface CanCuSyntaxSpec {
  readonly prefix: string;
  readonly shortPrefix: string;
  readonly maxWords: number;
  readonly maxLinesPerSection: number;
  readonly shortMaxSentences: number;
  readonly requiredComponents: readonly string[];
  readonly shortRules: string;
}

export const CAN_CU_SYNTAX_SPEC: CanCuSyntaxSpec = {
  prefix: CAN_CU_PREFIX,
  shortPrefix: CAN_CU_NGAN_PREFIX,
  maxWords: CAN_CU_MAX_WORDS,
  maxLinesPerSection: CAN_CU_MAX_LINES_PER_SECTION,
  shortMaxSentences: CAN_CU_NGAN_MAX_SENTENCES,
  requiredComponents: [
    "tên sao hoặc tên cung thật",
    "độ sáng theo ánh xạ 4 mức (thế mạnh / khá / trung bình / thế yếu)",
    "Hóa nếu có (Lộc / Quyền / Khoa / Kỵ, tự hóa)",
  ],
  shortRules:
    "Khối năm dùng tối đa 1 câu Căn cứ ngắn nêu Hóa chi phối (Kỵ, hoặc Song Lộc/Song Kỵ khi có cờ xung hợp); 4 Hóa đầy đủ nằm ở Phụ lục B2.",
} as const;
