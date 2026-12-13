export const CL_MODAL_VERBS: readonly string[] = [
  "nên",
  "cần",
  "hãy",
  "đừng",
  "tránh",
  "phải",
  "không nên",
  "khuyến nghị",
  "là bắt buộc",
] as const;

export const CL_ACTION_VERBS: readonly string[] = [
  "ghi",
  "hỏi",
  "kiểm tra",
  "đọc lại",
  "ký",
  "hoãn",
  "đặt",
  "dành",
  "khám",
  "xác nhận",
  "lưu",
  "soát",
  "lập",
  "chia",
  "tách",
  "gửi",
  "hẹn",
  "chốt",
  "dừng",
  "giảm",
  "tăng",
  "ngủ",
  "tập",
  "trao đổi",
  "đối chiếu",
  "xử lý",
  "xếp",
  "kê",
  "trích",
  "giữ lại",
  "rèn luyện",
  "ăn",
  "uống",
  "đi bộ",
  "chạy",
  "bơi",
  "thiền",
  "viết",
  "đọc",
  "gọi",
  "gặp",
  "nộp",
  "thanh toán",
  "tiết kiệm",
  "đầu tư",
  "đo",
  "cân",
  "tiêm",
  "sắp xếp",
  "liệt kê",
  "rà soát",
  "tham vấn",
  "soạn",
  "ký kết",
  "nghe",
  "mang theo",
  "chuyển khoản",
  // B6-fix12h22: concrete verbs readers extracted in live21 CL-06' fails
  "thẩm định",
  "lên lịch",
  "thử nghiệm",
  "kèm",
  "ôn bài",
] as const;

export const CL_ABSTRACT_ATTITUDE_VERBS: readonly string[] = [
  "duy trì",
  "theo dõi",
  "lưu ý",
  "chú ý",
  "phân biệt",
  "cân nhắc",
  "chuẩn bị",
  "tôn trọng",
  "quan tâm",
  "chăm sóc",
  "tận dụng",
  "giữ",
  "chủ động",
  "định hướng",
] as const;

export const CL_PROXY_EXTRA_VERBS: readonly string[] = [
  "đặt lịch ngủ",
  "giải quyết",
  "thương thảo",
  "thống nhất",
  "hợp tác",
  "đi khám",
  "phát triển",
  "cải thiện",
  "quản lý",
  "điều chỉnh",
  "thay đổi",
  "xây dựng",
  "mở rộng",
  "hoàn thành",
  "bắt đầu",
  "tiếp tục",
  "chú trọng",
  "ưu tiên",
  "tập trung",
  "cố gắng",
  "hạn chế",
  "đảm bảo",
  "nâng cao",
  "giữ vững",
  "thực hiện",
  "áp dụng",
  "bố trí",
  "chọn",
  "tìm",
  "làm",
] as const;

export const CL_ABSTRACT_NOUNS: readonly string[] = [
  "áp lực",
  "hòa khí",
  "cân bằng",
  "kỷ luật",
  "tâm tĩnh",
  "nội lực",
  "nhịp sống",
  "sự ổn định",
  "lo nghĩ thái quá",
  "tâm lý",
  "tinh thần",
  "bình an",
  "nền tảng",
  "bước ngoặt",
] as const;

export const CL_LIFE_DOMAIN_NOUNS: readonly string[] = [
  "giấy tờ",
  "văn bản",
  "tiền",
  "quỹ",
  "sức khỏe",
  "giấc ngủ",
  "hợp đồng",
  "tài khoản",
  "hóa đơn",
  "sổ sách",
  "lịch",
  "ngày",
  "tuần",
  "tháng",
  "giờ",
  "bác sĩ",
  "bệnh viện",
  "nhà cửa",
  "đất đai",
  "lương",
  "thưởng",
  "nợ",
  "thuế",
  "bảo hiểm",
  "biên bản",
  "chữ ký",
  "hạn chót",
  "người thân",
  "cha mẹ",
  "con cái",
  "vợ chồng",
  "đối tác",
  "đồng nghiệp",
  "công việc",
  "điều khoản",
  "biên nhận",
  "dự án",
] as const;

// Một nguồn từ điển cho lint CL-03 và validate structured-output Gói C:
// mục kiểm tra văn bản/hợp đồng + thời lượng sức khỏe. clarity-gate và
// structured-cl cùng đọc hai hằng này, không nhân bản danh sách.
export const CL_DOC_CHECK_ITEMS: readonly string[] = [
  "số tiền",
  "tiền",
  "hạn chót",
  "hạn",
  "ngày",
  "điều kiện rút lui",
  "điều kiện",
  "người ký",
  "chữ ký",
  "trách nhiệm",
  "mốc",
  "số lượng",
  "giá",
  "người liên quan",
] as const;

