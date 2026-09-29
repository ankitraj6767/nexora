package com.nexora.analytics.infrastructure;

import com.nexora.platform.security.NexoraPrincipal.AccountState;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("account-state snapshot: accounts_by_state encoding")
class AccountStateSnapshotStoreTest {

    @Test
    @DisplayName("every state is written, zeros included, and reads back unchanged")
    void roundTrip() {
        String json = AccountStateSnapshotStore.byStateJson(Map.of(AccountState.ACTIVE, 90L, AccountState.BANNED, 3L));
        for (AccountState state : AccountState.values()) {
            assertThat(json).contains("\"" + state.name() + "\":");
        }
        Map<AccountState, Long> back = AccountStateSnapshotStore.parseByState(json);
        assertThat(back).hasSize(AccountState.values().length)
                .containsEntry(AccountState.ACTIVE, 90L)
                .containsEntry(AccountState.BANNED, 3L)
                .containsEntry(AccountState.SUSPENDED, 0L);
    }

    @Test
    @DisplayName("PostgreSQL's jsonb text form, an unknown state and a missing one all read safely")
    void tolerant() {
        Map<AccountState, Long> back = AccountStateSnapshotStore.parseByState(
                "{\"ACTIVE\": 12, \"RETIRED\": 4, \"DELETED\": 1}");
        assertThat(back).containsEntry(AccountState.ACTIVE, 12L)
                .containsEntry(AccountState.DELETED, 1L)
                .containsEntry(AccountState.BANNED, 0L)
                .hasSize(AccountState.values().length);
        assertThat(AccountStateSnapshotStore.parseByState(null)).containsEntry(AccountState.ACTIVE, 0L);
    }
}
