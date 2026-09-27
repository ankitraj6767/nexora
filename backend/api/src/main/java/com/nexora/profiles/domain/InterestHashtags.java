package com.nexora.profiles.domain;

import java.util.Map;
import java.util.Set;

/**
 * Which hashtags each interest in the {@code V1011} vocabulary covers.
 *
 * <h2>Why this exists at all</h2>
 * Posts carry hashtags and no topic assignment — there is no classifier — so an interest can only influence what
 * somebody sees through tags. This map is that bridge, and it is deliberately small and literal: a handful of the
 * tags people actually use for each topic, in the product's first market's vocabulary as well as the general one
 * ({@code #ipl}, {@code #bollywood}, {@code #shayari}).
 *
 * <h2>Maintained with the vocabulary</h2>
 * A key added to {@code profiles_interest_topic} without an entry here maps to nothing and simply has no effect on
 * ranking — an honest failure, rather than a guessed mapping. {@code InterestHashtagsTest} fails when a seeded key
 * is missing, so the gap is caught at build time rather than noticed in a feed.
 *
 * <p>Every value is a valid hashtag as {@code LinearScanner} scans one: lower case, letters, digits and
 * underscores, at least one letter. The test checks that too, because a tag the scanner would never produce can
 * never match a post.
 */
public final class InterestHashtags {

    static final Map<String, Set<String>> BY_TOPIC = Map.ofEntries(
            Map.entry("music", Set.of("music", "song", "concert", "indiemusic", "bollywoodmusic")),
            Map.entry("film-tv", Set.of("movies", "film", "bollywood", "tvshows", "webseries")),
            Map.entry("photography", Set.of("photography", "photooftheday", "streetphotography")),
            Map.entry("art-design", Set.of("art", "design", "illustration", "digitalart")),
            Map.entry("writing", Set.of("writing", "poetry", "writers", "shayari")),
            Map.entry("cricket", Set.of("cricket", "ipl", "t20", "testcricket")),
            Map.entry("football", Set.of("football", "soccer", "isl", "premierleague")),
            Map.entry("fitness", Set.of("fitness", "workout", "gym", "yoga", "running")),
            Map.entry("esports", Set.of("esports", "bgmi", "valorant")),
            Map.entry("technology", Set.of("technology", "tech", "gadgets", "smartphones")),
            Map.entry("programming", Set.of("programming", "coding", "developer", "java", "python",
                    "javascript")),
            Map.entry("ai-ml", Set.of("ai", "machinelearning", "artificialintelligence", "datascience")),
            Map.entry("startups", Set.of("startups", "startup", "entrepreneur", "founders")),
            Map.entry("finance", Set.of("finance", "investing", "stockmarket", "personalfinance")),
            Map.entry("careers", Set.of("careers", "career", "jobs", "hiring")),
            Map.entry("food-cooking", Set.of("food", "cooking", "recipes", "foodie", "streetfood")),
            Map.entry("travel", Set.of("travel", "wanderlust", "travelgram", "backpacking")),
            Map.entry("fashion", Set.of("fashion", "style", "ootd")),
            Map.entry("home-garden", Set.of("home", "gardening", "interiordesign", "plants")),
            Map.entry("parenting", Set.of("parenting", "parents", "momlife", "dadlife")),
            Map.entry("pets", Set.of("pets", "dogs", "cats")),
            Map.entry("health-wellbeing", Set.of("health", "wellness", "mentalhealth", "selfcare")),
            Map.entry("science", Set.of("science", "space", "physics", "biology")),
            Map.entry("history", Set.of("history", "heritage", "archaeology")),
            Map.entry("books", Set.of("books", "reading", "bookworm", "booklover")),
            Map.entry("education", Set.of("education", "learning", "students", "exams")),
            Map.entry("environment", Set.of("environment", "climate", "sustainability", "climatechange")),
            Map.entry("gaming", Set.of("gaming", "videogames", "gamer", "pcgaming")),
            Map.entry("diy-crafts", Set.of("diy", "crafts", "handmade")),
            Map.entry("automotive", Set.of("cars", "bikes", "automotive", "motorsport", "f1")),
            Map.entry("comedy", Set.of("comedy", "memes", "funny", "standup")),
            Map.entry("news-current", Set.of("news", "currentaffairs", "breakingnews")),
            Map.entry("local-community", Set.of("local", "community", "volunteering", "neighbourhood")),
            Map.entry("spirituality", Set.of("spirituality", "meditation", "mindfulness")));

    private InterestHashtags() {
    }

    /** The tags one topic covers; empty for an unmapped key. */
    public static Set<String> forTopic(String key) {
        return key == null ? Set.of() : BY_TOPIC.getOrDefault(key, Set.of());
    }
}
