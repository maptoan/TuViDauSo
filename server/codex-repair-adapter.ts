/**
 * Adapter repair structured bằng ChatGPT Sol qua codex exec (Gói C,
 * đăng ký DANG-KY-BO-SUNG-REPAIR-LIVE-CHATGPT-GOI-C). Chỉ bật khi
 * GOI_C_REPAIR_ADAPTER=codex-sol (đường test); mặc định production
 * không đổi: hydrogen qua key pool + fallback xác định. Không
 * fallback lặng: lỗi adapter ném lỗi cứng cho vòng repair.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface StructuredRepairRequest {
  responseSchema?: unknown;
  model?: string;
}

const REPAIR_MODEL = process.env.GOI_C_REPAIR_MODEL ?? 'gpt-6.2-sol';
const CODEX_BIN = process.env.GOI_C_CODEX_BIN
  ?? '/home/hatch/workspace/chatgpt-business-api/codex-cli/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex';
const CODEX_HOME = process.env.GOI_C_CODEX_HOME
  ?? '/home/hatch/workspace/chatgpt-business-api/codex-home-nexora';
const EXEC_CAP = Number(process.env.GOI_C_REPAIR_EXEC_CAP ?? 24);
const TIMEOUT_MS = 300_000;

let execCount = 0;
let chapterExecCount = 0;
const CHAPTER_CAP = EXEC_CAP - 4; // reserve 4 cho QC/ch.8 summary (panel run20)

export function codexRepairEnabled(structured?: StructuredRepairRequest): boolean {
  return process.env.GOI_C_REPAIR_ADAPTER === 'codex-sol'
    && structured?.model === 'gemini-4-hydrogen';
}

export async function maybeCodexRepair(
  prompt: string,
  structured?: StructuredRepairRequest,
  kind: 'chapter' | 'summary' = 'chapter',
): Promise<{ text: string; modelUsed: string } | null> {
  if (!codexRepairEnabled(structured)) return null;
  if (kind === 'chapter') {
    chapterExecCount += 1;
    if (chapterExecCount > CHAPTER_CAP) {
      throw new Error(`REPAIR_CHAPTER_CAP_EXCEEDED ${CHAPTER_CAP} reserve summary`);
    }
  }
  execCount += 1;
  if (execCount > EXEC_CAP) {
    throw new Error(`REPAIR_EXEC_CAP_EXCEEDED ${EXEC_CAP}`);
  }
  const fullPrompt = prompt
    + '\n\nCHỈ xuất một đối tượng JSON duy nhất đúng schema sau, không markdown, không giải thích:\n'
    + JSON.stringify(structured?.responseSchema ?? {});
  const outFile = path.join(os.tmpdir(), `goic-live-codex-${process.pid}-${execCount}.txt`);
  const started = Date.now();
  const result = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
    const child = spawn(CODEX_BIN, [
      'exec', '--skip-git-repo-check', '-m', REPAIR_MODEL, '-o', outFile, '-',
    ], { env: { ...process.env, CODEX_HOME }, cwd: os.tmpdir() });
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, TIMEOUT_MS);
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.stdout.on('data', () => { /* drain */ });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stderr }); });
    child.stdin.write(fullPrompt);
    child.stdin.end();
  });
  const latencyMs = Date.now() - started;
  if (result.code !== 0) {
    throw new Error(`CODEX_EXEC_FAIL code=${result.code} latencyMs=${latencyMs} stderr=${result.stderr.slice(0, 300)}`);
  }
  const text = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8').trim() : '';
  try { fs.unlinkSync(outFile); } catch { /* ignore */ }
  if (!text) throw new Error(`CODEX_EXEC_EMPTY_OUTPUT latencyMs=${latencyMs}`);
  console.log(`[codex-repair] exec=${execCount}/${EXEC_CAP} model=${REPAIR_MODEL} latencyMs=${latencyMs}`);
  return { text, modelUsed: REPAIR_MODEL };
}
