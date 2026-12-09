export type DossierV3ChapterId =
  | "quick_conclusion"
  | "chapter_1"
  | "chapter_2"
  | "chapter_3"
  | "chapter_4"
  | "chapter_5"
  | "chapter_6"
  | "chapter_7"
  | "chapter_8";

export type DossierV3ChapterKind = "palace_group" | "horizon" | "dependent";

export interface DossierV3ChapterSpec {
  id: DossierV3ChapterId;
  order: number;
  title: string;
  kind: DossierV3ChapterKind;
  palaces: readonly string[];
  notes: string;
  isDependent: boolean;
  sourceChapters?: readonly DossierV3ChapterId[];
}

export const DOSSIER_V3_CHAPTER_MAP: readonly DossierV3ChapterSpec[] = [
  {
    id: "quick_conclusion",
    order: 0,
    title: "Kết Luận Nhanh",
    kind: "dependent",
    palaces: [],
    notes: "Chương phụ thuộc, sinh sau cùng từ văn bản 8 chương; thay thế bản tóm tắt xác định hiện có.",
    isDependent: true,
    sourceChapters: [
      "chapter_1",
      "chapter_2",
      "chapter_3",
      "chapter_4",
      "chapter_5",
      "chapter_6",
      "chapter_7",
      "chapter_8",
    ],
  },
  {
    id: "chapter_1",
    order: 1,
    title: "Tổng Quan Mệnh Cục",
    kind: "palace_group",
    palaces: ["Mệnh Cung", "Thân Cung", "Phúc Đức"],
    notes: "Cung Mệnh luận ở chương 1 (không tách mục Mệnh riêng ở chương 2), kèm Thân Cung và trục Phúc Đức.",
    isDependent: false,
  },
  {
    id: "chapter_2",
    order: 2,
    title: "Công Việc, Tiền Bạc và Di Chuyển",
    kind: "palace_group",
    palaces: ["Quan Lộc", "Tài Bạch", "Điền Trạch", "Thiên Di"],
    notes: "Điền Trạch lồng trong mục Tài Bạch; không có mục Cung Mệnh riêng.",
    isDependent: false,
  },
  {
    id: "chapter_3",
    order: 3,
    title: "Gia Đạo và Nội Lực",
    kind: "palace_group",
    palaces: ["Phu Thê", "Tử Nữ", "Phúc Đức"],
    notes: "Luận hôn nhân, con cái, nội lực và phúc nhà theo trục gia đạo.",
    isDependent: false,
  },
  {
    id: "chapter_4",
    order: 4,
    title: "Quan Hệ và Sức Khỏe",
    kind: "palace_group",
    palaces: ["Phụ Mẫu", "Huynh Đệ", "Giao Hữu", "Tật Ách"],
    notes: "Huynh Đệ và Giao Hữu gộp chung mục quan hệ ngang hàng; Tật Ách luận sức khỏe.",
    isDependent: false,
  },
  {
    id: "chapter_5",
    order: 5,
    title: "Vận Hạn Năm Hiện Tại",
    kind: "horizon",
    palaces: [],
    notes: "Năm hiện tại = năm dương lịch tại thời điểm sinh hồ sơ (neo thời gian động, không đóng cứng).",
    isDependent: false,
  },
  {
    id: "chapter_6",
    order: 6,
    title: "Vận Hạn Năm Kế",
    kind: "horizon",
    palaces: [],
    notes: "Năm kế = năm hiện tại + 1 (neo thời gian động).",
    isDependent: false,
  },
  {
    id: "chapter_7",
    order: 7,
    title: "Giai Đoạn Năm +2…+9 và Mốc Chuyển Đại Hạn",
    kind: "horizon",
    palaces: [],
    notes: "Các năm +2…+9; mốc chuyển đại hạn lấy từ daXianTransitions; nếu không có chuyển hạn trong cửa sổ thì luận Đại Hạn đang chạy và định hướng Đại Hạn kế ngoài cửa sổ.",
    isDependent: false,
  },
  {
    id: "chapter_8",
    order: 8,
    title: "Việc Nên Làm và Điều Cần Nhớ",
    kind: "dependent",
    palaces: [],
    notes: "Checklist hành động, chương phụ thuộc sinh từ chương 1–7.",
    isDependent: true,
    sourceChapters: [
      "chapter_1",
      "chapter_2",
      "chapter_3",
      "chapter_4",
      "chapter_5",
      "chapter_6",
      "chapter_7",
    ],
  },
] as const;

export const DOSSIER_V3_PALACE_TO_CHAPTER: Record<string, readonly DossierV3ChapterId[]> = {
  "Mệnh Cung": ["chapter_1"],
  "Thân Cung": ["chapter_1"],
  "Quan Lộc": ["chapter_2"],
  "Tài Bạch": ["chapter_2"],
  "Điền Trạch": ["chapter_2"],
  "Thiên Di": ["chapter_2"],
  "Phu Thê": ["chapter_3"],
  "Tử Nữ": ["chapter_3"],
  "Phúc Đức": ["chapter_1", "chapter_3"],
  "Phụ Mẫu": ["chapter_4"],
  "Huynh Đệ": ["chapter_4"],
  "Giao Hữu": ["chapter_4"],
  "Tật Ách": ["chapter_4"],
} as const;
