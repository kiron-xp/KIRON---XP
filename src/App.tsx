import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  FilePlus,
  Globe,
  ImagePlus,
  Lock,
  Mail,
  MailPlus,
  Megaphone,
  Menu,
  Moon,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  StickyNote,
  Sun,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { AddAccountView } from './components/AddAccountView';
import { EmailVaultView } from './components/EmailVaultView';
import { LockScreen } from './components/LockScreen';
import { NotesDiaryView } from './components/NotesDiaryView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SecurityBackupView } from './components/SecurityBackupView';
import { SiteSettingsView } from './components/SiteSettingsView';
import { VaultView } from './components/VaultView';
import {
  clearPendingShareTarget,
  peekPendingShareTarget,
  ReceivedSharePayload,
} from './lib/shareTarget';
import {
  clearFirestoreQuotaCooldown,
  clearFirestoreWriteBlocked,
  dataUrlToBlob,
  deleteAccountDoc,
  deleteEmailDoc,
  deleteNoteDoc,
  deleteProfileMediaDoc,
  enqueuePendingVaultOp,
  flushPendingMediaOps,
  flushPendingSiteEntryConfig,
  flushPendingVaultOps,
  flushSharedQuotaStats,
  hasPendingSiteConfigSync,
  isCloudSyncDeferredError,
  isFirestoreWriteBlocked,
  isQuotaExceededError,
  loadCachedSiteEntryConfig,
  loadPendingVaultOps,
  migrateLocalDataToFirestoreOnce,
  PendingVaultOp,
  refreshSharedVaultFromServer,
  refreshSiteEntryConfigFromServer,
  removePendingVaultOp,
  sanitizeDocId,
  saveProfileMediaDoc,
  saveSiteEntryConfig,
  saveSiteNoticeOnly,
  subscribeToSharedQuotaStats,
  subscribeToSharedVault,
  subscribeToSiteEntryConfig,
  updateProfileMediaDoc,
  upsertAccountDoc,
  upsertEmailDoc,
  upsertNoteDoc,
} from './lib/firestoreVault';
import {
  getFirebaseQuotaDateKey,
  isFirestoreWriteQuotaExhausted,
} from './lib/firestoreQuotaTracker';
import { getTranslations } from './lib/i18n';
import {
  deleteCachedMediaBlob,
  enqueuePendingMediaOp,
  loadCachedProfileMedia,
  loadFastCachedProfileMedia,
  loadPendingMediaOps,
  PendingMediaOp,
  removePendingMediaOp,
  saveCachedMediaBlob,
  saveCachedProfileMedia,
} from './lib/mediaCache';
import {
  createInitialVault,
  ensureMainProfileSeeded,
  loadFastVaultSnapshot,
  loadLanguagePreference,
  loadStoredVaultRecord,
  loadThemePreference,
  resetEntireVault,
  saveFastVaultSnapshot,
  saveLanguagePreference,
  savePasswordProfileVault,
  saveThemePreference,
  saveVaultData,
  unlockVaultWithPassphrase,
  verifySiteEntryPassword,
} from './lib/storage';
import {
  AccountEntry,
  ActiveTab,
  EmailEntry,
  Language,
  NoteEntry,
  ProfileMediaEntry,
  RecoveryCode,
  SheetEntry,
  SiteEntryConfig,
  ThemeMode,
  VaultData,
} from './types';

const APP_LOGO_URL = `${import.meta.env.BASE_URL}favicon-192x192.png`;

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      result.push(item);
    }
  }
  return result;
}

