import fs from "fs";
import path from "path";
import {
  STAR_PALACE_TOKENS_VI,
  computeNgramRepeatRatio,
  countWords,
  splitSentences,
} from "../src/lib/dossier-v3/measure-spec.ts";

function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: "\"",
    apos: "'",
    nbsp: " ",
    mdash: "—",
    ndash: "–",
    hellip: "…",
  };
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (_m, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _m;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _m;
    }
    return named[entity] ?? _m;
  });
}

function stripAppendixFromHtml(html: string): string {
  const markers = [
    /<section[^>]*class=["'][^"']*appendix[^"']*["']/i,
    /<section[^>]*id=["']phu-luc["']/i,
    /<h[1-3][^>]*>\s*Phụ lục\b/i,
  ];
  let cutIndex = html.length;
  for (const re of markers) {
    const match = re.exec(html);
    if (match && match.index < cutIndex) {
      cutIndex = match.index;
    }
  }
  return html.slice(0, cutIndex);
}

function stripAppendixFromMarkdown(md: string): string {
  const match = /^#{1,3}\s+Phụ lục\b/im.exec(md);
  return match ? md.slice(0, match.index) : md;
}

function htmlToMainText(rawHtml: string): string {
  let s = stripAppendixFromHtml(rawHtml);
  s = s.replace(/<head[\s\S]*?<\/head>/gi, "");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, "");
  s = s.replace(/<script[\s\S]*?<\/script>/gi, "");
  s = s.replace(/<header[\s\S]*?<\/header>/gi, "");
  s = s.replace(/<nav[\s\S]*?<\/nav>/gi, "");
  s = s.replace(/<footer[\s\S]*?<\/footer>/gi, "");

  s = s.replace(
    /<\/?(?:p|div|li|tr|h[1-6]|br|section|article|table|thead|tbody|ul|ol|td|th)[^>]*>/gi,
    "\n"
  );
  s = s.replace(/<[^>]+>/g, "");
  s = decodeHtmlEntities(s);

  const lines = s
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  return lines.join("\n");
}

function markdownToMainText(rawMd: string): string {
  const main = stripAppendixFromMarkdown(rawMd);
  return main
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^()|[\]\\{}]/g, "\\&").replace(/\x24/g, "\\x24");
}

function buildStarPalaceRegex(): RegExp {
  const escaped = STAR_PALACE_TOKENS_VI.map((t) =>
    t.replace(/[.*+?^()|[\]\\{}]/g, "\\&")
  );
  return new RegExp("(?<!\\p{L})(?:" + escaped.join("|") + ")(?!\\p{L})", "gu");
}

function extractKhuyenLines(mainText: string): Array<{ index: number; words: number; preview: string }> {
  const normalized = mainText.replace(/([^\n])\s+(Khuyên:)/g, "\x241\n\x242");
  const lines = normalized.split("\n");
  const result: Array<{ index: number; words: number; preview: string }> = [];
  let idx = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("Khuyên:")) {
      idx += 1;
      result.push({
        index: idx,
        words: countWords(line),
        preview: line.slice(0, 80),
      });
    }
  }
  return result;
}

function main() {
  const targetArg = process.argv[2];
  if (!targetArg) {
    console.error("Usage: tsx scripts/measure-dossier-v3.ts <path-to-html-or-md>");
    process.exit(1);
  }

  const filePath = path.resolve(targetArg);
  const raw = fs.readFileSync(filePath, "utf-8").normalize("NFC");
  const isHtml = /\.html?$/i.test(filePath) || /<html|<body|<section/i.test(raw);
  const mainText = isHtml ? htmlToMainText(raw) : markdownToMainText(raw);

  const totalWords = countWords(mainText);
  const sentences = splitSentences(mainText);
  const starPalaceRe = buildStarPalaceRegex();

  let starPalaceSentenceCount = 0;
  let starPalaceSentenceWords = 0;
  let totalSentenceWords = 0;
  let starPalaceTokenHits = 0;

  for (const sentence of sentences) {
    const w = countWords(sentence);
    totalSentenceWords += w;
    const matches = sentence.match(starPalaceRe);
    if (matches && matches.length > 0) {
      starPalaceSentenceCount += 1;
      starPalaceSentenceWords += w;
      starPalaceTokenHits += matches.length;
    }
  }

  const diemCanCanhMatches = mainText.match(/(?<!\p{L})điểm cần canh(?!\p{L})/giu) ?? [];
  const canCanhMatches = mainText.match(/(?<!\p{L})cần canh(?!\p{L})/giu) ?? [];
  const loNghiQuaTayMatches = mainText.match(/(?<!\p{L})lo nghĩ quá tay(?!\p{L})/giu) ?? [];
  const khuyenLines = extractKhuyenLines(mainText);

  const output = {
    file: targetArg,
    format: isHtml ? "html" : "markdown",
    totalWords,
    totalSentences: sentences.length,
    totalSentenceWords,
    starPalaceSentenceCount,
    starPalaceSentenceWords,
    starPalaceSentenceWordRatio:
      totalWords > 0 ? Number((starPalaceSentenceWords / totalWords).toFixed(4)) : 0,
    starPalaceSentenceCountRatio:
      sentences.length > 0
        ? Number((starPalaceSentenceCount / sentences.length).toFixed(4))
        : 0,
    starPalaceTokenHits,
    starPalaceTokenWordRatio:
      totalWords > 0 ? Number((starPalaceTokenHits / totalWords).toFixed(4)) : 0,
    ngramRepeatRatio4: computeNgramRepeatRatio(mainText),
    clSlips: {
      diemCanCanhCount: diemCanCanhMatches.length,
      canCanhVariantCount: canCanhMatches.length,
      loNghiQuaTayCount: loNghiQuaTayMatches.length,
      khuyenLines,
    },
  };

  console.log(JSON.stringify(output, null, 2));
}

main();
