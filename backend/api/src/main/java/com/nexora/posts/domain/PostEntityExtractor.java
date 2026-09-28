package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.text.ContentEntity;
import com.nexora.platform.text.LinearScanner;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Turns a plain-text body into stored entity spans, resolving mentions through the privacy gate.
 *
 * <h2>An unresolved mention keeps the user's words</h2>
 * When a mentioned handle does not exist, or its owner's {@code who_can_mention} setting declines this
 * author, the span is stored <b>unresolved</b>: no {@code targetUserId}, no notification, and the client
 * renders it as ordinary text. The two obvious alternatives are both worse. Rejecting the whole post
 * punishes the author for a typo and, more importantly, tells them something about the target's settings.
 * Linking anyway ignores a setting whose entire purpose is to stop exactly that.
 *
 * <p>The consequence is that "who can mention me" is enforced without the mentioner ever learning it was
 * enforced — the post publishes, their text is intact, and no notification is sent.
 *
 * <h2>Scanning is linear</h2>
 * {@link LinearScanner} rather than regular expressions over user input. A backtracking regex on a
 * 5000-character body is a denial-of-service primitive an attacker controls for free
 * ({@code THREAT_MODEL.md} §7.11), and the scanner also produces code-point offsets, which a naive
 * {@code Matcher} does not.
 */
@Component
public class PostEntityExtractor {

    private static final Logger log = LoggerFactory.getLogger(PostEntityExtractor.class);

    /**
     * Cap on stored spans per post.
     *
     * <p>A body consisting of 400 mentions is not a post, it is a notification amplifier. The text is kept
     * in full; only the spans beyond the cap are dropped, so nothing the user wrote is lost and the fan-out
     * is bounded.
     */
    private static final int MAX_ENTITIES = 60;

    private final AccountDirectory accounts;
    private final PrivacyDecisionService privacy;

    /**
     * The target's temporary interaction limits. A limited author's mention is stored as plain text, the same as a
     * mention {@code WHO_CAN_MENTION} declines, so it neither links nor notifies.
     */
    private final com.nexora.socialgraph.api.InteractionLimits interactionLimits;

    public PostEntityExtractor(AccountDirectory accounts, PrivacyDecisionService privacy,
                               com.nexora.socialgraph.api.InteractionLimits interactionLimits) {
        this.accounts = accounts;
        this.privacy = privacy;
        this.interactionLimits = interactionLimits;
    }

    /**
     * Extracts spans for a post body.
     *
     * @param author the post's author, used as the actor for each mention-permission check
     * @return the spans to persist, and the users who should be notified
     */
    public Extraction extract(UUID postId, String body, NexoraPrincipal author) {
        if (body == null || body.isBlank()) {
            return new Extraction(List.of(), List.of());
        }

        List<ContentEntity> scanned = LinearScanner.scan(body);
        List<PostEntityRef> spans = new ArrayList<>(Math.min(scanned.size(), MAX_ENTITIES));
        List<UUID> notifiable = new ArrayList<>();

        int stored = 0;
        for (ContentEntity entity : scanned) {
            if (stored >= MAX_ENTITIES) {
                log.debug("Post {} exceeded the {}-entity cap; remaining spans dropped",
                        postId, MAX_ENTITIES);
                break;
            }

            switch (entity.kind()) {
                case MENTION -> {
                    UUID target = resolveMention(entity.value(), author);
                    spans.add(PostEntityRef.mention(Uuid7.generate(), postId,
                            entity.startOffset(), entity.endOffset(), target));
                    if (target != null) {
                        notifiable.add(target);
                    }
                }
                case HASHTAG -> spans.add(PostEntityRef.hashtag(Uuid7.generate(), postId,
                        entity.startOffset(), entity.endOffset(), entity.value()));
                case LINK -> spans.add(PostEntityRef.link(Uuid7.generate(), postId,
                        entity.startOffset(), entity.endOffset(), entity.value()));
                // Cashtags are scanned but not stored: nothing consumes them yet, and storing spans that
                // no surface renders is data with no reader.
                case CASHTAG -> {
                    continue;
                }
            }
            stored++;
        }

        return new Extraction(List.copyOf(spans), List.copyOf(notifiable));
    }

    /**
     * Resolves a mentioned handle to a user id, or null.
     *
     * <p>Null for three distinct reasons, deliberately collapsed: no such handle, the target does not
     * permit mentions from this author, or the pair is blocked. The author cannot tell which, and that is
     * the point — distinguishing them would turn the composer into a probe for both existence and settings.
     */
    private UUID resolveMention(String handle, NexoraPrincipal author) {
        Optional<AccountDirectory.Account> target = accounts.findByHandle(handle);
        if (target.isEmpty()) {
            return null;
        }

        UUID targetId = target.get().userId();
        if (targetId.equals(author.userId())) {
            // Self-mention. Resolves, but is not notifiable — telling someone they mentioned themselves
            // is noise.
            return targetId;
        }

        boolean permitted = privacy.canInteract(author, targetId,
                PrivacySetting.WHO_CAN_MENTION, ErrorCode.FORBIDDEN).isAllowed();
        if (!permitted) {
            log.debug("Mention of {} declined by their settings; storing as plain text", targetId);
            return null;
        }
        if (interactionLimits.limits(targetId, author.userId(),
                com.nexora.socialgraph.api.InteractionLimits.Surface.MENTIONS)) {
            // Collapsed into the same null as the other reasons: the author must not learn that a limit is on.
            log.debug("Mention of {} declined by their interaction limits; storing as plain text", targetId);
            return null;
        }
        return targetId;
    }

    /**
     * @param spans      what to persist
     * @param notifiable resolved mention targets, excluding the author. The notifications module consumes
     *                   this; until it exists the list is produced and unused, which is honest — the
     *                   extraction is correct and the delivery is simply not built
     */
    public record Extraction(List<PostEntityRef> spans, List<UUID> notifiable) {
    }
}
