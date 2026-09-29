package com.nexora.translation.web;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.translation.domain.TranslationService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/**
 * "See translation" for a post or a comment ({@code POST /api/v1/translations}).
 *
 * <p>The two read permissions, because translating is reading: the caller asks for words they could already open, in
 * another language, and the service refuses anything their read gate would. {@code 501} when no provider is configured
 * ({@code capabilities.translation = false} on {@code /meta/config}); see {@link TranslationService}.
 *
 * <p>A POST rather than a GET only because the request names a target and options; nothing is created. Rate limited
 * per account ({@code translation}).
 */
@RestController
@RequestMapping("/api/v1/translations")
public class TranslationController {

    private final TranslationService translations;

    public TranslationController(TranslationService translations) {
        this.translations = translations;
    }

    @PostMapping
    @RequiresPermission({Permission.POSTS_POST_READ, Permission.COMMENTS_COMMENT_READ})
    public TranslationService.Translation translate(@Valid @RequestBody TranslateRequest request) {
        return translations.translate(CurrentPrincipal.require(), request.targetType(), request.targetId(),
                request.targetLanguage());
    }

    /**
     * @param targetType     {@code POST} or {@code COMMENT}
     * @param targetId       the post or comment id
     * @param targetLanguage optional ISO-639-1 code; defaults to the caller's first content language, else their app
     *                       language
     */
    public record TranslateRequest(@NotNull TranslationService.TargetType targetType,
                                   @NotNull UUID targetId,
                                   @Size(max = 35) String targetLanguage) {
    }
}
