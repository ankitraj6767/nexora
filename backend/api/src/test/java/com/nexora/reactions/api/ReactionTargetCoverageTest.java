package com.nexora.reactions.api;

import com.nexora.comments.domain.CommentReactableTarget;
import com.nexora.messaging.domain.MessageReactableTarget;
import com.nexora.posts.domain.PostReactableTarget;
import com.nexora.stories.domain.StoryReactableTarget;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Arrays;
import java.util.EnumSet;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@code isImplemented()} must agree with the set of {@link ReactableTarget} beans that actually exist.
 *
 * <h2>Why this needs a test rather than care</h2>
 * The two are unrelated at runtime. {@code ReactionService.resolverFor} throws {@code NOT_IMPLEMENTED} when its
 * resolver map misses, whatever {@code isImplemented()} claims. So the two can disagree in both directions and
 * each direction fails quietly in its own way:
 *
 * <ul>
 *   <li><b>Marked implemented, no bean.</b> The route still answers {@code 501}, but every surface that consults
 *       {@code isImplemented()} to decide whether to render a reaction control now renders one that cannot
 *       work. The button is the bug, and nothing on the server side looks wrong.</li>
 *   <li><b>Bean exists, marked unimplemented.</b> A working, tested, registered feature that no client is told
 *       about. This is the shape {@code TODO.md} keeps recording, and it is the harder one to notice because
 *       every test of the mechanism passes.</li>
 * </ul>
 *
 * <p>The class list below is written out by hand on purpose. Discovering the beans by classpath scan would make
 * this test pass automatically whenever somebody adds one — including when they add
 * {@code ShortVideoReactableTarget}, which is precisely the change this test exists to refuse.
 */
class ReactionTargetCoverageTest {

    /**
     * Every {@link ReactableTarget} implementation in the application, and the type each claims.
     *
     * <p>Instantiated with nulls: {@code targetType()} is a constant on each of these and touches no
     * collaborator, so this needs no Spring context and no mocks.
     */
    private static final Set<ReactableTarget> RESOLVERS = Set.of(
            new PostReactableTarget(null, null),
            new CommentReactableTarget(null, null),
            new MessageReactableTarget(null, null),
            new StoryReactableTarget(null, null));

    @Test
    @DisplayName("every target marked implemented has a resolver")
    void implementedTargetsAllHaveAResolver() {
        Set<ReactionTarget> claimed = EnumSet.noneOf(ReactionTarget.class);
        Arrays.stream(ReactionTarget.values())
                .filter(ReactionTarget::isImplemented)
                .forEach(claimed::add);

        assertThat(resolved()).containsAll(claimed);
    }

    @Test
    @DisplayName("every resolver's target is marked implemented")
    void resolversAllHaveTheirTargetMarkedImplemented() {
        // The other direction. A registered resolver that isImplemented() denies is a finished feature nobody is
        // told about.
        assertThat(resolved()).allSatisfy(target -> assertThat(target.isImplemented())
                .as("%s has a ReactableTarget bean but isImplemented() returns false", target)
                .isTrue());
    }

    @Test
    @DisplayName("SHORT_VIDEO has no resolver, deliberately")
    void shortVideoIsNotReactableDirectly() {
        // The one value that must stay unimplemented, and the only test here that would fail on a change
        // somebody would otherwise make in good faith.
        //
        // A short video is a surface over a companion post: ShortVideoView exposes postId so that comments,
        // reactions, bookmarks and reports all go to the post, and ShortVideoProjector reads both reactionCount
        // and viewerReaction off that post. A reaction stored under SHORT_VIDEO would be counted under a
        // different key in reactions_counter_shard and would be invisible to the projector — so the player would
        // show the reaction succeed and then render the count as zero.
        assertThat(ReactionTarget.SHORT_VIDEO.isImplemented()).isFalse();
        assertThat(resolved()).doesNotContain(ReactionTarget.SHORT_VIDEO);
    }

    @Test
    @DisplayName("no two resolvers claim the same target")
    void resolversAreDistinct() {
        // ReactionService throws at construction on a duplicate, so this is the cheaper place to find out. It
        // also keeps the hand-written list above honest: a copy-paste that duplicated an entry would otherwise
        // make the coverage assertions pass while testing three types instead of four.
        assertThat(RESOLVERS).hasSameSizeAs(resolved());
    }

    private static Set<ReactionTarget> resolved() {
        EnumSet<ReactionTarget> types = EnumSet.noneOf(ReactionTarget.class);
        RESOLVERS.forEach(resolver -> types.add(resolver.targetType()));
        return types;
    }
}
