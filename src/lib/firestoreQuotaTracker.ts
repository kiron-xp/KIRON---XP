// Official Google Cloud Firestore (Enterprise Edition) Spark Plan Free Tier Daily Limits
// Verified metric: 'Free daily read units per project' = 50,000 (4 KiB tranches)
// Verified metric: 'Free daily write units per project' = 40,000 (1 KiB tranches)
export const FIRESTORE_DAILY_FREE_READ_LIMIT = 50000;
export const FIRESTORE_DAILY_FREE_WRITE_LIMIT = 40000;

const SERVER_CACHE_KEY = 'kiron_firestore_quota_server_v2';
const PENDING_DELTA_KEY = 'kiron_firestore_quota_pending_v2';
const LEGACY_READ_KEY = 'kiron_firestore_daily_reads_v1';
const LEGACY_WRITE_KEY = 'kiron_firestore_daily_writes_v1';

export interface ServerQuotaState {
  dateKey: string;
  readUnits: number;
  writeUnits: number;
  readExhausted: boolean;
  writeExhausted: boolean;
  updatedAt: number;
  syncedFromServer: boolean;
}

export interface PendingQuotaDelta {
  dateKey: string;
  readDelta: number;
  writeDelta: number;
  readExhausted: boolean;
  writeExhausted: boolean;
  updatedAt: number;
}

export interface FirestoreDailyQuotaStatus {
  dateKey: string;
  limit: number;
  used: number;
  remaining: number;
  exhausted: boolean;
  writeLimit: number;
  writeUsed: number;
  writeRemaining: number;
  writeExhausted: boolean;
  syncedFromServer: boolean;
  updatedAt: number;
}

export interface QuotaResetInfo {
  nextResetMs: number;
  remainingMs: number;
  remainingHours: number;
  remainingMinutes: number;
  dhakaResetTimeLabel: string;
}

const listeners = new Set<(status: FirestoreDailyQuotaStatus) => void>();
let onPendingChangedHandler: (() => void) | null = null;
let flushInProgress = false;
let deferredServerSnapshot: ServerQuotaState | null = null;

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

export function registerQuotaFlushScheduler(handler: () => void): () => void {
  onPendingChangedHandler = handler;
  return () => {
    if (onPendingChangedHandler === handler) {
      onPendingChangedHandler = null;
    }
  };
}

