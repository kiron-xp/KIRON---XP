import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import type { PrecacheEntry } from 'workbox-precaching';

interface SWFetchEvent extends Event {
  request: Request;
  respondWith(response: Promise<Response> | Response): void;
  waitUntil(promise: Promise<unknown>): void;
}

interface SWExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}

interface SWClient {
  postMessage(message: unknown): void;
}

interface SWClients {
  claim(): Promise<void>;
  matchAll(options?: { type?: string; includeUncontrolled?: boolean }): Promise<SWClient[]>;
}

interface SWScope {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
  registration: ServiceWorkerRegistration;
  clients: SWClients;
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: SWExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: SWFetchEvent) => void): void;
}

const sw = self as unknown as SWScope;

const SHARE_DB_NAME = 'kiron-xp-share-target';
const SHARE_STORE_NAME = 'pending';
const SHARE_LATEST_KEY = 'latest';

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

async function saveSharedPayload(payload: {
  files: Array<{ name: string; type: string; lastModified: number; buffer: ArrayBuffer }>;
  title: string;
  text: string;
  createdAt: number;
}): Promise<void> {
  const db = await openShareDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
      tx.objectStore(SHARE_STORE_NAME).put(payload, SHARE_LATEST_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

cleanupOutdatedCaches();
precacheAndRoute((self as unknown as SWScope).__WB_MANIFEST);

sw.addEventListener('install', () => {
  void sw.skipWaiting();
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(sw.clients.claim());
});

sw.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const collectedFiles: Array<{
            name: string;
            type: string;
            lastModified: number;
            buffer: ArrayBuffer;
          }> = [];

          const explicitMedia = formData.getAll('media');
          const candidates: FormDataEntryValue[] =
            explicitMedia.length > 0
              ? explicitMedia
              : Array.from(formData.entries()).map(([, value]) => value);

          for (const entry of candidates) {
            if (entry instanceof File && entry.size > 0) {
              const buffer = await entry.arrayBuffer();
              collectedFiles.push({
                name: entry.name || 'shared-voice',
                type: entry.type || '',
                lastModified: entry.lastModified || Date.now(),
                buffer,
              });
            }
          }

          if (collectedFiles.length > 0) {
            const title = String(formData.get('title') || '').trim();
            const textParts = [formData.get('text'), formData.get('url')]
              .map((v) => (typeof v === 'string' ? v.trim() : ''))
              .filter(Boolean);
            await saveSharedPayload({
              files: collectedFiles,
              title,
              text: textParts.join('\n'),
              createdAt: Date.now(),
            });

            const openClients = await sw.clients.matchAll({
              type: 'window',
              includeUncontrolled: true,
            });
            for (const client of openClients) {
              client.postMessage({ type: 'KIRON_SHARE_RECEIVED' });
            }
          }
        } catch {
          // Ignore malformed share payloads and still open the app cleanly
        }

        const redirectUrl = new URL('./?shared=1', sw.registration.scope).toString();
        return Response.redirect(redirectUrl, 303);
      })()
    );
  }
});
