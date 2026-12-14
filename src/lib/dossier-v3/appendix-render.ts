/**
 * Module trình bày Phụ lục kỹ thuật B1–B4 (client, Gói B-4).
 * Hỗ trợ xuất Markdown và HTML tối thiểu an toàn (escape mọi chuỗi dữ kiện).
 * Chưa gắn vào modal (B-5 gắn).
 */

import type { DossierAppendixPayload } from "./appendix-builders.ts";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeMdCell(raw: string): string {
  return raw.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function renderAppendixMarkdown(appendix: DossierAppendixPayload): string {
  const lines: string[] = [];
  lines.push("## Phụ lục tra cứu kỹ thuật");
  lines.push("");
  lines.push(
    "Phần này dành cho người muốn kiểm chứng lá số. Đương số không cần đọc phần này để hiểu kết luận ở phần chính.",
  );
  lines.push("");

  // B1
  lines.push("### B1. Lá số 12 cung (tóm tắt tra cứu)");
  lines.push("");
  lines.push(
    "Chú thích độ sáng: [thế mạnh] = sao phát huy tốt; [khá] = phát huy khá; [trung bình]; [thế yếu] = sao phát huy kém, phải nỗ lực hơn.",
  );
  lines.push("");
  lines.push(
    "| Cung (Can Chi) | Sao chính & Hóa bản mệnh | Mượn sao & Tự hóa | Sao phụ | Chặng vận 10 năm |",
  );
  lines.push("| --- | --- | --- | --- | --- |");
  for (const row of appendix.b1.rows) {
    const badges: string[] = [];
    if (row.isMingGong) badges.push("Mệnh");
    if (row.isShenGong) badges.push("Thân");
    const badgeStr = badges.length > 0 ? " [" + badges.join(" · ") + "]" : "";
    const palaceCell = row.palaceNameVi + " (" + row.ganZhiVi + ")" + badgeStr;

    const majorCell =
      row.majorStars.length > 0
        ? row.majorStars.map((s) => s.displayText).join("; ")
        : "Vô chính diệu";

    const noteParts: string[] = [];
    if (row.isEmptyPalace && row.borrowedNoteVi) {
      noteParts.push(row.borrowedNoteVi);
    }
    if (row.selfSihuaList.length > 0) {
      noteParts.push(row.selfSihuaList.map((x) => x.displayText).join(", "));
    }
    const noteCell = noteParts.length > 0 ? noteParts.join("; ") : "—";

    const minorCell =
      row.minorAndAuxStarsVi.length > 0
        ? row.minorAndAuxStarsVi.join(", ")
        : "—";

    const dxCell = row.daXianAgeRangeVi
      ? row.daXianAgeRangeVi + (row.isCurrentDaXian ? " (hiện tại)" : "")
      : "—";

    lines.push(
      "| " +
        [
          escapeMdCell(palaceCell),
          escapeMdCell(majorCell),
          escapeMdCell(noteCell),
          escapeMdCell(minorCell),
          escapeMdCell(dxCell),
        ].join(" | ") +
        " |",
    );
  }
  lines.push("");
  lines.push(
    "Tứ Hóa bản mệnh (can " +
      appendix.b1.natalStemVi +
      "): " +
      appendix.b1.natalSiHuaSummaryVi +
      ".",
  );
  if (appendix.b1.borrowedNotesVi.length > 0) {
    lines.push("Ghi chú mượn sao: " + appendix.b1.borrowedNotesVi.join(" "));
  }
  lines.push("");

  // B2
  lines.push(
    "### B2. Bảng năm hợp nhất " +
      String(appendix.b2.startYear) +
      "–" +
      String(appendix.b2.endYear),
  );
  lines.push("");
  lines.push(
    "| Năm & Tuổi | Đại Hạn & Mốc chuyển | Lưu Mệnh | 4 Hóa Lưu Niên (Lộc · Quyền · Khoa · Kỵ) |",
  );
  lines.push("| --- | --- | --- | --- |");
  for (const row of appendix.b2.rows) {
    const yearCell =
      String(row.year) + " (" + row.ganZhiVi + "), " + String(row.nominalAge) + " tuổi";
    const dxCell = row.daXianTransitionVi
      ? row.daXianLabelVi + " — " + row.daXianTransitionVi
      : row.daXianLabelVi;
    const lmCell = row.liuMingBranchVi + " (trùng " + row.liuMingPalaceVi + ")";
    const shCell = row.liuNianSiHua.allFour
      .map(
        (s) =>
          "[" +
          s.tagVi +
          "] " +
          s.starNameVi +
          " tại " +
          s.liuNianPalaceVi +
          " (trùng " +
          s.palaceNameVi +
          ")",
      )
      .join("; ");
    lines.push(
      "| " +
        [
          escapeMdCell(yearCell),
          escapeMdCell(dxCell),
          escapeMdCell(lmCell),
          escapeMdCell(shCell),
        ].join(" | ") +
        " |",
    );
  }
  lines.push("");

  // B3
  lines.push("### B3. Thuật ngữ (giải thích theo đời sống)");
  lines.push("");
  for (const entry of appendix.b3.template.entries) {
    lines.push("- **" + entry.term + ":** " + entry.explanationVi);
  }
  if (appendix.b3.examples.length > 0) {
    lines.push("");
    lines.push("#### Ví dụ trên lá số của bạn");
    lines.push("");
    for (const ex of appendix.b3.examples) {
      lines.push("- **" + ex.titleVi + ":** " + ex.descriptionVi);
    }
  }
  lines.push("");

  // B4
  lines.push("### B4. Nguồn tham khảo");
  lines.push("");
  if (appendix.b4.items.length > 0) {
    for (const item of appendix.b4.items) {
      const ref = item.sourceRef;
      const loc =
        ref.bvids.length > 0 ? ref.bvids.join(", ") : ref.sourceFilePath;
      const timePart = ref.timeRangeHms ? " (" + ref.timeRangeHms + ")" : "";
      lines.push(
        "- [" +
          item.id +
          "] " +
          ref.workTitleVi +
          " · " +
          ref.groupTitleVi +
          " — " +
          loc +
          timePart,
      );
    }
  } else {
    lines.push("Chưa có mã nguồn trích dẫn nào được viện dẫn trong văn bản.");
  }

  return lines.join("\n");
}

export function renderAppendixHtml(appendix: DossierAppendixPayload): string {
  const parts: string[] = [];
  parts.push("<section class=\"dossier-appendix\">");
  parts.push("<h2>Phụ lục tra cứu kỹ thuật</h2>");
  parts.push(
    "<p class=\"note\">Phần này dành cho người muốn kiểm chứng lá số. Đương số không cần đọc phần này để hiểu kết luận ở phần chính.</p>",
  );

  // B1
  parts.push("<h3>B1. Lá số 12 cung (tóm tắt tra cứu)</h3>");
  parts.push(
    "<p>Chú thích độ sáng: [thế mạnh] = sao phát huy tốt; [khá] = phát huy khá; [trung bình]; [thế yếu] = sao phát huy kém, phải nỗ lực hơn.</p>",
  );
  parts.push("<table><thead><tr>");
  parts.push("<th>Cung (Can Chi)</th>");
  parts.push("<th>Sao chính &amp; Hóa bản mệnh</th>");
  parts.push("<th>Mượn sao &amp; Tự hóa</th>");
  parts.push("<th>Sao phụ</th>");
  parts.push("<th>Chặng vận 10 năm</th>");
  parts.push("</tr></thead><tbody>");

  for (const row of appendix.b1.rows) {
    const badges: string[] = [];
    if (row.isMingGong) badges.push("Mệnh");
    if (row.isShenGong) badges.push("Thân");
    const badgeStr = badges.length > 0 ? " [" + badges.join(" · ") + "]" : "";
    const palaceCell = row.palaceNameVi + " (" + row.ganZhiVi + ")" + badgeStr;
    const majorCell =
      row.majorStars.length > 0
        ? row.majorStars.map((s) => s.displayText).join("; ")
        : "Vô chính diệu";
    const noteParts: string[] = [];
    if (row.isEmptyPalace && row.borrowedNoteVi) {
      noteParts.push(row.borrowedNoteVi);
    }
    if (row.selfSihuaList.length > 0) {
      noteParts.push(row.selfSihuaList.map((x) => x.displayText).join(", "));
    }
    const noteCell = noteParts.length > 0 ? noteParts.join("; ") : "—";
    const minorCell =
      row.minorAndAuxStarsVi.length > 0
        ? row.minorAndAuxStarsVi.join(", ")
        : "—";
    const dxCell = row.daXianAgeRangeVi
      ? row.daXianAgeRangeVi + (row.isCurrentDaXian ? " (hiện tại)" : "")
      : "—";

    parts.push("<tr>");
    parts.push("<td>" + escapeHtml(palaceCell) + "</td>");
    parts.push("<td>" + escapeHtml(majorCell) + "</td>");
    parts.push("<td>" + escapeHtml(noteCell) + "</td>");
    parts.push("<td>" + escapeHtml(minorCell) + "</td>");
    parts.push("<td>" + escapeHtml(dxCell) + "</td>");
    parts.push("</tr>");
  }
  parts.push("</tbody></table>");
  parts.push(
    "<p>Tứ Hóa bản mệnh (can " +
      escapeHtml(appendix.b1.natalStemVi) +
      "): " +
      escapeHtml(appendix.b1.natalSiHuaSummaryVi) +
      ".</p>",
  );
  if (appendix.b1.borrowedNotesVi.length > 0) {
    parts.push(
      "<p>Ghi chú mượn sao: " +
        escapeHtml(appendix.b1.borrowedNotesVi.join(" ")) +
        "</p>",
    );
  }

  // B2
  parts.push(
    "<h3>B2. Bảng năm hợp nhất " +
      escapeHtml(String(appendix.b2.startYear)) +
      "–" +
      escapeHtml(String(appendix.b2.endYear)) +
      "</h3>",
  );
  parts.push("<table><thead><tr>");
  parts.push("<th>Năm &amp; Tuổi</th>");
  parts.push("<th>Đại Hạn &amp; Mốc chuyển</th>");
  parts.push("<th>Lưu Mệnh</th>");
  parts.push("<th>4 Hóa Lưu Niên (Lộc · Quyền · Khoa · Kỵ)</th>");
  parts.push("</tr></thead><tbody>");

  for (const row of appendix.b2.rows) {
    const yearCell =
      String(row.year) + " (" + row.ganZhiVi + "), " + String(row.nominalAge) + " tuổi";
    const dxCell = row.daXianTransitionVi
      ? row.daXianLabelVi + " — " + row.daXianTransitionVi
      : row.daXianLabelVi;
    const lmCell = row.liuMingBranchVi + " (trùng " + row.liuMingPalaceVi + ")";
    const shHtml = row.liuNianSiHua.allFour
      .map(
        (s) =>
          "<div>[" +
          escapeHtml(s.tagVi) +
          "] <strong>" +
          escapeHtml(s.starNameVi) +
          "</strong> tại " +
          escapeHtml(s.liuNianPalaceVi) +
          " <em>(trùng " +
          escapeHtml(s.palaceNameVi) +
          ")</em></div>",
      )
      .join("");

    parts.push("<tr>");
    parts.push("<td>" + escapeHtml(yearCell) + "</td>");
    parts.push("<td>" + escapeHtml(dxCell) + "</td>");
    parts.push("<td>" + escapeHtml(lmCell) + "</td>");
    parts.push("<td>" + shHtml + "</td>");
    parts.push("</tr>");
  }
  parts.push("</tbody></table>");

  // B3
  parts.push("<h3>B3. Thuật ngữ (giải thích theo đời sống)</h3>");
  parts.push("<ul>");
  for (const entry of appendix.b3.template.entries) {
    parts.push(
      "<li><strong>" +
        escapeHtml(entry.term) +
        ":</strong> " +
        escapeHtml(entry.explanationVi) +
        "</li>",
    );
  }
  parts.push("</ul>");
  if (appendix.b3.examples.length > 0) {
    parts.push("<h4>Ví dụ trên lá số của bạn</h4>");
    parts.push("<ul>");
    for (const ex of appendix.b3.examples) {
      parts.push(
        "<li><strong>" +
          escapeHtml(ex.titleVi) +
          ":</strong> " +
          escapeHtml(ex.descriptionVi) +
          "</li>",
      );
    }
    parts.push("</ul>");
  }

  // B4
  parts.push("<h3>B4. Nguồn tham khảo</h3>");
  if (appendix.b4.items.length > 0) {
    parts.push("<ul>");
    for (const item of appendix.b4.items) {
      const ref = item.sourceRef;
      const loc =
        ref.bvids.length > 0 ? ref.bvids.join(", ") : ref.sourceFilePath;
      const timePart = ref.timeRangeHms ? " (" + ref.timeRangeHms + ")" : "";
      parts.push(
        "<li><strong>[" +
          escapeHtml(item.id) +
          "]</strong> " +
          escapeHtml(ref.workTitleVi) +
          " · " +
          escapeHtml(ref.groupTitleVi) +
          " — " +
          escapeHtml(loc + timePart) +
          "</li>",
      );
    }
    parts.push("</ul>");
  } else {
    parts.push(
      "<p>Chưa có mã nguồn trích dẫn nào được viện dẫn trong văn bản.</p>",
    );
  }

  parts.push("</section>");
  return parts.join("\n");
}
