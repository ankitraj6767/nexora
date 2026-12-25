package com.nexora.events.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.events.api.EventVisibility;
import com.nexora.events.infrastructure.EventInviteRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.CommunityGate;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.socialgraph.api.Relationship;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Whether a viewer may see an event.
 *
 * <h2>Two things the shared evaluator cannot know, supplied here</h2>
 * This is an adapter over {@code privacy}, exactly as {@code PostVisibility} is, and it supplies:
 *
 * <ul>
 *   <li><b>the custom-audience membership</b> for a {@code PRIVATE} event, which is the {@code events_invite}
 *       table — a table this module owns;</li>
 *   <li><b>the container gate</b> for a {@code COMMUNITY} event, from {@code CommunityAccess}.</li>
 * </ul>
 *
 * <h2>Why it delegates rather than deciding</h2>
 * The one thing this must not do is answer the visibility question itself. Every other content module goes through
 * {@code PrivacyDecisionService}, and a second implementation is how the feed comes to have a fix the event page
 * does not. So the composition is: map {@link EventVisibility} onto an {@link com.nexora.privacy.api.Audience},
 * resolve the two extra inputs, and hand the whole thing to {@code canViewContent}.
 *
 * <p>The host and co-hosts short-circuit before any of that. A host must be able to read their own cancelled,
 * private, community event whatever the audience says — otherwise they cannot administer it.
 */
@Component
public class EventGate {

    private final PrivacyDecisionService privacy;
    private final AccountDirectory accounts;
    private final CommunityAccess communities;
    private final EventInviteRepository invites;
    private final com.nexora.events.infrastructure.EventCohostRepository cohosts;

    public EventGate(PrivacyDecisionService privacy,
                     AccountDirectory accounts,
                     CommunityAccess communities,
                     EventInviteRepository invites,
                     com.nexora.events.infrastructure.EventCohostRepository cohosts) {
        this.privacy = privacy;
        this.accounts = accounts;
        this.communities = communities;
        this.invites = invites;
        this.cohosts = cohosts;
    }

    /** Whether this viewer may see this event. */
    @Transactional(readOnly = true)
    public boolean canView(NexoraPrincipal viewer, EventEntity event) {
        return decide(viewer, event).isAllowed();
    }

    /** Decides, and throws {@code 404 EVENT_NOT_FOUND} when denied. Existence is private. */
    @Transactional(readOnly = true)
    public void enforce(NexoraPrincipal viewer, EventEntity event) {
        decide(viewer, event).enforce();
    }

    /**
     * The full decision.
     *
     * <p>{@code EVENT_NOT_FOUND} for every denial, never {@code 403}: a private event's existence is the thing
     * being withheld, and confirming it to somebody who guessed an id would defeat the visibility choice.
     */
    @Transactional(readOnly = true)
    public PrivacyDecision decide(NexoraPrincipal viewer, EventEntity event) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();

        if (viewerId != null && canManage(viewerId, event)) {
            return PrivacyDecision.allow();
        }

        EventVisibility visibility = event.getVisibility();

        if (visibility.requiresCommunity()) {
            // A community event is readable by anybody the community admits, and by nobody else — including
            // people who follow the host. The container is the audience here, which is why the audience stage
            // below sees PUBLIC.
            if (!communities.canReadContent(event.getCommunityId(), viewerId)) {
                return PrivacyDecision.denyNotFound(ErrorCode.EVENT_NOT_FOUND,
                        PrivacyDecision.Rule.CONTAINER, "CONTAINER_WITHHELD");
            }
        }
        if (visibility.invitesAreTheAudience()
                && (viewerId == null || !invites.isInvited(event.getId(), viewerId))) {
            // A PRIVATE event maps to Audience.CUSTOM, and the invite list is the member source. Refused here
            // rather than leaving it to the evaluator's custom-audience stage, so the reported rule names the
            // invite list rather than a generic audience miss — which is what an operator needs during an
            // incident.
            return PrivacyDecision.denyNotFound(ErrorCode.EVENT_NOT_FOUND,
                    PrivacyDecision.Rule.AUDIENCE, "NOT_INVITED");
        }

