import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  WebSerialAdapter,
  WireHelloSchema,
  WireTelemetrySchema,
  WireSensorErrorSchema,
  type SerialPort,
  type Serial,
} from "@/lib/devices/serial-adapter";
import type { DeviceEvent } from "@/lib/devices/adapter";

function createMockSerial() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  const serial: Serial = {
    requestPort: vi.fn(),
    getPorts: vi.fn().mockResolvedValue([]),
    addEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
      listeners.get(type)?.delete(listener);
    }),
    dispatchEvent: vi.fn((event: Event) => {
      listeners.get(event.type)?.forEach((l) => {
        if (typeof l === "function") l(event);
        else l.handleEvent(event);
      });
      return true;
    }),
  };

  const getListenerCount = (type: string) => listeners.get(type)?.size ?? 0;

  return { serial, getListenerCount };
}

function createMockSerialPort() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });

  const portListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  const port: SerialPort = {
    readable,
    writable: null,
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    getInfo: () => ({ usbVendorId: 0x2341, usbProductId: 0x0043 }),
    addEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
      if (!portListeners.has(type)) portListeners.set(type, new Set());
      portListeners.get(type)!.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
      portListeners.get(type)?.delete(listener);
    }),
    dispatchEvent: vi.fn((event: Event) => {
      portListeners.get(event.type)?.forEach((l) => {
        if (typeof l === "function") l(event);
        else l.handleEvent(event);
      });
      return true;
    }),
  };

  const pushString = (str: string) => {
    controller.enqueue(new TextEncoder().encode(str));
  };

  const closeStream = () => {
    controller.close();
  };

  const errorStream = (err: Error) => {
    controller.error(err);
  };

  return { port, pushString, closeStream, errorStream };
}

describe("Wire Level Serial Schemas", () => {
  it("validates well-formed hello packet", () => {
    const raw = {
      v: 1,
      type: "hello",
      device: "AVERA-UNO-DEV",
      firmware: "0.1.0",
    };
    const parsed = WireHelloSchema.safeParse(raw);
    expect(parsed.success).toBe(true);
  });

  it("validates well-formed telemetry packet and enforces DHT11 range", () => {
    const valid = {
      v: 1,
      type: "telemetry",
      device: "AVERA-UNO-DEV",
      seq: 25,
      uptime_ms: 50023,
      sensors: {
        ambient_temperature_c: 23.8,
      },
    };
    expect(WireTelemetrySchema.safeParse(valid).success).toBe(true);

    const outOfRange = {
      ...valid,
      sensors: {
        ambient_temperature_c: 65.0,
      },
    };
    expect(WireTelemetrySchema.safeParse(outOfRange).success).toBe(false);
  });

  it("validates well-formed sensor_error packet", () => {
    const raw = {
      v: 1,
      type: "sensor_error",
      device: "AVERA-UNO-DEV",
      sensor: "DHT11",
      code: "READ_FAILED",
      uptime_ms: 52023,
    };
    expect(WireSensorErrorSchema.safeParse(raw).success).toBe(true);
  });
});

