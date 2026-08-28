-- ============================================================================
-- V1013 - Media pipeline state
--
-- Three columns the media module needs and that V1005 did not anticipate,
-- because V1005 described the media schema before the pipeline existed.
--
-- References:
--   docs/architecture/adr/0004-signed-url-media-pipeline.md
--   docs/security/THREAT_MODEL.md T-10, T-21
--   backend/api/src/main/java/com/nexora/media/domain/MediaProcessingWorker.java
-- ============================================================================

-- ---------------------------------------------------------------------------
-- scan_verdict / scanned_at
--
-- The malware verdict is RECORDED, not inferred from the asset reaching READY.
-- Four values, and the fourth is the reason this column exists:
--
--   CLEAN      - a scanner looked and found nothing
--   INFECTED   - a scanner looked and found something
--   UNAVAILABLE- no scanner could be reached; the asset was deferred, not decided
--   UNSCANNED  - no scanner is configured at all
--
-- Collapsing UNSCANNED into CLEAN would make a local development pipeline
-- indistinguishable from a production one in the data, and "we scan uploads"
-- would then be provable from a table that proves nothing (brief section 69).
-- ---------------------------------------------------------------------------

ALTER TABLE media_asset
    ADD COLUMN scan_verdict varchar(16) NULL,
    ADD COLUMN scanned_at   timestamptz NULL,
    ADD COLUMN processing_attempts integer NOT NULL DEFAULT 0;

ALTER TABLE media_asset
    ADD CONSTRAINT media_asset_scan_verdict_valid CHECK (
        scan_verdict IS NULL
        OR scan_verdict IN ('CLEAN', 'INFECTED', 'UNAVAILABLE', 'UNSCANNED')
    ),
    ADD CONSTRAINT media_asset_processing_attempts_sane CHECK (
        processing_attempts >= 0 AND processing_attempts <= 100
    );

COMMENT ON COLUMN media_asset.scan_verdict IS
    'Recorded malware verdict. UNSCANNED is stored distinctly from CLEAN so a pipeline run with no '
    'scanner configured never reads as a scanned one.';
COMMENT ON COLUMN media_asset.scanned_at IS
    'When the verdict was reached. Null while scan_verdict is null.';
COMMENT ON COLUMN media_asset.processing_attempts IS
    'Bounds retries. Without it, status=FAILED is reclaimed by the worker forever: an asset that cannot '
    'be processed becomes a permanent CPU cost that presents as a healthy worker under load.';

-- The pipeline queue index from V1005 selects on status alone, so an exhausted
-- asset stayed in it. Replaced with one that also excludes exhausted rows, which
-- is what keeps the queue index proportional to real work rather than to history.
DROP INDEX IF EXISTS media_asset_pipeline_idx;
CREATE INDEX media_asset_pipeline_idx
    ON media_asset (created_at)
    WHERE status IN ('UPLOADED', 'PROCESSING', 'FAILED')
      AND deleted_at IS NULL
      AND processing_attempts < 5;

-- ---------------------------------------------------------------------------
-- posts_post.state
--
-- V1005 permits an AWAITING_MEDIA state and indexes for it. Nothing sets it: a
-- post is published with its media already READY, or published as text. The
-- state stays in the constraint because a scheduled-post or slow-video flow will
-- need it, and dropping and re-adding a check constraint on a large table later
-- is a lock we would rather not take.
--
-- Recorded here rather than left implicit so that the unused index is a known
-- decision and not an oversight somebody rediscovers.
-- ---------------------------------------------------------------------------
