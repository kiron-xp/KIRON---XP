import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  increment,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  Unsubscribe,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  AccountEntry,
  EmailEntry,
  NoteColor,
  NoteEntry,
  ProfileMediaEntry,
  ProfileMediaKind,
  RecoveryCode,
  SheetEntry,
  SiteEntryConfig,
  VaultData,
} from '../types';
import {
  db,
  handleFirestoreError,
  OperationType,
  pauseFirestoreNetwork,
  resumeFirestoreNetwork,
} from './firebase';
import {
  applyServerQuotaSnapshot,
  beginQuotaFlush,
  clearFirestoreDailyQuotaExhausted,
  clearFirestoreWriteQuotaExhausted,
  estimateDocReadUnits,
  estimateDocWriteUnits,
  finishQuotaFlushFailure,
  finishQuotaFlushSuccess,
  getFirebaseQuotaDateKey,
  isFirestoreWriteQuotaExhausted,
  markFirestoreDailyQuotaExhausted,
  markFirestoreWriteQuotaExhausted,
  markQuotaServerSyncedIfMissing,
  peekPendingQuotaDeltas,
  recordFirestoreReadUnits,
  recordFirestoreWriteUnits,
  registerQuotaFlushScheduler,
} from './firestoreQuotaTracker';
import {
  deleteCachedMediaBlob,
  loadCachedMediaBlob,
  loadPendingMediaOps,
  removePendingMediaOp,
  saveCachedMediaBlob,
} from './mediaCache';

const ACCOUNTS_PATH = 'accounts';
const EMAILS_PATH = 'emails';
const NOTES_PATH = 'notes';
const SHEETS_PATH = 'sheets';
const RECOVERY_PATH = 'recoveryCodes';
const PROFILE_MEDIA_PATH = 'profileMedia';
const SITE_CONFIG_PATH = 'siteConfig';
const QUOTA_STATS_PATH = 'quotaStats';
const SITE_CONFIG_DOC_ID = 'entry';
const SITE_CONFIG_CACHE_KEY = 'kiron_site_entry_cache_v1';
const SITE_NOTICE_STORAGE_KEY = 'kiron_site_notice_board_v1';
const SITE_CONFIG_PENDING_KEY = 'kiron_site_entry_pending_v1';
const SITE_NOTICE_PENDING_KEY = 'kiron_site_notice_pending_v1';
const MIGRATION_FLAG_KEY = 'kiron_firestore_migrated_v1';
const QUOTA_COOLDOWN_KEY = 'kiron_firestore_quota_cooldown_until_v1';
const WRITE_COOLDOWN_KEY = 'kiron_firestore_write_cooldown_until_v1';
const QUOTA_COOLDOWN_MS = 15 * 60 * 1000;

