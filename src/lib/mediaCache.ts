import { ProfileMediaEntry } from '../types';

const DB_NAME = 'kiron_xp_media_cache_v1';
const DB_VERSION = 3;
const STORE_NAME = 'profileMedia';
const BLOB_STORE_NAME = 'mediaBlobs';
const PENDING_SYNC_STORE = 'pendingSync';
const CACHE_KEY = 'all';
const MEDIA_FAST_CACHE_KEY = 'kiron_media_fast_cache_v1';
const MAX_FAST_CACHE_CHARS = 1500000;

export function loadFastCachedProfileMedia(): ProfileMediaEntry[] {
  try {
    const raw = localStorage.getItem(MEDIA_FAST_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ProfileMediaEntry[]) : [];
  } catch {
    return [];
  }
}

function saveFastCachedProfileMedia(items: ProfileMediaEntry[]): void {
  try {
    const slimWithThumbs = items.map((item) => {
      const keepInline = typeof item.dataUrl === 'string' && item.dataUrl.length <= 45000;
      const keepThumb =
        typeof item.thumbnailDataUrl === 'string' && item.thumbnailDataUrl.length <= 90000;
      return {
        ...item,
        dataUrl: keepInline ? item.dataUrl : undefined,
        thumbnailDataUrl: keepThumb ? item.thumbnailDataUrl : undefined,
      };
    });
    const encodedThumbs = JSON.stringify(slimWithThumbs);
    if (encodedThumbs.length <= MAX_FAST_CACHE_CHARS) {
      localStorage.setItem(MEDIA_FAST_CACHE_KEY, encodedThumbs);
      return;
    }

    const metaOnly = items.map((item) => ({
      ...item,
      dataUrl: undefined,
      thumbnailDataUrl: undefined,
    }));
    localStorage.setItem(MEDIA_FAST_CACHE_KEY, JSON.stringify(metaOnly));
  } catch {
    try {
      const metaOnly = items.map((item) => ({
        ...item,
        dataUrl: undefined,
        thumbnailDataUrl: undefined,
      }));
      localStorage.setItem(MEDIA_FAST_CACHE_KEY, JSON.stringify(metaOnly));
    } catch {
      // ignore localStorage quota overflow
    }
  }
}

export type PendingMediaOp =
  | {
      type: 'upsert';
      id: string;
      entry: ProfileMediaEntry;
      needsFileUpload?: boolean;
      updatedAt: number;
    }
  | {
      type: 'delete';
      id: string;
      updatedAt: number;
    };

function openMediaCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
      if (!db.objectStoreNames.contains(BLOB_STORE_NAME)) {
        db.createObjectStore(BLOB_STORE_NAME);
      }
      if (!db.objectStoreNames.contains(PENDING_SYNC_STORE)) {
        db.createObjectStore(PENDING_SYNC_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

export async function loadCachedProfileMedia(): Promise<ProfileMediaEntry[]> {
  try {
    const db = await openMediaCacheDb();
    return await new Promise<ProfileMediaEntry[]>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(CACHE_KEY);
      req.onsuccess = () => {
        const result = req.result;
        resolve(Array.isArray(result) ? (result as ProfileMediaEntry[]) : []);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function saveCachedProfileMedia(items: ProfileMediaEntry[]): Promise<void> {
  saveFastCachedProfileMedia(items);
  try {
    const db = await openMediaCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(items, CACHE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore local cache failures
  }
}

export async function loadCachedMediaBlob(id: string): Promise<Blob | null> {
  try {
    const db = await openMediaCacheDb();
    return await new Promise<Blob | null>((resolve) => {
      const tx = db.transaction(BLOB_STORE_NAME, 'readonly');
      const store = tx.objectStore(BLOB_STORE_NAME);
      const req = store.get(id);
      req.onsuccess = () => {
        const result = req.result;
        resolve(result instanceof Blob ? result : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function saveCachedMediaBlob(id: string, blob: Blob): Promise<void> {
  try {
    const db = await openMediaCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(BLOB_STORE_NAME, 'readwrite');
      const store = tx.objectStore(BLOB_STORE_NAME);
      store.put(blob, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore local cache failures
  }
}

export async function deleteCachedMediaBlob(id: string): Promise<void> {
  try {
    const db = await openMediaCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(BLOB_STORE_NAME, 'readwrite');
      const store = tx.objectStore(BLOB_STORE_NAME);
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore local cache failures
  }
}

export async function enqueuePendingMediaOp(op: PendingMediaOp): Promise<void> {
  try {
    const db = await openMediaCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(PENDING_SYNC_STORE, 'readwrite');
      tx.objectStore(PENDING_SYNC_STORE).put(op, op.id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function removePendingMediaOp(id: string): Promise<void> {
  try {
    const db = await openMediaCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(PENDING_SYNC_STORE, 'readwrite');
      tx.objectStore(PENDING_SYNC_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function loadPendingMediaOps(): Promise<PendingMediaOp[]> {
  try {
    const db = await openMediaCacheDb();
    return await new Promise<PendingMediaOp[]>((resolve) => {
      const tx = db.transaction(PENDING_SYNC_STORE, 'readonly');
      const store = tx.objectStore(PENDING_SYNC_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const result = req.result;
        resolve(Array.isArray(result) ? (result as PendingMediaOp[]) : []);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

