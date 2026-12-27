package com.nexora.media.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class HlsCodecsTest {
    private static final ObjectMapper JSON = new ObjectMapper();

    private static ObjectNode video(String sps) {
        return JSON.createObjectNode().put("codec_type", "video").put("codec_name", "h264")
                .put("extradata", sps);
    }

    private static ObjectNode aac(String profile) {
        return JSON.createObjectNode().put("codec_type", "audio").put("codec_name", "aac").put("profile", profile);
    }

    private static ObjectNode probe(ObjectNode... streams) {
        ObjectNode probe = JSON.createObjectNode();
        ArrayNode data = probe.putArray("streams");
        for (ObjectNode stream : streams) data.add(stream);
        return probe;
    }

    @Test
    void exactSpsAndActualAudioPresenceDetermineCodecs() {
        for (String level : new String[]{"1e", "1f", "28"}) {
            ObjectNode sps = video("\n00000000: 0000 0001 674d 40" + level + " 9654 0a0f 2e02  ..SPS..\n"
                    + "00000010: 0000 0001 68ea 43c8  ..PPS..\n");
            assertThat(HlsCodecs.fromProbe(probe(sps), false)).isEqualTo("avc1.4d40" + level);
            assertThat(HlsCodecs.fromProbe(probe(sps, aac("LC")), true))
                    .isEqualTo("avc1.4d40" + level + ",mp4a.40.2");
        }
    }

    @Test
    void genuinelyAmbiguousOrMalformedMetadataIsNotGuessed() {
        ObjectNode valid = video("00000000: 0000 0167 4d40 1f96  ....\n");
        assertThat(HlsCodecs.fromProbe(probe(valid), true)).isNull();
        assertThat(HlsCodecs.fromProbe(probe(valid, aac("LC")), false)).isNull();
        assertThat(HlsCodecs.fromProbe(probe(valid, aac("unknown")), true)).isNull();
        assertThat(HlsCodecs.fromProbe(probe(valid, aac("LC"), aac("LC")), true)).isNull();
        assertThat(HlsCodecs.fromProbe(probe(valid, valid), false)).isNull();
        assertThat(HlsCodecs.fromProbe(probe(video("missing")), false)).isNull();
        assertThat(HlsCodecs.fromProbe(probe(video("00000000: 0000 0167 6400 1f96  ....\n")), false)).isNull();
        assertThat(HlsCodecs.fromProbe(probe(video("00000000: 0000 0167 4d40 1f96 0000 0167 4d40 2896  ....\n")), false)).isNull();
        assertThat(HlsCodecs.verified("avc1.4d401f,mp4a.40.2\"\n")).isFalse();
    }
}