export function getFirebaseQuotaDateKey(now: Date = new Date()): string {
  try {
    // Firebase resets daily quotas at midnight Pacific Time (America/Los_Angeles)
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
    const month = parts.find((p) => p.type === 'month')?.value ?? '01';
    const day = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${year}-${month}-${day}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function getQuotaResetInfo(now: Date = new Date()): QuotaResetInfo {
  try {
    // Find current Pacific Time hour/minute/second
    const ptParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(now);

    const h = Number(ptParts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    const m = Number(ptParts.find((p) => p.type === 'minute')?.value ?? '0');
    const s = Number(ptParts.find((p) => p.type === 'second')?.value ?? '0');

    const elapsedTodaySec = h * 3600 + m * 60 + s;
    const remainingSec = Math.max(60, 24 * 3600 - elapsedTodaySec);
    const nextResetMs = now.getTime() + remainingSec * 1000;

    // Account accurately for PST (UTC-8) vs PDT (UTC-7) when displaying Dhaka time
    const nextResetDate = new Date(nextResetMs);
    const dhakaTime = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Dhaka',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(nextResetDate);

    // Round to nearest hour label (1:00 PM / 2:00 PM) cleanly
    const roundedDhaka = dhakaTime.replace(/:\d{2}\s/, ':00 ');

    const remainingHours = Math.floor(remainingSec / 3600);
    const remainingMinutes = Math.floor((remainingSec % 3600) / 60);

    return {
      nextResetMs,
      remainingMs: remainingSec * 1000,
      remainingHours,
      remainingMinutes,
      dhakaResetTimeLabel: roundedDhaka,
    };
  } catch {
    const fallbackMs = 12 * 3600 * 1000;
    return {
      nextResetMs: now.getTime() + fallbackMs,
      remainingMs: fallbackMs,
      remainingHours: 12,
      remainingMinutes: 0,
      dhakaResetTimeLabel: '1:00 PM',
    };
  }
}

function emptyServerState(dateKey: string): ServerQuotaState {
  return {
    dateKey,
    readUnits: 0,
    writeUnits: 0,
    readExhausted: false,
    writeExhausted: false,
    updatedAt: 0,
    syncedFromServer: false,
  };
}

function emptyPendingState(dateKey: string): PendingQuotaDelta {
  return {
    dateKey,
    readDelta: 0,
    writeDelta: 0,
    readExhausted: false,
    writeExhausted: false,
    updatedAt: 0,
  };
}

function readLegacyTotalsForToday(todayKey: string): { reads: number; writes: number; rExh: boolean; wExh: boolean } {
  try {
    const rawR = localStorage.getItem(LEGACY_READ_KEY);
    const rawW = localStorage.getItem(LEGACY_WRITE_KEY);
    const parsedR = rawR ? (JSON.parse(rawR) as { dateKey?: string; usedUnits?: number; exhausted?: boolean }) : null;
    const parsedW = rawW ? (JSON.parse(rawW) as { dateKey?: string; usedUnits?: number; exhausted?: boolean }) : null;
    return {
      reads: parsedR?.dateKey === todayKey && typeof parsedR.usedUnits === 'number' ? Math.max(0, Math.floor(parsedR.usedUnits)) : 0,
      writes: parsedW?.dateKey === todayKey && typeof parsedW.usedUnits === 'number' ? Math.max(0, Math.floor(parsedW.usedUnits)) : 0,
      rExh: parsedR?.dateKey === todayKey && Boolean(parsedR.exhausted),
      wExh: parsedW?.dateKey === todayKey && Boolean(parsedW.exhausted),
    };
  } catch {
    return { reads: 0, writes: 0, rExh: false, wExh: false };
  }
}

function loadServerState(): ServerQuotaState {
  const todayKey = getFirebaseQuotaDateKey();
  try {
    const raw = localStorage.getItem(SERVER_CACHE_KEY);
    if (!raw) {
      return emptyServerState(todayKey);
    }
    const parsed = JSON.parse(raw) as Partial<ServerQuotaState>;
    if (parsed.dateKey !== todayKey) {
      return emptyServerState(todayKey);
    }
    return {
      dateKey: todayKey,
      readUnits:
        typeof parsed.readUnits === 'number' && Number.isFinite(parsed.readUnits) && parsed.readUnits >= 0
          ? Math.floor(parsed.readUnits)
          : 0,
      writeUnits:
        typeof parsed.writeUnits === 'number' && Number.isFinite(parsed.writeUnits) && parsed.writeUnits >= 0
          ? Math.floor(parsed.writeUnits)
          : 0,
      readExhausted: Boolean(parsed.readExhausted),
      writeExhausted: Boolean(parsed.writeExhausted),
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
      syncedFromServer: Boolean(parsed.syncedFromServer),
    };
  } catch {
    return emptyServerState(todayKey);
  }
}

function saveServerState(state: ServerQuotaState): void {
  try {
    localStorage.setItem(SERVER_CACHE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

function loadPendingState(): PendingQuotaDelta {
  const todayKey = getFirebaseQuotaDateKey();
  try {
    const raw = localStorage.getItem(PENDING_DELTA_KEY);
    if (!raw) {
      const legacy = readLegacyTotalsForToday(todayKey);
      if (legacy.reads > 0 || legacy.writes > 0 || legacy.rExh || legacy.wExh) {
        const migrated: PendingQuotaDelta = {
          dateKey: todayKey,
          readDelta: legacy.reads,
          writeDelta: legacy.writes,
          readExhausted: legacy.rExh,
          writeExhausted: legacy.wExh,
          updatedAt: Date.now(),
        };
        savePendingStateOnly(migrated);
        try {
          localStorage.removeItem(LEGACY_READ_KEY);
          localStorage.removeItem(LEGACY_WRITE_KEY);
        } catch {
          // ignore
        }
        return migrated;
      }
      return emptyPendingState(todayKey);
    }
    const parsed = JSON.parse(raw) as Partial<PendingQuotaDelta>;
    if (parsed.dateKey !== todayKey) {
      return emptyPendingState(todayKey);
    }
    return {
      dateKey: todayKey,
      readDelta:
        typeof parsed.readDelta === 'number' && Number.isFinite(parsed.readDelta) && parsed.readDelta >= 0
          ? Math.floor(parsed.readDelta)
          : 0,
      writeDelta:
        typeof parsed.writeDelta === 'number' && Number.isFinite(parsed.writeDelta) && parsed.writeDelta >= 0
          ? Math.floor(parsed.writeDelta)
          : 0,
      readExhausted: Boolean(parsed.readExhausted),
      writeExhausted: Boolean(parsed.writeExhausted),
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    return emptyPendingState(todayKey);
  }
}

function savePendingStateOnly(pending: PendingQuotaDelta): void {
  try {
    localStorage.setItem(PENDING_DELTA_KEY, JSON.stringify(pending));
  } catch {
    // ignore storage quota errors
  }
}

function toStatus(
  server: ServerQuotaState = loadServerState(),
  pending: PendingQuotaDelta = loadPendingState()
): FirestoreDailyQuotaStatus {
  const todayKey = getFirebaseQuotaDateKey();
  const s = server.dateKey === todayKey ? server : emptyServerState(todayKey);
  const p = pending.dateKey === todayKey ? pending : emptyPendingState(todayKey);

  const readExhausted = s.readExhausted || p.readExhausted;
  const rawUsed = s.readUnits + p.readDelta;
  const used = readExhausted
    ? Math.max(FIRESTORE_DAILY_FREE_READ_LIMIT, rawUsed)
    : Math.min(FIRESTORE_DAILY_FREE_READ_LIMIT, Math.max(0, rawUsed));
  const remaining = readExhausted ? 0 : Math.max(0, FIRESTORE_DAILY_FREE_READ_LIMIT - used);

  const writeExhausted = s.writeExhausted || p.writeExhausted;
  const rawWriteUsed = s.writeUnits + p.writeDelta;
  const writeUsed = writeExhausted
    ? Math.max(FIRESTORE_DAILY_FREE_WRITE_LIMIT, rawWriteUsed)
    : Math.min(FIRESTORE_DAILY_FREE_WRITE_LIMIT, Math.max(0, rawWriteUsed));
  const writeRemaining = writeExhausted ? 0 : Math.max(0, FIRESTORE_DAILY_FREE_WRITE_LIMIT - writeUsed);

  return {
    dateKey: todayKey,
    limit: FIRESTORE_DAILY_FREE_READ_LIMIT,
    used: Math.min(FIRESTORE_DAILY_FREE_READ_LIMIT, used),
    remaining,
    exhausted: readExhausted || remaining === 0,
    writeLimit: FIRESTORE_DAILY_FREE_WRITE_LIMIT,
    writeUsed: Math.min(FIRESTORE_DAILY_FREE_WRITE_LIMIT, writeUsed),
    writeRemaining,
    writeExhausted: writeExhausted || writeRemaining === 0,
    syncedFromServer: s.syncedFromServer,
    updatedAt: Math.max(s.updatedAt, p.updatedAt),
  };
}

function notifyListeners(
  server: ServerQuotaState = loadServerState(),
  pending: PendingQuotaDelta = loadPendingState()
): void {
  const status = toStatus(server, pending);
  for (const listener of listeners) {
    listener(status);
  }
}

export function getFirestoreDailyQuotaStatus(): FirestoreDailyQuotaStatus {
  return toStatus(loadServerState(), loadPendingState());
}

export function isFirestoreWriteQuotaExhausted(): boolean {
  const s = loadServerState();
  const p = loadPendingState();
  return s.writeExhausted || p.writeExhausted;
}

export function markFirestoreWriteQuotaExhausted(): void {
  const todayKey = getFirebaseQuotaDateKey();
  const pending = loadPendingState();
  const server = loadServerState();
  if (server.writeExhausted && pending.writeExhausted) return;
  const nextPending: PendingQuotaDelta = {
    ...pending,
    dateKey: todayKey,
    writeExhausted: true,
    updatedAt: Date.now(),
  };
  savePendingStateOnly(nextPending);
  notifyListeners(server, nextPending);
}

export function clearFirestoreWriteQuotaExhausted(): void {
  const todayKey = getFirebaseQuotaDateKey();
  const server = loadServerState();
  const pending = loadPendingState();
  if (!server.writeExhausted && !pending.writeExhausted) return;
  const nextServer: ServerQuotaState = {
    ...server,
    dateKey: todayKey,
    writeUnits: server.writeUnits >= FIRESTORE_DAILY_FREE_WRITE_LIMIT ? 0 : server.writeUnits,
    writeExhausted: false,
  };
  const nextPending: PendingQuotaDelta = {
    ...pending,
    dateKey: todayKey,
    writeExhausted: false,
    updatedAt: Date.now(),
  };
  saveServerState(nextServer);
  savePendingStateOnly(nextPending);
  notifyListeners(nextServer, nextPending);
}

export function markFirestoreDailyQuotaExhausted(): void {
  const todayKey = getFirebaseQuotaDateKey();
  const pending = loadPendingState();
  const server = loadServerState();
  if (server.readExhausted && pending.readExhausted) return;
  const nextPending: PendingQuotaDelta = {
    ...pending,
    dateKey: todayKey,
    readExhausted: true,
    updatedAt: Date.now(),
  };
  savePendingStateOnly(nextPending);
  notifyListeners(server, nextPending);
  onPendingChangedHandler?.();
}

export function clearFirestoreDailyQuotaExhausted(): void {
  const todayKey = getFirebaseQuotaDateKey();
  const server = loadServerState();
  const pending = loadPendingState();
  if (!server.readExhausted && !pending.readExhausted) return;
  const nextServer: ServerQuotaState = {
    ...server,
    dateKey: todayKey,
    readUnits: server.readUnits >= FIRESTORE_DAILY_FREE_READ_LIMIT ? 0 : server.readUnits,
    readExhausted: false,
  };
  const nextPending: PendingQuotaDelta = {
    ...pending,
    dateKey: todayKey,
    readExhausted: false,
    updatedAt: Date.now(),
  };
  saveServerState(nextServer);
  savePendingStateOnly(nextPending);
  notifyListeners(nextServer, nextPending);
}

export function subscribeFirestoreDailyQuota(
  listener: (status: FirestoreDailyQuotaStatus) => void
): () => void {
  listeners.add(listener);
  listener(getFirestoreDailyQuotaStatus());

  const handleStorage = (e: StorageEvent) => {
    if (e.key === SERVER_CACHE_KEY || e.key === PENDING_DELTA_KEY) {
      listener(getFirestoreDailyQuotaStatus());
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', handleStorage);
  }

  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', handleStorage);
    }
  };
}

function getUtf8ByteLength(text: string): number {
  if (!text) return 0;
  if (utf8Encoder) {
    return utf8Encoder.encode(text).length;
  }
  return unescape(encodeURIComponent(text)).length;
}

function estimatePayloadBytes(data: unknown): number {
  if (!data || typeof data !== 'object') return 128;
  // ~32 bytes for Firestore document metadata & path header
  let bytes = 32;
  for (const [key, val] of Object.entries(data as Record<string, unknown>)) {
    bytes += getUtf8ByteLength(key) + 1;
    if (typeof val === 'string') {
      bytes += getUtf8ByteLength(val) + 1;
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      bytes += 8;
    } else if (val !== null && val !== undefined) {
      try {
        bytes += getUtf8ByteLength(JSON.stringify(val));
      } catch {
        bytes += 64;
      }
    }
  }
  return bytes;
}

// Firestore Enterprise Edition: 1 read unit per 4 KiB (4,096 bytes) tranche, min 1 unit
export function estimateDocReadUnits(data: unknown): number {
  if (!data || typeof data !== 'object') return 1;
  return Math.max(1, Math.ceil(estimatePayloadBytes(data) / 4096));
}

// Firestore Enterprise Edition: 1 write unit per 1 KiB (1,024 bytes) tranche, min 1 unit
export function estimateDocWriteUnits(data?: unknown): number {
  if (!data || typeof data !== 'object') return 1;
  return Math.max(1, Math.ceil(estimatePayloadBytes(data) / 1024));
}

export function recordFirestoreReadUnits(units: number, options?: { skipFlushTrigger?: boolean }): void {
  const cleanUnits = Math.max(0, Math.floor(units));
  if (cleanUnits <= 0) return;
  const todayKey = getFirebaseQuotaDateKey();
  const pending = loadPendingState();
  const nextPending: PendingQuotaDelta = {
    ...pending,
    dateKey: todayKey,
    readDelta: pending.readDelta + cleanUnits,
    updatedAt: Date.now(),
  };
  savePendingStateOnly(nextPending);
  notifyListeners(loadServerState(), nextPending);
  if (!options?.skipFlushTrigger) {
    onPendingChangedHandler?.();
  }
}

export function recordFirestoreWriteUnits(units: number, options?: { skipFlushTrigger?: boolean }): void {
  const cleanUnits = Math.max(0, Math.floor(units));
  if (cleanUnits <= 0) return;
  const todayKey = getFirebaseQuotaDateKey();
  const pending = loadPendingState();
  const nextPending: PendingQuotaDelta = {
    ...pending,
    dateKey: todayKey,
    writeDelta: pending.writeDelta + cleanUnits,
    updatedAt: Date.now(),
  };
  savePendingStateOnly(nextPending);
  notifyListeners(loadServerState(), nextPending);
  if (!options?.skipFlushTrigger) {
    onPendingChangedHandler?.();
  }
}

// Shared Firestore /quotaStats/{dateKey} atomic synchronization helpers
export function applyServerQuotaSnapshot(
  raw: {
    dateKey?: string;
    readUnits?: number;
    writeUnits?: number;
    readExhausted?: boolean;
    writeExhausted?: boolean;
    updatedAt?: number;
  },
  hasPendingLocalWrites: boolean
): void {
  // Never process optimistic local snapshots during flush or pre-ack stage
  if (hasPendingLocalWrites) return;
  const todayKey = getFirebaseQuotaDateKey();
  if (raw.dateKey && raw.dateKey !== todayKey) return;

  const incoming: ServerQuotaState = {
    dateKey: todayKey,
    readUnits: typeof raw.readUnits === 'number' && Number.isFinite(raw.readUnits) ? Math.max(0, Math.floor(raw.readUnits)) : 0,
    writeUnits: typeof raw.writeUnits === 'number' && Number.isFinite(raw.writeUnits) ? Math.max(0, Math.floor(raw.writeUnits)) : 0,
    readExhausted: Boolean(raw.readExhausted),
    writeExhausted: Boolean(raw.writeExhausted),
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
    syncedFromServer: true,
  };

  if (flushInProgress) {
    deferredServerSnapshot = incoming;
    return;
  }

  const current = loadServerState();
  const merged: ServerQuotaState = {
    dateKey: todayKey,
    readUnits: Math.max(current.readUnits, incoming.readUnits),
    writeUnits: Math.max(current.writeUnits, incoming.writeUnits),
    readExhausted: current.readExhausted || incoming.readExhausted,
    writeExhausted: current.writeExhausted || incoming.writeExhausted,
    updatedAt: Math.max(current.updatedAt, incoming.updatedAt),
    syncedFromServer: true,
  };
  saveServerState(merged);
  notifyListeners(merged, loadPendingState());
}

export function markQuotaServerSyncedIfMissing(dateKey: string): void {
  const todayKey = getFirebaseQuotaDateKey();
  if (dateKey !== todayKey || flushInProgress) return;
  const current = loadServerState();
  if (current.syncedFromServer) return;
  const next: ServerQuotaState = {
    ...current,
    dateKey: todayKey,
    syncedFromServer: true,
  };
  saveServerState(next);
  notifyListeners(next, loadPendingState());
}

export function peekPendingQuotaDeltas(): PendingQuotaDelta {
  return loadPendingState();
}

export function beginQuotaFlush(): PendingQuotaDelta | null {
  if (flushInProgress) return null;
  const pending = loadPendingState();
  if (
    pending.readDelta === 0 &&
    pending.writeDelta === 0 &&
    !pending.readExhausted &&
    !pending.writeExhausted
  ) {
    return null;
  }
  flushInProgress = true;
  deferredServerSnapshot = null;
  return pending;
}

export function finishQuotaFlushSuccess(flushed: PendingQuotaDelta, selfWriteUnits: number = 1): void {
  const todayKey = getFirebaseQuotaDateKey();
  const currentPending = loadPendingState();
  const nextPending: PendingQuotaDelta =
    currentPending.dateKey === flushed.dateKey
      ? {
          dateKey: todayKey,
          readDelta: Math.max(0, currentPending.readDelta - flushed.readDelta),
          writeDelta: Math.max(0, currentPending.writeDelta - flushed.writeDelta),
          readExhausted: currentPending.readExhausted,
          writeExhausted: currentPending.writeExhausted,
          updatedAt: Date.now(),
        }
      : currentPending;

  const currentServer = loadServerState();
  const optimisticReads =
    (currentServer.dateKey === flushed.dateKey ? currentServer.readUnits : 0) + flushed.readDelta;
  const optimisticWrites =
    (currentServer.dateKey === flushed.dateKey ? currentServer.writeUnits : 0) +
    flushed.writeDelta +
    selfWriteUnits;

  const snap = deferredServerSnapshot;
  const nextServer: ServerQuotaState = {
    dateKey: todayKey,
    readUnits: Math.max(optimisticReads, snap?.dateKey === todayKey ? snap.readUnits : 0),
    writeUnits: Math.max(optimisticWrites, snap?.dateKey === todayKey ? snap.writeUnits : 0),
    readExhausted: currentServer.readExhausted || flushed.readExhausted || Boolean(snap?.readExhausted),
    writeExhausted: currentServer.writeExhausted || flushed.writeExhausted || Boolean(snap?.writeExhausted),
    updatedAt: Math.max(Date.now(), snap?.updatedAt ?? 0),
    syncedFromServer: true,
  };

  deferredServerSnapshot = null;
  flushInProgress = false;
  saveServerState(nextServer);
  savePendingStateOnly(nextPending);
  notifyListeners(nextServer, nextPending);
}

export function finishQuotaFlushFailure(): void {
  const todayKey = getFirebaseQuotaDateKey();
  const snap = deferredServerSnapshot;
  deferredServerSnapshot = null;
  flushInProgress = false;
  if (snap && snap.dateKey === todayKey) {
    const current = loadServerState();
    const merged: ServerQuotaState = {
      dateKey: todayKey,
      readUnits: Math.max(current.readUnits, snap.readUnits),
      writeUnits: Math.max(current.writeUnits, snap.writeUnits),
      readExhausted: current.readExhausted || snap.readExhausted,
      writeExhausted: current.writeExhausted || snap.writeExhausted,
      updatedAt: Math.max(current.updatedAt, snap.updatedAt),
      syncedFromServer: true,
    };
    saveServerState(merged);
    notifyListeners(merged, loadPendingState());
  }
}
