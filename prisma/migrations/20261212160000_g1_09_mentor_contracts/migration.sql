-- ==============================================================================
-- ROSPIN Platform — Module 3: Deconturi
-- Migration: 20261212160000_g1_09_mentor_contracts (#69 / ADR-0004)
--
-- Purely additive migration supporting:
--   1. Official ROSPIN Google Form line fields (supplierCui, description)
--   2. Deterministic foreign-currency conversion metadata on ExpenseLine (integer micros)
--   3. Automatic local OCR redaction metadata on Attachment (BP-03 / #70)
--   4. Expanded ReceiptExtraction.suggestions allowlist for optional supplierCui,
--      detectedCurrency, and foreignAmountMinor hints
-- ==============================================================================

-- 1. AttachmentClassificationSource + AttachmentAutoRedactionStatus
ALTER TYPE "AttachmentClassificationSource" ADD VALUE IF NOT EXISTS 'AUTO_OCR_REDACTION';

CREATE TYPE "AttachmentAutoRedactionStatus" AS ENUM ('NONE', 'REDACTED', 'FAILED');

-- 2. Additive nullable columns on ExpenseLine (G0 RON-only rows remain 100% valid)
ALTER TABLE "ExpenseLine"
  ADD COLUMN "supplierCui" TEXT,
  ADD COLUMN "description" TEXT,
  ADD COLUMN "originalCurrency" TEXT,
  ADD COLUMN "originalAmountMinor" INTEGER,
  ADD COLUMN "exchangeRateMicros" INTEGER,
  ADD COLUMN "exchangeRateDate" DATE,
  ADD COLUMN "exchangeRateSource" TEXT,
  ADD COLUMN "exchangeRateVerifiedById" TEXT,
  ADD COLUMN "exchangeRateVerifiedAt" TIMESTAMP(3);

ALTER TABLE "ExpenseLine"
  ADD CONSTRAINT "ExpenseLine_exchangeRateVerifiedById_fkey"
  FOREIGN KEY ("exchangeRateVerifiedById") REFERENCES "User"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Coherent foreign-currency metadata:
-- - RON / null currency MUST NOT carry partial foreign-currency fields
-- - Non-RON ISO-4217 currency MUST carry positive integer originalAmountMinor & exchangeRateMicros,
--   a reference date, and a non-empty rate source.
ALTER TABLE "ExpenseLine" ADD CONSTRAINT "ExpenseLine_foreign_currency_coherent" CHECK (
  (
    ("originalCurrency" IS NULL OR "originalCurrency" = 'RON')
    AND "originalAmountMinor" IS NULL
    AND "exchangeRateMicros" IS NULL
    AND "exchangeRateDate" IS NULL
    AND "exchangeRateSource" IS NULL
    AND "exchangeRateVerifiedById" IS NULL
    AND "exchangeRateVerifiedAt" IS NULL
  )
  OR (
    "originalCurrency" IS NOT NULL
    AND "originalCurrency" <> 'RON'
    AND "originalCurrency" ~ '^[A-Z]{3}$'
    AND "originalAmountMinor" IS NOT NULL
    AND "originalAmountMinor" > 0
    AND "originalAmountMinor" <= 1000000000
    AND "exchangeRateMicros" IS NOT NULL
    AND "exchangeRateMicros" > 0
    AND "exchangeRateMicros" <= 1000000000
    AND (("originalAmountMinor"::bigint * "exchangeRateMicros"::bigint + 500000) / 1000000) BETWEEN 1 AND 1000000000
    AND "exchangeRateDate" IS NOT NULL
    AND "exchangeRateSource" IS NOT NULL
    AND length(btrim("exchangeRateSource")) > 0
  )
);

-- Finance verification metadata must be set atomically (both actor & timestamp, or neither)
ALTER TABLE "ExpenseLine" ADD CONSTRAINT "ExpenseLine_exchange_rate_verification_coherent" CHECK (
  ("exchangeRateVerifiedById" IS NULL AND "exchangeRateVerifiedAt" IS NULL)
  OR ("exchangeRateVerifiedById" IS NOT NULL AND "exchangeRateVerifiedAt" IS NOT NULL)
);

-- 3. Additive auto-redaction metadata on Attachment (BP-03 / #70)
ALTER TABLE "Attachment"
  ADD COLUMN "autoRedactionStatus" "AttachmentAutoRedactionStatus" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "autoRedactionDetectedKinds" JSONB;

-- Strict allowlist: deduplicated category codes ONLY ("IBAN", "CNP"), rejecting raw IBAN/CNP values
-- in any format, arbitrary strings, non-string JSON elements, and duplicates.
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_autoRedactionDetectedKinds_safe" CHECK (
  "autoRedactionDetectedKinds" IS NULL
  OR (
    jsonb_typeof("autoRedactionDetectedKinds") = 'array'
    AND jsonb_array_length("autoRedactionDetectedKinds") <= 2
    AND NOT jsonb_path_exists(
      "autoRedactionDetectedKinds",
      'strict $[*] ? (!(@.type() == "string" && (@ == "IBAN" || @ == "CNP")))'
    )
    AND (
      jsonb_array_length("autoRedactionDetectedKinds") < 2
      OR "autoRedactionDetectedKinds"->0 <> "autoRedactionDetectedKinds"->1
    )
  )
);

-- 4. Additively expand ReceiptExtraction.suggestions allowlist with optional #69/#70 OCR hints
ALTER TABLE "ReceiptExtraction" DROP CONSTRAINT "ReceiptExtraction_suggestions_shape";
ALTER TABLE "ReceiptExtraction" ADD CONSTRAINT "ReceiptExtraction_suggestions_shape" CHECK (
  "suggestions" IS NULL
  OR CASE
    WHEN jsonb_typeof("suggestions") = 'object' THEN
      ("suggestions" - ARRAY[
        'supplier', 'supplierCui', 'documentDate', 'documentType', 'documentNumber',
        'amountMinor', 'beneficiaryCui', 'detectedCurrency', 'foreignAmountMinor',
        'warnings', 'evidence', 'engineVersion', 'parserVersion'
      ]) = '{}'::jsonb
      AND octet_length("suggestions"::text) <= 16384
    ELSE false
  END
);
