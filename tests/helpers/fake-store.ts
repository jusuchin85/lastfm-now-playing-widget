import type { Snapshot } from "../../src/shared/model.js";
import type { FakeClock } from "./fake-clock.js";

interface Entry<T> {
  value: T;
  expiresAt: number;
}

interface StoreState {
  snapshots: Map<string, Entry<Snapshot>>;
  locks: Map<string, Entry<string>>;
  windows: Map<string, Entry<Map<string, number>>>;
  cooldowns: Map<string, Entry<number>>;
}

export type WindowResult = { allowed: true; retryAt: null } | { allowed: false; retryAt: number };

function positiveInteger(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError("Store limits and durations must be positive integers.");
  }
}

export class FakeStore {
  constructor(
    private readonly clock: FakeClock,
    private readonly state: StoreState = {
      snapshots: new Map(),
      locks: new Map(),
      windows: new Map(),
      cooldowns: new Map(),
    },
  ) {}

  fork(): FakeStore {
    return new FakeStore(this.clock, this.state);
  }

  private read<T>(entries: Map<string, Entry<T>>, key: string): T | null {
    const entry = entries.get(key);
    if (entry === undefined) {
      return null;
    }
    if (entry.expiresAt <= this.clock.now()) {
      entries.delete(key);
      return null;
    }
    return entry.value;
  }

  async getSnapshot(key: string): Promise<Snapshot | null> {
    const snapshot = this.read(this.state.snapshots, key);
    return snapshot === null ? null : structuredClone(snapshot);
  }

  async deleteSnapshot(key: string): Promise<void> {
    this.state.snapshots.delete(key);
  }

  async acquireRefreshLock(key: string, token: string, leaseMs: number): Promise<boolean> {
    positiveInteger(leaseMs);
    if (token === "") {
      throw new TypeError("A refresh lock requires a non-empty ownership token.");
    }
    if (this.read(this.state.locks, key) !== null) {
      return false;
    }
    this.state.locks.set(key, { value: token, expiresAt: this.clock.now() + leaseMs });
    return true;
  }

  async releaseRefreshLock(key: string, token: string): Promise<boolean> {
    if (this.read(this.state.locks, key) !== token) {
      return false;
    }
    this.state.locks.delete(key);
    return true;
  }

  async publishSnapshotIfOwner(
    lockKey: string,
    token: string,
    snapshotKey: string,
    snapshot: Snapshot,
  ): Promise<boolean> {
    if (this.read(this.state.locks, lockKey) !== token) {
      return false;
    }
    const expiresAt = Date.parse(snapshot.expiresAt);
    if (!snapshot.cacheable || !Number.isFinite(expiresAt) || expiresAt <= this.clock.now()) {
      throw new TypeError("Only a cacheable, unexpired snapshot can be stored.");
    }
    this.state.snapshots.set(snapshotKey, { value: structuredClone(snapshot), expiresAt });
    return true;
  }

  async consumeWindow(
    key: string,
    requestId: string,
    limit: number,
    windowMs: number,
    ttlMs: number,
  ): Promise<WindowResult> {
    positiveInteger(limit);
    positiveInteger(windowMs);
    positiveInteger(ttlMs);
    if (ttlMs < windowMs || requestId === "") {
      throw new RangeError("A budget needs a unique request ID and a TTL covering its window.");
    }

    const now = this.clock.now();
    const entries = this.read(this.state.windows, key) ?? new Map<string, number>();
    for (const [id, time] of entries) {
      if (time <= now - windowMs) {
        entries.delete(id);
      }
    }
    if (entries.has(requestId)) {
      throw new Error("A budget request ID must not be reused inside its rolling window.");
    }
    if (entries.size >= limit) {
      const oldest = entries.values().next().value;
      if (oldest === undefined) {
        throw new Error("The fake budget has an inconsistent admission count.");
      }
      return { allowed: false, retryAt: oldest + windowMs };
    }

    entries.set(requestId, now);
    this.state.windows.set(key, { value: entries, expiresAt: now + ttlMs });
    return { allowed: true, retryAt: null };
  }

  async getCooldown(key: string): Promise<number | null> {
    return this.read(this.state.cooldowns, key);
  }

  async setCooldown(key: string, retryAt: number): Promise<void> {
    if (!Number.isSafeInteger(retryAt) || retryAt <= this.clock.now()) {
      throw new RangeError("A cooldown must end at a future integer timestamp.");
    }
    const until = Math.max(this.read(this.state.cooldowns, key) ?? retryAt, retryAt);
    this.state.cooldowns.set(key, { value: until, expiresAt: until });
  }
}