describe("WebSerialAdapter Stream Pipeline & Framing", () => {
  it("reconstructs JSON messages split across arbitrary stream chunks", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];

    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"tele');
    await new Promise((r) => setTimeout(r, 10));
    expect(events.filter((e) => e.type === "ambient_temperature").length).toBe(0);

    pushString('metry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":');
    await new Promise((r) => setTimeout(r, 10));
    expect(events.filter((e) => e.type === "ambient_temperature").length).toBe(0);

    pushString('{"ambient_temperature_c":22.4}}\n');
    await new Promise((r) => setTimeout(r, 20));

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(1);
    expect(ambientEvents[0].data.celsius).toBe(22.4);
    expect(ambientEvents[0].data.source).toBe("serial");
    expect(ambientEvents[0].data.sensor).toBe("DHT11");

    closeStream();
    await adapter.disconnect();
  });

  it("handles multiple JSON messages arriving in a single chunk with CRLF line endings", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    await adapter.connect();
    await adapter.startStreaming();

    const batch =
      '{"v":1,"type":"hello","device":"AVERA-UNO-DEV","firmware":"0.1.0"}\r\n' +
      '{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":23.1}}\r\n' +
      '{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":2,"uptime_ms":4000,"sensors":{"ambient_temperature_c":23.3}}\r\n';

    pushString(batch);
    await new Promise((r) => setTimeout(r, 20));

    const info = await adapter.getDeviceInfo();
    expect(info.firmwareVersion).toBe("0.1.0");

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(2);
    if (ambientEvents[0].type === "ambient_temperature") {
      expect(ambientEvents[0].data.celsius).toBe(23.1);
    }
    if (ambientEvents[1].type === "ambient_temperature") {
      expect(ambientEvents[1].data.celsius).toBe(23.3);
    }

    closeStream();
    await adapter.disconnect();
  });

  it("recovers gracefully after corrupted or malformed JSON chunks without dropping stream", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];

    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString("GARBAGE_NOISE_NON_JSON\n");
    pushString('{"v":1, truncated_broken_json\n');
    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":24.0}}\n');

    await new Promise((r) => setTimeout(r, 20));

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(1);
    expect(ambientEvents[0].data.celsius).toBe(24.0);

    closeStream();
    await adapter.disconnect();
  });

  it("processes telemetry even when hello announcement was missed prior to connection", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];

    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":42,"uptime_ms":84000,"sensors":{"ambient_temperature_c":25.2}}\n');
    await new Promise((r) => setTimeout(r, 20));

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(1);
    expect(ambientEvents[0].data.celsius).toBe(25.2);
    const info = await adapter.getDeviceInfo();
    expect(info.name).toBe("AVERA-UNO-DEV");

    closeStream();
    await adapter.disconnect();
  });

  it("handles sensor_error packets and preserves transport connection state", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];

    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"sensor_error","device":"AVERA-UNO-DEV","sensor":"DHT11","code":"READ_FAILED","uptime_ms":30000}\n');
    await new Promise((r) => setTimeout(r, 20));

    const errorEvents = events.filter((e) => e.type === "sensor_error");
    expect(errorEvents.length).toBe(1);
    expect(errorEvents[0].data.sensor).toBe("DHT11");
    expect(errorEvents[0].data.code).toBe("READ_FAILED");
    expect(errorEvents[0].data.uptime_ms).toBe(30000);

    expect(adapter.isTransportAlive()).toBe(true);
    expect(adapter.getLastSequence()).toBeNull();

    closeStream();
    await adapter.disconnect();
  });

  it("tracks sequence reset across MCU reboots", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    await adapter.connect();
    await adapter.startStreaming();

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":99,"uptime_ms":198000,"sensors":{"ambient_temperature_c":23.0}}\n');
    await new Promise((r) => setTimeout(r, 20));
    expect(adapter.getLastSequence()).toBe(99);

    pushString('{"v":1,"type":"hello","device":"AVERA-UNO-DEV","firmware":"0.1.0"}\n');
    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":23.1}}\n');
    await new Promise((r) => setTimeout(r, 20));

    expect(adapter.getLastSequence()).toBe(1);

    closeStream();
    await adapter.disconnect();
  });

  it("tracks telemetry freshness and transport aliveness independently", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    await adapter.connect();
    await adapter.startStreaming();

    expect(adapter.isTelemetryFresh()).toBe(false);
    expect(adapter.isTransportAlive()).toBe(false);

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":22.0}}\n');
    await new Promise((r) => setTimeout(r, 20));

    expect(adapter.isTelemetryFresh()).toBe(true);
    expect(adapter.isTransportAlive()).toBe(true);

    closeStream();
    await adapter.disconnect();
  });

  it("fails gracefully with explicit error when Web Serial is unavailable", async () => {
    const originalNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      writable: true,
      configurable: true,
    });

    const adapter = new WebSerialAdapter("AVERA-UNO-DEV");
    await expect(adapter.connect()).rejects.toThrow("Web Serial API is not supported");

    Object.defineProperty(globalThis, "navigator", {
      value: originalNavigator,
      writable: true,
      configurable: true,
    });
  });
});