export const CL_HEALTH_DURATION_RE: RegExp = new RegExp(
  "(?:(?:\\d+|(?<!\\p{L})(?:một trăm|hai trăm|năm trăm|mười lăm|hai mươi|ba mươi|bốn mươi|năm mươi|sáu mươi|bảy mươi|tám mươi|chín mươi|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)(?!\\p{L}))\\s*(?:phút|giờ|ngày|tuần|tháng|năm|lần)|mỗi\\s+(?:ngày|tuần|tháng|năm|sáng|tối)|hàng\\s+(?:ngày|tuần|tháng|năm)|thứ\\s+(?:Hai|Ba|Tư|Năm|Sáu|Bảy)|Chủ\\s+Nhật|tùy sức khỏe|theo hướng dẫn bác sĩ)",
  "iu",
);

export const CL_OPPOSITION_PAIRS: readonly string[] = [
  "việc cần quyết ngay/việc có thể chờ",
  "việc lớn/việc nhỏ",
  "nhanh/chắc chắn",
  "thuận/vướng",
] as const;

export const CL_QUANTITY_WORDS: readonly string[] = [
  "lớn",
  "nhiều",
  "kỹ",
  "đáng kể",
  "rõ rệt",
] as const;

export const CL_COMPARISON_WORDS: readonly string[] = [
  "kỹ hơn",
  "tốt hơn",
  "nhiều hơn",
] as const;

export const CL08_METAPHORS: readonly string[] = [
  "giằng co",
  "va chạm",
  "mở vận",
  "sóng gió",
] as const;

// ─── Gói C C-2: CL-08 cổng chặn theo đặc tả L1–L8 (Saint ratify 00:40
// 13/12/2026, PANEL-C2.md mục 5; panel thi công PANEL-C2-THICONG.md).
// Từ điển riêng cho CL-08: không sửa CL_LIFE_DOMAIN_NOUNS dùng chung để
// tránh hồi quy CL-01..07/proxy/C-S1. Ba vai tách riêng: miền, hướng,
// biểu hiện. Một token miền/hướng đơn độc không tự chứng minh biểu hiện
// (panel thi công, phát hiện Cao 1): danh từ miền trừu tượng (tài chính,
// quan hệ, gia đình...) không nằm trong tập biểu hiện; động từ hành động
// chỉ tính khi kèm đối tượng cụ thể trong cùng cửa sổ câu.
export const CL08_DOMAIN_NOUNS: readonly string[] = [
  ...CL_LIFE_DOMAIN_NOUNS,
  "tài chính",
  "gia đình",
  "gia đạo",
  "sự nghiệp",
  "quan hệ",
  "tài sản",
  "điền sản",
  "kinh doanh",
  "cơ hội",
  "nguồn lực",
  "tâm lý",
  "tinh thần",
  "chi tiêu",
  "thu nhập",
  "nhà",
  "đất",
  "hôn nhân",
  "uy tín",
  "hợp tác",
  "đầu tư",
  "dòng tiền",
  "môi trường sống",
  "không gian sống",
  "nhịp sống",
  "tiền bạc",
  "nghề nghiệp",
  "giao tiếp",
  "thể lực",
  "nội lực",
] as const;

// Dấu hiệu hướng/trạng thái biến chuyển (L1). Cụm đa nghĩa dùng dạng có
// ngữ cảnh: «mở» chỉ tính trong mở trục/mở ra/mở rộng/mở cơ hội/mở hướng;
// «chuyển» chỉ trong cụm chuyển hướng đời sống, không tính chuyển cung
// kỹ thuật đứng một mình; không có «hợp»/«kỵ» đơn độc (tránh Hóa Kỵ).
export const CL08_DIRECTION_MARKERS: readonly string[] = [
  "mở trục",
  "mở ra",
  "mở rộng",
  "mở cơ hội",
  "mở hướng",
  "thu hẹp",
  "tăng lên",
  "giảm xuống",
  "suy giảm",
  "khởi sắc",
  "chững lại",
  "đảo chiều",
  "biến chuyển",
  "biến động",
  "chuyển dần",
  "chuyển sang",
  "chuyển đổi",
  "chuyển hướng",
  "chuyển giao",
  "dịch chuyển",
  "thuận lợi",
  "khó khăn",
  "áp lực",
  "ổn định",
  "gắn kết",
  "bất đồng",
  "thăng tiến",
  "hai mặt",
  "thích ứng",
  "trọng tâm",
  "xoay quanh",
  "đường hướng",
  "phát sinh",
  "đối mặt",
  "vượt qua",
  "quay trở về",
  "trở thành",
  "hướng ngoại",
  "hướng nội",
  "trải qua",
  "thử thách",
  "tạo động lực",
  "giữ ổn định",
  "củng cố",
  "mạo hiểm",
  "khép lại",
  "khép chặng",
  "mở tiền",
  "phòng thủ",
  "tích lũy",
  "thất thường",
  "căng thẳng",
  "mệt mỏi",
] as const;

