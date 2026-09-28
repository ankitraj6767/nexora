-- =============================================================================
-- V1045 — Video captions (WebVTT).
--
-- A caption is uploaded like any other asset — a ticket for text/vtt, a presigned
-- PUT, /complete — and becomes a media_asset of kind CAPTION. The processing worker
-- parses it strictly (WEBVTT header, cue timings, a cue ceiling), strips every tag
-- from the cue text so what is stored and served is plain text, and promotes the
-- re-serialised file, never the upload, to the media bucket.
--
-- Attaching it to a video is the row below: one caption per language per video,
-- both assets owned by the same account (enforced in MediaService, not here — the
-- two owner ids live on media_asset). A caption asset is attached to exactly one
-- video, so deleting the caption row and the asset go together.
--
-- No user column: the owner is the video's, and both assets cascade on erasure
-- (MediaAccountErasure deletes media_asset by owner_id).
-- =============================================================================
ALTER TABLE media_asset DROP CONSTRAINT IF EXISTS media_asset_kind_valid;
ALTER TABLE media_asset ADD CONSTRAINT media_asset_kind_valid
    CHECK (kind IN ('IMAGE', 'VIDEO', 'GIF', 'AUDIO', 'DOCUMENT', 'CAPTION'));

CREATE TABLE media_caption (
    id               uuid         NOT NULL PRIMARY KEY,
    video_asset_id   uuid         NOT NULL REFERENCES media_asset(id) ON DELETE CASCADE,
    caption_asset_id uuid         NOT NULL REFERENCES media_asset(id) ON DELETE CASCADE,
    -- BCP-47, canonical case (en, en-GB, zh-Hant-TW). Validated by the application.
    language         varchar(35)  NOT NULL,
    label            varchar(80)  NOT NULL,
    created_at       timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT media_caption_language_unique UNIQUE (video_asset_id, language),
    CONSTRAINT media_caption_asset_unique UNIQUE (caption_asset_id),
    CONSTRAINT media_caption_distinct_assets CHECK (video_asset_id <> caption_asset_id)
);
COMMENT ON TABLE media_caption IS
    'WebVTT caption tracks attached to a video asset, one per language. The file is a CAPTION media_asset whose '
    'ORIGINAL variant is the sanitised, re-serialised track. Rendered on MediaView.captions and as the SUBTITLES '
    'group of the signed HLS master playlist.';
