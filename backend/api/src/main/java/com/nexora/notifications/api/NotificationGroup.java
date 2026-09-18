package com.nexora.notifications.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Several actors collapsed onto one notification: "Ankit, Priya and 13 others reacted to your post".
 *
 * <h2>Why grouping exists at all</h2>
 * Brief §20 asks for it, and the reason is not tidiness. A post that takes two hundred reactions produces two
 * hundred rows, which makes the tray unusable and the unread badge meaningless — and it makes every
 * notification after that post's arrive below two hundred entries nobody will scroll past. Collapsing on
 * {@code (recipient, category, target)} keeps one row per <em>thing that happened</em> rather than one per
 * person who did it.
 *
 * <h2>Why this moved out of {@code NotificationGroupStore}</h2>
 * It was a nested record on the store, and {@code NotificationService.group()} returned it — so
 * {@code NotificationController} touched {@code notifications.infrastructure} just by calling accessors on
 * what the domain handed it. That is the subtler half of
 * {@code LayerArchTest.webDoesNotReachInfrastructure}: the controller imported nothing from infrastructure,
 * and depended on it anyway, through a return type it did not choose.
 *
 * @param actorCount     total distinct actors, which can exceed {@code recentActorIds.size()} — the whole
 *                       point of the group is that the count is larger than the sample
 * @param recentActorIds up to three, newest first. Ids only: the client hydrates names through the profiles
 *                       API, which re-applies the privacy gate. Embedding display names here would cache a
 *                       projection that goes stale on rename and would disclose the name of somebody who has
 *                       since blocked the recipient
 * @param lastAt         when the most recent actor acted, which is what the tray sorts by
 */
public record NotificationGroup(
        UUID id,
        UUID recipientId,
        NotificationCategory category,
        String targetType,
        UUID targetId,
        int actorCount,
        List<UUID> recentActorIds,
        Instant lastAt
) {
}