// Biểu hiện quan sát được (L1/L4): sự kiện/trạng thái đời sống cụ thể hoặc
// đối tượng vật chất/tài chính cụ thể. Không gồm danh từ miền trừu tượng
// đứng một mình (tài chính, quan hệ, gia đình, cơ hội, nguồn lực, tâm lý,
// tinh thần, sự nghiệp, uy tín) và không gồm «phát triển», «thử thách»,
// «động lực», «nội lực» một mình.
export const CL08_MANIFESTATION_MARKERS: readonly string[] = [
  "chi tiêu",
  "thu nhập",
  "khoản phát sinh",
  "khoản chi",
  "dòng tiền",
  "quỹ dự phòng",
  "tài sản cố định",
  "nhà cửa",
  "đất đai",
  "mua nhà",
  "bán nhà",
  "nhà đất",
  "môi trường sống",
  "không gian sống",
  "áp lực chi tiêu",
  "áp lực tâm lý",
  "thăng tiến",
  "đầu tư",
  "giao thiệp",
  "đi lại",
  "dịch chuyển",
  "công tác",
  "thị phi",
  "bất đồng",
  "gắn kết",
  "hỗ trợ nhau",
  "hiểu lầm",
  "mất ngủ",
  "khám sức khỏe",
  "giấy tờ",
  "hợp đồng",
  "sổ sách",
  "hóa đơn",
  "tài khoản",
  "biên bản",
  "chữ ký",
  "bệnh viện",
  "bác sĩ",
  "giấc ngủ",
  "chuyển việc",
  "nghỉ việc",
  "kết hôn",
  "sinh con",
  "kiếm tiền",
  "mâu thuẫn",
  "tranh chấp",
  "tiền vào",
  "tiền ra",
  "quỹ",
  "nợ",
  "lương",
  "thuế",
  "bảo hiểm",
] as const;

// Động từ biểu hiện: chỉ tính khi kèm đối tượng miền cụ thể trong tối đa
// 6 từ tiếp theo (kiểm tra trong clarity-gate), không tính đứng một mình.
export const CL08_MANIFESTATION_VERBS: readonly string[] = [
  ...CL_ACTION_VERBS,
  "củng cố",
  "triển khai",
  "chăm sóc",
  "hỗ trợ",
  "hàn gắn",
  "giao thiệp",
  "công tác",
] as const;

// ─── CL-08-B (Saint chốt hướng b 00:19 14/12/2026, đăng ký bổ sung
// DANG-KY-BO-SUNG-C3-CL08-B mục 1.2–1.3): ngân hàng biểu hiện đóng theo
// miền, render xác định 0 lượt LLM. Mỗi mục là mệnh đề kênh quan sát ở cấp
// miền khái quát đúng miền câu gốc: cấm kênh con hẹp hơn miền gốc, sự kiện
// cụ thể, chữ số, sao/cung/Hóa/năm/tuổi, modal tư vấn, từ hướng/dự báo,
// dấu chấm phẩy/hai chấm; mở đầu bằng cụm liên kết governing. Nhóm miền
// phân hoạch CL08_DOMAIN_NOUNS (trừ đơn vị thời gian trần ngày/tuần/tháng/
// giờ — không phải miền đời sống, không tính khi xác định miền câu gốc).
export interface Cl08BankDomain {
  readonly domainId: string;
  readonly label: string;
  readonly nouns: readonly string[];
  readonly variants: readonly string[];
}

export const CL08_BANK_TIME_NOUNS: readonly string[] = [
  "ngày",
  "tuần",
  "tháng",
  "giờ",
] as const;

