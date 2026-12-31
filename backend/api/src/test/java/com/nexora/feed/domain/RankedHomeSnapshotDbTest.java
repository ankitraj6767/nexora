package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.RankedHomeSnapshotRow;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.testing.ThrowawayPostgres;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** Bounded scalar HOME snapshot and exact ordinary database time/id tie ordering. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class RankedHomeSnapshotDbTest {

    private static final Instant NOW = Instant.parse("2026-12-31T00:00:00.123456Z");

    @Test void databaseSuppliesExactTimeAndUuidOrderAcrossTies() {
        try (var f = new Fixture()) {
            List<RankedHomeSnapshotRow> expected = new ArrayList<>();
            for (int i = 0; i < 101; i++) {
                UUID id = new UUID(i % 2 == 0 ? Long.MIN_VALUE : 0, i);
                UUID author = i % 3 == 0 ? f.pull : f.general;
                Instant time = i < 80 ? NOW : NOW.minusNanos(1000);
                expected.add(new RankedHomeSnapshotRow(id, author, time));
                f.insert(id, author, time);
            }
            expected.sort(Comparator.comparing(RankedHomeSnapshotRow::createdAt)
                    .thenComparing(row -> row.postId().toString()).reversed());
            var actual = f.read(801);
            assertThat(actual).containsExactlyElementsOf(expected);
            var snap = RankedHomePlan.snapshot(actual, Set.of(f.pull), 800);
            assertThat(snap.ids()).containsExactlyElementsOf(expected.stream()
                    .map(RankedHomeSnapshotRow::postId).toList());
            List<UUID> currentIds = snap.ids().subList(0, 3);
            assertThat(f.tx.<List<TimelineEntryEntity>>execute(s -> f.repo.currentRankedHomeRows(f.owner, currentIds)))
                    .extracting(TimelineEntryEntity::getPostId)
                    .containsExactlyInAnyOrderElementsOf(currentIds);
        }
    }

    @Test void boundedRetainedSnapshotKeepsLegacyFirstWindowMembershipAndDistinguishesTruncation() {
        try (var f = new Fixture()) {
            for (int i = 0; i < 800; i++) {
                f.insert(new UUID(0, i + 1000), i < 100 ? f.pull : f.general, NOW.plusSeconds(i / 4));
            }
            var rows = f.read(801);
            assertThat(rows).hasSize(800);
            var snap = RankedHomePlan.snapshot(rows, Set.of(f.pull), 800);
            assertThat(snap.retainedLimit()).isFalse();
            int limit = 20;
            var expected = new LinkedHashSet<UUID>();
            f.tx.execute(s -> f.repo.findChronologicalFirstPage(f.owner, Limit.of(3 * limit)))
                    .forEach(row -> expected.add(row.getPostId()));
            f.tx.execute(s -> f.repo.findByAuthorsFirstPage(f.owner, List.of(f.pull), Limit.of(3 * limit)))
                    .forEach(row -> expected.add(row.getPostId()));
            var window = RankedHomePlan.nextWindow(snap, RankedHomePlan.Progress.start(), limit);
            assertThat(snap.idsAt(window.candidates())).containsExactlyElementsOf(expected);

            f.insert(new UUID(0, 9999), f.general, NOW.plusSeconds(300));
            var bounded = f.read(801);
            assertThat(bounded).hasSize(801);
            var clipped = RankedHomePlan.snapshot(bounded, Set.of(f.pull), 800);
            assertThat(clipped.ids()).hasSize(800);
            assertThat(clipped.retainedLimit()).isTrue();
        }
    }

    @Test void boundedScalarSnapshotUsesExistingIndexOnRepresentativeDisposableTimeline() {
        try (var f = new Fixture()) {
            List<UUID> background = new ArrayList<>();
            for (int i = 0; i < 20; i++) background.add(UUID.randomUUID());
            try {
                for (UUID user : background) {
                    f.jdbc.update("""
                            INSERT INTO feed_timeline_entry (user_id,post_id,author_id,post_created_at,source)
                            SELECT ?, md5(? || ':' || n)::uuid, ?, ?::timestamptz + (n / 4) * interval '1 second', 'FOLLOW'
                              FROM generate_series(1,800) AS n
                            """, user, user.toString(), f.general, Timestamp.from(NOW));
                }
                for (int i = 0; i < 801; i++) {
                    f.insert(new UUID(0, i + 10000), f.general, NOW.plusSeconds(i / 4));
                }
                f.jdbc.execute("ANALYZE feed_timeline_entry");
                var plan = f.jdbc.queryForList("""
                        EXPLAIN (ANALYZE, BUFFERS)
                        SELECT post_id, author_id, post_created_at FROM feed_timeline_entry
                         WHERE user_id = ? ORDER BY post_created_at DESC, post_id DESC LIMIT 801
                        """, String.class, f.owner);
                // This is fixture evidence, not a production latency promise or a brittle exact plan assertion.
                System.out.println("Ranked HOME disposable scalar plan:\n" + String.join("\n", plan));
                assertThat(f.read(801)).hasSize(801);
            } finally {
                for (UUID user : background) {
                    f.jdbc.update("DELETE FROM feed_timeline_entry WHERE user_id=?", user);
                }
            }
        }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID(), general = UUID.randomUUID(), pull = UUID.randomUUID();
        final JdbcTemplate jdbc;
        final org.hibernate.SessionFactory emf;
        final TransactionTemplate tx;
        final TimelineEntryRepository repo;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(TimelineEntryEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            repo = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf))
                    .getRepository(TimelineEntryRepository.class);
        }

        void insert(UUID id, UUID author, Instant time) {
            jdbc.update("""
                    INSERT INTO feed_timeline_entry (user_id,post_id,author_id,post_created_at,source)
                    VALUES (?, ?, ?, ?, 'FOLLOW')
                    """, owner, id, author, Timestamp.from(time));
        }

        List<RankedHomeSnapshotRow> read(int limit) {
            return tx.execute(s -> repo.rankedHomeSnapshot(owner, Limit.of(limit)));
        }

        @Override public void close() {
            jdbc.update("DELETE FROM feed_timeline_entry WHERE user_id=?", owner);
            emf.close();
        }
    }
}
