import { ZiweiChart } from './ziwei/types';
import { formatChartSummaryVi } from './ziwei/vi-i18n';
import { APP_VERSION } from './app-version';
import {
  buildDossierHeaderMetadata,
  DOSSIER_EDITORIAL_PRINT_CSS,
  escapeHtml,
  simpleMarkdownToHtml,
  type DossierHeaderMetadata,
} from './dossier-chat-ui';
import { slugifyName } from './file-download';

export type HemingResultSource = 'ai' | 'partial' | 'fallback';

export interface HemingExportInput {
  chartA: ZiweiChart;
  chartB: ZiweiChart;
  result: string;
  resultSource: HemingResultSource;
  streamNotice?: string | null;
  exportedAt?: Date;
  appVersion?: string;
}

const MAX_HEMING_SLUG_LEN = 40;

function trimSlug(name: string | undefined, fallback: string): string {
  const raw = slugifyName(name ?? '', fallback);
  const sliced = raw.slice(0, MAX_HEMING_SLUG_LEN).replace(/-+$/g, '');
  return sliced || fallback;
}

export function buildHemingExportFilename(
  chartA: ZiweiChart,
  chartB: ZiweiChart,
  ext: 'md' | 'html',
): string {
  const slugA = trimSlug(chartA.birthInfo.name, 'ben-a');
  const slugB = trimSlug(chartB.birthInfo.name, 'ben-b');
  return `ho-so-hop-ban-${slugA}-${slugB}.${ext}`;
}

function describeHemingResultSource(
  resultSource: HemingResultSource,
  streamNotice?: string | null,
): string {
  const notice = (streamNotice ?? '').trim();
  if (resultSource === 'ai') {
    return 'Bản luận giải do AI Thiên Kỷ tổng hợp đầy đủ.';
  }
  if (resultSource === 'partial') {
    return notice
      ? `Bản luận giải AI chưa trọn vẹn (luồng bị gián đoạn): ${notice}`
      : 'Bản luận giải AI chưa trọn vẹn (luồng bị gián đoạn).';
  }
  return notice
    ? `Bản phân tích xác định tại chỗ (không qua AI): ${notice}`
    : 'Bản phân tích xác định tại chỗ (không qua AI).';
}

function formatPersonMetadataMarkdown(
  label: string,
  info: DossierHeaderMetadata,
): string[] {
  return [
    `### ${label} — ${info.name}`,
    `- **Đương số**: ${info.name} (${info.yinYang}) · **Cục số**: ${info.ju}`,
    `- **Dương lịch**: ${info.solar} · **Âm lịch**: ${info.lunar} · **An Mệnh tại ${info.mingBranch}**: ${info.mingMajors}`,
    `- **Giờ sinh & Chân Thái Dương Thời**: ${info.birthTimeFullSummaryVi}`,
    `- **Nơi sinh / Kinh độ**: ${info.locationVi} · **Mệnh Chủ**: ${info.mingZhuVi} · **Thân Chủ**: ${info.shenZhuVi}`,
  ];
}

export function buildHemingMarkdownExport(input: HemingExportInput): string {
  const {
    chartA,
    chartB,
    result,
    resultSource,
    streamNotice,
    exportedAt = new Date(),
    appVersion = APP_VERSION,
  } = input;

  const infoA = buildDossierHeaderMetadata(chartA);
  const infoB = buildDossierHeaderMetadata(chartB);
  const sourceLabel = describeHemingResultSource(resultSource, streamNotice);
  const exportedAtStr = exportedAt.toLocaleString('vi-VN');

  const lines: string[] = [];
  lines.push(
    `# HỒ SƠ LUẬN GIẢI HỢP BÀN TỬ VI THIÊN KỶ — ${infoA.name.toUpperCase()} & ${infoB.name.toUpperCase()}`,
  );
  lines.push('');
  lines.push('## 1. Thông Tin Hai Đương Số');
  lines.push(...formatPersonMetadataMarkdown('Đương Số Bên A', infoA));
  lines.push('');
  lines.push(...formatPersonMetadataMarkdown('Đương Số Bên B', infoB));
  lines.push('');
  lines.push('## 2. Tóm Tắt Lá Số Hai Đương Số');
  lines.push('### Lá số Bên A');
  lines.push(formatChartSummaryVi(chartA));
  lines.push('');
  lines.push('### Lá số Bên B');
  lines.push(formatChartSummaryVi(chartB));
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## 3. Bản Luận Giải Hợp Bàn');
  lines.push('');
  lines.push(result.trim());
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push(`- **Nguồn nội dung**: ${sourceLabel}`);
  lines.push(`- **Thời điểm xuất**: ${exportedAtStr} · **Phiên bản ứng dụng**: v${appVersion}`);
  lines.push(
    '- **Lưu ý**: Hồ sơ phục vụ tham khảo nghiên cứu mệnh lý Tử Vi Đẩu Số theo hệ thống Thiên Kỷ. Vui lòng bảo mật thông tin ngày giờ sinh của hai đương số khi chia sẻ tệp này.',
  );

  return lines.join('\n');
}

