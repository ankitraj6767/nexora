package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityModerationRecorder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

/** Adapts {@link CommunityModerationRecorder} onto {@link CommunityModerationLog}. */
@Component
public class CommunityModerationRecorderImpl implements CommunityModerationRecorder {

    private final CommunityModerationLog moderationLog;

    public CommunityModerationRecorderImpl(CommunityModerationLog moderationLog) {
        this.moderationLog = moderationLog;
    }

    @Override
    @Transactional
    public void recordPostAction(UUID communityId, UUID actorId, PostAction action, UUID postId, String reason) {
        ModerationLogEntity.Action logged = switch (action) {
            case POST_PINNED -> ModerationLogEntity.Action.POST_PINNED;
            case POST_UNPINNED -> ModerationLogEntity.Action.POST_UNPINNED;
            case POST_REMOVED -> ModerationLogEntity.Action.POST_REMOVED;
        };
        // CommunityModerationLog.record truncates to the column; the text is for co-moderators only.
        moderationLog.record(communityId, actorId, logged, ModerationLogEntity.TargetType.POST, postId, reason);
    }
}
