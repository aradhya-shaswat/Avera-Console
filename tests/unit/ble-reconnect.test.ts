import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { findMatchingPermittedBleDevice, AVERA_BLE_UUIDS } from "@/lib/devices/ble-adapter";
import { deviceManager } from "@/lib/devices/device-manager";
import { useDeviceStore } from "@/store";
import type {
  BluetoothDevice,
  BluetoothGATTCharacteristic,
  BluetoothGATTService,
  BluetoothRemoteGATTServer,
} from "@/lib/devices/types";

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

function createMockBleDevice(options?: {
  id?: string;
  name?: string;
  failDirectConnectOnce?: boolean;
  emitAdOnWatch?: boolean;
}): BluetoothDevice {
  const id = options?.id ?? "bt-avera-1ada";
  const name = options?.name ?? "AVERA-V2-1ADA";
  let connected = false;
  let directFailed = false;
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  const makeChar = (valueBytes?: Uint8Array): BluetoothGATTCharacteristic => ({
    value: valueBytes ? new DataView(valueBytes.buffer) : undefined,
    readValue: vi.fn().mockResolvedValue(
      new DataView((valueBytes ?? new Uint8Array(0)).buffer)
    ),
    startNotifications: vi.fn().mockImplementation(async function (
      this: BluetoothGATTCharacteristic
    ) {
      return this;
    }),
    stopNotifications: vi.fn().mockImplementation(async function (
      this: BluetoothGATTCharacteristic
    ) {
      return this;
    }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });

  const protoBytes = new TextEncoder().encode(
    JSON.stringify({
      protocol_version: "2.0",
      firmware_version: "0.2.0",
      hardware: "XIAO-ESP32C3",
      device_id: name,
    })
  );

  const mockService: BluetoothGATTService = {
    getCharacteristic: vi.fn().mockImplementation(async (uuid: string) => {
      if (uuid === AVERA_BLE_UUIDS.protocolVersion) {
        return makeChar(protoBytes);
      }
      return makeChar();
    }),
  };

  const gatt: BluetoothRemoteGATTServer = {
    get connected() {
      return connected;
    },
    connect: vi.fn().mockImplementation(async () => {
      if (options?.failDirectConnectOnce && !directFailed) {
        directFailed = true;
        throw new Error("Bluetooth Device is no longer in range.");
      }
      connected = true;
      return gatt;
    }),
    disconnect: vi.fn().mockImplementation(() => {
      connected = false;
    }),
    getPrimaryService: vi.fn().mockResolvedValue(mockService),
  };

  const device: BluetoothDevice = {
    id,
    name,
    gatt,
    watchingAdvertisements: false,
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent(event: Event) {
      for (const l of listeners.get(event.type) ?? []) {
        if (typeof l === "function") l.call(device, event);
        else l.handleEvent(event);
      }
      return true;
    },
    watchAdvertisements: vi.fn().mockImplementation(async () => {
      if (options?.emitAdOnWatch) {
        queueMicrotask(() => {
          device.dispatchEvent(new Event("advertisementreceived"));
        });
      }
    }),
  };

  return device;
}

describe("WebBluetoothAdapter & DeviceManager BLE autoReconnect", () => {
  let storage: Record<string, string>;

  beforeEach(async () => {
    vi.clearAllMocks();
    storage = {};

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

    await deviceManager.disconnect();
  });

  afterEach(async () => {
    await deviceManager.disconnect();
    Object.defineProperty(globalThis, "navigator", {
      value: undefined,
      writable: true,
      configurable: true,
    });
  });

  it("matches permitted BLE device by id first, then name, then AVERA prefix", () => {
    const d1 = createMockBleDevice({ id: "id-1", name: "OTHER" });
    const d2 = createMockBleDevice({ id: "id-2", name: "AVERA-V2-1ADA" });
    expect(findMatchingPermittedBleDevice([d1, d2], "id-1", "AVERA-V2-1ADA")?.id).toBe("id-1");
    expect(findMatchingPermittedBleDevice([d1, d2], "missing", "AVERA-V2-1ADA")?.id).toBe("id-2");
    expect(findMatchingPermittedBleDevice([d1, d2], undefined, "NONE")?.id).toBe("id-2");
    expect(findMatchingPermittedBleDevice([d1], undefined, "NONE")).toBeNull();
  });

  it("autoReconnect restores BLE connection when browser getDevices returns permitted band", async () => {
    const bleDevice = createMockBleDevice({
      failDirectConnectOnce: true,
      emitAdOnWatch: true,
    });
    storage.avera_last_transport = "ble";
    storage.avera_last_device_id = "AVERA-V2-1ADA";
    storage.avera_last_ble_id = bleDevice.id;

    Object.defineProperty(globalThis, "navigator", {
      value: {
        bluetooth: {
          getDevices: vi.fn().mockResolvedValue([bleDevice]),
        },
      },
      writable: true,
      configurable: true,
    });

    const ok = await deviceManager.autoReconnect();
    expect(ok).toBe(true);
    expect(deviceManager.getState().connectionState).toBe("connected");
    expect(deviceManager.getState().transport).toBe("ble");
    expect(deviceManager.getState().deviceId).toBe("AVERA-V2-1ADA");
    expect(useDeviceStore.getState().bleReconnectNotice).toBeNull();
    expect(bleDevice.watchAdvertisements).toHaveBeenCalledTimes(1);
  });

  it("sets permission-not-persisted notice cleanly when getDevices returns empty", async () => {
    storage.avera_last_transport = "ble";
    storage.avera_last_device_id = "AVERA-V2-1ADA";

    Object.defineProperty(globalThis, "navigator", {
      value: {
        bluetooth: {
          getDevices: vi.fn().mockResolvedValue([]),
        },
      },
      writable: true,
      configurable: true,
    });

    const ok = await deviceManager.autoReconnect();
    expect(ok).toBe(false);
    expect(deviceManager.getState().connectionState).toBe("disconnected");
    expect(useDeviceStore.getState().bleReconnectNotice).toEqual({
      deviceId: "AVERA-V2-1ADA",
      reason: "permission-not-persisted",
    });
    expect(storage.avera_last_device_id).toBe("AVERA-V2-1ADA");
  });

  it("sets out-of-range notice when permitted device fails to respond after reload", async () => {
    const bleDevice = createMockBleDevice({ failDirectConnectOnce: true });
    bleDevice.watchAdvertisements = vi.fn().mockRejectedValue(new Error("scan aborted"));
    storage.avera_last_transport = "ble";
    storage.avera_last_device_id = "AVERA-V2-1ADA";
    storage.avera_last_ble_id = bleDevice.id;

    Object.defineProperty(globalThis, "navigator", {
      value: {
        bluetooth: {
          getDevices: vi.fn().mockResolvedValue([bleDevice]),
        },
      },
      writable: true,
      configurable: true,
    });

    const ok = await deviceManager.autoReconnect(true);
    expect(ok).toBe(false);
    expect(deviceManager.getState().connectionState).toBe("disconnected");
    expect(useDeviceStore.getState().bleReconnectNotice).toEqual({
      deviceId: "AVERA-V2-1ADA",
      reason: "out-of-range",
    });
  });

  it("disconnect clears stored BLE session keys and notice", async () => {
    storage.avera_last_transport = "ble";
    storage.avera_last_device_id = "AVERA-V2-1ADA";
    storage.avera_last_ble_id = "bt-avera-1ada";
    useDeviceStore.getState().setBleReconnectNotice({
      deviceId: "AVERA-V2-1ADA",
      reason: "permission-not-persisted",
    });

    await deviceManager.disconnect();

    expect(storage.avera_last_transport).toBeUndefined();
    expect(storage.avera_last_device_id).toBeUndefined();
    expect(storage.avera_last_ble_id).toBeUndefined();
    expect(useDeviceStore.getState().bleReconnectNotice).toBeNull();
  });
});
