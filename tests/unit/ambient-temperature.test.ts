import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  AmbientTemperatureRecordSchema,
  SkinTemperatureRecordSchema,
  BaseRecordSchema,
  getAmbientTemperatureCelsius,
  type AmbientTemperatureRecord,
} from "@/lib/contracts/measurement";
import { useMetricsStore, useDeviceStore } from "@/store";
import { deviceManager } from "@/lib/devices/device-manager";
import type { DeviceEvent, DeviceAdapter } from "@/lib/devices/adapter";
import { ambientTemperatureRepo } from "@/lib/db/client/repositories";
import { db } from "@/lib/db/client/dexie";
import { SCHEMA_V1, SCHEMA_V2 } from "@/lib/db/client/schema";

class MockAdapter implements DeviceAdapter {
  readonly deviceId = "AVERA-UNO-DEV";
  readonly isSimulated = false;
  private handler: ((event: DeviceEvent) => void) | null = null;

  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}
  async getDeviceInfo() {
    return { id: this.deviceId, name: "AVERA-UNO-DEV" };
  }
  async getBatteryStatus() {
    return { percent: 100, isCharging: false, measuredAt: Date.now() };
  }
  async startStreaming(): Promise<void> {}
  async stopStreaming(): Promise<void> {}
  addEventListener(handler: (event: DeviceEvent) => void): () => void {
    this.handler = handler;
    return () => {
      this.handler = null;
    };
  }

  simulateEvent(event: DeviceEvent): void {
    this.handler?.(event);
  }
}

describe("Ambient Temperature Domain Model", () => {
  const validBase = {
    id: "a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d",
    timestamp: 1731234567000,
    deviceId: "AVERA-UNO-DEV",
    source: "serial" as const,
  };

  it("validates canonical domain record using celsius within DHT11 range", () => {
    const record = {
      ...validBase,
      celsius: 24.6,
      sensor: "DHT11",
    };
    const parsed = AmbientTemperatureRecordSchema.safeParse(record);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.celsius).toBe(24.6);
      expect(getAmbientTemperatureCelsius(parsed.data)).toBe(24.6);
    }
  });

  it("accepts DHT11 lower and upper boundary values", () => {
    const lower = { ...validBase, celsius: 0 };
    const upper = { ...validBase, celsius: 50 };

    expect(AmbientTemperatureRecordSchema.safeParse(lower).success).toBe(true);
    expect(AmbientTemperatureRecordSchema.safeParse(upper).success).toBe(true);
  });

  it("rejects readings below DHT11 operating range", () => {
    const subZero = { ...validBase, celsius: -0.1 };
    const negative = { ...validBase, celsius: -15.0 };

    expect(AmbientTemperatureRecordSchema.safeParse(subZero).success).toBe(false);
    expect(AmbientTemperatureRecordSchema.safeParse(negative).success).toBe(false);
  });

  it("rejects readings above DHT11 operating range", () => {
    const tooHot = { ...validBase, celsius: 50.1 };
    const extreme = { ...validBase, celsius: 75.0 };

    expect(AmbientTemperatureRecordSchema.safeParse(tooHot).success).toBe(false);
    expect(AmbientTemperatureRecordSchema.safeParse(extreme).success).toBe(false);
  });

  it("rejects records missing celsius", () => {
    const missing = { ...validBase };
    const parsed = AmbientTemperatureRecordSchema.safeParse(missing);
    expect(parsed.success).toBe(false);
  });

  it("simulates adapter mapping wire telemetry to canonical domain record", () => {
    const rawWireSensors = { ambient_temperature_c: 23.8 };

    const mappedDomainRecord: AmbientTemperatureRecord = {
      ...validBase,
      celsius: rawWireSensors.ambient_temperature_c,
      sensor: "DHT11",
    };

    const parsed = AmbientTemperatureRecordSchema.safeParse(mappedDomainRecord);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.celsius).toBe(23.8);
    }
  });

  it("rejects unmapped raw wire telemetry lacking celsius", () => {
    const rawWireRecord = {
      ...validBase,
      ambient_temperature_c: 23.8,
    };
    const parsed = AmbientTemperatureRecordSchema.safeParse(rawWireRecord);
    expect(parsed.success).toBe(false);
  });

  it("strictly enforces source literal serial on ambient temperature records", () => {
    const record = {
      ...validBase,
      celsius: 24.6,
      sensor: "DHT11",
    };
    expect(AmbientTemperatureRecordSchema.safeParse(record).success).toBe(true);

    const invalidSource = { ...record, source: "ble" };
    expect(AmbientTemperatureRecordSchema.safeParse(invalidSource).success).toBe(false);
  });

  it("isolates overlapping temperature readings (23.8C) via specialized serial source", () => {
    const dht11Reading = {
      ...validBase,
      celsius: 23.8,
      sensor: "DHT11",
    };

    expect(AmbientTemperatureRecordSchema.safeParse(dht11Reading).success).toBe(true);
    expect(SkinTemperatureRecordSchema.safeParse(dht11Reading).success).toBe(false);
    expect(BaseRecordSchema.safeParse(dht11Reading).success).toBe(false);
  });

  it("prevents ambient readings outside 20C-42C from entering skin temperature records", () => {
    const coldAmbient = {
      ...validBase,
      celsius: 16.5,
    };
    const hotAmbient = {
      ...validBase,
      celsius: 46.0,
    };

    expect(AmbientTemperatureRecordSchema.safeParse(coldAmbient).success).toBe(true);
    expect(SkinTemperatureRecordSchema.safeParse(coldAmbient).success).toBe(false);

    expect(AmbientTemperatureRecordSchema.safeParse(hotAmbient).success).toBe(true);
    expect(SkinTemperatureRecordSchema.safeParse(hotAmbient).success).toBe(false);
  });
});

