-- The retry schedule for deliveries (#327). Existing failed deliveries get no
-- next_attempt_at, so they stay failed until someone presses Retry.
ALTER TABLE "deliveries" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "auto_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "deliveries_status_next_attempt_idx" ON "deliveries" USING btree ("status","next_attempt_at");