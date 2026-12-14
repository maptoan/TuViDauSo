import type { DossierV3ChapterId } from "./chapter-map.ts";

export interface WordBand {
  readonly min: number;
  readonly mid: number;
  readonly max: number;
}

export const DOSSIER_V3_WORD_BANDS: Record<DossierV3ChapterId, WordBand> = {
  quick_conclusion: { min: 350, mid: 400, max: 450 },
  chapter_1: { min: 600, mid: 700, max: 800 },
  chapter_2: { min: 700, mid: 800, max: 900 },
  chapter_3: { min: 650, mid: 750, max: 850 },
  chapter_4: { min: 600, mid: 700, max: 800 },
  chapter_5: { min: 450, mid: 550, max: 650 },
  chapter_6: { min: 450, mid: 550, max: 650 },
  chapter_7: { min: 700, mid: 800, max: 900 },
  chapter_8: { min: 300, mid: 400, max: 500 },
} as const;

export const DOSSIER_V3_TOTAL_MIN_WORDS = 5500 as const;
export const DOSSIER_V3_TOTAL_MID_WORDS = 5650 as const;
export const DOSSIER_V3_TOTAL_MAX_WORDS = 6500 as const;