export const CL08_BANK_DOMAINS: readonly Cl08BankDomain[] = [
  {
    domainId: "cong_viec",
    label: "công việc",
    nouns: [
      "công việc", "sự nghiệp", "nghề nghiệp", "dự án", "kinh doanh",
      "đồng nghiệp", "lịch", "hạn chót", "cơ hội",
    ],
    variants: [
      "Điều này biểu hiện ở công tác và dự án trong công việc.",
      "Việc này hiện rõ khi đương số triển khai dự án trong công việc.",
      "Năm này, dấu vết nằm ở công tác cùng đồng nghiệp và dự án.",
      "Giai đoạn này, đương số gặp đồng nghiệp quanh dự án và công việc.",
    ],
  },
  {
    domainId: "tai_chinh",
    label: "tài chính",
    nouns: [
      "tiền", "quỹ", "tài khoản", "hóa đơn", "lương", "thưởng", "nợ",
      "thuế", "bảo hiểm", "tài chính", "tài sản", "nguồn lực", "chi tiêu",
      "thu nhập", "đầu tư", "dòng tiền", "tiền bạc",
    ],
    variants: [
      "Điều này biểu hiện ở chi tiêu và thu nhập trong tài chính.",
      "Việc này hiện rõ qua dòng tiền, quỹ dự phòng và tài khoản.",
      "Năm này, dấu vết nằm ở khoản chi, lương và tiền bạc.",
      "Chặng này, dấu vết nằm ở tiền vào, tiền ra và quỹ dự phòng.",
    ],
  },
  {
    domainId: "quan_he",
    label: "quan hệ",
    nouns: ["quan hệ", "đối tác", "uy tín", "hợp tác", "giao tiếp"],
    variants: [
      "Điều này biểu hiện ở giao thiệp và hỗ trợ nhau trong quan hệ.",
      "Việc này hiện rõ khi đương số trao đổi với đối tác trong quan hệ.",
      "Năm này, dấu vết nằm ở giao thiệp cùng đối tác và hợp tác.",
      "Giai đoạn này, đương số gặp đối tác và giữ giao tiếp trong quan hệ.",
    ],
  },
  {
    domainId: "suc_khoe",
    label: "sức khỏe",
    nouns: [
      "sức khỏe", "giấc ngủ", "bác sĩ", "bệnh viện", "tâm lý", "tinh thần",
      "nhịp sống", "thể lực", "nội lực",
    ],
    variants: [
      "Điều này hiện rõ qua chăm sóc sức khỏe và thể lực.",
      "Việc này biểu hiện khi chăm sóc sức khỏe cùng thể lực và tinh thần.",
      "Năm này, đương số đo thể lực và chăm sóc tinh thần cùng sức khỏe.",
      "Chặng này, đương số ăn uống cùng nhịp sống và chăm sóc sức khỏe.",
    ],
  },
  {
    domainId: "gia_dinh",
    label: "gia đình",
    nouns: [
      "người thân", "cha mẹ", "con cái", "vợ chồng", "gia đình", "gia đạo",
      "hôn nhân",
    ],
    variants: [
      "Điều này hiện rõ khi đương số chăm sóc người thân trong gia đình.",
      "Việc này biểu hiện ở hỗ trợ nhau giữa người thân và gia đình.",
      "Năm này, đương số gặp cha mẹ, con cái và người thân trong gia đình.",
      "Giai đoạn này, dấu vết nằm ở hỗ trợ nhau cùng cha mẹ, con cái và gia đình.",
    ],
  },
  {
    domainId: "nha_dat",
    label: "nhà đất",
    nouns: [
      "nhà cửa", "đất đai", "điền sản", "nhà", "đất", "môi trường sống",
      "không gian sống",
    ],
    variants: [
      "Điều này biểu hiện ở nhà cửa, đất đai và môi trường sống.",
      "Việc này hiện rõ qua không gian sống cùng nhà cửa và đất đai.",
      "Năm này, dấu vết nằm ở môi trường sống, nhà và đất.",
    ],
  },
  {
    domainId: "van_ban",
    label: "văn bản",
    nouns: [
      "giấy tờ", "văn bản", "hợp đồng", "sổ sách", "biên bản", "chữ ký",
      "điều khoản", "biên nhận",
    ],
    variants: [
      "Điều này biểu hiện ở giấy tờ, hợp đồng và sổ sách.",
      "Việc này hiện rõ qua biên bản, chữ ký và điều khoản.",
      "Chặng này, đương số ghi giấy tờ, văn bản và biên nhận.",
    ],
  },
] as const;

export const CL08_BANK_DOMAIN_IDS: readonly string[] = CL08_BANK_DOMAINS.map(
  (d) => d.domainId,
);

