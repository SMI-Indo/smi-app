BEGIN;

CREATE TABLE public."EmailJob" (
  "id" TEXT PRIMARY KEY,
  "kind" TEXT NOT NULL,
  "recipient" TEXT,
  "subject" TEXT,
  "lines" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "payload" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseToken" TEXT,
  "firstSendAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3)
);

CREATE INDEX "EmailJob_status_nextAttemptAt_idx" ON public."EmailJob" ("status", "nextAttemptAt");
CREATE INDEX "EmailJob_finishedAt_idx" ON public."EmailJob" ("finishedAt");
ALTER TABLE public."EmailJob" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public."EmailJob" FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public."EmailJob" FROM authenticated;
  END IF;
END $$;

COMMIT;
