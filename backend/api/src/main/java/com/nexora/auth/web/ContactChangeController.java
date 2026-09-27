package com.nexora.auth.web;

import com.nexora.auth.domain.ContactChangeService;
import com.nexora.auth.domain.PhoneService;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/**
 * Changing the email address on your own account.
 *
 * <h2>Two calls, because one would be a single point of takeover</h2>
 * {@code POST /email} starts it and {@code POST /email/{changeId}/confirm} finishes it. A single-call design —
 * step up, supply the new address, done — would mean a stolen session with one factor prompt behind it converts
 * into permanent control of the account. Splitting it means control of the <em>new mailbox</em> must also be
 * proved, and gives the real owner a window in which the alert to their existing address is still actionable.
 *
 * <h2>Step-up on both</h2>
 * Fifteen minutes, matching the role-grant endpoints. On the confirm as well as the request, which looks
 * redundant and is not: the two calls can be minutes apart, and a session that was stepped up to start a change
 * should not be able to finish one it did not start after the user has walked away.
 *
 * <h2>What this endpoint deliberately does not tell you</h2>
 * Whether the address you asked for belongs to somebody else. The response is byte-identical either way and no
 * mail is sent to a taken address. Without that, any signed-in account could test any address for existence, for
 * free, forever — which is the same disclosure the {@code 202} on registration exists to prevent, reachable from
 * a different door.
 *
 * <h2>Phone</h2>
 * {@code GET/POST /phone}, {@code POST /phone/confirm} and {@code POST /phone/remove}. The same two-call shape, but
 * the owner check is done by {@link PhoneService#confirmIdentity}: a step-up when the account has a second factor,
 * the current password when it does not. A step-up-only rule would make the feature unreachable for the many
 * accounts with no second factor to step up with. Removal is a {@code POST} with a body because it carries the
 * password.
 */
@RestController
@RequestMapping("/api/v1/auth/contact")
public class ContactChangeController {

    private final ContactChangeService contactChange;
    private final PhoneService phones;

    public ContactChangeController(ContactChangeService contactChange, PhoneService phones) {
        this.contactChange = contactChange;
        this.phones = phones;
    }

    // ------------------------------------------------------------------ phone

    /** Whether texts are available, the caller's number (masked), and what confirming a change will ask for. */
    @GetMapping("/phone")
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    public PhoneService.Status phoneStatus() {
        return phones.status(CurrentPrincipal.require());
    }

    /** Texts a code to a number to add or to replace the current one with. */
    @PostMapping("/phone")
    @RequiresPermission(value = Permission.USERS_CONTACT_CHANGE_OWN, audited = true)
    public PhoneService.Requested requestPhone(@Valid @RequestBody RequestPhoneRequest request,
                                               HttpServletRequest httpRequest) {
        return phones.requestNumber(CurrentPrincipal.require(), request.phone(), request.currentPassword(),
                ClientContexts.from(httpRequest));
    }

    /** Redeems the texted code. Ends every other session. */
    @PostMapping("/phone/confirm")
    @RequiresPermission(value = Permission.USERS_CONTACT_CHANGE_OWN, audited = true)
    public PhoneService.Completed confirmPhone(@Valid @RequestBody ConfirmPhoneRequest request,
                                              HttpServletRequest httpRequest) {
        return phones.confirmNumber(CurrentPrincipal.require(), request.changeId(), request.phone(),
                request.code(), request.currentPassword(), ClientContexts.from(httpRequest));
    }

    @PostMapping("/phone/remove")
    @RequiresPermission(value = Permission.USERS_CONTACT_CHANGE_OWN, audited = true)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void removePhone(@Valid @RequestBody(required = false) RemovePhoneRequest request) {
        phones.removeNumber(CurrentPrincipal.require(), request == null ? null : request.currentPassword());
    }

    /**
     * @param currentPassword required when the account has no second factor; ignored (a step-up is required
     *                        instead) when it has one. See {@code GET /phone}'s {@code confirmWith}
     */
    public record RequestPhoneRequest(
            @NotBlank @Size(max = 32) String phone,
            @Size(max = 256) String currentPassword
    ) {
        @Override
        public String toString() {
            return "RequestPhoneRequest[withheld]";
        }
    }

    public record ConfirmPhoneRequest(
            UUID changeId,
            @NotBlank @Size(max = 32) String phone,
            @NotNull @Size(min = 4, max = 12) String code,
            @Size(max = 256) String currentPassword
    ) {
        @Override
        public String toString() {
            return "ConfirmPhoneRequest[changeId=%s]".formatted(changeId);
        }
    }

    public record RemovePhoneRequest(@Size(max = 256) String currentPassword) {
        @Override
        public String toString() {
            return "RemovePhoneRequest[withheld]";
        }
    }

    // ------------------------------------------------------------------ email

    /**
     * Starts a change of the primary email address.
     *
     * <p>Always alerts the current address, whatever happens next. Sends a code to the new address only if it is
     * available, and says neither way.
     *
     * @return {@code 200} with a change id and a notice that is the same in both cases
     */
    @PostMapping("/email")
    @RequiresPermission(value = Permission.USERS_CONTACT_CHANGE_OWN, stepUpMinutes = 15, audited = true)
    public ContactChangeService.Requested requestEmailChange(
            @Valid @RequestBody RequestEmailChangeRequest request,
            HttpServletRequest httpRequest) {
        return contactChange.requestEmailChange(
                CurrentPrincipal.require(),
                request.newEmail(),
                ClientContexts.from(httpRequest));
    }

    /**
     * Completes the change with the code sent to the new address.
     *
     * <p>Ends every other session on success, like a password change, and reports how many. If the change was
     * made by somebody who should not have, the owner keeps a session; if it was the owner, an attacker loses
     * one.
     *
     * @param changeId from the request response. Bound to the account, so another account's id is a {@code 404}
     */
    @PostMapping("/email/{changeId}/confirm")
    @RequiresPermission(value = Permission.USERS_CONTACT_CHANGE_OWN, stepUpMinutes = 15, audited = true)
    public ContactChangeService.Completed confirmEmailChange(
            @PathVariable UUID changeId,
            @Valid @RequestBody ConfirmEmailChangeRequest request,
            HttpServletRequest httpRequest) {
        return contactChange.confirmEmailChange(
                CurrentPrincipal.require(),
                changeId,
                request.newEmail(),
                request.code(),
                ClientContexts.from(httpRequest));
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param newEmail the address to move to. {@code @Email} is a shape check only — ownership is proved by the
     *                 code, which is the whole point of the second call
     */
    public record RequestEmailChangeRequest(
            @NotBlank @Email @Size(max = 320) String newEmail
    ) {
    }

    /**
     * @param newEmail repeated rather than read from the change record, so the code is verified against an
     *                 address the caller states. The OTP challenge is keyed on the destination hash, so a
     *                 mismatch simply fails to find a challenge — which is the correct outcome and needs no
     *                 special case
     * @param code     the six digits sent to that address
     */
    public record ConfirmEmailChangeRequest(
            @NotBlank @Email @Size(max = 320) String newEmail,
            @NotNull @Size(min = 4, max = 12) String code
    ) {
    }
}
