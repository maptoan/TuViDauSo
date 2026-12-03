export type AiRateCategory = "chapter" | "chat" | "heming";

export interface RateLimitConfig {
  dailyByCategory: Record<AiRateCategory, number>;
  burstPerMinByCategory: Record<AiRateCategory, number>;
  pinMaxFailures: number;
  pinBaseLockMs: number;
  pinMaxLockMs: number;
}

export const DEFAULT_RATE_LIMIT_CONFIG: RateLimitConfig = {
  dailyByCategory: {
    chapter: 160,
    chat: 100,
    heming: 40,
  },
  burstPerMinByCategory: {
    chapter: 15,
    chat: 15,
    heming: 8,
  },
  pinMaxFailures: 5,
  pinBaseLockMs: 15 * 60 * 1000,
  pinMaxLockMs: 24 * 60 * 60 * 1000,
};

interface WindowCounter {
  timestamps: number[];
}

interface PinAttemptState {
  consecutiveFailures: number;
  lockoutCount: number;
  lockedUntil: number | null;
}

const ONE_MINUTE_MS = 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export class SecurityRateLimiter {
  private readonly config: RateLimitConfig;
  private readonly ipCounters = new Map<string, WindowCounter>();
  private readonly globalTimestamps: number[] = [];
  private readonly pinAttempts = new Map<string, PinAttemptState>();

  constructor(config?: Partial<RateLimitConfig>) {
    this.config = {
      dailyByCategory: { ...DEFAULT_RATE_LIMIT_CONFIG.dailyByCategory, ...config?.dailyByCategory },
      burstPerMinByCategory: {
        ...DEFAULT_RATE_LIMIT_CONFIG.burstPerMinByCategory,
        ...config?.burstPerMinByCategory,
      },
      pinMaxFailures: config?.pinMaxFailures ?? DEFAULT_RATE_LIMIT_CONFIG.pinMaxFailures,
      pinBaseLockMs: config?.pinBaseLockMs ?? DEFAULT_RATE_LIMIT_CONFIG.pinBaseLockMs,
      pinMaxLockMs: config?.pinMaxLockMs ?? DEFAULT_RATE_LIMIT_CONFIG.pinMaxLockMs,
    };
  }

  public resetAll(): void {
    this.ipCounters.clear();
    this.globalTimestamps.length = 0;
    this.pinAttempts.clear();
  }

  private pruneAndCount(timestamps: number[], windowMs: number, now: number): number {
    const cutoff = now - windowMs;
    let count = 0;
    for (let i = timestamps.length - 1; i >= 0; i -= 1) {
      if (timestamps[i] > cutoff) {
        count += 1;
      } else {
        break;
      }
    }
    return count;
  }

  private compactTimestamps(timestamps: number[], now: number): void {
    const cutoff = now - ONE_DAY_MS;
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }
  }

  public checkAndConsumeAiCall(params: {
    ip: string;
    category: AiRateCategory;
    readyKeys: number;
    now?: number;
  }):
    | { ok: true }
    | {
        ok: false;
        scope: "ip_burst" | "ip_daily" | "global_burst" | "global_daily";
        retryAfterSec: number;
        message: string;
      } {
    const now = params.now ?? Date.now();
    const ip = params.ip || "unknown";
    const key = `${ip}::${params.category}`;

    let counter = this.ipCounters.get(key);
    if (!counter) {
      counter = { timestamps: [] };
      this.ipCounters.set(key, counter);
    }
    this.compactTimestamps(counter.timestamps, now);
    this.compactTimestamps(this.globalTimestamps, now);

    const burstLimit = this.config.burstPerMinByCategory[params.category];
    const dailyLimit = this.config.dailyByCategory[params.category];

    const ipBurstCount = this.pruneAndCount(counter.timestamps, ONE_MINUTE_MS, now);
    if (ipBurstCount >= burstLimit) {
      return {
        ok: false,
        scope: "ip_burst",
        retryAfterSec: 60,
        message: `Bạn đã gửi quá nhiều yêu cầu trong 1 phút (tối đa ${burstLimit} lượt/phút). Vui lòng đợi ít phút rồi thử lại.`,
      };
    }

    const ipDailyCount = counter.timestamps.length;
    if (ipDailyCount >= dailyLimit) {
      return {
        ok: false,
        scope: "ip_daily",
        retryAfterSec: 3600,
        message: `IP của bạn đã đạt giới hạn ${dailyLimit} lượt/ngày cho tính năng này. Vui lòng quay lại sau.`,
      };
    }

    if (params.readyKeys > 0) {
      const globalBurstLimit = Math.max(15, params.readyKeys * 12);
      const globalDailyLimit = Math.max(200, params.readyKeys * 200);
      const globalBurstCount = this.pruneAndCount(this.globalTimestamps, ONE_MINUTE_MS, now);
      if (globalBurstCount >= globalBurstLimit) {
        return {
          ok: false,
          scope: "global_burst",
          retryAfterSec: 60,
          message: "Hệ thống đang xử lý lưu lượng cao, vui lòng thử lại sau khoảng 1 phút.",
        };
      }
      if (this.globalTimestamps.length >= globalDailyLimit) {
        return {
          ok: false,
          scope: "global_daily",
          retryAfterSec: 3600,
          message: "Hệ thống đã đạt trần lưu lượng an toàn trong ngày để bảo vệ kho khóa.",
        };
      }
    }

    counter.timestamps.push(now);
    this.globalTimestamps.push(now);
    return { ok: true };
  }

  public checkPinLock(
    ip: string,
    now = Date.now(),
  ): { locked: false } | { locked: true; lockedUntil: number; retryAfterSec: number } {
    const state = this.pinAttempts.get(ip || "unknown");
    if (!state || state.lockedUntil === null) return { locked: false };
    if (now >= state.lockedUntil) {
      state.lockedUntil = null;
      return { locked: false };
    }
    const retryAfterSec = Math.max(1, Math.ceil((state.lockedUntil - now) / 1000));
    return {
      locked: true,
      lockedUntil: state.lockedUntil,
      retryAfterSec,
    };
  }

  public recordPinFailure(
    ip: string,
    now = Date.now(),
  ): {
    locked: boolean;
    lockedUntil: number | null;
    retryAfterSec: number;
    remainingAttempts: number;
    lockoutCount: number;
  } {
    const normIp = ip || "unknown";
    let state = this.pinAttempts.get(normIp);
    if (!state) {
      state = { consecutiveFailures: 0, lockoutCount: 0, lockedUntil: null };
      this.pinAttempts.set(normIp, state);
    }

    if (state.lockedUntil !== null && now < state.lockedUntil) {
      return {
        locked: true,
        lockedUntil: state.lockedUntil,
        retryAfterSec: Math.max(1, Math.ceil((state.lockedUntil - now) / 1000)),
        remainingAttempts: 0,
        lockoutCount: state.lockoutCount,
      };
    }

    if (state.lockedUntil !== null && now >= state.lockedUntil) {
      state.lockedUntil = null;
    }

    state.consecutiveFailures += 1;
    if (state.consecutiveFailures >= this.config.pinMaxFailures) {
      state.lockoutCount += 1;
      state.consecutiveFailures = 0;
      const lockMs = Math.min(
        this.config.pinMaxLockMs,
        this.config.pinBaseLockMs * Math.pow(2, state.lockoutCount - 1),
      );
      state.lockedUntil = now + lockMs;
      return {
        locked: true,
        lockedUntil: state.lockedUntil,
        retryAfterSec: Math.max(1, Math.ceil(lockMs / 1000)),
        remainingAttempts: 0,
        lockoutCount: state.lockoutCount,
      };
    }

    return {
      locked: false,
      lockedUntil: null,
      retryAfterSec: 0,
      remainingAttempts: Math.max(0, this.config.pinMaxFailures - state.consecutiveFailures),
      lockoutCount: state.lockoutCount,
    };
  }

  public recordPinSuccess(ip: string): void {
    this.pinAttempts.delete(ip || "unknown");
  }
}

export const securityRateLimiter = new SecurityRateLimiter();
