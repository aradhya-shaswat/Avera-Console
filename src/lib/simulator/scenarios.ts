import type { DeviceEvent } from "@/lib/devices/adapter";
import { generateId } from "@/lib/utils";

export type SimulatorScenario =
  | "resting"
  | "exercising"
  | "sleeping"
  | "motion_artifact"
  | "poor_contact"
  | "disconnected";

let _seed = 42;

function seededRandom(): number {
  _seed = (_seed * 9301 + 49297) % 233280;
  return _seed / 233280;
}

function jitter(base: number, range: number): number {
  return base + (seededRandom() - 0.5) * 2 * range;
}

function generateHeartRate(scenario: SimulatorScenario): number {
  switch (scenario) {
    case "resting":
      return Math.round(jitter(62, 4)); // 55–70 bpm
    case "exercising":
      return Math.round(jitter(152, 12)); // 140–165 bpm
    case "sleeping":
      return Math.round(jitter(50, 5)); // 45–55 bpm
    case "motion_artifact":
      return Math.round(jitter(75, 20));
    case "poor_contact":
      return Math.round(jitter(65, 30));
    case "disconnected":
      return 0;
  }
}

function generatePulseInterval(bpm: number): number {
  if (bpm <= 0) return 0;
  const base = 60000 / bpm;
  return Math.round(jitter(base, base * 0.04));
}

function generatePpgChannels(
  scenario: SimulatorScenario,
  bpm: number,
  timeOffsetMs: number = 0
): { red: number; infrared: number } {
  const noise =
    scenario === "motion_artifact" ? 8000 : scenario === "exercising" ? 400 : 150;

  if (scenario === "poor_contact") {
    const IR_DC = 15000;
    const RED_DC = 11000;
    return {
      infrared: Math.max(0, IR_DC + jitter(0, noise)),
      red: Math.max(0, RED_DC + jitter(0, noise * 0.8)),
    };
  }

  const IR_DC = 85000;
  const RED_DC = 65000;
  const IR_AC_amplitude = scenario === "exercising" ? 3000 : 1800;
  const RED_AC_amplitude = IR_AC_amplitude * 0.65; // red/IR ratio ~0.65 -> ~98% SpO2

  const periodMs = 60000 / (bpm || 60);
  const phase = (((Date.now() + timeOffsetMs) % periodMs) / periodMs) * Math.PI * 2;

  // Add realistic dicrotic notch to optical PPG pulse
  const fundamental = Math.sin(phase);
  const dicrotic = 0.35 * Math.sin(2 * phase + 0.6);
  const wave = fundamental + dicrotic;

  const infrared = IR_DC + IR_AC_amplitude * wave + jitter(0, noise);
  const red = RED_DC + RED_AC_amplitude * wave + jitter(0, noise * 0.8);

  return {
    infrared: Math.max(0, Math.round(infrared)),
    red: Math.max(0, Math.round(red)),
  };
}

function generateSkinTemperature(scenario: SimulatorScenario): number {
  const SKIN_TEMP_BASELINE = 33.0;

  let delta: number;
  switch (scenario) {
    case "exercising":
      delta = jitter(1.75, 0.75); // +1.0 to +2.5 °C (vasodilation)
      break;
    case "sleeping":
      delta = jitter(-0.75, 0.25); // -0.5 to -1.0 °C (peripheral cooling)
      break;
    case "resting":
      delta = jitter(0, 0.3);
      break;
    default:
      delta = 0;
  }

  return Math.round((SKIN_TEMP_BASELINE + delta) * 10) / 10;
}