export default function App() {
  const [lang, setLang] = useState<Language>(() => loadLanguagePreference());
  const [theme, setTheme] = useState<ThemeMode>(() => loadThemePreference());

  const [siteUnlocked, setSiteUnlocked] = useState<boolean>(() => {
    sessionStorage.removeItem('kiron_site_unlocked');
    return sessionStorage.getItem('kiron_site_unlocked_v2') === '1';
  });

  const initialRecord = loadStoredVaultRecord();
  const [isEncrypted, setIsEncrypted] = useState<boolean>(initialRecord.encrypted);
  const [isLocked, setIsLocked] = useState<boolean>(initialRecord.encrypted);
  const [activePassphrase, setActivePassphrase] = useState<string | null>(null);
  const [vault, setVault] = useState<VaultData>(() => {
    if (initialRecord.encrypted) {
      return createInitialVault();
    }
    const fastVault = loadFastVaultSnapshot();
    const baseVault =
      fastVault &&
      (fastVault.accounts.length > 0 ||
        (fastVault.emails?.length ?? 0) > 0 ||
        (fastVault.notes?.length ?? 0) > 0 ||
        (fastVault.sheets?.length ?? 0) > 0)
        ? fastVault
        : initialRecord.data ?? createInitialVault();
    const fastMedia = loadFastCachedProfileMedia();
    return fastMedia.length > 0
      ? { ...baseVault, profileMedia: dedupeById(fastMedia) }
      : baseVault;
  });
  const [mediaCacheReady, setMediaCacheReady] = useState<boolean>(() =>
    initialRecord.encrypted ? true : false
  );

  const [activeTab, setActiveTab] = useState<ActiveTab>(() => {
    const saved = sessionStorage.getItem('kiron_active_tab_v1');
    if (
      saved === 'vault' ||
      saved === 'email' ||
      saved === 'verify' ||
      saved === 'security' ||
      saved === 'site-settings'
    ) {
      return saved;
    }
    return 'vault';
  });
  const [emailAddNonce, setEmailAddNonce] = useState(0);
  const [noteAddNonce, setNoteAddNonce] = useState(0);
  const [mediaAddNonce, setMediaAddNonce] = useState(0);
  const [editingAccount, setEditingAccount] = useState<AccountEntry | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sadiyaModalOpen, setSadiyaModalOpen] = useState(false);
  const [siteConfig, setSiteConfig] = useState<SiteEntryConfig>(() => loadCachedSiteEntryConfig());
  const [sadiyaNoticeDraft, setSadiyaNoticeDraft] = useState(() => loadCachedSiteEntryConfig().noticeBoard ?? '');
  const [savingSadiyaNotice, setSavingSadiyaNotice] = useState(false);
  const [activeProfile, setActiveProfile] = useState<{ name: string; password: string } | null>(null);
  const [firestoreQuotaExceeded, setFirestoreQuotaExceeded] = useState(() =>
    isFirestoreWriteQuotaExhausted()
  );
  const [pendingSharedMedia, setPendingSharedMedia] = useState<
    (ReceivedSharePayload & { nonce: number }) | null
  >(null);
  const vaultRef = useRef<VaultData>(vault);
  vaultRef.current = vault;

  useEffect(() => {
    setSadiyaNoticeDraft(siteConfig.noticeBoard ?? '');
  }, [siteConfig.noticeBoard]);

  useEffect(() => {
    if (activeTab !== 'add') {
      sessionStorage.setItem('kiron_active_tab_v1', activeTab);
    }
  }, [activeTab]);

  const t = getTranslations(lang);

  const reconcileWithPendingOps = (
    items: ProfileMediaEntry[],
    ops: PendingMediaOp[]
  ): ProfileMediaEntry[] => {
    const deletedIds = new Set<string>();
    const pendingUpserts = new Map<string, ProfileMediaEntry>();
    for (const op of ops) {
      if (op.type === 'delete') {
        deletedIds.add(sanitizeDocId(op.id));
      } else {
        pendingUpserts.set(sanitizeDocId(op.entry.id), op.entry);
      }
    }
    const mergedMap = new Map<string, ProfileMediaEntry>();
    for (const item of items) {
      const id = sanitizeDocId(item.id);
      if (!deletedIds.has(id)) {
        mergedMap.set(id, item);
      }
    }
    for (const [id, entry] of pendingUpserts.entries()) {
      if (!deletedIds.has(id)) {
        const existing = mergedMap.get(id);
        if (!existing || entry.updatedAt >= existing.updatedAt) {
          mergedMap.set(id, entry);
        }
      }
    }
    return Array.from(mergedMap.values()).sort((a, b) => b.createdAt - a.createdAt);
  };

  const mergeProfileMediaEntries = (
    primary: ProfileMediaEntry[],
    secondary: ProfileMediaEntry[]
  ): ProfileMediaEntry[] => {
    const map = new Map<string, ProfileMediaEntry>();
    for (const item of secondary) {
      map.set(sanitizeDocId(item.id), item);
    }
    for (const item of primary) {
      const id = sanitizeDocId(item.id);
      const existing = map.get(id);
      if (!existing) {
        map.set(id, item);
      } else {
        const usePrimary = (item.updatedAt || item.createdAt) >= (existing.updatedAt || existing.createdAt);
        const winner = usePrimary ? item : existing;
        const loser = usePrimary ? existing : item;
        map.set(id, {
          ...winner,
          dataUrl: winner.dataUrl ?? loser.dataUrl,
          thumbnailDataUrl: winner.thumbnailDataUrl ?? loser.thumbnailDataUrl,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.createdAt - a.createdAt);
  };

  const reconcileVaultItemsWithOps = <T extends { id: string }>(
    items: T[],
    kind: PendingVaultOp['kind'],
    ops: PendingVaultOp[]
  ): T[] => {
    const relevant = ops.filter((op) => op.kind === kind);
    if (relevant.length === 0) return items;
    const deletedIds = new Set<string>();
    const pendingUpserts = new Map<string, T>();
    for (const op of relevant) {
      const id = sanitizeDocId(op.id);
      if (op.op === 'delete') {
        deletedIds.add(id);
        pendingUpserts.delete(id);
      } else {
        deletedIds.delete(id);
        pendingUpserts.set(id, op.data as unknown as T);
      }
    }
    const mergedMap = new Map<string, T>();
    for (const item of items) {
      const id = sanitizeDocId(item.id);
      if (!deletedIds.has(id)) {
        mergedMap.set(id, item);
      }
    }
    for (const [id, entry] of pendingUpserts.entries()) {
      if (!deletedIds.has(id)) {
        mergedMap.set(id, entry);
      }
    }
    return Array.from(mergedMap.values());
  };

  useEffect(() => {
    let active = true;
    void Promise.all([loadCachedProfileMedia(), loadPendingMediaOps()]).then(
      ([cached, ops]) => {
        if (!active) return;
        const reconciled = reconcileWithPendingOps(cached, ops);
        setMediaCacheReady(true);
        if (reconciled.length === 0) return;
        setVault((prev) => ({
          ...prev,
          profileMedia: reconcileWithPendingOps(
            mergeProfileMediaEntries(prev.profileMedia ?? [], reconciled),
            ops
          ),
        }));
      }
    );
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeToSiteEntryConfig(
      (next) => {
        setSiteConfig(next);
      },
      () => {
        setFirestoreQuotaExceeded(true);
      }
    );
    const unsubQuota = subscribeToSharedQuotaStats();
    void flushPendingSiteEntryConfig();
    const syncSiteConfig = (force: boolean = false) => {
      if (document.visibilityState === 'hidden') {
        void flushSharedQuotaStats();
        return;
      }
      void flushPendingSiteEntryConfig().then(() => {
        void refreshSiteEntryConfigFromServer((fresh) => {
          setSiteConfig(fresh);
        }, { force });
      });
    };
    const handleEventSync = () => syncSiteConfig(false);
    const handlePageHide = () => {
      void flushSharedQuotaStats();
    };
    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        syncSiteConfig(false);
      }
    }, 25_000);
    window.addEventListener('online', handleEventSync);
    window.addEventListener('focus', handleEventSync);
    window.addEventListener('pageshow', handleEventSync);
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleEventSync);
    return () => {
      window.clearInterval(pollTimer);
      window.removeEventListener('online', handleEventSync);
      window.removeEventListener('focus', handleEventSync);
      window.removeEventListener('pageshow', handleEventSync);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleEventSync);
      unsubQuota();
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const initMainProfile = async () => {
      if (initialRecord.encrypted) return;
      sessionStorage.removeItem('prohori_logged_out');
      const seeded = await ensureMainProfileSeeded();
      if (!active) return;
      if (seeded) {
        setActiveProfile({ name: seeded.name, password: seeded.password });
        setVault((prev) => {
          const next: VaultData = {
            ...seeded.data,
            profileMedia: prev.profileMedia,
            accounts: prev.accounts.length > 0 ? prev.accounts : seeded.data.accounts,
            emails: (prev.emails?.length ?? 0) > 0 ? prev.emails : seeded.data.emails,
            notes: (prev.notes?.length ?? 0) > 0 ? prev.notes : seeded.data.notes,
            sheets: (prev.sheets?.length ?? 0) > 0 ? prev.sheets : seeded.data.sheets,
          };
          saveFastVaultSnapshot(next);
          return next;
        });
        void migrateLocalDataToFirestoreOnce(seeded.data);
      } else if (initialRecord.data) {
        void migrateLocalDataToFirestoreOnce(initialRecord.data);
      }
    };
    initMainProfile();
    return () => {
      active = false;
    };
  }, [initialRecord.encrypted]);

  useEffect(() => {
    if (!siteUnlocked || isLocked) return;

    let cancelled = false;
    let unsubscribe: (() => void) | null = null;

    const sharedCallbacks = {
      onAccounts: (accounts: AccountEntry[], meta?: { fromCache?: boolean }) => {
        const pending = loadPendingVaultOps();
        setVault((prev) => {
          if (meta?.fromCache && accounts.length === 0 && prev.accounts.length > 0) {
            return prev;
          }
          const reconciled = reconcileVaultItemsWithOps(dedupeById(accounts), 'account', pending);
          const next = { ...prev, accounts: reconciled, updatedAt: Date.now() };
          saveFastVaultSnapshot(next);
          return next;
        });
      },
      onEmails: (emails: EmailEntry[], meta?: { fromCache?: boolean }) => {
        const pending = loadPendingVaultOps();
        setVault((prev) => {
          if (meta?.fromCache && emails.length === 0 && (prev.emails?.length ?? 0) > 0) {
            return prev;
          }
          const reconciled = reconcileVaultItemsWithOps(dedupeById(emails), 'email', pending);
          const next = { ...prev, emails: reconciled, updatedAt: Date.now() };
          saveFastVaultSnapshot(next);
          return next;
        });
      },
      onNotes: (notes: NoteEntry[], meta?: { fromCache?: boolean }) => {
        const pending = loadPendingVaultOps();
        setVault((prev) => {
          if (meta?.fromCache && notes.length === 0 && (prev.notes?.length ?? 0) > 0) {
            return prev;
          }
          const reconciled = reconcileVaultItemsWithOps(dedupeById(notes), 'note', pending);
          const next = { ...prev, notes: reconciled, updatedAt: Date.now() };
          saveFastVaultSnapshot(next);
          return next;
        });
      },
      onSheets: (sheets: SheetEntry[], meta?: { fromCache?: boolean }) => {
        setVault((prev) => {
          if (meta?.fromCache && sheets.length === 0 && (prev.sheets?.length ?? 0) > 0) {
            return prev;
          }
          const next = { ...prev, sheets: dedupeById(sheets), updatedAt: Date.now() };
          saveFastVaultSnapshot(next);
          return next;
        });
      },
      onRecoveryCodes: (recoveryCodes: RecoveryCode[], meta?: { fromCache?: boolean }) => {
        setVault((prev) => {
          if (meta?.fromCache && recoveryCodes.length === 0 && prev.recoveryCodes.length > 0) {
            return prev;
          }
          const next = {
            ...prev,
            recoveryCodes: dedupeById(recoveryCodes),
            updatedAt: Date.now(),
          };
          saveFastVaultSnapshot(next);
          return next;
        });
      },
      onProfileMedia: (incomingMedia: ProfileMediaEntry[], options?: { fromCache?: boolean; isDelta?: boolean }) => {
        if (!options?.fromCache) {
          setFirestoreQuotaExceeded(false);
        }
        void loadPendingMediaOps().then((currentOps) => {
          if (cancelled) return;
          setVault((prev) => {
            const prevMedia = prev.profileMedia ?? [];
            if (options?.fromCache && incomingMedia.length === 0 && prevMedia.length > 0) {
              return prev;
            }
            const prevById = new Map(prevMedia.map((m) => [sanitizeDocId(m.id), m]));
            const hydratedIncoming = incomingMedia.map((item) => {
              const existing = prevById.get(sanitizeDocId(item.id));
              if (!existing) return item;
              return {
                ...item,
                dataUrl: item.dataUrl ?? existing.dataUrl,
                thumbnailDataUrl: item.thumbnailDataUrl ?? existing.thumbnailDataUrl,
              };
            });
            const baseList = options?.isDelta
              ? mergeProfileMediaEntries(hydratedIncoming, prevMedia)
              : mergeProfileMediaEntries(hydratedIncoming, []);
            const nextMedia = reconcileWithPendingOps(baseList, currentOps);

            if (!options?.fromCache) {
              const nextIds = new Set(nextMedia.map((m) => sanitizeDocId(m.id)));
              for (const oldItem of prevMedia) {
                const oldId = sanitizeDocId(oldItem.id);
                if (!nextIds.has(oldId)) {
                  void deleteCachedMediaBlob(oldId);
                }
              }
            }

            void saveCachedProfileMedia(nextMedia);
            return {
              ...prev,
              profileMedia: nextMedia,
              updatedAt: Date.now(),
            };
          });
        });
      },
      onQuotaExceeded: () => {
        setFirestoreQuotaExceeded(true);
      },
    };

    const startSync = async () => {
      const [cached, ops] = await Promise.all([loadCachedProfileMedia(), loadPendingMediaOps()]);
      if (cancelled) return;

      const reconciled = reconcileWithPendingOps(cached, ops);
      setMediaCacheReady(true);
      if (reconciled.length > 0) {
        setVault((prev) => ({
          ...prev,
          profileMedia: reconcileWithPendingOps(
            mergeProfileMediaEntries(prev.profileMedia ?? [], reconciled),
            ops
          ),
        }));
      }

      // Flush any locally queued uploads/edits/deletes & site config, then pull fresh state from server
      await Promise.allSettled([
        flushPendingSiteEntryConfig(),
        flushPendingVaultOps(),
        flushPendingMediaOps(),
      ]);
      if (cancelled) return;

      // Subscribe to full profileMedia collection (createdAt > 0) so posts, edits, and deletions sync live across App & Website
      unsubscribe = subscribeToSharedVault({
        profileMediaSinceCreatedAt: 0,
        ...sharedCallbacks,
      });
    };

    let activeDateKey = getFirebaseQuotaDateKey();
    let lastBackgroundedAt = 0;
    const handleResumeSync = (event?: Event) => {
      if (document.visibilityState === 'hidden') {
        lastBackgroundedAt = Date.now();
        return;
      }
      const wasLongBackground =
        lastBackgroundedAt > 0 && Date.now() - lastBackgroundedAt >= 45_000;
      if (event?.type === 'visibilitychange') {
        lastBackgroundedAt = 0;
      }
      const shouldPullCollections =
        event?.type === 'online' || event?.type === 'pageshow' || wasLongBackground;

      void Promise.allSettled([
        flushPendingSiteEntryConfig(),
        flushPendingVaultOps(),
        flushPendingMediaOps(),
      ]).then(async () => {
        if (cancelled) return;
        const remainingMedia = await loadPendingMediaOps();
        if (
          !hasPendingSiteConfigSync() &&
          loadPendingVaultOps().length === 0 &&
          remainingMedia.length === 0 &&
          !isFirestoreWriteBlocked()
        ) {
          setFirestoreQuotaExceeded(false);
        }
        void refreshSiteEntryConfigFromServer((fresh) => setSiteConfig(fresh));
        if (shouldPullCollections) {
          void refreshSharedVaultFromServer(sharedCallbacks);
        }
      });
    };

    const runOutboxAndRolloverCheck = async () => {
      if (cancelled) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      const currentDateKey = getFirebaseQuotaDateKey();
      if (currentDateKey !== activeDateKey) {
        activeDateKey = currentDateKey;
        clearFirestoreQuotaCooldown();
        clearFirestoreWriteBlocked();
        setFirestoreQuotaExceeded(false);
        await Promise.allSettled([
          flushPendingSiteEntryConfig(),
          flushPendingVaultOps(),
          flushPendingMediaOps(),
        ]);
        if (cancelled) return;
        void refreshSiteEntryConfigFromServer((fresh) => setSiteConfig(fresh), { force: true });
        void refreshSharedVaultFromServer(sharedCallbacks, { force: true });
        return;
      }

      if (isFirestoreWriteBlocked()) return;

      const pendingMedia = await loadPendingMediaOps();
      const hasWork =
        hasPendingSiteConfigSync() || loadPendingVaultOps().length > 0 || pendingMedia.length > 0;
      if (!hasWork) return;

      await Promise.allSettled([
        flushPendingSiteEntryConfig(),
        flushPendingVaultOps(),
        flushPendingMediaOps(),
      ]);
      if (cancelled) return;
      const afterMedia = await loadPendingMediaOps();
      if (
        !hasPendingSiteConfigSync() &&
        loadPendingVaultOps().length === 0 &&
        afterMedia.length === 0 &&
        !isFirestoreWriteBlocked()
      ) {
        setFirestoreQuotaExceeded(false);
      }
    };

    const outboxTimer = window.setInterval(() => {
      void runOutboxAndRolloverCheck();
    }, 20_000);

    window.addEventListener('online', handleResumeSync);
    window.addEventListener('focus', handleResumeSync);
    window.addEventListener('pageshow', handleResumeSync);
    document.addEventListener('visibilitychange', handleResumeSync);

    void startSync();

    return () => {
      cancelled = true;
      window.clearInterval(outboxTimer);
      window.removeEventListener('online', handleResumeSync);
      window.removeEventListener('focus', handleResumeSync);
      window.removeEventListener('pageshow', handleResumeSync);
      document.removeEventListener('visibilitychange', handleResumeSync);
      unsubscribe?.();
    };
  }, [siteUnlocked, isLocked]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
        setSadiyaModalOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.lang = lang;
    saveThemePreference(theme);
  }, [theme, lang]);

  useEffect(() => {
    const canonicalUrl = `${window.location.origin}${window.location.pathname}`;
    let canonicalLink = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonicalLink) {
      canonicalLink = document.createElement('link');
      canonicalLink.rel = 'canonical';
      document.head.appendChild(canonicalLink);
    }
    canonicalLink.href = canonicalUrl;

    let ogUrlMeta = document.querySelector<HTMLMetaElement>('meta[property="og:url"]');
    if (!ogUrlMeta) {
      ogUrlMeta = document.createElement('meta');
      ogUrlMeta.setAttribute('property', 'og:url');
      document.head.appendChild(ogUrlMeta);
    }
    ogUrlMeta.content = canonicalUrl;
  }, []);

  useEffect(() => {
    let active = true;

    const checkIncomingShare = async () => {
      const fromSharedQuery = window.location.search.includes('shared=1');
      if (fromSharedQuery) {
        sessionStorage.setItem('kiron_share_landing', '1');
        const cleanUrl = `${window.location.pathname}${window.location.hash}`;
        window.history.replaceState(null, '', cleanUrl);
      }

      const payload = await peekPendingShareTarget();
      if (!active) return;

      if (payload) {
        setPendingSharedMedia((prev) => {
          if (
            prev &&
            prev.createdAt === payload.createdAt &&
            prev.files.length === payload.files.length
          ) {
            return prev;
          }
          return {
            ...payload,
            nonce: payload.createdAt || Date.now(),
          };
        });
      } else if (fromSharedQuery || sessionStorage.getItem('kiron_share_landing') === '1') {
        setPendingSharedMedia((prev) =>
          prev ?? {
            files: [],
            title: '',
            text: '',
            shareTriggered: true,
            createdAt: Date.now(),
            nonce: Date.now(),
          }
        );
      }
    };

    void checkIncomingShare();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkIncomingShare();
      }
    };

    const handleWindowFocus = () => {
      void checkIncomingShare();
    };

    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string } | undefined;
      if (data?.type === 'KIRON_SHARE_RECEIVED') {
        void checkIncomingShare();
      }
    };

    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    return () => {
      active = false;
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, []);

  useEffect(() => {
    if (siteUnlocked && !isLocked && pendingSharedMedia) {
      setActiveTab('security');
    }
  }, [siteUnlocked, isLocked, pendingSharedMedia]);

  const handleClearIncomingSharedMedia = () => {
    sessionStorage.removeItem('kiron_share_landing');
    setPendingSharedMedia(null);
    void clearPendingShareTarget();
  };

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3400);
  };

  const showDeferredSyncToast = (err: unknown) => {
    if (isQuotaExceededError(err)) {
      setFirestoreQuotaExceeded(true);
      showToast(
        lang === 'bn'
          ? 'আজকের ফ্রি ক্লাউড রাইট কোটা শেষ — এই ডিভাইসে সেভ আছে, কোটা রিসেট হলে সবার কাছে সিঙ্ক হবে।'
          : 'Daily cloud write quota reached — saved locally and will sync when quota resets.'
      );
      return;
    }
    showToast(
      lang === 'bn'
        ? 'নেটওয়ার্ক ধীর বা অফলাইন — এই ডিভাইসে সেভ আছে, নেট পেলেই সবার কাছে সিঙ্ক হবে।'
        : 'Network slow or offline — saved locally and will sync live once connected.'
    );
  };

  const toggleLang = () => {
    const next: Language = lang === 'bn' ? 'en' : 'bn';
    setLang(next);
    saveLanguagePreference(next);
  };

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const persistVault = async (nextVault: VaultData, pass: string | null = activePassphrase) => {
    setVault(nextVault);
    saveFastVaultSnapshot(nextVault);
    const { profileMedia: _omittedMedia, ...localVaultPayload } = nextVault;
    void _omittedMedia;
    if (activeProfile) {
      await savePasswordProfileVault(activeProfile.name, activeProfile.password, localVaultPayload);
    } else {
      await saveVaultData(localVaultPayload, pass);
    }
  };

  const handleUnlock = async (passphrase: string): Promise<boolean> => {
    try {
      const decrypted = await unlockVaultWithPassphrase(passphrase);
      setVault(decrypted);
      setActivePassphrase(passphrase);
      setIsLocked(false);
      return true;
    } catch {
      return false;
    }
  };

  const handleLockNow = () => {
    if (!isEncrypted) return;
    setActivePassphrase(null);
    setVault(createInitialVault());
    setIsLocked(true);
  };

  const handleResetVault = () => {
    const fresh = resetEntireVault();
    setVault(fresh);
    setActivePassphrase(null);
    setIsEncrypted(false);
    setIsLocked(false);
    setActiveTab('vault');
  };

  const handleSaveAccount = async (
    data: Omit<AccountEntry, 'id' | 'createdAt'>,
    existingId?: string
  ) => {
    const current = vaultRef.current;
    let savedEntry: AccountEntry;
    let nextAccounts: AccountEntry[];

    if (existingId) {
      const existing = current.accounts.find((a) => a.id === existingId);
      savedEntry = {
        ...data,
        id: existingId,
        createdAt: existing?.createdAt ?? Date.now(),
      };
      nextAccounts = current.accounts.map((acc) =>
        acc.id === existingId ? savedEntry : acc
      );
    } else {
      const rawId = crypto.randomUUID ? crypto.randomUUID() : `acc-${Date.now()}`;
      savedEntry = {
        ...data,
        id: sanitizeDocId(rawId),
        createdAt: Date.now(),
      };
      nextAccounts = dedupeById([savedEntry, ...current.accounts]);
    }

    await persistVault({ ...current, accounts: nextAccounts });
    enqueuePendingVaultOp({
      kind: 'account',
      op: 'upsert',
      id: savedEntry.id,
      data: savedEntry,
      updatedAt: Date.now(),
    });
    setEditingAccount(null);
    setActiveTab('vault');
    try {
      await upsertAccountDoc(savedEntry);
      removePendingVaultOp('account', savedEntry.id);
      setFirestoreQuotaExceeded(false);
      showToast(t.accountSavedToast);
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        showDeferredSyncToast(err);
      } else {
        console.error(err);
        showToast(t.accountSavedToast);
      }
    }
  };

  const handleDeleteAccount = async (id: string) => {
    const current = vaultRef.current;
    const nextAccounts = current.accounts.filter((a) => a.id !== id);
    await persistVault({ ...current, accounts: nextAccounts });
    enqueuePendingVaultOp({
      kind: 'account',
      op: 'delete',
      id,
      updatedAt: Date.now(),
    });
    try {
      await deleteAccountDoc(id);
      removePendingVaultOp('account', id);
      setFirestoreQuotaExceeded(false);
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        showDeferredSyncToast(err);
      } else {
        console.error(err);
      }
    }
  };

  const handleIncrementHotp = async (id: string) => {
    const current = vaultRef.current;
    const target = current.accounts.find((a) => a.id === id);
    if (!target) return;
    const updatedAcc: AccountEntry = { ...target, counter: target.counter + 1 };
    const nextAccounts = current.accounts.map((a) => (a.id === id ? updatedAcc : a));
    await persistVault({ ...current, accounts: nextAccounts });
    enqueuePendingVaultOp({
      kind: 'account',
      op: 'upsert',
      id: updatedAcc.id,
      data: updatedAcc,
      updatedAt: Date.now(),
    });
    try {
      await upsertAccountDoc(updatedAcc);
      removePendingVaultOp('account', updatedAcc.id);
    } catch (err) {
      if (isQuotaExceededError(err)) {
        setFirestoreQuotaExceeded(true);
      } else if (!isCloudSyncDeferredError(err)) {
        console.error(err);
      }
    }
  };

  const handleCreateNote = async (
    data: Omit<NoteEntry, 'id' | 'createdAt' | 'updatedAt'>
  ) => {
    const current = vaultRef.current;
    const now = Date.now();
    const rawId = crypto.randomUUID ? crypto.randomUUID() : `note-${now}`;
    const newNote: NoteEntry = {
      ...data,
      id: sanitizeDocId(rawId),
      createdAt: now,
      updatedAt: now,
    };
    const currentNotes = current.notes ?? [];
    await persistVault({ ...current, notes: dedupeById([newNote, ...currentNotes]) });
    enqueuePendingVaultOp({
      kind: 'note',
      op: 'upsert',
      id: newNote.id,
      data: newNote,
      updatedAt: now,
    });
    try {
      await upsertNoteDoc(newNote);
      removePendingVaultOp('note', newNote.id);
      setFirestoreQuotaExceeded(false);
      showToast(t.noteSavedToast);
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        showDeferredSyncToast(err);
      } else {
        console.error(err);
        showToast(t.noteSavedToast);
      }
    }
  };

  const handleUpdateNote = async (
    id: string,
    patch: Partial<Omit<NoteEntry, 'id' | 'createdAt'>>
  ) => {
    const current = vaultRef.current;
    const currentNotes = current.notes ?? [];
    const target = currentNotes.find((n) => n.id === id);
    if (!target) return;
    const now = Date.now();
    const updatedNote: NoteEntry = {
      ...target,
      ...patch,
      updatedAt: now,
    };
    const nextNotes = currentNotes.map((n) => (n.id === id ? updatedNote : n));
    await persistVault({ ...current, notes: nextNotes });
    enqueuePendingVaultOp({
      kind: 'note',
      op: 'upsert',
      id: updatedNote.id,
      data: updatedNote,
      updatedAt: now,
    });
    try {
      await upsertNoteDoc(updatedNote);
      removePendingVaultOp('note', updatedNote.id);
      setFirestoreQuotaExceeded(false);
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        showDeferredSyncToast(err);
      } else {
        console.error(err);
      }
    }
  };

  const handleDeleteNote = async (id: string) => {
    const current = vaultRef.current;
    const currentNotes = current.notes ?? [];
    const nextNotes = currentNotes.filter((n) => n.id !== id);
    await persistVault({ ...current, notes: nextNotes });
    enqueuePendingVaultOp({
      kind: 'note',
      op: 'delete',
      id,
      updatedAt: Date.now(),
    });
    try {
      await deleteNoteDoc(id);
      removePendingVaultOp('note', id);
      setFirestoreQuotaExceeded(false);
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        showDeferredSyncToast(err);
      } else {
        console.error(err);
      }
    }
  };

  const handleCreateEmail = async (
    data: Omit<EmailEntry, 'id' | 'createdAt' | 'updatedAt'>
  ) => {
    const current = vaultRef.current;
    const now = Date.now();
    const rawId = crypto.randomUUID ? crypto.randomUUID() : `email-${now}`;
    const newEntry: EmailEntry = {
      ...data,
      id: sanitizeDocId(rawId),
      createdAt: now,
      updatedAt: now,
    };
    const currentEmails = current.emails ?? [];
    await persistVault({ ...current, emails: dedupeById([newEntry, ...currentEmails]) });
    enqueuePendingVaultOp({
      kind: 'email',
      op: 'upsert',
      id: newEntry.id,
      data: newEntry,
      updatedAt: now,
    });
    try {
      await upsertEmailDoc(newEntry);
      removePendingVaultOp('email', newEntry.id);
      setFirestoreQuotaExceeded(false);
      showToast(t.emailSavedToast);
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        showDeferredSyncToast(err);
      } else {
        console.error(err);
        showToast(t.emailSavedToast);
      }
    }
  };

  const handleUpdateEmail = async (
    id: string,
    patch: Partial<Omit<EmailEntry, 'id' | 'createdAt'>>
  ) => {
    const current = vaultRef.current;
    const currentEmails = current.emails ?? [];
    const target = currentEmails.find((item) => item.id === id);
    if (!target) return;
    const now = Date.now();
    const updatedEmail: EmailEntry = {
      ...target,
      ...patch,
      updatedAt: now,
    };
    const nextEmails = currentEmails.map((item) => (item.id === id ? updatedEmail : item));
    await persistVault({ ...current, emails: nextEmails });
    enqueuePendingVaultOp({
      kind: 'email',
      op: 'upsert',
      id: updatedEmail.id,
      data: updatedEmail,
      updatedAt: now,
    });
    try {
      await upsertEmailDoc(updatedEmail);
      removePendingVaultOp('email', updatedEmail.id);
      setFirestoreQuotaExceeded(false);
      showToast(t.emailSavedToast);
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        showDeferredSyncToast(err);
      } else {
        console.error(err);
        showToast(t.emailSavedToast);
      }
    }
  };

  const handleDeleteEmail = async (id: string) => {
    const current = vaultRef.current;
    const currentEmails = current.emails ?? [];
    const nextEmails = currentEmails.filter((item) => item.id !== id);
    await persistVault({ ...current, emails: nextEmails });
    enqueuePendingVaultOp({
      kind: 'email',
      op: 'delete',
      id,
      updatedAt: Date.now(),
    });
    try {
      await deleteEmailDoc(id);
      removePendingVaultOp('email', id);
      setFirestoreQuotaExceeded(false);
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        showDeferredSyncToast(err);
      } else {
        console.error(err);
      }
    }
  };

  const handleAddProfileMedia = async (
    entry: ProfileMediaEntry,
    onProgress?: (pct: number) => void,
    sourceFile?: File
  ) => {
    const docId = sanitizeDocId(entry.id);
    const rawData = entry.dataUrl ?? '';
    onProgress?.(35);
    if (sourceFile) {
      await saveCachedMediaBlob(docId, sourceFile);
    } else if (rawData) {
      const blobForCache = dataUrlToBlob(rawData, entry.mimeType || 'application/octet-stream');
      await saveCachedMediaBlob(docId, blobForCache);
    }
    onProgress?.(46);

    const isLargeBlob = rawData.length > 680000;
    const localEntry: ProfileMediaEntry = {
      ...entry,
      id: docId,
      chunkCount: isLargeBlob ? Math.max(1, entry.chunkCount || 1) : 0,
      dataUrl: isLargeBlob ? undefined : rawData || undefined,
    };

    setVault((prev) => {
      const nextMedia = dedupeById([localEntry, ...(prev.profileMedia ?? [])]);
      void saveCachedProfileMedia(nextMedia);
      return {
        ...prev,
        profileMedia: nextMedia,
        updatedAt: Date.now(),
      };
    });

    await enqueuePendingMediaOp({
      type: 'upsert',
      id: docId,
      entry: localEntry,
      needsFileUpload: true,
      updatedAt: Date.now(),
    });
    onProgress?.(52);

    try {
      const saved = await saveProfileMediaDoc({ ...entry, id: docId }, onProgress, {
        skipBlobCache: Boolean(sourceFile || rawData),
      });
      await removePendingMediaOp(docId);
      setFirestoreQuotaExceeded(false);
      setVault((prev) => {
        const nextMedia = (prev.profileMedia ?? []).map((item) =>
          item.id === docId ? saved : item
        );
        void saveCachedProfileMedia(nextMedia);
        return {
          ...prev,
          profileMedia: nextMedia,
          updatedAt: Date.now(),
        };
      });
      onProgress?.(100);
      showToast(t.mediaSavedToast);
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        onProgress?.(78);
        await new Promise((r) => window.setTimeout(r, 150));
        onProgress?.(100);
        showDeferredSyncToast(err);
      } else {
        throw err;
      }
    }
  };

  const handleUpdateProfileMedia = async (
    entry: ProfileMediaEntry,
    options?: { newFilePicked?: boolean; sourceFile?: File; onProgress?: (pct: number) => void }
  ) => {
    const docId = sanitizeDocId(entry.id);
    const rawData = entry.dataUrl ?? '';
    if (options?.newFilePicked) {
      options.onProgress?.(35);
      if (options.sourceFile) {
        await saveCachedMediaBlob(docId, options.sourceFile);
      } else if (rawData) {
        const blobForCache = dataUrlToBlob(rawData, entry.mimeType || 'application/octet-stream');
        await saveCachedMediaBlob(docId, blobForCache);
      }
      options.onProgress?.(46);
    }

    const localEntry: ProfileMediaEntry = {
      ...entry,
      id: docId,
      updatedAt: Date.now(),
    };

    setVault((prev) => {
      const nextMedia = (prev.profileMedia ?? []).map((item) =>
        item.id === docId ? localEntry : item
      );
      void saveCachedProfileMedia(nextMedia);
      return {
        ...prev,
        profileMedia: nextMedia,
        updatedAt: Date.now(),
      };
    });

    await enqueuePendingMediaOp({
      type: 'upsert',
      id: docId,
      entry: localEntry,
      needsFileUpload: Boolean(options?.newFilePicked),
      updatedAt: Date.now(),
    });
    if (options?.newFilePicked) {
      options.onProgress?.(52);
    }

    try {
      const saved = await updateProfileMediaDoc(entry, {
        newFilePicked: options?.newFilePicked,
        onProgress: options?.onProgress,
        skipBlobCache: Boolean(options?.sourceFile || (options?.newFilePicked && rawData)),
      });
      await removePendingMediaOp(docId);
      setFirestoreQuotaExceeded(false);
      setVault((prev) => {
        const nextMedia = (prev.profileMedia ?? []).map((item) =>
          item.id === saved.id ? saved : item
        );
        void saveCachedProfileMedia(nextMedia);
        return {
          ...prev,
          profileMedia: nextMedia,
          updatedAt: Date.now(),
        };
      });
      if (options?.newFilePicked) {
        options.onProgress?.(100);
      }
      showToast(t.mediaSavedToast);
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        if (options?.newFilePicked) {
          options.onProgress?.(78);
          await new Promise((r) => window.setTimeout(r, 150));
          options.onProgress?.(100);
        } else {
          options?.onProgress?.(100);
        }
        showDeferredSyncToast(err);
      } else {
        throw err;
      }
    }
  };

  const handleDeleteProfileMedia = async (id: string) => {
    const docId = sanitizeDocId(id);
    setVault((prev) => {
      const nextMedia = (prev.profileMedia ?? []).filter((item) => item.id !== id && item.id !== docId);
      void saveCachedProfileMedia(nextMedia);
      return {
        ...prev,
        profileMedia: nextMedia,
        updatedAt: Date.now(),
      };
    });
    await enqueuePendingMediaOp({
      type: 'delete',
      id: docId,
      updatedAt: Date.now(),
    });
    try {
      await deleteProfileMediaDoc(docId);
      await removePendingMediaOp(docId);
      setFirestoreQuotaExceeded(false);
    } catch (err) {
      if (isCloudSyncDeferredError(err)) {
        showDeferredSyncToast(err);
      } else {
        console.error(err);
      }
    }
  };

  const handleSiteUnlock = async (password: string): Promise<boolean> => {
    const valid = await verifySiteEntryPassword(password, siteConfig.entryPasswordHash);
    if (valid) {
      sessionStorage.setItem('kiron_site_unlocked_v2', '1');
      setSiteUnlocked(true);
      return true;
    }
    return false;
  };

  const handleSaveSiteConfig = async (next: SiteEntryConfig): Promise<boolean> => {
    setSiteConfig(next);
    try {
      const saved = await saveSiteEntryConfig(next);
      setFirestoreQuotaExceeded(false);
      setSiteConfig(saved);
      return true;
    } catch (err) {
      if (isQuotaExceededError(err)) {
        setFirestoreQuotaExceeded(true);
        return false;
      }
      if (isCloudSyncDeferredError(err)) {
        return false;
      }
      throw err;
    }
  };

  const handleSaveSiteNoticeOnly = async (
    nextNotice: string
  ): Promise<'synced' | 'quota' | 'offline'> => {
    const optimistic: SiteEntryConfig = {
      ...siteConfig,
      noticeBoard: nextNotice.trim(),
      updatedAt: Date.now(),
    };
    setSiteConfig(optimistic);
    try {
      const saved = await saveSiteNoticeOnly(siteConfig, nextNotice);
      setFirestoreQuotaExceeded(false);
      setSiteConfig(saved);
      return 'synced';
    } catch (err) {
      if (isQuotaExceededError(err)) {
        setFirestoreQuotaExceeded(true);
        return 'quota';
      }
      if (isCloudSyncDeferredError(err)) {
        return 'offline';
      }
      throw err;
    }
  };

  if (!siteUnlocked) {
    return (
      <LockScreen
        t={t}
        lang={lang}
        theme={theme}
        isSiteGate
        siteConfig={siteConfig}
        onToggleLang={toggleLang}
        onToggleTheme={toggleTheme}
        onUnlock={handleSiteUnlock}
      />
    );
  }

  if (isLocked) {
    return (
      <LockScreen
        t={t}
        lang={lang}
        theme={theme}
        onToggleLang={toggleLang}
        onToggleTheme={toggleTheme}
        onUnlock={handleUnlock}
        onResetVault={handleResetVault}
      />
    );
  }

  const navItems: Array<{ id: ActiveTab; label: string; icon: typeof ShieldCheck }> = [
    { id: 'vault', label: t.navVault, icon: ShieldCheck },
    { id: 'email', label: t.navEmail, icon: Mail },
    { id: 'verify', label: t.navVerify, icon: StickyNote },
    { id: 'security', label: t.navSecurity, icon: UserCheck },
  ];

  const dropdownItems: Array<{
    key: string;
    id: ActiveTab;
    label: string;
    icon: typeof ShieldCheck;
    isAddEmail?: boolean;
    isAddNote?: boolean;
    isAddMedia?: boolean;
  }> = [
    { key: 'add', id: 'add', label: t.navAdd, icon: Plus },
    { key: 'add-email', id: 'email', label: t.menuAddEmail, icon: MailPlus, isAddEmail: true },
    { key: 'add-note', id: 'verify', label: t.menuAddNote, icon: FilePlus, isAddNote: true },
    { key: 'add-media', id: 'security', label: t.menuAddMedia, icon: ImagePlus, isAddMedia: true },
    { key: 'site-settings', id: 'site-settings', label: t.menuSiteSettings, icon: SlidersHorizontal },
  ];

  return (
    <div className="min-h-screen flex relative bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors">
      {/* Full-Height Left Vertical Drawer (triggered by Hamburger Menu ☰) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />

          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Navigation Menu"
            className="relative z-10 w-72 max-w-[82vw] h-full flex flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xl"
          >
            {/* Drawer Header */}
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
              <div className="flex items-center gap-3">
                <img
                  src={APP_LOGO_URL}
                  alt="KIRON - XP"
                  className="w-8 h-8 rounded-lg object-cover shrink-0"
                />
                <span className="text-base font-bold tracking-tight whitespace-nowrap text-slate-900 dark:text-white">
                  KIRON - XP
                </span>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label={t.close}
                className="p-2 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Vertical Navigation Stack */}
            <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-1.5" aria-label="Primary Navigation">
              {dropdownItems.map((item) => {
                const Icon = item.icon;
                const active =
                  !item.isAddEmail && !item.isAddNote && !item.isAddMedia && activeTab === item.id;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      if (item.id !== 'add') setEditingAccount(null);
                      setActiveTab(item.id);
                      if (item.isAddEmail) {
                        setEmailAddNonce((n) => n + 1);
                      } else {
                        setEmailAddNonce(0);
                      }
                      if (item.isAddNote) {
                        setNoteAddNonce((n) => n + 1);
                      } else {
                        setNoteAddNonce(0);
                      }
                      if (item.isAddMedia) {
                        setMediaAddNonce((n) => n + 1);
                      } else {
                        setMediaAddNonce(0);
                      }
                      setDrawerOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          active ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-slate-500'
                        }`}
                      />
                      <span>{item.label}</span>
                    </span>
                    {active && (
                      <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Drawer Footer: Status, Lock, Language & Theme Switches */}
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 shrink-0">
              <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between gap-2 px-1">
                <span className="flex items-center gap-2 min-w-0">
                  <Lock className={`w-3.5 h-3.5 shrink-0 ${isEncrypted ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`} />
                  <span className="truncate font-medium">
                    {isEncrypted ? t.vaultEncryptedStatus : t.vaultUnencryptedStatus}
                  </span>
                </span>
                {isEncrypted && (
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerOpen(false);
                      handleLockNow();
                    }}
                    className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline shrink-0"
                  >
                    {t.lockVault}
                  </button>
                )}
              </div>

              <PWAInstallButton lang={lang} variant="drawer" />

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={toggleLang}
                  className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>{lang === 'bn' ? 'English' : 'বাংলা'}</span>
                </button>

                <button
                  type="button"
                  onClick={toggleTheme}
                  className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
                >
                  {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                  <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
                </button>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="relative z-10 flex-1 flex flex-col min-w-0 pb-16 md:pb-0">
        {/* Top Bar */}
        <header className="h-14 sm:h-16 px-4 sm:px-8 flex items-center gap-3 sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm transition-colors">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-expanded={drawerOpen}
            aria-label="Menu"
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors shrink-0"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={APP_LOGO_URL}
              alt="KIRON - XP"
              className="w-8 h-8 rounded-xl object-cover object-center shrink-0 shadow-sm"
            />
            <span className="text-base font-bold tracking-tight whitespace-nowrap text-slate-900 dark:text-slate-100">
              KIRON - XP
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-1.5 mx-auto" aria-label="Desktop Navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id !== 'add') setEditingAccount(null);
                    setEmailAddNonce(0);
                    setNoteAddNonce(0);
                    setMediaAddNonce(0);
                    setActiveTab(item.id);
                  }}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="ml-auto md:ml-0 mr-3 sm:mr-5 flex items-center gap-3 shrink-0">
            <PWAInstallButton lang={lang} variant="header" />
            <button
              type="button"
              onClick={() => setSadiyaModalOpen(true)}
              className="text-base font-bold tracking-tight whitespace-nowrap text-slate-900 dark:text-slate-100 hover:opacity-80 transition-opacity shrink-0"
            >
              SADIYA
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-8 max-w-6xl w-full mx-auto">
          {activeTab === 'vault' && (
            <VaultView
              t={t}
              accounts={vault.accounts}
              onNavigateAdd={() => {
                setEditingAccount(null);
                setActiveTab('add');
              }}
              onEditAccount={(acc) => {
                setEditingAccount(acc);
                setActiveTab('add');
              }}
              onDeleteAccount={handleDeleteAccount}
              onIncrementHotp={handleIncrementHotp}
            />
          )}

          {activeTab === 'add' && (
            <AddAccountView
              t={t}
              editingAccount={editingAccount}
              onSaveAccount={handleSaveAccount}
              onCancelEdit={() => {
                setEditingAccount(null);
                setActiveTab('vault');
              }}
            />
          )}

          {activeTab === 'email' && (
            <EmailVaultView
              t={t}
              emails={vault.emails ?? []}
              openAddNonce={emailAddNonce}
              onCreateEmail={handleCreateEmail}
              onUpdateEmail={handleUpdateEmail}
              onDeleteEmail={handleDeleteEmail}
            />
          )}

          {activeTab === 'verify' && (
            <NotesDiaryView
              t={t}
              notes={vault.notes ?? []}
              openAddNonce={noteAddNonce}
              onCreateNote={handleCreateNote}
              onUpdateNote={handleUpdateNote}
              onDeleteNote={handleDeleteNote}
            />
          )}

          {activeTab === 'security' && (
            <SecurityBackupView
              t={t}
              profileMedia={vault.profileMedia ?? []}
              mediaHydrated={mediaCacheReady}
              openAddNonce={mediaAddNonce}
              quotaExceeded={firestoreQuotaExceeded}
              sexPasswordHash={siteConfig.sexPasswordHash}
              incomingSharedMedia={pendingSharedMedia}
              onClearIncomingSharedMedia={handleClearIncomingSharedMedia}
              onAddProfileMedia={handleAddProfileMedia}
              onUpdateProfileMedia={handleUpdateProfileMedia}
              onDeleteProfileMedia={handleDeleteProfileMedia}
            />
          )}

          {activeTab === 'site-settings' && (
            <SiteSettingsView
              lang={lang}
              config={siteConfig}
              onSaveConfig={handleSaveSiteConfig}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-14 grid grid-cols-4 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm transition-colors"
        aria-label="Mobile Navigation"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (item.id !== 'add') setEditingAccount(null);
                setEmailAddNonce(0);
                setNoteAddNonce(0);
                setMediaAddNonce(0);
                setActiveTab(item.id);
              }}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors ${
                active
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="truncate max-w-[76px]">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* SADIYA Quick Panel Modal (Top-Right Header) */}
      {sadiyaModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-[2px]"
          onClick={() => setSadiyaModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="SADIYA"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-100 flex items-center justify-center">
                  <Megaphone className="w-4 h-4" />
                </span>
                <div>
                  <h2 className="text-sm font-bold tracking-tight text-slate-900 dark:text-white">
                    SADIYA
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'bn'
                      ? 'হোম পেজের জন্য নোটস বোর্ড লিখুন বা মুছুন'
                      : 'Write or delete the Home Notice Board'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSadiyaModalOpen(false)}
                aria-label={t.close}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5">
              {/* Home Notice Board Control */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                    <Megaphone className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0" />
                    <span>
                      {lang === 'bn' ? 'হোম পেজ নোটস বোর্ড' : 'Home Notice Board'}
                    </span>
                  </label>
                  <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums">
                    {sadiyaNoticeDraft.length}/600
                  </span>
                </div>
                <textarea
                  rows={4}
                  maxLength={600}
                  value={sadiyaNoticeDraft}
                  onChange={(e) => setSadiyaNoticeDraft(e.target.value)}
                  placeholder={
                    lang === 'bn'
                      ? 'এখানে লাইন বাই লাইন নোটিস লিখুন... আপনি না মুছা পর্যন্ত স্থায়ী থাকবে।'
                      : 'Write a notice line by line here... stays permanently until deleted.'
                  }
                  className="w-full px-3 py-2 text-[15px] leading-relaxed text-left whitespace-pre-wrap rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
                />
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  {(sadiyaNoticeDraft.trim().length > 0 || (siteConfig.noticeBoard?.trim().length ?? 0) > 0) ? (
                    <button
                      type="button"
                      disabled={savingSadiyaNotice}
                      onClick={async () => {
                        setSavingSadiyaNotice(true);
                        setSadiyaNoticeDraft('');
                        try {
                          const status = await handleSaveSiteNoticeOnly('');
                          showToast(
                            status === 'synced'
                              ? lang === 'bn'
                                ? 'নোটিস লাইভ থেকে মুছে ফেলা হয়েছে।'
                                : 'Notice deleted live for all users.'
                              : status === 'quota'
                              ? lang === 'bn'
                                ? 'আজকের ফ্রি ক্লাউড রাইট কোটা শেষ — ডিভাইসে সেভ আছে, কোটা ফিরলেই সবার থেকে মুছে যাবে।'
                                : 'Daily cloud write quota reached — saved locally and will delete live once quota resets.'
                              : lang === 'bn'
                              ? 'নেটওয়ার্ক ধীর বা অফলাইন — নেট পেলেই সবার থেকে মুছে যাবে।'
                              : 'Offline/slow network — queued to delete live once online.'
                          );
                        } catch {
                          showToast(
                            lang === 'bn'
                              ? 'নোটিস মুছতে সমস্যা হয়েছে।'
                              : 'Failed to delete notice.'
                          );
                        } finally {
                          setSavingSadiyaNotice(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 dark:border-red-800/80 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-900/60 text-xs font-semibold text-red-600 dark:text-red-300 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{lang === 'bn' ? 'নোটিস মুছুন' : 'Delete Notice'}</span>
                    </button>
                  ) : (
                    <span />
                  )}

                  <button
                    type="button"
                    disabled={savingSadiyaNotice}
                    onClick={async () => {
                      setSavingSadiyaNotice(true);
                      try {
                        const status = await handleSaveSiteNoticeOnly(sadiyaNoticeDraft);
                        showToast(
                          status === 'synced'
                            ? lang === 'bn'
                              ? 'নোটিস লাইভে সেভ হয়েছে — সবাই এখন দেখতে পাবে।'
                              : 'Notice saved live for all users.'
                            : status === 'quota'
                            ? lang === 'bn'
                              ? 'আজকের ফ্রি ক্লাউড রাইট কোটা শেষ — ডিভাইসে সেভ আছে, কোটা ফিরলেই সবার কাছে যাবে।'
                              : 'Daily cloud write quota reached — saved locally and will sync live once quota resets.'
                            : lang === 'bn'
                            ? 'নেটওয়ার্ক ধীর বা অফলাইন — এই ডিভাইসে সেভ আছে, নেট পেলেই সবার কাছে যাবে।'
                            : 'Offline/slow network — saved locally and will sync live once online.'
                        );
                        setSadiyaModalOpen(false);
                      } catch {
                        showToast(
                          lang === 'bn'
                            ? 'নোটিস সেভ করতে সমস্যা হয়েছে।'
                            : 'Failed to save notice.'
                        );
                      } finally {
                        setSavingSadiyaNotice(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{lang === 'bn' ? 'নোটিস সেভ করুন' : 'Save Notice'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Non-intrusive Toast Notification */}
      {toast && (
        <div className="fixed bottom-18 md:bottom-6 right-6 z-50 flex items-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium shadow-md">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 dark:text-emerald-600 shrink-0" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
