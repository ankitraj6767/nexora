package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.api.MessageView;
import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.HiddenMessageStore;
import com.nexora.messaging.infrastructure.HiddenMessageStore.MessageKey;
import com.nexora.messaging.infrastructure.MessageAttachmentStore;
import com.nexora.messaging.infrastructure.MessageRepository;
import com.nexora.messaging.infrastructure.MessageRequestRepository;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.messaging.infrastructure.ReceiptStore;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("messaging: conversation projections respect current membership and private request state")
class ConversationProjectionPrivacyTest {

    private static final Instant START = Instant.parse("2026-12-25T10:00:00Z");
    private static final Instant JOINED = START.plusSeconds(20);
    private static final Instant OLD = START.plusSeconds(10);
    private static final Instant NEW = START.plusSeconds(30);
    private static final UUID A = UUID.randomUUID();
    private static final UUID B = UUID.randomUUID();
    private static final UUID C = UUID.randomUUID();
    private static final UUID CONVERSATION_ID = UUID.randomUUID();
    private static final UUID OLD_ID = UUID.randomUUID();
    private static final UUID NEW_ID = UUID.randomUUID();

    private final ConversationRepository conversations = mock(ConversationRepository.class);
    private final ParticipantRepository participants = mock(ParticipantRepository.class);
    private final MessageRepository messages = mock(MessageRepository.class);
    private final MessageRequestRepository requests = mock(MessageRequestRepository.class);
    private final HiddenMessageStore hidden = mock(HiddenMessageStore.class);
    private final MediaAccess media = mock(MediaAccess.class);
    private final PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
    private final ConversationProjector projector = new ConversationProjector(conversations, participants, messages,
            requests, mock(ReceiptStore.class), mock(AccountDirectory.class), media, mock(ViewerReactions.class),
            privacy, mock(MessageAttachmentStore.class), mock(SocialGraph.class), hidden);

    @Test
    void preJoinTailCountAndTimestampAreNotProjectedButOriginalMemberStillSeesIt() {
        ConversationEntity conversation = ConversationEntity.group(CONVERSATION_ID, "Synthetic group", A, START);
        conversation.recordMessage(OLD_ID, OLD);
        MessageEntity old = oldMessage();
        when(messages.findInConversation(CONVERSATION_ID, OLD_ID)).thenReturn(Optional.of(old));
        when(messages.countUnreadAllCapped(CONVERSATION_ID, B, START, ConversationView.UNREAD_CAP + 1))
                .thenReturn(1L);

        ParticipantEntity newMember = ParticipantEntity.member(CONVERSATION_ID, C, JOINED);
        ConversationView newcomer = projector.project(principal(C), conversation, newMember);
        assertThat(newcomer.lastMessage()).isNull();
        assertThat(newcomer.lastMessageAt()).isEqualTo(JOINED);
        assertThat(newcomer.unreadCount()).isZero();

        ConversationView existing = projector.project(principal(B), conversation,
                ParticipantEntity.member(CONVERSATION_ID, B, START));
        assertThat(existing.lastMessage().body()).isEqualTo("pre-join synthetic body");
        assertThat(existing.lastMessageAt()).isEqualTo(OLD);
        assertThat(existing.unreadCount()).isEqualTo(1L);

        newMember.leave(NEW);
        newMember.rejoin(NEW.plusSeconds(1));
        ConversationView reentered = projector.project(principal(C), conversation, newMember);
        assertThat(reentered.lastMessage()).isNull();
        assertThat(reentered.lastMessageAt()).isEqualTo(NEW.plusSeconds(1));
    }

    @Test
    void aHiddenTailIsNotPreviewedForTheHiderButOtherMembersStillSeeIt() {
        ConversationEntity conversation = ConversationEntity.group(CONVERSATION_ID, "Synthetic group", A, START);
        conversation.recordMessage(NEW_ID, NEW);
        MessageEntity fresh = replyMessage();
        when(messages.findInConversation(CONVERSATION_ID, NEW_ID)).thenReturn(Optional.of(fresh));
        MessageKey key = new MessageKey(CONVERSATION_ID, NEW_ID);
        when(hidden.hiddenAmong(C, List.of(key))).thenReturn(Set.of(key));

        ConversationView mine = projector.project(principal(C), conversation,
                ParticipantEntity.member(CONVERSATION_ID, C, JOINED));
        assertThat(mine.lastMessage()).isNull();
        assertThat(mine.lastMessageAt()).isEqualTo(NEW);

        ConversationView other = projector.project(principal(B), conversation,
                ParticipantEntity.member(CONVERSATION_ID, B, START));
        assertThat(other.lastMessage().id()).isEqualTo(NEW_ID);
        assertThat(other.lastMessage().body()).isEqualTo("post-join reply");
        // An inbox preview never authorizes a nested target on its own.
        assertThat(other.lastMessage().replyToMessageId()).isNull();
    }

