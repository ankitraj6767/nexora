package com.nexora.admin.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.admin.api.AdminAuditTrail;
import com.nexora.admin.api.AdminSessionAccess;
import com.nexora.admin.infrastructure.ApprovalStore;
import com.nexora.admin.infrastructure.StaffAccountStore;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.RolePermissions;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.outbound.MailSender;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Staff invitations, acceptance, disable and re-enable against real SQL (V1056), with identity, auth, mail and audit
 * mocked at their api ports. Runs only with {@code NEXORA_TEST_PG_URL}; see {@link ThrowawayPostgres}.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("staff accounts: invite, accept, disable, enable (PostgreSQL)")
class StaffAccountServiceDbTest {

    private static final Instant NOW = Instant.parse("2026-06-01T09:00:00Z");

    private JdbcTemplate jdbc;
    private TransactionTemplate tx;
    private StaffAccountService service;
    private final AccountAdministration accounts = Mockito.mock(AccountAdministration.class);
    private final AccountDirectory directory = Mockito.mock(AccountDirectory.class);
    private final AdminSessionAccess sessions = Mockito.mock(AdminSessionAccess.class);
    private final AdminAuditTrail adminAudit = Mockito.mock(AdminAuditTrail.class);
    private final AuditRecorder audit = Mockito.mock(AuditRecorder.class);
    private final MailSender mail = Mockito.mock(MailSender.class);

    private final UUID adminId = Uuid7.generate();
    private final UUID otherAdminId = Uuid7.generate();
    private final UUID inviteeId = Uuid7.generate();
    private final String inviteeEmail = "new.moderator@example.com";

    /** Live grants per account, as AccountAdministration would report them. */
    private final Map<UUID, List<AccountAdministration.RoleGrant>> grants = new java.util.HashMap<>();

    @BeforeEach
    void wire() {
        jdbc = ThrowawayPostgres.jdbc();
        jdbc.execute("TRUNCATE admin_staff_invitation, admin_staff_disablement, security_approval");
        tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
        ApprovalService approvals = new ApprovalService(new ApprovalStore(jdbc), accounts,
                Mockito.mock(AdminUserService.class), adminAudit, audit,
                new SignedCursor(PropertiesFixture.defaults(), clock), new ObjectMapper(), clock);
        service = new StaffAccountService(new StaffAccountStore(jdbc), accounts, directory, sessions, adminAudit,
                audit, approvals, mail, PropertiesFixture.defaults(), new ObjectMapper(), clock);

        grants.put(adminId, new ArrayList<>(List.of(grant(Role.ADMIN, null))));
        grants.put(otherAdminId, new ArrayList<>(List.of(grant(Role.ADMIN, null))));
        grants.put(inviteeId, new ArrayList<>(List.of(grant(Role.USER, null))));
        when(accounts.grantsFor(any())).thenAnswer(i -> List.copyOf(grants.getOrDefault(i.getArgument(0), List.of())));
        when(accounts.grantRole(any(), any(), any(), any(), any(), any())).thenAnswer(i -> {
            grants.get(i.<UUID>getArgument(0)).add(grant(i.getArgument(1), i.getArgument(3)));
            return true;
        });
        when(accounts.revokeRole(any(), any(), any())).thenAnswer(i ->
                grants.get(i.<UUID>getArgument(0)).removeIf(g -> g.role() == i.getArgument(1)));
        when(accounts.adminView(any())).thenAnswer(i -> Optional.of(new AccountAdministration.AdminAccount(
                i.getArgument(0), "h", "n", NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "PERSONAL", "IN", "en", false, false, null, NOW)));
        when(directory.primaryEmailAddress(adminId)).thenReturn(Optional.of("admin@example.com"));
        when(directory.primaryEmailAddress(inviteeId)).thenReturn(Optional.of("New.Moderator@Example.com"));
        when(directory.findByVerifiedEmail("New.Moderator@Example.com")).thenReturn(Optional.of(
                new AccountDirectory.Account(inviteeId, "newmod", "New", NexoraPrincipal.AccountState.ACTIVE,
                        NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "IN", "IN", false, false)));
        when(sessions.revokeAllSessions(any(), anyString())).thenReturn(3);
    }

    private static AccountAdministration.RoleGrant grant(Role role, Instant expiresAt) {
        return new AccountAdministration.RoleGrant(Uuid7.generate(), role, null, NOW, expiresAt, "test", true);
    }

    private static NexoraPrincipal principal(UUID id, Set<String> amr, Role... roles) {
        Set<Role> all = new HashSet<>(Set.of(roles));
        all.add(Role.USER);
        return new NexoraPrincipal(id, Uuid7.generate(), all, RolePermissions.expand(all),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, amr, NOW, null, "en", "IN");
    }

    private NexoraPrincipal admin() {
        return principal(adminId, Set.of("pwd", "otp", "webauthn"), Role.ADMIN);
    }