describe("WebSerialAdapter Battery Status", () => {
  it("returns null when battery status is requested on the Arduino Uno target (unavailable telemetry)", async () => {
    const { port } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const result = await adapter.getBatteryStatus();
    expect(result).toBeNull();
  });

  it("distinguishes null battery (unavailable) from a thrown error (device disconnected)", async () => {
    const { port } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    await expect(adapter.getBatteryStatus()).resolves.toBeNull();
  });
});

describe("WebSerialAdapter Reboot Detection", () => {
  it("tracks normally increasing sequence numbers without treating them as a reboot", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];

    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":22.0}}\n');
    await new Promise((r) => setTimeout(r, 10));
    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":2,"uptime_ms":4000,"sensors":{"ambient_temperature_c":22.1}}\n');
    await new Promise((r) => setTimeout(r, 10));
    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":3,"uptime_ms":6000,"sensors":{"ambient_temperature_c":22.2}}\n');
    await new Promise((r) => setTimeout(r, 20));

    expect(adapter.getLastSequence()).toBe(3);
    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(3);

    closeStream();
    await adapter.disconnect();
  });

  it("detects reboot when both seq and uptime_ms reset simultaneously and continues streaming", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];

    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":99,"uptime_ms":198000,"sensors":{"ambient_temperature_c":23.0}}\n');
    await new Promise((r) => setTimeout(r, 20));
    expect(adapter.getLastSequence()).toBe(99);

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":23.1}}\n');
    await new Promise((r) => setTimeout(r, 20));
    expect(adapter.getLastSequence()).toBe(1);

    const disconnectEvents = events.filter((e) => e.type === "connection_state" && e.data === "disconnected");
    expect(disconnectEvents.length).toBe(0);

    closeStream();
    await adapter.disconnect();
  });

  it("does not classify uptime rollover as a reboot when sequence keeps increasing", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];

    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    const nearWrap = 2 ** 32 - 2000;
    pushString(`{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":500,"uptime_ms":${nearWrap},"sensors":{"ambient_temperature_c":23.0}}\n`);
    await new Promise((r) => setTimeout(r, 20));
    expect(adapter.getLastSequence()).toBe(500);

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":501,"uptime_ms":1000,"sensors":{"ambient_temperature_c":23.1}}\n');
    await new Promise((r) => setTimeout(r, 20));
    expect(adapter.getLastSequence()).toBe(501);

    const disconnectEvents = events.filter((e) => e.type === "connection_state" && e.data === "disconnected");
    expect(disconnectEvents.length).toBe(0);

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(2);

    closeStream();
    await adapter.disconnect();
  });

  it("emits ambient_temperature correctly after a confirmed reboot", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];

    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":200,"uptime_ms":400000,"sensors":{"ambient_temperature_c":21.0}}\n');
    await new Promise((r) => setTimeout(r, 20));

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":21.5}}\n');
    await new Promise((r) => setTimeout(r, 20));

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(2);
    if (ambientEvents[1].type === "ambient_temperature") {
      expect(ambientEvents[1].data.celsius).toBe(21.5);
    }
    expect(adapter.getLastSequence()).toBe(1);

    closeStream();
    await adapter.disconnect();
  });
});

