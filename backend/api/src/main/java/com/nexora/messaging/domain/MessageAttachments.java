package com.nexora.messaging.domain;

import com.nexora.platform.error.NexoraException;

import java.util.List;
import java.util.Set;

/**
 * What a set of attachments makes a message.
 *
 * <h2>The kind comes from the assets, never from the client</h2>
 * A message's kind is derived here from each asset's kind, and an asset's kind was fixed by the media module from
 * its allow-listed content type and is verified against the bytes before the asset is promoted. There is no
 * request field for it. A client that could name the kind could send a "voice note" that is a PDF, and every
 * client would render the wrong player for it.
 *
 * <h2>The combinations</h2>
 * <ul>
 *   <li>One to {@code maxPerMessage} photos, videos and GIFs, in any mix — an album. One video is {@code VIDEO},
 *       one GIF is {@code GIF}, several videos and nothing else is {@code VIDEO}, and every other visual set is
 *       {@code IMAGE}.</li>
 *   <li>Exactly one voice note ({@code AUDIO}) or exactly one document ({@code DOCUMENT}), alone. A voice note in
 *       the middle of an album has no sensible rendering, and a message is the unit a reply or a forward
 *       points at, so it must have one.</li>
 * </ul>
 */
public final class MessageAttachments {

    private static final Set<String> VISUAL = Set.of("IMAGE", "VIDEO", "GIF");

    private MessageAttachments() {
    }

    /**
     * @param assetKinds the kind of each attachment, in order; empty for a text message
     * @throws NexoraException {@code VALIDATION_FAILED} for a combination a message cannot carry
     */
    public static MessageEntity.Kind kindOf(List<String> assetKinds, int maxPerMessage) {
        if (assetKinds == null || assetKinds.isEmpty()) {
            return MessageEntity.Kind.TEXT;
        }
        boolean allVisual = assetKinds.stream().allMatch(VISUAL::contains);
        if (allVisual) {
            if (assetKinds.size() > maxPerMessage) {
                throw NexoraException.validation("mediaAssetIds", "TOO_MANY",
                        "A message can carry up to %d photos or videos.".formatted(maxPerMessage));
            }
            if (assetKinds.size() == 1) {
                return MessageEntity.Kind.valueOf(assetKinds.getFirst());
            }
            return assetKinds.stream().allMatch("VIDEO"::equals) ? MessageEntity.Kind.VIDEO : MessageEntity.Kind.IMAGE;
        }
        if (assetKinds.size() == 1) {
            String only = assetKinds.getFirst();
            if ("AUDIO".equals(only)) {
                return MessageEntity.Kind.AUDIO;
            }
            if ("DOCUMENT".equals(only)) {
                return MessageEntity.Kind.DOCUMENT;
            }
        }
        if (assetKinds.stream().anyMatch(kind -> "AUDIO".equals(kind) || "DOCUMENT".equals(kind))) {
            throw NexoraException.validation("mediaAssetIds", "SEND_ALONE",
                    "Voice notes and documents are sent on their own, one per message.");
        }
        throw NexoraException.validation("mediaAssetIds", "UNSUPPORTED_ATTACHMENT",
                "That attachment can't be sent in a message.");
    }
}
