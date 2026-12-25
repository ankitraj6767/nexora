package com.nexora.search.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.IdentityEvents;
import com.nexora.moderation.api.ModerationEvents;
import com.nexora.platform.event.DomainEvent;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostDeleted;
import com.nexora.posts.api.PostEvents;
import com.nexora.privacy.api.Audience;
import com.nexora.profiles.api.ProfileDirectory;
import com.nexora.profiles.api.ProfileEvents;
import com.nexora.search.infrastructure.SearchDocumentRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** The W11 search consumers: profile edits, account state, post edits/audience/deletion, and enforcement. */
@DisplayName("search indexer: lifecycle event consumers")
class SearchIndexerLifecycleEventsTest {

    private static final UUID USER = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID POST = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final Instant NOW = Instant.parse("2026-09-28T12:00:00Z");
    private static final String POST_TYPE = SearchDocumentEntity.EntityType.POST.name();
    private static final String USER_TYPE = SearchDocumentEntity.EntityType.USER.name();

    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    private final SearchDocumentRepository documents = Mockito.mock(SearchDocumentRepository.class);
    private final PostAccess posts = Mockito.mock(PostAccess.class);
    private final ProfileDirectory profiles = Mockito.mock(ProfileDirectory.class);
    private final SearchIndexer indexer = new SearchIndexer(documents, posts, profiles, Clock.fixed(NOW, ZoneOffset.UTC));

    private void deliver(DomainEvent event) {
        JsonNode payload = json.valueToTree(event);
        OutboxEvent row = new OutboxEvent(UUID.randomUUID(), event.aggregateType(), event.aggregateId(),
                event.eventType(), 1, payload.toString(), event.actorId(), "test", NOW);
        indexer.handle(row, payload);
    }

    @Test
    @DisplayName("subscribes to every new type")
    void subscribes() {
        assertThat(indexer.handles()).contains(ProfileEvents.ProfileUpdated.TYPE, IdentityEvents.UserStateChanged.TYPE,
                PostDeleted.TYPE, PostEvents.PostUpdated.TYPE, PostEvents.PostAudienceChanged.TYPE,
                ModerationEvents.EnforcementApplied.TYPE, ModerationEvents.EnforcementReversed.TYPE);
    }

    @Test
    @DisplayName("ProfileUpdated touching the bio re-indexes the person from current state")
    void profileBioReindexes() {
        when(profiles.indexable(USER)).thenReturn(Optional.empty());
        deliver(ProfileEvents.ProfileUpdated.of(USER, List.of("pronouns", "bio"), NOW));
        verify(profiles).indexable(USER);
        verify(documents).remove(USER_TYPE, USER);
    }

    @Test
    @DisplayName("ProfileUpdated touching only unindexed fields does no work")
    void profileUnindexedFieldSkips() {
        deliver(ProfileEvents.ProfileUpdated.of(USER, List.of("pronouns", "website", "avatar"), NOW));
        verifyNoInteractions(profiles, documents);
    }

    @Test
    @DisplayName("UserStateChanged re-evaluates the person document (suspension removes it)")
    void stateChangeReindexesPerson() {
        when(profiles.indexable(USER)).thenReturn(Optional.empty());
        deliver(new IdentityEvents.UserStateChanged(UUID.randomUUID(), USER,
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AccountState.SUSPENDED, NOW));
        verify(profiles).indexable(USER);
        verify(documents).remove(USER_TYPE, USER);
        // Only the person document: posts stay indexed and are gated on the author's state at read time.
        verify(documents, never()).removeAllOwnedBy(any());
    }

    @Test
    @DisplayName("PostDeleted removes the post document")
    void postDeletedRemoves() {
        deliver(postDeleted());
        verify(documents).remove(POST_TYPE, POST);
        verifyNoInteractions(posts);
    }

    @Test
    @DisplayName("a published text edit re-reads the post; a location-only or unpublished edit does not")
    void postUpdated() {
        when(posts.searchSnapshot(POST)).thenReturn(Optional.empty());
        deliver(new PostEvents.PostUpdated(UUID.randomUUID(), POST, USER, false, true, true, true, NOW, NOW));
        deliver(new PostEvents.PostUpdated(UUID.randomUUID(), POST, USER, true, false, false, false, NOW, NOW));
        verifyNoInteractions(posts);

        deliver(new PostEvents.PostUpdated(UUID.randomUUID(), POST, USER, true, false, false, true, NOW, NOW));
        verify(posts).searchSnapshot(POST);
        verify(documents).remove(POST_TYPE, POST);
    }