        // customMember has to be passed even though the check above already ran. Audience.CUSTOM means "a list the
        // evaluator cannot see", so it denies unless it is told the viewer is on that list — and the four-argument
        // overload hardcodes false. Calling it here made every PRIVATE event 404 to its own invitees: the invite
        // row was written, the invite check passed, and the audience stage refused anyway. The flag is true
        // whenever invitesAreTheAudience(), because reaching this line means the invite check found the row; for
        // every other visibility the audience is not CUSTOM and the flag is ignored.
        return privacy.canViewContent(viewer, event.getHostId(), visibility.toAudience(),
                visibility.invitesAreTheAudience(), null, ErrorCode.EVENT_NOT_FOUND);
    }

    /**
     * Filters a page of events to what this viewer may see, in a fixed number of queries.
     *
     * <p>The batch loads are hoisted per <em>host</em>, so a discovery page of thirty events by twenty hosts costs
     * twenty relationships rather than thirty. The invite and co-host checks each use one query over the whole page; containers are resolved once per
     * distinct community.
     *
     * <p>Denied events are dropped rather than throwing. One private event in a list must not fail the page.
     */
    @Transactional(readOnly = true)
    public List<EventEntity> visible(NexoraPrincipal viewer, List<EventEntity> events) {
        if (events.isEmpty()) {
            return List.of();
        }
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();

        Set<UUID> invited = new HashSet<>();
        Set<UUID> cohosted = new HashSet<>();
        if (viewerId != null) {
            List<UUID> eventIds = events.stream().map(EventEntity::getId).toList();
            invited.addAll(invites.findInvitedAmong(viewerId, eventIds));
            cohosted.addAll(cohosts.findCohostedAmong(viewerId, eventIds));
        }

        // Per community, resolved once. A page of events touches a handful of communities at most.
        Map<UUID, Boolean> containerReadable = new LinkedHashMap<>();

        Map<UUID, com.nexora.privacy.api.Audience> hostAudiences = new LinkedHashMap<>();
        for (EventEntity event : events) {
            // A host may appear more than once with different visibilities. The batch gate takes one audience per
            // author, so the *narrowest* is used and the wider ones are re-checked individually below — which is
            // the safe direction: a batch answer that is too permissive would leak.
            com.nexora.privacy.api.Audience audience = event.getVisibility().toAudience();
            hostAudiences.merge(event.getHostId(), audience,
                    (existing, candidate) -> narrower(existing, candidate));
        }
        Map<UUID, PrivacyDecision> byHost = privacy.canViewContentBatch(viewer, hostAudiences,
                ErrorCode.EVENT_NOT_FOUND);

        List<EventEntity> allowed = new ArrayList<>(events.size());
        for (EventEntity event : events) {
            if (viewerId != null && (viewerId.equals(event.getHostId()) || cohosted.contains(event.getId()))) {
                allowed.add(event);
                continue;
            }
            EventVisibility visibility = event.getVisibility();
            if (visibility.requiresCommunity()) {
                boolean readable = containerReadable.computeIfAbsent(event.getCommunityId(),
                        id -> communities.canReadContent(id, viewerId));
                if (!readable) {
                    continue;
                }
            }
            if (visibility.invitesAreTheAudience() && !invited.contains(event.getId())) {
                continue;
            }

            PrivacyDecision decision;
            if (visibility.invitesAreTheAudience()) {
                // Asked individually with customMember=true, never from the batch. The batch cannot carry the flag
                // — it takes one audience per author and no membership — so a CUSTOM entry in it is always a
                // denial. Reading it here dropped every PRIVATE event from its invitees' own /events/mine and
                // /events/invitations while the single-event read worked, which is the kind of split that looks
                // like a caching bug and is not one.
                decision = privacy.canViewContent(viewer, event.getHostId(), visibility.toAudience(),
                        true, null, ErrorCode.EVENT_NOT_FOUND);
            } else {
                // The batch answer used the narrowest audience for this host. If this event is wider, ask again for
                // this one event rather than trusting the narrower answer to have denied it correctly.
                com.nexora.privacy.api.Audience narrowest = hostAudiences.get(event.getHostId());
                decision = narrowest == visibility.toAudience()
                        ? byHost.get(event.getHostId())
                        : privacy.canViewContent(viewer, event.getHostId(), visibility.toAudience(),
                                ErrorCode.EVENT_NOT_FOUND);
            }
            if (decision != null && decision.isAllowed()) {
                allowed.add(event);
            }
        }
        return List.copyOf(allowed);
    }

    /**
     * Whether an account may edit, cancel, invite or read the roster.
     *
     * <p>Host or co-host. Checked with one query for the co-host case, and the host case is a comparison — so the
     * common path costs nothing.
     */
    @Transactional(readOnly = true)
    public boolean canManage(UUID userId, EventEntity event) {
        if (userId == null) {
            return false;
        }
        return userId.equals(event.getHostId()) || cohosts.isCohost(event.getId(), userId);
    }

    /**
     * The narrower of two audiences.
     *
     * <p>Used only to pick a single audience per host for the batch gate. Ordering is the same as the visibility
     * ladder: {@code PUBLIC} is widest and {@code CUSTOM} is treated as narrowest, because a custom list cannot be
     * compared to a relational tier and assuming it is wide would be the unsafe direction.
     */
    private static com.nexora.privacy.api.Audience narrower(com.nexora.privacy.api.Audience a,
                                                            com.nexora.privacy.api.Audience b) {
        return rank(a) <= rank(b) ? a : b;
    }

    private static int rank(com.nexora.privacy.api.Audience audience) {
        return switch (audience) {
            case PUBLIC -> 5;
            case FOLLOWERS -> 4;
            case FRIENDS -> 3;
            case CLOSE_FRIENDS -> 2;
            case CUSTOM -> 1;
            case PRIVATE -> 0;
        };
    }

    /** Host and co-host account facts, for a projection that renders the host row. */
    @Transactional(readOnly = true)
    public Map<UUID, AccountDirectory.Account> hostAccounts(java.util.Collection<UUID> hostIds) {
        Set<UUID> unique = new LinkedHashSet<>(hostIds);
        unique.remove(null);
        if (unique.isEmpty()) {
            return Map.of();
        }
        Map<UUID, AccountDirectory.Account> byId = new LinkedHashMap<>();
        accounts.findAllById(unique).forEach(account -> byId.put(account.userId(), account));
        return byId;
    }

    /** The host's resolved settings, exposed so a caller does not ask the graph twice. */
    @Transactional(readOnly = true)
    public PrivacySettings settingsOf(UUID hostId) {
        return privacy.settingsOf(hostId);
    }

    /** The viewer-to-host relationship the gate already loaded. */
    @Transactional(readOnly = true)
    public Relationship relationshipFor(NexoraPrincipal viewer, UUID hostId) {
        return privacy.relationshipFor(viewer, hostId);
    }

    /** The container gate value for an event, for a caller that needs to report it. */
    public CommunityGate containerGateFor(EventEntity event, UUID viewerId) {
        if (event.getCommunityId() == null) {
            return CommunityGate.NOT_APPLICABLE;
        }
        return communities.canReadContent(event.getCommunityId(), viewerId)
                ? CommunityGate.READABLE
                : CommunityGate.WITHHELD;
    }
}
