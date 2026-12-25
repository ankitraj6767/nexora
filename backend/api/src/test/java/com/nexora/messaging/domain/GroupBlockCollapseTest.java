package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.MessageAttachmentStore;
import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.MessageRequestRepository;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.messaging.infrastructure.ReceiptStore;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Instant;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** PRIVACY_MODEL.md §4.1, group row: the blocker sees the blocked account's messages collapsed; nobody else does. */
@DisplayName("messaging: group messages from an account the viewer blocked are flagged for collapse")
class GroupBlockCollapseTest {

    private static final UUID VIEWER = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID BLOCKED = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final UUID OTHER = UUID.fromString("01998f42-0000-7000-8000-000000000001");
    private static final UUID CONVERSATION = UUID.fromString("01998f43-0000-7000-8000-000000000001");
    private static final Instant NOW = Instant.parse("2026-09-28T12:00:00Z");

    private final ConversationRepository conversations = Mockito.mock(ConversationRepository.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final ConversationProjector projector = new ConversationProjector(conversations,
            Mockito.mock(ParticipantRepository.class), Mockito.mock(MessageRepository.class),
            Mockito.mock(MessageRequestRepository.class), Mockito.mock(ReceiptStore.class),
            Mockito.mock(AccountDirectory.class), Mockito.mock(MediaAccess.class),
            Mockito.mock(ViewerReactions.class), Mockito.mock(PrivacyDecisionService.class),
            Mockito.mock(MessageAttachmentStore.class), socialGraph,
            Mockito.mock(com.nexora.messaging.infrastructure.HiddenMessageStore.class));

    @Test
    @DisplayName("in a group, only senders the viewer blocked are collapsed")
    void groupCollapsesBlockedSender() {
        when(socialGraph.blockedByAmong(eq(VIEWER), anyCollection())).thenReturn(Set.of(BLOCKED));
        when(conversations.findById(CONVERSATION)).thenReturn(Optional.of(
                ConversationEntity.group(CONVERSATION, "Trip", OTHER, NOW)));

        assertThat(projector.collapsedSenders(VIEWER, CONVERSATION, Set.of(VIEWER, BLOCKED, OTHER)))
                .containsExactly(BLOCKED);
    }

    @Test
    @DisplayName("a direct conversation is never collapsed: it is read-only instead")
    void directIsNotCollapsed() {
        when(socialGraph.blockedByAmong(eq(VIEWER), anyCollection())).thenReturn(Set.of(BLOCKED));
        when(conversations.findById(CONVERSATION)).thenReturn(Optional.of(
                ConversationEntity.direct(CONVERSATION, VIEWER, BLOCKED, VIEWER, NOW)));

        assertThat(projector.collapsedSenders(VIEWER, CONVERSATION, Set.of(VIEWER, BLOCKED))).isEmpty();
    }

    @Test
    @DisplayName("nobody blocked: the conversation is not even loaded; own messages are never asked about")
    void nothingBlockedCostsOneQuery() {
        when(socialGraph.blockedByAmong(eq(VIEWER), anyCollection())).thenReturn(Set.of());

        assertThat(projector.collapsedSenders(VIEWER, CONVERSATION, Set.of(VIEWER, OTHER))).isEmpty();
        verify(conversations, never()).findById(any());
        verify(socialGraph).blockedByAmong(VIEWER, Set.of(OTHER));
    }

    @Test
    @DisplayName("a page of only the viewer's own messages asks nothing")
    void ownPage() {
        assertThat(projector.collapsedSenders(VIEWER, CONVERSATION, Set.of(VIEWER))).isEmpty();
        verify(socialGraph, never()).blockedByAmong(any(), anyCollection());
    }
}
