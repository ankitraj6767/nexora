package com.nexora.posts.domain;

import com.nexora.posts.infrastructure.KeyedTextPostCreateSupport;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.jdbc.core.JdbcTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class KeyedTextPostCreateSupportTest {
    @Test void absentFlagAndMissingOrUncertainSchemaNeverAdvertiseCapability() {
        JdbcTemplate jdbc=mock(JdbcTemplate.class);
        assertThat(new KeyedTextPostCreateSupport(false,jdbc).available()).isFalse();
        verifyNoInteractions(jdbc);
        when(jdbc.queryForObject(anyString(),eq(Boolean.class))).thenReturn(false);
        assertThat(new KeyedTextPostCreateSupport(true,jdbc).available()).isFalse();
        when(jdbc.queryForObject(anyString(),eq(Boolean.class))).thenThrow(new DataAccessResourceFailureException("fixture"));
        assertThat(new KeyedTextPostCreateSupport(true,jdbc).available()).isFalse();
        when(jdbc.queryForObject(anyString(),eq(Boolean.class))).thenReturn(true);
        var capability=new KeyedTextPostCreateSupport(true,jdbc);
        assertThat(capability.available()).isTrue();
        assertThat(capability.available()).isTrue();
        verify(jdbc,times(3)).queryForObject(anyString(),eq(Boolean.class));
    }
    @Test void disabledServiceRefusesBeforeAccountOrPostWork() {
        var accounts=mock(com.nexora.identity.api.AccountDirectory.class);
        var posts=mock(com.nexora.posts.infrastructure.PostRepository.class);
        var postService=mock(PostService.class);
        var receipts=mock(com.nexora.posts.infrastructure.TextPostCreateReceiptStore.class);
        var service=new TextPostCreateOnceService(()->false,accounts,posts,postService,receipts,java.time.Clock.systemUTC());
        org.assertj.core.api.Assertions.assertThatThrownBy(()->service.create(null,null,null))
                .isInstanceOfSatisfying(com.nexora.platform.error.NexoraException.class,
                        error->assertThat(error.code()).isEqualTo(com.nexora.platform.error.ErrorCode.DEPENDENCY_UNAVAILABLE));
        verifyNoInteractions(accounts,posts,postService,receipts);
    }
}
