-- [G1-01] (#18, for #22) Cache of perceptual page hashes, in its own table so that "Attachment" stays a V1 table.
-- Purely additive: nothing that exists is altered. ADR: docs/decisions/ADR-0001-g1-additive-schema.md

-- CreateTable
CREATE TABLE "AttachmentPerceptualHash" (
    "id" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "algorithmVersion" TEXT NOT NULL,
    "pageHashes" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AttachmentPerceptualHash_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AttachmentPerceptualHash_attachmentId_contentHash_algorithm_key" ON "AttachmentPerceptualHash"("attachmentId", "contentHash", "algorithmVersion");

-- AddForeignKey
ALTER TABLE "AttachmentPerceptualHash" ADD CONSTRAINT "AttachmentPerceptualHash_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "Attachment"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Manual PostgreSQL constraints (NOT expressible in schema.prisma)
ALTER TABLE "AttachmentPerceptualHash" ADD CONSTRAINT "AttachmentPerceptualHash_contentHash_format" CHECK ("contentHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "AttachmentPerceptualHash" ADD CONSTRAINT "AttachmentPerceptualHash_algorithmVersion_format" CHECK ("algorithmVersion" ~ '^[A-Za-z0-9][A-Za-z0-9._:+-]{0,63}$');
-- At most 10 pages, each null or "<version>:<hex>" (at most 32 + 1 + 192 characters; today 153), so neither
-- text of the document nor an unbounded value fits. [] and all-null are valid: nothing usable to compare.
ALTER TABLE "AttachmentPerceptualHash" ADD CONSTRAINT "AttachmentPerceptualHash_pageHashes_shape" CHECK (
  CASE
    WHEN jsonb_typeof("pageHashes") = 'array' THEN
      jsonb_array_length("pageHashes") <= 10
      AND NOT jsonb_path_exists(
        "pageHashes",
        'strict $[*] ? (!(@.type() == "null" || (@.type() == "string" && @ like_regex "^[a-z0-9][a-z0-9.-]{0,31}:[0-9a-f]{16,192}$")))'
      )
    ELSE false
  END
);