function isDateScopedCooldownActive(storageKey: string): boolean {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return false;
    const todayKey = getFirebaseQuotaDateKey();
    const parts = raw.split(':');
    if (parts.length === 2) {
      const [savedDate, untilStr] = parts;
      if (savedDate !== todayKey) {
        sessionStorage.removeItem(storageKey);
        return false;
      }
      const until = Number(untilStr);
      if (!Number.isFinite(until) || until <= Date.now()) {
        sessionStorage.removeItem(storageKey);
        return false;
      }
      return true;
    }
    const until = Number(raw);
    if (!Number.isFinite(until) || until <= Date.now()) {
      sessionStorage.removeItem(storageKey);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isFirestoreQuotaCooldownActive(): boolean {
  return isDateScopedCooldownActive(QUOTA_COOLDOWN_KEY);
}

export function isFirestoreWriteBlocked(): boolean {
  if (isFirestoreWriteQuotaExhausted()) return true;
  return isDateScopedCooldownActive(WRITE_COOLDOWN_KEY);
}

export function hasPendingSiteConfigSync(): boolean {
  return getEffectivePendingSiteTimestamp() > 0;
}

export function markFirestoreQuotaCooldown(isHardQuota: boolean = false): void {
  try {
    const todayKey = getFirebaseQuotaDateKey();
    sessionStorage.setItem(QUOTA_COOLDOWN_KEY, `${todayKey}:${Date.now() + QUOTA_COOLDOWN_MS}`);
  } catch {
    // ignore
  }
  if (isHardQuota) {
    markFirestoreDailyQuotaExhausted();
  }
}

export function markFirestoreWriteBlocked(isHardWriteQuota: boolean = false): void {
  try {
    const todayKey = getFirebaseQuotaDateKey();
    sessionStorage.setItem(WRITE_COOLDOWN_KEY, `${todayKey}:${Date.now() + QUOTA_COOLDOWN_MS}`);
  } catch {
    // ignore
  }
  if (isHardWriteQuota) {
    markFirestoreWriteQuotaExhausted();
    pauseFirestoreNetwork();
  }
}

export function clearFirestoreQuotaCooldown(): void {
  try {
    sessionStorage.removeItem(QUOTA_COOLDOWN_KEY);
  } catch {
    // ignore
  }
  clearFirestoreDailyQuotaExhausted();
}

export function clearFirestoreWriteBlocked(): void {
  try {
    sessionStorage.removeItem(WRITE_COOLDOWN_KEY);
  } catch {
    // ignore
  }
  clearFirestoreWriteQuotaExhausted();
  void resumeFirestoreNetwork();
}

async function runFirestoreWrite<T>(
  writeOp: () => Promise<T>,
  operationType: OperationType,
  path: string,
  timeoutMs: number = 10000,
  writeUnits: number | ((result: T) => number) = 1,
  bypassBlockedCheck: boolean = false
): Promise<T> {
  if (!bypassBlockedCheck && isFirestoreWriteBlocked()) {
    throw new Error('QUOTA_EXCEEDED');
  }
  if (bypassBlockedCheck) {
    await resumeFirestoreNetwork();
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      writeOp(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
          if (isOnline) {
            reject(Object.assign(new Error('Write request timed out'), { code: 'deadline-exceeded' }));
          } else {
            reject(Object.assign(new Error('the client is offline'), { code: 'unavailable' }));
          }
        }, timeoutMs);
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    clearFirestoreWriteBlocked();
    const resolvedUnits = typeof writeUnits === 'function' ? writeUnits(result) : writeUnits;
    recordFirestoreWriteUnits(resolvedUnits);
    return result;
  } catch (error) {
    if (timer !== undefined) clearTimeout(timer);
    if (isHardQuotaError(error) || (error instanceof Error && error.message === 'QUOTA_EXCEEDED')) {
      markFirestoreWriteBlocked(true);
      throw new Error('QUOTA_EXCEEDED');
    }
    if (isNetworkSyncError(error)) {
      throw new Error('NETWORK_SYNC_FAILED');
    }
    handleFirestoreError(error, operationType, path);
  }
}

export const DEFAULT_SITE_ENTRY_CONFIG: SiteEntryConfig = {
  id: SITE_CONFIG_DOC_ID,
  headerTitle: 'KIRON - XP',
  lockTitle: 'INFINITY - KIRON - XP',
  lockDesc: 'ENTER YOUR PASSWORD TO ACCESS THE WEBSITE',
  unlockBtnText: '',
  bio: '',
  noticeBoard: '',
  telegramUrl: '',
  whatsappUrl: '',
  tiktokUrl: '',
  instagramUrl: '',
  wechatUrl: '',
  facebookUrl: '',
  imoUrl: '',
  messengerUrl: '',
  whatsappUrl2: '',
  telegramUrl2: '',
  showSocialLinks: true,
  showLogo: true,
  overlayOpacity: 25,
  wallpaperDataUrl: undefined,
  insideWallpaperDataUrl: undefined,
  insideOverlayOpacity: 35,
  entryPasswordHash: undefined,
  sexPasswordHash: undefined,
  updatedAt: 0,
};

interface SavedSiteNoticeRecord {
  text: string;
  updatedAt: number;
}

function loadSavedSiteNotice(): SavedSiteNoticeRecord | null {
  try {
    const raw = localStorage.getItem(SITE_NOTICE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedSiteNoticeRecord>;
    if (typeof parsed.text !== 'string') return null;
    const updatedAt =
      typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
        ? parsed.updatedAt
        : 0;
    return { text: parsed.text, updatedAt };
  } catch {
    return null;
  }
}

function saveSiteNoticeRecord(text: string, updatedAt: number): void {
  try {
    const record: SavedSiteNoticeRecord = {
      text: String(text ?? '').trim().slice(0, 600),
      updatedAt,
    };
    localStorage.setItem(SITE_NOTICE_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // ignore storage quota errors
  }
}

function getPendingSiteConfigTimestamp(): number {
  try {
    const raw = localStorage.getItem(SITE_CONFIG_PENDING_KEY);
    if (!raw) return 0;
    const ts = Number(raw);
    return Number.isFinite(ts) && ts > 0 ? ts : 0;
  } catch {
    return 0;
  }
}

function getPendingSiteNoticeTimestamp(): number {
  try {
    const raw = localStorage.getItem(SITE_NOTICE_PENDING_KEY);
    if (!raw) return 0;
    const ts = Number(raw);
    return Number.isFinite(ts) && ts > 0 ? ts : 0;
  } catch {
    return 0;
  }
}

function getEffectivePendingSiteTimestamp(): number {
  return Math.max(getPendingSiteConfigTimestamp(), getPendingSiteNoticeTimestamp());
}

function markPendingSiteConfigSync(updatedAt: number): void {
  try {
    localStorage.setItem(SITE_CONFIG_PENDING_KEY, String(updatedAt || Date.now()));
  } catch {
    // ignore
  }
}

function markPendingSiteNoticeSync(updatedAt: number): void {
  try {
    localStorage.setItem(SITE_NOTICE_PENDING_KEY, String(updatedAt || Date.now()));
  } catch {
    // ignore
  }
}

function clearPendingSiteConfigSync(): void {
  try {
    localStorage.removeItem(SITE_CONFIG_PENDING_KEY);
    localStorage.removeItem(SITE_NOTICE_PENDING_KEY);
  } catch {
    // ignore
  }
}

function clearPendingSiteNoticeSync(): void {
  try {
    localStorage.removeItem(SITE_NOTICE_PENDING_KEY);
  } catch {
    // ignore
  }
}

export function loadCachedSiteEntryConfig(): SiteEntryConfig {
  let merged: SiteEntryConfig = { ...DEFAULT_SITE_ENTRY_CONFIG };
  try {
    const raw = localStorage.getItem(SITE_CONFIG_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SiteEntryConfig>;
      merged = {
        ...DEFAULT_SITE_ENTRY_CONFIG,
        ...parsed,
        id: SITE_CONFIG_DOC_ID,
      };
    }
  } catch {
    // fallback to defaults
  }

  const noticeRecord = loadSavedSiteNotice();
  if (noticeRecord && noticeRecord.updatedAt >= (merged.updatedAt || 0)) {
    merged = {
      ...merged,
      noticeBoard: noticeRecord.text,
      updatedAt: Math.max(merged.updatedAt || 0, noticeRecord.updatedAt),
    };
  }
  return merged;
}

function cacheSiteEntryConfig(config: SiteEntryConfig): void {
  saveSiteNoticeRecord(config.noticeBoard ?? '', config.updatedAt || Date.now());
  try {
    localStorage.setItem(SITE_CONFIG_CACHE_KEY, JSON.stringify(config));
  } catch {
    // Fallback if huge wallpaperDataUrl pushes localStorage near 5MB quota: persist all settings + noticeBoard without heavy data URLs
    try {
      const slim: SiteEntryConfig = {
        ...config,
        wallpaperDataUrl: undefined,
        insideWallpaperDataUrl: undefined,
      };
      localStorage.setItem(SITE_CONFIG_CACHE_KEY, JSON.stringify(slim));
    } catch {
      // ignore storage quota errors
    }
  }
}

const VALID_COLORS: NoteColor[] = ['default', 'emerald', 'amber', 'sky', 'rose', 'violet'];
const VALID_MEDIA_KINDS: ProfileMediaKind[] = ['photo', 'screenshot', 'video', 'number', 'apk', 'voice', 'adult'];
const CHUNK_CHAR_SIZE = 760000;
const INLINE_MEDIA_MAX_CHARS = 680000;
export const MAX_MEDIA_CHUNKS = 200;
export const MAX_MEDIA_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_VIDEO_CHUNKS = MAX_MEDIA_CHUNKS;
export const MAX_VIDEO_FILE_BYTES = MAX_MEDIA_FILE_BYTES;

const mediaObjectUrlCache = new Map<string, string>();

export function getCachedProfileMediaObjectUrl(id: string): string | undefined {
  return mediaObjectUrlCache.get(sanitizeDocId(id));
}

export function cacheProfileMediaObjectUrl(id: string, objectUrl: string): void {
  const docId = sanitizeDocId(id);
  const existing = mediaObjectUrlCache.get(docId);
  if (existing && existing !== objectUrl && existing.startsWith('blob:')) {
    URL.revokeObjectURL(existing);
  }
  mediaObjectUrlCache.set(docId, objectUrl);
}

export function sanitizeDocId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  return cleaned.length > 0 ? cleaned : `id-${Date.now()}`;
}

function cleanAccountPayload(acc: AccountEntry): Record<string, unknown> {
  const id = sanitizeDocId(acc.id);
  const issuer = String(acc.issuer || 'Account').trim().slice(0, 120) || 'Account';
  const rawAccountName = String(acc.accountName ?? '').trim().slice(0, 200);
  const accountName = rawAccountName.toLowerCase() === 'user' ? '' : rawAccountName;
  const secret = String(acc.secret || 'JBSWY3DPEHPK3PXP').trim().slice(0, 256);
  const type = acc.type === 'hotp' ? 'hotp' : 'totp';
  const algorithm =
    acc.algorithm === 'SHA-256' || acc.algorithm === 'SHA-512' ? acc.algorithm : 'SHA-1';
  const digits = acc.digits === 8 ? 8 : 6;
  const period =
    acc.period === 15 || acc.period === 60 || acc.period === 90 ? acc.period : 30;
  const counter =
    typeof acc.counter === 'number' && Number.isFinite(acc.counter) && acc.counter >= 0
      ? Math.min(1000000000, Math.floor(acc.counter))
      : 0;
  const createdAt =
    typeof acc.createdAt === 'number' && acc.createdAt > 0 ? acc.createdAt : Date.now();

  const payload: Record<string, unknown> = {
    id,
    issuer,
    accountName,
    secret,
    type,
    algorithm,
    digits,
    period,
    counter,
    createdAt,
  };

  if (typeof acc.category === 'string' && acc.category.trim().length > 0) {
    payload.category = acc.category.trim().slice(0, 60);
  }
  if (typeof acc.caption === 'string' && acc.caption.trim().length > 0) {
    payload.caption = acc.caption.trim().slice(0, 300);
  }
  if (
    typeof acc.avatarDataUrl === 'string' &&
    acc.avatarDataUrl.length > 0 &&
    acc.avatarDataUrl.length <= 200000
  ) {
    payload.avatarDataUrl = acc.avatarDataUrl;
  }

  return payload;
}

function cleanEmailPayload(entry: EmailEntry): Record<string, unknown> {
  const id = sanitizeDocId(entry.id);
  const email = String(entry.email || '').trim().slice(0, 200) || 'user@example.com';
  const createdAt =
    typeof entry.createdAt === 'number' && entry.createdAt > 0 ? entry.createdAt : Date.now();
  const updatedAt =
    typeof entry.updatedAt === 'number' && entry.updatedAt >= createdAt
      ? entry.updatedAt
      : createdAt;

  const payload: Record<string, unknown> = {
    id,
    email,
    createdAt,
    updatedAt,
  };

  if (typeof entry.label === 'string' && entry.label.trim().length > 0) {
    payload.label = entry.label.trim().slice(0, 120);
  }
  if (typeof entry.password === 'string' && entry.password.length > 0) {
    payload.password = entry.password.slice(0, 200);
  }
  if (typeof entry.note === 'string' && entry.note.trim().length > 0) {
    payload.note = entry.note.trim().slice(0, 500);
  }
  if (
    typeof entry.avatarDataUrl === 'string' &&
    entry.avatarDataUrl.length > 0 &&
    entry.avatarDataUrl.length <= 200000
  ) {
    payload.avatarDataUrl = entry.avatarDataUrl;
  }

  return payload;
}

function cleanNotePayload(note: NoteEntry): Record<string, unknown> {
  const id = sanitizeDocId(note.id);
  const createdAt =
    typeof note.createdAt === 'number' && note.createdAt > 0 ? note.createdAt : Date.now();
  const updatedAt =
    typeof note.updatedAt === 'number' && note.updatedAt >= createdAt
      ? note.updatedAt
      : createdAt;

  return {
    id,
    title: String(note.title ?? '').slice(0, 200),
    content: String(note.content ?? '').slice(0, 20000),
    color: VALID_COLORS.includes(note.color) ? note.color : 'default',
    pinned: Boolean(note.pinned),
    createdAt,
    updatedAt,
  };
}

interface FirestoreSheetDoc {
  id: string;
  title: string;
  rowCount: number;
  colCount: number;
  rowsMap: Record<string, string[]>;
  createdAt: number;
  updatedAt: number;
}

function cleanSheetPayload(sheet: SheetEntry): FirestoreSheetDoc {
  const id = sanitizeDocId(sheet.id);
  const rawRows = Array.isArray(sheet.rows) ? sheet.rows : [];
  const rowCount = Math.min(500, Math.max(1, rawRows.length || 100));
  const colCount = Math.min(50, Math.max(1, rawRows[0]?.length || 10));

  const rowsMap: Record<string, string[]> = {};
  for (let r = 0; r < rowCount; r += 1) {
    const row = rawRows[r];
    if (!Array.isArray(row)) continue;
    const normalizedRow = Array.from({ length: colCount }, (_, c) =>
      String(row[c] ?? '').slice(0, 500)
    );
    if (normalizedRow.some((cell) => cell.length > 0)) {
      rowsMap[String(r)] = normalizedRow;
    }
  }

  const createdAt =
    typeof sheet.createdAt === 'number' && sheet.createdAt > 0 ? sheet.createdAt : Date.now();
  const updatedAt =
    typeof sheet.updatedAt === 'number' && sheet.updatedAt >= createdAt
      ? sheet.updatedAt
      : createdAt;

  return {
    id,
    title: String(sheet.title ?? '').slice(0, 200),
    rowCount,
    colCount,
    rowsMap,
    createdAt,
    updatedAt,
  };
}

function firestoreDocToSheet(raw: Record<string, unknown>): SheetEntry {
  const id = String(raw.id ?? '');
  const title = String(raw.title ?? '');
  const rowCount =
    typeof raw.rowCount === 'number' && raw.rowCount >= 1 ? Math.min(500, raw.rowCount) : 100;
  const colCount =
    typeof raw.colCount === 'number' && raw.colCount >= 1 ? Math.min(50, raw.colCount) : 10;
  const rowsMap =
    raw.rowsMap && typeof raw.rowsMap === 'object'
      ? (raw.rowsMap as Record<string, unknown>)
      : {};

  const rows: string[][] = Array.from({ length: rowCount }, (_, r) => {
    const rowVal = rowsMap[String(r)];
    if (!Array.isArray(rowVal)) {
      return Array.from({ length: colCount }, () => '');
    }
    return Array.from({ length: colCount }, (_, c) => String(rowVal[c] ?? ''));
  });

  const createdAt = typeof raw.createdAt === 'number' ? raw.createdAt : Date.now();
  const updatedAt = typeof raw.updatedAt === 'number' ? raw.updatedAt : createdAt;

  return { id, title, rows, createdAt, updatedAt };
}

function cleanRecoveryPayload(rc: RecoveryCode): Record<string, unknown> {
  const id = sanitizeDocId(rc.id);
  const code = String(rc.code || '').slice(0, 64);
  const payload: Record<string, unknown> = {
    id,
    code: code.length >= 4 ? code : `REC-${id.slice(0, 8)}`,
    used: Boolean(rc.used),
  };
  if (typeof rc.usedAt === 'number' && rc.usedAt > 0) {
    payload.usedAt = rc.usedAt;
  }
  return payload;
}

export async function upsertAccountDoc(account: AccountEntry): Promise<void> {
  const payload = cleanAccountPayload(account);
  const docId = String(payload.id);
  const path = `${ACCOUNTS_PATH}/${docId}`;
  await runFirestoreWrite(
    () => setDoc(doc(db, ACCOUNTS_PATH, docId), payload),
    OperationType.WRITE,
    path,
    4500,
    estimateDocWriteUnits(payload),
    true
  );
}

export async function deleteAccountDoc(id: string): Promise<void> {
  const docId = sanitizeDocId(id);
  const path = `${ACCOUNTS_PATH}/${docId}`;
  await runFirestoreWrite(
    () => deleteDoc(doc(db, ACCOUNTS_PATH, docId)),
    OperationType.DELETE,
    path,
    4500,
    1,
    true
  );
}

export async function upsertEmailDoc(entry: EmailEntry): Promise<void> {
  const payload = cleanEmailPayload(entry);
  const docId = String(payload.id);
  const path = `${EMAILS_PATH}/${docId}`;
  await runFirestoreWrite(
    () => setDoc(doc(db, EMAILS_PATH, docId), payload),
    OperationType.WRITE,
    path,
    4500,
    estimateDocWriteUnits(payload),
    true
  );
}

export async function deleteEmailDoc(id: string): Promise<void> {
  const docId = sanitizeDocId(id);
  const path = `${EMAILS_PATH}/${docId}`;
  await runFirestoreWrite(
    () => deleteDoc(doc(db, EMAILS_PATH, docId)),
    OperationType.DELETE,
    path,
    4500,
    1,
    true
  );
}

export async function upsertNoteDoc(note: NoteEntry): Promise<void> {
  const payload = cleanNotePayload(note);
  const docId = String(payload.id);
  const path = `${NOTES_PATH}/${docId}`;
  await runFirestoreWrite(
    () => setDoc(doc(db, NOTES_PATH, docId), payload),
    OperationType.WRITE,
    path,
    4500,
    estimateDocWriteUnits(payload),
    true
  );
}

export async function deleteNoteDoc(id: string): Promise<void> {
  const docId = sanitizeDocId(id);
  const path = `${NOTES_PATH}/${docId}`;
  await runFirestoreWrite(
    () => deleteDoc(doc(db, NOTES_PATH, docId)),
    OperationType.DELETE,
    path,
    4500,
    1,
    true
  );
}

export async function upsertSheetDoc(sheet: SheetEntry): Promise<void> {
  const payload = cleanSheetPayload(sheet);
  const path = `${SHEETS_PATH}/${payload.id}`;
  await runFirestoreWrite(
    () => setDoc(doc(db, SHEETS_PATH, payload.id), payload),
    OperationType.WRITE,
    path,
    4500,
    estimateDocWriteUnits(payload),
    true
  );
}

export async function deleteSheetDoc(id: string): Promise<void> {
  const docId = sanitizeDocId(id);
  const path = `${SHEETS_PATH}/${docId}`;
  await runFirestoreWrite(
    () => deleteDoc(doc(db, SHEETS_PATH, docId)),
    OperationType.DELETE,
    path,
    4500,
    1,
    true
  );
}

export async function replaceRecoveryCodesInFirestore(
  previousCodes: RecoveryCode[],
  nextCodes: RecoveryCode[]
): Promise<void> {
  const nextPayloads = nextCodes.map((rc) => cleanRecoveryPayload(rc));
  const writeUnits =
    previousCodes.length +
    nextPayloads.reduce((sum, payload) => sum + estimateDocWriteUnits(payload), 0);
  await runFirestoreWrite(
    async () => {
      await Promise.all(
        previousCodes.map((rc) => deleteDoc(doc(db, RECOVERY_PATH, sanitizeDocId(rc.id))))
      );
      await Promise.all(
        nextPayloads.map((payload) =>
          setDoc(doc(db, RECOVERY_PATH, String(payload.id)), payload)
        )
      );
    },
    OperationType.WRITE,
    RECOVERY_PATH,
    4500,
    Math.max(1, writeUnits),
    true
  );
}

function cleanProfileMediaPayload(
  entry: ProfileMediaEntry,
  inlineDataUrl: string,
  chunkCount: number
): Record<string, unknown> {
  const id = sanitizeDocId(entry.id);
  const kind: ProfileMediaKind = VALID_MEDIA_KINDS.includes(entry.kind) ? entry.kind : 'photo';
  const createdAt =
    typeof entry.createdAt === 'number' && entry.createdAt > 0 ? entry.createdAt : Date.now();
  const updatedAt =
    typeof entry.updatedAt === 'number' && entry.updatedAt >= createdAt
      ? entry.updatedAt
      : createdAt;

  const payload: Record<string, unknown> = {
    id,
    kind,
    title: String(entry.title ?? '').trim().slice(0, 160),
    mimeType: String(entry.mimeType ?? 'application/octet-stream').slice(0, 100),
    chunkCount: Math.max(0, Math.min(MAX_MEDIA_CHUNKS, Math.floor(chunkCount))),
    createdAt,
    updatedAt,
  };

  if (typeof entry.category === 'string' && entry.category.trim().length > 0) {
    payload.category = entry.category.trim().slice(0, 60);
  }
  if (typeof entry.numberValue === 'string' && entry.numberValue.trim().length > 0) {
    payload.numberValue = entry.numberValue.trim().slice(0, 120);
  }
  if (typeof entry.note === 'string' && entry.note.trim().length > 0) {
    payload.note = entry.note.trim().slice(0, 500);
  }
  if (typeof entry.fileName === 'string' && entry.fileName.trim().length > 0) {
    payload.fileName = entry.fileName.trim().slice(0, 200);
  }
  if (
    typeof entry.fileSize === 'number' &&
    Number.isFinite(entry.fileSize) &&
    entry.fileSize >= 0
  ) {
    payload.fileSize = Math.min(105000000, Math.floor(entry.fileSize));
  }
  if (inlineDataUrl.length > 0 && inlineDataUrl.length <= 750000) {
    payload.dataUrl = inlineDataUrl;
  }
  if (
    typeof entry.thumbnailDataUrl === 'string' &&
    entry.thumbnailDataUrl.length > 0 &&
    entry.thumbnailDataUrl.length <= 200000
  ) {
    payload.thumbnailDataUrl = entry.thumbnailDataUrl;
  }

  return payload;
}

export async function saveProfileMediaDoc(
  entry: ProfileMediaEntry,
  onProgress?: (pct: number) => void,
  options?: { skipBlobCache?: boolean; isBackgroundSync?: boolean }
): Promise<ProfileMediaEntry> {
  const docId = sanitizeDocId(entry.id);
  const path = `${PROFILE_MEDIA_PATH}/${docId}`;
  const rawData = entry.dataUrl ?? '';
  const bypassBlockedCheck = !options?.isBackgroundSync;

  try {
    if (rawData && !options?.skipBlobCache) {
      const blobForCache = dataUrlToBlob(rawData, entry.mimeType || 'application/octet-stream');
      void saveCachedMediaBlob(docId, blobForCache);
    }

    if (!bypassBlockedCheck && isFirestoreWriteBlocked()) {
      throw new Error('QUOTA_EXCEEDED');
    }

    if (rawData.length <= INLINE_MEDIA_MAX_CHARS) {
      const payload = cleanProfileMediaPayload({ ...entry, id: docId }, rawData, 0);
      onProgress?.(65);
      await runFirestoreWrite(
        () => setDoc(doc(db, PROFILE_MEDIA_PATH, docId), payload),
        OperationType.WRITE,
        path,
        30000,
        estimateDocWriteUnits(payload),
        bypassBlockedCheck
      );
      onProgress?.(100);
      return { ...entry, id: docId, chunkCount: 0, dataUrl: rawData || undefined };
    }

    const totalChunks = Math.ceil(rawData.length / CHUNK_CHAR_SIZE);
    if (totalChunks > MAX_VIDEO_CHUNKS) {
      throw new Error('VIDEO_TOO_LARGE');
    }

    const parentPayload = cleanProfileMediaPayload({ ...entry, id: docId }, '', totalChunks);
    onProgress?.(55);
    await runFirestoreWrite(
      () => setDoc(doc(db, PROFILE_MEDIA_PATH, docId), parentPayload),
      OperationType.WRITE,
      path,
      30000,
      estimateDocWriteUnits(parentPayload),
      bypassBlockedCheck
    );
    onProgress?.(62);

    const CHUNK_BATCH = 4;
    for (let start = 0; start < totalChunks; start += CHUNK_BATCH) {
      const batchEnd = Math.min(totalChunks, start + CHUNK_BATCH);
      const chunkDocs: Array<{ chunkId: string; payload: Record<string, unknown> }> = [];
      let batchWriteUnits = 0;
      for (let i = start; i < batchEnd; i += 1) {
        const slice = rawData.slice(i * CHUNK_CHAR_SIZE, (i + 1) * CHUNK_CHAR_SIZE);
        const chunkId = `chunk-${i}`;
        const chunkPayload = {
          id: chunkId,
          mediaId: docId,
          index: i,
          data: slice,
        };
        batchWriteUnits += estimateDocWriteUnits(chunkPayload);
        chunkDocs.push({ chunkId, payload: chunkPayload });
      }
      await runFirestoreWrite(
        async () => {
          await Promise.all(
            chunkDocs.map(({ chunkId, payload: chunkPayload }) =>
              setDoc(doc(db, PROFILE_MEDIA_PATH, docId, 'chunks', chunkId), chunkPayload)
            )
          );
        },
        OperationType.WRITE,
        `${path}/chunks`,
        60000,
        batchWriteUnits,
        bypassBlockedCheck
      );
      onProgress?.(Math.min(99, Math.round(62 + (batchEnd / totalChunks) * 37)));
    }

    onProgress?.(100);
    return { ...entry, id: docId, chunkCount: totalChunks, dataUrl: undefined };
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === 'VIDEO_TOO_LARGE' ||
        error.message === 'QUOTA_EXCEEDED' ||
        error.message === 'NETWORK_SYNC_FAILED')
    ) {
      throw error;
    }
    if (isHardQuotaError(error)) {
      markFirestoreWriteBlocked(true);
      throw new Error('QUOTA_EXCEEDED');
    }
    if (isNetworkSyncError(error)) {
      throw new Error('NETWORK_SYNC_FAILED');
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function dataUrlToBlob(dataUrl: string, fallbackMime: string): Blob {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    return new Blob([], { type: fallbackMime });
  }
  const header = dataUrl.slice(0, commaIdx);
  const base64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/data:([^;]+);/i);
  const mime = mimeMatch ? mimeMatch[1] : fallbackMime;
  const SLICE_SIZE = 3 * 1024 * 1024; // multiple of 4 so base64 boundaries stay aligned
  const byteArrays: Uint8Array<ArrayBuffer>[] = [];
  for (let offset = 0; offset < base64.length; offset += SLICE_SIZE) {
    const slice = base64.slice(offset, offset + SLICE_SIZE);
    const binary = atob(slice);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    byteArrays.push(bytes);
  }
  return new Blob(byteArrays, { type: mime });
}

export async function loadProfileMediaObjectUrl(
  entry: ProfileMediaEntry,
  options?: { cacheOnly?: boolean }
): Promise<string> {
  const docId = sanitizeDocId(entry.id);
  const cached = mediaObjectUrlCache.get(docId);
  if (cached) {
    return cached;
  }

  let fullDataUrl = entry.dataUrl ?? '';

  if (!fullDataUrl && entry.chunkCount > 0) {
    const cachedBlob = await loadCachedMediaBlob(docId);
    if (cachedBlob) {
      const objectUrl = URL.createObjectURL(cachedBlob);
      mediaObjectUrlCache.set(docId, objectUrl);
      return objectUrl;
    }

    if (options?.cacheOnly) {
      throw new Error('CACHE_MISS');
    }

    if (isFirestoreQuotaCooldownActive()) {
      throw new Error('QUOTA_EXCEEDED');
    }

    try {
      const snap = await getDocs(
        query(
          collection(db, PROFILE_MEDIA_PATH, docId, 'chunks'),
          where('index', '>=', 0),
          orderBy('index', 'asc')
        )
      );
      const readUnits = snap.empty
        ? 1
        : snap.docs.reduce((sum, d) => sum + estimateDocReadUnits(d.data()), 0);
      recordFirestoreReadUnits(readUnits);
      clearFirestoreQuotaCooldown();
      const parts = snap.docs
        .map((d) => d.data() as { index: number; data: string })
        .sort((a, b) => a.index - b.index)
        .map((c) => c.data);
      fullDataUrl = parts.join('');
    } catch (error) {
      if (isHardQuotaError(error)) {
        markFirestoreQuotaCooldown(true);
        throw new Error('QUOTA_EXCEEDED');
      }
      if (isNetworkSyncError(error)) {
        throw new Error('NETWORK_SYNC_FAILED');
      }
      handleFirestoreError(error, OperationType.LIST, `${PROFILE_MEDIA_PATH}/${docId}/chunks`);
    }
  }

  if (!fullDataUrl) {
    throw new Error('MEDIA_EMPTY');
  }

  const blob = dataUrlToBlob(fullDataUrl, entry.mimeType || 'application/octet-stream');
  if (entry.chunkCount > 0) {
    void saveCachedMediaBlob(docId, blob);
  }
  const objectUrl = URL.createObjectURL(blob);
  mediaObjectUrlCache.set(docId, objectUrl);
  return objectUrl;
}

export const loadProfileMediaVideoObjectUrl = loadProfileMediaObjectUrl;

export async function deleteProfileMediaDoc(
  id: string,
  options?: { isBackgroundSync?: boolean }
): Promise<void> {
  const docId = sanitizeDocId(id);
  const cached = mediaObjectUrlCache.get(docId);
  if (cached && cached.startsWith('blob:')) {
    URL.revokeObjectURL(cached);
  }
  mediaObjectUrlCache.delete(docId);
  void deleteCachedMediaBlob(docId);
  const bypassBlockedCheck = !options?.isBackgroundSync;
  if (!bypassBlockedCheck && isFirestoreWriteBlocked()) {
    throw new Error('QUOTA_EXCEEDED');
  }
  const path = `${PROFILE_MEDIA_PATH}/${docId}`;
  await runFirestoreWrite(
    async () => {
      // Delete parent doc FIRST so all connected App & Website clients immediately remove it live
      await deleteDoc(doc(db, PROFILE_MEDIA_PATH, docId));
      let deletedChunks = 0;
      try {
        const chunkSnap = await getDocs(
          query(collection(db, PROFILE_MEDIA_PATH, docId, 'chunks'), where('index', '>=', 0))
        );
        recordFirestoreReadUnits(Math.max(1, chunkSnap.size));
        if (!chunkSnap.empty) {
          await Promise.all(
            chunkSnap.docs.map((c) => deleteDoc(doc(db, PROFILE_MEDIA_PATH, docId, 'chunks', c.id)))
          );
          deletedChunks = chunkSnap.size;
        }
      } catch {
        // Parent doc is already removed from live gallery; ignore non-critical orphan chunk cleanup errors
      }
      return 1 + deletedChunks;
    },
    OperationType.DELETE,
    path,
    15000,
    (units) => units,
    bypassBlockedCheck
  );
}

export async function updateProfileMediaDoc(
  updatedEntry: ProfileMediaEntry,
  options?: {
    newFilePicked?: boolean;
    onProgress?: (pct: number) => void;
    skipBlobCache?: boolean;
    isBackgroundSync?: boolean;
  }
): Promise<ProfileMediaEntry> {
  const docId = sanitizeDocId(updatedEntry.id);
  const path = `${PROFILE_MEDIA_PATH}/${docId}`;
  const now = Date.now();
  const bypassBlockedCheck = !options?.isBackgroundSync;

  if (options?.newFilePicked) {
    const cached = mediaObjectUrlCache.get(docId);
    if (cached && cached.startsWith('blob:')) {
      URL.revokeObjectURL(cached);
    }
    mediaObjectUrlCache.delete(docId);
    if (!options.skipBlobCache) {
      void deleteCachedMediaBlob(docId);
    }
    if (!bypassBlockedCheck && isFirestoreWriteBlocked()) {
      throw new Error('QUOTA_EXCEEDED');
    }
    await runFirestoreWrite(
      async () => {
        const chunkSnap = await getDocs(
          query(collection(db, PROFILE_MEDIA_PATH, docId, 'chunks'), where('index', '>=', 0))
        );
        recordFirestoreReadUnits(Math.max(1, chunkSnap.size));
        if (!chunkSnap.empty) {
          await Promise.all(
            chunkSnap.docs.map((c) => deleteDoc(doc(db, PROFILE_MEDIA_PATH, docId, 'chunks', c.id)))
          );
        }
        return chunkSnap.size;
      },
      OperationType.DELETE,
      `${path}/chunks`,
      15000,
      (units) => units,
      bypassBlockedCheck
    );
    return saveProfileMediaDoc(
      { ...updatedEntry, id: docId, updatedAt: now },
      options.onProgress,
      { skipBlobCache: options.skipBlobCache, isBackgroundSync: options?.isBackgroundSync }
    );
  }

  const cleanTitle = String(updatedEntry.title ?? '').trim().slice(0, 160);
  const cleanCategory = updatedEntry.category?.trim().slice(0, 60);
  const cleanNumberValue = updatedEntry.numberValue?.trim().slice(0, 120);
  const cleanFileName = updatedEntry.fileName?.trim().slice(0, 200);
  const cleanNote = updatedEntry.note?.trim().slice(0, 500);
  const validThumb =
    typeof updatedEntry.thumbnailDataUrl === 'string' &&
    updatedEntry.thumbnailDataUrl.length > 0 &&
    updatedEntry.thumbnailDataUrl.length <= 200000
      ? updatedEntry.thumbnailDataUrl
      : undefined;

  const patch: Record<string, unknown> = {
    title: cleanTitle,
    category: cleanCategory ? cleanCategory : deleteField(),
    numberValue: cleanNumberValue ? cleanNumberValue : deleteField(),
    fileName: cleanFileName ? cleanFileName : deleteField(),
    note: cleanNote ? cleanNote : deleteField(),
    thumbnailDataUrl: validThumb ? validThumb : deleteField(),
    updatedAt: now,
  };

  await runFirestoreWrite(
    async () => {
      try {
        await updateDoc(doc(db, PROFILE_MEDIA_PATH, docId), patch);
      } catch (err) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code ?? '')
            : '';
        if (code === 'not-found') {
          await saveProfileMediaDoc(
            { ...updatedEntry, id: docId, updatedAt: now },
            options?.onProgress,
            { skipBlobCache: options?.skipBlobCache, isBackgroundSync: options?.isBackgroundSync }
          );
          return;
        }
        throw err;
      }
    },
    OperationType.WRITE,
    path,
    20000,
    estimateDocWriteUnits(patch),
    bypassBlockedCheck
  );
  options?.onProgress?.(100);
  return {
    ...updatedEntry,
    id: docId,
    title: cleanTitle,
    category: cleanCategory || undefined,
    numberValue: cleanNumberValue || undefined,
    fileName: cleanFileName || undefined,
    note: cleanNote || undefined,
    thumbnailDataUrl: validThumb,
    updatedAt: now,
  };
}

