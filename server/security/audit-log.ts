import fs from 'fs';
import path from 'path';

export const AUDIT_RETENTION_DAYS = 90;

export type AuditResult = 'success' | 'denied' | 'locked' | 'error';

export interface AuditLogEntry {
  timestamp: string;
  timestampMs: number;
  action: string;
  ip: string;
  result: AuditResult;
  detail?: string;
}

const DEFAULT_AUDIT_DIR = path.join(process.cwd(), '.data', 'audit-logs');

export function sanitizeAuditText(raw: string): string {
  return raw
    .replace(/AIza[A-Za-z0-9_-]{8,}/g, 'AIza[REDACTED]')
    .replace(/AQ\.[A-Za-z0-9_-]{8,}/g, 'AQ.[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 300);
}

export function formatAuditDateUtc(inputMs: number): string {
  const d = new Date(inputMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export class AuditLogger {
  private readonly dir: string;
  private readonly retentionDays: number;
  private lastPrunedDate: string | null = null;

  constructor(dir?: string, retentionDays = AUDIT_RETENTION_DAYS) {
    this.dir = dir ?? DEFAULT_AUDIT_DIR;
    this.retentionDays = Math.max(1, retentionDays);
  }

  private ensureDir(): void {
    if (!fs.existsSync(this.dir)) {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    }
  }

  public log(params: {
	  action: string;
    ip: string;
    result: AuditResult;
    detail?: string;
    now?: number;
  }): AuditLogEntry {
    const now = params.now ?? Date.now();
    const entry: AuditLogEntry = {
      timestamp: new Date(now).toISOString(),
      timestampMs: now,
      action: params.action,
      ip: params.ip || 'unknown',
      result: params.result,
      ...(params.detail ? { detail: sanitizeAuditText(params.detail) } : {}),
    };

    try {
      this.ensureDir();
      const dateStr = formatAuditDateUtc(now);
      const filePath = path.join(this.dir, `audit-${dateStr}.jsonl`);
      fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      if (this.lastPrunedDate !== dateStr) {
        this.lastPrunedDate = dateStr;
        this.pruneOldLogs(now);
      }
    } catch {
      // Never crash request handling on audit write failure
    }

    return entry;
  }

  public pruneOldLogs(now = Date.now()): number {
    if (!fs.existsSync(this.dir)) return 0;
    const cutoffMs = now - this.retentionDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    try {
      const files = fs.readdirSync(this.dir);
      for (const file of files) {
        const match = /^audit-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(file);
        if (!match) continue;
        const fileDateMs = Date.parse(`${match[1]}T00:00:00.000Z`);
        if (Number.isFinite(fileDateMs) && fileDateMs < cutoffMs) {
          fs.unlinkSync(path.join(this.dir, file));
          removed += 1;
        }
      }
    } catch {
      // ignore prune errors
    }
    return removed;
  }

  public readRecent(limit = 100): AuditLogEntry[] {
    if (!fs.existsSync(this.dir)) return [];
    try {
      const files = fs
        .readdirSync(this.dir)
        .filter((f) => /^audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
        .sort()
        .reverse();

      const entries: AuditLogEntry[] = [];
      for (const file of files) {
        if (entries.length >= limit) break;
        const content = fs.readFileSync(path.join(this.dir, file), 'utf8');
        const lines = content.trim().split('\n').filter(Boolean).reverse();
        for (const line of lines) {
          if (entries.length >= limit) break;
          try {
            entries.push(JSON.parse(line) as AuditLogEntry);
          } catch {
            // skip malformed line
          }
        }
      }
      return entries;
    } catch {
      return [];
    }
  }
}

export const auditLogger = new AuditLogger();
