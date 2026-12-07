import { db } from "@/lib/db/client/dexie";
import type { DeviceEvent } from "@/lib/devices/adapter";
import {
  HeartRateRecordSchema,
  PulseIntervalRecordSchema,
  SkinTemperatureRecordSchema,
  SpO2RecordSchema,
  type HeartRateRecord,
  type PulseIntervalRecord,
  type SkinTemperatureRecord,
  type AmbientTemperatureRecord,
  type SpO2Record,
  type ImuSample,
} from "@/lib/contracts/measurement";
import type { SyncRecord } from "@/lib/contracts/sync";
import { isSimulatorOrigin } from "@/lib/contracts/provenance";
import { generateId } from "@/lib/utils";
import { aggregateDailyMetrics } from "./daily-aggregator";

const FLUSH_INTERVAL_MS = 3000;
const AGGREGATION_INTERVAL_MS = 15000;
const BATCH_SIZE_THRESHOLD = 25;
const MAX_PENDING_RAM_PER_QUEUE = 5000;

function pushBounded<T>(queue: T[], item: T): void {
  queue.push(item);
  if (queue.length > MAX_PENDING_RAM_PER_QUEUE) {
    queue.shift();
  }
}

function capQueue<T>(queue: T[]): T[] {
  return queue.length > MAX_PENDING_RAM_PER_QUEUE
    ? queue.slice(-MAX_PENDING_RAM_PER_QUEUE)
    : queue;
}

export class TelemetryFlusher {
  private hrQueue: HeartRateRecord[] = [];
  private piQueue: PulseIntervalRecord[] = [];
  private tempQueue: SkinTemperatureRecord[] = [];
  private ambientTempQueue: AmbientTemperatureRecord[] = [];
  private spo2Queue: SpO2Record[] = [];
  private imuQueue: ImuSample[] = [];

  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private aggregationTimer: ReturnType<typeof setInterval> | null = null;
  private isFlushing = false;
  private currentDeviceId: string = "AVERA-ARM-01";
  private imuSampleCounter = 0;
  private lastPersistenceError: string | null = null;
  private pageHideHandler: (() => void) | null = null;

  setDeviceId(deviceId: string): void {
    if (deviceId) {
      this.currentDeviceId = deviceId;
    }
  }

  getLastPersistenceError(): string | null {
    return this.lastPersistenceError;
  }

  start(deviceId: string = "AVERA-ARM-01"): void {
    this.currentDeviceId = deviceId;
    if (this.flushTimer) return;

    this.flushTimer = setInterval(() => {
      this.flush().catch((err) => {
        console.error("Background telemetry flush failed:", err);
      });
    }, FLUSH_INTERVAL_MS);

    this.aggregationTimer = setInterval(() => {
      aggregateDailyMetrics(this.currentDeviceId).catch((err) => {
        console.error("Background daily aggregation failed:", err);
      });
    }, AGGREGATION_INTERVAL_MS);

    if (typeof window !== "undefined" && !this.pageHideHandler) {
      this.pageHideHandler = () => {
        void this.flush().catch((err) => {
          console.error("Telemetry flush on pagehide failed:", err);
        });
      };
      window.addEventListener("pagehide", this.pageHideHandler);
    }
  }

  async stop(): Promise<void> {
    if (typeof window !== "undefined" && this.pageHideHandler) {
      window.removeEventListener("pagehide", this.pageHideHandler);
      this.pageHideHandler = null;
    }
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.aggregationTimer) {
      clearInterval(this.aggregationTimer);
      this.aggregationTimer = null;
    }

