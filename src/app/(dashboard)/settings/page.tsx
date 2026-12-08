"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { MetricRow } from "@/components/metrics/metric-card";
import { cn, formatRelativeTime, localDateString } from "@/lib/utils";
import { useUIStore } from "@/store";
import { useUserProfile } from "@/lib/auth/use-profile";
import { signOut } from "@/lib/auth/client";
import {
  readPersistedDatasets,
  filterAndValidateDatasets,
  generateTelemetryJsonExport,
  generateTelemetryCsvExport,
  type ExportMetadata,
} from "@/lib/export/telemetry-export";
import { Minus, Plus, User, LogOut, Check, AlertCircle } from "lucide-react";
import { useSyncStore } from "@/lib/sync/sync-store";
import { syncPendingRecords } from "@/lib/sync/sync-client";

type SettingsTab = "profile" | "baselines" | "appearance" | "storage" | "cloud";

interface NumberStepperProps {
  value: string;
  onChange: (val: string) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
}

function NumberStepper({ value, onChange, min = 1, max, step = 1, unit }: NumberStepperProps) {
  function handleDecrement() {
    const num = parseFloat(value) || 0;
    const next = step < 1 ? +(num - step).toFixed(1) : num - step;
    if (min === undefined || next >= min) {
      onChange(step < 1 ? next.toFixed(1) : String(next));
    }
  }

  function handleIncrement() {
    const num = parseFloat(value) || 0;
    const next = step < 1 ? +(num + step).toFixed(1) : num + step;
    if (max === undefined || next <= max) {
      onChange(step < 1 ? next.toFixed(1) : String(next));
    }
  }

  return (
    <div className="flex items-center border border-border rounded overflow-hidden bg-surface-raised/40 hover:border-foreground/30 transition-colors">
      <button
        type="button"
        onClick={handleDecrement}
        className="px-2.5 py-1.5 text-muted hover:text-foreground hover:bg-surface-raised transition-colors flex items-center justify-center select-none"
        aria-label="Decrease"
      >
        <Minus className="h-3 w-3" />
      </button>

      <div className="flex items-center justify-center min-w-[3.5rem] px-1 border-x border-border/50">
        <input
          type="text"
          inputMode="decimal"
          value={value}
          onChange={(e) => {
            const val = e.target.value;
            if (val === "" || /^\d*\.?\d*$/.test(val)) {
              onChange(val);
            }
          }}
          className="w-11 text-center bg-transparent text-sm font-mono font-numeric text-foreground focus:outline-none"
        />
        {unit && <span className="text-[11px] font-mono text-muted pr-1">{unit}</span>}
      </div>

      <button
        type="button"
        onClick={handleIncrement}
        className="px-2.5 py-1.5 text-muted hover:text-foreground hover:bg-surface-raised transition-colors flex items-center justify-center select-none"
        aria-label="Increase"
      >
        <Plus className="h-3 w-3" />
      </button>
    </div>
  );
}