describe("Zustand Metrics & Device Store", () => {
  beforeEach(() => {
    useMetricsStore.getState().clear();
  });

  it("manages live ambient temperature state independently", () => {
    expect(useMetricsStore.getState().liveAmbientTemp).toBeNull();

    useMetricsStore.getState().setLiveAmbientTemp(23.4);
    expect(useMetricsStore.getState().liveAmbientTemp).toBe(23.4);
    expect(useMetricsStore.getState().liveSkinTemp).toBeNull();

    useMetricsStore.getState().clear();
    expect(useMetricsStore.getState().liveAmbientTemp).toBeNull();
  });

  it("manages sensor error state without affecting connection state", () => {
    expect(useMetricsStore.getState().sensorError).toBeNull();

    useDeviceStore.getState().setDeviceState({
      deviceId: "AVERA-UNO-DEV",
      connectionState: "connected",
      battery: null,
      lastSyncAt: Date.now(),
      isSimulated: false,
      errorMessage: null,
    });

    useMetricsStore.getState().setSensorError({
      sensor: "DHT11",
      code: "READ_FAILED",
      uptime_ms: 12450,
      message: "Sensor timeout",
    });

    expect(useMetricsStore.getState().sensorError).toEqual({
      sensor: "DHT11",
      code: "READ_FAILED",
      uptime_ms: 12450,
      message: "Sensor timeout",
    });
    expect(useDeviceStore.getState().deviceState.connectionState).toBe("connected");

    useMetricsStore.getState().setSensorError(null);
    expect(useMetricsStore.getState().sensorError).toBeNull();
  });
});