export async function migrateLocalDataToFirestoreOnce(localVault: VaultData): Promise<void> {
  try {
    if (localStorage.getItem(MIGRATION_FLAG_KEY) === '1') return;
    if (isFirestoreWriteBlocked() || isFirestoreQuotaCooldownActive()) return;

    const hasAnyLocalData =
      localVault.accounts.length > 0 ||
      (localVault.emails?.length ?? 0) > 0 ||
      (localVault.notes?.length ?? 0) > 0 ||
      (localVault.sheets?.length ?? 0) > 0;

    if (!hasAnyLocalData) {
      localStorage.setItem(MIGRATION_FLAG_KEY, '1');
      return;
    }

    const [existingAccs, existingEmails, existingNotes, existingSheets] = await Promise.all([
      getDocs(query(collection(db, ACCOUNTS_PATH), where('createdAt', '>', 0))),
      getDocs(query(collection(db, EMAILS_PATH), where('createdAt', '>', 0))),
      getDocs(query(collection(db, NOTES_PATH), where('updatedAt', '>', 0))),
      getDocs(query(collection(db, SHEETS_PATH), where('updatedAt', '>', 0))),
    ]);

    for (const snap of [existingAccs, existingEmails, existingNotes, existingSheets]) {
      const units = snap.empty
        ? 1
        : snap.docs.reduce((sum, d) => sum + estimateDocReadUnits(d.data()), 0);
      recordFirestoreReadUnits(units);
    }

    const accIds = new Set(existingAccs.docs.map((d) => d.id));
    const emailIds = new Set(existingEmails.docs.map((d) => d.id));
    const noteIds = new Set(existingNotes.docs.map((d) => d.id));
    const sheetIds = new Set(existingSheets.docs.map((d) => d.id));

    const uploads: Array<() => Promise<void>> = [];

    for (const acc of localVault.accounts) {
      const id = sanitizeDocId(acc.id);
      if (!accIds.has(id)) {
        uploads.push(() => upsertAccountDoc({ ...acc, id }));
      }
    }
    for (const em of localVault.emails ?? []) {
      const id = sanitizeDocId(em.id);
      if (!emailIds.has(id)) {
        uploads.push(() => upsertEmailDoc({ ...em, id }));
      }
    }
    for (const nt of localVault.notes ?? []) {
      const id = sanitizeDocId(nt.id);
      if (!noteIds.has(id)) {
        uploads.push(() => upsertNoteDoc({ ...nt, id }));
      }
    }
    for (const sh of localVault.sheets ?? []) {
      const id = sanitizeDocId(sh.id);
      if (!sheetIds.has(id)) {
        uploads.push(() => upsertSheetDoc({ ...sh, id }));
      }
    }

    for (const uploadFn of uploads) {
      if (isFirestoreWriteBlocked()) break;
      await uploadFn();
    }

    localStorage.setItem(MIGRATION_FLAG_KEY, '1');
  } catch (error) {
    console.warn('Local-to-Firestore migration skipped or failed:', error);
  }
}

