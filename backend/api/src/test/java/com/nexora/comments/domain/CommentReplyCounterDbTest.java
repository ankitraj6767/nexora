package com.nexora.comments.domain;

import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.*;

import static com.nexora.comments.domain.CommentErasurePostCounterDbTest.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommentReplyCounterDbTest {
    @Test
    void heldApprovalEditReholdHideAndDeleteCountExactlyOnce() {
        try (var f = new Fixture()) {
            UUID post=f.post(1), author=UUID.randomUUID();
            UUID root=f.comment(post,f.postAuthor,null,null,0,"PUBLISHED",false,0);
            var controls=CommentControlEntity.defaults(f.postAuthor);
            controls.update(PrivacyLevel.EVERYONE,PrivacyLevel.NO_ONE,new String[]{"hold-me"});
            when(f.controls.findById(f.postAuthor)).thenReturn(Optional.of(controls));
            UUID reply=f.tx.execute(s -> f.comments.create(principal(author),post,root,"Normal synthetic reply")).id();
            exact(f,post,root,1,2);
            f.tx.execute(s -> f.comments.edit(principal(author),reply,"hold-me synthetic edit"));
            exact(f,post,root,0,1);
            f.tx.execute(s -> f.comments.edit(principal(author),reply,"hold-me synthetic again"));
            exact(f,post,root,0,1);
            f.tx.execute(s -> f.comments.approve(principal(f.postAuthor),reply));
            exact(f,post,root,1,2);
            f.tx.execute(s -> f.comments.approve(principal(f.postAuthor),reply));
            exact(f,post,root,1,2);
            f.tx.executeWithoutResult(s -> f.comments.hide(principal(f.postAuthor),reply));
            exact(f,post,root,0,1);
            f.tx.executeWithoutResult(s -> f.comments.hide(principal(f.postAuthor),reply));
            f.tx.executeWithoutResult(s -> f.comments.delete(principal(author),reply));
            exact(f,post,root,0,1);
            UUID held=f.tx.execute(s -> f.comments.create(principal(author),post,root,"hold-me synthetic new")).id();
            exact(f,post,root,0,1);
            f.tx.execute(s -> f.comments.approve(principal(f.postAuthor),held));
            exact(f,post,root,1,2);
            f.tx.executeWithoutResult(s -> f.comments.delete(principal(author),held));
            exact(f,post,root,0,1);
        }
    }

    @Test
    void erasureOnlySubtractsOwnLivePublishedDirectChildrenAndRollsBack() {
        try (var f = new Fixture()) {
            UUID post=f.post(5), owner=UUID.randomUUID(), foreign=UUID.randomUUID();
            UUID root=f.comment(post,foreign,null,null,0,"PUBLISHED",false,3);
            UUID child=f.comment(post,owner,root,root,1,"PUBLISHED",false,1);
            f.comment(post,owner,root,root,1,"PUBLISHED",false,0);
            f.comment(post,foreign,root,root,1,"PUBLISHED",false,0);
            UUID orphan=f.comment(post,foreign,child,root,2,"PUBLISHED",false,0);
            f.comment(post,owner,root,root,1,"HELD",false,0);
            f.comment(post,owner,root,root,1,"HIDDEN",false,0);
            f.comment(post,owner,root,root,1,"PUBLISHED",true,0);
            exact(f,post,root,3,5);
            f.tx.executeWithoutResult(s -> {
                assertThat(f.eraser.erase(owner).rowsRemoved()).isEqualTo(5);
                s.setRollbackOnly();
            });
            exact(f,post,root,3,5);
            assertThat(f.tx.execute(s -> f.eraser.erase(owner)).rowsRemoved()).isEqualTo(5);
            exact(f,post,root,1,3);
            assertThat(f.jdbc.queryForMap("SELECT parent_comment_id,root_comment_id,depth FROM comments_comment WHERE id=?",orphan))
                    .containsEntry("parent_comment_id",null).containsEntry("root_comment_id",root).containsEntry("depth",2);
            assertThat(f.tx.execute(s -> f.eraser.erase(owner)).rowsRemoved()).isZero();
            exact(f,post,root,1,3);
        }
    }

    @Test
    void sameParentCreationAndErasureMergeEitherLockOrder() throws Exception {
        try (var f=new Fixture(); var pool=Executors.newFixedThreadPool(2)) {
            for (boolean eraseFirst:List.of(true,false)) {
                UUID owner=UUID.randomUUID(), post=f.post(2);
                UUID root=f.comment(post,f.postAuthor,null,null,0,"PUBLISHED",false,1);
                f.comment(post,owner,root,root,1,"PUBLISHED",false,0);
                Runnable erase=()->f.eraser.erase(owner);
                Runnable create=()->f.comments.create(principal(f.postAuthor),post,root,"Concurrent synthetic reply");
                var held=new CountDownLatch(1);var release=new CountDownLatch(1);
                var first=pool.submit(()->f.tx.executeWithoutResult(s->{
                    (eraseFirst?erase:create).run();held.countDown();await(release);
                }));
                try {
                    assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                    var second=pool.submit(()->f.tx.executeWithoutResult(s->(eraseFirst?create:erase).run()));
                    f.awaitAdvisoryWait();
                    release.countDown();first.get(30,TimeUnit.SECONDS);second.get(30,TimeUnit.SECONDS);
                    exact(f,post,root,1,2);
                } finally { release.countDown(); }
            }
        }
    }

    @Test
    void staleManagedParentEditCannotOverwriteAtomicChildDelta() throws Exception {
        try (var f=new Fixture();var pool=Executors.newSingleThreadExecutor()) {
            UUID post=f.post(1),root=f.comment(post,f.postAuthor,null,null,0,"PUBLISHED",false,0);
            var loaded=new CountDownLatch(1);var changed=new CountDownLatch(1);
            var stale=pool.submit(()->f.tx.executeWithoutResult(s->{
                var parent=f.commentRepo.findLive(root).orElseThrow();
                assertThat(parent.getReplyCount()).isZero();
                loaded.countDown();await(changed);
                parent.edit("Synthetic stale parent edit",Instant.parse("2026-12-01T10:00:00Z"));
                f.em.flush();
            }));
            try {
                assertThat(loaded.await(20,TimeUnit.SECONDS)).isTrue();
                f.tx.execute(s->f.comments.create(principal(f.postAuthor),post,root,"Concurrent synthetic reply"));
                exact(f,post,root,1,2);
                changed.countDown();stale.get(30,TimeUnit.SECONDS);
                exact(f,post,root,1,2);
                assertThat(f.jdbc.queryForObject("SELECT body FROM comments_comment WHERE id=?",String.class,root))
                        .isEqualTo("Synthetic stale parent edit");
            } finally { changed.countDown(); }
        }
    }

    private static void exact(Fixture f,UUID post,UUID parent,int replies,int total) {
        assertThat(f.jdbc.queryForObject("SELECT reply_count FROM comments_comment WHERE id=?",Integer.class,parent))
                .as("persisted direct reply aggregate").isEqualTo(replies);
        assertThat(f.jdbc.queryForObject("""
                SELECT count(*) FROM comments_comment WHERE parent_comment_id=? AND post_id=?
                 AND state='PUBLISHED' AND deleted_at IS NULL
                """,Long.class,parent,post)).isEqualTo((long)replies);
        assertThat(f.count(post)).isEqualTo(total);
        assertThat(f.published(post)).isEqualTo((long)total);
    }
}