describe("Sensor Error Recovery Sequence", () => {
  let adapter: MockAdapter;

  beforeEach(() => {
    useMetricsStore.getState().clear();
    adapter = new MockAdapter();
    deviceManager.setAdapter(adapter);

    useDeviceStore.getState().setDeviceState({
      deviceId: "AVERA-UNO-DEV",
      connectionState: "connected",
      battery: null,
      lastSyncAt: Date.now(),
      isSimulated: false,
      errorMessage: null,
    });
  });

  it("executes complete failure to recovery sequence while preserving transport connection", () => {
    const initialRecord: AmbientTemperatureRecord = {
      id: "b2c3d4e5-f6a7-4b5c-9d0e-1f2a3b4c5d6e",
      timestamp: Date.now(),
      deviceId: "AVERA-UNO-DEV",
      source: "serial",
      celsius: 23.0,
    };

    adapter.simulateEvent({
      type: "ambient_temperature",
      data: initialRecord,
    });

    expect(useMetricsStore.getState().liveAmbientTemp).toBe(23.0);
    expect(useMetricsStore.getState().sensorError).toBeNull();
    expect(useDeviceStore.getState().deviceState.connectionState).toBe("connected");

    adapter.simulateEvent({
      type: "sensor_error",
      data: {
        sensor: "DHT11",
        code: "READ_FAILED",
        uptime_ms: 50000,
        message: "Read failed on digital pin 2",
      },
    });

    expect(useMetricsStore.getState().sensorError).toEqual({
      sensor: "DHT11",
      code: "READ_FAILED",
      uptime_ms: 50000,
      message: "Read failed on digital pin 2",
    });
    expect(useDeviceStore.getState().deviceState.connectionState).toBe("connected");

    const recoveredRecord: AmbientTemperatureRecord = {
      id: "d4e5f6a7-b8c9-4d0e-1f2a-3b4c5d6e7f8a",
      timestamp: Date.now() + 2000,
      deviceId: "AVERA-UNO-DEV",
      source: "serial",
      celsius: 24.5,
    };

    adapter.simulateEvent({
      type: "ambient_temperature",
      data: recoveredRecord,
    });

    expect(useMetricsStore.getState().liveAmbientTemp).toBe(24.5);
    expect(useMetricsStore.getState().sensorError).toBeNull();
    expect(useDeviceStore.getState().deviceState.connectionState).toBe("connected");
  });
});

describe("IndexedDB Ambient Temperature Persistence", () => {
  it("defines ambientTemperature table in SCHEMA_V2 without breaking SCHEMA_V1", () => {
    expect(SCHEMA_V1).not.toHaveProperty("ambientTemperature");
    expect(SCHEMA_V2).toHaveProperty("ambientTemperature");
    expect(SCHEMA_V2.ambientTemperature).toBe("id, timestamp, deviceId, source");

    for (const key of Object.keys(SCHEMA_V1)) {
      expect(SCHEMA_V2).toHaveProperty(key);
      expect((SCHEMA_V2 as Record<string, string>)[key]).toBe(
        (SCHEMA_V1 as Record<string, string>)[key]
      );
    }
  });

  it("exposes dedicated ambientTemperature table on database instance", () => {
    expect(db.ambientTemperature).toBeDefined();
    expect(db.ambientTemperature.name).toBe("ambientTemperature");
    expect(db.temperature.name).toBe("temperature");
  });

  it("interacts with ambientTemperatureRepo methods cleanly", async () => {
    const record: AmbientTemperatureRecord = {
      id: "c3d4e5f6-a7b8-4c5d-0e1f-2a3b4c5d6e7f",
      timestamp: Date.now(),
      deviceId: "AVERA-UNO-DEV",
      source: "serial",
      celsius: 25.4,
    };

    const putSpy = vi.spyOn(db.ambientTemperature, "put").mockResolvedValue("key" as never);
    const bulkPutSpy = vi.spyOn(db.ambientTemperature, "bulkPut").mockResolvedValue("key" as never);

    await ambientTemperatureRepo.add(record);
    expect(putSpy).toHaveBeenCalledWith(record);

    await ambientTemperatureRepo.addBatch([record]);
    expect(bulkPutSpy).toHaveBeenCalledWith([record]);

    putSpy.mockRestore();
    bulkPutSpy.mockRestore();
  });
});
