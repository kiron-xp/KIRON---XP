import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  ImagePlus,
  KeyRound,
  Lock,
  Megaphone,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
} from 'lucide-react';
import {
  FirestoreDailyQuotaStatus,
  getFirestoreDailyQuotaStatus,
  subscribeFirestoreDailyQuota,
} from '../lib/firestoreQuotaTracker';
import { DEFAULT_SITE_ENTRY_CONFIG } from '../lib/firestoreVault';
import {
  compressImageForVault,
  saveLocalSexPassHash,
  sha256Hex,
  verifySexEntryPassword,
  verifySiteEntryPassword,
} from '../lib/storage';
import { Language, SiteEntryConfig } from '../types';
import { SOCIAL_APPS, SocialAppLogoSvg } from './SocialAppIcons';

const DEFAULT_GATE_WALLPAPER_URL = `${import.meta.env.BASE_URL}gate-wallpaper.webp`;
const OVERLAY_STEPS = [0, 10, 20, 25, 30, 40, 50, 60, 70, 80];

interface SiteSettingsViewProps {
  lang: Language;
  config: SiteEntryConfig;
  onSaveConfig: (next: SiteEntryConfig) => Promise<void>;
}

export function SiteSettingsView({ lang, config, onSaveConfig }: SiteSettingsViewProps) {
  const isBn = lang === 'bn';

  const [headerTitle, setHeaderTitle] = useState(config.headerTitle);
  const [lockTitle, setLockTitle] = useState(config.lockTitle);
  const [lockDesc, setLockDesc] = useState(config.lockDesc);
  const [unlockBtnText, setUnlockBtnText] = useState(config.unlockBtnText);
  const [bio, setBio] = useState(config.bio);
  const [noticeBoard, setNoticeBoard] = useState(config.noticeBoard ?? '');
  const [telegramUrl, setTelegramUrl] = useState(config.telegramUrl ?? '');
  const [whatsappUrl, setWhatsappUrl] = useState(config.whatsappUrl ?? '');
  const [tiktokUrl, setTiktokUrl] = useState(config.tiktokUrl ?? '');
  const [instagramUrl, setInstagramUrl] = useState(config.instagramUrl ?? '');
  const [wechatUrl, setWechatUrl] = useState(config.wechatUrl ?? '');
  const [facebookUrl, setFacebookUrl] = useState(config.facebookUrl ?? '');
  const [imoUrl, setImoUrl] = useState(config.imoUrl ?? '');
  const [messengerUrl, setMessengerUrl] = useState(config.messengerUrl ?? '');
  const [whatsappUrl2, setWhatsappUrl2] = useState(config.whatsappUrl2 ?? '');
  const [telegramUrl2, setTelegramUrl2] = useState(config.telegramUrl2 ?? '');
  const [showSocialLinks, setShowSocialLinks] = useState(config.showSocialLinks);
  const [showLogo, setShowLogo] = useState(config.showLogo);
  const [overlayOpacity, setOverlayOpacity] = useState(config.overlayOpacity);
  const [wallpaperDataUrl, setWallpaperDataUrl] = useState<string | undefined>(
    config.wallpaperDataUrl
  );

  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);

  const [currentPass, setCurrentPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [showCurrentPass, setShowCurrentPass] = useState(false);
  const [showNewPass, setShowNewPass] = useState(false);
  const [savingPass, setSavingPass] = useState(false);
  const [passMsg, setPassMsg] = useState<string | null>(null);
  const [passErr, setPassErr] = useState<string | null>(null);

  const [quotaStatus, setQuotaStatus] = useState<FirestoreDailyQuotaStatus>(() =>
    getFirestoreDailyQuotaStatus()
  );
  const [sexCurrentPass, setSexCurrentPass] = useState('');
  const [sexNewPass, setSexNewPass] = useState('');
  const [sexConfirmPass, setSexConfirmPass] = useState('');
  const [showSexCurrentPass, setShowSexCurrentPass] = useState(false);
  const [showSexNewPass, setShowSexNewPass] = useState(false);
  const [savingSexPass, setSavingSexPass] = useState(false);
  const [sexPassMsg, setSexPassMsg] = useState<string | null>(null);
  const [sexPassErr, setSexPassErr] = useState<string | null>(null);

  const wallpaperInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return subscribeFirestoreDailyQuota((next) => {
      setQuotaStatus(next);
    });
  }, []);

  useEffect(() => {
    setHeaderTitle(config.headerTitle);
    setLockTitle(config.lockTitle);
    setLockDesc(config.lockDesc);
    setUnlockBtnText(config.unlockBtnText);
    setBio(config.bio);
    setNoticeBoard(config.noticeBoard ?? '');
    setTelegramUrl(config.telegramUrl ?? '');
    setWhatsappUrl(config.whatsappUrl ?? '');
    setTiktokUrl(config.tiktokUrl ?? '');
    setInstagramUrl(config.instagramUrl ?? '');
    setWechatUrl(config.wechatUrl ?? '');
    setFacebookUrl(config.facebookUrl ?? '');
    setImoUrl(config.imoUrl ?? '');
    setMessengerUrl(config.messengerUrl ?? '');
    setWhatsappUrl2(config.whatsappUrl2 ?? '');
    setTelegramUrl2(config.telegramUrl2 ?? '');
    setShowSocialLinks(config.showSocialLinks);
    setShowLogo(config.showLogo);
    setOverlayOpacity(config.overlayOpacity);
    setWallpaperDataUrl(config.wallpaperDataUrl);
  }, [config]);

  const buildDraftConfig = (overrideHash?: string): SiteEntryConfig => ({
    ...config,
    headerTitle: headerTitle.trim() || DEFAULT_SITE_ENTRY_CONFIG.headerTitle,
    lockTitle,
    lockDesc,
    unlockBtnText,
    bio,
    noticeBoard: noticeBoard.trim(),
    telegramUrl: telegramUrl.trim(),
    whatsappUrl: whatsappUrl.trim(),
    tiktokUrl: tiktokUrl.trim(),
    instagramUrl: instagramUrl.trim(),
    wechatUrl: wechatUrl.trim(),
    facebookUrl: facebookUrl.trim(),
    imoUrl: imoUrl.trim(),
    messengerUrl: messengerUrl.trim(),
    whatsappUrl2: whatsappUrl2.trim(),
    telegramUrl2: telegramUrl2.trim(),
    showSocialLinks,
    showLogo,
    overlayOpacity,
    wallpaperDataUrl,
    entryPasswordHash: overrideHash !== undefined ? overrideHash : config.entryPasswordHash,
    updatedAt: Date.now(),
  });

  const handleSaveEntrySettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsErr(null);
    setSettingsMsg(null);
    setSavingSettings(true);
    try {
      await onSaveConfig(buildDraftConfig());
      setSettingsMsg(
        isBn
          ? 'প্রবেশ পেজের সব পরিবর্তন সফলভাবে সংরক্ষিত ও লাইভ হয়েছে।'
          : 'All entry page changes saved and published live.'
      );
    } catch {
      setSettingsErr(
        isBn ? 'সংরক্ষণ করতে সমস্যা হয়েছে। আবার চেষ্টা করুন।' : 'Failed to save changes.'
      );
    } finally {
      setSavingSettings(false);
    }
  };

  const handleChangeEntryPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassErr(null);
    setPassMsg(null);

    if (!currentPass.trim()) {
      setPassErr(isBn ? 'বর্তমান পাসওয়ার্ড লিখুন।' : 'Enter current password.');
      return;
    }

    const cleanNew = newPass.trim();
    if (cleanNew.length < 3) {
      setPassErr(
        isBn ? 'নতুন পাসওয়ার্ড কমপক্ষে ৩ অক্ষরের হতে হবে।' : 'New password must be at least 3 chars.'
      );
      return;
    }

    if (cleanNew !== confirmPass.trim()) {
      setPassErr(isBn ? 'নতুন পাসওয়ার্ড দুটি মিলছে না।' : 'New passwords do not match.');
      return;
    }

    setSavingPass(true);
    try {
      const valid = await verifySiteEntryPassword(currentPass, config.entryPasswordHash);
      if (!valid) {
        setPassErr(isBn ? 'বর্তমান পাসওয়ার্ড সঠিক নয়।' : 'Current password is incorrect.');
        return;
      }

      const nextHash = await sha256Hex(cleanNew);
      localStorage.setItem('kiron_site_pass_hash_v2', nextHash);
      await onSaveConfig(buildDraftConfig(nextHash));

      setCurrentPass('');
      setNewPass('');
      setConfirmPass('');
      setPassMsg(
        isBn
          ? 'প্রবেশ পাসওয়ার্ড সফলভাবে পরিবর্তন ও লাইভ হয়েছে।'
          : 'Entry password updated and synced live.'
      );
    } catch {
      setPassErr(isBn ? 'পাসওয়ার্ড পরিবর্তন করা যায়নি।' : 'Could not update entry password.');
    } finally {
      setSavingPass(false);
    }
  };

  const handleChangeSexPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setSexPassErr(null);
    setSexPassMsg(null);

    if (!sexCurrentPass.trim()) {
      setSexPassErr(isBn ? 'বর্তমান পাসওয়ার্ড লিখুন।' : 'Enter current password.');
      return;
    }

    const cleanNew = sexNewPass.trim();
    if (cleanNew.length < 3) {
      setSexPassErr(
        isBn ? 'নতুন পাসওয়ার্ড কমপক্ষে ৩ অক্ষরের হতে হবে।' : 'New password must be at least 3 chars.'
      );
      return;
    }

    if (cleanNew !== sexConfirmPass.trim()) {
      setSexPassErr(isBn ? 'নতুন পাসওয়ার্ড দুটি মিলছে না।' : 'New passwords do not match.');
      return;
    }

    setSavingSexPass(true);
    try {
      const valid = await verifySexEntryPassword(sexCurrentPass, config.sexPasswordHash);
      if (!valid) {
        setSexPassErr(isBn ? 'বর্তমান পাসওয়ার্ড সঠিক নয়।' : 'Current password is incorrect.');
        return;
      }

      const nextHash = await sha256Hex(cleanNew);
      saveLocalSexPassHash(nextHash);
      await onSaveConfig({
        ...buildDraftConfig(),
        sexPasswordHash: nextHash,
        updatedAt: Date.now(),
      });

      setSexCurrentPass('');
      setSexNewPass('');
      setSexConfirmPass('');
      setSexPassMsg(
        isBn
          ? 'SEX সেকশনের পাসওয়ার্ড সফলভাবে পরিবর্তন হয়েছে।'
          : 'SEX section password updated and synced.'
      );
    } catch {
      setSexPassErr(
        isBn ? 'পাসওয়ার্ড পরিবর্তন করা যায়নি। আবার চেষ্টা করুন।' : 'Could not update SEX password.'
      );
    } finally {
      setSavingSexPass(false);
    }
  };

  const handleWallpaperPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSettingsErr(null);
    try {
      const compressed = await compressImageForVault(file, 1600, 680000);
      setWallpaperDataUrl(compressed);
    } catch {
      setSettingsErr(
        isBn ? 'ওয়েলপেপার ছবি লোড করা যায়নি।' : 'Could not process selected wallpaper image.'
      );
    }
  };

  const handleResetVisuals = async () => {
    setHeaderTitle(DEFAULT_SITE_ENTRY_CONFIG.headerTitle);
    setLockTitle(DEFAULT_SITE_ENTRY_CONFIG.lockTitle);
    setLockDesc(DEFAULT_SITE_ENTRY_CONFIG.lockDesc);
    setUnlockBtnText(DEFAULT_SITE_ENTRY_CONFIG.unlockBtnText);
    setShowLogo(true);
    setShowSocialLinks(true);
    setOverlayOpacity(25);
    setWallpaperDataUrl(undefined);
    setSettingsMsg(null);
    setSettingsErr(null);
  };

  const handleDeleteNoticeBoard = async () => {
    setSettingsErr(null);
    setSettingsMsg(null);
    setNoticeBoard('');
    setSavingSettings(true);
    try {
      await onSaveConfig({
        ...buildDraftConfig(),
        noticeBoard: '',
        updatedAt: Date.now(),
      });
      setSettingsMsg(
        isBn ? 'নোটস বোর্ডের নোটিস মুছে ফেলা হয়েছে।' : 'Notice Board cleared.'
      );
    } catch {
      setSettingsErr(
        isBn ? 'নোটিস মুছতে সমস্যা হয়েছে। আবার চেষ্টা করুন।' : 'Failed to clear Notice Board.'
      );
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6 text-slate-900 dark:text-white">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight flex items-center gap-2.5 text-slate-900 dark:text-white">
            <SlidersHorizontal className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>{isBn ? 'KIRON — প্রবেশ পথ ও সাইট সেটিংস' : 'KIRON — Entry Gate Settings'}</span>
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
            {isBn
              ? 'ওয়েবসাইটে ঢোকার পাসওয়ার্ড, বায়ো, টেলিগ্রাম, হোয়াটসঅ্যাপ, ওয়েলপেপার এবং সব লেখা এখান থেকে পরিবর্তন করুন।'
              : 'Customize entry password, bio, Telegram, WhatsApp, wallpaper, logo visibility, and entry screen texts.'}
          </p>
        </div>
      </div>

      {/* 1. Entry Password Change */}
      <form
        onSubmit={handleChangeEntryPassword}
        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4 shadow-xs"
      >
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <KeyRound className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              {isBn ? 'প্রবেশ পাসওয়ার্ড পরিবর্তন' : 'Change Entry Password'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isBn
                ? 'সাইটে ঢোকার পাসওয়ার্ড এখান থেকে বদলালে সবাই নতুন পাসওয়ার্ড দিয়ে ঢুকবে।'
                : 'Updating the entry password applies across all visitors immediately.'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {isBn ? 'বর্তমান পাসওয়ার্ড' : 'Current Password'}
            </label>
            <div className="relative">
              <input
                type={showCurrentPass ? 'text' : 'password'}
                value={currentPass}
                onChange={(e) => {
                  setCurrentPass(e.target.value);
                  if (passErr) setPassErr(null);
                }}
                autoComplete="off"
                placeholder={isBn ? 'বর্তমান পাসওয়ার্ড' : 'Current password'}
                className="w-full px-3 py-2 pr-9 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={() => setShowCurrentPass((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                aria-label="Toggle current password"
              >
                {showCurrentPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {isBn ? 'নতুন পাসওয়ার্ড' : 'New Password'}
            </label>
            <div className="relative">
              <input
                type={showNewPass ? 'text' : 'password'}
                value={newPass}
                onChange={(e) => {
                  setNewPass(e.target.value);
                  if (passErr) setPassErr(null);
                }}
                autoComplete="off"
                placeholder={isBn ? 'নতুন পাসওয়ার্ড' : 'New password'}
                className="w-full px-3 py-2 pr-9 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={() => setShowNewPass((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                aria-label="Toggle new password"
              >
                {showNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {isBn ? 'পাসওয়ার্ড নিশ্চিত করুন' : 'Confirm Password'}
            </label>
            <input
              type={showNewPass ? 'text' : 'password'}
              value={confirmPass}
              onChange={(e) => {
                setConfirmPass(e.target.value);
                if (passErr) setPassErr(null);
              }}
              autoComplete="off"
              placeholder={isBn ? 'আবার লিখুন' : 'Repeat new password'}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
            />
          </div>
        </div>

        {passErr && (
          <div className="flex items-center gap-2 p-2.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-200">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{passErr}</span>
          </div>
        )}

        {passMsg && (
          <div className="flex items-center gap-2 p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-200">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{passMsg}</span>
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingPass}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{savingPass ? '...' : isBn ? 'পাসওয়ার্ড আপডেট করুন' : 'Update Entry Password'}</span>
          </button>
        </div>
      </form>

      {/* 1B. SADIYA — Daily Free Read Limit Counter & SEX Password Change */}
      <form
        onSubmit={handleChangeSexPassword}
        className="rounded-2xl border border-rose-200 dark:border-rose-800/80 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4 shadow-xs"
      >
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
            <Lock className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              {isBn
                ? 'SEX পাসওয়ার্ড ও দৈনিক ফ্রি রিড / রাইট লিমিট'
                : 'SEX Password & Daily Free Read / Write Limits'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isBn
                ? 'দৈনিক ফ্রি রিড (৫০,০০০) ও রাইট (২০,০০০) কোটা শেষ হওয়ার আগেই লাইভ হিসাব দেখুন এবং SEX পাসওয়ার্ড পরিবর্তন করুন।'
                : 'Track remaining daily free cloud read (50,000) and write (20,000) units live and change the SEX section password.'}
            </p>
          </div>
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

          const writeRemainingPct = Math.max(
            0,
            Math.min(100, Math.round((quotaStatus.writeRemaining / quotaStatus.writeLimit) * 100))
          );
          const isWriteEmpty = quotaStatus.writeRemaining <= 0 || quotaStatus.writeExhausted;
          const isWriteLow = !isWriteEmpty && writeRemainingPct <= 25;
          const writeBarColor = isWriteEmpty
            ? 'bg-red-500'
            : isWriteLow
            ? 'bg-amber-500'
            : 'bg-sky-500';

          return (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Daily Free Read Limit (50,000) */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-950/70 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                    <Database className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>{isBn ? 'দৈনিক ফ্রি রিড লিমিট' : 'Daily Free Read Limit'}</span>
                  </span>
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                    {remainingPct}%
                  </span>
                </div>

                <div className="flex items-baseline justify-between gap-2">
                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {isBn ? 'বাকি আছে' : 'Remaining'}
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
                      {isBn ? 'মোট লিমিট: ' : 'Total: '}
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        {quotaStatus.limit.toLocaleString('en-US')}
                      </span>
                    </div>
                    <div>
                      {isBn ? 'খরচ হয়েছে: ' : 'Used: '}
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
                    ? isBn
                      ? 'আজকের ফ্রি রিড লিমিট শেষ হয়েছে। আগামীকাল দৈনিক কোটা রিসেট হলেই আবার ৫০,০০০ পাওয়া যাবে।'
                      : 'Daily free read quota exhausted today. Resets automatically tomorrow.'
                    : isLow
                    ? isBn
                      ? 'সতর্কতা: দৈনিক ফ্রি রিড কোটা ২৫%-এর নিচে নেমে এসেছে।'
                      : 'Warning: Daily free read quota is below 25%.'
                    : isBn
                    ? 'প্রতিটি ক্লাউড রিডে বাকি সংখ্যা কমবে। প্রতিদিন রিসেট হয়।'
                    : 'Counts down on each cloud read and resets daily.'}
                </p>
              </div>

              {/* Daily Free Write Limit (20,000) */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-950/70 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                    <Database className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                    <span>{isBn ? 'দৈনিক ফ্রি রাইট কোটা' : 'Daily Free Write Quota'}</span>
                  </span>
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                    {writeRemainingPct}%
                  </span>
                </div>

                <div className="flex items-baseline justify-between gap-2">
                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {isBn ? 'বাকি আছে' : 'Remaining'}
                    </div>
                    <div
                      className={`text-2xl font-extrabold tabular-nums leading-tight ${
                        isWriteEmpty
                          ? 'text-red-600 dark:text-red-400'
                          : isWriteLow
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-sky-600 dark:text-sky-400'
                      }`}
                    >
                      {quotaStatus.writeRemaining.toLocaleString('en-US')}
                    </div>
                  </div>
                  <div className="text-right text-[11px] text-slate-500 dark:text-slate-400 tabular-nums space-y-0.5">
                    <div>
                      {isBn ? 'মোট লিমিট: ' : 'Total: '}
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        {quotaStatus.writeLimit.toLocaleString('en-US')}
                      </span>
                    </div>
                    <div>
                      {isBn ? 'খরচ হয়েছে: ' : 'Used: '}
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        {quotaStatus.writeUsed.toLocaleString('en-US')}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${writeBarColor}`}
                    style={{ width: `${writeRemainingPct}%` }}
                  />
                </div>

                <p
                  className={`text-[11px] leading-relaxed ${
                    isWriteEmpty
                      ? 'text-red-600 dark:text-red-400 font-medium'
                      : isWriteLow
                      ? 'text-amber-700 dark:text-amber-300 font-medium'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {isWriteEmpty
                    ? isBn
                      ? 'আজকের দৈনিক ফ্রি রাইট কোটা (২০,০০০) শেষ হয়েছে। নতুন পোস্ট/তথ্য আপনার ডিভাইসে নিরাপদভাবে সেভ থাকবে এবং আগামীকাল কোটা রিসেট হলে ক্লাউডে সিঙ্ক হবে।'
                      : 'Daily free write quota (20,000) reached today. Changes stay saved locally and sync once quota resets tomorrow.'
                    : isWriteLow
                    ? isBn
                      ? 'সতর্কতা: রাইট কোটা শেষের দিকে! বড় ফাইল/ভিডিও আপলোড করলে ২০,০০০ লিমিট দ্রুত শেষ হতে পারে।'
                      : 'Warning: Write quota is running low. Large uploads consume units rapidly.'
                    : isBn
                    ? 'প্রতি ১ KB ডেটা সেভ/আপলোডে হিসাব কমে (বড় ছবি/ভিডিওতে বেশি খরচ হয়)। প্রতিদিন রিসেট হয়।'
                    : 'Counts down per KB written (large media uses more units). Resets daily.'}
                </p>
              </div>
            </div>
          );
        })()}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {isBn ? 'বর্তমান SEX পাসওয়ার্ড' : 'Current SEX Password'}
            </label>
            <div className="relative">
              <input
                type={showSexCurrentPass ? 'text' : 'password'}
                value={sexCurrentPass}
                onChange={(e) => {
                  setSexCurrentPass(e.target.value);
                  if (sexPassErr) setSexPassErr(null);
                }}
                autoComplete="off"
                placeholder={isBn ? 'বর্তমান পাসওয়ার্ড' : 'Current password'}
                className="w-full px-3 py-2 pr-9 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/35 focus:border-rose-500"
              />
              <button
                type="button"
                onClick={() => setShowSexCurrentPass((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                aria-label="Toggle current SEX password"
              >
                {showSexCurrentPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {isBn ? 'নতুন SEX পাসওয়ার্ড' : 'New SEX Password'}
            </label>
            <div className="relative">
              <input
                type={showSexNewPass ? 'text' : 'password'}
                value={sexNewPass}
                onChange={(e) => {
                  setSexNewPass(e.target.value);
                  if (sexPassErr) setSexPassErr(null);
                }}
                autoComplete="off"
                placeholder={isBn ? 'নতুন পাসওয়ার্ড' : 'New password'}
                className="w-full px-3 py-2 pr-9 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/35 focus:border-rose-500"
              />
              <button
                type="button"
                onClick={() => setShowSexNewPass((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                aria-label="Toggle new SEX password"
              >
                {showSexNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {isBn ? 'নতুন পাসওয়ার্ড নিশ্চিত করুন' : 'Confirm New Password'}
            </label>
            <input
              type={showSexNewPass ? 'text' : 'password'}
              value={sexConfirmPass}
              onChange={(e) => {
                setSexConfirmPass(e.target.value);
                if (sexPassErr) setSexPassErr(null);
              }}
              autoComplete="off"
              placeholder={isBn ? 'আবার লিখুন' : 'Repeat new password'}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/35 focus:border-rose-500"
            />
          </div>
        </div>

        {sexPassErr && (
          <div className="flex items-center gap-2 p-2.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-200">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{sexPassErr}</span>
          </div>
        )}

        {sexPassMsg && (
          <div className="flex items-center gap-2 p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-200">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{sexPassMsg}</span>
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingSexPass}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>
              {savingSexPass ? '...' : isBn ? 'SEX পাসওয়ার্ড সেভ করুন' : 'Update SEX Password'}
            </span>
          </button>
        </div>
      </form>

      {/* 2. Bio, Social App Links, Texts, Logo & Entry Wallpaper */}
      <form onSubmit={handleSaveEntrySettings} className="space-y-6">
        {/* Bio & Social Links */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4 shadow-xs">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                {isBn ? 'বায়ো এবং ১০টি অ্যাপ লিংক / আইডি' : 'Entry Bio & Social App Links'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isBn
                  ? '২টি WhatsApp, ২টি Telegram, TikTok, Instagram, WeChat, Facebook, imo এবং Messenger এর আইডি/নম্বর যোগ করুন।'
                  : 'Add your numbers, IDs, or links for all 10 apps shown in the 5×2 launcher.'}
              </p>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {isBn ? 'বায়ো (নিচে দেখাবে)' : 'Bio Text (Bottom)'}
              </label>
              <span className="text-[11px] text-slate-400 dark:text-slate-500">{bio.length}/300</span>
            </div>
            <textarea
              rows={3}
              maxLength={300}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder={
                isBn
                  ? 'আপনার সম্পর্কে বা সাইটের বায়ো এখানে লিখুন...'
                  : 'Write a short bio displayed at the bottom of the entry page...'
              }
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <Megaphone className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0" />
                <span>
                  {isBn
                    ? 'নোটস বোর্ড / নোটিস (হোম পেজের মাঝখানে দেখাবে)'
                    : 'Notice Board (Shown between apps & bio)'}
                </span>
              </label>
              <div className="flex items-center gap-2">
                {noticeBoard.trim().length > 0 && (
                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={handleDeleteNoticeBoard}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-red-200 dark:border-red-800/80 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-900/60 text-[11px] font-semibold text-red-600 dark:text-red-300 transition-colors"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>{isBn ? 'নোটিস মুছুন' : 'Delete Notice'}</span>
                  </button>
                )}
                <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums">
                  {noticeBoard.length}/600
                </span>
              </div>
            </div>
            <textarea
              rows={3}
              maxLength={600}
              value={noticeBoard}
              onChange={(e) => setNoticeBoard(e.target.value)}
              placeholder={
                isBn
                  ? 'এখানে যেকোনো গুরুত্বপূর্ণ নোটিস বা ঘোষণা লিখুন... আপনি না মোছা পর্যন্ত স্থায়ী থাকবে।'
                  : 'Write an announcement or notice here... stays permanently until you delete it.'
              }
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
            />
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              {isBn
                ? 'সোশ্যাল মিডিয়া অ্যাপের নিচে এবং বায়োর উপরে মাঝখানে দেখাবে। আপনি না মুছলে হারিয়ে যাবে না।'
                : 'Shown centered below the social apps and above the bio. Stays visible until you delete it.'}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {SOCIAL_APPS.map((app) => {
              const valueMap = {
                whatsappUrl,
                telegramUrl,
                tiktokUrl,
                instagramUrl,
                wechatUrl,
                facebookUrl,
                imoUrl,
                messengerUrl,
                whatsappUrl2,
                telegramUrl2,
              };
              const setterMap = {
                whatsappUrl: setWhatsappUrl,
                telegramUrl: setTelegramUrl,
                tiktokUrl: setTiktokUrl,
                instagramUrl: setInstagramUrl,
                wechatUrl: setWechatUrl,
                facebookUrl: setFacebookUrl,
                imoUrl: setImoUrl,
                messengerUrl: setMessengerUrl,
                whatsappUrl2: setWhatsappUrl2,
                telegramUrl2: setTelegramUrl2,
              };
              return (
                <div key={app.id}>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    <span className="relative w-5 h-5 rounded-md overflow-hidden flex items-center justify-center shrink-0 shadow-xs ring-1 ring-slate-200 dark:ring-slate-700">
                      <SocialAppLogoSvg id={app.id} className="w-full h-full block" />
                    </span>
                    <span>{app.settingsLabel}</span>
                  </label>
                  <input
                    type="text"
                    value={valueMap[app.configKey]}
                    onChange={(e) => setterMap[app.configKey](e.target.value)}
                    placeholder={isBn ? app.placeholderBn : app.placeholderEn}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
                  />
                </div>
              );
            })}
          </div>

          <label className="flex items-center gap-2.5 cursor-pointer select-none pt-1">
            <input
              type="checkbox"
              checked={showSocialLinks}
              onChange={(e) => setShowSocialLinks(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-500"
            />
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
              {isBn
                ? 'প্রবেশ পেজে ৫×২ লাইনে ১০টি অ্যাপ লোগো দেখান'
                : 'Show all 10 app icons in a 5×2 grid on the entry page'}
            </span>
          </label>
        </div>

        {/* Texts & Logo */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4 shadow-xs">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <Type className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                {isBn ? 'প্রবেশ পেজের সব লেখা ও লোগো' : 'Entry Texts & Center Logo'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isBn
                  ? 'শিরোনাম, উপ-শিরোনাম, বাটনের লেখা এবং মাঝখানের খরগোশ লোগো নিয়ন্ত্রণ করুন।'
                  : 'Edit titles, prompt subtitle, unlock button label, and center logo visibility.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'উপরের ব্র্যান্ড নাম' : 'Top Header Brand'}
              </label>
              <input
                type="text"
                maxLength={80}
                value={headerTitle}
                onChange={(e) => setHeaderTitle(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'মূল শিরোনাম' : 'Main Title'}
              </label>
              <input
                type="text"
                maxLength={120}
                value={lockTitle}
                onChange={(e) => setLockTitle(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'উপ-শিরোনাম' : 'Subtitle Text'}
              </label>
              <input
                type="text"
                maxLength={240}
                value={lockDesc}
                onChange={(e) => setLockDesc(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'প্রবেশ লেখার টেক্সট' : 'Unlock Button Text'}
              </label>
              <input
                type="text"
                maxLength={60}
                value={unlockBtnText}
                onChange={(e) => setUnlockBtnText(e.target.value)}
                placeholder={isBn ? 'প্রবেশ করুন' : 'Enter'}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
              />
            </div>
          </div>

          <label className="flex items-center gap-2.5 cursor-pointer select-none pt-1">
            <input
              type="checkbox"
              checked={showLogo}
              onChange={(e) => setShowLogo(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-500"
            />
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
              {isBn ? 'পাসওয়ার্ডের উপরে খরগোশ লোগো দেখান' : 'Show center rabbit logo above title'}
            </span>
          </label>
        </div>

        {/* Wallpaper & Darkness */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-violet-50 dark:bg-violet-950/60 border border-violet-200 dark:border-violet-800 text-violet-600 dark:text-violet-400 flex items-center justify-center shrink-0">
                <ImagePlus className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  {isBn ? 'প্রবেশ পেজের ওয়েলপেপার' : 'Entry Screen Wallpaper'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {isBn
                    ? 'গ্যালারি থেকে নতুন ওয়েলপেপার ছবি দিন অথবা ডিফল্ট ওয়েলপেপার ব্যবহার করুন।'
                    : 'Upload a custom wallpaper image or reset to default.'}
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
            <div className="w-28 h-40 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-950 shrink-0 shadow-sm">
              <img
                src={wallpaperDataUrl || DEFAULT_GATE_WALLPAPER_URL}
                alt="Wallpaper Preview"
                className="w-full h-full object-cover object-center"
              />
            </div>

            <div className="flex-1 space-y-3 w-full">
              <input
                ref={wallpaperInputRef}
                type="file"
                accept="image/*"
                onChange={handleWallpaperPick}
                className="hidden"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => wallpaperInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors"
                >
                  <ImagePlus className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>{isBn ? 'গ্যালারি থেকে ওয়েলপেপার দিন' : 'Choose Wallpaper'}</span>
                </button>

                {wallpaperDataUrl && (
                  <button
                    type="button"
                    onClick={() => setWallpaperDataUrl(undefined)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{isBn ? 'আগের ওয়েলপেপারে ফিরুন' : 'Use Default Wallpaper'}</span>
                  </button>
                )}
              </div>

              <div>
                <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {isBn
                    ? `ওয়েলপেপার ডার্কনেস (${overlayOpacity}%)`
                    : `Wallpaper Dimming (${overlayOpacity}%)`}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {OVERLAY_STEPS.map((step) => (
                    <button
                      key={step}
                      type="button"
                      onClick={() => setOverlayOpacity(step)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                        overlayOpacity === step
                          ? 'bg-emerald-600 text-white'
                          : 'border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                      }`}
                    >
                      {step}%
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {settingsErr && (
          <div className="flex items-center gap-2 p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-200">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{settingsErr}</span>
          </div>
        )}

        {settingsMsg && (
          <div className="flex items-center gap-2 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-200">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{settingsMsg}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleResetVisuals}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{isBn ? 'লেখা ও ছবি ডিফল্ট করুন' : 'Reset Texts & Theme'}</span>
          </button>

          <button
            type="submit"
            disabled={savingSettings}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold transition-colors shadow-xs"
          >
            <Save className="w-4 h-4" />
            <span>
              {savingSettings
                ? '...'
                : isBn
                  ? 'সব পরিবর্তন সেভ ও লাইভ করুন'
                  : 'Save & Publish Changes'}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
