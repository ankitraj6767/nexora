package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.domain.UserRoleEntity;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostFeedHydration;
import com.nexora.posts.infrastructure.BookmarkRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/** Disposable ledger and account lock; content eligibility is delegated to the existing visibility gate. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class BookmarkPreserveDbTest {
    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00.123456789Z");
    private static final Instant STORED_NOW = Instant.parse("2026-12-01T10:00:00.123456Z");

    @Test
    void simultaneousIntentionalNamedSaveAndOrdinarySavePreserveExactExistingReceipt() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var wrote = new CountDownLatch(1);
            var started = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var first = pool.submit(() -> f.tx.execute(status -> {
                var receipt = f.bookmarks.save(f.actor, f.post, "Fixture collection", false);
                wrote.countDown();
                try {
                    if (!release.await(20, TimeUnit.SECONDS)) {
                        throw new IllegalStateException("fixture timeout");
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(e);
                }
                return receipt;
            }));
            try {
                assertThat(wrote.await(20, TimeUnit.SECONDS)).isTrue();
                var second = pool.submit(() -> {
                    started.countDown();
                    return f.save(null, true);
                });
                assertThat(started.await(20, TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> second.get(200, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(first.get(30, TimeUnit.SECONDS)).isEqualTo(
                        new BookmarkService.Saved(f.post, "Fixture collection", STORED_NOW, true));
                assertThat(second.get(30, TimeUnit.SECONDS)).isEqualTo(
                        new BookmarkService.Saved(f.post, "Fixture collection", STORED_NOW, false));
                assertThat(f.row().getCollection()).isEqualTo("Fixture collection");
                assertThat(f.rows()).isOne();
                assertThat(f.row().getCreatedAt()).isEqualTo(STORED_NOW);
                assertThat(f.rename("Fixture collection", "Renamed fixture")).isOne();
                assertThat(f.save(null, true).collection()).isEqualTo("Renamed fixture");
                // Old clients still make an intentional move to the default collection.
                assertThat(f.save(null, false)).isEqualTo(new BookmarkService.Saved(f.post, null, STORED_NOW, false));
                assertThat(f.row().getCollection()).isNull();
                assertThat(f.save("Fixture collection", false).collection()).isEqualTo("Fixture collection");
                assertThatThrownBy(() -> f.save("Unexpected collection", true)).isInstanceOfSatisfying(
                        NexoraException.class, error -> assertThat(error.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
                assertThat(f.row().getCollection()).isEqualTo("Fixture collection");
            } finally {
                release.countDown();
            }
        }
    }

    @Test
    void defaultCreateIsIdempotentAndHiddenPostCannotBeSavedButCanBeRemoved() {
        try (var f = new Fixture()) {
            assertThat(f.save(null, true)).isEqualTo(new BookmarkService.Saved(f.post, null, STORED_NOW, true));
            assertThat(f.save(null, true)).isEqualTo(new BookmarkService.Saved(f.post, null, STORED_NOW, false));
            assertThat(f.rows()).isOne();
            when(f.posts.findLive(f.post)).thenReturn(Optional.empty());
            assertThatThrownBy(() -> f.save(null, true)).isInstanceOfSatisfying(NexoraException.class,
                    error -> assertThat(error.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
            assertThat(f.rows()).isOne();
            f.remove();
            f.remove();
            assertThat(f.rows()).isZero();
        }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final UUID post = UUID.randomUUID();
        final NexoraPrincipal actor = new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
        final JdbcTemplate jdbc;
        final TransactionTemplate tx;
        final EntityManagerFactory emf;
        final BookmarkRepository repo;
        final PostRepository posts = mock(PostRepository.class);
        final BookmarkService bookmarks;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(BookmarkEntity.class)
                    .addAnnotatedClass(UserEntity.class).addAnnotatedClass(UserRoleEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            repo = factory.getRepository(BookmarkRepository.class);
            var users = factory.getRepository(UserRepository.class);
            var accounts = mock(AccountDirectory.class);
            when(accounts.lockStateForSecurityChange(any(UUID.class))).thenAnswer(call ->
                    users.lockStateForSecurityChange(call.getArgument(0)).map(NexoraPrincipal.AccountState::valueOf));
            when(posts.findLive(post)).thenReturn(Optional.of(mock(PostEntity.class)));
            bookmarks = new BookmarkService(repo, accounts, posts, mock(PostVisibility.class),
                    mock(PostFeedHydration.class), mock(SignedCursor.class), PropertiesFixture.defaults(),
                    Clock.fixed(NOW, ZoneOffset.UTC));
            String handle = "bookmark" + owner.toString().replace("-", "").substring(0, 12);
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                    VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW')
                    """, owner, handle, handle, "Fixture");
            // Real FK target: the fixture owns this synthetic post, independent of external accounts.
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,kind,body,audience,state)
                    VALUES (?,?,'TEXT','Synthetic bookmark fixture','PUBLIC','PUBLISHED')
                    """, post, owner);
        }

        BookmarkService.Saved save(String collection, boolean preserve) {
            return tx.execute(status -> bookmarks.save(actor, post, collection, preserve));
        }

        int rename(String from, String to) {
            return tx.execute(status -> bookmarks.renameCollection(actor, from, to));
        }

        void remove() { tx.executeWithoutResult(status -> bookmarks.remove(actor, post)); }

        BookmarkEntity row() {
            return tx.execute(status -> repo.find(owner, post).orElseThrow());
        }

        int rows() {
            return jdbc.queryForObject("SELECT count(*) FROM posts_bookmark WHERE user_id=?",
                    Integer.class, owner);
        }

        @Override
        public void close() {
            jdbc.update("DELETE FROM posts_bookmark WHERE user_id=?", owner);
            jdbc.update("DELETE FROM posts_post WHERE id=? AND author_id=?", post, owner);
            jdbc.update("DELETE FROM identity_user WHERE id=?", owner);
            emf.close();
        }
    }
}
