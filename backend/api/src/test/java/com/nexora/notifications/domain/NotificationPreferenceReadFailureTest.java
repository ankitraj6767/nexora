package com.nexora.notifications.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.infrastructure.DeliveryRepository;
import com.nexora.notifications.infrastructure.DeviceTokenRepository;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.platform.outbound.MailSender;
import com.nexora.platform.outbound.PushGateway;
import com.nexora.testing.PropertiesFixture;
import com.nexora.users.domain.NotificationPreferenceService;
import com.nexora.users.infrastructure.NotificationSettingStore;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.ResultSetExtractor;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class NotificationPreferenceReadFailureTest {
    private static final UUID USER = UUID.fromString("10000000-0000-0000-0000-000000000001");
    private static final NotificationCategory CATEGORY = NotificationCategory.FRIEND_REQUEST;
    private static final Instant NOW = Instant.parse("2026-01-12T12:00:00Z");

    @Test
    void unreadablePreferenceDefersDiscretionaryDeliveryAndRechecksAnExistingOptOut() {
        var jdbc = new FixtureJdbc();
        var push = mock(PushGateway.class);
        var mail = mock(MailSender.class);
        var tokens = mock(DeviceTokenRepository.class);
        var accounts = mock(AccountDirectory.class);
        var deliveries = mock(DeliveryRepository.class);
        var notifications = mock(NotificationRepository.class);
        var clock = Clock.fixed(NOW, ZoneOffset.UTC);
        var props = PropertiesFixture.defaults();
        var preferences = new NotificationPreferenceService(new NotificationSettingStore(jdbc, new ObjectMapper()),
                clock, accounts, push, props);
        var worker = new NotificationDeliveryService(deliveries, tokens, notifications, preferences, push,
                mail, props, clock, mock(com.nexora.socialgraph.api.SocialGraph.class), mock(NotificationUnreadCounter.class));
        var note = new NotificationEntity(UUID.randomUUID(), USER, CATEGORY, null, null, null, "{}", NOW);
        when(notifications.findOwned(note.getId(), USER)).thenReturn(Optional.of(note));

        for (var channel : DeliveryEntity.Channel.values()) {
            var delivery = DeliveryEntity.pending(UUID.randomUUID(), note.getId(), USER, channel, NOW);
            when(deliveries.findById(delivery.getId())).thenReturn(Optional.of(delivery));
            jdbc.state = Read.UNAVAILABLE;
            worker.process(delivery.getId());
            assertThat(delivery.getStatus()).isEqualTo("PENDING");
            assertThat(delivery.getErrorCode()).isEqualTo("PREFERENCES_UNAVAILABLE");
            assertThat(delivery.getAttempts()).isOne();
            verifyNoInteractions(mail, push, tokens);

            jdbc.state = Read.OPTED_OUT;
            worker.process(delivery.getId());
            assertThat(delivery.getStatus()).isEqualTo("SUPPRESSED");
            assertThat(delivery.getErrorCode()).isEqualTo("PREFERENCE");
            verifyNoInteractions(mail, push, tokens);
        }
    }

    @Test
    void keepsKnownDefaultsSeparateFromFailedAndMalformedReadsAndPreservesCriticalBehavior() {
        var jdbc = new FixtureJdbc();
        var prefs = new NotificationPreferenceService(new NotificationSettingStore(jdbc, new ObjectMapper()),
                Clock.fixed(NOW, ZoneOffset.UTC), mock(AccountDirectory.class), mock(PushGateway.class),
                PropertiesFixture.defaults());

        jdbc.state = Read.MISSING;
        assertThat(prefs.deliveryProfile(USER, CATEGORY).orElseThrow().push()).isTrue();
        jdbc.state = Read.OPTED_OUT;
        var known = prefs.deliveryProfile(USER, CATEGORY).orElseThrow();
        assertThat(known.push()).isFalse();
        assertThat(known.email()).isFalse();
        assertThat(known.previewMode()).isEqualTo("GENERIC");

        jdbc.state = Read.MALFORMED;
        assertThat(prefs.deliveryProfile(USER, CATEGORY)).isEmpty();
        jdbc.state = Read.UNAVAILABLE;
        assertThat(prefs.deliveryProfile(USER, CATEGORY)).isEmpty();
        assertThat(prefs.allowsInApp(USER, CATEGORY)).isTrue();
        assertThat(prefs.allowsInApp(USER, NotificationCategory.SECURITY_ALERT)).isTrue();
        assertThat(prefs.deliveryProfile(USER, NotificationCategory.SECURITY_ALERT)).isPresent();
        var rejectedStore = mock(NotificationSettingStore.class);
        when(rejectedStore.load(USER)).thenThrow(new IllegalStateException("synthetic preference proxy failure"));
        var critical = new NotificationPreferenceService(rejectedStore, Clock.fixed(NOW, ZoneOffset.UTC),
                mock(AccountDirectory.class), mock(PushGateway.class), PropertiesFixture.defaults());
        assertThat(critical.deliveryProfile(USER, NotificationCategory.SECURITY_ALERT)).isPresent();
    }

    private enum Read { OPTED_OUT, MALFORMED, UNAVAILABLE, MISSING }

    private static final class FixtureJdbc extends JdbcTemplate {
        Read state;

        @Override
        public <T> T execute(ConnectionCallback<T> action) {
            try {
                var connection = mock(Connection.class);
                var statement = mock(PreparedStatement.class);
                when(connection.getAutoCommit()).thenReturn(true);
                when(connection.prepareStatement(anyString())).thenReturn(statement);
                if (state == Read.UNAVAILABLE) {
                    when(statement.executeQuery()).thenThrow(new SQLException("synthetic temporary lookup failure"));
                } else {
                    var fixtureRows = rows();
                    when(statement.executeQuery()).thenReturn(fixtureRows);
                }
                return action.doInConnection(connection);
            } catch (SQLException e) {
                throw new DataAccessResourceFailureException("synthetic temporary lookup failure", e);
            }
        }

        @Override
        public <T> T query(String sql, ResultSetExtractor<T> extract, Object... args) {
            if (state == Read.UNAVAILABLE) {
                throw new DataAccessResourceFailureException("synthetic temporary lookup failure");
            }
            try {
                return extract.extractData(rows());
            } catch (SQLException e) {
                throw new IllegalStateException(e);
            }
        }

        private ResultSet rows() throws SQLException {
            var rows = mock(ResultSet.class);
            when(rows.next()).thenReturn(state != Read.MISSING);
            if (state == Read.OPTED_OUT) {
                when(rows.getString(1)).thenReturn("{\"FRIEND_REQUEST\":[\"IN_APP\"]}");
                when(rows.getString(2)).thenReturn("GENERIC");
            } else if (state == Read.MALFORMED) {
                when(rows.getString(1)).thenReturn("[]");
            }
            return rows;
        }
    }
}
