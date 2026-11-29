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
  shareTriggered: boolean;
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
precacheAndRoute((self as unknown as SWScope).__WB_MANIFEST, {
  ignoreURLParametersMatching: [/^shared$/],
});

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
        let title = '';
        let text = '';
        const collectedFiles: Array<{
          name: string;
          type: string;
          lastModified: number;
          buffer: ArrayBuffer;
        }> = [];

        try {
          const formData = await event.request.formData();
          title = String(formData.get('title') || '').trim();
          text = [formData.get('text'), formData.get('url')]
            .map((v) => (typeof v === 'string' ? v.trim() : ''))
            .filter(Boolean)
            .join('\n');

          const explicitMedia = formData.getAll('media');
          const candidates: FormDataEntryValue[] =
            explicitMedia.length > 0
              ? explicitMedia
              : Array.from(formData.entries()).map(([, value]) => value);

          for (const entry of candidates) {
            if (
              entry &&
              typeof entry !== 'string' &&
              typeof (entry as Blob).arrayBuffer === 'function'
            ) {
              const blob = entry as Blob & { name?: string; lastModified?: number };
              if (blob.size > 0) {
                const buffer = await blob.arrayBuffer();
                collectedFiles.push({
                  name: blob.name || 'telegram-voice.ogg',
                  type: blob.type || '',
                  lastModified: typeof blob.lastModified === 'number' ? blob.lastModified : Date.now(),
                  buffer,
                });
              }
            }
          }
        } catch {
          // Even if multipart parsing fails, still record trigger so XP - 4 Voice opens
        }

        try {
          await saveSharedPayload({
            files: collectedFiles,
            title,
            text,
            shareTriggered: true,
            createdAt: Date.now(),
          });

          const openClients = await sw.clients.matchAll({
            type: 'window',
            includeUncontrolled: true,
          });
          for (const client of openClients) {
            client.postMessage({ type: 'KIRON_SHARE_RECEIVED' });
          }
        } catch {
          // Ignore IDB write error and redirect safely
        }

        const redirectUrl = new URL('./?shared=1', sw.registration.scope).toString();
        return Response.redirect(redirectUrl, 303);
      })()
    );
  }
});