    await this.flush().catch((err) => {
      console.error("Telemetry flush on stop failed:", err);
    });
    await aggregateDailyMetrics(this.currentDeviceId).catch((err) => {
      console.error("Daily aggregation on stop failed:", err);
    });
  }

  private isValidLocalRecord(
    type: "heart_rate" | "pulse_interval" | "skin_temperature" | "spo2",
    record: Record<string, unknown>
  ): boolean {
    const ts = record.timestamp;
    if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) {
      this.lastPersistenceError = `Dropped invalid ${type} record: Missing or invalid timestamp`;
      console.warn(this.lastPersistenceError);
      return false;
    }

    const schema =
      type === "heart_rate"
        ? HeartRateRecordSchema
        : type === "pulse_interval"
        ? PulseIntervalRecordSchema
        : type === "skin_temperature"
        ? SkinTemperatureRecordSchema
        : SpO2RecordSchema;

    const result = schema.safeParse(record);
    if (!result.success) {
      this.lastPersistenceError = `Dropped invalid ${type} record: ${result.error.issues[0]?.message ?? "Validation failed"}`;
      console.warn(this.lastPersistenceError);
      return false;
    }
    return true;
  }

  ingest(event: DeviceEvent): void {
    if (event.type === "heart_rate") {
      if (this.isValidLocalRecord("heart_rate", event.data)) {
        pushBounded(this.hrQueue, event.data);
      }
    } else if (event.type === "pulse_interval") {
      if (this.isValidLocalRecord("pulse_interval", event.data)) {
        pushBounded(this.piQueue, event.data);
      }
    } else if (event.type === "skin_temperature") {
      if (this.isValidLocalRecord("skin_temperature", event.data)) {
        pushBounded(this.tempQueue, event.data);
      }
    } else if (event.type === "ambient_temperature") {
      const d = event.data;
      if (
        Number.isFinite(d.timestamp) &&
        d.timestamp > 0 &&
        Number.isFinite(d.celsius) &&
        d.celsius >= 0 &&
        d.celsius <= 50
      ) {
        pushBounded(this.ambientTempQueue, d);
      }
    } else if (event.type === "spo2") {
      if (this.isValidLocalRecord("spo2", event.data)) {
        pushBounded(this.spo2Queue, event.data);
      }
    } else if (event.type === "imu_sample") {
      const d = event.data;
      if (
        Number.isFinite(d.timestamp) &&
        d.timestamp > 0 &&
        Number.isFinite(d.accelX) &&
        Number.isFinite(d.accelY) &&
        Number.isFinite(d.accelZ)
      ) {
        if (this.imuSampleCounter % 5 === 0) {
          const rawRate = Number.isFinite(d.sampleRateHz) && d.sampleRateHz > 0 ? d.sampleRateHz : 50;
          const downsampledRate = Math.max(1, Math.round(rawRate / 5));
          pushBounded(this.imuQueue, {
            ...d,
            sampleRateHz: downsampledRate,
          });
        }
        this.imuSampleCounter++;
      }
    }

    const totalQueued =
      this.hrQueue.length +
      this.piQueue.length +
      this.tempQueue.length +
      this.ambientTempQueue.length +
      this.spo2Queue.length;

    if (totalQueued >= BATCH_SIZE_THRESHOLD) {
      this.flush().catch((err) => {
        console.error("Threshold telemetry flush failed:", err);
      });
    }
  }

  async flush(): Promise<void> {
    if (this.isFlushing || typeof indexedDB === "undefined") return;

    const hrToFlush = [...this.hrQueue];
    const piToFlush = [...this.piQueue];
    const tempToFlush = [...this.tempQueue];
    const ambientToFlush = [...this.ambientTempQueue];
    const spo2ToFlush = [...this.spo2Queue];
    const imuToFlush = [...this.imuQueue];

    if (
      hrToFlush.length === 0 &&
      piToFlush.length === 0 &&
      tempToFlush.length === 0 &&
      ambientToFlush.length === 0 &&
      spo2ToFlush.length === 0 &&
      imuToFlush.length === 0
    ) {
      return;
    }

    this.isFlushing = true;

    this.hrQueue = [];
    this.piQueue = [];
    this.tempQueue = [];
    this.ambientTempQueue = [];
    this.spo2Queue = [];
    this.imuQueue = [];

    try {
      const now = Date.now();
      const syncRecords: SyncRecord[] = [];

      const makeSyncRecord = (
        entityType: SyncRecord["entityType"],
        entityId: string
      ): SyncRecord => ({
        id: generateId(),
        entityType,
        entityId,
        direction: "upload",
        status: "pending",
        localVersion: 1,
        remoteVersion: null,
        createdAt: now,
        syncedAt: null,
        errorMessage: null,
      });

      for (const item of hrToFlush) {
        if (!isSimulatorOrigin(item)) syncRecords.push(makeSyncRecord("heart_rate", item.id));
      }
      for (const item of piToFlush) {
        if (!isSimulatorOrigin(item)) syncRecords.push(makeSyncRecord("pulse_interval", item.id));
      }
      for (const item of tempToFlush) {
        if (!isSimulatorOrigin(item)) syncRecords.push(makeSyncRecord("skin_temperature", item.id));
      }
      for (const item of spo2ToFlush) {
        if (!isSimulatorOrigin(item)) syncRecords.push(makeSyncRecord("spo2", item.id));
      }

      const writeBatch = async () => {
        if (hrToFlush.length > 0) await db.heartRate.bulkPut(hrToFlush);
        if (piToFlush.length > 0) await db.pulseIntervals.bulkPut(piToFlush);
        if (tempToFlush.length > 0) await db.temperature.bulkPut(tempToFlush);
        if (ambientToFlush.length > 0) await db.ambientTemperature.bulkPut(ambientToFlush);
        if (spo2ToFlush.length > 0) await db.spO2.bulkPut(spo2ToFlush);
        if (imuToFlush.length > 0) await db.imuSamples.bulkPut(imuToFlush);
        if (syncRecords.length > 0) await db.syncQueue.bulkPut(syncRecords);
      };

      if (typeof db.transaction === "function") {
        await db.transaction(
          "rw",
          [
            db.heartRate,
            db.pulseIntervals,
            db.temperature,
            db.ambientTemperature,
            db.spO2,
            db.imuSamples,
            db.syncQueue,
          ],
          writeBatch
        );
      } else {
        await writeBatch();
      }

      this.lastPersistenceError = null;
    } catch (err) {
      this.hrQueue = capQueue([...hrToFlush, ...this.hrQueue]);
      this.piQueue = capQueue([...piToFlush, ...this.piQueue]);
      this.tempQueue = capQueue([...tempToFlush, ...this.tempQueue]);
      this.ambientTempQueue = capQueue([...ambientToFlush, ...this.ambientTempQueue]);
      this.spo2Queue = capQueue([...spo2ToFlush, ...this.spo2Queue]);
      this.imuQueue = capQueue([...imuToFlush, ...this.imuQueue]);
      this.lastPersistenceError =
        err instanceof Error ? err.message : "Failed to persist telemetry batch";
      console.error("TelemetryFlusher persistence error:", this.lastPersistenceError);
    } finally {
      this.isFlushing = false;
    }
  }

  getQueueLengths() {
    return {
      hr: this.hrQueue.length,
      pi: this.piQueue.length,
      temp: this.tempQueue.length,
      ambientTemp: this.ambientTempQueue.length,
      spo2: this.spo2Queue.length,
      imu: this.imuQueue.length,
    };
  }
}

export const telemetryFlusher = new TelemetryFlusher();
