package com.nexora.profiles.domain;

import com.nexora.platform.text.LinearScanner;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link InterestHashtags}: every seeded interest maps to tags, and every tag is one the scanner can produce.
 */
class InterestHashtagsTest {

    /** The vocabulary as V1011 seeds it, read from the migration so the two cannot drift. */
    private static Set<String> seededKeys() throws IOException {
        Path migration = Path.of("..", "..", "database", "migrations").toAbsolutePath().normalize();
        Path file;
        try (var files = Files.list(migration)) {
            file = files.filter(path -> path.getFileName().toString().startsWith("V1011__"))
                    .findFirst()
                    .orElseThrow();
        }
        String sql = Files.readString(file);
        int start = sql.indexOf("INSERT INTO profiles_interest_topic");
        String insert = sql.substring(start, sql.indexOf(';', start));
        Matcher matcher = Pattern.compile("gen_random_uuid\\(\\),\\s*'([a-z0-9-]+)'").matcher(insert);
        Set<String> keys = new LinkedHashSet<>();
        while (matcher.find()) {
            keys.add(matcher.group(1));
        }
        return keys;
    }

    @Test
    @DisplayName("every seeded interest has a mapping, and every mapping names a seeded interest")
    void coversTheVocabulary() throws IOException {
        Set<String> seeded = seededKeys();
        assertThat(seeded).hasSizeGreaterThanOrEqualTo(30);
        assertThat(InterestHashtags.BY_TOPIC.keySet()).containsExactlyInAnyOrderElementsOf(seeded);
    }

    @Test
    @DisplayName("every mapped tag is exactly what LinearScanner would extract from a post")
    void tagsAreScannable() {
        InterestHashtags.BY_TOPIC.forEach((topic, tags) -> {
            assertThat(tags).as(topic).isNotEmpty();
            for (String tag : tags) {
                assertThat(LinearScanner.hashtags("#" + tag)).as(topic + " / " + tag).isEqualTo(List.of(tag));
            }
        });
    }

    @Test
    @DisplayName("an unknown key maps to nothing rather than failing")
    void unknownKey() {
        assertThat(InterestHashtags.forTopic("not-a-topic")).isEmpty();
        assertThat(InterestHashtags.forTopic(null)).isEmpty();
    }
}
