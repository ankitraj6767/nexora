-- Verified codecs of an encoder-produced HLS rendition. Older renditions were not
-- inspected at encode time; leave them unknown instead of reconstructing metadata.
ALTER TABLE media_variant ADD COLUMN hls_codecs varchar(32);
ALTER TABLE media_variant ADD CONSTRAINT media_variant_hls_codecs_valid CHECK (
    hls_codecs IS NULL OR (
        variant IN ('HLS_360', 'HLS_480', 'HLS_720', 'HLS_1080')
        AND hls_codecs ~ '^avc1\.[0-9a-f]{6}(,mp4a\.40\.2)?$'
    )
);
COMMENT ON COLUMN media_variant.hls_codecs IS
    'Verified AVC SPS codec identifier and optional AAC-LC, derived from the encoded rendition; NULL means unknown.';
