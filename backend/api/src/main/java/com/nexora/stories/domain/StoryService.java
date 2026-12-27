package com.nexora.stories.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.PageRequest;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.stories.api.StoryAccess;
import com.nexora.stories.api.StoryEvents;
import com.nexora.stories.api.StoryKind;
import com.nexora.stories.api.StoryTrayEntry;
import com.nexora.stories.api.StoryView;
import com.nexora.stories.api.StoryViewerView;
import com.nexora.stories.infrastructure.StoryRepository;
import com.nexora.stories.infrastructure.StoryStickerRepository;
import com.nexora.stories.infrastructure.StoryViewRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Publishing, reading, watching and deleting stories.
 *
 * <h2>The tray is the load-bearing surface, and it is bounded twice</h2>
 * A story tray is the first thing on the home screen for every user, so it is the single highest-QPS read in
 * the product after the feed. Two bounds keep it affordable and both are deliberate:
 *
 * <ol>
 *   <li><b>Candidate authors are capped</b> at {@link #TRAY_AUTHOR_CANDIDATES}, drawn from the viewer's
 *       followees ordered by reach — the same ordering the feed's pull list uses, and for the same reason: if
 *       the cap has to drop somebody, dropping a small account costs less than dropping a large one.</li>
 *   <li><b>Frames are capped</b> at {@link #TRAY_STORY_CEILING} across the whole tray. A viewer following
 *       thousands of prolific accounts cannot make one request load an unbounded set.</li>
 * </ol>
 *
 * <p>The consequence, stated because it is a real product limitation rather than an implementation detail: a
 * viewer following more than {@link #TRAY_AUTHOR_CANDIDATES} accounts may not see a story from a
 * low-follower-count account they follow. The alternative — an unbounded scan — is a home screen that gets
 * slower for exactly the people who use the product most.
 *
 * <h2>Watching is idempotent and never fails the read</h2>
 * {@code POST /stories/{id}/views} is a separate call rather than a side effect of the read, because a read
 * that writes cannot be cached, cannot be retried safely, and cannot be served from a replica. It is
 * idempotent on {@code (story, viewer)}, so a client that retries after a timeout does not double-count.
 */
@Service
public class StoryService implements StoryAccess {

    private static final Logger log = LoggerFactory.getLogger(StoryService.class);

    /**
     * How many live stories one account may have at once.
     *
     * <p>Not a technical limit. A tray row shows a count, and an account with four hundred frames makes its
     * row unopenable — the viewer would be tapping through for ten minutes. It is also the shape story spam
     * takes: the format has no reach cost, so the only bound on volume is a bound on volume.
     */
    public static final int MAX_LIVE_PER_AUTHOR = 100;

    /** Overlays per story. Beyond this the frame is unreadable and it is being used as a mention vector. */
    public static final int MAX_STICKERS = 12;

    /** Followees consulted for the tray. See the class comment. */
    private static final int TRAY_AUTHOR_CANDIDATES = 400;

    /** Frames loaded for one tray request, across every author. */
    private static final int TRAY_STORY_CEILING = 600;

    /** Viewer-list page ceiling, independent of the caller's requested limit. */
    private static final int VIEWERS_PAGE_MAX = 100;
    private static final int VIEWERS_SCAN_MAX = 500;

    /** Archive page ceiling. */
    private static final int ARCHIVE_PAGE_MAX = 50;

    private static final String ENDPOINT_VIEWERS = "stories.viewers";
    private static final String ENDPOINT_ARCHIVE = "stories.archive";

    private final StoryRepository stories;
    private final StoryViewRepository views;
    private final StoryStickerRepository stickers;
    private final StoryVisibility visibility;
    private final StoryProjector projector;
    private final MediaAccess media;
    private final SocialGraph socialGraph;
    private final PrivacyDecisionService privacy;
    private final AccountDirectory accounts;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final SignedCursor cursors;
    /** Limits with runtime overrides applied; read through {@link #limits()} at the point of use. */
    private final com.nexora.platform.config.EffectiveLimits effectiveLimits;
    private final ObjectMapper json;
    private final java.time.Clock clock;

    public StoryService(StoryRepository stories,
                        StoryViewRepository views,
                        StoryStickerRepository stickers,
                        StoryVisibility visibility,
                        StoryProjector projector,
                        MediaAccess media,
                        SocialGraph socialGraph,
                        PrivacyDecisionService privacy,
                        AccountDirectory accounts,
                        RateLimiter rateLimiter,
                        DomainEventPublisher events,
                        SignedCursor cursors,
                        NexoraProperties properties,
                          com.nexora.platform.config.EffectiveLimits effectiveLimits,
                        ObjectMapper json,
                        java.time.Clock clock) {
        this.stories = stories;
        this.views = views;
        this.stickers = stickers;
        this.visibility = visibility;
        this.projector = projector;
        this.media = media;
        this.socialGraph = socialGraph;
        this.privacy = privacy;
        this.accounts = accounts;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.cursors = cursors;
        this.effectiveLimits = effectiveLimits;
        this.json = json;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ create

    /**
     * Publishes a story.
     *
     * <p>The media claim and the story row are written in the same transaction, in that order. A story whose
     * asset was never claimed would be a frame pointing at something the orphan reaper deletes in twenty-four
     * hours — so the claim must not be separable from the row.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for a bad kind/audience/body combination,
     *         {@code CONFLICT} at {@link #MAX_LIVE_PER_AUTHOR}, {@code MEDIA_NOT_FOUND} when the declared
     *         asset does not exist or is not the author's
     */
    @Transactional
    public StoryView create(NexoraPrincipal actor, CreateCommand command) {
        UUID authorId = actor.userId();

        StoryKind kind = command.kind() == null ? StoryKind.TEXT : command.kind();
        Audience audience = command.audience() == null ? defaultAudienceFor(authorId) : command.audience();

        if (!StoryEntity.audienceIsPermitted(audience)) {
            // Refused with a field error naming the permitted set rather than letting the check constraint
            // produce a 500. PRIVATE and CUSTOM are the two a client would plausibly try, because they are
            // valid for a post.
            throw NexoraException.validation("audience", "NOT_PERMITTED",
                    "A story can be shared with PUBLIC, FOLLOWERS, FRIENDS or CLOSE_FRIENDS.");
        }
        String textBody = trimToNull(command.textBody());
        if (textBody != null && textBody.length() > StoryEntity.TEXT_MAX) {
            throw NexoraException.validation("textBody", "TOO_LONG",
                    "A story caption is at most %d characters.".formatted(StoryEntity.TEXT_MAX));
        }
        if (kind.requiresMedia() && command.mediaAssetId() == null) {
            throw NexoraException.validation("mediaAssetId", "REQUIRED",
                    "A photo or video story needs an uploaded asset.");
        }
        if (kind == StoryKind.TEXT && textBody == null) {
            throw NexoraException.validation("textBody", "REQUIRED",
                    "A text story needs something to say.");
        }
        if (command.stickers() != null && command.stickers().size() > MAX_STICKERS) {
            throw NexoraException.validation("stickers", "TOO_MANY",
                    "A story can carry at most %d stickers.".formatted(MAX_STICKERS));
        }

        stories.lockCreationAuthor(authorId);
        Instant now = clock.instant();
        if (stories.countLiveByAuthor(authorId, now) >= MAX_LIVE_PER_AUTHOR) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        rateLimiter.consumeOrThrow(RateLimitPolicy.STORY_CREATE, RateLimiter.userKey(authorId));

        UUID storyId = Uuid7.generate();
        StoryEntity story = StoryEntity.create(storyId, authorId, kind, command.mediaAssetId(),
                textBody, trimToNull(command.background()), audience, limits().storyDuration(), now);

        // The claim comes first so a foreign asset throws before the row exists. attach() returns the ids it
        // actually took, and an empty return for a media story means the asset was stale — which must fail
        // rather than produce a frame with nothing in it.
        if (command.mediaAssetId() != null) {
            List<UUID> attached = media.attach(authorId, MediaAccess.AttachmentTarget.STORY, storyId,
                    List.of(command.mediaAssetId()));
            if (attached.isEmpty()) {
                throw NexoraException.notFound(ErrorCode.MEDIA_NOT_FOUND);
            }
            // The frame's kind is what the viewer renders; a "photo" story carrying a video (or the reverse) would
            // be shown with the wrong player.
            String assetKind = media.kindsOf(attached).get(attached.getFirst());
            String expected = kind == StoryKind.VIDEO ? "VIDEO" : "IMAGE";
            if (!expected.equals(assetKind)) {
                throw NexoraException.validation("mediaAssetId", "WRONG_KIND", kind == StoryKind.VIDEO
                        ? "A video story needs a video." : "A photo story needs a photo.");
            }
        }

        stories.save(story);

        List<UUID> notifiableMentions = writeStickers(actor, storyId, command.stickers());

        events.publish(new StoryEvents.StoryPublished(Uuid7.generate(), storyId, authorId,
                kind.name(), audience.name(), notifiableMentions, story.getExpiresAt(), now));

        log.info("Story {} published by {} as {} ({}), expires {}", storyId, authorId, kind, audience,
                story.getExpiresAt());

        return projector.project(actor, story);
    }

    /**
     * The author's default story audience.
     *
     * <p>Read from {@code DEFAULT_POST_AUDIENCE} rather than hardcoded, because a person who set their posts
     * to friends-only did not mean "except stories". Where that setting resolves to something a story cannot
     * carry — {@code PRIVATE} or {@code CUSTOM} — it narrows to {@code FRIENDS} rather than widening to
     * {@code FOLLOWERS}: the safe direction for an ambiguous default is inward.
     */
    private Audience defaultAudienceFor(UUID authorId) {
        try {
            Audience preferred = privacy.settingsOf(authorId)
                    .audience(PrivacySetting.DEFAULT_POST_AUDIENCE);
            if (StoryEntity.audienceIsPermitted(preferred)) {
                return preferred;
            }
            // PRIVATE or CUSTOM. Narrow to FRIENDS rather than widening to FOLLOWERS: the safe direction for
            // an ambiguous default is inward, and somebody whose posts default to PRIVATE plainly did not
            // mean "broadcast my stories".
            return Audience.FRIENDS;
        } catch (RuntimeException e) {
            log.warn("Could not resolve a default story audience for {}; defaulting to FRIENDS", authorId);
            return Audience.FRIENDS;
        }
    }

    /**
     * Writes the overlays and resolves which mentions may produce a notification.
     *
     * <p>A mention only becomes notifiable if the target's {@code WHO_CAN_MENTION} setting admits the author.
     * A refused mention is still stored — the author wrote it and the sticker is part of their frame — but it
     * is absent from the event, so it cannot produce the notification the setting was declining. Same rule
     * {@code posts} applies to a body mention, and it is applied here rather than in {@code notifications} so
     * that the next consumer of {@code StoryPublished} does not have to remember it.
     */
    private List<UUID> writeStickers(NexoraPrincipal author, UUID storyId,
                                     List<StickerCommand> requested) {
        if (requested == null || requested.isEmpty()) {
            return List.of();
        }
        UUID authorId = author.userId();
        List<UUID> notifiable = new ArrayList<>();
        List<StoryStickerEntity> rows = new ArrayList<>(requested.size());

        // Kinds and payloads are validated for the whole set before anything is written — see
        // StoryStickerRules for why a MENTION or POLL payload is rebuilt rather than stored as sent.
        List<StoryStickerEntity.StickerKind> kinds = new ArrayList<>(requested.size());
        List<Map<String, Object>> payloads = new ArrayList<>(requested.size());
        for (StickerCommand sticker : requested) {
            StoryStickerEntity.StickerKind kind = StoryStickerRules.kindOf(sticker.kind());
            kinds.add(kind);
            payloads.add(StoryStickerRules.normalise(kind, sticker.payload(),
                    sticker.positionX(), sticker.positionY()));
        }
        StoryStickerRules.checkSet(kinds);
        Map<UUID, AccountDirectory.Account> mentioned = resolveMentions(author, kinds, payloads);

        for (int i = 0; i < requested.size(); i++) {
            StickerCommand sticker = requested.get(i);
            StoryStickerEntity.StickerKind kind = kinds.get(i);
            Map<String, Object> normalised = payloads.get(i);

            if (kind == StoryStickerEntity.StickerKind.MENTION) {
                UUID mentionedId = StoryStickerRules.mentionedUserId(normalised);
                Map<String, Object> withHandle = new LinkedHashMap<>(normalised);
                // The display handle comes from the directory, never from the client — so the name drawn on
                // the frame is always the name of the account the sticker points at.
                withHandle.put("handle", mentioned.get(mentionedId).handle());
                normalised = withHandle;
                if (!mentionedId.equals(authorId) && mentionPermitted(author, mentionedId)) {
                    notifiable.add(mentionedId);
                }
            }

            String payload = serialise(normalised);
            if (kind != StoryStickerEntity.StickerKind.MENTION && kind != StoryStickerEntity.StickerKind.POLL
                    && payload.length() > StoryStickerRules.OPEN_PAYLOAD_MAX_CHARS) {
                throw NexoraException.validation("stickers.payload", "TOO_LARGE",
                        "That sticker is too large.");
            }
            rows.add(StoryStickerEntity.of(Uuid7.generate(), storyId, kind, payload,
                    sticker.positionX(), sticker.positionY()));
        }
        stickers.saveAll(rows);
        return List.copyOf(new LinkedHashSet<>(notifiable));
    }

    /**
     * Whether the author may mention this account.
     *
     * <p>Resolved through {@code privacy} rather than by reading a setting directly, so the block check and
     * the account-state check come with it. Failing closed on an error: an unresolvable target does not get a
     * notification, which is the harmless direction.
     */
    private boolean mentionPermitted(NexoraPrincipal author, UUID mentionedId) {
        try {
            return privacy.canInteract(author, mentionedId,
                    PrivacySetting.WHO_CAN_MENTION, ErrorCode.TAG_NOT_PERMITTED).isAllowed();
        } catch (RuntimeException e) {
            log.debug("Mention gate could not be evaluated for {} -> {}", author.userId(), mentionedId);
            return false;
        }
    }

    private String serialise(Map<String, Object> payload) {
        if (payload == null || payload.isEmpty()) {
            return "{}";
        }
        try {
            return json.writeValueAsString(payload);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw NexoraException.validation("stickers.payload", "UNREADABLE",
                    "We couldn't read that sticker.");
        }
    }

    /**
     * Resolves every mentioned account in one directory read.
     *
     * <p>A mention of an account that does not resolve, or that the author may not see (a block in either
     * direction, a deactivated account), is refused with a field error rather than stored. Storing it would draw
     * a name over a frame that links to nothing, and for a block it would put the blocker's handle on the
     * blocked person's story.
     */
    private Map<UUID, AccountDirectory.Account> resolveMentions(NexoraPrincipal author,
                                                                List<StoryStickerEntity.StickerKind> kinds,
                                                                List<Map<String, Object>> payloads) {
        Set<UUID> ids = new LinkedHashSet<>();
        for (int i = 0; i < kinds.size(); i++) {
            if (kinds.get(i) == StoryStickerEntity.StickerKind.MENTION) {
                ids.add(StoryStickerRules.mentionedUserId(payloads.get(i)));
            }
        }
        if (ids.isEmpty()) {
            return Map.of();
        }
        Map<UUID, AccountDirectory.Account> found = new LinkedHashMap<>();
        accounts.findAllById(ids).forEach(account -> found.put(account.userId(), account));
        for (UUID id : ids) {
            boolean visible = found.containsKey(id)
                    && (id.equals(author.userId()) || !privacy.canViewProfile(author, id).isDenied());
            if (!visible) {
                throw NexoraException.validation("stickers.payload.userId", "NOT_FOUND",
                        "We couldn't find that account to mention.");
            }
        }
        return found;
    }

    // ------------------------------------------------------------------ read

    /** One story, gated. */
    @Transactional(readOnly = true)
    public StoryView get(NexoraPrincipal viewer, UUID storyId) {
        StoryEntity story = stories.findAnyById(storyId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.STORY_NOT_FOUND));
        visibility.enforce(viewer, story);
        return projector.project(viewer, story);
    }

    /**
     * One author's live stories, in posting order.
     *
     * <p>Not paginated, and bounded by {@link #MAX_LIVE_PER_AUTHOR}, because a story set is watched as a
     * single sequence — a cursor here would imply the client should fetch page two mid-swipe, which is
     * exactly the moment it cannot afford a round trip.
     */
    @Transactional(readOnly = true)
    public List<StoryView> byAuthor(NexoraPrincipal viewer, UUID authorId) {
        List<StoryEntity> live = stories.findLiveByAuthor(authorId, clock.instant(),
                Limit.of(MAX_LIVE_PER_AUTHOR));
        List<StoryEntity> allowed = visibility.visible(viewer, live);
        if (allowed.isEmpty() && !live.isEmpty()) {
            // The author has stories and none of them are for this viewer. 404 rather than an empty list,
            // because an empty list says "they have posted nothing today" and that is a different fact —
            // one the audience choice was specifically withholding.
            throw NexoraException.notFound(ErrorCode.STORY_NOT_FOUND);
        }
        return projector.projectAll(viewer, allowed);
    }

    /**
     * The story tray.
     *
     * <p>Own stories are always included, whatever the follow graph says, and are the row the client pins
     * first. Everything else comes from the viewer's followees.
     *
     * <p>Not paginated. The tray is a bounded set by construction and a cursor would imply a stable ordering
     * that "unwatched first" does not have — a story watched between page one and page two would move.
     */
    @Transactional(readOnly = true)
    public List<StoryTrayEntry> tray(NexoraPrincipal viewer) {
        UUID viewerId = viewer.userId();
        Instant now = clock.instant();

        Set<UUID> candidates = new LinkedHashSet<>();
        candidates.add(viewerId);
        candidates.addAll(socialGraph.activeFolloweeIdsByReach(viewerId, TRAY_AUTHOR_CANDIDATES));
        // Friends are followees in almost every case, but a friendship without a follow is possible and a
        // friends-only story from one would otherwise be invisible.
        candidates.addAll(socialGraph.friendIds(viewerId, TRAY_AUTHOR_CANDIDATES));

        List<UUID> authorsWithStories = stories.findAuthorsWithLiveStories(candidates, now);
        if (authorsWithStories.isEmpty()) {
            return List.of();
        }

        List<StoryEntity> live = stories.findLiveByAuthors(authorsWithStories, now,
                Limit.of(TRAY_STORY_CEILING));
        List<StoryEntity> allowed = visibility.visible(viewer, live);
        if (allowed.isEmpty()) {
            return List.of();
        }

        Set<UUID> watched = new HashSet<>(views.findWatchedAmong(viewerId,
                allowed.stream().map(StoryEntity::getId).toList()));

        Set<UUID> authorIds = new LinkedHashSet<>();
        allowed.forEach(story -> authorIds.add(story.getAuthorId()));
        Map<UUID, AccountDirectory.Account> authors = new LinkedHashMap<>();
        accounts.findAllById(authorIds).forEach(a -> authors.put(a.userId(), a));

        return projector.projectTray(viewerId, allowed, watched, authors,
                projector.avatars(viewer, authorIds));
    }

    /**
     * The author's own archive, newest first.
     *
     * <p>Includes expired and archived stories and excludes deleted ones. Own-account only: there is no
     * parameter for whose archive to read, which is the strongest form the restriction can take — a
     * permission check can be got wrong, a missing parameter cannot.
     */
    @Transactional(readOnly = true)
    public Page<StoryView> archive(NexoraPrincipal actor, Integer limit, String cursor) {
        UUID authorId = actor.userId();
        PageRequest request = PageRequest.of(limit, cursor, limits());
        int size = Math.min(request.limit(), ARCHIVE_PAGE_MAX);
        String filterHash = SignedCursor.filterHash(ENDPOINT_ARCHIVE);

        Instant before = null;
        UUID beforeId = null;
        Optional<Cursor> decoded = cursors.decode(cursor, authorId, ENDPOINT_ARCHIVE, filterHash);
        if (decoded.isPresent()) {
            before = decoded.get().sortKeyAsInstant();
            beforeId = decoded.get().lastId();
        }

        List<StoryEntity> rows = stories.findArchive(authorId, before, beforeId, Limit.of(size + 1));
        boolean more = rows.size() > size;
        List<StoryEntity> page = more ? rows.subList(0, size) : rows;

        List<StoryView> items = projector.projectAll(actor, page);
        if (!more || page.isEmpty()) {
            return Page.last(items);
        }
        StoryEntity last = page.getLast();
        return Page.of(items, cursors.encode(Cursor.ofInstant(last.getCreatedAt(), last.getId(),
                authorId, ENDPOINT_ARCHIVE, filterHash, clock.instant())));
    }

    // ------------------------------------------------------------------ watch

    /**
     * Records that the caller watched a story.
     *
     * <p>Idempotent on {@code (story, viewer)}. A repeat watch updates {@code completed} upward and nothing
     * else — see {@link StoryViewEntity}.
     *
     * <p>The author watching their own story is <b>not</b> recorded. An author checking their own frame would
     * otherwise appear at the top of their own viewer list, and the count would include them, which makes
     * every story look like it had one more viewer than it did.
     */
    @Transactional
    public void markViewed(NexoraPrincipal viewer, UUID storyId, boolean completed) {
        StoryEntity story = stories.findAnyById(storyId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.STORY_NOT_FOUND));
        visibility.enforce(viewer, story);

        UUID viewerId = viewer.userId();
        if (viewerId.equals(story.getAuthorId())) {
            return;
        }

        if (views.upsertWatch(storyId, viewerId, completed, clock.instant()) > 0) {
            // Fresh recount on a genuine new or upgraded view; repeated unchanged watches are no-ops.
            stories.recountViews(storyId);
        }
    }

    /**
     * Who watched. Author only.
     *
     * <p>Ownership is checked here rather than by a guard, because the check is one comparison and the
     * failure mode of getting it wrong is the most sensitive disclosure in the module. 404 rather than 403:
     * whether a story exists is already private, and a 403 here would confirm it to somebody who guessed an
     * id.
     */
    @Transactional(readOnly = true)
    public Page<StoryViewerView> viewers(NexoraPrincipal actor, UUID storyId, Integer limit,
                                         String cursor) {
        StoryEntity story = stories.findAnyById(storyId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.STORY_NOT_FOUND));
        if (!story.getAuthorId().equals(actor.userId()) || story.isDeleted()) {
            throw NexoraException.notFound(ErrorCode.STORY_NOT_FOUND);
        }

        PageRequest request = PageRequest.of(limit, cursor, limits());
        int size = Math.min(request.limit(), VIEWERS_PAGE_MAX);
        String filterHash = SignedCursor.filterHash(ENDPOINT_VIEWERS, "v3", storyId);

        Instant before = null;
        UUID beforeViewerId = null;
        Optional<Cursor> decoded = cursors.decode(cursor, actor.userId(), ENDPOINT_VIEWERS, filterHash);
        if (decoded.isPresent()) {
            before = com.nexora.platform.pagination.CursorKeys.instant(decoded.get().sortKey());
            beforeViewerId = decoded.get().lastId();
        }

        // Scan privately in bounded windows. Only a viewer row actually returned by the established
        // block and account projection may supply the public continuation boundary.
        List<StoryViewerView> visible = new ArrayList<>(size + 1);
        int scanned = 0;
        while (scanned < VIEWERS_SCAN_MAX) {
            int take = Math.min(VIEWERS_PAGE_MAX, VIEWERS_SCAN_MAX - scanned);
            List<StoryViewEntity> fetched = views.findViewers(storyId, before, beforeViewerId, Limit.of(take + 1));
            boolean rawMore = fetched.size() > take;
            List<StoryViewEntity> window = rawMore ? fetched.subList(0, take) : fetched;
            if (window.isEmpty()) {
                return Page.last(visible);
            }
            scanned += window.size();

            // Preserve the existing bidirectional current block filter before account projection.
            Set<UUID> blockedViewers = socialGraph.blockedAmong(actor.userId(), window.stream()
                    .map(StoryViewEntity::getViewerId).collect(java.util.stream.Collectors.toSet()));
            List<StoryViewEntity> shown = blockedViewers.isEmpty() ? window : window.stream()
                    .filter(view -> !blockedViewers.contains(view.getViewerId()))
                    .toList();
            visible.addAll(projector.projectViewers(actor, shown));

            if (visible.size() > size) {
                return visibleViewerPage(visible.subList(0, size), actor, filterHash);
            }
            if (!rawMore) {
                return Page.last(visible);
            }
            StoryViewEntity scannedTail = window.getLast();
            before = scannedTail.getViewedAt();
            beforeViewerId = scannedTail.getViewerId();
        }
        if (visible.isEmpty()) {
            // No visible continuation is proven and the bounded scan has not exhausted the source.
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        return visibleViewerPage(visible, actor, filterHash);
    }

    private Page<StoryViewerView> visibleViewerPage(List<StoryViewerView> visible, NexoraPrincipal actor,
                                                    String filterHash) {
        StoryViewerView last = visible.getLast();
        return Page.of(List.copyOf(visible), cursors.encode(new Cursor(last.viewedAt().toString(), last.userId(),
                actor.userId(), ENDPOINT_VIEWERS, filterHash, clock.instant())));
    }

    // ------------------------------------------------------------------ delete

    /**
     * Deletes a story. Author only.
     *
     * <p>Soft, so a successful appeal has something to restore, and the media is detached so the asset
     * becomes reapable. The view rows are kept until the story row is hard-deleted by retention: they are the
     * evidence of who saw something, which a moderation case opened on the story may need.
     */
    @Transactional
    public void delete(NexoraPrincipal actor, UUID storyId) {
        stories.lockLifecycleOwner(actor.userId());
        StoryEntity story = stories.findAnyById(storyId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.STORY_NOT_FOUND));
        if (!story.getAuthorId().equals(actor.userId())) {
            throw NexoraException.notFound(ErrorCode.STORY_NOT_FOUND);
        }
        if (story.isDeleted()) {
            return;
        }

        Instant now = clock.instant();
        story.softDelete(now);
        stories.save(story);
        media.detachAll(MediaAccess.AttachmentTarget.STORY, storyId);

        events.publish(new StoryEvents.StoryRemoved(Uuid7.generate(), storyId, story.getAuthorId(),
                StoryEvents.StoryRemoved.Reason.AUTHOR.name(), now));

        log.info("Story {} deleted by its author {}", storyId, actor.userId());
    }

    // ------------------------------------------------------------------ StoryAccess

    @Override
    @Transactional(readOnly = true)
    public Optional<Summary> summary(UUID storyId) {
        Instant now = clock.instant();
        return stories.findAnyById(storyId)
                .filter(story -> story.isLiveFor(now))
                .map(story -> new Summary(story.getId(), story.getAuthorId(), story.getKind(),
                        story.getAudience().name(), story.getCreatedAt(), story.getExpiresAt()));
    }

    @Override
    @Transactional(readOnly = true)
    public boolean canView(UUID storyId, NexoraPrincipal viewer) {
        return stories.findAnyById(storyId)
                .map(story -> visibility.decide(
                        viewer == null ? NexoraPrincipal.anonymous() : viewer, story).isAllowed())
                .orElse(false);
    }

    // ------------------------------------------------------------------ commands

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    /**
     * @param mediaAssetId required for {@code PHOTO} and {@code VIDEO}, absent for {@code TEXT}
     * @param audience     null means "the author's default post audience, narrowed to what a story permits"
     */
    public record CreateCommand(
            StoryKind kind,
            UUID mediaAssetId,
            String textBody,
            String background,
            Audience audience,
            List<StickerCommand> stickers
    ) {
    }

    /** @param payload kind-specific; a {@code MENTION} carries {@code userId} */
    public record StickerCommand(
            String kind,
            Map<String, Object> payload,
            double positionX,
            double positionY
    ) {
    }

    /** The limits in effect now, runtime overrides applied ({@code PUT /api/v1/admin/config}). */
    private NexoraProperties.Limits limits() {
        return effectiveLimits.current();
    }
}
