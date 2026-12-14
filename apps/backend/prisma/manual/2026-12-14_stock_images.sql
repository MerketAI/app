-- Quick Care's shared picture library: reviewed, text-free backgrounds for
-- healthcare posts, tagged by topic. Not owned by any provider; posts use one
-- before paying an image model. Rows come from scripts/seed-stock-images.ts.
-- Idempotent, so it is safe on a database `prisma db push` already updated.

CREATE TABLE IF NOT EXISTS "stock_images" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "style" TEXT,
    "mood" TEXT,
    "colours" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "dominant_hex" TEXT,
    "people" TEXT,
    "text_safe_area" TEXT,
    "season" TEXT,
    "url" TEXT NOT NULL,
    "url_1080" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "prompt" TEXT,
    "qa_flag" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL DEFAULT 'magnific',
    "source_id" TEXT,
    "usage_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "stock_images_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "stock_images_slug_key" ON "stock_images"("slug");
CREATE INDEX IF NOT EXISTS "stock_images_topic_active_idx" ON "stock_images"("topic", "active");
CREATE INDEX IF NOT EXISTS "stock_images_category_idx" ON "stock_images"("category");
