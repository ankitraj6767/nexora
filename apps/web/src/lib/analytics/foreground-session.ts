import type { ForegroundReceipt } from './queue';

export const FOREGROUND_IDLE_MS = 30 * 60 * 1000;
const MAX_DURATION_MS = 12 * 60 * 60 * 1000;
interface Measurement {
  receipt: ForegroundReceipt;
  scope: string;
  lastActivity: number;
  runningSince: number | null;
  elapsed: number;
  screens: number;
}

/** Monotonic, focused-visible document measurement. No input values or route identities enter it. */
export class ForegroundSession {
  private data: Measurement | null = null;
  private lastNow = -1;
  constructor(
    private readonly begin: () => ForegroundReceipt | null,
    private readonly finish: (
      receipt: ForegroundReceipt,
      duration: number,
      screens: number,
    ) => void,
    private readonly abandon: (receipt: ForegroundReceipt) => void,
  ) {}

  discard(): void {
    const data = this.data;
    this.data = null;
    if (data) this.abandon(data.receipt);
  }

  private valid(now: number): boolean {
    if (!Number.isFinite(now) || now < this.lastNow) {
      this.discard();
      return false;
    }
    this.lastNow = now;
    return true;
  }

  private elapsed(data: Measurement, now: number): number {
    return (
      data.elapsed +
      (data.runningSince === null
        ? 0
        : Math.max(0, Math.min(now, data.lastActivity + FOREGROUND_IDLE_MS) - data.runningSince))
    );
  }

  private end(now: number): void {
    const data = this.data;
    if (!data) return;
    const duration = Math.floor(this.elapsed(data, now));
    this.data = null;
    if (duration > 0 && duration <= MAX_DURATION_MS)
      this.finish(data.receipt, duration, data.screens);
    else this.abandon(data.receipt);
  }

  /** Newly granted/current scope starts only while focused and visible. A policy change discards, never ends. */
  sync(scope: string | null, focusedVisible: boolean, now: number, activity = false): void {
    if (!this.valid(now)) return;
    if (!scope || (this.data && this.data.scope !== scope)) this.discard();
    if (!scope) return;
    if (this.data && now >= this.data.lastActivity + FOREGROUND_IDLE_MS) {
      this.end(now);
      // A throttled idle timer is not evidence of fresh activity.
      if (!activity) return;
    }
    if (!this.data) {
      if (!focusedVisible || !activity) return;
      const receipt = this.begin();
      if (receipt)
        this.data = {
          receipt,
          scope,
          lastActivity: now,
          runningSince: now,
          elapsed: 0,
          screens: 1,
        };
      return;
    }
    const data = this.data;
    if (!focusedVisible) {
      data.elapsed = this.elapsed(data, now);
      data.runningSince = null;
      return;
    }
    if (activity) data.lastActivity = now;
    if (data.runningSince === null && activity) data.runningSince = now;
  }

  navigation(): void {
    if (this.data?.runningSince != null) this.data.screens++;
  }

  pagehide(scope: string | null, now: number): void {
    if (!this.valid(now)) return;
    if (!scope || this.data?.scope !== scope) {
      this.discard();
      return;
    }
    this.end(now);
  }

  deadline(): number | null {
    return this.data ? this.data.lastActivity + FOREGROUND_IDLE_MS : null;
  }
}
