-- ============================================================================
-- V1028 - Video: when a processing attempt started
--
-- Images are processed inside one short pass, so a crashed attempt is simply
-- re-claimed on the next one. A video transcode runs for minutes on its own
-- executor, so "PROCESSING" alone cannot tell an attempt in progress from one
-- whose worker died. The start time is the lease: VideoProcessingWorker
-- re-claims a PROCESSING video only once this is older than its lease.
--
-- Additive and nullable; the previous release never reads it.
-- ============================================================================

ALTER TABLE media_asset ADD COLUMN processing_started_at timestamptz NULL;

COMMENT ON COLUMN media_asset.processing_started_at IS
    'When the current processing attempt was claimed. The video worker''s lease.';

-- The video worker's queue, separate from the image pipeline index so neither scans the other's rows.
CREATE INDEX media_asset_video_pipeline_idx ON media_asset (created_at)
    WHERE kind = 'VIDEO' AND deleted_at IS NULL
      AND status IN ('UPLOADED', 'PROCESSING', 'FAILED');
