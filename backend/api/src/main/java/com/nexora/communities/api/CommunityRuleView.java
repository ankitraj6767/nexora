package com.nexora.communities.api;

import java.util.UUID;

/**
 * One of a community's rules.
 *
 * <p>Rules are readable by anybody who can see the community, including a non-member looking at a
 * {@link CommunityVisibility#RESTRICTED} one. That is deliberate: the rules are the terms somebody is
 * agreeing to by joining, and putting them behind membership means every member accepted terms they could
 * not read.
 *
 * <p>They are also the vocabulary a report and a moderation action can cite, which is why {@code sortOrder}
 * is part of the contract — "rule 3" has to mean the same thing to the member reading it and the moderator
 * enforcing it.
 */
public record CommunityRuleView(
        UUID id,
        int sortOrder,
        String title,
        String description
) {
}
