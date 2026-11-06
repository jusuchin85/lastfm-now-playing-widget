import { ServiceError } from '../service/errors.js'
import { type Reporter, reportDiagnostic } from '../service/runtime.js'
import type { Snapshot } from '../shared/model.js'

export type WindowResult =
  | { readonly allowed: true; readonly retryAt: null }
  | { readonly allowed: false; readonly retryAt: number }

export interface WindowGuard {
  readonly cooldownKeys?: readonly string[]
  readonly lock?: { readonly key: string; readonly token: string }
}

export interface SnapshotStore {
  getSnapshot(key: string, signal?: AbortSignal): Promise<Snapshot | null>
  acquireRefreshLock(
    key: string,
    token: string,
    leaseMs: number,
  ): Promise<boolean>
  releaseRefreshLock(key: string, token: string): Promise<boolean>
  publishSnapshotIfOwner(
    lockKey: string,
    token: string,
    snapshotKey: string,
    snapshot: Snapshot,
  ): Promise<boolean>
  deleteSnapshotIfOwner(
    lockKey: string,
    token: string,
    snapshotKey: string,
  ): Promise<boolean>
  consumeWindow(
    key: string,
    requestId: string,
    limit: number,
    windowMs: number,
    ttlMs: number,
    guard?: WindowGuard,
  ): Promise<WindowResult>
  getCooldown(key: string): Promise<number | null>
  setCooldown(key: string, retryAt: number): Promise<void>
}

export async function storageOperation<T>(
  operation: () => Promise<T>,
  report: Reporter = reportDiagnostic,
): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (
      error instanceof ServiceError &&
      (error.kind === 'storage' || error.kind === 'refresh_busy')
    ) {
      throw error
    }
    report({ event: 'STORAGE_FAILED' })
    throw new ServiceError('storage')
  }
}