    private <T> T inTx(Supplier<T> work) {
        return tx.execute(status -> work.get());
    }

    /** The token, from the only place it exists: the mail. */
    private String mailedToken() {
        ArgumentCaptor<MailSender.MailMessage> sent = ArgumentCaptor.forClass(MailSender.MailMessage.class);
        verify(mail, Mockito.atLeastOnce()).send(sent.capture());
        String url = sent.getValue().variables().get("acceptUrl");
        return URLDecoder.decode(url.substring(url.indexOf("token=") + 6), StandardCharsets.UTF_8);
    }

    @Test
    @DisplayName("invite → mail with a link, nothing stored in the clear, no credential set")
    void invite() {
        StaffAccountService.InvitationView view = inTx(() -> service.invite(admin(), inviteeEmail, Role.MODERATOR,
                NOW.plus(Duration.ofDays(90)), "Joining the Hindi moderation rota"));

        assertThat(view.status()).isEqualTo("PENDING");
        assertThat(view.emailHint()).isEqualTo("n•••@example.com");
        String token = mailedToken();
        ArgumentCaptor<MailSender.MailMessage> sent = ArgumentCaptor.forClass(MailSender.MailMessage.class);
        verify(mail).send(sent.capture());
        assertThat(sent.getValue().to()).isEqualTo(inviteeEmail);
        assertThat(sent.getValue().template()).isEqualTo("admin.staff-invitation");

        Map<String, Object> row = jdbc.queryForMap("SELECT * FROM admin_staff_invitation");
        assertThat(row.values()).noneMatch(v -> String.valueOf(v).contains("moderator@example.com"));
        assertThat(row.values()).noneMatch(v -> String.valueOf(v).contains(token));
        verify(accounts, never()).grantRole(any(), any(), any(), any(), any(), any());
        verify(audit).record(Mockito.argThat(e -> e.action().equals("admin.staff.invitation.created")));

        assertThatThrownBy(() -> inTx(() -> service.invite(admin(), inviteeEmail, Role.MODERATOR, null,
                "A duplicate invitation for the same role")))
                .isInstanceOf(NexoraException.class)
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.CONFLICT);
    }

    @Test
    @DisplayName("accept needs the verified matching email and the role's factor, then grants")
    void accept() {
        inTx(() -> service.invite(admin(), inviteeEmail, Role.MODERATOR, null, "Joining the moderation rota"));
        String token = mailedToken();

        // Password only: the role's second factor is missing.
        assertThatThrownBy(() -> inTx(() -> service.accept(principal(inviteeId, Set.of("pwd")), token)))
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.MFA_REQUIRED);
        // Somebody else's account with the token: indistinguishable from an unknown token.
        UUID stranger = Uuid7.generate();
        when(directory.primaryEmailAddress(stranger)).thenReturn(Optional.of("stranger@example.com"));
        assertThatThrownBy(() -> inTx(() -> service.accept(principal(stranger, Set.of("pwd", "otp")), token)))
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.NOT_FOUND);

        StaffAccountService.AcceptResult result =
                inTx(() -> service.accept(principal(inviteeId, Set.of("pwd", "otp")), token));
        assertThat(result.outcome()).isEqualTo("GRANTED");
        verify(accounts).grantRole(eq(inviteeId), eq(Role.MODERATOR), eq(adminId), any(), anyString(), eq(NOW));
        verify(adminAudit).recordRoleChange(any(), eq(inviteeId), eq("MODERATOR"), eq(true), anyString());

        assertThatThrownBy(() -> inTx(() -> service.accept(principal(inviteeId, Set.of("pwd", "otp")), token)))
                .as("single use").extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.NOT_FOUND);
    }

    @Test
    @DisplayName("a two-person role opens an approval with the inviter as requester, and needs a passkey")
    void acceptPrivilegedGoesThroughApproval() {
        UUID superId = Uuid7.generate();
        grants.put(superId, new ArrayList<>(List.of(grant(Role.SUPER_ADMIN, NOW.plus(Duration.ofDays(3))))));
        NexoraPrincipal superAdmin = principal(superId, Set.of("pwd", "webauthn"), Role.SUPER_ADMIN);
        inTx(() -> service.invite(superAdmin, inviteeEmail, Role.TRUST_SAFETY_ADMIN, null,
                "New head of trust and safety"));
        String token = mailedToken();

        assertThatThrownBy(() -> inTx(() -> service.accept(principal(inviteeId, Set.of("pwd", "otp")), token)))
                .as("TSA needs a passkey, not just TOTP")
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.MFA_REQUIRED);

        StaffAccountService.AcceptResult result =
                inTx(() -> service.accept(principal(inviteeId, Set.of("pwd", "webauthn")), token));
        assertThat(result.outcome()).isEqualTo("APPROVAL_PENDING");
        verify(accounts, never()).grantRole(any(), eq(Role.TRUST_SAFETY_ADMIN), any(), any(), any(), any());
        Map<String, Object> approval = jdbc.queryForMap("SELECT requester_id, scope FROM security_approval");
        assertThat(approval.get("requester_id")).isEqualTo(superId);
        assertThat(approval.get("scope")).isEqualTo("ROLE_GRANT:TRUST_SAFETY_ADMIN");
    }

    @Test
    @DisplayName("the ceiling: an ADMIN cannot invite an ADMIN or SUPER_ADMIN; a demoted inviter's link dies")
    void ceiling() {
        assertThatThrownBy(() -> inTx(() -> service.invite(admin(), inviteeEmail, Role.ADMIN, null,
                "Another administrator please")))
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.FORBIDDEN);
        assertThatThrownBy(() -> inTx(() -> service.invite(admin(), inviteeEmail, Role.SUPER_ADMIN, null,
                "Break glass for a friend")))
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.UNPROCESSABLE);

        inTx(() -> service.invite(admin(), inviteeEmail, Role.SENIOR_MODERATOR, null, "Senior moderator hire"));
        String token = mailedToken();
        grants.put(adminId, new ArrayList<>(List.of(grant(Role.MODERATOR, null)))); // inviter demoted
        assertThatThrownBy(() -> inTx(() -> service.accept(principal(inviteeId, Set.of("pwd", "otp")), token)))
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.CONFLICT);
    }

    @Test
    @DisplayName("disable removes staff grants and ends sessions; enable restores them, audited both ways")
    void disableAndEnable() {
        UUID moderatorId = Uuid7.generate();
        grants.put(moderatorId, new ArrayList<>(List.of(grant(Role.USER, null), grant(Role.MODERATOR, null),
                grant(Role.ANALYST, NOW.plus(Duration.ofDays(30))))));

        StaffAccountService.DisableResult disabled =
                inTx(() -> service.disable(admin(), moderatorId, "Left the company today"));
        assertThat(disabled.rolesRemoved()).containsExactlyInAnyOrder(Role.MODERATOR, Role.ANALYST);
        assertThat(disabled.sessionsRevoked()).isEqualTo(3);
        assertThat(grants.get(moderatorId)).extracting(AccountAdministration.RoleGrant::role)
                .containsExactly(Role.USER);
        verify(sessions).revokeAllSessions(moderatorId, "STAFF_DISABLED");
        verify(adminAudit).recordSessionRevocation(any(), eq(moderatorId), eq(null), eq(3), anyString());
        verify(audit).record(Mockito.argThat(e -> e.action().equals("admin.staff.disabled")));

        assertThatThrownBy(() -> inTx(() -> service.disable(admin(), moderatorId, "Twice for good measure")))
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.CONFLICT);

        StaffAccountService.EnableResult enabled =
                inTx(() -> service.enable(admin(), moderatorId, "Returned from leave"));
        assertThat(enabled.restored()).containsExactlyInAnyOrder(Role.MODERATOR, Role.ANALYST);
        assertThat(enabled.skipped()).isEmpty();
        verify(audit).record(Mockito.argThat(e -> e.action().equals("admin.staff.enabled")));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_staff_disablement WHERE lifted_at IS NULL",
                Long.class)).isZero();
    }

    @Test
    @DisplayName("an ADMIN cannot disable a peer ADMIN or themselves; re-enabling an ADMIN goes through approval")
    void disableCeiling() {
        assertThatThrownBy(() -> inTx(() -> service.disable(admin(), otherAdminId, "Peer lockout attempt")))
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.FORBIDDEN);
        assertThatThrownBy(() -> inTx(() -> service.disable(admin(), adminId, "Myself")))
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.FORBIDDEN);

        UUID superId = Uuid7.generate();
        NexoraPrincipal superAdmin = principal(superId, Set.of("pwd", "webauthn"), Role.SUPER_ADMIN);
        inTx(() -> service.disable(superAdmin, otherAdminId, "Compromised laptop"));
        StaffAccountService.EnableResult enabled =
                inTx(() -> service.enable(superAdmin, otherAdminId, "Laptop reimaged"));
        assertThat(enabled.restored()).isEmpty();
        assertThat(enabled.pendingApprovals()).hasSize(1);
    }

    @Test
    @DisplayName("a MODERATOR cannot invite, disable or enable, even calling the service directly")
    void moderatorCannot() {
        NexoraPrincipal moderator = principal(Uuid7.generate(), Set.of("pwd", "otp"), Role.MODERATOR);
        assertThatThrownBy(() -> inTx(() -> service.invite(moderator, inviteeEmail, Role.SUPPORT, null,
                "Moderators do not hire")))
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.FORBIDDEN);
        assertThatThrownBy(() -> inTx(() -> service.disable(moderator, otherAdminId, "Moderators do not fire")))
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.FORBIDDEN);
        assertThatThrownBy(() -> inTx(() -> service.enable(moderator, otherAdminId, "Nor re-hire")))
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.FORBIDDEN);
        verify(mail, never()).send(any());
    }
}
