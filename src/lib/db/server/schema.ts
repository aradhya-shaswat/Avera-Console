import {
  pgTable,
  text,
  integer,
  real,
  boolean,
  timestamp,
  jsonb,
  uuid,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  externalId: text("external_id").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const userProfiles = pgTable(
  "user_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull().unique(),
    email: text("email").notNull(),
    fullName: text("full_name").notNull(),
    username: text("username").notNull().unique(),
    avatarUrl: text("avatar_url"),
    age: integer("age").default(28),
    weightKg: real("weight_kg").default(72),
    maxHr: integer("max_hr").default(188),
    sleepGoalHours: real("sleep_goal_hours").default(8.0),
    onboardingCompleted: boolean("onboarding_completed").default(false).notNull(),
    onboardingStep: integer("onboarding_step").default(1).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    index("user_profile_user_id_idx").on(t.userId),
    index("user_profile_username_idx").on(t.username),
  ]
);

export const heartRateRecords = pgTable(
  "heart_rate_records",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    deviceId: text("device_id").notNull(),
    bpm: integer("bpm").notNull(),
    confidence: real("confidence"),
    quality: text("quality"),
    source: text("source").notNull(),
    algorithmVersion: text("algorithm_version"),
    recordedAt: timestamp("recorded_at").notNull(),
    syncedAt: timestamp("synced_at").defaultNow().notNull(),
    localVersion: integer("local_version").notNull().default(1),
  },
  (t) => [
    index("hr_user_time_idx").on(t.userId, t.recordedAt),
    index("hr_device_idx").on(t.deviceId),
  ]
);

export const pulseIntervalRecords = pgTable(
  "pulse_interval_records",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    deviceId: text("device_id").notNull(),
    intervalMs: integer("interval_ms").notNull(),
    rrIntervalMs: integer("rr_interval_ms"),
    artifactFlag: boolean("artifact_flag").default(false).notNull(),
    source: text("source").notNull(),
    algorithmVersion: text("algorithm_version"),
    recordedAt: timestamp("recorded_at").notNull(),
    syncedAt: timestamp("synced_at").defaultNow().notNull(),
    localVersion: integer("local_version").notNull().default(1),
  },
  (t) => [index("pi_user_time_idx").on(t.userId, t.recordedAt)]
);

export const sleepSessions = pgTable(
  "sleep_sessions",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    deviceId: text("device_id").notNull(),
    startAt: timestamp("start_at").notNull(),
    endAt: timestamp("end_at").notNull(),
    durationMinutes: integer("duration_minutes").notNull(),
    inBedMinutes: integer("in_bed_minutes"),
    lightMinutes: integer("light_minutes").notNull(),
    deepMinutes: integer("deep_minutes").notNull(),
    remMinutes: integer("rem_minutes").notNull(),
    awakeMinutes: integer("awake_minutes").notNull(),
    cycles: integer("cycles"),
    stages: jsonb("stages"),
    avgHrDuringSleep: integer("avg_hr_during_sleep"),
    avgHrvDuringSleep: real("avg_hrv_during_sleep"),
    respiratoryDisturbanceIndex: real("respiratory_disturbance_index"),
    source: text("source").notNull(),
    isEstimate: boolean("is_estimate").default(false).notNull(),
    algorithmVersion: text("algorithm_version"),
    syncedAt: timestamp("synced_at").defaultNow().notNull(),
    localVersion: integer("local_version").notNull().default(1),
  },
  (t) => [index("sleep_user_time_idx").on(t.userId, t.startAt)]
);

export const activitySessions = pgTable(
  "activity_sessions",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    deviceId: text("device_id").notNull(),
    type: text("type").notNull(),
    startAt: timestamp("start_at").notNull(),
    endAt: timestamp("end_at").notNull(),
    durationMinutes: integer("duration_minutes").notNull(),
    strain: real("strain").notNull(),
    avgHr: integer("avg_hr"),
    maxHr: integer("max_hr"),
    hrZones: jsonb("hr_zones"),
    kilojoules: real("kilojoules"),
    source: text("source").notNull(),
    algorithmVersion: text("algorithm_version"),
    syncedAt: timestamp("synced_at").defaultNow().notNull(),
    localVersion: integer("local_version").notNull().default(1),
  },
  (t) => [index("activity_user_time_idx").on(t.userId, t.startAt)]
);

export const spo2Records = pgTable(
  "spo2_records",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    deviceId: text("device_id").notNull(),
    percent: real("percent").notNull(),
    confidence: real("confidence"),
    quality: text("quality"),
    isEstimate: boolean("is_estimate").default(true).notNull(),
    source: text("source").notNull(),
    algorithmVersion: text("algorithm_version"),
    recordedAt: timestamp("recorded_at").notNull(),
    syncedAt: timestamp("synced_at").defaultNow().notNull(),
    localVersion: integer("local_version").notNull().default(1),
  },
  (t) => [
    index("spo2_user_time_idx").on(t.userId, t.recordedAt),
    index("spo2_device_idx").on(t.deviceId),
  ]
);

export const skinTemperatureRecords = pgTable(
  "skin_temperature_records",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    deviceId: text("device_id").notNull(),
    celsius: real("celsius").notNull(),
    deviationFromBaseline: real("deviation_from_baseline"),
    isEstimate: boolean("is_estimate").default(true).notNull(),
    quality: text("quality"),
    source: text("source").notNull().default("ble"),
    algorithmVersion: text("algorithm_version"),
    recordedAt: timestamp("recorded_at").notNull(),
    syncedAt: timestamp("synced_at").defaultNow().notNull(),
    localVersion: integer("local_version").notNull().default(1),
  },
  (t) => [
    index("skin_temp_user_time_idx").on(t.userId, t.recordedAt),
    index("skin_temp_device_idx").on(t.deviceId),
  ]
);

export const dailySummaries = pgTable(
  "daily_summaries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    deviceId: text("device_id").notNull(),
    date: text("date").notNull(),
    recoveryScore: integer("recovery_score"),
    strain: real("strain"),
    activityIndex: real("activity_index"),
    stepCount: integer("step_count"),
    activeMinutes: integer("active_minutes"),
    restingHr: integer("resting_hr"),
    overnightHrv: real("overnight_hrv"),
    overnightPrvRmssd: real("overnight_prv_rmssd"),
    sleepDurationMinutes: integer("sleep_duration_minutes"),
    avgSpO2: real("avg_spo2"),
    avgTemperatureDeviation: real("avg_temperature_deviation"),
    avgSkinTempCelsius: real("avg_skin_temp_celsius"),
    avgRespiratoryRate: real("avg_respiratory_rate"),
    algorithmVersion: text("algorithm_version"),
    generatedAt: timestamp("generated_at").notNull(),
    syncedAt: timestamp("synced_at").defaultNow().notNull(),
    localVersion: integer("local_version").notNull().default(1),
  },
  (t) => [
    index("summary_user_date_idx").on(t.userId, t.date),
    uniqueIndex("summary_user_device_date_idx").on(t.userId, t.deviceId, t.date),
  ]
);