export function isHardQuotaError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  const lower = msg.toLowerCase();
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  return (
    code === 'resource-exhausted' ||
    lower.includes('quota limit exceeded') ||
    lower.includes('quota exceeded') ||
    lower.includes('resource_exhausted')
  );
}

export function isNetworkSyncError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  const lower = msg.toLowerCase();
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  return (
    msg === 'NETWORK_SYNC_FAILED' ||
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'aborted' ||
    lower.includes('client is offline') ||
    lower.includes('timed out') ||
    lower.includes('failed to fetch') ||
    lower.includes('network')
  );
}

export function isQuotaExceededError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return msg === 'QUOTA_EXCEEDED' || isHardQuotaError(error);
}

export function isCloudSyncDeferredError(error: unknown): boolean {
  return isQuotaExceededError(error) || isNetworkSyncError(error);
}

export type PendingVaultOp =
  | { kind: 'account'; op: 'upsert'; id: string; data: AccountEntry; updatedAt: number }
  | { kind: 'account'; op: 'delete'; id: string; updatedAt: number }
  | { kind: 'email'; op: 'upsert'; id: string; data: EmailEntry; updatedAt: number }
  | { kind: 'email'; op: 'delete'; id: string; updatedAt: number }
  | { kind: 'note'; op: 'upsert'; id: string; data: NoteEntry; updatedAt: number }
  | { kind: 'note'; op: 'delete'; id: string; updatedAt: number };

