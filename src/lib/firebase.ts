import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import {
  doc,
  enableNetwork,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  setLogLevel,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  markFirestoreDailyQuotaExhausted,
  markFirestoreWriteQuotaExhausted,
  recordFirestoreReadUnits,
} from './firestoreQuotaTracker';

// Suppress internal Firestore backoff/resource-exhausted console spam;
// app-level try/catch and onSnapshot handlers still handle all errors via handleFirestoreError.
setLogLevel('silent');

const app = initializeApp(firebaseConfig);

function cleanupLegacyFirestoreIndexedDb(): void {
  if (typeof window === 'undefined' || !('indexedDB' in window)) return;
  try {
    const idbFactory = window.indexedDB as IDBFactory & {
      databases?: () => Promise<Array<{ name?: string }>>;
    };
    if (typeof idbFactory.databases === 'function') {
      void idbFactory
        .databases()
        .then((dbs) => {
          for (const entry of dbs) {
            if (entry.name && entry.name.startsWith('firestore/')) {
              try {
                window.indexedDB.deleteDatabase(entry.name);
              } catch {
                // ignore
              }
            }
          }
        })
        .catch(() => {
          // ignore
        });
    } else {
      window.indexedDB.deleteDatabase(
        `firestore/[DEFAULT]/${firebaseConfig.projectId}/${firebaseConfig.firestoreDatabaseId}`
      );
    }
  } catch {
    // ignore cleanup failures
  }
}

cleanupLegacyFirestoreIndexedDb();

function createFirestoreDb() {
  try {
    return initializeFirestore(
      app,
      {
        localCache: memoryLocalCache(),
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createFirestoreDb();
export const auth = getAuth(app);

let networkPaused = false;

export function pauseFirestoreNetwork(): void {
  // Never disable Firestore network globally so live onSnapshot read listeners
  // continue receiving Notice Board and vault updates across devices.
}

export async function resumeFirestoreNetwork(): Promise<void> {
  if (!networkPaused) return;
  networkPaused = false;
  try {
    await enableNetwork(db);
  } catch {
    // ignore
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    if (sessionStorage.getItem('kiron_fb_probe_done_v1') === '1') return;
    sessionStorage.setItem('kiron_fb_probe_done_v1', '1');
    recordFirestoreReadUnits(1);
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    if (msg.includes('write units')) {
      markFirestoreWriteQuotaExhausted();
    } else if (msg.includes('quota') || msg.includes('resource-exhausted') || msg.includes('resource_exhausted')) {
      markFirestoreDailyQuotaExhausted();
    } else if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();
