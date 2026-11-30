import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  FilePlus,
  Globe,
  ImagePlus,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  MailPlus,
  Menu,
  Moon,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  StickyNote,
  Sun,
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
  dataUrlToBlob,
  deleteAccountDoc,
  deleteEmailDoc,
  deleteNoteDoc,
  deleteProfileMediaDoc,
  flushPendingMediaOps,
  isQuotaExceededError,
  loadCachedSiteEntryConfig,
  migrateLocalDataToFirestoreOnce,
  sanitizeDocId,
  saveProfileMediaDoc,
  saveSiteEntryConfig,
  subscribeToSharedVault,
  subscribeToSiteEntryConfig,
  updateProfileMediaDoc,
  upsertAccountDoc,
  upsertEmailDoc,
  upsertNoteDoc,
} from './lib/firestoreVault';
import {
  FirestoreDailyQuotaStatus,
  getFirestoreDailyQuotaStatus,
  subscribeFirestoreDailyQuota,
} from './lib/firestoreQuotaTracker';
import { getTranslations } from './lib/i18n';
import {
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
  compressImageForVault,
  createInitialVault,
  ensureMainProfileSeeded,
  loadFastVaultSnapshot,
  loadLanguagePreference,
  loadStoredVaultRecord,
  loadThemePreference,
  resetEntireVault,
  saveFastVaultSnapshot,
  saveLanguagePreference,
  saveLocalSexPassHash,
  savePasswordProfileVault,
  saveThemePreference,
  saveVaultData,
  sha256Hex,
  unlockVaultWithPassphrase,
  verifySexEntryPassword,
  verifySiteEntryPassword,
} from './lib/storage';
import {
  AccountEntry,
  ActiveTab,
  EmailEntry,
  Language,
  NoteEntry,
  ProfileMediaEntry,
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
  const [siteConfig, setSiteConfig] = useState<SiteEntryConfig>(() => loadCachedSiteEntryConfig());
  const [activeProfile, setActiveProfile] = useState<{ name: string; password: string } | null>(null);
  const [firestoreQuotaExceeded, setFirestoreQuotaExceeded] = useState(false);
  const [quotaStatus, setQuotaStatus] = useState<FirestoreDailyQuotaStatus>(() =>
    getFirestoreDailyQuotaStatus()
  );
  const [sexPassModalOpen, setSexPassModalOpen] = useState(false);
  const [sexCurrentPass, setSexCurrentPass] = useState('');
  const [sexNewPass, setSexNewPass] = useState('');
  const [sexConfirmPass, setSexConfirmPass] = useState('');
  const [savingSexPass, setSavingSexPass] = useState(false);
  const [sexPassErr, setSexPassErr] = useState<string | null>(null);
  const [showSexCurrPass, setShowSexCurrPass] = useState(false);
  const [showSexNewPass, setShowSexNewPass] = useState(false);
  const [pendingSharedMedia, setPendingSharedMedia] = useState<
    (ReceivedSharePayload & { nonce: number }) | null
  >(null);
  const vaultRef = useRef<VaultData>(vault);
  vaultRef.current = vault;

  useEffect(() => {
    return subscribeFirestoreDailyQuota((next) => {
      setQuotaStatus(next);
    });
  }, []);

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
    return () => unsubscribe();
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

      // Flush any locally queued uploads/edits/deletes when cloud quota is available
      void flushPendingMediaOps();

      // Incremental sync: only fetch profileMedia created newer than local cache so reloading uses ~0 read units
      const maxCachedCreatedAt = reconciled.reduce(
        (max, item) => Math.max(max, item.createdAt || 0),
        0
      );

      unsubscribe = subscribeToSharedVault({
        profileMediaSinceCreatedAt: maxCachedCreatedAt,
        onAccounts: (accounts, meta) => {
          setVault((prev) => {
            if (meta?.fromCache && accounts.length === 0 && prev.accounts.length > 0) {
              return prev;
            }
            const next = { ...prev, accounts: dedupeById(accounts), updatedAt: Date.now() };
            saveFastVaultSnapshot(next);
            return next;
          });
        },
        onEmails: (emails, meta) => {
          setVault((prev) => {
            if (meta?.fromCache && emails.length === 0 && (prev.emails?.length ?? 0) > 0) {
              return prev;
            }
            const next = { ...prev, emails: dedupeById(emails), updatedAt: Date.now() };
            saveFastVaultSnapshot(next);
            return next;
          });
        },
        onNotes: (notes, meta) => {
          setVault((prev) => {
            if (meta?.fromCache && notes.length === 0 && (prev.notes?.length ?? 0) > 0) {
              return prev;
            }
            const next = { ...prev, notes: dedupeById(notes), updatedAt: Date.now() };
            saveFastVaultSnapshot(next);
            return next;
          });
        },
        onSheets: (sheets, meta) => {
          setVault((prev) => {
            if (meta?.fromCache && sheets.length === 0 && (prev.sheets?.length ?? 0) > 0) {
              return prev;
            }
            const next = { ...prev, sheets: dedupeById(sheets), updatedAt: Date.now() };
            saveFastVaultSnapshot(next);
            return next;
          });
        },
        onRecoveryCodes: (recoveryCodes, meta) => {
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
        onProfileMedia: (incomingMedia, options) => {
          if (!options?.fromCache) {
            setFirestoreQuotaExceeded(false);
          }
          void loadPendingMediaOps().then((currentOps) => {
            if (cancelled) return;
            setVault((prev) => {
              const prevMedia = prev.profileMedia ?? [];
              if (!options?.isDelta && options?.fromCache && incomingMedia.length === 0 && prevMedia.length > 0) {
                return prev;
              }
              const baseList = options?.isDelta
                ? mergeProfileMediaEntries(incomingMedia, prevMedia)
                : mergeProfileMediaEntries(incomingMedia, []);
              const nextMedia = reconcileWithPendingOps(baseList, currentOps);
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
      });
    };

    void startSync();

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [siteUnlocked, isLocked]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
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
    }, 2800);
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
    setEditingAccount(null);
    setActiveTab('vault');
    showToast(t.accountSavedToast);
    try {
      await upsertAccountDoc(savedEntry);
    } catch (err) {
      console.error(err);
    }
  };

  const handleDeleteAccount = async (id: string) => {
    const current = vaultRef.current;
    const nextAccounts = current.accounts.filter((a) => a.id !== id);
    await persistVault({ ...current, accounts: nextAccounts });
    try {
      await deleteAccountDoc(id);
    } catch (err) {
      console.error(err);
    }
  };

  const handleIncrementHotp = async (id: string) => {
    const current = vaultRef.current;
    const target = current.accounts.find((a) => a.id === id);
    if (!target) return;
    const updatedAcc: AccountEntry = { ...target, counter: target.counter + 1 };
    const nextAccounts = current.accounts.map((a) => (a.id === id ? updatedAcc : a));
    await persistVault({ ...current, accounts: nextAccounts });
    try {
      await upsertAccountDoc(updatedAcc);
    } catch (err) {
      console.error(err);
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
    showToast(t.noteSavedToast);
    try {
      await upsertNoteDoc(newNote);
    } catch (err) {
      console.error(err);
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
    const updatedNote: NoteEntry = {
      ...target,
      ...patch,
      updatedAt: Date.now(),
    };
    const nextNotes = currentNotes.map((n) => (n.id === id ? updatedNote : n));
    await persistVault({ ...current, notes: nextNotes });
    try {
      await upsertNoteDoc(updatedNote);
    } catch (err) {
      console.error(err);
    }
  };

  const handleDeleteNote = async (id: string) => {
    const current = vaultRef.current;
    const currentNotes = current.notes ?? [];
    const nextNotes = currentNotes.filter((n) => n.id !== id);
    await persistVault({ ...current, notes: nextNotes });
    try {
      await deleteNoteDoc(id);
    } catch (err) {
      console.error(err);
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
    showToast(t.emailSavedToast);
    try {
      await upsertEmailDoc(newEntry);
    } catch (err) {
      console.error(err);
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
    const updatedEmail: EmailEntry = {
      ...target,
      ...patch,
      updatedAt: Date.now(),
    };
    const nextEmails = currentEmails.map((item) => (item.id === id ? updatedEmail : item));
    await persistVault({ ...current, emails: nextEmails });
    showToast(t.emailSavedToast);
    try {
      await upsertEmailDoc(updatedEmail);
    } catch (err) {
      console.error(err);
    }
  };

  const handleDeleteEmail = async (id: string) => {
    const current = vaultRef.current;
    const currentEmails = current.emails ?? [];
    const nextEmails = currentEmails.filter((item) => item.id !== id);
    await persistVault({ ...current, emails: nextEmails });
    try {
      await deleteEmailDoc(id);
    } catch (err) {
      console.error(err);
    }
  };

  const handleAddProfileMedia = async (
    entry: ProfileMediaEntry,
    onProgress?: (pct: number) => void
  ) => {
    const docId = sanitizeDocId(entry.id);
    const rawData = entry.dataUrl ?? '';
    if (rawData) {
      const blobForCache = dataUrlToBlob(rawData, entry.mimeType || 'application/octet-stream');
      await saveCachedMediaBlob(docId, blobForCache);
    }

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
      updatedAt: Date.now(),
    });

    try {
      const saved = await saveProfileMediaDoc({ ...entry, id: docId }, onProgress);
      await removePendingMediaOp(docId);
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
    } catch (err) {
      if (isQuotaExceededError(err)) {
        // Already persisted safely in IndexedDB & outbox queue — complete upload cleanly without blocking user
        onProgress?.(100);
      } else {
        throw err;
      }
    }
    showToast(t.mediaSavedToast);
  };

  const handleUpdateProfileMedia = async (
    entry: ProfileMediaEntry,
    options?: { newFilePicked?: boolean; onProgress?: (pct: number) => void }
  ) => {
    const docId = sanitizeDocId(entry.id);
    const rawData = entry.dataUrl ?? '';
    if (options?.newFilePicked && rawData) {
      const blobForCache = dataUrlToBlob(rawData, entry.mimeType || 'application/octet-stream');
      await saveCachedMediaBlob(docId, blobForCache);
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
      updatedAt: Date.now(),
    });

    try {
      const saved = await updateProfileMediaDoc(entry, options);
      await removePendingMediaOp(docId);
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
    } catch (err) {
      if (isQuotaExceededError(err)) {
        options?.onProgress?.(100);
      } else {
        throw err;
      }
    }
    showToast(t.mediaSavedToast);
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
    } catch (err) {
      if (!isQuotaExceededError(err)) {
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

  const handleSaveSiteConfig = async (next: SiteEntryConfig) => {
    setSiteConfig(next);
    try {
      const saved = await saveSiteEntryConfig(next);
      setSiteConfig(saved);
    } catch (err) {
      if (!isQuotaExceededError(err)) {
        throw err;
      }
      setFirestoreQuotaExceeded(true);
    }
  };

  const handleChangeSexPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setSexPassErr(null);

    if (!sexCurrentPass.trim()) {
      setSexPassErr(lang === 'bn' ? 'বর্তমান পাসওয়ার্ড লিখুন।' : 'Enter current password.');
      return;
    }

    const cleanNew = sexNewPass.trim();
    if (cleanNew.length < 3) {
      setSexPassErr(
        lang === 'bn'
          ? 'নতুন পাসওয়ার্ড কমপক্ষে ৩ অক্ষরের হতে হবে।'
          : 'New password must be at least 3 characters.'
      );
      return;
    }

    if (cleanNew !== sexConfirmPass.trim()) {
      setSexPassErr(
        lang === 'bn' ? 'নতুন পাসওয়ার্ড দুটি মিলছে না।' : 'New passwords do not match.'
      );
      return;
    }

    setSavingSexPass(true);
    try {
      const valid = await verifySexEntryPassword(sexCurrentPass, siteConfig.sexPasswordHash);
      if (!valid) {
        setSexPassErr(
          lang === 'bn' ? 'বর্তমান পাসওয়ার্ড সঠিক নয়।' : 'Current password is incorrect.'
        );
        return;
      }

      const nextHash = await sha256Hex(cleanNew);
      saveLocalSexPassHash(nextHash);
      try {
        await handleSaveSiteConfig({
          ...siteConfig,
          sexPasswordHash: nextHash,
          updatedAt: Date.now(),
        });
      } catch (err) {
        if (isQuotaExceededError(err)) {
          setSiteConfig((prev) => ({
            ...prev,
            sexPasswordHash: nextHash,
            updatedAt: Date.now(),
          }));
        } else {
          throw err;
        }
      }
      setSexPassModalOpen(false);
      setSexCurrentPass('');
      setSexNewPass('');
      setSexConfirmPass('');
      showToast(
        lang === 'bn'
          ? 'SEX সেকশনের পাসওয়ার্ড সফলভাবে পরিবর্তন হয়েছে।'
          : 'SEX section password updated.'
      );
    } catch {
      setSexPassErr(
        lang === 'bn' ? 'পাসওয়ার্ড পরিবর্তন করা যায়নি। আবার চেষ্টা করুন।' : 'Failed to update password.'
      );
    } finally {
      setSavingSexPass(false);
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

          <div className="ml-auto md:ml-0 flex items-center gap-2 shrink-0">
            <PWAInstallButton lang={lang} variant="header" />
            <button
              type="button"
              onClick={() => {
                setSexCurrentPass('');
                setSexNewPass('');
                setSexConfirmPass('');
                setSexPassErr(null);
                setShowSexCurrPass(false);
                setShowSexNewPass(false);
                setSexPassModalOpen(true);
              }}
              title={lang === 'bn' ? 'SEX পাসওয়ার্ড পরিবর্তন করুন' : 'Change SEX password'}
              className="inline-flex items-center px-2.5 py-1 rounded-lg text-sm font-bold tracking-wide text-slate-900 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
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

      {/* SADIYA -> Change SEX Password & Daily Quota Counter Modal */}
      {sexPassModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/70 backdrop-blur-xs"
          onClick={() => {
            if (!savingSexPass) setSexPassModalOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-label="SADIYA SEX Password Settings"
        >
          <form
            onSubmit={handleChangeSexPassword}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm max-h-[92vh] overflow-y-auto rounded-2xl border border-rose-200 dark:border-rose-800/80 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 flex items-center justify-center text-rose-600 dark:text-rose-400">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white tracking-wide">
                    SADIYA — {lang === 'bn' ? 'SEX পাসওয়ার্ড' : 'SEX Password'}
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'bn'
                      ? 'দৈনিক ফ্রি রিড লিমিট ও পাসওয়ার্ড সেটিংস'
                      : 'Daily free read limit & SEX password'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={savingSexPass}
                onClick={() => setSexPassModalOpen(false)}
                aria-label={t.close}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(() => {
              const remainingPct = Math.max(
                0,
                Math.min(100, Math.round((quotaStatus.remaining / quotaStatus.limit) * 100))
              );
              const isEmpty = quotaStatus.remaining <= 0 || quotaStatus.exhausted;
              const isLow = !isEmpty && remainingPct <= 25;
              const barColor = isEmpty
                ? 'bg-red-500'
                : isLow
                ? 'bg-amber-500'
                : 'bg-emerald-500';
              return (
                <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-950/70 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                      <Database className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>{lang === 'bn' ? 'দৈনিক ফ্রি রিড লিমিট' : 'Daily Free Read Limit'}</span>
                    </span>
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                      {remainingPct}%
                    </span>
                  </div>

                  <div className="flex items-baseline justify-between gap-2">
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {lang === 'bn' ? 'বাকি আছে' : 'Remaining'}
                      </div>
                      <div
                        className={`text-2xl font-extrabold tabular-nums leading-tight ${
                          isEmpty
                            ? 'text-red-600 dark:text-red-400'
                            : isLow
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {quotaStatus.remaining.toLocaleString('en-US')}
                      </div>
                    </div>
                    <div className="text-right text-[11px] text-slate-500 dark:text-slate-400 tabular-nums space-y-0.5">
                      <div>
                        {lang === 'bn' ? 'মোট লিমিট: ' : 'Total: '}
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          {quotaStatus.limit.toLocaleString('en-US')}
                        </span>
                      </div>
                      <div>
                        {lang === 'bn' ? 'খরচ হয়েছে: ' : 'Used: '}
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          {quotaStatus.used.toLocaleString('en-US')}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${barColor}`}
                      style={{ width: `${remainingPct}%` }}
                    />
                  </div>

                  <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    {isEmpty
                      ? lang === 'bn'
                        ? 'আজকের ফ্রি রিড লিমিট শেষ হয়েছে। আগামীকাল দৈনিক কোটা রিসেট হলেই আবার ৫০,০০০ পাওয়া যাবে।'
                        : 'Daily free read quota exhausted today. Resets automatically tomorrow.'
                      : lang === 'bn'
                      ? 'প্রতিটি ক্লাউড রিডে বাকি সংখ্যা কমবে (এই ডিভাইসের আনুমানিক হিসাব)। প্রতিদিন রিসেট হয়।'
                      : 'Counts down on each cloud read from this device and resets daily.'}
                  </p>
                </div>
              );
            })()}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {lang === 'bn' ? 'বর্তমান পাসওয়ার্ড' : 'Current Password'}
                </label>
                <div className="relative">
                  <input
                    type={showSexCurrPass ? 'text' : 'password'}
                    autoFocus
                    disabled={savingSexPass}
                    value={sexCurrentPass}
                    onChange={(e) => {
                      setSexCurrentPass(e.target.value);
                      if (sexPassErr) setSexPassErr(null);
                    }}
                    placeholder={lang === 'bn' ? 'বর্তমান পাসওয়ার্ড লিখুন' : 'Enter current password'}
                    className="w-full pr-9 pl-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/35 focus:border-rose-500"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowSexCurrPass((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    aria-label="Toggle visibility"
                  >
                    {showSexCurrPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {lang === 'bn' ? 'নতুন পাসওয়ার্ড' : 'New Password'}
                </label>
                <div className="relative">
                  <input
                    type={showSexNewPass ? 'text' : 'password'}
                    disabled={savingSexPass}
                    value={sexNewPass}
                    onChange={(e) => {
                      setSexNewPass(e.target.value);
                      if (sexPassErr) setSexPassErr(null);
                    }}
                    placeholder={lang === 'bn' ? 'নতুন পাসওয়ার্ড লিখুন' : 'Enter new password'}
                    className="w-full pr-9 pl-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/35 focus:border-rose-500"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowSexNewPass((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    aria-label="Toggle visibility"
                  >
                    {showSexNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {lang === 'bn' ? 'নতুন পাসওয়ার্ড নিশ্চিত করুন' : 'Confirm New Password'}
                </label>
                <input
                  type={showSexNewPass ? 'text' : 'password'}
                  disabled={savingSexPass}
                  value={sexConfirmPass}
                  onChange={(e) => {
                    setSexConfirmPass(e.target.value);
                    if (sexPassErr) setSexPassErr(null);
                  }}
                  placeholder={lang === 'bn' ? 'আবার নতুন পাসওয়ার্ড লিখুন' : 'Re-enter new password'}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/35 focus:border-rose-500"
                />
              </div>
            </div>

            {sexPassErr && (
              <div className="flex items-start gap-2 p-2.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{sexPassErr}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                disabled={savingSexPass}
                onClick={() => setSexPassModalOpen(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={savingSexPass}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors"
              >
                {savingSexPass && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{lang === 'bn' ? 'পাসওয়ার্ড সেভ করুন' : 'Save Password'}</span>
              </button>
            </div>
          </form>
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
