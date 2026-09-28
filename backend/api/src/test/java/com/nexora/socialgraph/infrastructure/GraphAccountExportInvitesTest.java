package com.nexora.socialgraph.infrastructure;

import com.nexora.platform.account.AccountExport;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.persistence.TableExporter;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;

/**
 * Invites in the data export: the links a person made, and the sign-ups on either side of one — never a link's secret.
 */
@DisplayName("socialgraph export: invites")
class GraphAccountExportInvitesTest {

    private final TableExporter exporter = Mockito.mock(TableExporter.class);
    private final GraphAccountExport export = new GraphAccountExport(exporter);

    @Test
    @DisplayName("exports the caller's invite links and redemptions either side, as datasets of their own")
    void exportsInvites() {
        UUID user = Uuid7.generate();
        List<String> datasets = new ArrayList<>();
        export.export(user, new AccountExport.Sink() {
            @Override
            public AccountExport.Dataset dataset(String name, String title, String description) {
                datasets.add(name);
                return Mockito.mock(AccountExport.Dataset.class);
            }

            @Override
            public void omit(String what, String why) {
            }
        });

        assertThat(datasets).contains("socialgraph_invites", "socialgraph_invite_redemptions",
                "socialgraph_follower_daily");
        verify(exporter).exportBy(eq("socialgraph_invite"), any(), eq("inviter_id"), eq(user), eq("created_at"),
                any());
        verify(exporter).exportByAny(eq("socialgraph_invite_redemption"), any(),
                eq(List.of("invitee_id", "inviter_id")), eq(user), eq("registered_at"), any());
    }

    @Test
    @DisplayName("never discloses token_hash, and declares every column it reads for the startup check")
    void neverTheSecret() {
        Map<String, List<String>> disclosed = export.disclosedColumns();
        assertThat(disclosed).containsKeys("socialgraph_invite", "socialgraph_invite_redemption",
                "socialgraph_follower_daily");
        assertThat(disclosed.get("socialgraph_invite")).doesNotContain("token_hash");
    }
}
