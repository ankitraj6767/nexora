package com.nexora.media.domain;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.HexFormat;
import java.util.regex.Pattern;

/** Closed HLS codec metadata extracted from our own encoder output, not upload-provided tags. */
final class HlsCodecs {

    private static final Pattern VALID = Pattern.compile("avc1\\.[0-9a-f]{6}(,mp4a\\.40\\.2)?");
    private static final int MAX_EXTRADATA = 16_384;

    private HlsCodecs() {
    }

    static boolean verified(String codecs) {
        return codecs != null && VALID.matcher(codecs).matches();
    }

    /** A generated MPEG-TS has exactly one H.264 stream and zero or one AAC-LC stream. */
    static String fromProbe(JsonNode output, boolean expectedAudio) {
        JsonNode streams = output.path("streams");
        if (!streams.isArray()) return null;
        String avc = null;
        boolean audio = false;
        for (JsonNode stream : streams) {
            switch (stream.path("codec_type").asText()) {
                case "video" -> {
                    if (avc != null || !"h264".equals(stream.path("codec_name").asText())) return null;
                    avc = avcFromSps(stream.path("extradata").asText());
                    if (avc == null) return null;
                }
                case "audio" -> {
                    if (audio || !"aac".equals(stream.path("codec_name").asText())
                            || !"LC".equals(stream.path("profile").asText())) return null;
                    audio = true;
                }
                default -> { return null; }
            }
        }
        // If the generated first segment is not enough to confirm the mapped audio layout,
        // do not assert the absence (or presence) of a format across the rendition.
        if (avc == null || audio != expectedAudio) return null;
        String codecs = avc + (audio ? ",mp4a.40.2" : "");
        return verified(codecs) ? codecs : null;
    }

    /** FFprobe -show_data prints Annex B SPS/PPS as hex, with an ASCII display after two spaces. */
    private static String avcFromSps(String extradata) {
        if (extradata.isBlank() || extradata.length() > MAX_EXTRADATA) return null;
        StringBuilder hex = new StringBuilder();
        for (String line : extradata.split("\\R")) {
            if (line.isBlank()) continue;
            int colon = line.indexOf(':');
            if (colon < 0 || !line.substring(0, colon).trim().matches("[0-9a-fA-F]{8}")) return null;
            String bytes = line.substring(colon + 1).stripLeading();
            int display = bytes.indexOf("  ");
            if (display >= 0) bytes = bytes.substring(0, display);
            if (!bytes.matches("[0-9a-fA-F ]+")) return null;
            hex.append(bytes.replace(" ", ""));
        }
        byte[] bytes;
        try {
            bytes = HexFormat.of().parseHex(hex);
        } catch (IllegalArgumentException e) {
            return null;
        }
        // RFC 6381 AVC identifier: profile_idc, constraint flags, level_idc, from SPS bytes.
        String found = null;
        for (int i = 0; i + 6 < bytes.length; i++) {
            if (bytes[i] != 0 || bytes[i + 1] != 0) continue;
            int nal = bytes[i + 2] == 1 ? i + 3
                    : bytes[i + 2] == 0 && bytes[i + 3] == 1 ? i + 4 : -1;
            if (nal < 0 || nal + 3 >= bytes.length || (bytes[nal] & 0x1f) != 7) continue;
            // This encoder emits H.264 Main Profile. Do not accept arbitrary SPS types.
            if ((bytes[nal + 1] & 0xff) != 0x4d) return null;
            String codec = "avc1." + HexFormat.of().formatHex(bytes, nal + 1, nal + 4);
            if (found != null && !found.equals(codec)) return null;
            found = codec;
        }
        return found;
    }
}
