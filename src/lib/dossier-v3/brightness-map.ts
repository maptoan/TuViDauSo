/**
 * Ánh xạ độ sáng 9 mức -> 4 mức đời sống (dùng nhất quán cho B1 và dòng Căn cứ).
 * Kiểm chứng tên độ sáng thật trong src/lib/ziwei/vi-i18n.ts (CN_TO_VI_BRIGHTNESS, dòng 153-161);
 * src/lib/ziwei/constants.ts (dòng 108) ghi chú STAR_BRIGHTNESS cũ đã được dọn bỏ và chuyển qua algorithm.ts/vi-i18n.ts.
 */
export type BrightnessLevel9Vi =
  | "Miếu"
  | "Vượng"
  | "Đắc"
  | "Lợi"
  | "Bình"
  | "Bất"
  | "Nhàn"
  | "Hãm"
  | "Địa";

export type BrightnessTier4Vi = "thế mạnh" | "khá" | "trung bình" | "thế yếu";

export const BRIGHTNESS_9_TO_4: Record<BrightnessLevel9Vi, BrightnessTier4Vi> = {
  Miếu: "thế mạnh",
  Vượng: "thế mạnh",
  Đắc: "khá",
  Lợi: "khá",
  Bình: "trung bình",
  Bất: "thế yếu",
  Nhàn: "thế yếu",
  Hãm: "thế yếu",
  Địa: "thế yếu",
} as const;

export const BRIGHTNESS_4_LEVELS: readonly BrightnessTier4Vi[] = [
  "thế mạnh",
  "khá",
  "trung bình",
  "thế yếu",
] as const;
