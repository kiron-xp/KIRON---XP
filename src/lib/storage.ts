import { Language, ProfileSummary, StoredProfileRecord, StoredVaultRecord, ThemeMode, VaultData } from '../types';
import { decryptPayload, encryptPayload, generateRecoveryCodes } from './crypto/vaultCrypto';

const VAULT_STORAGE_KEY = 'prohori_vault_v1';
const VAULT_FAST_CACHE_KEY = 'kiron_vault_fast_cache_v1';
const PROFILES_STORAGE_KEY = 'prohori_profiles_v1';
const LANG_STORAGE_KEY = 'prohori_lang_v1';
const THEME_STORAGE_KEY = 'prohori_theme_v1';

export function loadFastVaultSnapshot(): VaultData | null {
  try {
    const raw = localStorage.getItem(VAULT_FAST_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<VaultData>;
    if (!Array.isArray(parsed.accounts)) return null;
    return {
      accounts: parsed.accounts,
      recoveryCodes:
        Array.isArray(parsed.recoveryCodes) && parsed.recoveryCodes.length > 0
          ? parsed.recoveryCodes
          : generateRecoveryCodes(8),
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      emails: Array.isArray(parsed.emails) ? parsed.emails : [],
      sheets: Array.isArray(parsed.sheets) ? parsed.sheets : [],
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveFastVaultSnapshot(vault: VaultData): void {
  try {
    const { profileMedia: _omittedMedia, ...snapshot } = vault;
    void _omittedMedia;
    localStorage.setItem(VAULT_FAST_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // ignore storage quota errors
  }
}

export function createInitialVault(): VaultData {
  return {
    accounts: [],
    recoveryCodes: generateRecoveryCodes(8),
    notes: [],
    emails: [],
    sheets: [],
    updatedAt: Date.now(),
  };
}

export function loadStoredVaultRecord(): StoredVaultRecord {
  try {
    const raw = localStorage.getItem(VAULT_STORAGE_KEY);
    if (!raw) {
      const initial = createInitialVault();
      const record: StoredVaultRecord = { encrypted: false, data: initial };
      localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(record));
      return record;
    }
    const parsed = JSON.parse(raw) as StoredVaultRecord;
    if (parsed.encrypted && parsed.envelope) {
      return parsed;
    }
    if (!parsed.encrypted && parsed.data) {
      if (!parsed.data.recoveryCodes || parsed.data.recoveryCodes.length === 0) {
        parsed.data.recoveryCodes = generateRecoveryCodes(8);
      }
      return parsed;
    }
  } catch {
    // Fallback to clean vault if corrupted
  }
  const fallback = createInitialVault();
  return { encrypted: false, data: fallback };
}

export async function saveVaultData(vault: VaultData, passphrase: string | null): Promise<void> {
  const updated: VaultData = {
    ...vault,
    updatedAt: Date.now(),
  };

  if (passphrase && passphrase.length > 0) {
    const envelope = await encryptPayload(updated, passphrase);
    const record: StoredVaultRecord = { encrypted: true, envelope };
    localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(record));
  } else {
    const record: StoredVaultRecord = { encrypted: false, data: updated };
    localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(record));
  }
}

export async function unlockVaultWithPassphrase(passphrase: string): Promise<VaultData> {
  const record = loadStoredVaultRecord();
  if (!record.encrypted || !record.envelope) {
    return record.data ?? createInitialVault();
  }
  return decryptPayload<VaultData>(record.envelope, passphrase);
}

export function resetEntireVault(): VaultData {
  const fresh = createInitialVault();
  const record: StoredVaultRecord = { encrypted: false, data: fresh };
  localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(record));
  return fresh;
}

function normalizeProfileKey(name: string): string {
  return name.trim().toLowerCase();
}

function readAllStoredProfiles(): StoredProfileRecord[] {
  try {
    const raw = localStorage.getItem(PROFILES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredProfileRecord[]) : [];
  } catch {
    return [];
  }
}

function writeAllStoredProfiles(profiles: StoredProfileRecord[]): void {
  localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(profiles));
}