const PENDING_VAULT_OPS_KEY = 'kiron_pending_vault_ops_v1';

export function loadPendingVaultOps(): PendingVaultOp[] {
  try {
    const raw = localStorage.getItem(PENDING_VAULT_OPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PendingVaultOp[]) : [];
  } catch {
    return [];
  }
}

function savePendingVaultOps(ops: PendingVaultOp[]): void {
  try {
    if (ops.length === 0) {
      localStorage.removeItem(PENDING_VAULT_OPS_KEY);
    } else {
      localStorage.setItem(PENDING_VAULT_OPS_KEY, JSON.stringify(ops));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function enqueuePendingVaultOp(nextOp: PendingVaultOp): void {
  const docId = sanitizeDocId(nextOp.id);
  const current = loadPendingVaultOps().filter(
    (item) => !(item.kind === nextOp.kind && sanitizeDocId(item.id) === docId)
  );
  current.push({ ...nextOp, id: docId });
  savePendingVaultOps(current);
}

export function removePendingVaultOp(kind: PendingVaultOp['kind'], id: string): void {
  const docId = sanitizeDocId(id);
  const current = loadPendingVaultOps().filter(
    (item) => !(item.kind === kind && sanitizeDocId(item.id) === docId)
  );
  savePendingVaultOps(current);
}

let flushingVaultOps = false;
export async function flushPendingVaultOps(): Promise<void> {
  if (flushingVaultOps) return;
  if (isFirestoreWriteBlocked()) return;
  const ops = loadPendingVaultOps();
  if (ops.length === 0) return;

  flushingVaultOps = true;
  try {
    for (const op of ops) {
      if (isFirestoreWriteBlocked()) break;
      try {
        if (op.kind === 'account') {
          if (op.op === 'delete') await deleteAccountDoc(op.id);
          else await upsertAccountDoc(op.data);
        } else if (op.kind === 'email') {
          if (op.op === 'delete') await deleteEmailDoc(op.id);
          else await upsertEmailDoc(op.data);
        } else if (op.kind === 'note') {
          if (op.op === 'delete') await deleteNoteDoc(op.id);
          else await upsertNoteDoc(op.data);
        }
        removePendingVaultOp(op.kind, op.id);
      } catch (err) {
        if (isCloudSyncDeferredError(err)) {
          if (isQuotaExceededError(err)) {
            markFirestoreWriteBlocked(true);
          }
          break;
        }
        removePendingVaultOp(op.kind, op.id);
      }
    }
  } finally {
    flushingVaultOps = false;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('BLOB_READ_FAILED'));
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.readAsDataURL(blob);
  });
}

export async function flushPendingMediaOps(): Promise<void> {
  if (isFirestoreWriteBlocked()) return;
  const ops = await loadPendingMediaOps();
  if (ops.length === 0) return;

  for (const op of ops) {
    if (isFirestoreWriteBlocked()) break;
    try {
      if (op.type === 'delete') {
        await deleteProfileMediaDoc(op.id, { isBackgroundSync: true });
        await removePendingMediaOp(op.id);
      } else {
        let entryToSync = op.entry;
        const needsBlobUpload = op.needsFileUpload !== false;
        if (needsBlobUpload && !entryToSync.dataUrl && entryToSync.kind !== 'number') {
          const cachedBlob = await loadCachedMediaBlob(sanitizeDocId(op.id));
          if (cachedBlob) {
            const restoredDataUrl = await blobToDataUrl(cachedBlob);
            entryToSync = { ...entryToSync, dataUrl: restoredDataUrl };
          }
        }
        if (!needsBlobUpload || (!entryToSync.dataUrl && entryToSync.chunkCount > 0)) {
          await updateProfileMediaDoc(entryToSync, {
            newFilePicked: false,
            isBackgroundSync: true,
          });
        } else {
          await saveProfileMediaDoc(entryToSync, undefined, { isBackgroundSync: true });
        }
        await removePendingMediaOp(op.id);
      }
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        if (isQuotaExceededError(err)) {
          markFirestoreWriteBlocked(true);
        }
        // Still offline, slow, or over quota; leave remaining ops safely in IndexedDB outbox
        break;
      }
      // Remove permanently invalid op so queue never gets wedged
      await removePendingMediaOp(op.id);
    }
  }
}

export interface SnapshotMeta {
  fromCache?: boolean;
  isDelta?: boolean;
}

export interface SharedVaultCallbacks {
  onAccounts: (accounts: AccountEntry[], meta?: SnapshotMeta) => void;
  onEmails: (emails: EmailEntry[], meta?: SnapshotMeta) => void;
  onNotes: (notes: NoteEntry[], meta?: SnapshotMeta) => void;
  onSheets: (sheets: SheetEntry[], meta?: SnapshotMeta) => void;
  onRecoveryCodes: (codes: RecoveryCode[], meta?: SnapshotMeta) => void;
  onProfileMedia?: (items: ProfileMediaEntry[], options?: SnapshotMeta) => void;
  profileMediaSinceCreatedAt?: number;
  onQuotaExceeded?: () => void;
}

