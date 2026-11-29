export interface StoredShareFile {
  name: string;
  type: string;
  lastModified: number;
  buffer: ArrayBuffer;
}

export interface StoredSharePayload {
  files: StoredShareFile[];
  title: string;
  text: string;
  shareTriggered?: boolean;
  createdAt: number;
}

export interface ReceivedSharePayload {
  files: File[];
  title: string;
  text: string;
  shareTriggered: boolean;
  createdAt: number;
}

const SHARE_DB_NAME = 'kiron-xp-share-target';
const SHARE_STORE_NAME = 'pending';
const SHARE_LATEST_KEY = 'latest';
const MAX_PENDING_AGE_MS = 6 * 60 * 60 * 1000;

function openShareDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IDB_OPEN_FAILED'));
  });
}

export async function clearPendingShareTarget(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  let db: IDBDatabase | null = null;
  try {
    db = await openShareDb();
    await new Promise<void>((resolve) => {
      const tx = db!.transaction(SHARE_STORE_NAME, 'readwrite');
      tx.objectStore(SHARE_STORE_NAME).delete(SHARE_LATEST_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore cleanup error
  } finally {
    db?.close();
  }
}

export async function peekPendingShareTarget(): Promise<ReceivedSharePayload | null> {
  if (typeof indexedDB === 'undefined') return null;
  let db: IDBDatabase | null = null;
  try {
    db = await openShareDb();
    const record = await new Promise<StoredSharePayload | undefined>((resolve, reject) => {
      const tx = db!.transaction(SHARE_STORE_NAME, 'readonly');
      const store = tx.objectStore(SHARE_STORE_NAME);
      const req = store.get(SHARE_LATEST_KEY);
      req.onsuccess = () => resolve(req.result as StoredSharePayload | undefined);
      req.onerror = () => reject(req.error);
    });

    if (!record) return null;
    if (record.createdAt && Date.now() - record.createdAt > MAX_PENDING_AGE_MS) {
      await clearPendingShareTarget();
      return null;
    }

    const storedFiles = Array.isArray(record.files) ? record.files : [];
    const hasFiles = storedFiles.length > 0;
    const hasMeta = Boolean(record.shareTriggered || record.title || record.text);
    if (!hasFiles && !hasMeta) {
      return null;
    }

    const files = storedFiles.map(
      (item) =>
        new File([item.buffer], item.name || 'telegram-voice.ogg', {
          type: item.type || '',
          lastModified: item.lastModified || Date.now(),
        })
    );

    return {
      files,
      title: record.title || '',
      text: record.text || '',
      shareTriggered: Boolean(record.shareTriggered || hasFiles),
      createdAt: record.createdAt || Date.now(),
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function consumePendingShareTargetFiles(): Promise<ReceivedSharePayload | null> {
  const payload = await peekPendingShareTarget();
  if (payload) {
    await clearPendingShareTarget();
  }
  return payload;
}
