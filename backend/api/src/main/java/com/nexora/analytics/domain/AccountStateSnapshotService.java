package com.nexora.analytics.domain;

import com.nexora.analytics.api.AccountStateSnapshots;
import com.nexora.analytics.infrastructure.AccountStateSnapshotStore;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;

/** Serves the account-state rollup to other modules. See {@link AccountStateSnapshots}. */
@Service
public class AccountStateSnapshotService implements AccountStateSnapshots {

    private final AccountStateSnapshotStore store;

    public AccountStateSnapshotService(AccountStateSnapshotStore store) {
        this.store = store;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Snapshot> latest() {
        return store.latest();
    }
}
