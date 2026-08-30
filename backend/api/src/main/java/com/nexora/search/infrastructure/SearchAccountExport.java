package com.nexora.search.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the account's search history.
 *
 * <h2>One table out of two, and the other one is the interesting story</h2>
 * {@code search_recent_query} holds what this person typed into search. It is exactly the kind of record people are
 * surprised to learn exists and expect to find in an export, so it is here.
 *
 * <p>{@code search_query_log} is not, and cannot be. It records {@code sha256(query)}, a length, a latency and a
 * result count, with <b>no user column at all</b> — so there is no way to find this person's rows in it even if we
 * decided to. That is the design working rather than a gap: the log exists so that the analytics which make search
 * better cannot be turned back into a record of what somebody searched for. It is stated as an omission anyway,
 * because "we hold aggregate search telemetry and it is not attributable to you" is a claim worth making explicitly
 * rather than leaving somebody to wonder.
 *
 * <h2>{@code search_document} is deliberately not exported</h2>
 * It is a denormalised copy of the handle, display name and post bodies that the {@code identity}, {@code profiles}
 * and {@code posts} participants already export in their original form. Shipping it would duplicate every post in
 * the archive under a different filename and add nothing.
 *
 * <p>This participant exists partly so {@code AccountExportCoverage} stops reporting {@code search} as a module that
 * erases and discloses nothing. That report was right to flag it: the erasure participant removes a search history
 * that no export ever handed over.
 */
@Component
public class SearchAccountExport implements AccountExport {

    private static final List<String> RECENT_QUERY_COLUMNS = List.of("query", "searched_at");

    private final TableExporter exporter;

    public SearchAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "search";
    }

    @Override
    public int order() {
        return ORDER_HISTORY;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of("search_recent_query", RECENT_QUERY_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset recent = sink.dataset("search_your_searches",
                "Your searches",
                "What you typed into search, and when. This is the list the app offers you as recent "
                        + "searches.");
        exporter.exportBy("search_recent_query", RECENT_QUERY_COLUMNS, "user_id", userId, "searched_at",
                recent::row);

        sink.omit("Aggregate search telemetry",
                "We keep a hashed record of search terms with no account attached, to measure whether "
                        + "search is working. There is no user column in it, so your rows cannot be "
                        + "identified — by you or by us.");
        sink.omit("The search index built from your profile and posts",
                "It is a copy of the handle, name and post text already in this archive, rearranged so "
                        + "search can match it. Including it would duplicate every post under a second "
                        + "filename.");
    }
}