export function subscribeToSharedVault(callbacks: SharedVaultCallbacks): Unsubscribe {
  let destroyed = false;
  let needsReattach = false;
  let activeDateKey = getFirebaseQuotaDateKey();
  let unsubCurrent: () => void = () => {};

  const createSnapshotReadTracker = () => {
    let initialReadCounted = false;
    return (snapshot: {
      metadata: { fromCache: boolean };
      docChanges: () => Array<{ doc: { data: () => unknown } }>;
    }) => {
      if (snapshot.metadata.fromCache) return;
      const changes = snapshot.docChanges();
      if (changes.length === 0) {
        if (!initialReadCounted) {
          initialReadCounted = true;
          recordFirestoreReadUnits(1);
        }
        return;
      }
      initialReadCounted = true;
      const units = changes.reduce((sum, change) => sum + estimateDocReadUnits(change.doc.data()), 0);
      recordFirestoreReadUnits(units);
    };
  };

  const attach = () => {
    if (destroyed) return;
    unsubCurrent();
    needsReattach = false;
    activeDateKey = getFirebaseQuotaDateKey();

    const trackAccountsReads = createSnapshotReadTracker();
    const trackEmailsReads = createSnapshotReadTracker();
    const trackNotesReads = createSnapshotReadTracker();
    const trackSheetsReads = createSnapshotReadTracker();
    const trackRecoveryReads = createSnapshotReadTracker();
    const trackMediaReads = createSnapshotReadTracker();

    const handleListenerError = (error: unknown, path: string) => {
      if (isHardQuotaError(error)) {
        markFirestoreQuotaCooldown(true);
        needsReattach = true;
        console.warn(`Firestore daily quota exceeded while listening to ${path}. Waiting for reset.`);
        callbacks.onQuotaExceeded?.();
        return;
      }
      if (isNetworkSyncError(error)) {
        needsReattach = true;
        console.warn(`Transient network interruption while listening to ${path}. Waiting to reconnect.`);
        return;
      }
      handleFirestoreError(error, OperationType.LIST, path);
    };

    const unsubAccounts = onSnapshot(
      query(collection(db, ACCOUNTS_PATH), where('createdAt', '>', 0), orderBy('createdAt', 'desc')),
      (snapshot) => {
        trackAccountsReads(snapshot);
        const list = snapshot.docs.map((d) => {
          const data = d.data() as AccountEntry;
          return data.accountName?.trim().toLowerCase() === 'user'
            ? { ...data, accountName: '' }
            : data;
        });
        callbacks.onAccounts(list, { fromCache: snapshot.metadata.fromCache });
      },
      (error) => {
        handleListenerError(error, ACCOUNTS_PATH);
      }
    );

    const unsubEmails = onSnapshot(
      query(collection(db, EMAILS_PATH), where('createdAt', '>', 0), orderBy('createdAt', 'desc')),
      (snapshot) => {
        trackEmailsReads(snapshot);
        const list = snapshot.docs.map((d) => d.data() as EmailEntry);
        callbacks.onEmails(list, { fromCache: snapshot.metadata.fromCache });
      },
      (error) => {
        handleListenerError(error, EMAILS_PATH);
      }
    );

    const unsubNotes = onSnapshot(
      query(collection(db, NOTES_PATH), where('updatedAt', '>', 0), orderBy('updatedAt', 'desc')),
      (snapshot) => {
        trackNotesReads(snapshot);
        const list = snapshot.docs.map((d) => d.data() as NoteEntry);
        callbacks.onNotes(list, { fromCache: snapshot.metadata.fromCache });
      },
      (error) => {
        handleListenerError(error, NOTES_PATH);
      }
    );

    const unsubSheets = onSnapshot(
      query(collection(db, SHEETS_PATH), where('updatedAt', '>', 0), orderBy('updatedAt', 'desc')),
      (snapshot) => {
        trackSheetsReads(snapshot);
        const list = snapshot.docs.map((d) =>
          firestoreDocToSheet(d.data() as Record<string, unknown>)
        );
        callbacks.onSheets(list, { fromCache: snapshot.metadata.fromCache });
      },
      (error) => {
        handleListenerError(error, SHEETS_PATH);
      }
    );

    const unsubRecovery = onSnapshot(
      query(collection(db, RECOVERY_PATH), where('code', '>=', '')),
      (snapshot) => {
        trackRecoveryReads(snapshot);
        if (snapshot.docs.length > 0) {
          const list = snapshot.docs.map((d) => d.data() as RecoveryCode);
          callbacks.onRecoveryCodes(list, { fromCache: snapshot.metadata.fromCache });
        }
      },
      (error) => {
        handleListenerError(error, RECOVERY_PATH);
      }
    );

    const mediaSince =
      typeof callbacks.profileMediaSinceCreatedAt === 'number' &&
      callbacks.profileMediaSinceCreatedAt > 0
        ? callbacks.profileMediaSinceCreatedAt
        : 0;
    const isDeltaMediaQuery = mediaSince > 0;

    const unsubProfileMedia = onSnapshot(
      query(
        collection(db, PROFILE_MEDIA_PATH),
        where('createdAt', '>', mediaSince),
        orderBy('createdAt', 'desc')
      ),
      (snapshot) => {
        trackMediaReads(snapshot);
        if (!snapshot.metadata.fromCache) {
          clearFirestoreQuotaCooldown();
        }
        if (callbacks.onProfileMedia) {
          const list = snapshot.docs.map((d) => d.data() as ProfileMediaEntry);
          callbacks.onProfileMedia(list, {
            isDelta: isDeltaMediaQuery,
            fromCache: snapshot.metadata.fromCache,
          });
        }
      },
      (error) => {
        handleListenerError(error, PROFILE_MEDIA_PATH);
      }
    );

    unsubCurrent = () => {
      unsubAccounts();
      unsubEmails();
      unsubNotes();
      unsubSheets();
      unsubRecovery();
      unsubProfileMedia();
    };
  };

  attach();

  const tryRecover = () => {
    if (destroyed) return;
    const currentKey = getFirebaseQuotaDateKey();
    const rolledOver = currentKey !== activeDateKey;
    if (rolledOver) {
      clearFirestoreQuotaCooldown();
      clearFirestoreWriteBlocked();
      attach();
      return;
    }
    if (
      needsReattach &&
      !isFirestoreQuotaCooldownActive() &&
      (typeof navigator === 'undefined' || navigator.onLine !== false)
    ) {
      attach();
    }
  };

  const recoveryTimer = window.setInterval(tryRecover, 30_000);
  if (typeof window !== 'undefined') {
    window.addEventListener('online', tryRecover);
  }

  return () => {
    destroyed = true;
    window.clearInterval(recoveryTimer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', tryRecover);
    }
    unsubCurrent();
  };
}

function cleanSiteEntryConfigPayload(config: SiteEntryConfig): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: SITE_CONFIG_DOC_ID,
    headerTitle: String(config.headerTitle ?? 'KIRON - XP').trim().slice(0, 80) || 'KIRON - XP',
    lockTitle: String(config.lockTitle ?? 'INFINITY - KIRON - XP').trim().slice(0, 120),
    lockDesc: String(config.lockDesc ?? 'ENTER YOUR PASSWORD TO ACCESS THE WEBSITE').trim().slice(0, 240),
    unlockBtnText: String(config.unlockBtnText ?? '').trim().slice(0, 60),
    bio: String(config.bio ?? '').slice(0, 300),
    showSocialLinks: Boolean(config.showSocialLinks),
    showLogo: Boolean(config.showLogo),
    overlayOpacity:
      typeof config.overlayOpacity === 'number' && Number.isFinite(config.overlayOpacity)
        ? Math.max(0, Math.min(80, Math.round(config.overlayOpacity)))
        : 25,
    updatedAt: Date.now(),
  };

  const optionalSocialKeys = [
    'telegramUrl',
    'whatsappUrl',
    'tiktokUrl',
    'instagramUrl',
    'wechatUrl',
    'facebookUrl',
    'imoUrl',
    'messengerUrl',
    'whatsappUrl2',
    'telegramUrl2',
  ] as const;

  if (typeof config.noticeBoard === 'string' && config.noticeBoard.trim().length > 0) {
    payload.noticeBoard = config.noticeBoard.trim().slice(0, 600);
  }
  for (const key of optionalSocialKeys) {
    const val = config[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      payload[key] = val.trim().slice(0, 300);
    }
  }
  if (
    typeof config.wallpaperDataUrl === 'string' &&
    config.wallpaperDataUrl.length > 0 &&
    config.wallpaperDataUrl.length <= 750000
  ) {
    payload.wallpaperDataUrl = config.wallpaperDataUrl;
  }
  const wpLen = typeof payload.wallpaperDataUrl === 'string' ? payload.wallpaperDataUrl.length : 0;
  if (
    typeof config.insideWallpaperDataUrl === 'string' &&
    config.insideWallpaperDataUrl.length > 0 &&
    config.insideWallpaperDataUrl.length <= 750000 &&
    wpLen + config.insideWallpaperDataUrl.length <= 880000
  ) {
    payload.insideWallpaperDataUrl = config.insideWallpaperDataUrl;
  }
  if (
    typeof config.insideOverlayOpacity === 'number' &&
    Number.isFinite(config.insideOverlayOpacity)
  ) {
    payload.insideOverlayOpacity = Math.max(0, Math.min(80, Math.round(config.insideOverlayOpacity)));
  }
  if (typeof config.entryPasswordHash === 'string' && config.entryPasswordHash.length > 0) {
    payload.entryPasswordHash = config.entryPasswordHash.slice(0, 128);
  }
  if (typeof config.sexPasswordHash === 'string' && config.sexPasswordHash.length > 0) {
    payload.sexPasswordHash = config.sexPasswordHash.slice(0, 128);
  }

  return payload;
}