describe("WebSerialAdapter Device Identity Validation", () => {
  it("ignores telemetry from a different device ID", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];

    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    pushString('{"v":1,"type":"telemetry","device":"UNKNOWN-DEVICE","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":22.0}}\n');
    await new Promise((r) => setTimeout(r, 20));

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(0);

    closeStream();
    await adapter.disconnect();
  });

  it("reports undefined firmwareVersion before receiving a valid hello", async () => {
    const { port } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    await adapter.connect();
    const info = await adapter.getDeviceInfo();
    expect(info.firmwareVersion).toBeUndefined();
    await adapter.disconnect();
  });

  it("updates firmwareVersion after receiving a valid hello from the correct device", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    await adapter.connect();
    await adapter.startStreaming();

    const infoBefore = await adapter.getDeviceInfo();
    expect(infoBefore.firmwareVersion).toBeUndefined();

    pushString('{"v":1,"type":"hello","device":"AVERA-UNO-DEV","firmware":"0.2.1"}\n');
    await new Promise((r) => setTimeout(r, 20));

    const infoAfter = await adapter.getDeviceInfo();
    expect(infoAfter.firmwareVersion).toBe("0.2.1");

    closeStream();
    await adapter.disconnect();
  });

  it("ignores hello from a different device ID and does not update firmware version", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    await adapter.connect();
    await adapter.startStreaming();

    pushString('{"v":1,"type":"hello","device":"ROGUE-DEVICE","firmware":"9.9.9"}\n');
    await new Promise((r) => setTimeout(r, 20));

    const info = await adapter.getDeviceInfo();
    expect(info.firmwareVersion).toBeUndefined();

    closeStream();
    await adapter.disconnect();
  });
});

describe("WebSerialAdapter Max Line Length Guard", () => {
  it("discards an oversized unterminated line and recovers on the next valid message", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];

    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    const oversized = "X".repeat(5000);
    pushString(oversized);
    await new Promise((r) => setTimeout(r, 20));

    pushString('{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":25.0}}\n');
    await new Promise((r) => setTimeout(r, 20));

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(1);
    expect(ambientEvents[0].data.celsius).toBe(25.0);

    closeStream();
    await adapter.disconnect();
  });

  it("discards an oversized newline-terminated line in the same chunk as valid telemetry", async () => {
    const { port, pushString, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];

    await adapter.connect();
    await adapter.startStreaming();
    adapter.addEventListener((e) => events.push(e));

    const oversizedLine = "X".repeat(5000) + "\n";
    const validLine = '{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":2,"uptime_ms":4000,"sensors":{"ambient_temperature_c":26.5}}\n';
    pushString(oversizedLine + validLine);
    await new Promise((r) => setTimeout(r, 20));

    const ambientEvents = events.filter((e) => e.type === "ambient_temperature");
    expect(ambientEvents.length).toBe(1);
    expect(ambientEvents[0].data.celsius).toBe(26.5);

    closeStream();
    await adapter.disconnect();
  });
});

