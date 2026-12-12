import { create } from "zustand";
import type {
  DeviceState,
  DeviceInfo,
  DeviceDiagnostics,
  DeviceRuntimeConfig,
} from "@/lib/contracts/device";
import type {
  HeartRateRecord,
  PulseIntervalRecord,
  HrvMetrics,
  DataSource,
} from "@/lib/contracts/measurement";
import type { SimulatorScenario } from "@/lib/simulator/scenarios";
import type { SensorErrorData } from "@/lib/devices/types";

export interface BleReconnectNotice {
  deviceId: string;
  reason: "permission-not-persisted" | "out-of-range";
}

interface DeviceStore {
  deviceState: DeviceState;
  deviceInfo: DeviceInfo | null;
  deviceDiagnostics: DeviceDiagnostics | null;
  deviceConfig: DeviceRuntimeConfig | null;
  bleReconnectNotice: BleReconnectNotice | null;
  scenario: SimulatorScenario;
  isStreaming: boolean;
  setDeviceState: (state: DeviceState) => void;
  setDeviceInfo: (info: DeviceInfo | null) => void;
  setDeviceDiagnostics: (diag: DeviceDiagnostics | null) => void;
  setDeviceConfig: (cfg: DeviceRuntimeConfig | null) => void;
  setBleReconnectNotice: (notice: BleReconnectNotice | null) => void;
  setScenario: (scenario: SimulatorScenario) => void;
  setStreaming: (streaming: boolean) => void;
}

export const useDeviceStore = create<DeviceStore>((set) => ({
  deviceState: {
    deviceId: "",
    connectionState: "disconnected",
    battery: null,
    lastSyncAt: null,
    isSimulated: false,
    errorMessage: null,
    transport: null,
  },
  deviceInfo: null,
  deviceDiagnostics: null,
  deviceConfig: null,
  bleReconnectNotice: null,
  scenario: "resting",
  isStreaming: false,
  setDeviceState: (deviceState) => set({ deviceState }),
  setDeviceInfo: (deviceInfo) => set({ deviceInfo }),
  setDeviceDiagnostics: (deviceDiagnostics) => set({ deviceDiagnostics }),
  setDeviceConfig: (deviceConfig) => set({ deviceConfig }),
  setBleReconnectNotice: (bleReconnectNotice) => set({ bleReconnectNotice }),
  setScenario: (scenario) => set({ scenario }),
  setStreaming: (isStreaming) => set({ isStreaming }),
}));

export interface LiveMetricMeta {
  source?: DataSource;
  timestamp?: number;
  deviceId?: string;
}

interface MetricsStore {
  recentHeartRate: HeartRateRecord[];
  recentPulseIntervals: PulseIntervalRecord[];
  recentHrv: HrvMetrics[];
  liveDeviceId: string | null;
  liveSource: DataSource | null;
  liveHr: number | null;
  liveHrAt: number | null;
  liveHrSource: DataSource | null;
  liveHrConfidence: number | null;
  liveSpO2: number | null;
  liveSpO2At: number | null;
  liveSpO2Source: DataSource | null;
  liveSpO2Confidence: number | null;
  liveSkinTemp: number | null;
  liveSkinTempAt: number | null;
  liveSkinTempSource: DataSource | null;
  liveAmbientTemp: number | null;
  liveAmbientTempAt: number | null;
  sensorError: SensorErrorData | null;
  liveMotionStatus: "Still" | "Active" | null;
  liveMotionAt: number | null;
  liveSteps: number | null;
  liveStepsAt: number | null;
  liveActivityLevel: "sedentary" | "light" | "moderate" | "vigorous" | null;
  liveFingerDetected: boolean | null;
  liveSignalQuality: "excellent" | "good" | "fair" | "poor" | "invalid";
  livePrv: number | null;
  livePrvAt: number | null;
  livePrvSource: DataSource | null;
  addHeartRate: (record: HeartRateRecord) => void;
  addPulseInterval: (record: PulseIntervalRecord) => void;
  addHrv: (hrv: HrvMetrics) => void;
  setLiveHr: (bpm: number | null, confidence?: number | null, meta?: LiveMetricMeta) => void;
  setLiveSpO2: (spO2: number | null, confidence?: number | null, meta?: LiveMetricMeta) => void;
  setLiveSkinTemp: (temp: number | null, meta?: LiveMetricMeta) => void;
  setLiveAmbientTemp: (temp: number | null, meta?: LiveMetricMeta) => void;
  setSensorError: (error: SensorErrorData | null) => void;
  setLiveMotionStatus: (status: "Still" | "Active" | null, meta?: LiveMetricMeta) => void;
  setLiveSteps: (steps: number | null, meta?: LiveMetricMeta) => void;
  setLiveActivityLevel: (
    level: "sedentary" | "light" | "moderate" | "vigorous" | null
  ) => void;
  setLiveFingerDetected: (detected: boolean | null) => void;
  setLiveSignalQuality: (quality: "excellent" | "good" | "fair" | "poor" | "invalid") => void;
  setLivePrv: (prv: number | null, meta?: LiveMetricMeta) => void;
  clear: () => void;
}