export async function saveSiteEntryConfig(config: SiteEntryConfig): Promise<SiteEntryConfig> {
  const payload = cleanSiteEntryConfigPayload(config);
  const path = `${SITE_CONFIG_PATH}/${SITE_CONFIG_DOC_ID}`;
  const updatedAt = Number(payload.updatedAt);
  const normalized: SiteEntryConfig = {
    id: SITE_CONFIG_DOC_ID,
    headerTitle: String(payload.headerTitle),
    lockTitle: String(payload.lockTitle),
    lockDesc: String(payload.lockDesc),
    unlockBtnText: String(payload.unlockBtnText),
    bio: String(payload.bio),
    noticeBoard: typeof payload.noticeBoard === 'string' ? payload.noticeBoard : '',
    telegramUrl: typeof payload.telegramUrl === 'string' ? payload.telegramUrl : '',
    whatsappUrl: typeof payload.whatsappUrl === 'string' ? payload.whatsappUrl : '',
    tiktokUrl: typeof payload.tiktokUrl === 'string' ? payload.tiktokUrl : '',
    instagramUrl: typeof payload.instagramUrl === 'string' ? payload.instagramUrl : '',
    wechatUrl: typeof payload.wechatUrl === 'string' ? payload.wechatUrl : '',
    facebookUrl: typeof payload.facebookUrl === 'string' ? payload.facebookUrl : '',
    imoUrl: typeof payload.imoUrl === 'string' ? payload.imoUrl : '',
    messengerUrl: typeof payload.messengerUrl === 'string' ? payload.messengerUrl : '',
    whatsappUrl2: typeof payload.whatsappUrl2 === 'string' ? payload.whatsappUrl2 : '',
    telegramUrl2: typeof payload.telegramUrl2 === 'string' ? payload.telegramUrl2 : '',
    showSocialLinks: Boolean(payload.showSocialLinks),
    showLogo: Boolean(payload.showLogo),
    overlayOpacity: Number(payload.overlayOpacity),
    wallpaperDataUrl: typeof payload.wallpaperDataUrl === 'string' ? payload.wallpaperDataUrl : undefined,
    insideWallpaperDataUrl:
      typeof payload.insideWallpaperDataUrl === 'string' ? payload.insideWallpaperDataUrl : undefined,
    insideOverlayOpacity:
      typeof payload.insideOverlayOpacity === 'number' ? payload.insideOverlayOpacity : 35,
    entryPasswordHash:
      typeof payload.entryPasswordHash === 'string' ? payload.entryPasswordHash : undefined,
    sexPasswordHash:
      typeof payload.sexPasswordHash === 'string' ? payload.sexPasswordHash : undefined,
    updatedAt,
  };
  markPendingSiteConfigSync(updatedAt);
  cacheSiteEntryConfig(normalized);
  await runFirestoreWrite(
    () => setDoc(doc(db, SITE_CONFIG_PATH, SITE_CONFIG_DOC_ID), payload),
    OperationType.WRITE,
    path,
    12000,
    estimateDocWriteUnits(payload),
    true
  );
  clearPendingSiteConfigSync();
  return normalized;
}

export async function saveSiteNoticeOnly(
  baseConfig: SiteEntryConfig,
  noticeText: string
): Promise<SiteEntryConfig> {
  const cleanNotice = String(noticeText ?? '').trim().slice(0, 600);
  const updatedAt = Date.now();
  const nextConfig: SiteEntryConfig = {
    ...baseConfig,
    id: SITE_CONFIG_DOC_ID,
    noticeBoard: cleanNotice,
    updatedAt,
  };
  markPendingSiteNoticeSync(updatedAt);
  cacheSiteEntryConfig(nextConfig);

  const path = `${SITE_CONFIG_PATH}/${SITE_CONFIG_DOC_ID}`;
  const docRef = doc(db, SITE_CONFIG_PATH, SITE_CONFIG_DOC_ID);
  const fullPayload = cleanSiteEntryConfigPayload(nextConfig);
  fullPayload.updatedAt = updatedAt;

  await runFirestoreWrite(
    async () => {
      try {
        await updateDoc(docRef, {
          noticeBoard: cleanNotice ? cleanNotice : deleteField(),
          updatedAt,
        });
      } catch (err) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code ?? '')
            : '';
        if (code === 'not-found' || code === 'permission-denied') {
          await setDoc(docRef, fullPayload);
        } else {
          throw err;
        }
      }
    },
    OperationType.WRITE,
    path,
    12000,
    1,
    true
  );

  clearPendingSiteNoticeSync();
  return nextConfig;
}

let flushingSiteConfig = false;
export async function flushPendingSiteEntryConfig(): Promise<void> {
  if (flushingSiteConfig) return;
  if (isFirestoreWriteBlocked()) return;
  const fullPendingTs = getPendingSiteConfigTimestamp();
  const noticePendingTs = getPendingSiteNoticeTimestamp();
  if (!fullPendingTs && !noticePendingTs) return;

  flushingSiteConfig = true;
  try {
    const cached = loadCachedSiteEntryConfig();
    if (fullPendingTs > 0) {
      const payload = cleanSiteEntryConfigPayload(cached);
      await runFirestoreWrite(
        () => setDoc(doc(db, SITE_CONFIG_PATH, SITE_CONFIG_DOC_ID), payload),
        OperationType.WRITE,
        `${SITE_CONFIG_PATH}/${SITE_CONFIG_DOC_ID}`,
        12000,
        estimateDocWriteUnits(payload)
      );
      clearPendingSiteConfigSync();
    } else if (noticePendingTs > 0) {
      const cleanNotice = String(cached.noticeBoard ?? '').trim().slice(0, 600);
      const updatedAt = Date.now();
      const docRef = doc(db, SITE_CONFIG_PATH, SITE_CONFIG_DOC_ID);
      await runFirestoreWrite(
        async () => {
          try {
            await updateDoc(docRef, {
              noticeBoard: cleanNotice ? cleanNotice : deleteField(),
              updatedAt,
            });
          } catch (err) {
            const code =
              typeof err === 'object' && err !== null && 'code' in err
                ? String((err as { code?: unknown }).code ?? '')
                : '';
            if (code === 'not-found' || code === 'permission-denied') {
              const fallbackPayload = cleanSiteEntryConfigPayload({ ...cached, noticeBoard: cleanNotice });
              fallbackPayload.updatedAt = updatedAt;
              await setDoc(docRef, fallbackPayload);
            } else {
              throw err;
            }
          }
        },
        OperationType.WRITE,
        `${SITE_CONFIG_PATH}/${SITE_CONFIG_DOC_ID}`,
        12000,
        1
      );
      clearPendingSiteNoticeSync();
    }
  } catch {
    // Still blocked or offline; keep local pending state safely intact
  } finally {
    flushingSiteConfig = false;
  }
}

let lastSiteConfigServerRefreshAt = 0;
export async function refreshSiteEntryConfigFromServer(
  onConfig: (config: SiteEntryConfig) => void,
  options?: { force?: boolean }
): Promise<void> {
  if (isFirestoreQuotaCooldownActive()) return;
  const pendingTs = getEffectivePendingSiteTimestamp();
  const now = Date.now();
  if (!options?.force && now - lastSiteConfigServerRefreshAt < 10_000) return;
  lastSiteConfigServerRefreshAt = now;
  try {
    await resumeFirestoreNetwork();
    const snapshot = await getDocFromServer(doc(db, SITE_CONFIG_PATH, SITE_CONFIG_DOC_ID));
    if (!snapshot.exists()) {
      recordFirestoreReadUnits(1);
      return;
    }
    const raw = snapshot.data() as Partial<SiteEntryConfig>;
    recordFirestoreReadUnits(estimateDocReadUnits(raw));
    clearFirestoreQuotaCooldown();
    const remoteUpdatedAt = typeof raw.updatedAt === 'number' ? raw.updatedAt : 0;
    if (pendingTs > 0) {
      if (remoteUpdatedAt > pendingTs + 60_000) {
        clearPendingSiteConfigSync();
      } else {
        if (!isFirestoreWriteBlocked()) {
          void flushPendingSiteEntryConfig();
        }
        return;
      }
    }
    const next: SiteEntryConfig = {
      ...DEFAULT_SITE_ENTRY_CONFIG,
      ...raw,
      id: SITE_CONFIG_DOC_ID,
      noticeBoard: typeof raw.noticeBoard === 'string' ? raw.noticeBoard : '',
    };
    cacheSiteEntryConfig(next);
    onConfig(next);
  } catch {
    // Ignore transient offline/cooldown errors on background refresh
  }
}