export function generateSimulatedSession(
  scenario: SimulatorScenario,
  deviceId: string
): DeviceEvent[] {
  if (scenario === "disconnected") return [];

  const now = Date.now();
  const baseRecord = {
    id: generateId(),
    timestamp: now,
    deviceId,
    source: "simulator" as const,
    algorithmVersion: "1.0.0",
  };

  const bpm = generateHeartRate(scenario);
  const intervalMs = generatePulseInterval(bpm);
  const { red, infrared } = generatePpgChannels(scenario, bpm);

  const heartRateQuality =
    scenario === "poor_contact"
      ? "invalid"
      : scenario === "motion_artifact"
      ? "poor"
      : scenario === "exercising"
      ? "fair"
      : "good";

  const events: DeviceEvent[] = [
    {
      type: "heart_rate",
      data: {
        ...baseRecord,
        id: generateId(),
        bpm,
        quality: heartRateQuality,
        confidence:
          scenario === "poor_contact"
            ? 0.3
            : scenario === "motion_artifact"
            ? 0.55
            : 0.92,
      },
    },
    {
      type: "imu_sample",
      data: {
        ...baseRecord,
        id: generateId(),
        accelX:
          scenario === "motion_artifact"
            ? jitter(0, 3)
            : scenario === "exercising"
            ? jitter(0, 1.5)
            : scenario === "sleeping"
            ? jitter(0, 0.03)
            : jitter(0, 0.05),
        accelY:
          scenario === "motion_artifact"
            ? jitter(0, 3)
            : scenario === "exercising"
            ? jitter(0.98, 1.5)
            : scenario === "sleeping"
            ? jitter(0.98, 0.03)
            : jitter(0.98, 0.05),
        accelZ:
          scenario === "motion_artifact"
            ? jitter(0, 3)
            : scenario === "exercising"
            ? jitter(0, 1.5)
            : scenario === "sleeping"
            ? jitter(0, 0.03)
            : jitter(0, 0.05),
        sampleRateHz: 50, 
      },
    },
  ];

  // Emit 10 PPG samples across the interval for smooth waveform rendering
  for (let i = 0; i < 10; i++) {
    const sampleOffset = - (9 - i) * 100;
    const channels = generatePpgChannels(scenario, bpm, sampleOffset);
    events.push({
      type: "ppg_sample",
      data: {
        ...baseRecord,
        id: generateId(),
        timestamp: now + sampleOffset,
        green: 0,
        red: channels.red,
        infrared: channels.infrared,
        sampleRateHz: 50,
      },
    });
  }

  if (intervalMs > 0) {
    events.push({
      type: "pulse_interval",
      data: {
        ...baseRecord,
        id: generateId(),
        intervalMs,
        rrIntervalMs: intervalMs,
        artifactFlag:
          (scenario === "motion_artifact" || scenario === "exercising") &&
          seededRandom() > 0.7,
      },
    });
  }

  const spo2Base =
    scenario === "poor_contact"
      ? 91
      : scenario === "motion_artifact"
      ? 94
      : scenario === "exercising"
      ? 96
      : 98;
  events.push({
    type: "spo2",
    data: {
      ...baseRecord,
      id: generateId(),
      percent: Math.min(100, Math.max(80, Math.round(jitter(spo2Base, 0.8)))),
      isEstimate: true,
      confidence:
        scenario === "poor_contact"
          ? 0.4
          : scenario === "motion_artifact"
          ? 0.55
          : 0.92,
      quality:
        scenario === "poor_contact"
          ? "invalid"
          : scenario === "motion_artifact"
          ? "poor"
          : "good",
    },
  });

  const celsius = generateSkinTemperature(scenario);
  const SKIN_TEMP_BASELINE = 33.0;
  events.push({
    type: "skin_temperature",
    data: {
      ...baseRecord,
      id: generateId(),
      celsius,
      deviationFromBaseline: Math.round((celsius - SKIN_TEMP_BASELINE) * 10) / 10,
      skinTempBaseline: SKIN_TEMP_BASELINE,
      isEstimate: false,
    },
  });

  return events;
}

export function generateHistoricalHeartRate(
  startMs: number,
  durationMinutes: number,
  scenario: SimulatorScenario = "resting"
): { timestamp: number; bpm: number }[] {
  const result: { timestamp: number; bpm: number }[] = [];
  const intervalMs = 60000;
  for (let t = startMs; t < startMs + durationMinutes * 60000; t += intervalMs) {
    result.push({
      timestamp: t,
      bpm: generateHeartRate(scenario),
    });
  }
  return result;
}

export function generateHistoricalPrvRmssd(
  days: number,
  baseRmssd: number = 55
): { date: string; rmssd: number }[] {
  const result: { date: string; rmssd: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(Date.now() - i * 86400000);
    result.push({
      date: date.toISOString().split("T")[0],
      rmssd: Math.max(20, Math.round(jitter(baseRmssd, 12) * 10) / 10),
    });
  }
  return result;
}

/** @deprecated use generateHistoricalPrvRmssd */
export const generateHistoricalHrvRmssd = generateHistoricalPrvRmssd;
