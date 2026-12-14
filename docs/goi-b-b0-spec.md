# Gói B-0 — Đóng băng đặc tả hồ sơ v3

Gói B-0 đóng băng đặc tả gồm bảng cung-chương, bảng min/mid/max, ánh xạ độ sáng 9 sang 4, cú pháp dòng Căn cứ, từ điển CL v1 gồm bảng CL-00 hai mục hạt giống, và đặc tả bộ đo.

## Hiệu chuẩn trên mẫu vàng v3

```json
{
  "file": "../goals/t-vi-gemini-key-pool-s-a-l-i-ng-t-lu-ng/files/ho-so-tra-my-v3.html",
  "format": "html",
  "totalWords": 5759,
  "totalSentences": 219,
  "totalSentenceWords": 5527,
  "starPalaceSentenceCount": 38,
  "starPalaceSentenceWords": 1092,
  "starPalaceSentenceWordRatio": 0.1896,
  "starPalaceSentenceCountRatio": 0.1735,
  "starPalaceTokenHits": 81,
  "starPalaceTokenWordRatio": 0.0141,
  "ngramRepeatRatio4": 0.0533,
  "clSlips": {
    "diemCanCanhCount": 3,
    "canCanhVariantCount": 6,
    "loNghiQuaTayCount": 1,
    "khuyenLines": [
      {
        "index": 1,
        "words": 38,
        "preview": "Khuyên: chủ động giao thiệp, đi lại để mở cơ hội; giữ giấy tờ rõ ràng; duy trì q"
      },
      {
        "index": 2,
        "words": 43,
        "preview": "Khuyên: văn bản quan trọng đọc lại một lượt trước khi ký và nhờ người tin cậy đọ"
      },
      {
        "index": 3,
        "words": 29,
        "preview": "Khuyên: nói thẳng sớm trong hôn nhân; lắng nghe con cái và định hướng đạo đức từ"
      },
      {
        "index": 4,
        "words": 47,
        "preview": "Khuyên: quan tâm sức khỏe cha mẹ đều đặn; hợp tác rõ ràng tiền bạc từ đầu; chân "
      },
      {
        "index": 5,
        "words": 30,
        "preview": "Khuyên: chủ động giao thiệp và công tác; đầu tư chỉ dựa trên chuyên môn đã kiểm "
      },
      {
        "index": 6,
        "words": 33,
        "preview": "Khuyên: giữ chắc công việc hiện tại; việc mới chỉ nhận khi văn bản rõ ràng; tiền"
      },
      {
        "index": 7,
        "words": 28,
        "preview": "Khuyên: chuẩn bị quan hệ và hợp tác từ bây giờ; mọi hợp tác rõ tiền bạc bằng văn"
      }
    ]
  }
}
```

## Đối chiếu kỳ vọng

- Cụm "điểm cần canh": kỳ vọng 3 lần — số đo thật `diemCanCanhCount`: 3 (khớp; ngoài ra `canCanhVariantCount`: 6).
- Cụm "lo nghĩ quá tay": kỳ vọng 1 lần — số đo thật `loNghiQuaTayCount`: 1 (khớp).
- Dòng Khuyên: kỳ vọng 38/43/47 từ — số đo thật `khuyenLines` có 7 dòng: dòng 1 = 38 từ, dòng 2 = 43 từ, dòng 3 = 29 từ, dòng 4 = 47 từ, dòng 5 = 30 từ, dòng 6 = 33 từ, dòng 7 = 28 từ (khớp 38/43/47 ở các dòng 1, 2, 4).
- Tổng từ: kỳ vọng quanh 5759 đến 5967 — số đo thật `totalWords`: 5759 (khớp cận dưới; `totalSentenceWords`: 5527).

## File đã tạo

- `src/lib/dossier-v3/brightness-map.ts`
- `src/lib/dossier-v3/can-cu-syntax.ts`
- `src/lib/dossier-v3/chapter-map.ts`
- `src/lib/dossier-v3/cl-dictionaries.ts`
- `src/lib/dossier-v3/measure-spec.ts`
- `src/lib/dossier-v3/word-bands.ts`
- `scripts/measure-dossier-v3.ts`
- `package.json`: `"measure:dossier-v3": "tsx scripts/measure-dossier-v3.ts"`