let lastSharedVaultServerRefreshAt = 0;
export async function refreshSharedVaultFromServer(
  callbacks: Pick<SharedVaultCallbacks, 'onAccounts' | 'onEmails' | 'onNotes' | 'onProfileMedia' | 'onQuotaExceeded'>,
  options?: { force?: boolean }
): Promise<void> {
  if (isFirestoreQuotaCooldownActive()) return;
  const now = Date.now();
  if (!options?.force && now - lastSharedVaultServerRefreshAt < 60_000) return;
  lastSharedVaultServerRefreshAt = now;

  try {
    await resumeFirestoreNetwork();
    const [accRes, emailRes, noteRes, mediaRes] = await Promise.allSettled([
      getDocsFromServer(
        query(collection(db, ACCOUNTS_PATH), where('createdAt', '>', 0), orderBy('createdAt', 'desc'))
      ),
      getDocsFromServer(
        query(collection(db, EMAILS_PATH), where('createdAt', '>', 0), orderBy('createdAt', 'desc'))
      ),
      getDocsFromServer(
        query(collection(db, NOTES_PATH), where('updatedAt', '>', 0), orderBy('updatedAt', 'desc'))
      ),
      getDocsFromServer(
        query(collection(db, PROFILE_MEDIA_PATH), where('createdAt', '>', 0), orderBy('createdAt', 'desc'))
      ),
    ]);

    const recordSnapReads = (docs: Array<{ data: () => unknown }>) => {
      if (docs.length === 0) {
        recordFirestoreReadUnits(1);
        return;
      }
      const units = docs.reduce((sum, d) => sum + estimateDocReadUnits(d.data()), 0);
      recordFirestoreReadUnits(units);
    };

    if (accRes.status === 'fulfilled') {
      recordSnapReads(accRes.value.docs);
      const list = accRes.value.docs.map((d) => {
        const data = d.data() as AccountEntry;
        return data.accountName?.trim().toLowerCase() === 'user'
          ? { ...data, accountName: '' }
          : data;
      });
      callbacks.onAccounts(list, { fromCache: false });
    }
    if (emailRes.status === 'fulfilled') {
      recordSnapReads(emailRes.value.docs);
      callbacks.onEmails(
        emailRes.value.docs.map((d) => d.data() as EmailEntry),
        { fromCache: false }
      );
    }
    if (noteRes.status === 'fulfilled') {
      recordSnapReads(noteRes.value.docs);
      callbacks.onNotes(
        noteRes.value.docs.map((d) => d.data() as NoteEntry),
        { fromCache: false }
      );
    }
    if (mediaRes.status === 'fulfilled' && callbacks.onProfileMedia) {
      recordSnapReads(mediaRes.value.docs);
      callbacks.onProfileMedia(
        mediaRes.value.docs.map((d) => d.data() as ProfileMediaEntry),
        { fromCache: false, isDelta: false }
      );
    }

    for (const res of [accRes, emailRes, noteRes, mediaRes]) {
      if (res.status === 'rejected' && isHardQuotaError(res.reason)) {
        markFirestoreQuotaCooldown(true);
        callbacks.onQuotaExceeded?.();
        break;
      }
    }
  } catch {
    // Ignore transient refresh failures
  }
}

export function subscribeToSiteEntryConfig(
  onConfig: (config: SiteEntryConfig) => void,
  onQuotaExceeded?: () => void
): Unsubscribe {
  let destroyed = false;
  let needsReattach = false;
  let activeDateKey = getFirebaseQuotaDateKey();
  let unsubCurrent: Unsubscribe = () => {};

  const attach = () => {
    if (destroyed) return;
    unsubCurrent();
    needsReattach = false;
    activeDateKey = getFirebaseQuotaDateKey();

    unsubCurrent = onSnapshot(
      doc(db, SITE_CONFIG_PATH, SITE_CONFIG_DOC_ID),
      (snapshot) => {
        if (!snapshot.metadata.fromCache && snapshot.exists()) {
          recordFirestoreReadUnits(estimateDocReadUnits(snapshot.data()));
          clearFirestoreQuotaCooldown();
        }
        if (!snapshot.exists()) return;
        const raw = snapshot.data() as Partial<SiteEntryConfig>;
        const cached = loadCachedSiteEntryConfig();
        const pendingTs = getEffectivePendingSiteTimestamp();
        const remoteUpdatedAt = typeof raw.updatedAt === 'number' ? raw.updatedAt : 0;
        const pendingIsSuperseded = pendingTs > 0 && remoteUpdatedAt > pendingTs + 60_000;

        if (pendingIsSuperseded) {
          clearPendingSiteConfigSync();
        } else if (pendingTs > 0 && !snapshot.metadata.hasPendingWrites) {
          onConfig(cached);
          if (!isFirestoreWriteBlocked()) {
            void flushPendingSiteEntryConfig();
          }
          return;
        }

        if (snapshot.metadata.fromCache && !cached.updatedAt) {
          return;
        }

        const next: SiteEntryConfig = {
          ...DEFAULT_SITE_ENTRY_CONFIG,
          ...raw,
          id: SITE_CONFIG_DOC_ID,
          noticeBoard: typeof raw.noticeBoard === 'string' ? raw.noticeBoard : '',
        };
        if (!snapshot.metadata.fromCache) {
          cacheSiteEntryConfig(next);
        }
        onConfig(next);
      },
      (error) => {
        const path = `${SITE_CONFIG_PATH}/${SITE_CONFIG_DOC_ID}`;
        if (isHardQuotaError(error)) {
          markFirestoreQuotaCooldown(true);
          needsReattach = true;
          console.warn(`Firestore daily quota exceeded while listening to ${path}. Using cached site config.`);
          onQuotaExceeded?.();
          return;
        }
        if (isNetworkSyncError(error)) {
          needsReattach = true;
          console.warn(`Transient network interruption while listening to ${path}. Using cached site config.`);
          return;
        }
        handleFirestoreError(error, OperationType.GET, path);
      }
    );
  };

  attach();

  const tryRecover = () => {
    if (destroyed) return;
    const currentKey = getFirebaseQuotaDateKey();
    if (currentKey !== activeDateKey) {
      clearFirestoreQuotaCooldown();
      clearFirestoreWriteBlocked();
      attach();
      return;
    }
    if (
      needsReattach &&
      !isFirestoreQuotaCooldownActive() &&
      (typeof navigator === 'undefined' || navigator.onLine !== false)
    ) {
      attach();
    }
  };

  const recoveryTimer = window.setInterval(tryRecover, 30_000);
  if (typeof window !== 'undefined') {
    window.addEventListener('online', tryRecover);
  }

  return () => {
    destroyed = true;
    window.clearInterval(recoveryTimer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', tryRecover);
    }
    unsubCurrent();
  };
}

let quotaFlushTimer: ReturnType<typeof setTimeout> | null = null;

export async function flushSharedQuotaStats(): Promise<void> {
  if (quotaFlushTimer !== null) {
    clearTimeout(quotaFlushTimer);
    quotaFlushTimer = null;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (isFirestoreWriteBlocked()) return;

  const pending = beginQuotaFlush();
  if (!pending) return;

  const selfWriteUnits = 1;
  const dateKey = pending.dateKey;
  const ref = doc(db, QUOTA_STATS_PATH, dateKey);

  try {
    await resumeFirestoreNetwork();
    const writeDeltaTotal = pending.writeDelta + selfWriteUnits;
    const updatePayload: Record<string, unknown> = {
      readUnits: increment(pending.readDelta),
      writeUnits: increment(writeDeltaTotal),
      updatedAt: Date.now(),
    };
    if (pending.readExhausted) updatePayload.readExhausted = true;
    if (pending.writeExhausted) updatePayload.writeExhausted = true;

    try {
      await updateDoc(ref, updatePayload);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code ?? '')
          : '';
      if (code === 'not-found') {
        try {
          await setDoc(ref, {
            id: dateKey,
            dateKey,
            readUnits: pending.readDelta,
            writeUnits: writeDeltaTotal,
            readExhausted: pending.readExhausted,
            writeExhausted: pending.writeExhausted,
            updatedAt: Date.now(),
          });
        } catch (createErr) {
          const createCode =
            typeof createErr === 'object' && createErr !== null && 'code' in createErr
              ? String((createErr as { code?: unknown }).code ?? '')
              : '';
          if (createCode === 'already-exists' || createCode === 'permission-denied') {
            await updateDoc(ref, updatePayload);
          } else {
            throw createErr;
          }
        }
      } else {
        throw err;
      }
    }

    finishQuotaFlushSuccess(pending, selfWriteUnits);
  } catch (err) {
    if (isHardQuotaError(err)) {
      markFirestoreWriteBlocked(true);
    }
    finishQuotaFlushFailure();
  }
}

function scheduleQuotaFlush(): void {
  if (isFirestoreWriteBlocked()) return;
  const pending = peekPendingQuotaDeltas();
  if (
    pending.readDelta === 0 &&
    pending.writeDelta === 0 &&
    !pending.readExhausted &&
    !pending.writeExhausted
  ) {
    return;
  }
  const hasWrites = pending.writeDelta > 0 || pending.readExhausted;
  const targetDelay = hasWrites ? 2500 : 25000;
  if (quotaFlushTimer !== null) {
    if (!hasWrites) return;
    clearTimeout(quotaFlushTimer);
  }
  quotaFlushTimer = setTimeout(() => {
    quotaFlushTimer = null;
    void flushSharedQuotaStats();
  }, targetDelay);
}

registerQuotaFlushScheduler(scheduleQuotaFlush);

export function subscribeToSharedQuotaStats(): Unsubscribe {
  let activeDateKey = getFirebaseQuotaDateKey();
  let initialReadCounted = false;
  let unsubDoc: Unsubscribe | null = null;

  const attach = (dateKey: string) => {
    unsubDoc?.();
    activeDateKey = dateKey;
    initialReadCounted = false;
    unsubDoc = onSnapshot(
      doc(db, QUOTA_STATS_PATH, dateKey),
      (snapshot) => {
        if (!snapshot.metadata.fromCache && !initialReadCounted) {
          initialReadCounted = true;
          recordFirestoreReadUnits(1, { skipFlushTrigger: true });
        }
        if (snapshot.exists()) {
          applyServerQuotaSnapshot(
            snapshot.data() as {
              dateKey?: string;
              readUnits?: number;
              writeUnits?: number;
              readExhausted?: boolean;
              writeExhausted?: boolean;
              updatedAt?: number;
            },
            snapshot.metadata.hasPendingWrites
          );
        } else if (!snapshot.metadata.fromCache) {
          markQuotaServerSyncedIfMissing(dateKey);
        }
      },
      (error) => {
        if (isHardQuotaError(error)) {
          markFirestoreQuotaCooldown(true);
          return;
        }
        if (isNetworkSyncError(error)) {
          return;
        }
        console.warn('Quota stats listener warning:', error);
      }
    );
  };

  attach(activeDateKey);

  const rolloverTimer = setInterval(() => {
    const nextKey = getFirebaseQuotaDateKey();
    if (nextKey !== activeDateKey) {
      attach(nextKey);
    }
  }, 60_000);

  return () => {
    clearInterval(rolloverTimer);
    unsubDoc?.();
  };
}

