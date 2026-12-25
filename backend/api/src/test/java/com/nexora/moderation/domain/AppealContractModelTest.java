package com.nexora.moderation.domain;

import io.swagger.v3.core.converter.ModelConverters;
import io.swagger.v3.core.util.Json31;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;

/** The additive reviewer projection must match the shared generated OpenAPI model. */
@DisplayName("appeal OpenAPI contract")
class AppealContractModelTest {

    @Test
    @DisplayName("the committed queue and original-decision schemas match the actual Swagger 3.1 model resolver")
    void queueSchemaMatchesCommittedContract() throws Exception {
        Path directory = Path.of("").toAbsolutePath();
        while (directory != null && !Files.isRegularFile(directory.resolve("packages/contracts/openapi.json"))) {
            directory = directory.getParent();
        }
        assertThat(directory).as("repository root containing the committed contract").isNotNull();

        var mapper = Json31.mapper();
        var committed = mapper.readTree(directory.resolve("packages/contracts/openapi.json").toFile())
                .path("components").path("schemas");
        var resolver = new ModelConverters(true);
        var generated = mapper.readTree(Json31.pretty(resolver.readAll(AppealService.Queued.class)));
        assertThat(generated.size()).isEqualTo(2);
        for (String name : java.util.List.of("Queued", "OriginalDecisionContext")) {
            assertThat(generated.path(name)).as("schema %s", name).isEqualTo(committed.path(name));
        }
    }
}
