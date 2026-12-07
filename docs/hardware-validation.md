# AVERA Uno — USB Serial Hardware Validation Procedure

This procedure validates the complete data flow from the Arduino Uno + DHT11 through AVERA Console.

## Prerequisites

- Arduino Uno with DHT11 sensor connected (DATA on D2, VCC 5 V, GND)
- `uno_env_dev.ino` flashed and running
- AVERA Console running locally (`bun dev`) on a Chromium-based browser **or** Firefox 159+ with `dom.webserial.enabled = true` in `about:config`
- Arduino IDE Serial Monitor **closed** (or any other program holding the port)

---

## Step 1 — Confirm Arduino is transmitting

Open Arduino IDE Serial Monitor at 115200 baud while nothing else is connected. You should see JSON lines similar to:

```json
{"v":1,"type":"hello","device":"AVERA-UNO-DEV","firmware":"0.1.0"}
{"v":1,"type":"telemetry","device":"AVERA-UNO-DEV","seq":1,"uptime_ms":2000,"sensors":{"ambient_temperature_c":24.3}}
```

**Close Serial Monitor before proceeding.**

---

## Step 2 — Start AVERA Console

```
bun dev
```

Open `http://localhost:3000` in the browser. Navigate to **Hardware & Adapters** (Devices page).

---

## Step 3 — Connect via USB Serial

1. Plug the Arduino Uno into USB.
2. In the **Development Hardware** section at the bottom of the Devices page, click **Connect USB Serial**.
3. The browser port-picker dialog will appear. Select the port corresponding to your Arduino (usually `USB Serial Device` or `ttyUSB0` / `ttyACM0`).
4. Click **Connect**.

**Expected:**
- Status changes to `CONNECTING` then `CONNECTED`.
- Device ID: `AVERA-UNO-DEV`
- Hardware: `Arduino Uno (Rev3)`
- Transport: `USB Serial`
- Baud rate: `115200`
- DHT11 Status: `WAITING...` briefly, then `HEALTHY`

**Note:** Opening the serial port triggers an Arduino Uno reset (DTR pulse). The firmware will restart and re-send its `hello` packet within ~2 seconds. This is expected behaviour.

---

## Step 4 — Verify hello announcement

Within 2–3 seconds of connecting, the **Firmware** row should update from `awaiting hello...` to `0.1.0` (or the actual firmware version string in the sketch).

If the Arduino reset took longer, the firmware field will update on the next `hello` broadcast.

---

## Step 5 — Observe live temperature updates

Watch the ambient temperature readout at the top of the development card. It should update approximately every 2 seconds.

**Expected:**
- Temperature displays in °C with one decimal place (e.g. `24.3 °C ambient`)
- **Last Telemetry** row updates to `just now`
- DHT11 Status: `HEALTHY`

Verify the temperature is plausible for the room environment.

---

## Step 6 — Simulate DHT11 sensor failure

1. With the USB cable still connected, **disconnect the DHT11 DATA wire from D2** on the Uno.
2. Wait 3–5 seconds.

**Expected:**
- The ambient temperature readout goes to `—`
- DHT11 Status badge changes to **DHT11 ERROR** (red dot)
- DHT11 Status row reads: `READ FAILURE`
- Error Code row appears: `READ_FAILED`
- Transport **remains `CONNECTED`** — the USB link does not drop
- Last Telemetry timestamp will not update (sensor is not writing)

---

## Step 7 — Verify sensor recovery

1. **Reconnect the DHT11 DATA wire to D2.**
2. Wait 3–5 seconds.

**Expected:**
- DHT11 Status returns to `HEALTHY` (green dot)
- Ambient temperature resumes updating
- Error Code row disappears
- Last Telemetry updates to `just now`

---

## Step 8 — Verify USB disconnection

1. **Unplug the USB cable** from the Uno (or the host).

**Expected:**
- Status changes to `DISCONNECTED`
- Ambient temperature clears to `—`
- The Development Hardware section reverts to the **Connect USB Serial** button
- No browser error dialogs or crashes

---

## Step 9 — Reconnect and verify full recovery

1. Plug the USB cable back in.
2. Click **Connect USB Serial** again.
3. Select the same port.

**Expected:**
- Full connection re-establishes
- `hello` packet received, firmware version shown
- Telemetry resumes
- Sensor health returns to `HEALTHY`

No stale state from the previous session should be visible.

---

## Step 10 — Verify data isolation

While connected, navigate to the **Vitals** page.

**Expected:**
- Ambient temperature from the DHT11 does NOT appear in Vitals cards
- Skin temperature, heart rate, SpO₂, HRV are all `—` (no Uno data for those)
- No physiological metrics are affected by the DHT11 reading

---

## Pass / Fail Criteria

| Check | Pass condition |
|---|---|
| `hello` received | Firmware version displayed within 5 s |
| Telemetry flowing | Temperature updates every ~2 s |
| Sensor failure | `READ FAILURE` shown; transport stays `CONNECTED` |
| Sensor recovery | `HEALTHY` and temperature resume without reconnect |
| USB unplug | `DISCONNECTED` state; clean UI |
| Reconnect | Full re-establishment; no stale data |
| Data isolation | No DHT11 data in Vitals or physiological calculations |
| Browser console | No uncaught errors during any step |

---

## Known Limitations

- **Firefox 159+**: Web Serial is behind a flag (`dom.webserial.enabled`). Feature detection works; the UI shows the appropriate message if the flag is off.
- **Port busy**: If the Arduino IDE Serial Monitor is open, `port.open()` will throw `NetworkError`. Close the monitor and retry.
- **Arduino reset on connect**: The DTR pulse resets the Uno. The first `hello` packet arrives after the boot delay (~2 s). Telemetry is accepted without waiting for `hello`.
- **Stale telemetry threshold**: The UI marks telemetry as `STALE` after 15 seconds without a valid reading. This is distinct from transport disconnection.