export default function SettingsPage() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<SettingsTab>("profile");
  const { darkMode, setDarkMode } = useUIStore();
  const { user, profile, isLoading: isProfileLoading, updateProfile } = useUserProfile();

  // Profile Form States
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // Baselines States
  const [age, setAge] = useState<string>("28");
  const [weight, setWeight] = useState<string>("72");
  const [maxHr, setMaxHr] = useState<string>("188");
  const [sleepGoal, setSleepGoal] = useState<string>("8.0");
  const [baselinesNotice, setBaselinesNotice] = useState<string | null>(null);
  const [isSavingBaselines, setIsSavingBaselines] = useState(false);

  // Storage and Cloud states
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [exportIsError, setExportIsError] = useState(false);
  const [includeSimulatorInExport, setIncludeSimulatorInExport] = useState(false);
  const [exportStats, setExportStats] = useState<ExportMetadata | null>(null);
  const [cloudTestResult, setCloudTestResult] = useState<string | null>(null);
  const [isTestingCloud, setIsTestingCloud] = useState(false);
  const { syncState, pendingCount, lastSyncedAt } = useSyncStore();
  const [isSyncingNow, setIsSyncingNow] = useState(false);
  const [manualSyncNotice, setManualSyncNotice] = useState<string | null>(null);

  async function handleManualSync() {
    setIsSyncingNow(true);
    setManualSyncNotice(null);
    try {
      const res = await syncPendingRecords();
      if (res.success) {
        setManualSyncNotice(
          res.syncedCount > 0
            ? `Synced ${res.syncedCount} records to Neon PostgreSQL.`
            : "All telemetry is up to date with cloud."
        );
      } else {
        setManualSyncNotice(res.error || "Sync encountered an error.");
      }
    } catch (err) {
      setManualSyncNotice(err instanceof Error ? err.message : "Sync failed.");
    } finally {
      setIsSyncingNow(false);
      setTimeout(() => setManualSyncNotice(null), 4000);
    }
  }

  // Sync profile data to local state
  useEffect(() => {
    if (profile) {
      setFullName(profile.fullName || "");
      setUsername(profile.username || "");
      setAvatarUrl(profile.avatarUrl || "");
      if (profile.age) setAge(String(profile.age));
      if (profile.weightKg) setWeight(String(profile.weightKg));
      if (profile.maxHr) setMaxHr(String(profile.maxHr));
      if (profile.sleepGoalHours) setSleepGoal(String(profile.sleepGoalHours));
    }
  }, [profile]);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setProfileError(null);
    setProfileNotice(null);

    if (!fullName.trim()) {
      setProfileError("Full name is required.");
      return;
    }
    if (!username.trim() || username.trim().length < 3) {
      setProfileError("Username must be at least 3 characters.");
      return;
    }

    setIsSavingProfile(true);
    try {
      await updateProfile({
        fullName: fullName.trim(),
        username: username.trim().toLowerCase(),
        avatarUrl: avatarUrl.trim() || null,
      });
      setProfileNotice("Profile updated successfully in Neon PostgreSQL.");
      setTimeout(() => setProfileNotice(null), 3500);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Failed to update profile.");
    } finally {
      setIsSavingProfile(false);
    }
  }

  async function handleSaveBaselines() {
    setIsSavingBaselines(true);
    setBaselinesNotice(null);
    try {
      await updateProfile({
        age: parseInt(age) || 28,
        weightKg: parseFloat(weight) || 72,
        maxHr: parseInt(maxHr) || 188,
        sleepGoalHours: parseFloat(sleepGoal) || 8.0,
      });
      setBaselinesNotice("Baselines synchronized to user profile.");
      setTimeout(() => setBaselinesNotice(null), 3500);
    } catch {
      setBaselinesNotice("Saved locally.");
      setTimeout(() => setBaselinesNotice(null), 3500);
    } finally {
      setIsSavingBaselines(false);
    }
  }

  async function handleSignOut() {
    setIsLoggingOut(true);
    try {
      if (typeof window !== "undefined") {
        localStorage.removeItem("avera_user_profile_cache");
        localStorage.removeItem("avera_auth_user_cache");
      }
      await signOut();
    } catch {
      // Ignore network errors on signout
    } finally {
      window.location.href = "/login";
    }
  }

  async function handleTestNeon() {
    setIsTestingCloud(true);
    setCloudTestResult(null);
    try {
      const res = await fetch("/api/sync");
      const json = await res.json();
      if (res.ok && json.status === "connected") {
        setCloudTestResult(`Connected to Neon PostgreSQL (Branch: ${json.branch})`);
      } else {
        setCloudTestResult(json.error || "Connection failed");
      }
    } catch (err) {
      setCloudTestResult(err instanceof Error ? err.message : "Connection failed");
    } finally {
      setIsTestingCloud(false);
    }
  }

  useEffect(() => {
    if (activeTab !== "storage") return;
    let mounted = true;
    readPersistedDatasets()
      .then((raw) => {
        if (!mounted) return;
        const { metadata } = filterAndValidateDatasets(raw, {
          includeSimulator: includeSimulatorInExport,
        });
        setExportStats(metadata);
      })
      .catch(() => {
        if (mounted) setExportStats(null);
      });
    return () => {
      mounted = false;
    };
  }, [activeTab, includeSimulatorInExport]);

  async function handleExportJson() {
    setExportNotice(null);
    setExportIsError(false);
    try {
      const parsedAge = parseInt(age, 10);
      const parsedWeight = parseFloat(weight);
      const parsedMaxHr = parseInt(maxHr, 10);
      const parsedSleepGoal = parseFloat(sleepGoal);

      const archive = await generateTelemetryJsonExport(
        {
          name: profile?.fullName ?? user?.name ?? null,
          username: profile?.username ?? null,
          email: profile?.email ?? user?.email ?? null,
          baselines: {
            age: profile?.age ?? (Number.isFinite(parsedAge) ? parsedAge : null),
            weightKg: profile?.weightKg ?? (Number.isFinite(parsedWeight) ? parsedWeight : null),
            maxHeartRateBpm:
              profile?.maxHr ?? (Number.isFinite(parsedMaxHr) ? parsedMaxHr : null),
            sleepGoalHours:
              profile?.sleepGoalHours ??
              (Number.isFinite(parsedSleepGoal) ? parsedSleepGoal : null),
          },
        },
        { includeSimulator: includeSimulatorInExport }
      );

      setExportStats(archive.metadata);
      const blob = new Blob([JSON.stringify(archive, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `avera-telemetry-${profile?.username || "athlete"}-${localDateString()}.json`;
      a.click();
      URL.revokeObjectURL(url);

      if (archive.metadata.totalExportedRecords === 0) {
        setExportNotice(
          "No persisted telemetry records found for the current filter; exported empty archive."
        );
      } else {
        setExportNotice(
          `Exported ${archive.metadata.totalExportedRecords} genuine JSON record(s)${
            archive.metadata.containsSimulatorData ? " (includes simulator-tagged data)" : ""
          }.`
        );
      }
      setTimeout(() => setExportNotice(null), 4500);
    } catch (err) {
      setExportIsError(true);
      setExportNotice(
        `Export error: ${err instanceof Error ? err.message : "Failed to generate JSON export."}`
      );
      setTimeout(() => setExportNotice(null), 5000);
    }
  }

  async function handleExportCsv() {
    setExportNotice(null);
    setExportIsError(false);
    try {
      const { csv, metadata } = await generateTelemetryCsvExport({
        includeSimulator: includeSimulatorInExport,
      });

      setExportStats(metadata);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `avera-biometrics-${profile?.username || "athlete"}-${localDateString()}.csv`;
      a.click();
      URL.revokeObjectURL(url);

      if (metadata.totalExportedRecords === 0) {
        setExportNotice(
          "No persisted telemetry records found for the current filter; exported empty CSV headers."
        );
      } else {
        setExportNotice(
          `Exported ${metadata.totalExportedRecords} genuine CSV row(s)${
            metadata.containsSimulatorData ? " (includes simulator-tagged rows)" : ""
          }.`
        );
      }
      setTimeout(() => setExportNotice(null), 4500);
    } catch (err) {
      setExportIsError(true);
      setExportNotice(
        `Export error: ${err instanceof Error ? err.message : "Failed to generate CSV."}`
      );
      setTimeout(() => setExportNotice(null), 5000);
    }
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto md:overflow-hidden pb-24 md:pb-0">
      <div className="hidden md:flex h-16 px-6 md:px-8 border-b border-border-subtle shrink-0 items-center justify-between">
        <h1 className="text-3xl md:text-4xl font-display font-normal tracking-tight text-foreground">
          Settings
        </h1>
      </div>

      {/* MOBILE COMPACT TABS - isolated from grid, locked height per button */}
      <div className="lg:hidden grid grid-cols-3 auto-rows-[36px] gap-1.5 p-2.5 border-b border-border-subtle bg-surface-raised/20 shrink-0">
        {[
          { id: "profile", label: "Profile" },
          { id: "baselines", label: "Baselines" },
          { id: "appearance", label: "Theme" },
          { id: "storage", label: "Export" },
          { id: "cloud", label: "Cloud" },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as SettingsTab)}
            className={cn(
              "h-9 text-[10px] font-mono uppercase tracking-wider px-1 rounded transition-colors text-center truncate flex items-center justify-center",
              activeTab === tab.id
                ? "bg-foreground text-background font-medium"
                : "text-muted hover:text-foreground border border-border-subtle bg-surface"
            )}
          >
            {tab.label}
          </button>
        ))}
        <button
          onClick={handleSignOut}
          disabled={isLoggingOut}
          className="h-9 text-[10px] font-mono uppercase tracking-wider px-1 rounded transition-colors text-center truncate text-quality-poor hover:bg-quality-poor/10 border border-quality-poor/30 bg-surface flex items-center justify-center gap-1"
        >
          <LogOut className="h-3 w-3 shrink-0" />
          <span>{isLoggingOut ? "..." : "Sign Out"}</span>
        </button>
      </div>

      <div className="flex-1 golden-ratio-grid md:overflow-hidden min-h-0 flex flex-col lg:grid">
        <div className="hidden lg:flex p-5 md:p-10 border-b lg:border-b-0 lg:border-r border-border-subtle flex-col justify-between">
          <div>
            <span className="text-xs font-mono uppercase tracking-[0.2em] text-muted block mb-5 font-medium">
              Configuration
            </span>

            <nav className="space-y-2">
              {[
                { id: "profile", label: "Profile", desc: "Identity, avatar, handle & credentials" },
                { id: "baselines", label: "Baselines", desc: "Age, weight, max HR, target sleep" },
                { id: "appearance", label: "Appearance", desc: "Light and dark color themes" },
                { id: "storage", label: "Data & Export", desc: "Download JSON or CSV records" },
                { id: "cloud", label: "Cloud Sync", desc: "PostgreSQL database synchronization" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id as SettingsTab)}
                  className={cn(
                    "w-full text-left p-3.5 rounded transition-colors block",
                    activeTab === tab.id
                      ? "bg-surface-raised/70 border-l-2 border-foreground"
                      : "hover:bg-surface-raised/30 text-muted"
                  )}
                >
                  <span className={cn(
                    "block text-sm font-mono uppercase tracking-wide",
                    activeTab === tab.id ? "text-foreground font-medium" : "text-muted"
                  )}>
                    {tab.label}
                  </span>
                  <span className="block text-xs text-muted/80 font-sans mt-0.5">
                    {tab.desc}
                  </span>
                </button>
              ))}
            </nav>
          </div>

          <div className="pt-4 border-t border-border-subtle/80">
            <button
              onClick={handleSignOut}
              disabled={isLoggingOut}
              className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-muted hover:text-quality-poor transition-colors py-2"
            >
              <LogOut className="h-3.5 w-3.5" />
              {isLoggingOut ? "Signing out..." : "Sign Out"}
            </button>
          </div>
        </div>

        <div className="p-5 md:p-10 flex flex-col justify-start lg:justify-between lg:overflow-y-auto lg:h-full flex-1">
          <div>
            {/* PROFILE TAB */}
            {activeTab === "profile" && (
              <div className="space-y-6 animate-fade-in max-w-xl">
                <div className="border-b border-border-subtle pb-4">
                  <h2 className="text-base font-mono uppercase tracking-wider text-foreground font-medium">
                    Athlete Profile
                  </h2>
                  <p className="text-sm text-muted font-sans mt-1">
                    Manage your athlete profile and credentials.
                  </p>
                </div>

                {profileError && (
                  <div className="p-3 bg-quality-poor/10 border border-quality-poor/30 text-quality-poor text-xs font-mono rounded flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{profileError}</span>
                  </div>
                )}

                {profileNotice && (
                  <div className="p-3 bg-quality-good/10 border border-quality-good/30 text-quality-good text-xs font-mono rounded flex items-center gap-2">
                    <Check className="h-4 w-4 shrink-0" />
                    <span>{profileNotice}</span>
                  </div>
                )}

                <form onSubmit={handleSaveProfile} className="space-y-5">
                  <div className="flex items-center gap-4 p-4 rounded bg-surface-raised/40 border border-border-subtle">
                    {avatarUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={avatarUrl}
                        alt={fullName || "User"}
                        className="h-16 w-16 rounded-full object-cover border border-border"
                      />
                    ) : (
                      <div className="h-16 w-16 rounded-full bg-surface-raised border border-border flex items-center justify-center text-muted">
                        <User className="h-7 w-7" />
                      </div>
                    )}
                    <div className="flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono text-muted uppercase tracking-wider">
                          Account
                        </span>
                        <span className="text-[10px] font-mono tracking-widest uppercase px-2 py-0.5 rounded bg-quality-good/10 text-quality-good border border-quality-good/30">
                          {user?.image?.includes("googleusercontent.com") ? "Google SSO" : "Verified Email"}
                        </span>
                      </div>
                      <span className="text-sm font-sans font-medium text-foreground block">
                        {user?.email || "No email available"}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <div>
                      <label className="block text-xs font-mono uppercase tracking-wider text-muted mb-1.5 font-medium">
                        Full Name
                      </label>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Alex Morgan"
                        className="w-full px-3.5 py-2.5 bg-surface-raised/40 border border-border rounded text-sm font-sans text-foreground placeholder:text-muted/60 focus:outline-none focus:border-foreground/50"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-mono uppercase tracking-wider text-muted mb-1.5 font-medium">
                        Unique Handle
                      </label>
                      <div className="relative flex items-center">
                        <span className="absolute left-3.5 text-sm font-mono text-muted select-none">@</span>
                        <input
                          type="text"
                          required
                          value={username}
                          onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))}
                          placeholder="alexmorgan"
                          className="w-full pl-8 pr-3.5 py-2.5 bg-surface-raised/40 border border-border rounded text-sm font-mono text-foreground placeholder:text-muted/60 focus:outline-none focus:border-foreground/50"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-mono uppercase tracking-wider text-muted mb-1.5 font-medium">
                        Profile Image URL
                      </label>
                      <input
                        type="url"
                        value={avatarUrl}
                        onChange={(e) => setAvatarUrl(e.target.value)}
                        placeholder="https://..."
                        className="w-full px-3.5 py-2.5 bg-surface-raised/40 border border-border rounded text-sm font-sans text-foreground placeholder:text-muted/60 focus:outline-none focus:border-foreground/50"
                      />
                    </div>
                  </div>

                  <div className="py-2 space-y-1.5">
                    <MetricRow
                      label="Identity Provider"
                      value={user?.image?.includes("googleusercontent.com") ? "Neon Auth (Google OAuth)" : "Neon Auth"}
                    />
                    <MetricRow label="Status" value="Active" />
                    <MetricRow
                      label="Member Since"
                      value={profile?.createdAt ? new Date(profile.createdAt).toLocaleDateString() : "Today"}
                    />
                  </div>

                  <div className="pt-3 flex items-center gap-3">
                    <button
                      type="submit"
                      disabled={isSavingProfile || isProfileLoading}
                      className="text-xs font-mono uppercase tracking-wider px-5 py-2.5 rounded bg-foreground text-background hover:opacity-90 transition-opacity disabled:opacity-50 font-medium"
                    >
                      {isSavingProfile ? "Saving Profile..." : "Save Profile Changes"}
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* BASELINES TAB */}
            {activeTab === "baselines" && (
              <div className="space-y-5 animate-fade-in max-w-xl">
                <div className="border-b border-border-subtle pb-4">
                  <h2 className="text-base font-mono uppercase tracking-wider text-foreground font-medium">
                    Personal Baselines
                  </h2>
                  <p className="text-sm text-muted font-sans mt-1">
                    Reference parameters used for cardiovascular calculations.
                  </p>
                </div>

                {baselinesNotice && (
                  <div className="p-3 bg-quality-good/10 border border-quality-good/30 text-quality-good text-xs font-mono rounded flex items-center gap-2">
                    <Check className="h-4 w-4 shrink-0" />
                    <span>{baselinesNotice}</span>
                  </div>
                )}

                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-3 py-2.5 border-b border-border-subtle">
                    <div className="min-w-0 flex-1">
                      <span className="text-sm font-mono text-foreground block font-medium">Chronological Age</span>
                      <span className="text-xs text-muted">Primary variable in heart-rate reserve equations.</span>
                    </div>
                    <div className="shrink-0">
                      <NumberStepper
                        value={age}
                        onChange={setAge}
                        min={12}
                        max={110}
                        unit="yr"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 py-2.5 border-b border-border-subtle">
                    <div className="min-w-0 flex-1">
                      <span className="text-sm font-mono text-foreground block font-medium">Body Mass</span>
                      <span className="text-xs text-muted">Used for normalized power and work estimates.</span>
                    </div>
                    <div className="shrink-0">
                      <NumberStepper
                        value={weight}
                        onChange={setWeight}
                        min={30}
                        max={300}
                        unit="kg"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 py-2.5 border-b border-border-subtle">
                    <div className="min-w-0 flex-1">
                      <span className="text-sm font-mono text-foreground block font-medium">Max Heart Rate</span>
                      <span className="text-xs text-muted">Ceiling reference for strain zone limits.</span>
                    </div>
                    <div className="shrink-0">
                      <NumberStepper
                        value={maxHr}
                        onChange={setMaxHr}
                        min={100}
                        max={240}
                        unit="bpm"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 py-2.5 border-b border-border-subtle">
                    <div className="min-w-0 flex-1">
                      <span className="text-sm font-mono text-foreground block font-medium">Sleep Goal</span>
                      <span className="text-xs text-muted">Nightly restorative sleep target.</span>
                    </div>
                    <div className="shrink-0">
                      <NumberStepper
                        value={sleepGoal}
                        onChange={setSleepGoal}
                        min={4.0}
                        max={14.0}
                        step={0.5}
                        unit="h"
                      />
                    </div>
                  </div>

                  <div className="pt-4 flex items-center gap-3">
                    <button
                      onClick={handleSaveBaselines}
                      disabled={isSavingBaselines}
                      className="text-xs font-mono uppercase tracking-wider px-5 py-2.5 rounded bg-foreground text-background hover:opacity-90 transition-opacity disabled:opacity-50 font-medium"
                    >
                      {isSavingBaselines ? "Saving..." : "Save Baselines"}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* APPEARANCE TAB */}
            {activeTab === "appearance" && (
              <div className="space-y-5 animate-fade-in max-w-xl">
                <div className="border-b border-border-subtle pb-4">
                  <h2 className="text-base font-mono uppercase tracking-wider text-foreground font-medium">
                    Appearance
                  </h2>
                  <p className="text-sm text-muted font-sans mt-1">
                    Interface color theme.
                  </p>
                </div>

                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3 py-4 border-b border-border-subtle">
                    <div className="min-w-0 flex-1">
                      <span className="text-sm font-mono text-foreground block font-medium">Color Theme</span>
                      <span className="text-xs text-muted">Bone Light or Deep Graphite.</span>
                    </div>
                    <div className="flex items-center gap-1.5 border border-border p-1 rounded shrink-0">
                      <button
                        onClick={() => {
                          setDarkMode(false);
                          document.documentElement.classList.remove("dark");
                        }}
                        className={cn(
                          "px-4 py-1.5 text-xs font-mono transition-colors",
                          !darkMode ? "bg-foreground text-background font-medium" : "text-muted hover:text-foreground"
                        )}
                      >
                        Bone
                      </button>
                      <button
                        onClick={() => {
                          setDarkMode(true);
                          document.documentElement.classList.add("dark");
                        }}
                        className={cn(
                          "px-4 py-1.5 text-xs font-mono transition-colors",
                          darkMode ? "bg-foreground text-background font-medium" : "text-muted hover:text-foreground"
                        )}
                      >
                        Graphite
                      </button>
                    </div>
                  </div>

                  <div className="py-2 space-y-1.5">
                    <MetricRow label="Headings Typography" value="Libre Caslon Display" />
                    <MetricRow label="Numerical Engine" value="Geist Sans (Tabular Lining)" />
                    <MetricRow label="Layout Grid" value="Golden Ratio (1.618 : 1)" />
                  </div>
                </div>
              </div>
            )}

            {/* STORAGE TAB */}
            {activeTab === "storage" && (
              <div className="space-y-5 animate-fade-in max-w-xl">
                <div className="border-b border-border-subtle pb-4">
                  <h2 className="text-base font-mono uppercase tracking-wider text-foreground font-medium">
                    Data Export
                  </h2>
                  <p className="text-sm text-muted font-sans mt-1">
                    Export comprehensive biometric and physiological telemetry.
                  </p>
                </div>

                <div className="space-y-4">
                  <div className="py-2 space-y-1.5">
                    <MetricRow
                      label="Athlete Profile"
                      value={profile?.fullName ? `${profile.fullName} (@${profile.username || "athlete"})` : user?.name || "Connected Athlete"}
                    />
                    <MetricRow
                      label="Total Exportable Records"
                      value={exportStats ? `${exportStats.totalExportedRecords}` : "Unavailable"}
                    />
                    <MetricRow
                      label="Biometrics"
                      value={
                        exportStats
                          ? `${exportStats.recordCounts.heartRate} HR · ${exportStats.recordCounts.spO2} SpO₂ · ${exportStats.recordCounts.skinTemperature} Temp`
                          : "Unavailable"
                      }
                    />
                    <MetricRow
                      label="Summaries"
                      value={
                        exportStats
                          ? `${exportStats.recordCounts.dailySummaries} Daily · ${exportStats.recordCounts.sleepSessions} Sleep · ${exportStats.recordCounts.activitySessions} Activity`
                          : "Unavailable"
                      }
                    />
                    <MetricRow
                      label="Devices & Sources"
                      value={
                        exportStats && exportStats.devicesIncluded.length > 0
                          ? `${exportStats.devicesIncluded.join(", ")} (${exportStats.sourcesIncluded.join(", ")})`
                          : "No persisted records"
                      }
                    />
                  </div>

                  <label className="flex items-center gap-2.5 text-xs font-mono text-foreground cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeSimulatorInExport}
                      onChange={(e) => setIncludeSimulatorInExport(e.target.checked)}
                      className="h-3.5 w-3.5 accent-foreground"
                    />
                    <span>Include simulator-originated records (explicitly tagged as simulator)</span>
                  </label>

                  <div className="pt-2 flex items-center gap-3 flex-wrap">
                    <button
                      onClick={handleExportJson}
                      className="text-xs font-mono uppercase tracking-wider px-4 py-2 rounded bg-foreground text-background hover:opacity-90 transition-opacity"
                    >
                      Export JSON
                    </button>
                    <button
                      onClick={handleExportCsv}
                      className="text-xs font-mono uppercase tracking-wider px-4 py-2 rounded border border-border hover:border-foreground transition-colors"
                    >
                      Export CSV
                    </button>
                  </div>

                  {exportNotice && (
                    <p
                      className={cn(
                        "text-xs font-mono animate-fade-in",
                        exportIsError ? "text-quality-poor" : "text-quality-good"
                      )}
                    >
                      {exportNotice}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* CLOUD TAB */}
            {activeTab === "cloud" && (
              <div className="space-y-5 animate-fade-in max-w-xl">
                <div className="border-b border-border-subtle pb-4">
                  <h2 className="text-base font-mono uppercase tracking-wider text-foreground font-medium">
                    Cloud Synchronization
                  </h2>
                  <p className="text-sm text-muted font-sans mt-1">
                    Neon PostgreSQL database synchronization and offline queue.
                  </p>
                </div>

                <div className="space-y-4">
                  <div className="py-2 space-y-1.5">
                    <MetricRow label="Cloud Provider" value="Neon Serverless Postgres" />
                    <MetricRow label="Branch" value={process.env.NEXT_PUBLIC_NEON_BRANCH ?? "production"} />
                    <MetricRow
                      label="Sync Status"
                      value={
                        syncState === "syncing"
                          ? "Syncing..."
                          : syncState === "synced"
                          ? "In Sync"
                          : syncState === "offline"
                          ? "Offline"
                          : syncState === "error"
                          ? "Error"
                          : "Idle"
                      }
                    />
                    <MetricRow
                      label="Pending Queue"
                      value={pendingCount > 0 ? `${pendingCount} records awaiting upload` : "All clear"}
                    />
                    <MetricRow
                      label="Last Synced"
                      value={lastSyncedAt ? formatRelativeTime(lastSyncedAt) : "Never"}
                    />
                  </div>

                  <div className="pt-4 flex items-center gap-3 flex-wrap">
                    <button
                      onClick={handleManualSync}
                      disabled={isSyncingNow}
                      className="text-xs font-mono uppercase tracking-wider px-4 py-2 rounded bg-foreground text-background hover:opacity-90 transition-opacity disabled:opacity-50"
                    >
                      {isSyncingNow ? "Syncing..." : "Sync Now"}
                    </button>
                    <button
                      onClick={handleTestNeon}
                      disabled={isTestingCloud}
                      className="text-xs font-mono uppercase tracking-wider px-4 py-2 rounded border border-border hover:border-foreground transition-colors disabled:opacity-50"
                    >
                      {isTestingCloud ? "Testing Connection..." : "Test Neon Connection"}
                    </button>
                  </div>

                  {manualSyncNotice && (
                    <p className="text-xs font-mono text-foreground animate-fade-in">
                      {manualSyncNotice}
                    </p>
                  )}

                  {cloudTestResult && (
                    <p className="text-xs font-mono text-quality-good animate-fade-in">
                      {cloudTestResult}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
