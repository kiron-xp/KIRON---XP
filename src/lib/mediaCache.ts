import { ProfileMediaEntry } from '../types';

const DB_NAME = 'kiron_xp_media_cache_v1';
const DB_VERSION = 2;
const STORE_NAME = 'profileMedia';
const BLOB_STORE_NAME = 'mediaBlobs';
const CACHE_KEY = 'all';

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