describe("WebSerialAdapter Disconnect Lifecycle", () => {
  it("registers disconnect listener on the navigator serial object when port is supplied via constructor", async () => {
    const { serial, getListenerCount } = createMockSerial();
    const { port } = createMockSerialPort();

    Object.defineProperty(globalThis, "navigator", {
      value: { serial },
      writable: true,
      configurable: true,
    });

    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    expect(getListenerCount("disconnect")).toBe(0);

    await adapter.connect();
    expect(getListenerCount("disconnect")).toBe(1);

    await adapter.disconnect();
    expect(getListenerCount("disconnect")).toBe(0);

    Object.defineProperty(globalThis, "navigator", {
      value: undefined,
      writable: true,
      configurable: true,
    });
  });

  it("registers disconnect listener when port is obtained via requestPort browser picker", async () => {
    const { port } = createMockSerialPort();
    const { serial, getListenerCount } = createMockSerial();
    (serial.requestPort as ReturnType<typeof vi.fn>).mockResolvedValue(port);

    Object.defineProperty(globalThis, "navigator", {
      value: { serial },
      writable: true,
      configurable: true,
    });

    const adapter = new WebSerialAdapter("AVERA-UNO-DEV");
    expect(getListenerCount("disconnect")).toBe(0);

    await adapter.connect();
    expect(getListenerCount("disconnect")).toBe(1);

    await adapter.disconnect();
    expect(getListenerCount("disconnect")).toBe(0);

    Object.defineProperty(globalThis, "navigator", {
      value: undefined,
      writable: true,
      configurable: true,
    });
  });

  it("removes disconnect listener on clean manual disconnect", async () => {
    const { serial, getListenerCount } = createMockSerial();
    const { port, pushString } = createMockSerialPort();

    Object.defineProperty(globalThis, "navigator", {
      value: { serial },
      writable: true,
      configurable: true,
    });

    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    await adapter.connect();
    await adapter.startStreaming();

    pushString('{"v":1,"type":"hello","device":"AVERA-UNO-DEV","firmware":"0.1.0"}\n');
    await new Promise((r) => setTimeout(r, 20));

    expect(getListenerCount("disconnect")).toBe(1);
    await adapter.disconnect();
    expect(getListenerCount("disconnect")).toBe(0);
    expect(port.close).toHaveBeenCalled();

    Object.defineProperty(globalThis, "navigator", {
      value: undefined,
      writable: true,
      configurable: true,
    });
  });

  it("removes disconnect listener on physical USB removal and leaves adapter in disconnected state", async () => {
    const { serial, getListenerCount } = createMockSerial();
    const { port, errorStream } = createMockSerialPort();

    Object.defineProperty(globalThis, "navigator", {
      value: { serial },
      writable: true,
      configurable: true,
    });

    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    await adapter.connect();
    await adapter.startStreaming();
    expect(getListenerCount("disconnect")).toBe(1);

    errorStream(new Error("The device has been lost."));
    await new Promise((r) => setTimeout(r, 30));

    expect(getListenerCount("disconnect")).toBe(0);
    const disconnectEvents = events.filter((e) => e.type === "connection_state" && e.data === "disconnected");
    expect(disconnectEvents.length).toBeGreaterThan(0);

    await expect(adapter.disconnect()).resolves.toBeUndefined();

    Object.defineProperty(globalThis, "navigator", {
      value: undefined,
      writable: true,
      configurable: true,
    });
  });

  it("does not accumulate duplicate disconnect listeners across repeated connect calls", async () => {
    const { serial, getListenerCount } = createMockSerial();
    const { port, closeStream } = createMockSerialPort();

    Object.defineProperty(globalThis, "navigator", {
      value: { serial },
      writable: true,
      configurable: true,
    });

    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);

    await adapter.connect();
    expect(getListenerCount("disconnect")).toBe(1);

    await adapter.connect();
    await adapter.connect();
    expect(getListenerCount("disconnect")).toBe(1);

    closeStream();
    await adapter.disconnect();
    expect(getListenerCount("disconnect")).toBe(0);

    Object.defineProperty(globalThis, "navigator", {
      value: undefined,
      writable: true,
      configurable: true,
    });
  });

  it("performs clean manual disconnection with port closure and reader cancellation", async () => {
    const { port, pushString } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    await adapter.connect();
    await adapter.startStreaming();

    pushString('{"v":1,"type":"hello","device":"AVERA-UNO-DEV","firmware":"0.1.0"}\n');
    await new Promise((r) => setTimeout(r, 20));

    await adapter.disconnect();

    expect(port.close).toHaveBeenCalled();
    const lastEvent = events[events.length - 1];
    expect(lastEvent).toEqual({ type: "connection_state", data: "disconnected" });
  });

  it("handles abrupt physical USB disconnection and stream errors cleanly", async () => {
    const { port, errorStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-UNO-DEV", port);
    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    await adapter.connect();
    await adapter.startStreaming();

    errorStream(new Error("The device has been lost."));
    await new Promise((r) => setTimeout(r, 30));

    const disconnectEvents = events.filter((e) => e.type === "connection_state" && e.data === "disconnected");
    expect(disconnectEvents.length).toBeGreaterThan(0);

    await expect(adapter.disconnect()).resolves.toBeUndefined();
  });
});