    @Test
    void aPreJoinReplyTargetCannotLeakThroughHistoryOrMediaAndThePageKeepsVisibleMessages() {
        MessageEntity old = oldMessage();
        MessageEntity reply = replyMessage();
        when(participants.findActive(CONVERSATION_ID, C))
                .thenReturn(Optional.of(ParticipantEntity.member(CONVERSATION_ID, C, JOINED)));
        when(messages.findAllInConversation(CONVERSATION_ID, Set.of(OLD_ID))).thenReturn(List.of(old));
        when(privacy.settingsOf(C)).thenReturn(mock(PrivacySettings.class));

        List<MessageView> view = projector.projectMessages(principal(C), CONVERSATION_ID,
                List.of(old, reply), Set.of());
        assertThat(view).extracting(MessageView::id).containsExactly(NEW_ID);
        assertThat(view.getFirst().replyToMessageId()).isNull();
        assertThat(view.getFirst().replyPreview()).isNull();
        verify(media, never()).renderAll(anyCollection());

        when(participants.findActive(CONVERSATION_ID, B))
                .thenReturn(Optional.of(ParticipantEntity.member(CONVERSATION_ID, B, START)));
        when(privacy.settingsOf(B)).thenReturn(mock(PrivacySettings.class));
        MessageView allowed = projector.projectMessages(principal(B), CONVERSATION_ID, List.of(reply), Set.of())
                .getFirst();
        assertThat(allowed.replyToMessageId()).isEqualTo(OLD_ID);
        assertThat(allowed.replyPreview().body()).isEqualTo("pre-join synthetic body");
        assertThat(allowed.replyPreview().media()).isEmpty();
    }

    @Test
    void exactHiddenPageAndNestedMarkersAreHonoredEvenWithoutCallerHiddenHints() {
        MessageEntity old = oldMessage();
        MessageEntity reply = replyMessage();
        when(participants.findActive(CONVERSATION_ID, C))
                .thenReturn(Optional.of(ParticipantEntity.member(CONVERSATION_ID, C, START)));
        when(messages.findAllInConversation(CONVERSATION_ID, Set.of(OLD_ID))).thenReturn(List.of(old));
        when(privacy.settingsOf(C)).thenReturn(mock(PrivacySettings.class));
        when(hidden.hiddenAmong(C, List.of(new MessageKey(CONVERSATION_ID, NEW_ID),
                new MessageKey(CONVERSATION_ID, OLD_ID))))
                .thenReturn(Set.of(new MessageKey(CONVERSATION_ID, OLD_ID)));

        MessageView view = projector.projectMessages(principal(C), CONVERSATION_ID, List.of(reply), Set.of())
                .getFirst();
        assertThat(view.replyPreview()).isNull();
        assertThat(view.replyToMessageId()).isNull();

        when(hidden.hiddenAmong(C, List.of(new MessageKey(CONVERSATION_ID, NEW_ID),
                new MessageKey(CONVERSATION_ID, OLD_ID))))
                .thenReturn(Set.of(new MessageKey(CONVERSATION_ID, NEW_ID)));
        assertThat(projector.projectMessages(principal(C), CONVERSATION_ID, List.of(reply), Set.of()))
                .isEmpty();
    }

    @Test
    void noActiveMembershipMeansNoPrivateProjection() {
        when(participants.findActive(CONVERSATION_ID, C)).thenReturn(Optional.empty());
        assertThat(projector.projectMessages(principal(C), CONVERSATION_ID, List.of(replyMessage()), Set.of()))
                .isEmpty();
        verify(media, never()).renderAll(anyCollection());
    }

    @Test
    void requesterNeverReceivesTheRequestIdOrStateAndRecipientKeepsAcceptedReceipt() {
        ConversationEntity conversation = ConversationEntity.direct(CONVERSATION_ID, A, B, A, START);
        MessageRequestEntity request = MessageRequestEntity.pending(UUID.randomUUID(), CONVERSATION_ID, A, B, OLD);
        when(requests.findAllForConversations(List.of(CONVERSATION_ID))).thenReturn(List.of(request));
        ParticipantEntity sender = ParticipantEntity.member(CONVERSATION_ID, A, START);
        ParticipantEntity recipient = ParticipantEntity.member(CONVERSATION_ID, B, START);

        assertThat(projector.project(principal(A), conversation, sender).request()).isNull();
        ConversationView.RequestState pending = projector.project(principal(B), conversation, recipient).request();
        assertThat(pending.requestId()).isEqualTo(request.getId());
        assertThat(pending.state()).isEqualTo("PENDING");
        assertThat(pending.incoming()).isTrue();

        request.accept(NEW);
        ConversationView.RequestState accepted = projector.project(principal(B), conversation, recipient).request();
        assertThat(accepted.requestId()).isEqualTo(request.getId());
        assertThat(accepted.state()).isEqualTo("ACCEPTED");
        assertThat(accepted.incoming()).isTrue();
        assertThat(projector.project(principal(A), conversation, sender).request()).isNull();

        MessageRequestEntity decline = MessageRequestEntity.pending(UUID.randomUUID(), CONVERSATION_ID, A, B, OLD);
        decline.decline(NEW);
        when(requests.findAllForConversations(List.of(CONVERSATION_ID))).thenReturn(List.of(decline));
        recipient.leave(NEW);
        assertThat(projector.project(principal(A), conversation, sender).request()).isNull();
    }

    private static MessageEntity oldMessage() {
        return MessageEntity.of(OLD_ID, CONVERSATION_ID, A, MessageEntity.Kind.IMAGE,
                "pre-join synthetic body", null, UUID.randomUUID(), null, null, OLD);
    }

    private static MessageEntity replyMessage() {
        return MessageEntity.of(NEW_ID, CONVERSATION_ID, B, MessageEntity.Kind.TEXT,
                "post-join reply", OLD_ID, null, null, null, NEW);
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