/** Trần cứng câu chèn ngân hàng CL-08-B (đăng ký mục 1.2). */
export const CL08_BANK_MAX_PER_CHAPTER = 3;
export const CL08_BANK_MAX_PER_DOSSIER = 9;

/**
 * indicatorId enum chu kỳ mới Gói C (panel 5 biểu quyết mục 4): toàn bộ
 * biến thể ngân hàng dạng `domainId#idx`, model chọn cho domain_enum,
 * validator kiểm thuộc miền + chưa dùng, sai thì fallback hash xác định.
 */
export const CL08_INDICATOR_IDS: readonly string[] = CL08_BANK_DOMAINS.flatMap(
  (d) => d.variants.map((_, idx) => d.domainId + "#" + idx),
);

/** Trần cứng cắt câu CL-08 chu kỳ mới (panel mục 1): 3/chương, 9/lá. */
export const CL08_CUT_MAX_PER_CHAPTER = 3;
export const CL08_CUT_MAX_PER_DOSSIER = 9;

// Tiền tố tiêu đề mục thuần cấu trúc dính đầu câu (L3): cắt đúng cụm tiêu
// đề, phần nhận định còn lại vẫn kiểm.
export const CL08_HEADING_PREFIXES: readonly string[] = [
  "Nền Tảng Tính Cách Và Xu Hướng Đời Sống",
  "Nền tảng tính cách và xu hướng đời sống",
] as const;

export const CL01_OPENING_FRAMES: readonly string[] = [
  "điểm cần lưu ý là",
  "điều cần lưu ý là",
  "cần chú ý",
  "cần lưu tâm",
  "điểm cần canh",
] as const;

export const CL02_DEFINITION_EXCLUSIONS: readonly string[] = [
  "là sao",
  "chủ về",
  "tức là",
] as const;

export type Cl00MatchType = "literal" | "regex" | "verb_class";

export interface Cl00CapitalizedVariant {
  readonly pattern: string;
  readonly replacement: string;
}

export interface Cl00RegressionCase {
  readonly input: string;
  readonly expected: string;
}

export interface Cl00ReplacementEntry {
  readonly id: string;
  readonly forbidden: string;
  readonly replacement: string;
  readonly matchType: Cl00MatchType;
  readonly scope: "main_body";
  readonly capitalizedVariant?: Cl00CapitalizedVariant;
  readonly reason: string;
  readonly mustReplaceCase: Cl00RegressionCase;
  readonly mustPreserveCase: Cl00RegressionCase;
}

export const CL00_REPLACEMENTS: readonly Cl00ReplacementEntry[] = [
  {
    id: "CL00-01",
    forbidden: "điểm cần canh(?=\\s+(là|của)\\b)",
    replacement: "điểm cần lưu ý",
    matchType: "regex",
    scope: "main_body",
    capitalizedVariant: {
      pattern: "Điểm cần canh(?=\\s+(là|của)\\b)",
      replacement: "Điểm cần lưu ý",
    },
    reason:
      "Đính chính từ vựng Saint 10/12/2026: thay cụm mở đầu \"điểm cần canh là/của\" bằng \"điểm cần lưu ý\"; họ \"cần canh\" còn lại xử lý qua CL-01/CL-02.",
    mustReplaceCase: {
      input: "Điểm cần canh là chi tiêu bất ngờ.",
      expected: "Điểm cần lưu ý là chi tiêu bất ngờ.",
    },
    mustPreserveCase: {
      input: "Cần canh hòa khí trong nhà.",
      expected: "Cần canh hòa khí trong nhà.",
    },
  },
  {
    id: "CL00-02",
    forbidden: "(lo nghĩ|suy nghĩ|nghĩ) quá tay",
    replacement: "$1 thái quá",
    matchType: "verb_class",
    scope: "main_body",
    capitalizedVariant: {
      pattern: "(Lo nghĩ|Suy nghĩ|Nghĩ) quá tay",
      replacement: "$1 thái quá",
    },
    reason:
      "Đính chính từ vựng Saint 10/12/2026: \"lo nghĩ quá tay\" là diễn đạt sai, chuẩn hóa thành \"lo nghĩ thái quá\".",
    mustReplaceCase: {
      input: "Đương số dễ lo nghĩ quá tay về việc cũ.",
      expected: "Đương số dễ lo nghĩ thái quá về việc cũ.",
    },
    mustPreserveCase: {
      input: "Tránh dồn sức quá tay trong một tuần.",
      expected: "Tránh dồn sức quá tay trong một tuần.",
    },
  },
] as const;
