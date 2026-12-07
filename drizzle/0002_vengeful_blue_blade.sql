CREATE TABLE "skin_temperature_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" text NOT NULL,
	"celsius" real NOT NULL,
	"deviation_from_baseline" real,
	"is_estimate" boolean DEFAULT true NOT NULL,
	"quality" text,
	"source" text DEFAULT 'ble' NOT NULL,
	"algorithm_version" text,
	"recorded_at" timestamp NOT NULL,
	"synced_at" timestamp DEFAULT now() NOT NULL,
	"local_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spo2_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" text NOT NULL,
	"percent" real NOT NULL,
	"confidence" real,
	"quality" text,
	"is_estimate" boolean DEFAULT true NOT NULL,
	"source" text NOT NULL,
	"algorithm_version" text,
	"recorded_at" timestamp NOT NULL,
	"synced_at" timestamp DEFAULT now() NOT NULL,
	"local_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "activity_sessions" ADD COLUMN "kilojoules" real;--> statement-breakpoint
ALTER TABLE "daily_summaries" ADD COLUMN "activity_index" real;--> statement-breakpoint
ALTER TABLE "daily_summaries" ADD COLUMN "step_count" integer;--> statement-breakpoint
ALTER TABLE "daily_summaries" ADD COLUMN "active_minutes" integer;--> statement-breakpoint
ALTER TABLE "daily_summaries" ADD COLUMN "overnight_prv_rmssd" real;--> statement-breakpoint
ALTER TABLE "daily_summaries" ADD COLUMN "avg_skin_temp_celsius" real;--> statement-breakpoint
ALTER TABLE "daily_summaries" ADD COLUMN "local_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "sleep_sessions" ADD COLUMN "in_bed_minutes" integer;--> statement-breakpoint
ALTER TABLE "sleep_sessions" ADD COLUMN "cycles" integer;--> statement-breakpoint
ALTER TABLE "sleep_sessions" ADD COLUMN "avg_hr_during_sleep" integer;--> statement-breakpoint
ALTER TABLE "sleep_sessions" ADD COLUMN "avg_hrv_during_sleep" real;--> statement-breakpoint
ALTER TABLE "sleep_sessions" ADD COLUMN "respiratory_disturbance_index" real;--> statement-breakpoint
ALTER TABLE "skin_temperature_records" ADD CONSTRAINT "skin_temperature_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spo2_records" ADD CONSTRAINT "spo2_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "skin_temp_user_time_idx" ON "skin_temperature_records" USING btree ("user_id","recorded_at");--> statement-breakpoint
CREATE INDEX "skin_temp_device_idx" ON "skin_temperature_records" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX "spo2_user_time_idx" ON "spo2_records" USING btree ("user_id","recorded_at");--> statement-breakpoint
CREATE INDEX "spo2_device_idx" ON "spo2_records" USING btree ("device_id");--> statement-breakpoint
DO $$
DECLARE
  dup_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO dup_count
  FROM (
    SELECT "user_id", "device_id", "date"
    FROM "daily_summaries"
    GROUP BY "user_id", "device_id", "date"
    HAVING COUNT(*) > 1
  ) duplicates;
  IF dup_count > 0 THEN
    RAISE EXCEPTION 'Cannot create unique index summary_user_device_date_idx: found % duplicate (user_id, device_id, date) groups in daily_summaries. Reconcile duplicates manually before retrying migration.', dup_count;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "summary_user_device_date_idx" ON "daily_summaries" USING btree ("user_id","device_id","date");