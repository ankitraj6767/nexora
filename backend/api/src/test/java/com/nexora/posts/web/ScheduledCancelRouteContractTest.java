package com.nexora.posts.web;

import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ResponseStatus;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

class ScheduledCancelRouteContractTest {

    @Test
    void separateCancellationUsesTheSameAuditedOwnDeletePermission() throws NoSuchMethodException {
        var scheduled = PostController.class.getMethod("cancelScheduled", UUID.class);
        var regular = PostController.class.getMethod("delete", UUID.class);

        assertThat(scheduled.getAnnotation(DeleteMapping.class).value()).containsExactly("/{postId}/schedule");
        assertThat(scheduled.getAnnotation(RequiresPermission.class).value())
                .containsExactly(Permission.POSTS_POST_DELETE_OWN);
        assertThat(scheduled.getAnnotation(RequiresPermission.class).audited()).isTrue();
        assertThat(scheduled.getAnnotation(ResponseStatus.class).value()).isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(regular.getAnnotation(DeleteMapping.class).value()).containsExactly("/{postId}");
    }
}