function formatPersonMetadataHtml(
  label: string,
  info: DossierHeaderMetadata,
): string {
  return `<div class="heming-person-block">
        <h3>${escapeHtml(label)} — ${escapeHtml(info.name)}</h3>
        <div class="meta-grid">
          <div><strong>Đương số:</strong> ${escapeHtml(info.name)} (${escapeHtml(info.yinYang)}) · <strong>Cục số:</strong> ${escapeHtml(info.ju)} · <strong>An Mệnh tại ${escapeHtml(info.mingBranch)}:</strong> ${escapeHtml(info.mingMajors)}</div>
          <div><strong>Dương lịch:</strong> ${escapeHtml(info.solar)} · <strong>Âm lịch:</strong> ${escapeHtml(info.lunar)}</div>
          <div><strong>Giờ sinh &amp; Chân Thái Dương Thời:</strong> ${escapeHtml(info.birthTimeFullSummaryVi)}</div>
          <div><strong>Nơi sinh &amp; Kinh độ:</strong> ${escapeHtml(info.locationVi)} · <strong>Mệnh Chủ:</strong> ${escapeHtml(info.mingZhuVi)} · <strong>Thân Chủ:</strong> ${escapeHtml(info.shenZhuVi)}</div>
        </div>
      </div>`;
}

export function buildHemingStandaloneHtmlExport(input: HemingExportInput): string {
  const {
    chartA,
    chartB,
    result,
    resultSource,
    streamNotice,
    exportedAt = new Date(),
    appVersion = APP_VERSION,
  } = input;

  const infoA = buildDossierHeaderMetadata(chartA);
  const infoB = buildDossierHeaderMetadata(chartB);
  const sourceLabel = describeHemingResultSource(resultSource, streamNotice);
  const exportedAtStr = exportedAt.toLocaleString('vi-VN');

  const summaryAHtml = simpleMarkdownToHtml(formatChartSummaryVi(chartA));
  const summaryBHtml = simpleMarkdownToHtml(formatChartSummaryVi(chartB));
  const resultHtml = simpleMarkdownToHtml(result.trim());

  const noticeBannerHtml =
    streamNotice && streamNotice.trim()
      ? `<div class="heming-notice"><strong>Ghi chú trạng thái:</strong> ${escapeHtml(streamNotice.trim())}</div>`
      : '';

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Hồ Sơ Hợp Bàn Tử Vi Thiên Kỷ — ${escapeHtml(infoA.name)} &amp; ${escapeHtml(infoB.name)}</title>
  <style>
    :root {
      color-scheme: light;
      --paper-bg: #FBF8F1;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 16px 48px;
      background: #FBF8F1;
      color: #231B15;
    }
    .sheet {
      max-width: 860px;
      margin: 0 auto;
      background: #FFFDF8;
      border: 1px solid rgba(120, 53, 15, 0.25);
      padding: 32px 36px;
      border-radius: 8px;
    }
    .heming-person-block {
      margin-bottom: 14px;
      padding: 10px 14px;
      border: 1px solid rgba(120, 53, 15, 0.18);
      border-radius: 6px;
      background: #FAF5EA;
    }
    .heming-person-block h3 {
      margin: 0 0 6px;
      font-size: 14px;
      color: #78350F;
    }
    .heming-notice {
      margin: 12px 0;
      padding: 10px 14px;
      border-left: 3px solid #B45309;
      background: #FEF3C7;
      color: #78350F;
      font-size: 13px;
    }
    ${DOSSIER_EDITORIAL_PRINT_CSS}
  </style>
</head>
<body>
  <article class="sheet ziwei-editorial-root">
    <header class="dossier-header">
      <h1>Hồ Sơ Luận Giải Hợp Bàn Tử Vi Thiên Kỷ — ${escapeHtml(infoA.name)} &amp; ${escapeHtml(infoB.name)}</h1>
      ${formatPersonMetadataHtml('Đương Số Bên A', infoA)}
      ${formatPersonMetadataHtml('Đương Số Bên B', infoB)}
    </header>
    <section class="heming-summaries">
      <h2>Tóm Tắt Lá Số Hai Đương Số</h2>
      <h3>Lá số Bên A</h3>
      <div class="chapter-body">${summaryAHtml}</div>
      <h3>Lá số Bên B</h3>
      <div class="chapter-body">${summaryBHtml}</div>
    </section>
    <section class="heming-analysis">
      <h2>Bản Luận Giải Hợp Bàn</h2>
      ${noticeBannerHtml}
      <div class="chapter-body">${resultHtml}</div>
    </section>
    <footer class="dossier-foot">
      <div><strong>Nguồn nội dung:</strong> ${escapeHtml(sourceLabel)}</div>
      <div><strong>Thời điểm xuất:</strong> ${escapeHtml(exportedAtStr)} · <strong>Phiên bản:</strong> v${escapeHtml(appVersion)}</div>
      <div>Lưu ý: Hồ sơ phục vụ tham khảo nghiên cứu mệnh lý Tử Vi Đẩu Số theo hệ thống Thiên Kỷ. Vui lòng bảo mật thông tin ngày giờ sinh của hai đương số khi chia sẻ tệp này.</div>
    </footer>
  </article>
</body>
</html>`;
}
