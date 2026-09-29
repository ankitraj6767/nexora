package com.nexora.identity.infrastructure;

import com.nexora.platform.account.AccountExport;
import com.nexora.platform.persistence.TableExporter;
import com.nexora.profiles.infrastructure.ProfileAccountExport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.verify;

/**
 * The V1073/V1074 fields are the person's own data, so the data export carries them: reading languages and the
 * translation choice on the account record, {@code show_birth_year} on the profile, and the links as their own
 * dataset. TableExporter is mocked; what is pinned is which columns each participant asks for and discloses.
 */
@DisplayName("data export: reading languages, profile links and the birth-year choice are included")
class ReadingAndBirthdayExportTest {

    private static final UUID USER = UUID.randomUUID();

    private static final AccountExport.Sink SINK = new AccountExport.Sink() {
        @Override
        public AccountExport.Dataset dataset(String name, String title, String description) {
            return new AccountExport.Dataset() {
                @Override
                public void row(Map<String, ?> row) {
                }

                @Override
                public long rowCount() {
                    return 0;
                }
            };
        }

        @Override
        public void omit(String what, String why) {
        }
    };

    @Test
    @DisplayName("the account record exports content_languages and translate_automatically")
    @SuppressWarnings("unchecked")
    void identity() {
        TableExporter exporter = Mockito.mock(TableExporter.class);
        IdentityAccountExport export = new IdentityAccountExport(exporter);

        assertThat(export.disclosedColumns().get("identity_user"))
                .contains("content_languages", "translate_automatically", "birth_date", "locale");

        export.export(USER, SINK);
        ArgumentCaptor<List<String>> columns = ArgumentCaptor.forClass(List.class);
        verify(exporter).exportBy(eq("identity_user"), columns.capture(), eq("id"), eq(USER), isNull(), any());
        assertThat(columns.getValue()).contains("content_languages", "translate_automatically");
    }

    @Test
    @DisplayName("the profile exports show_birth_year, and the links in their order")
    @SuppressWarnings("unchecked")
    void profile() {
        TableExporter exporter = Mockito.mock(TableExporter.class);
        ProfileAccountExport export = new ProfileAccountExport(exporter);

        assertThat(export.disclosedColumns().get("profiles_profile")).contains("show_birth_year", "website_url");
        assertThat(export.disclosedColumns().get("profiles_link")).contains("url", "label", "sort_order");

        export.export(USER, SINK);
        ArgumentCaptor<List<String>> profileColumns = ArgumentCaptor.forClass(List.class);
        verify(exporter).exportBy(eq("profiles_profile"), profileColumns.capture(), eq("user_id"), eq(USER),
                isNull(), any());
        assertThat(profileColumns.getValue()).contains("show_birth_year");
        verify(exporter).exportBy(eq("profiles_link"), any(List.class), eq("user_id"), eq(USER), eq("sort_order"),
                any());
        Mockito.verify(exporter, Mockito.never()).exportBy(eq("identity_user"), any(List.class), anyString(),
                any(), any(), any());
    }
}
