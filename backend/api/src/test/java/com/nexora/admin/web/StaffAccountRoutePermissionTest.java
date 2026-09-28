package com.nexora.admin.web;

import com.nexora.identity.api.RolePermissions;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.AuthorizationInterceptor;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.security.Role;
import com.nexora.platform.web.RequestContext;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.Mockito;
import org.springframework.beans.factory.BeanFactory;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.method.HandlerMethod;

import java.lang.reflect.Method;
import java.time.Clock;
import java.time.Instant;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@code ADMIN_STAFF_CREATE} / {@code ADMIN_STAFF_DISABLE} routes through the real {@link AuthorizationInterceptor}:
 * {@code ADMIN} and {@code SUPER_ADMIN} pass, {@code MODERATOR} (and every other staff role) is refused, per
 * {@code RBAC_MATRIX}.
 */
@DisplayName("staff-account routes: RBAC")
class StaffAccountRoutePermissionTest {

    private final AuthorizationInterceptor interceptor = new AuthorizationInterceptor(
            Mockito.mock(BeanFactory.class), Clock.systemUTC(), new SimpleMeterRegistry());

    @AfterEach
    void clear() {
        CurrentPrincipal.clear();
    }

    private static NexoraPrincipal principal(Set<String> amr, Role... roles) {
        Set<Role> all = new HashSet<>(Arrays.asList(roles));
        all.add(Role.USER);
        return new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), all, RolePermissions.expand(all),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, amr, Instant.now(), null, "en", "IN");
    }

    private static Method route(String name) {
        return Arrays.stream(AdminStaffController.class.getMethods())
                .filter(method -> method.getName().equals(name))
                .findFirst().orElseThrow();
    }

    private boolean call(NexoraPrincipal principal, String routeName) {
        CurrentPrincipal.set(principal);
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/v1/admin/staff/x");
        request.addHeader(RequestContext.HEADER_JUSTIFICATION, "A justification long enough");
        HandlerMethod handler = new HandlerMethod(new AdminStaffController(null, null), route(routeName));
        return interceptor.preHandle(request, new MockHttpServletResponse(), handler);
    }

    @Test
    @DisplayName("each route declares the catalogued permission, audited, step-up where it changes access")
    void declarations() {
        assertThat(route("invite").getAnnotation(RequiresPermission.class).value())
                .containsExactly(Permission.ADMIN_STAFF_CREATE);
        assertThat(route("revokeInvitation").getAnnotation(RequiresPermission.class).value())
                .containsExactly(Permission.ADMIN_STAFF_CREATE);
        assertThat(route("disable").getAnnotation(RequiresPermission.class).value())
                .containsExactly(Permission.ADMIN_STAFF_DISABLE);
        assertThat(route("enable").getAnnotation(RequiresPermission.class).value())
                .containsExactly(Permission.ADMIN_STAFF_DISABLE);
        for (String name : new String[]{"invite", "revokeInvitation", "disable", "enable", "invitations"}) {
            assertThat(route(name).getAnnotation(RequiresPermission.class).audited()).as(name).isTrue();
        }
        for (String name : new String[]{"invite", "disable", "enable"}) {
            assertThat(route(name).getAnnotation(RequiresPermission.class).stepUpMinutes()).as(name).isEqualTo(15);
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"invite", "disable", "enable"})
    @DisplayName("ADMIN and SUPER_ADMIN pass")
    void adminsPass(String routeName) {
        assertThat(call(principal(Set.of("pwd", "otp", "webauthn"), Role.ADMIN), routeName)).isTrue();
        assertThat(call(principal(Set.of("pwd", "otp", "webauthn"), Role.SUPER_ADMIN), routeName)).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"invite", "revokeInvitation", "disable", "enable"})
    @DisplayName("MODERATOR is refused")
    void moderatorRefused(String routeName) {
        assertThatThrownBy(() -> call(principal(Set.of("pwd", "otp"), Role.MODERATOR), routeName))
                .isInstanceOf(NexoraException.class)
                .extracting(e -> ((NexoraException) e).code()).isEqualTo(ErrorCode.FORBIDDEN);
    }

    @Test
    @DisplayName("per the matrix, only ADMIN and SUPER_ADMIN hold staff create/disable")
    void matrix() {
        for (Role role : Role.values()) {
            Set<String> permissions = RolePermissions.forRole(role);
            boolean expected = role == Role.ADMIN || role == Role.SUPER_ADMIN;
            assertThat(permissions.contains(Permission.ADMIN_STAFF_CREATE)).as(role + " create").isEqualTo(expected);
            assertThat(permissions.contains(Permission.ADMIN_STAFF_DISABLE)).as(role + " disable")
                    .isEqualTo(expected);
        }
    }

    @Test
    @DisplayName("the invitee's accept route is open to any signed-in account, and nothing else")
    void acceptRoute() throws NoSuchMethodException {
        Method accept = StaffInvitationController.class.getMethod("accept",
                StaffInvitationController.AcceptRequest.class);
        assertThat(accept.getAnnotation(RequiresPermission.class).value())
                .containsExactly(Permission.USERS_ACCOUNT_READ_OWN);
        assertThat(RolePermissions.forRole(Role.USER)).contains(Permission.USERS_ACCOUNT_READ_OWN);
    }
}
