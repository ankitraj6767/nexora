package com.nexora.architecture;

import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.domain.JavaClass;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The module boundary rules from {@code docs/architecture/MODULE_BOUNDARIES.md}, actually enforced.
 *
 * <h2>Why this file exists, which is the important part</h2>
 * {@code MODULE_BOUNDARIES.md} said, in four separate places, that its rules were asserted by
 * {@code ModuleBoundaryArchTest}, {@code LayerArchTest} and {@code ApiSurfaceArchTest} — "so the constraint is
 * enforced rather than merely documented. If somebody adds the import, the build fails." <b>None of those
 * classes existed.</b> ArchUnit was a declared test dependency of {@code nexora-platform}, which is the one
 * module the rules are not about, and was absent from {@code nexora-api}, where every module lives. So the
 * tests the document named could not have compiled even if somebody had tried to write them.
 *
 * <p>The cost of that was not hypothetical, and the first run of this file measured it: the document states
 * that {@code moderation} depends on "{@code identity}, {@code privacy}" only, while
 * {@code moderation/domain/ReportableTargetResolver} imports {@code posts.api.PostAccess} and
 * {@code messaging.api.MessageAccess}. A real cycle had been sitting in the import graph, described in the
 * document as "an apparent cycle that is not a cycle", with nothing able to notice the difference.
 *
 * <h2>The declared table is data here</h2>
 * {@link #DECLARED} is a transcription of §3's "Depends on" column. That makes the document and the code
 * checkable against each other in both directions, which matters more than either check alone:
 *
 * <ul>
 *   <li>an <b>undeclared</b> dependency is a module reaching somewhere its design does not admit;</li>
 *   <li>a <b>declared but unused</b> dependency is a documented intention — which is exactly what
 *       {@code communities → posts} turned out to be, and it survived for months because the table was
 *       prose.</li>
 * </ul>
 *
 * <p>Both are reported, and only the first fails. A stale declaration is a documentation defect and should not
 * block a build; an import that the architecture forbids should.
 */
@DisplayName("module boundaries")
class ModuleBoundaryArchTest {

    /** Every package directly under {@code com.nexora} that is a product module. */
    private static final Set<String> MODULES = new TreeSet<>(Set.of(
            "admin", "analytics", "auth", "comments", "communities", "creators", "events",
            "featureflags", "feed", "identity", "media", "messaging", "moderation", "notifications",
            "pages", "posts", "privacy", "profiles", "reactions", "recommendations", "search",
            "security", "shortvideo", "socialgraph", "stories", "translation", "users"));

    /**
     * Packages under {@code com.nexora} that are deliberately not modules.
     *
     * <p>{@code platform} is the shared substrate, {@code meta} is the client-configuration endpoint, and
     * {@code testing} is a test fixture package. None of them own a table set, so none of them appear in §3.
     */
    private static final Set<String> NOT_MODULES = Set.of("platform", "meta", "testing", "architecture");

    /**
     * §3's "Depends on" column, transcribed.
     *
     * <p>Every module in the source is listed. All six that previously had schema and no Java —
     * {@code stories}, {@code shortvideo}, {@code pages}, {@code events}, {@code recommendations} and now
     * {@code creators} — are implemented and declared here, which is what makes their dependency sets
     * constrained rather than incidental.
     *
     * <h2>Two shapes worth noticing in the new entries</h2>
     * {@code recommendations} depends on a wide set — six modules — and that is inherent to what it is rather
     * than a design failure: candidate generation reads the graph, the interest topics, the community roster
     * and the video catalogue, and the safety filter reads {@code moderation}. What matters is the
     * <b>direction</b>: nothing depends on {@code recommendations}, so it sits at the leaf of the graph and can
     * be extracted, replaced or switched off without touching anything upstream. A recommender that other
     * modules called into would be the version that cannot fail independently.
     *
     * <p>{@code creators} depends on {@code pages} and {@code posts} and owns <b>no tables at all</b>. It is a
     * read-only composition over two other modules' ports — which is why it is a module rather than a package
     * inside either: the question it answers is about a <em>person</em> and the answer spans both, so putting it
     * in {@code pages} would need {@code posts_*} and putting it in {@code posts} would need the page role model.
     * It has a distinct authorization story (own-account insights) and no schema of its own to justify a table
     * prefix.
     *
     * <p>An earlier version of this comment predicted {@code creators} would also depend on {@code analytics},
     * {@code shortvideo} and {@code socialgraph}. For a long time it did not, and the narrower set was the honest
     * one. {@code socialgraph} arrived with a real integration — the follower chart reads
     * {@code socialgraph.api.FollowerGrowth} — while {@code analytics} and {@code shortvideo} are still not involved.
     * A declared-but-unused entry is reported by {@link DeclaredMatchesActual#everyDeclaredDependencyIsReal}, which
     * is what caught the original prediction.
     */
    private static final Map<String, Set<String>> DECLARED = Map.ofEntries(
            Map.entry("identity", Set.of()),
            // `users` is a consumer-declared port, not a dependency on the users module's behaviour:
            // `users.api.AccountSecurity` is the shape the account-lifecycle path needs and `auth` implements
            // it, which is what keeps `auth` from exposing a general credentials surface. The interface's own
            // javadoc states the direction. Same shape as `admin` below.
            //
            // `socialgraph` for invite links (`socialgraph.api.Invites`): registration records which link an account
            // came through and email verification completes it. One-way — socialgraph depends on identity and
            // privacy only, neither of which reaches auth, so the edge closes no cycle.
            Map.entry("auth", Set.of("identity", "security", "admin", "users", "socialgraph")),
            Map.entry("users", Set.of("identity", "notifications")),
            // `media` for avatar and cover images, through `media.api.MediaAccess` only: attach enforces that the
            // asset is the caller's own, and renderAll signs the rendition URLs.
            Map.entry("profiles", Set.of("identity", "privacy", "socialgraph", "media")),
            Map.entry("privacy", Set.of("identity", "socialgraph")),
            Map.entry("socialgraph", Set.of("identity", "privacy")),
            // `pages` is the newest edge and the second one added to `posts` for the same shape of reason as
            // `communities`: publishing as a page needs the publish gate and rendering one needs the byline, and
            // neither is something `posts` can answer itself. One-way — `pages` imports nothing from `posts`, so
            // there is no cycle for the graph check to find.
            // `notifications` for `notifications.api.NotificationTextSource`: posts lends a post's body so a mention
            // matching the recipient's muted keywords is not raised. A consumer-declared port, the same shape as
            // users -> notifications; notifications imports nothing from posts, so the edge closes no cycle.
            // `events` for event discussion threads (V1062): a discussion entry is a post with an `event_id`, and
            // `events.api.EventDiscussionAccess` is its container gate, the same role CommunityAccess plays for a
            // community post. One-way — events imports nothing from posts, so the edge closes no cycle.
            Map.entry("posts", Set.of("identity", "privacy", "socialgraph", "media", "moderation",
                    "communities", "reactions", "pages", "notifications", "events")),
            // `users` for the export file capability (`users.api.ExportFileSink`): MediaAccountExport puts the originals
            // into the data-export archive through it. One-way — users depends on identity and notifications only,
            // neither of which reaches media, so no cycle. Folding the capability into platform's AccountExport.Sink
            // would remove the edge.
            Map.entry("media", Set.of("users")),
            // `moderation` is the label stage. `CommentSafety` asks ContentSafety whether a comment has been
            // withheld, which the read path had never done — so a reviewer's removal of a comment had no
            // effect on anybody's view of it. Adding the edge is what makes comment removal real.
            // `notifications` for the same port as posts: a comment's body, for muted-keyword suppression of
            // COMMENT/REPLY/MENTION notifications. One-way.
            // Media access is the exact owned READY GIF claim and the authorized comment projection;
            // comments cannot depend on media entities, storage or worker internals.
            Map.entry("comments", Set.of("posts", "privacy", "socialgraph", "identity", "reactions",
                    "moderation", "notifications", "media")),
            // A reaction actor list must authorize each account before returning its identity.
            Map.entry("reactions", Set.of("privacy")),
            // `pages` for the same reason `communities` is here: fan-out has to know whose followers receive a
            // post, and for a page post that is the page's followers rather than the publishing account's.
            //
            // `moderation` is the newest edge and it is a read of ContentSafety.labelsFor at ranking time, not a
            // second gate. It exists because the safety term was a literal zero: a reviewer could label a post
            // sensitive and it carried on leading the feed, since the label only changed how the post was
            // rendered. Ranking deliberately sees only the two labels that leave content visible — withholding
            // stays with the privacy gate during hydration.
            // `profiles` for the interest term: `profiles.api.InterestProfile` maps a viewer's chosen interests to the
            // hashtags they cover, read once per page. One-way — `profiles` imports nothing from `feed`.
            // `featureflags` for the personalised-ranking experiment: `FeatureFlags` buckets a viewer into a ranking
            // variant, and `FlagAutomation` is the guardrail's off switch. featureflags depends on nothing, so the
            // edge cannot close a cycle. (`posts` also gained `PostImpressionSink`, the same edge as before: feed
            // pushes impression counts into posts, and posts never reads feed's markers.)
            // `identity` for Discover's reading-language preference (V1073): `identity.api.ContentLanguagePreferences`
            // is read once per page and `ContentLanguages.primarySubtag` compares a post's tag with it. identity
            // imports nothing, so the edge cannot close a cycle.
            Map.entry("feed", Set.of("posts", "socialgraph", "privacy", "communities", "pages",
                    "moderation", "profiles", "featureflags", "identity")),
            Map.entry("messaging", Set.of("identity", "privacy", "socialgraph", "media", "reactions")),
            Map.entry("notifications", Set.of("socialgraph")),
            Map.entry("search", Set.of("privacy", "socialgraph", "identity", "moderation", "posts",
                    "profiles")),
            Map.entry("communities", Set.of("identity", "privacy")),
            // `comments` and `stories` are report-intake targets, resolved through CommentAccess and
            // StoryAccess. Both were previously unreportable — every COMMENT and STORY report got the same 404
            // as an unknown id, which is a report button that silently does nothing.
            //
            // `pages` and `communities` are the staff content lookup and staff-raised cases
            // (StaffTargetResolver): a reviewer can look up, or open a case on, a page or a community, and the
            // facts come from PageAccess.summary / CommunityAccess.summary. Read-only, one-way — neither module
            // imports moderation, so no cycle.
            //
            // `media` and `shortvideo` are the same lookup, extended (W6): a reviewer's snapshot renders the target's
            // media through MediaAccess.renderAll and a MEDIA target's facts through MediaCaseSnapshots, and a
            // SHORT_VIDEO target resolves to its companion post through ShortVideoAccess.summary. Read-only and
            // one-way: neither module imports moderation.
            //
            // The staff content browser adds no edge: it lists through each module's metadata-only *StaffListing
            // port (posts, comments, shortvideo, stories, pages, communities), all already declared here.
            Map.entry("moderation", Set.of("identity", "privacy", "posts", "messaging",
                    "comments", "stories", "pages", "communities", "media", "shortvideo")),
            // `identity` for account tenure and the staff flag in risk scoring (AccountRiskService). identity is the
            // root of the graph and imports nothing, so the edge cannot close a cycle.
            Map.entry("security", Set.of("moderation", "admin", "identity")),
            // `identity` for the account-state rollup (V1068): DailyMetricsWorker snapshots
            // `identity.api.AccountAdministration.totals` — aggregate counts only — into analytics_account_state_daily.
            // identity imports nothing, so the edge cannot close a cycle. The daily volumes need no edge at all: each
            // owning module implements `platform.metrics.DailyVolumeSource` for its own tables.
            Map.entry("analytics", Set.of("privacy", "identity")),
            Map.entry("featureflags", Set.of()),
            // `analytics` for the dashboard series (`analytics.api.DailyMetrics`): the rollups DailyMetricsWorker writes,
            // read-only. One-way — analytics depends on privacy only, which does not reach admin.
            Map.entry("admin", Set.of("identity", "analytics")),
            // `stories` mirrors `posts`: the same five collaborators for the same reasons, plus `profiles`
            // because a tray row is a face and a name and `AccountDirectory.Account` carries no avatar, and
            // `reactions` because a story can be reacted to. That last edge is the same pair `posts`, `comments`
            // and `messaging` already have, and it arrived with StoryReactableTarget — the resolver that turned
            // PUT /reactions/STORY/{id} from a 501 into a working route.
            // `messaging` for story replies (`messaging.api.StoryReplyDelivery`): a reply is a direct message to
            // the author, sent through messaging's own gates. One-way — messaging stores the story id as a bare
            // UUID and imports nothing from stories, so the edge cannot close a cycle.
            Map.entry("stories", Set.of("identity", "privacy", "socialgraph", "media", "moderation",
                    "profiles", "reactions", "messaging")),
            // `shortvideo` depends on `posts` and, notably, on nothing else that decides visibility. Every short
            // video is also a post, so one composer, one moderation path and one reaction model — the immersive feed
            // is a different surface, not a different content type (V1010's own schema comment). That is why there
            // is no `moderation` here: labels reach it through the companion post's gate rather than being read
            // again, so `ShortVideoVisibility` is one call to `PostAccess.resolveForActor`.
            Map.entry("shortvideo", Set.of("media", "posts", "privacy", "profiles", "socialgraph")),
            // `pages` depends on `profiles` alone, which is the shortest dependency set of any content module and is
            // worth noticing: a page has its own role model, its own visibility rule and its own follower table, so
            // it needs neither the social graph nor the privacy evaluator. Its only outside need is turning a user
            // id into a face and a name for the roster.
            Map.entry("pages", Set.of("profiles")),
            Map.entry("events", Set.of("communities", "identity", "media", "privacy", "profiles",
                    "socialgraph")),
            // `recommendations` sits at the leaf of the graph: it depends on four modules and nothing depends on it.
            // That direction is the point — a recommender can be extracted, replaced or switched off without
            // touching anything upstream, which a recommender other modules called into could not be.
            // `moderation` (ReachLimits: a reach-limited item is never recommended), `profiles` (the interest
            // vocabulary behind TOPICS) and `posts` (followed hashtags, which rank TOPICS). All through api ports,
            // all one-way: nothing depends on `recommendations`.
            // Recommended posts (brief §48) added four more, still one-way: `feed` (it implements
            // `feed.api.DiscoverCandidates` for GET /feed/discover — feed looks the bean up through an
            // ObjectProvider and imports nothing back — and reads `feed.api.FeedNegativeSignals`, the viewer's hides
            // and "not interested"), `reactions` and `comments` (`ReactedPosts` / `CommentedPosts`: the viewer's own
            // recently engaged post ids, for interest tags), and `identity` (`ContentLanguagePreferences` for the
            // content-language boost). None of the four imports recommendations.
            Map.entry("recommendations", Set.of("communities", "privacy", "shortvideo", "socialgraph",
                    "moderation", "posts", "profiles", "feed", "reactions", "comments", "identity")),
            // `creators` owns no tables and sits at the leaf of the graph like `recommendations`: nothing depends
            // on it, so the whole creator surface can be extracted or switched off without touching either module
            // it reads from.
            // `socialgraph` for the follower chart (`socialgraph.api.FollowerGrowth`): daily counts for the caller's own
            // account. One-way — socialgraph depends on identity and privacy, neither of which reaches creators.
            // `comments` and `reactions` for the engagement chart and the cross-post held-comment queue
            // (`comments.api.CommentActivity`, `reactions.api.ReactionActivity`): per-day counts and the held rows on the
            // caller's own posts. `identity`, `auth` and `moderation` for the monetization readiness checklist
            // (`AccountDirectory`, `auth.api.SecondFactorStatus`, `AccountStanding`): facts about the caller's own
            // account. The held-comment projection also imports the authorized `media.api.MediaView` DTO,
            // without a separate media lookup. All read-only, all one-way; creators remains a leaf.
            Map.entry("creators", Set.of("pages", "posts", "socialgraph", "comments", "reactions", "identity",
                    "auth", "moderation", "media")),
            // `translation` (brief §56) owns no tables and sits at the leaf like `creators`: nothing depends on it.
            // `posts` and `comments` for the gated text (`posts.api.PostText`, `comments.api.CommentText` — the read
            // gate first, then the body), `identity` for the default target language
            // (`ContentLanguagePreferences`, `ContentLanguages`). A module of its own because a comment's text needs
            // `comments`, and `comments` already depends on `posts`, so neither could host it without a cycle.
            Map.entry("translation", Set.of("posts", "comments", "identity")));

    private static JavaClasses production;

    @BeforeAll
    static void importProductionClasses() {
        production = ProductionClasses.get();
    }

    // ------------------------------------------------------------------ rule 1

    @Nested
    @DisplayName("rule 1: a module reaches another module only through its api package")
    class ApiOnly {

        /**
         * Imports that reach past another module's {@code api} package, as they stand today.
         *
         * <h2>Why this is a named baseline and not an empty assertion</h2>
         * Rule 1 was never enforced, so the codebase has twenty-one imports that break it. Asserting
         * {@code isEmpty()} would fail the build immediately and the realistic response would be to delete the
         * test — which is how a codebase ends up with an architecture document and no architecture. Asserting
         * against a frozen list keeps the rule live for all new code while leaving the existing debt visible and
         * countable, which is the property that matters: this list may shrink freely and may not grow.
         *
         * <p>Every entry is one of four shapes, and none of them is a mystery:
         *
         * <ul>
         *   <li><b>A nested enum used as a parameter type.</b> {@code security.domain.LoginEventEntity$Outcome}
         *       from four {@code auth} services, {@code posts.domain.PostEntity$ReplySettings} from
         *       {@code comments}, {@code moderation.domain.DecisionEntity$Action} and
         *       {@code AppealEntity$Outcome} from {@code security.AuditWriter}. The fix is small and mechanical:
         *       the enum moves to the owning module's {@code api}. It is the cheapest group to clear and the
         *       least harmful to leave, because an enum carries no behaviour and no lazy proxy.</li>
         *   <li><b>An entity used as a parameter type.</b> {@code AuditWriter} takes
         *       {@code moderation.domain.DecisionEntity}, {@code CaseEntity} and {@code AppealEntity} directly.
         *       This is the harmful group: a JPA entity crossing a module boundary carries lazy associations, so
         *       a caller can navigate to rows it never authorized itself to read, and it couples the audit writer
         *       to moderation's schema. The fix is a record in {@code moderation.api}.</li>
         *   <li><b>A service used as a collaborator.</b> {@code reactions.domain.ReactionService} from
         *       {@code posts}, {@code comments} and {@code messaging}; {@code socialgraph.domain.SocialGraphService}
         *       from {@code privacy}. {@code reactions} has no {@code api} port at all, which is the actual
         *       defect — three modules reach into its domain because there is nowhere else to reach.</li>
         *   <li><b>A port defined inside another module's domain class.</b>
         *       {@code identity.domain.PrincipalLoaderImpl$SessionLookup}, implemented by
         *       {@code auth.infrastructure.SessionLookupAdapter}. The interface is right and its address is
         *       wrong: a port that another module implements belongs in {@code api} — or, when several modules
         *       implement it, in {@code platform}, which is what the account-lifecycle SPIs were moved to while
         *       writing this file.</li>
         * </ul>
         *
         * <p>The evaluator imports are excluded from the count and pinned separately by
         * {@link #onlyKnownCallersReachTheEvaluator}, because that one is intended.
         */
        private static final Set<String> KNOWN_NON_API_IMPORTS = Set.of(
                // A nested enum as a parameter type. Moves to the owner's api.
                "com.nexora.auth.domain.LoginService -> com.nexora.security.domain.LoginEventEntity$Outcome",
                "com.nexora.auth.domain.MfaService -> com.nexora.security.domain.LoginEventEntity$Outcome",
                "com.nexora.auth.domain.VerificationService "
                        + "-> com.nexora.security.domain.LoginEventEntity$Outcome",
                "com.nexora.auth.domain.WebauthnService -> com.nexora.security.domain.LoginEventEntity$Outcome",
                "com.nexora.comments.domain.CommentService -> com.nexora.posts.domain.PostEntity$ReplySettings",
                "com.nexora.comments.domain.CommentService$1 "
                        + "-> com.nexora.posts.domain.PostEntity$ReplySettings",
                "com.nexora.security.domain.AuditWriter -> com.nexora.moderation.domain.DecisionEntity$Action",
                "com.nexora.security.domain.AuditWriter -> com.nexora.moderation.domain.AppealEntity$Outcome",

                // An entity as a parameter type. The harmful group: lazy associations cross the boundary.
                "com.nexora.security.domain.AuditWriter -> com.nexora.moderation.domain.DecisionEntity",
                "com.nexora.security.domain.AuditWriter -> com.nexora.moderation.domain.CaseEntity",
                "com.nexora.security.domain.AuditWriter -> com.nexora.moderation.domain.AppealEntity",

                // A port declared inside another module's domain class, implemented by security.
                "com.nexora.security.domain.AuditWriter "
                        + "-> com.nexora.moderation.domain.DecisionService$ModerationAuditPort",

                // Three entries removed here, and the note they carried was the reason: "a domain service as a
                // collaborator; `reactions` publishes no api port at all." `posts`, `comments` and `messaging`
                // each imported ReactionService for one batched read and received the whole write path with it.
                // `reactions.api.ViewerReactions` now publishes that read, and all four consumers — including
                // `stories`, which is what forced the issue — depend on the port.
                "com.nexora.privacy.domain.PrivacyDecisionServiceImpl "
                        + "-> com.nexora.socialgraph.domain.SocialGraphService",

                // A port declared inside another module's domain class rather than in its api.
                "com.nexora.auth.infrastructure.SessionLookupAdapter "
                        + "-> com.nexora.identity.domain.PrincipalLoaderImpl$SessionLookup",
                "com.nexora.auth.infrastructure.SessionLookupAdapter "
                        + "-> com.nexora.identity.domain.PrincipalLoaderImpl$SessionLookup$SessionState",

                // Intended, and pinned by onlyKnownCallersReachTheEvaluator instead.
                "com.nexora.posts.domain.PostVisibility -> com.nexora.privacy.domain.VisibilityEvaluator",
                "com.nexora.posts.domain.PostService -> com.nexora.privacy.domain.VisibilityEvaluator",
                "com.nexora.search.domain.SearchService -> com.nexora.privacy.domain.VisibilityEvaluator");

        @Test
        @DisplayName("no new import reaches past another module's api package")
        void modulesMayOnlyDependOnOtherModulesApi() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                String from = moduleOf(clazz.getName());
                if (from == null) {
                    continue;
                }
                for (JavaClass target : clazz.getDirectDependenciesFromSelf().stream()
                        .map(dependency -> dependency.getTargetClass())
                        .collect(Collectors.toSet())) {
                    String to = moduleOf(target.getName());
                    if (to == null || to.equals(from)) {
                        continue;
                    }
                    if (!isApi(target.getName())) {
                        violations.add("%s -> %s".formatted(clazz.getName(), target.getName()));
                    }
                }
            }

            Set<String> unexpected = new TreeSet<>(violations);
            unexpected.removeAll(KNOWN_NON_API_IMPORTS);

            assertThat(unexpected)
                    .as("""
                        A module may import com.nexora.<other>.api and nothing else from another module \
                        (MODULE_BOUNDARIES.md rule 1). Each line below is a NEW import reaching past another \
                        module's api into its internals. Publish a record or a port in that module's api \
                        instead — do not add the line to KNOWN_NON_API_IMPORTS, which is a record of debt \
                        being paid down and not a list to append to.""")
                    .isEmpty();

            Set<String> fixed = new TreeSet<>(KNOWN_NON_API_IMPORTS);
            fixed.removeAll(violations);
            assertThat(fixed)
                    .as("These were on the known-debt list and are no longer in the source, which is good — "
                        + "remove them from KNOWN_NON_API_IMPORTS so the list keeps measuring something.")
                    .isEmpty();
        }

        /**
         * Who reaches the visibility evaluator from outside {@code privacy}.
         *
         * <p>{@code VisibilityEvaluator} is deliberately not behind an {@code api} interface: it is the single
         * algorithm every read path must run, and a copy of its ten-argument signature in {@code privacy.api}
         * would create a second place for the stages to drift out of order. So a cross-module import of it is
         * expected — but it is also the single highest-consequence import in the codebase, because whoever holds
         * it decides visibility. This pins the list so a fourth one is a decision rather than an import.
         *
         * <p>Three today, and the third is worth noticing: {@code SearchService} runs the gate over search
         * candidates, which is what makes the index a candidate set rather than an authorization decision.
         */
        @Test
        @DisplayName("only the three known callers reach the evaluator across a module boundary")
        void onlyKnownCallersReachTheEvaluator() {
            Set<String> reachers = new TreeSet<>();
            for (JavaClass clazz : production) {
                String from = moduleOf(clazz.getName());
                if (from == null) {
                    continue;
                }
                boolean touchesEvaluator = clazz.getDirectDependenciesFromSelf().stream()
                        .map(dependency -> dependency.getTargetClass().getName())
                        .anyMatch("com.nexora.privacy.domain.VisibilityEvaluator"::equals);
                if (touchesEvaluator && !"privacy".equals(from)) {
                    reachers.add(clazz.getName());
                }
            }

            assertThat(reachers)
                    .as("A new entry here is a new place deciding what a viewer may see. That has to be a "
                        + "deliberate decision with its own reasoning, not an import somebody added to get a "
                        + "compile to pass.")
                    .containsExactly(
                            "com.nexora.posts.domain.PostService",
                            "com.nexora.posts.domain.PostVisibility",
                            "com.nexora.search.domain.SearchService");
        }
    }

    // ------------------------------------------------------------------ rule 2

    @Nested
    @DisplayName("rule 2: platform imports no module")
    class PlatformIsIndependent {

        @Test
        @DisplayName("com.nexora.platform does not depend on any module")
        void platformImportsNoModule() {
            List<String> violations = new ArrayList<>();

            for (JavaClass clazz : production) {
                if (!clazz.getName().startsWith("com.nexora.platform.")) {
                    continue;
                }
                clazz.getDirectDependenciesFromSelf().stream()
                        .map(dependency -> dependency.getTargetClass().getName())
                        .filter(name -> moduleOf(name) != null)
                        .forEach(name -> violations.add("%s -> %s".formatted(clazz.getName(), name)));
            }

            assertThat(violations)
                    .as("`platform` is the substrate every module imports and it must import none of them "
                        + "(MODULE_BOUNDARIES.md rule 2). A dependency here would make the substrate "
                        + "un-extractable and would invert the direction the whole graph relies on.")
                    .isEmpty();
        }
    }

    // ------------------------------------------------------------------ rule 3

    @Nested
    @DisplayName("rule 3: no JPA relationship crosses a module")
    class NoCrossModuleJpaRelationships {

        private static final Set<String> RELATIONSHIP_ANNOTATIONS = Set.of(
                "jakarta.persistence.ManyToOne",
                "jakarta.persistence.OneToMany",
                "jakarta.persistence.OneToOne",
                "jakarta.persistence.ManyToMany");

        @Test
        @DisplayName("an entity's associations never point at another module's entity")
        void relationshipsStayInsideOneModule() {
            List<String> violations = new ArrayList<>();

            for (JavaClass clazz : production) {
                String from = moduleOf(clazz.getName());
                if (from == null) {
                    continue;
                }
                clazz.getAllFields().stream()
                        .filter(field -> field.getAnnotations().stream()
                                .anyMatch(annotation -> RELATIONSHIP_ANNOTATIONS
                                        .contains(annotation.getRawType().getName())))
                        .forEach(field -> {
                            String to = moduleOf(field.getRawType().getName());
                            if (to != null && !to.equals(from)) {
                                violations.add("%s.%s -> %s"
                                        .formatted(clazz.getName(), field.getName(),
                                                field.getRawType().getName()));
                            }
                        });
            }

            assertThat(violations)
                    .as("A cross-module reference is a bare uuid with no foreign key and no JPA association "
                        + "(MODULE_BOUNDARIES.md rule 4). An association here would make one module's schema "
                        + "un-migratable without the other's and would let a lazy proxy carry another "
                        + "module's row past its own authorization check.")
                    .isEmpty();
        }
    }

    // ------------------------------------------------------------------ the cycle check

    @Nested
    @DisplayName("the dependency graph")
    class Acyclic {

        /**
         * The cycle check, restricted to cycles that are not broken by an event boundary.
         *
         * <p>Two mutual dependencies in this codebase are intentional and are documented as "apparent cycles
         * that are not cycles", on the grounds that one direction is an interface in {@code api} that the other
         * side implements without referencing it. At the level of Java imports those are still edges, so a
         * naive check fails on them and would have to be deleted or suppressed wholesale — which is how a
         * cycle check stops being run at all.
         *
         * <p>So the pairs are named, with the reason, and everything else must be acyclic. Naming them is the
         * point: {@code posts ↔ moderation} was in this list only after this test found it, and the document
         * had described it as broken by an event boundary that {@code ReportableTargetResolver} does not use.
         */
        private static final Set<String> ACKNOWLEDGED_MUTUAL_PAIRS = Set.of(
                // privacy needs socialgraph to evaluate FRIENDS_OF_FRIENDS; socialgraph needs privacy to
                // decide who may follow. Resolved through two narrow ports in the respective api packages,
                // neither implementation referencing the other. MODULE_BOUNDARIES.md §4.
                "privacy|socialgraph",
                // posts reads safety labels and restrictions from moderation; moderation resolves a reported
                // post through PostAccess. Documented as broken by moderation holding its own evidence
                // snapshot, which is true of moderation_case_evidence and NOT true of
                // ReportableTargetResolver, which calls PostAccess.resolveForActor directly. Acknowledged
                // here so the graph check runs, and recorded in TODO.md as a real open item rather than a
                // settled design.
                "moderation|posts",
                // Exactly the same shape as moderation|posts, and it appeared the moment comments became
                // reportable. `comments` reads safety labels from moderation (CommentSafety -> ContentSafety);
                // `moderation` resolves a reported comment through CommentAccess. Both directions are narrow
                // api ports and neither implementation references the other, but at the level of imports they
                // are edges.
                //
                // Worth noting which direction is load-bearing: the comments -> moderation edge is not
                // optional. Without it a reviewer can remove a comment and the comment stays visible, which is
                // the defect CommentSafety was written to fix. So this pair is the cost of comment removal
                // working at all, not a convenience.
                // Alphabetical, because pairKey sorts the two halves; "moderation|comments" would silently
                // match nothing and the cycle would be reported as unacknowledged.
                "comments|moderation",
                // And again for stories, which needed no new code in `stories` at all — StoryAccess already
                // existed and already named `moderation` as an intended caller. `stories -> moderation` has
                // been in §3's table since stories were built; only the return edge is new.
                "moderation|stories");
        // `moderation → messaging` is deliberately NOT here. It looked like the third member of this family —
        // ReportableTargetResolver resolves a reported message through MessageAccess — but it is one-way:
        // `messaging` imports nothing from `moderation`. So it is an ordinary dependency that §3 simply had not
        // declared, and suppressing it would have hidden the next real cycle between those two modules.

        @Test
        @DisplayName("has no cycles beyond the acknowledged pairs")
        void noCyclesBetweenModules() {
            Map<String, Set<String>> graph = actualDependencies();

            // Drop the acknowledged mutual edges in both directions, then look for anything still cyclic.
            Map<String, Set<String>> reduced = new LinkedHashMap<>();
            graph.forEach((from, targets) -> reduced.put(from, targets.stream()
                    .filter(to -> !ACKNOWLEDGED_MUTUAL_PAIRS.contains(pairKey(from, to)))
                    .collect(Collectors.toCollection(LinkedHashSet::new))));

            List<List<String>> cycles = findCycles(reduced);

            assertThat(cycles)
                    .as("""
                        A cycle between modules means neither can be understood, tested or extracted without \
                        the other. If a new one is genuinely unavoidable it belongs in \
                        ACKNOWLEDGED_MUTUAL_PAIRS with the reason it is safe, and in MODULE_BOUNDARIES.md \
                        §4 — not suppressed here.""")
                    .isEmpty();
        }

        @Test
        @DisplayName("every acknowledged pair is still mutual, so none of them is stale")
        void acknowledgedPairsAreRealAndStillNeeded() {
            Map<String, Set<String>> graph = actualDependencies();
            List<String> stale = new ArrayList<>();

            for (String pair : ACKNOWLEDGED_MUTUAL_PAIRS) {
                String[] halves = pair.split("\\|");
                boolean forward = graph.getOrDefault(halves[0], Set.of()).contains(halves[1]);
                boolean backward = graph.getOrDefault(halves[1], Set.of()).contains(halves[0]);
                if (!forward || !backward) {
                    stale.add("%s (%s -> %s: %s, %s -> %s: %s)".formatted(pair,
                            halves[0], halves[1], forward, halves[1], halves[0], backward));
                }
            }

            assertThat(stale)
                    .as("An acknowledged mutual pair that is no longer mutual is a suppression protecting "
                        + "nothing, and the next real cycle between those two modules would be allowed "
                        + "through it. Remove the entry.")
                    .isEmpty();
        }
    }

    // ------------------------------------------------------------------ the declared table

    @Nested
    @DisplayName("§3's dependency table matches the source")
    class DeclaredMatchesActual {

        @Test
        @DisplayName("no module depends on something the table does not declare")
        void everyActualDependencyIsDeclared() {
            Map<String, Set<String>> actual = actualDependencies();
            List<String> undeclared = new ArrayList<>();

            actual.forEach((from, targets) -> {
                Set<String> declared = DECLARED.get(from);
                if (declared == null) {
                    undeclared.add("%s is not in the table at all".formatted(from));
                    return;
                }
                targets.stream()
                        .filter(to -> !declared.contains(to))
                        .forEach(to -> undeclared.add("%s -> %s".formatted(from, to)));
            });

            assertThat(undeclared)
                    .as("""
                        Every line is a dependency the source has and MODULE_BOUNDARIES.md §3 does not \
                        declare. Either the dependency is wrong, or the table is out of date — and the \
                        table is the design, so decide which before changing this test.""")
                    .isEmpty();
        }

        /**
         * The other direction: declared and unused.
         *
         * <p>Reported rather than failed, deliberately. A stale declaration is a documentation defect, and
         * failing the build on one would mean a module that is mid-implementation could not compile its way to
         * its own design. But it is worth surfacing, because {@code communities → posts} sat in that table for
         * months describing an integration that had never been written — and a table that contains intentions
         * cannot be used to reason about what depends on what.
         */
        @Test
        @DisplayName("declared-but-unused dependencies are listed, because that is how the table went stale")
        void declaredButUnusedDependenciesAreVisible() {
            Map<String, Set<String>> actual = actualDependencies();
            Map<String, Set<String>> unused = new TreeMap<>();

            DECLARED.forEach((from, declared) -> {
                Set<String> real = actual.getOrDefault(from, Set.of());
                Set<String> missing = declared.stream()
                        .filter(to -> !real.contains(to))
                        .collect(Collectors.toCollection(TreeSet::new));
                if (!missing.isEmpty()) {
                    unused.put(from, missing);
                }
            });

            // Asserted as a known set rather than as empty. That way a new stale entry fails — it is a real
            // defect, just a documentation one — while the ones already recorded in TODO.md do not block.
            assertThat(unused)
                    .as("A declared dependency with no import is an intention, not a fact. If one appears "
                        + "here, either write the integration or take it out of the table.")
                    .isEmpty();
        }

        @Test
        @DisplayName("every module directory is either declared or explicitly not a module")
        void noModuleIsUnaccountedFor() {
            Set<String> found = new TreeSet<>();
            for (JavaClass clazz : production) {
                String name = clazz.getName();
                if (!name.startsWith("com.nexora.")) {
                    continue;
                }
                String remainder = name.substring("com.nexora.".length());
                int dot = remainder.indexOf('.');
                if (dot > 0) {
                    found.add(remainder.substring(0, dot));
                }
            }
            found.removeAll(NOT_MODULES);

            assertThat(found)
                    .as("A package under com.nexora that is neither in MODULES nor in NOT_MODULES is a "
                        + "module nobody has declared dependencies for, so nothing above constrains it.")
                    .isEqualTo(MODULES);
        }
    }

    // ------------------------------------------------------------------ helpers

    /** The actual module-to-module dependency graph, derived from imports. */
    private static Map<String, Set<String>> actualDependencies() {
        Map<String, Set<String>> graph = new TreeMap<>();
        for (JavaClass clazz : production) {
            String from = moduleOf(clazz.getName());
            if (from == null) {
                continue;
            }
            Set<String> targets = graph.computeIfAbsent(from, key -> new TreeSet<>());
            clazz.getDirectDependenciesFromSelf().stream()
                    .map(dependency -> moduleOf(dependency.getTargetClass().getName()))
                    .filter(to -> to != null && !to.equals(from))
                    .forEach(targets::add);
        }
        return graph;
    }

    /** The module a class belongs to, or null when it is not module code. */
    private static String moduleOf(String className) {
        if (!className.startsWith("com.nexora.")) {
            return null;
        }
        String remainder = className.substring("com.nexora.".length());
        int dot = remainder.indexOf('.');
        if (dot <= 0) {
            // com.nexora.NexoraApiApplication and friends: the composition root, not a module.
            return null;
        }
        String candidate = remainder.substring(0, dot);
        return MODULES.contains(candidate) ? candidate : null;
    }

    private static boolean isApi(String className) {
        return className.startsWith("com.nexora.")
                && className.substring("com.nexora.".length()).contains(".api.");
    }

    private static String pairKey(String a, String b) {
        return a.compareTo(b) <= 0 ? a + "|" + b : b + "|" + a;
    }

    /**
     * Every elementary cycle, reported as a readable path.
     *
     * <p>Iterative depth-first search with an explicit stack rather than recursion, because the message
     * matters: a cycle check that says only "a cycle exists" leaves the reader to find it by hand, which is
     * the difference between a useful failure and an ignored one.
     */
    private static List<List<String>> findCycles(Map<String, Set<String>> graph) {
        List<List<String>> cycles = new ArrayList<>();
        Set<String> settled = new HashSet<>();

        for (String start : graph.keySet()) {
            if (settled.contains(start)) {
                continue;
            }
            Deque<String> path = new ArrayDeque<>();
            Set<String> onPath = new LinkedHashSet<>();
            Map<String, java.util.Iterator<String>> frontier = new HashMap<>();

            path.push(start);
            onPath.add(start);
            frontier.put(start, graph.getOrDefault(start, Set.of()).iterator());

            while (!path.isEmpty()) {
                String current = path.peek();
                java.util.Iterator<String> next = frontier.get(current);
                if (next != null && next.hasNext()) {
                    String neighbour = next.next();
                    if (onPath.contains(neighbour)) {
                        List<String> cycle = new ArrayList<>(onPath);
                        int from = cycle.indexOf(neighbour);
                        List<String> elementary = new ArrayList<>(cycle.subList(from, cycle.size()));
                        elementary.add(neighbour);
                        cycles.add(elementary);
                        continue;
                    }
                    if (settled.contains(neighbour)) {
                        continue;
                    }
                    path.push(neighbour);
                    onPath.add(neighbour);
                    frontier.put(neighbour, graph.getOrDefault(neighbour, Set.of()).iterator());
                } else {
                    path.pop();
                    onPath.remove(current);
                    frontier.remove(current);
                    settled.add(current);
                }
            }
        }
        return cycles;
    }
}
