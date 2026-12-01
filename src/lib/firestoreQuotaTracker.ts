export const FIRESTORE_DAILY_FREE_READ_LIMIT = 50000;
export const FIRESTORE_DAILY_FREE_WRITE_LIMIT = 20000;

const QUOTA_STORAGE_KEY = 'kiron_firestore_daily_reads_v1';
const WRITE_QUOTA_STORAGE_KEY = 'kiron_firestore_daily_writes_v1';

interface DailyReadState {
  dateKey: string;
  usedUnits: number;
  exhausted: boolean;
  updatedAt: number;
}

interface DailyWriteState {
  dateKey: string;
  usedUnits: number;
  exhausted: boolean;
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
  updatedAt: number;
}

const listeners = new Set<(status: FirestoreDailyQuotaStatus) => void>();

export function getFirebaseQuotaDateKey(now: Date = new Date()): string {
  try {
    // Firebase resets daily Spark quotas at midnight Pacific Time (America/Los_Angeles)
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

function loadState(): DailyReadState {
  const todayKey = getFirebaseQuotaDateKey();
  try {
    const raw = localStorage.getItem(QUOTA_STORAGE_KEY);
    if (!raw) {
      return {
        dateKey: todayKey,
        usedUnits: 0,
        exhausted: false,
        updatedAt: Date.now(),
      };
    }
    const parsed = JSON.parse(raw) as Partial<DailyReadState>;
    if (parsed.dateKey !== todayKey) {
      return {
        dateKey: todayKey,
        usedUnits: 0,
        exhausted: false,
        updatedAt: Date.now(),
      };
    }
    const usedUnits =
      typeof parsed.usedUnits === 'number' && Number.isFinite(parsed.usedUnits) && parsed.usedUnits >= 0
        ? Math.floor(parsed.usedUnits)
        : 0;
    return {
      dateKey: todayKey,
      usedUnits,
      exhausted: Boolean(parsed.exhausted),
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return {
      dateKey: todayKey,
      usedUnits: 0,
      exhausted: false,
      updatedAt: Date.now(),
    };
  }
}

function loadWriteState(): DailyWriteState {
  const todayKey = getFirebaseQuotaDateKey();
  try {
    const raw = localStorage.getItem(WRITE_QUOTA_STORAGE_KEY);
    if (!raw) {
      return {
        dateKey: todayKey,
        usedUnits: 0,
        exhausted: false,
        updatedAt: Date.now(),
      };
    }
    const parsed = JSON.parse(raw) as Partial<DailyWriteState>;
    if (parsed.dateKey !== todayKey) {
      return {
        dateKey: todayKey,
        usedUnits: 0,
        exhausted: false,
        updatedAt: Date.now(),
      };
    }
    const usedUnits =
      typeof parsed.usedUnits === 'number' && Number.isFinite(parsed.usedUnits) && parsed.usedUnits >= 0
        ? Math.floor(parsed.usedUnits)
        : 0;
    return {
      dateKey: todayKey,
      usedUnits,
      exhausted: Boolean(parsed.exhausted),
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return {
      dateKey: todayKey,
      usedUnits: 0,
      exhausted: false,
      updatedAt: Date.now(),
    };
  }
}

function toStatus(state: DailyReadState, writeState: DailyWriteState = loadWriteState()): FirestoreDailyQuotaStatus {
  const used = state.exhausted
    ? FIRESTORE_DAILY_FREE_READ_LIMIT
    : Math.min(FIRESTORE_DAILY_FREE_READ_LIMIT, Math.max(0, state.usedUnits));
  const remaining = Math.max(0, FIRESTORE_DAILY_FREE_READ_LIMIT - used);
  const writeUsed = writeState.exhausted
    ? FIRESTORE_DAILY_FREE_WRITE_LIMIT
    : Math.min(FIRESTORE_DAILY_FREE_WRITE_LIMIT, Math.max(0, writeState.usedUnits));
  const writeRemaining = Math.max(0, FIRESTORE_DAILY_FREE_WRITE_LIMIT - writeUsed);
  return {
    dateKey: state.dateKey,
    limit: FIRESTORE_DAILY_FREE_READ_LIMIT,
    used,
    remaining,
    exhausted: state.exhausted || remaining === 0,
    writeLimit: FIRESTORE_DAILY_FREE_WRITE_LIMIT,
    writeUsed,
    writeRemaining,
    writeExhausted: writeState.exhausted || writeRemaining === 0,
    updatedAt: Math.max(state.updatedAt, writeState.updatedAt),
  };
}

function notifyListeners(state: DailyReadState = loadState(), writeState: DailyWriteState = loadWriteState()): void {
  const status = toStatus(state, writeState);
  for (const listener of listeners) {
    listener(status);
  }
}

function saveState(state: DailyReadState): void {
  try {
    localStorage.setItem(QUOTA_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
  notifyListeners(state, loadWriteState());
}

function saveWriteState(writeState: DailyWriteState): void {
  try {
    localStorage.setItem(WRITE_QUOTA_STORAGE_KEY, JSON.stringify(writeState));
  } catch {
    // ignore storage quota errors
  }
  notifyListeners(loadState(), writeState);
}

export function getFirestoreDailyQuotaStatus(): FirestoreDailyQuotaStatus {
  return toStatus(loadState(), loadWriteState());
}

export function isFirestoreWriteQuotaExhausted(): boolean {
  return loadWriteState().exhausted;
}

export function markFirestoreWriteQuotaExhausted(): void {
  const current = loadWriteState();
  if (current.exhausted) return;
  saveWriteState({
    dateKey: getFirebaseQuotaDateKey(),
    usedUnits: Math.max(current.usedUnits, FIRESTORE_DAILY_FREE_WRITE_LIMIT),
    exhausted: true,
    updatedAt: Date.now(),
  });
}

export function clearFirestoreWriteQuotaExhausted(): void {
  const current = loadWriteState();
  if (!current.exhausted) return;
  saveWriteState({
    dateKey: getFirebaseQuotaDateKey(),
    usedUnits: current.usedUnits >= FIRESTORE_DAILY_FREE_WRITE_LIMIT ? 0 : current.usedUnits,
    exhausted: false,
    updatedAt: Date.now(),
  });
}

export function subscribeFirestoreDailyQuota(
  listener: (status: FirestoreDailyQuotaStatus) => void
): () => void {
  listeners.add(listener);
  listener(getFirestoreDailyQuotaStatus());

  const handleStorage = (e: StorageEvent) => {
    if (e.key === QUOTA_STORAGE_KEY || e.key === WRITE_QUOTA_STORAGE_KEY) {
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

function estimatePayloadBytes(data: unknown): number {
  if (!data || typeof data !== 'object') return 256;
  let bytes = 0;
  for (const [key, val] of Object.entries(data as Record<string, unknown>)) {
    bytes += key.length + 16;
    if (typeof val === 'string') {
      bytes += val.length;
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      bytes += 8;
    } else if (val !== null && val !== undefined) {
      try {
        bytes += JSON.stringify(val).length;
      } catch {
        bytes += 64;
      }
    }
  }
  return bytes;
}

export function estimateDocReadUnits(data: unknown): number {
  if (!data || typeof data !== 'object') return 1;
  return Math.max(1, Math.ceil(estimatePayloadBytes(data) / 4096));
}

export function estimateDocWriteUnits(data?: unknown): number {
  if (!data || typeof data !== 'object') return 1;
  return Math.max(1, Math.ceil(estimatePayloadBytes(data) / 1024));
}

export function recordFirestoreReadUnits(units: number): void {
  const cleanUnits = Math.max(0, Math.floor(units));
  if (cleanUnits <= 0) return;
  const current = loadState();
  const next: DailyReadState = {
    ...current,
    usedUnits: current.usedUnits + cleanUnits,
    updatedAt: Date.now(),
  };
  saveState(next);
}

export function recordFirestoreWriteUnits(units: number): void {
  const cleanUnits = Math.max(0, Math.floor(units));
  if (cleanUnits <= 0) return;
  const current = loadWriteState();
  const next: DailyWriteState = {
    ...current,
    usedUnits: current.usedUnits + cleanUnits,
    updatedAt: Date.now(),
  };
  saveWriteState(next);
}

export function markFirestoreDailyQuotaExhausted(): void {
  const current = loadState();
  if (current.exhausted) return;
  saveState({
    ...current,
    usedUnits: Math.max(current.usedUnits, FIRESTORE_DAILY_FREE_READ_LIMIT),
    exhausted: true,
    updatedAt: Date.now(),
  });
}

export function clearFirestoreDailyQuotaExhausted(): void {
  const current = loadState();
  if (!current.exhausted) return;
  saveState({
    ...current,
    usedUnits: current.usedUnits >= FIRESTORE_DAILY_FREE_READ_LIMIT ? 0 : current.usedUnits,
    exhausted: false,
    updatedAt: Date.now(),
  });
}
