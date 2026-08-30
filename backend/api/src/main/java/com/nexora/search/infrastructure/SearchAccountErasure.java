package com.nexora.search.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Removes the account and its content from the search index, and its search history.
 *
 * <h2>The index is the fastest way for an erased account to stay findable</h2>
 * {@code search_document} is a denormalised copy: handle, display name, post bodies. Every one of those is
 * personal data, and the index is what a stranger types into. An erasure that dropped the source rows and left the
 * index would leave the account searchable — the read path would fail to hydrate the results, but the terms would
 * still match and the count would still be returned.
 *
 * <p>Erasing by {@code owner_id} covers both the person's own {@code USER} document and every {@code POST}
 * document they authored, because the indexer records the author as the owner on both.
 *
 * <h2>Search history is erased; the query log is not, and cannot be</h2>
 * {@code search_recent_query} is the account's own history and goes. {@code search_query_log} is deliberately
 * anonymous — it stores {@code sha256(query)}, a length and a latency, with no user column at all — so there is
 * nothing in it to erase and no way to find this person's rows even if we wanted to. That is the design working:
 * it was built so that the analytics that make search better cannot be turned back into a record of what somebody
 * searched for.
 */
@Component
public class SearchAccountErasure implements AccountErasure {

    private final TableEraser eraser;

    public SearchAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
    }

    @Override
    public String participantName() {
        return "search";
    }

    @Override
    public int order() {
        return ORDER_DERIVED;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of("search_document", "search_recent_query");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;
        removed += eraser.eraseBy("search_document", "owner_id", userId);
        removed += eraser.eraseBy("search_recent_query", "user_id", userId);
        return Result.of(removed);
    }
}