export function loadProfileSummaries(): ProfileSummary[] {
  return readAllStoredProfiles()
    .map((p) => ({ key: p.key, name: p.name, updatedAt: p.updatedAt }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function createPasswordProfile(
  name: string,
  password: string,
  initialVault?: VaultData
): Promise<{ name: string; data: VaultData }> {
  const trimmedName = name.trim();
  const key = normalizeProfileKey(trimmedName);
  if (!key) {
    throw new Error('NAME_REQUIRED');
  }
  const profiles = readAllStoredProfiles();
  if (profiles.some((p) => p.key === key)) {
    throw new Error('PROFILE_EXISTS');
  }

  const data: VaultData = initialVault
    ? {
        accounts: [...initialVault.accounts],
        recoveryCodes:
          initialVault.recoveryCodes?.length > 0
            ? [...initialVault.recoveryCodes]
            : generateRecoveryCodes(8),
        notes: initialVault.notes ? [...initialVault.notes] : [],
        emails: initialVault.emails ? [...initialVault.emails] : [],
        sheets: initialVault.sheets ? [...initialVault.sheets] : [],
        updatedAt: Date.now(),
      }
    : createInitialVault();

  const envelope = await encryptPayload(data, password);
  const now = Date.now();
  const record: StoredProfileRecord = {
    key,
    name: trimmedName,
    createdAt: now,
    updatedAt: now,
    envelope,
  };
  writeAllStoredProfiles([record, ...profiles]);
  return { name: trimmedName, data };
}

export async function openPasswordProfile(
  name: string,
  password: string
): Promise<{ name: string; data: VaultData }> {
  const key = normalizeProfileKey(name);
  const profiles = readAllStoredProfiles();
  const found = profiles.find((p) => p.key === key);
  if (!found) {
    throw new Error('INVALID_CREDENTIALS');
  }

  try {
    const data = await decryptPayload<VaultData>(found.envelope, password);
    if (!Array.isArray(data.accounts)) {
      throw new Error('INVALID_CREDENTIALS');
    }
    return { name: found.name, data };
  } catch {
    throw new Error('INVALID_CREDENTIALS');
  }
}

export async function savePasswordProfileVault(
  name: string,
  password: string,
  vault: VaultData
): Promise<void> {
  const key = normalizeProfileKey(name);
  const profiles = readAllStoredProfiles();
  const idx = profiles.findIndex((p) => p.key === key);
  const updated: VaultData = {
    ...vault,
    updatedAt: Date.now(),
  };
  const envelope = await encryptPayload(updated, password);
  const now = Date.now();

  if (idx >= 0) {
    profiles[idx] = {
      ...profiles[idx],
      updatedAt: now,
      envelope,
    };
    writeAllStoredProfiles(profiles);
  } else {
    writeAllStoredProfiles([
      {
        key,
        name: name.trim(),
        createdAt: now,
        updatedAt: now,
        envelope,
      },
      ...profiles,
    ]);
  }
}

export const MAIN_PROFILE_NAME = 'KIRON';
const MAIN_PROFILE_PASSWORD = 'E5H2b!f@UKg%wz6';
const CUSTOM_PROFILE_PASS_FLAG = 'prohori_custom_pass_set';
const SESSION_PROFILE_PASS_KEY = 'kiron_active_profile_pass';
const SITE_PASS_HASH_KEY = 'kiron_site_pass_hash_v2';
const SEX_PASS_HASH_KEY = 'kiron_sex_pass_hash_v1';

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifySiteEntryPassword(
  input: string,
  remoteHash?: string
): Promise<boolean> {
  const trimmed = input.trim();
  if (!trimmed) return false;
  localStorage.removeItem('kiron_site_pass_hash_v1');
  if (remoteHash && remoteHash.length >= 32) {
    const inputHash = await sha256Hex(trimmed);
    return inputHash === remoteHash;
  }
  const savedHash = localStorage.getItem(SITE_PASS_HASH_KEY);
  if (!savedHash) {
    return trimmed === '808123';
  }
  const inputHash = await sha256Hex(trimmed);
  return inputHash === savedHash;
}

export async function verifySexEntryPassword(
  input: string,
  remoteHash?: string
): Promise<boolean> {
  const trimmed = input.trim();
  if (!trimmed) return false;
  if (remoteHash && remoteHash.length >= 32) {
    const inputHash = await sha256Hex(trimmed);
    return inputHash === remoteHash;
  }
  const savedHash = localStorage.getItem(SEX_PASS_HASH_KEY);
  if (!savedHash) {
    return trimmed === '2580';
  }
  const inputHash = await sha256Hex(trimmed);
  return inputHash === savedHash;
}

export function saveLocalSexPassHash(hash: string): void {
  try {
    localStorage.setItem(SEX_PASS_HASH_KEY, hash);
  } catch {
    // ignore storage errors
  }
}

export async function changeSiteEntryPassword(
  currentPassword: string,
  newPassword: string
): Promise<{ ok: boolean; error?: 'WRONG_CURRENT' | 'TOO_SHORT' }> {
  const valid = await verifySiteEntryPassword(currentPassword);
  if (!valid) {
    return { ok: false, error: 'WRONG_CURRENT' };
  }
  const cleanNew = newPassword.trim();
  if (cleanNew.length < 3) {
    return { ok: false, error: 'TOO_SHORT' };
  }
  const nextHash = await sha256Hex(cleanNew);
  localStorage.setItem(SITE_PASS_HASH_KEY, nextHash);
  return { ok: true };
}

export async function openProfileByPassword(
  password: string
): Promise<{ name: string; password: string; data: VaultData }> {
  if (!password) {
    throw new Error('INVALID_CREDENTIALS');
  }
  const profiles = readAllStoredProfiles();
  for (const profile of profiles) {
    try {
      const data = await decryptPayload<VaultData>(profile.envelope, password);
      if (Array.isArray(data.accounts)) {
        return { name: profile.name, password, data };
      }
    } catch {
      // Continue trying remaining profiles
    }
  }
  throw new Error('INVALID_CREDENTIALS');
}

export async function changeProfilePassword(
  currentPassword: string,
  newPassword: string
): Promise<{ name: string; password: string; data: VaultData }> {
  const cleanNew = newPassword.trim();
  if (cleanNew.length < 4) {
    throw new Error('PASSWORD_TOO_SHORT');
  }
  const matched = await openProfileByPassword(currentPassword);
  await savePasswordProfileVault(matched.name, cleanNew, matched.data);
  localStorage.setItem(CUSTOM_PROFILE_PASS_FLAG, '1');
  sessionStorage.setItem(SESSION_PROFILE_PASS_KEY, cleanNew);
  return { name: matched.name, password: cleanNew, data: matched.data };
}

export function clearSessionProfilePassword(): void {
  sessionStorage.removeItem(SESSION_PROFILE_PASS_KEY);
}

export function setSessionProfilePassword(password: string): void {
  sessionStorage.setItem(SESSION_PROFILE_PASS_KEY, password);
}

export async function ensureMainProfileSeeded(): Promise<{
  name: string;
  password: string;
  data: VaultData;
} | null> {
  const profiles = readAllStoredProfiles();
  const mainKey = normalizeProfileKey(MAIN_PROFILE_NAME);
  const existing = profiles.find((p) => p.key === mainKey);

  if (existing) {
    const sessionPass = sessionStorage.getItem(SESSION_PROFILE_PASS_KEY);
    if (sessionPass) {
      try {
        const data = await decryptPayload<VaultData>(existing.envelope, sessionPass);
        return { name: existing.name, password: sessionPass, data };
      } catch {
        sessionStorage.removeItem(SESSION_PROFILE_PASS_KEY);
      }
    }

    if (localStorage.getItem(CUSTOM_PROFILE_PASS_FLAG) !== '1') {
      try {
        const data = await decryptPayload<VaultData>(existing.envelope, MAIN_PROFILE_PASSWORD);
        return { name: existing.name, password: MAIN_PROFILE_PASSWORD, data };
      } catch {
        return null;
      }
    }
    return null;
  }

  // Migrate any existing unencrypted default vault accounts into the KIRON main account
  const stored = loadStoredVaultRecord();
  const initialData: VaultData =
    !stored.encrypted && stored.data ? stored.data : createInitialVault();

  const created = await createPasswordProfile(
    MAIN_PROFILE_NAME,
    MAIN_PROFILE_PASSWORD,
    initialData
  );
  return { name: created.name, password: MAIN_PROFILE_PASSWORD, data: created.data };
}

export function loadLanguagePreference(): Language {
  const saved = localStorage.getItem(LANG_STORAGE_KEY);
  return saved === 'en' ? 'en' : 'bn';
}

export function saveLanguagePreference(lang: Language): void {
  localStorage.setItem(LANG_STORAGE_KEY, lang);
}

export function loadThemePreference(): ThemeMode {
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  if (saved === 'dark' || saved === 'light') return saved;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function saveThemePreference(theme: ThemeMode): void {
  localStorage.setItem(THEME_STORAGE_KEY, theme);
}

export function resizeImageToDataUrl(file: File, maxSize = 160): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const scale = Math.min(maxSize / img.width, maxSize / img.height, 1);
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/webp', 0.85));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

export function compressImageForVault(
  file: File,
  maxDimension = 1400,
  maxChars = 680000
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format'));
      img.onload = () => {
        const tryEncode = (dim: number, quality: number): string => {
          const canvas = document.createElement('canvas');
          const scale = Math.min(dim / img.width, dim / img.height, 1);
          const width = Math.max(1, Math.round(img.width * scale));
          const height = Math.max(1, Math.round(img.height * scale));
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Canvas context unavailable');
          ctx.drawImage(img, 0, 0, width, height);
          const webp = canvas.toDataURL('image/webp', quality);
          if (webp.startsWith('data:image/webp')) return webp;
          return canvas.toDataURL('image/jpeg', quality);
        };

        try {
          const attempts: Array<[number, number]> = [
            [maxDimension, 0.86],
            [maxDimension, 0.72],
            [Math.round(maxDimension * 0.75), 0.72],
            [Math.round(maxDimension * 0.55), 0.65],
            [720, 0.58],
          ];
          let last = '';
          for (const [dim, q] of attempts) {
            last = tryEncode(dim, q);
            if (last.length <= maxChars) {
              resolve(last);
              return;
            }
          }
          resolve(last);
        } catch (err) {
          reject(err);
        }
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

export function fileToBase64DataUrl(
  file: File,
  onProgress?: (fraction: number) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress?.(Math.min(0.95, Math.max(0.05, ev.loaded / ev.total)));
      }
    };
    reader.onload = () => {
      onProgress?.(1);
      resolve(String(reader.result ?? ''));
    };
    reader.readAsDataURL(file);
  });
}

async function decodeImageSource(
  file: File
): Promise<{ source: ImageBitmap | HTMLImageElement; width: number; height: number; cleanup: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall back to HTMLImageElement + object URL
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid image format'));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export async function optimize4kImageForVault(
  file: File,
  maxDimension = 4096,
  inlineTargetChars = 680000,
  onProgress?: (fraction: number) => void
): Promise<string> {
  onProgress?.(0.1);
  // Small images (<= ~505 KB) already fit in a single instant write with 100% untouched bytes
  if (file.size <= 505000) {
    const raw = await fileToBase64DataUrl(file, (f) => onProgress?.(0.1 + f * 0.9));
    if (raw.length <= inlineTargetChars) {
      return raw;
    }
  }

  onProgress?.(0.35);
  const decoded = await decodeImageSource(file);
  onProgress?.(0.6);
  try {
    const renderAtDimension = (limitDim: number, qualities: number[]): string | null => {
      const scale = Math.min(limitDim / decoded.width, limitDim / decoded.height, 1);
      const width = Math.max(1, Math.round(decoded.width * scale));
      const height = Math.max(1, Math.round(decoded.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(decoded.source, 0, 0, width, height);

      for (const q of qualities) {
        const webp = canvas.toDataURL('image/webp', q);
        const encoded = webp.startsWith('data:image/webp')
          ? webp
          : canvas.toDataURL('image/jpeg', q);
        if (encoded.length <= inlineTargetChars) {
          return encoded;
        }
      }
      return null;
    };

    // Jump directly to realistic HD/4K dimension based on input size to minimize encoding latency
    const candidates: Array<[number, number[]]> =
      file.size > 1800000
        ? [
            [Math.min(maxDimension, 2560), [0.82, 0.7]],
            [Math.min(maxDimension, 1920), [0.74, 0.64]],
          ]
        : [
            [maxDimension, [0.86, 0.75]],
            [Math.min(maxDimension, 2560), [0.76]],
            [Math.min(maxDimension, 1920), [0.7]],
          ];

    for (const [dim, qs] of candidates) {
      const hit = renderAtDimension(dim, qs);
      if (hit) {
        onProgress?.(1);
        return hit;
      }
    }

    // Last-resort crisp 1440px fallback
    const compact = renderAtDimension(1440, [0.68, 0.56]);
    if (compact) {
      onProgress?.(1);
      return compact;
    }

    return await fileToBase64DataUrl(file, (f) => onProgress?.(0.75 + f * 0.25));
  } finally {
    decoded.cleanup();
  }
}

