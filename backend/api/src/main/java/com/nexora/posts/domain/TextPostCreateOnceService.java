package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.KeyedTextPostCreateCapability;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.posts.infrastructure.TextPostCreateReceiptStore;
import com.nexora.privacy.api.Audience;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;

/** Opt-in, bounded, immutable personal text creation; not a general request/response replay cache. */
@Service
public class TextPostCreateOnceService {
    public static final Duration KEY_LIFETIME = Duration.ofHours(24);
    private static final Duration FUTURE_SKEW = Duration.ofMinutes(5);
    private final KeyedTextPostCreateCapability capability;
    private final AccountDirectory accounts;
    private final PostRepository posts;
    private final PostService postService;
    private final TextPostCreateReceiptStore receipts;
    private final Clock clock;

    public TextPostCreateOnceService(KeyedTextPostCreateCapability capability, AccountDirectory accounts,
                                     PostRepository posts, PostService postService,
                                     TextPostCreateReceiptStore receipts, Clock clock) {
        this.capability = capability;
        this.accounts = accounts;
        this.posts = posts;
        this.postService = postService;
        this.receipts = receipts;
        this.clock = clock;
    }

    @Transactional
    public PostView create(NexoraPrincipal actor, UUID key, TextCommand command) {
        if (!capability.available()) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE, "Text creation receipt support is unavailable.");
        }
        validate(command);
        // All first and repeated create-once operations for the owner use the same current account lock.
        var state = accounts.lockStateForSecurityChange(actor.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        if (!state.canAuthenticate()) throw new NexoraException(ErrorCode.SESSION_REVOKED);
        if (!state.canWrite()) throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);

        Instant now = clock.instant();
        Instant expiresAt = expiration(key, now);
        UUID owner = actor.userId();
        byte[] requestFingerprint = digest(owner, "text-create-request-v1", command.body(),
                name(command.audience()), name(command.replySettings()), String.valueOf(command.allowReshare()),
                command.language());
        var existing = receipts.find(owner, key);
        if (existing.isPresent()) {
            var receipt = existing.get();
            if (!MessageDigest.isEqual(requestFingerprint, receipt.requestFingerprint())) throw conflict();
            // No stored old response. Read the current row under the ordinary owner mutation lock.
            PostEntity post = posts.findOwnedLiveForUpdate(receipt.postId(), owner).orElseThrow(
                    TextPostCreateOnceService::conflict);
            if (post.getEventId() != null || post.getEditedAt() != null || post.getArchivedAt() != null) {
                throw conflict();
            }
            PostView current;
            try {
                current = postService.read(actor, post.getId());
            } catch (NexoraException failure) {
                if (failure.code() == ErrorCode.POST_NOT_FOUND) throw conflict();
                throw failure;
            }
            if (!ordinaryText(owner, current) || !MessageDigest.isEqual(
                    receiptFingerprint(owner, current), receipt.receiptFingerprint())) {
                throw conflict();
            }
            return current;
        }

        PostView created = postService.create(actor, PostService.CreatePostCommand.ordinary(command.body(),
                command.audience(), command.replySettings(), command.allowReshare(), command.language(),
                List.of(), List.of(), null));
        if (!ordinaryText(owner, created)) {
            // The surrounding transaction also owns the post and outbox: no incomplete receipt can commit.
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        receipts.record(owner, key, created.id(), requestFingerprint, receiptFingerprint(owner, created),
                now.truncatedTo(ChronoUnit.MICROS), expiresAt);
        return created;
    }

    private static void validate(TextCommand command) {
        if (command == null || command.body() == null || command.body().isBlank()) {
            throw NexoraException.validation("body", "REQUIRED", "Write a text post first.");
        }
        if (command.body().length() > 5000) {
            throw NexoraException.validation("body", "TOO_LONG", "Posts can be up to 5000 characters.");
        }
        if (command.audience() == Audience.CUSTOM) {
            throw NexoraException.validation("audience", "UNSUPPORTED",
                    "Use ordinary post creation for a custom audience.");
        }
        if (command.language() != null && command.language().length() > 10) {
            throw NexoraException.validation("language", "TOO_LONG", "Language can be up to 10 characters.");
        }
    }

    static Instant expiration(UUID key, Instant now) {
        if (key == null || key.version() != 7 || key.variant() != 2) {
            throw NexoraException.validation("clientRequestId", "INVALID", "A time-ordered UUIDv7 is required.");
        }
        Instant issued = Instant.ofEpochMilli(key.getMostSignificantBits() >>> 16);
        Instant expiry = issued.plus(KEY_LIFETIME);
        if (issued.isAfter(now.plus(FUTURE_SKEW))) {
            throw NexoraException.validation("clientRequestId", "FUTURE", "Check your device time.");
        }
        if (!expiry.isAfter(now)) {
            throw new NexoraException(ErrorCode.GONE, "This text creation key has expired. Review before creating again.");
        }
        return expiry;
    }

    private static boolean ordinaryText(UUID owner, PostView view) {
        return view != null && view.id() != null && view.isOwn() && owner.equals(view.authorId())
                && view.authorPage() == null && view.communityId() == null && "TEXT".equals(view.kind())
                && Audience.parse(view.audience()).filter(Audience::isComparable).isPresent()
                && "PUBLISHED".equals(view.state()) && !view.pendingApproval() && view.scheduledFor() == null
                && view.editedAt() == null && view.archivedAt() == null && view.communityRemoval() == null
                && view.location() == null && view.locationName() == null && view.feeling() == null
                && view.poll() == null && view.originalPost() == null && view.media() != null && view.media().isEmpty()
                && view.body() != null && !view.body().isBlank();
    }

    private static byte[] receiptFingerprint(UUID owner, PostView view) {
        return digest(owner, "text-create-receipt-v1", view.id().toString(), view.body(), view.audience(),
                view.replySettings(), String.valueOf(view.allowReshare()), view.language());
    }

    // Explicit versioned length framing; distinct nulls and boundaries, no raw text stored or logged.
    private static byte[] digest(UUID owner, String... values) {
        try {
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            field(hash, owner.toString());
            for (String value : values) field(hash, value);
            return hash.digest();
        } catch (NoSuchAlgorithmException failure) {
            throw new IllegalStateException("SHA-256 unavailable", failure);
        }
    }

    private static void field(MessageDigest hash, String value) {
        if (value == null) {
            hash.update(ByteBuffer.allocate(Integer.BYTES).putInt(-1).array());
        } else {
            byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
            hash.update(ByteBuffer.allocate(Integer.BYTES).putInt(bytes.length).array());
            hash.update(bytes);
        }
    }

    private static String name(Enum<?> value) { return value == null ? null : value.name(); }

    private static NexoraException conflict() {
        return new NexoraException(ErrorCode.CONFLICT, "This text creation key cannot be replayed. Review your posts.");
    }

    public record TextCommand(String body, Audience audience, PostEntity.ReplySettings replySettings,
                              boolean allowReshare, String language) {
        @Override public String toString() { return "TextCommand[bodyLength=" + (body == null ? 0 : body.length()) + "]"; }
    }
}
