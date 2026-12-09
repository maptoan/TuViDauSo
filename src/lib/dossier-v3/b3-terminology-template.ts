/**
 * Mẫu thuật ngữ đời sống cố định cho Phụ lục B3 (Gói B-4).
 * LƯU Ý: Mẫu này chờ Saint duyệt ở B-4, chưa khóa.
 * Không nhúng mẫu này vào nơi khác ngoài builder/endpoint B3.
 */

export interface B3TerminologyEntry {
  term: string;
  explanationVi: string;
}

export interface B3TerminologyTemplate {
  status: "pending-saint-approval";
  version: string;
  noteVi: string;
  entries: readonly B3TerminologyEntry[];
}

export const B3_TERMINOLOGY_TEMPLATE: B3TerminologyTemplate = {
  status: "pending-saint-approval",
  version: "b4-draft-v1",
  noteVi: "Mẫu thuật ngữ B3 đang chờ Saint duyệt ở gói B-4, chưa khóa.",
  entries: [
    {
      term: "Cung",
      explanationVi:
        "Một lĩnh vực của cuộc sống trên lá số, ví dụ cung công việc, cung tiền bạc.",
    },
    {
      term: "Sao chính",
      explanationVi:
        "Sao quan trọng nhất trong một cung, định tính chất chính của lĩnh vực đó.",
    },
    {
      term: "Thế mạnh / thế yếu của sao (độ sáng)",
      explanationVi:
        "Sao phát huy tốt hay kém tùy vị trí. Thế mạnh (miếu, vượng) thì thuận; khá hoặc trung bình thì vừa sức; thế yếu (hãm, bất, nhàn, địa) thì phải nỗ lực nhiều hơn.",
    },
    {
      term: "Hóa Lộc",
      explanationVi: "Điểm thuận lợi, dễ có lộc, dễ hanh thông.",
    },
    {
      term: "Hóa Quyền",
      explanationVi: "Thế chủ động, có tiếng nói và khả năng quyết đoán.",
    },
    {
      term: "Hóa Khoa",
      explanationVi: "Được giúp đỡ, gỡ được rối, có uy tín và sự minh bạch.",
    },
    {
      term: "Hóa Kỵ",
      explanationVi:
        "Điểm dễ vướng, dễ áp lực, cần cẩn thận; không có nghĩa là hỏng việc.",
    },
    {
      term: "Tự hóa",
      explanationVi:
        "Biến động phát sinh ngay từ bên trong cung đó, không cần đợi yếu tố bên ngoài kích hoạt.",
    },
    {
      term: "Chặng vận 10 năm (Đại Hạn)",
      explanationVi:
        "Mỗi giai đoạn 10 năm, một lĩnh vực nổi lên làm trọng tâm chi phối.",
    },
    {
      term: "Vận năm (Lưu Niên)",
      explanationVi:
        "Nhịp biến động của từng năm nằm trong chặng vận 10 năm.",
    },
    {
      term: "Vô chính diệu, mượn sao",
      explanationVi:
        "Cung không có sao chính, cần xem sao từ cung đối diện mượn sang để đánh giá nền tảng.",
    },
    {
      term: "Cung đối diện",
      explanationVi:
        "Hai lĩnh vực đối nhau trên lá số, luôn kéo và ảnh hưởng qua lại với nhau (ví dụ công việc và hôn nhân, tiền bạc và tinh thần).",
    },
  ],
};
