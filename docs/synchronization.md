# AEVRA Synchronization Protocol

Cloud synchronization is completely optional and must be explicitly enabled by the user.

## Privacy & Ownership Guarantees

1. **Explicit Opt-in:** The client does not initiate network calls to synchronization endpoints unless `NEXT_PUBLIC_CLOUD_SYNC_ENABLED=true`.
2. **Raw Telemetry Exclusion:** High-frequency PPG waveforms (`ppg_sample`), sub-second IMU arrays (`imu_sample`), and local ambient serial temperature (`ambient_temperature`) are strictly retained locally in IndexedDB and are never transmitted to cloud sync endpoints. Only validated derived sessions, summaries, and discrete physiological metrics are synchronized.
3. **User Ownership:** All cloud sync records are strictly scoped to the verified authenticated user (`users.id`) resolved server-side via Neon Auth sessions. Requests attempting ownership overrides or foreign entity PK collisions are rejected.

## Canonical Wire & Timestamp Contract

- **Canonical Timestamp Representation:** Discrete telemetry (`heart_rate`, `pulse_interval`, `spo2`, `skin_temperature`), session bounds (`sleep_session`, `activity_session`), and summary generation (`daily_summary`) use **UTC epoch milliseconds (`number > 0`)** internally and on sync payloads (`timestamp`, `startMs`, `endMs`, `generatedAt`).
- **Database Boundary Conversion:** `/api/sync` validates incoming timestamps strictly (`parseCanonicalTimestampMs`) and converts them explicitly to PostgreSQL `timestamp` via `new Date(epochMs)`. Missing or malformed timestamps are rejected; upload time is **never** substituted.
- **Timezone Day Attribution:** `daily_summary.date` uses the user's **local calendar date (`YYYY-MM-DD`)** via `localDateString()`, matching the local `[00:00:00.000, 23:59:59.999]` aggregation window.

## Synchronized Entity Contracts

| Entity Type | Required Fields | Optional Fields (Nullable, Never Fabricated) | Units & Validation | Postgres Table |
|---|---|---|---|---|
| `heart_rate` | `id` (UUID), `deviceId`, `timestamp` (epoch ms), `bpm`, `source` | `confidence`, `quality`, `algorithmVersion` | `bpm`: finite `20..300`; `confidence`: `0..1`; `unit` (if given): `"bpm"` | `heart_rate_records` (`recorded_at`) |
| `pulse_interval` | `id` (UUID), `deviceId`, `timestamp` (epoch ms), `intervalMs`, `source` | `rrIntervalMs`, `artifactFlag` (bool, default `false`), `algorithmVersion` | `intervalMs`: finite `200..3000` ms; `rrIntervalMs`: `200..3000`; `unit` (if given): `"ms"` | `pulse_interval_records` (`recorded_at`) |
| `spo2` | `id` (UUID), `deviceId`, `timestamp` (epoch ms), `percent`, `source` | `confidence`, `quality`, `isEstimate` (default `true`), `algorithmVersion` | `percent`: finite `70..100` %; `unit` (if given): `"%"`, `"percent"` | `spo2_records` (`recorded_at`) |
| `skin_temperature` (alias `temperature`) | `id` (UUID), `deviceId`, `timestamp` (epoch ms), `celsius`, `source` | `deviationFromBaseline`, `isEstimate` (default `true`), `quality`, `algorithmVersion` | `celsius`: finite `20..42` °C; `deviationFromBaseline`: `-20..20`; `unit` (if given): `"celsius"`, `"c"`, `"°c"` (non-Celsius rejected) | `skin_temperature_records` (`recorded_at`) |
| `sleep_session` | `id` (UUID), `deviceId`, `source`, `startMs`, `endMs`, `durationMinutes`, `awakeMinutes`, `lightMinutes`, `deepMinutes`, `remMinutes`, `stages` | `inBedMinutes`, `cycles`, `avgHrDuringSleep`, `avgHrvDuringSleep`, `respiratoryDisturbanceIndex`, `isEstimate`, `algorithmVersion` | `endMs >= startMs`; durations `>= 0` min; stage `confidence` `0..1` | `sleep_sessions` (`start_at`, `end_at`) |
| `activity_session` | `id` (UUID), `deviceId`, `source`, `type`, `startMs`, `endMs`, `durationMinutes`, `strain`, `hrZones` | `avgHr`, `maxHr`, `kilojoules`, `algorithmVersion` | `endMs >= startMs`; `strain`: `0..21`; `maxHr >= avgHr` | `activity_sessions` (`start_at`, `end_at`) |
| `daily_summary` | `id` (UUID), `deviceId`, `date` (valid `YYYY-MM-DD`), `generatedAt` (epoch ms), `algorithmVersion` | `recoveryScore`, `strain`, `activityIndex`, `stepCount`, `activeMinutes`, `restingHr`, `overnightHrv`, `overnightPrvRmssd`, `sleepDurationMinutes`, `avgSpO2`, `avgTemperatureDeviation`, `avgSkinTempCelsius`, `avgRespiratoryRate` | Unique per `(user_id, device_id, date)`; upserted by `(localVersion, generatedAt)` ordering | `daily_summaries` (`generated_at`, `synced_at`) |

## Endpoint Specification

### `GET /api/sync?since=<epoch_ms>`
Retrieves `daily_summaries` committed at or after `since` strictly for the authenticated user.

### `POST /api/sync`
Transfers a batch of local updates (`{ deviceId, since?, entities: [{ type, data, localVersion }] }`) with strict per-entity validation, ownership enforcement, and atomic `(localVersion, generatedAt)` conflict resolution for `daily_summary`.

**Response (200 OK):**
```json
{
  "accepted": ["entity-id-1"],
  "conflicts": [{ "entityId": "entity-id-2", "serverVersion": { ... } }],
  "rejected": [{ "entityId": "entity-id-3", "reason": "..." }],
  "branch": "production",
  "serverTime": 1730338800000
}
```
Transient database or timeout errors return HTTP `503` (never HTTP `200` with false `rejected[]` entries), leaving local pending queue entries intact for automatic retry.
