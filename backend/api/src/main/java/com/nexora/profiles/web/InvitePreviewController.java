package com.nexora.profiles.web;

import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.profiles.domain.InvitePreviewService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

/** The landing card for an invite link. The owner's routes for links are {@code socialgraph}'s InviteController. */
@RestController
public class InvitePreviewController {

    private final InvitePreviewService previews;
    private final RateLimiter rateLimiter;

    public InvitePreviewController(InvitePreviewService previews, RateLimiter rateLimiter) {
        this.previews = previews;
        this.rateLimiter = rateLimiter;
    }

    @GetMapping("/api/v1/invites/{token}")
    @PermitAnonymous(reason = "The person opening an invite link has no account yet. Returns only what a signed-out "
            + "reader could already see of the inviter (display name; handle and avatar only when the profile is "
            + "public), a uniform 404 for any link that is not live or an inviter who is not active, and is rate "
            + "limited per IP.")
    public InvitePreviewService.InvitePreview preview(@PathVariable String token, HttpServletRequest request) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.INVITE_LOOKUP_PER_IP, RateLimiter.ipKey(request.getRemoteAddr()));
        return previews.preview(token);
    }
}
