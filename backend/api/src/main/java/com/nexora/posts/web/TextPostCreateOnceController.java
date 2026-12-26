package com.nexora.posts.web;

import com.fasterxml.jackson.annotation.JsonAnySetter;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.posts.api.PostView;
import com.nexora.posts.domain.PostEntity;
import com.nexora.posts.domain.TextPostCreateOnceService;
import com.nexora.privacy.api.Audience;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/** Explicit opt-in: ordinary personal text only, no generic HTTP response replay. */
@RestController
@RequestMapping("/api/v1/posts")
public class TextPostCreateOnceController {
    private final TextPostCreateOnceService service;

    public TextPostCreateOnceController(TextPostCreateOnceService service) {
        this.service = service;
    }

    @PostMapping("/create-once")
    @RequiresPermission(Permission.POSTS_POST_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public PostView createOnce(@Valid @RequestBody CreateTextOnceRequest request,
                               @RequestHeader(name = "Idempotency-Key", required = false) String genericKey) {
        if (genericKey != null) {
            throw NexoraException.validation("clientRequestId", "CONFLICT",
                    "Use only the text creation key for this route.");
        }
        return service.create(CurrentPrincipal.require(), request.clientRequestId(),
                new TextPostCreateOnceService.TextCommand(request.body(), request.audience(), request.replySettings(),
                        request.allowReshare() == null || request.allowReshare(), request.language()));
    }

    public record CreateTextOnceRequest(@NotNull UUID clientRequestId, @NotBlank @Size(max = 5000) String body,
                                        Audience audience, PostEntity.ReplySettings replySettings,
                                        Boolean allowReshare, @Size(max = 10) String language) {
        /** Reject fields for media, schedules, polls, pages or other unsupported contexts instead of dropping them. */
        @JsonAnySetter
        public void unexpectedField(String name, Object ignored) {
            throw new IllegalArgumentException("Unsupported field for personal text creation.");
        }

        @Override public String toString() {
            return "CreateTextOnceRequest[bodyLength=" + (body == null ? 0 : body.length()) + "]";
        }
    }
}