const MAX_LIVE_RECORDS = 300;

function validFiniteOrNull(v: number | null): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export const useMetricsStore = create<MetricsStore>((set) => ({
  recentHeartRate: [],
  recentPulseIntervals: [],
  recentHrv: [],
  liveDeviceId: null,
  liveSource: null,
  liveHr: null,
  liveHrAt: null,
  liveHrSource: null,
  liveHrConfidence: null,
  liveSpO2: null,
  liveSpO2At: null,
  liveSpO2Source: null,
  liveSpO2Confidence: null,
  liveSkinTemp: null,
  liveSkinTempAt: null,
  liveSkinTempSource: null,
  liveAmbientTemp: null,
  liveAmbientTempAt: null,
  sensorError: null,
  liveMotionStatus: null,
  liveMotionAt: null,
  liveSteps: null,
  liveStepsAt: null,
  liveActivityLevel: null,
  liveFingerDetected: null,
  liveSignalQuality: "invalid",
  livePrv: null,
  livePrvAt: null,
  livePrvSource: null,

  addHeartRate: (record) =>
    set((state) => {
      if (!Number.isFinite(record.bpm) || !Number.isFinite(record.timestamp)) {
        return state;
      }
      return {
        recentHeartRate: [...state.recentHeartRate, record].slice(-MAX_LIVE_RECORDS),
        liveDeviceId: record.deviceId,
        liveSource: record.source,
        liveHr: record.bpm,
        liveHrAt: record.timestamp,
        liveHrSource: record.source,
        liveHrConfidence: record.confidence ?? state.liveHrConfidence,
        liveSignalQuality: record.quality ?? state.liveSignalQuality,
      };
    }),

  addPulseInterval: (record) =>
    set((state) => {
      if (!Number.isFinite(record.intervalMs) || !Number.isFinite(record.timestamp)) {
        return state;
      }
      return {
        recentPulseIntervals: [...state.recentPulseIntervals, record].slice(-MAX_LIVE_RECORDS),
        liveDeviceId: record.deviceId,
        liveSource: record.source,
      };
    }),

  addHrv: (hrv) =>
    set((state) => ({
      recentHrv: [...state.recentHrv, hrv].slice(-50),
      livePrv: validFiniteOrNull(hrv.rmssd),
      livePrvAt: hrv.windowEndMs,
      livePrvSource: hrv.source,
      liveSource: hrv.source,
    })),

  setLiveHr: (rawBpm, confidence, meta) =>
    set((state) => {
      const bpm = validFiniteOrNull(rawBpm);
      return {
        liveHr: bpm,
        liveHrAt: bpm !== null ? meta?.timestamp ?? Date.now() : null,
        liveHrSource: bpm !== null ? meta?.source ?? state.liveSource : null,
        liveDeviceId: meta?.deviceId ?? state.liveDeviceId,
        liveSource: meta?.source ?? state.liveSource,
        liveHrConfidence: confidence !== undefined ? confidence : state.liveHrConfidence,
      };
    }),

  setLiveSpO2: (rawSpO2, confidence, meta) =>
    set((state) => {
      const spO2 = validFiniteOrNull(rawSpO2);
      return {
        liveSpO2: spO2,
        liveSpO2At: spO2 !== null ? meta?.timestamp ?? Date.now() : null,
        liveSpO2Source: spO2 !== null ? meta?.source ?? state.liveSource : null,
        liveDeviceId: meta?.deviceId ?? state.liveDeviceId,
        liveSource: meta?.source ?? state.liveSource,
        liveSpO2Confidence:
          confidence !== undefined ? confidence : state.liveSpO2Confidence,
      };
    }),

  setLiveSkinTemp: (rawTemp, meta) =>
    set((state) => {
      const temp = validFiniteOrNull(rawTemp);
      return {
        liveSkinTemp: temp,
        liveSkinTempAt: temp !== null ? meta?.timestamp ?? Date.now() : null,
        liveSkinTempSource: temp !== null ? meta?.source ?? state.liveSource : null,
        liveDeviceId: meta?.deviceId ?? state.liveDeviceId,
        liveSource: meta?.source ?? state.liveSource,
      };
    }),

  setLiveAmbientTemp: (rawTemp, meta) =>
    set(() => {
      const temp = validFiniteOrNull(rawTemp);
      return {
        liveAmbientTemp: temp,
        liveAmbientTempAt: temp !== null ? meta?.timestamp ?? Date.now() : null,
      };
    }),

  setSensorError: (sensorError) => set({ sensorError }),

  setLiveMotionStatus: (liveMotionStatus, meta) =>
    set((state) => ({
      liveMotionStatus,
      liveMotionAt: liveMotionStatus !== null ? meta?.timestamp ?? Date.now() : null,
      liveDeviceId: meta?.deviceId ?? state.liveDeviceId,
      liveSource: meta?.source ?? state.liveSource,
    })),

  setLiveSteps: (rawSteps, meta) =>
    set((state) => {
      const liveSteps = validFiniteOrNull(rawSteps);
      return {
        liveSteps,
        liveStepsAt: liveSteps !== null ? meta?.timestamp ?? Date.now() : null,
        liveDeviceId: meta?.deviceId ?? state.liveDeviceId,
        liveSource: meta?.source ?? state.liveSource,
      };
    }),

  setLiveActivityLevel: (liveActivityLevel) => set({ liveActivityLevel }),
  setLiveFingerDetected: (liveFingerDetected) => set({ liveFingerDetected }),
  setLiveSignalQuality: (liveSignalQuality) => set({ liveSignalQuality }),

  setLivePrv: (rawPrv, meta) =>
    set((state) => {
      const livePrv = validFiniteOrNull(rawPrv);
      return {
        livePrv,
        livePrvAt: livePrv !== null ? meta?.timestamp ?? Date.now() : null,
        livePrvSource: livePrv !== null ? meta?.source ?? state.liveSource : null,
        liveDeviceId: meta?.deviceId ?? state.liveDeviceId,
        liveSource: meta?.source ?? state.liveSource,
      };
    }),

  clear: () =>
    set({
      recentHeartRate: [],
      recentPulseIntervals: [],
      recentHrv: [],
      liveDeviceId: null,
      liveSource: null,
      liveHr: null,
      liveHrAt: null,
      liveHrSource: null,
      liveHrConfidence: null,
      liveSpO2: null,
      liveSpO2At: null,
      liveSpO2Source: null,
      liveSpO2Confidence: null,
      liveSkinTemp: null,
      liveSkinTempAt: null,
      liveSkinTempSource: null,
      liveAmbientTemp: null,
      liveAmbientTempAt: null,
      sensorError: null,
      liveMotionStatus: null,
      liveMotionAt: null,
      liveSteps: null,
      liveStepsAt: null,
      liveActivityLevel: null,
      liveFingerDetected: null,
      liveSignalQuality: "invalid",
      livePrv: null,
      livePrvAt: null,
      livePrvSource: null,
    }),
}));

export const THEME_STORAGE_KEY = "avera_theme";

interface UIStore {
  sidebarCollapsed: boolean;
  darkMode: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setDarkMode: (dark: boolean) => void;
  toggleSidebar: () => void;
}

export const useUIStore = create<UIStore>((set) => ({
  sidebarCollapsed: false,
  darkMode: false,
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  setDarkMode: (darkMode) => {
    if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("dark", darkMode);
    }
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, darkMode ? "dark" : "light");
      } catch {
        // Ignore storage quota/security errors
      }
    }
    set({ darkMode });
  },
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
}));
