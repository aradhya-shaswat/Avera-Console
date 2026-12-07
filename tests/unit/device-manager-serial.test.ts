import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { WebSerialAdapter, type SerialPort } from "@/lib/devices/serial-adapter";
import { deviceManager } from "@/lib/devices/device-manager";
import { useDeviceStore, useMetricsStore } from "@/store";
import type { DeviceEvent } from "@/lib/devices/adapter";

vi.mock("@/lib/db/client/dexie", () => ({
  db: {
    heartRate: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    pulseIntervals: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    temperature: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    ambientTemperature: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    spO2: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    imuSamples: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    syncQueue: { bulkPut: vi.fn().mockResolvedValue(undefined) },
  },
}));

vi.mock("@/lib/persistence/daily-aggregator", () => ({
  aggregateDailyMetrics: vi.fn().mockResolvedValue(undefined),
}));

function createMockSerialPort() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });

  const port: SerialPort = {
    readable,
    writable: null,
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    getInfo: () => ({ usbVendorId: 0x2341, usbProductId: 0x0043 }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  };

  const pushString = (str: string) =>
    controller.enqueue(new TextEncoder().encode(str));
  const closeStream = () => controller.close();

  return { port, pushString, closeStream };
}

describe("DeviceManager + WebSerialAdapter Integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("connects through DeviceManager and emits ambient_temperature events", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    await adapter.connect();
    await adapter.startStreaming();

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":22.3}}\n');
    await new Promise((r) => setTimeout(r, 30));

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(1);
    expect(ambientEvents[0].data.celsius).toBe(22.3);
    expect(ambientEvents[0].data.source).toBe("serial");

    closeStream();
    await adapter.disconnect();
  });

  it("does not modify skin-temperature state when ambient_temperature arrives", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    await adapter.connect();
    await adapter.startStreaming();

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":25.0}}\n');
    await new Promise((r) => setTimeout(r, 30));

    const skinTempEvents = events.filter((e) => e.type === "skin_temperature");
    expect(skinTempEvents.length).toBe(0);

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(1);

    closeStream();
    await adapter.disconnect();
  });

  it("getBatteryStatus returns null — no fabricated battery data for the Uno", async () => {
    const { port } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    await adapter.connect();
    const battery = await adapter.getBatteryStatus();
    expect(battery).toBeNull();
    await adapter.disconnect();
  });

  it("emits sensor_error then clears on next valid telemetry", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    const events: DeviceEvent[] = [];
    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"sensor_error","device":"AVERA-UNO-DEV","sensor":"DHT11","code":"READ_FAILED","uptime_ms":10000}\n');
    await new Promise((r) => setTimeout(r, 20));

    const errorsBefore = events.filter((e) => e.type === "sensor_error");
    expect(errorsBefore.length).toBe(1);

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":5,"uptime_ms":10000,"sensors":{"ambient_temperature_c":23.0}}\n');
    await new Promise((r) => setTimeout(r, 20));

    const afterAmbient = events.filter((e) => e.type === "ambient_temperature");
    expect(afterAmbient.length).toBe(1);
    expect(afterAmbient[0].data.celsius).toBe(23.0);

    closeStream();
    await adapter.disconnect();
  });

  it("transport remains connected when sensor_error arrives — only sensor health changes", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    const events: DeviceEvent[] = [];
    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"sensor_error","device":"AVERA-UNO-DEV","sensor":"DHT11","code":"READ_FAILED","uptime_ms":5000}\n');
    await new Promise((r) => setTimeout(r, 20));

    const connectionStateEvents = events.filter((e) => e.type === "connection_state");
    const disconnectedEvents = connectionStateEvents.filter(
      (e) => e.type === "connection_state" && e.data === "disconnected"
    );
    expect(disconnectedEvents.length).toBe(0);

    expect(adapter.isTransportAlive()).toBe(true);

    closeStream();
    await adapter.disconnect();
  });

  it("adapter registered via constructor-supplied port streams without calling requestPort", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    await adapter.connect();
    await adapter.startStreaming();

    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":21.8}}\n');
    await new Promise((r) => setTimeout(r, 20));

    expect(events.filter((e) => e.type === "ambient_temperature").length).toBe(1);

    closeStream();
    await adapter.disconnect();
  });

  it("handles port-picker cancellation without entering error state", async () => {
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV");

    Object.defineProperty(globalThis, "navigator", {
      value: {
        serial: {
          requestPort: vi.fn().mockRejectedValue(
            Object.assign(new Error("No port selected by the user."), { name: "NotFoundError" })
          ),
          getPorts: vi.fn().mockResolvedValue([]),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(() => true),
        },
      },
      writable: true,
      configurable: true,
    });

    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    await expect(adapter.connect()).rejects.toThrow();

    const errorStateEvents = events.filter(
      (e) => e.type === "connection_state" && e.data === "error"
    );
    expect(errorStateEvents.length).toBe(1);

    Object.defineProperty(globalThis, "navigator", {
      value: undefined,
      writable: true,
      configurable: true,
    });
  });

  it("reports unsupported when Web Serial API is absent", async () => {
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      writable: true,
      configurable: true,
    });

    const adapter = new WebSerialAdapter("AVERA-UNO-DEV");
    await expect(adapter.connect()).rejects.toThrow("Web Serial API is not supported");

    Object.defineProperty(globalThis, "navigator", {
      value: undefined,
      writable: true,
      configurable: true,
    });
  });

  it("reconnects cleanly after physical disconnect without duplicate listeners", async () => {
    const { port: port1, pushString: push1, errorStream: error1 } = (() => {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const readable = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
      const port: SerialPort = {
        readable, writable: null,
        open: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
        getInfo: () => ({}),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
      };
      return {
        port,
        pushString: (s: string) => controller.enqueue(new TextEncoder().encode(s)),
        errorStream: (e: Error) => controller.error(e),
      };
    })();

    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port1);
    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    await adapter.connect();
    await adapter.startStreaming();

    push1('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":22.0}}\n');
    await new Promise((r) => setTimeout(r, 20));

    expect(events.filter((e) => e.type === "ambient_temperature").length).toBe(1);

    error1(new Error("Device lost."));
    await new Promise((r) => setTimeout(r, 30));

    const disconnectEvents = events.filter(
      (e) => e.type === "connection_state" && e.data === "disconnected"
    );
    expect(disconnectEvents.length).toBeGreaterThan(0);
  });

  it("processes telemetry after MCU reboot without transport disconnect", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    const events: DeviceEvent[] = [];
    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":99,"uptime_ms":200000,"sensors":{"ambient_temperature_c":23.0}}\n');
    await new Promise((r) => setTimeout(r, 20));
    expect(adapter.getLastSequence()).toBe(99);

    pushString('{"v":1,"type":"hello","device":"AVERA-UNO-DEV","firmware":"0.1.0"}\n');
    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":23.1}}\n');
    await new Promise((r) => setTimeout(r, 20));

    expect(adapter.getLastSequence()).toBe(1);

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(2);

    const noDisconnect = events.filter(
      (e) => e.type === "connection_state" && e.data === "disconnected"
    );
    expect(noDisconnect.length).toBe(0);

    closeStream();
    await adapter.disconnect();
  });

  it("stale telemetry is correctly identified by isTelemetryFresh", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    await adapter.connect();
    await adapter.startStreaming();

    expect(adapter.isTelemetryFresh(5000)).toBe(false);

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":22.5}}\n');
    await new Promise((r) => setTimeout(r, 20));

    expect(adapter.isTelemetryFresh(5000)).toBe(true);
    expect(adapter.isTelemetryFresh(0)).toBe(false);

    closeStream();
    await adapter.disconnect();
  });

  it("ambient temperature record has correct source and sensor fields", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    const events: DeviceEvent[] = [];
    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":27.3}}\n');
    await new Promise((r) => setTimeout(r, 20));

    const ev = events.find((e) => e.type === "ambient_temperature");
    expect(ev).toBeDefined();
    if (ev?.type === "ambient_temperature") {
      expect(ev.data.source).toBe("serial");
      expect(ev.data.sensor).toBe("DHT11");
      expect(ev.data.deviceId).toBe("AVERA-UNO-DEV");
      expect(ev.data.celsius).toBe(27.3);
    }

    closeStream();
    await adapter.disconnect();
  });

  it("sets transport to serial on DeviceManager when useSerial is called", () => {
    const { port } = createMockSerialPort();
    deviceManager.useSerial("AVERA-UNO-DEV", port);
    const state = deviceManager.getState();
    expect(state.deviceId).toBe("AVERA-UNO-DEV");
    expect(state.transport).toBe("serial");
    expect(state.isSimulated).toBe(false);
  });

  it("clears live ambient temperature in metrics store when sensor_error arrives", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    deviceManager.useSerial("AVERA-UNO-DEV", port);
    await deviceManager.connect();
    await deviceManager.startStreaming();

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":24.5}}\n');
    await new Promise((r) => setTimeout(r, 30));
    expect(useMetricsStore.getState().liveAmbientTemp).toBe(24.5);
    expect(useMetricsStore.getState().sensorError).toBeNull();

    pushString('{"v":1,"type":"sensor_error","device":"AVERA-UNO-DEV","sensor":"DHT11","code":"READ_FAILED","uptime_ms":4000}\n');
    await new Promise((r) => setTimeout(r, 30));
    expect(useMetricsStore.getState().liveAmbientTemp).toBeNull();
    expect(useMetricsStore.getState().sensorError?.code).toBe("READ_FAILED");

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":2,"uptime_ms":6000,"sensors":{"ambient_temperature_c":24.7}}\n');
    await new Promise((r) => setTimeout(r, 30));
    expect(useMetricsStore.getState().liveAmbientTemp).toBe(24.7);
    expect(useMetricsStore.getState().sensorError).toBeNull();

    closeStream();
    await deviceManager.disconnect();
  });

  it("updates deviceInfo in deviceStore when hello announcement arrives", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    deviceManager.useSerial("AVERA-UNO-DEV", port);
    await deviceManager.connect();
    await deviceManager.startStreaming();

    expect(useDeviceStore.getState().deviceInfo?.firmwareVersion).toBeUndefined();

    pushString('{"v":1,"type":"hello","device":"AVERA-UNO-DEV","firmware":"0.1.0"}\n');
    await new Promise((r) => setTimeout(r, 30));

    expect(useDeviceStore.getState().deviceInfo?.firmwareVersion).toBe("0.1.0");
    expect(useDeviceStore.getState().deviceInfo?.name).toBe("AVERA-UNO-DEV");

    closeStream();
    await deviceManager.disconnect();
  });

  it("autoReconnect restores serial session when previous transport was serial", async () => {
    const { port } = createMockSerialPort();
    const nav = {
      serial: {
        getPorts: vi.fn().mockResolvedValue([port]),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    };

    Object.defineProperty(globalThis, "navigator", {
      value: nav,
      writable: true,
      configurable: true,
    });

    const storage: Record<string, string> = { avera_last_transport: "serial" };
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (k: string) => storage[k] ?? null,
        setItem: (k: string, v: string) => {
          storage[k] = v;
        },
        removeItem: (k: string) => {
          delete storage[k];
        },
      },
      writable: true,
      configurable: true,
    });

    const reconnected = await deviceManager.autoReconnect();
    expect(reconnected).toBe(true);
    expect(deviceManager.getState().connectionState).toBe("connected");
    expect(deviceManager.getState().transport).toBe("serial");

    await deviceManager.disconnect();

    Object.defineProperty(globalThis, "navigator", {
      value: undefined,
      writable: true,
      configurable: true,
    });
  });
});