    @Test
    @DisplayName("PostAudienceChanged to PRIVATE removes the document through indexPost's rule")
    void audienceNarrowedToPrivateRemoves() {
        when(posts.searchSnapshot(POST)).thenReturn(Optional.of(snapshot("PRIVATE")));
        deliver(new PostEvents.PostAudienceChanged(UUID.randomUUID(), POST, USER, Audience.PUBLIC,
                Audience.PRIVATE, NOW));
        verify(documents).remove(POST_TYPE, POST);
        verify(documents, never()).save(any());
    }

    @Test
    @DisplayName("page operators and event discussions cannot be indexed as ordinary account posts")
    void constrainedAuthorOrContainerRemovesOldDocument() {
        when(posts.searchSnapshot(POST)).thenReturn(Optional.of(new PostAccess.PostSearchSnapshot(
                POST, USER, "fixture event discussion", "PUBLIC", null, "en", List.of(), 0, NOW,
                null, UUID.randomUUID(), null, true)));
        indexer.indexPost(POST, null);
        when(posts.searchSnapshot(POST)).thenReturn(Optional.of(new PostAccess.PostSearchSnapshot(
                POST, USER, "fixture page", "PUBLIC", null, "en", List.of(), 0, NOW,
                null, null, UUID.randomUUID(), true)));
        indexer.indexPost(POST, null);

        verify(documents, Mockito.times(2)).remove(POST_TYPE, POST);
        verify(documents, never()).save(any());
    }

    @Test
    @DisplayName("a friends-only post remains indexed without populating public hashtag autocomplete")
    void nonPublicPostDoesNotPublishHashtagDocument() {
        when(posts.searchSnapshot(POST)).thenReturn(Optional.of(new PostAccess.PostSearchSnapshot(
                POST, USER, "fixture friends note", "FRIENDS", null, "en", List.of("fixture-private-tag"),
                0, NOW, null)));
        indexer.indexPost(POST, null);

        var stored = org.mockito.ArgumentCaptor.forClass(SearchDocumentEntity.class);
        verify(documents).save(stored.capture());
        assertThat(stored.getValue().getEntityType()).isEqualTo(SearchDocumentEntity.EntityType.POST);
        verify(documents, never()).find("HASHTAG", SearchIndexer.hashtagId("fixture-private-tag"));
    }

    @Test
    @DisplayName("EnforcementApplied removes a post only for a CONTENT_REMOVAL")
    void enforcementRemoval() {
        deliver(enforcement("CONTENT_LABEL_SENSITIVE", "POST"));
        deliver(enforcement("CONTENT_REMOVAL", "COMMENT"));
        verifyNoInteractions(documents);

        deliver(enforcement("CONTENT_REMOVAL", "POST"));
        verify(documents).remove(POST_TYPE, POST);
    }

    @Test
    @DisplayName("EnforcementReversed re-reads and re-indexes the post")
    void enforcementReversalReindexes() {
        when(posts.searchSnapshot(POST)).thenReturn(Optional.empty());
        deliver(new ModerationEvents.EnforcementReversed(UUID.randomUUID(), USER, UUID.randomUUID(),
                "CONTENT_REMOVAL", true, "POST", POST, NOW));
        verify(posts).searchSnapshot(POST);
    }

    @Test
    @DisplayName("malformed payloads are skipped, not thrown")
    void malformedSkipped() {
        JsonNode empty = json.createObjectNode().put("postId", "not-a-uuid");
        for (String type : List.of(ProfileEvents.ProfileUpdated.TYPE, IdentityEvents.UserStateChanged.TYPE,
                PostDeleted.TYPE, PostEvents.PostUpdated.TYPE, PostEvents.PostAudienceChanged.TYPE,
                ModerationEvents.EnforcementApplied.TYPE, ModerationEvents.EnforcementReversed.TYPE)) {
            indexer.handle(new OutboxEvent(UUID.randomUUID(), "x", USER, type, 1, empty.toString(), null, "test",
                    NOW), empty);
        }
        verifyNoInteractions(documents, posts, profiles);
    }

    private static PostDeleted postDeleted() {
        return new PostDeleted(UUID.randomUUID(), POST, USER, USER, true, NOW);
    }

    private ModerationEvents.EnforcementApplied enforcement(String action, String targetType) {
        return new ModerationEvents.EnforcementApplied(UUID.randomUUID(), USER, UUID.randomUUID(),
                UUID.randomUUID(), action, "rule.v1", null, true, false, targetType, POST, NOW);
    }

    private static PostAccess.PostSearchSnapshot snapshot(String audience) {
        return new PostAccess.PostSearchSnapshot(POST, USER, "text", audience, null, "en", List.of(), 0, NOW,
                null);
    }
}
