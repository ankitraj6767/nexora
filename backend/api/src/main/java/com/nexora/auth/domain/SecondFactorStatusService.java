package com.nexora.auth.domain;

import com.nexora.auth.api.SecondFactorStatus;
import com.nexora.auth.infrastructure.TotpRepository;
import com.nexora.auth.infrastructure.WebauthnCredentialRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

/**
 * Implements {@link SecondFactorStatus} from the same two facts {@code LoginService} uses to decide whether sign-in
 * needs a second step — a registered passkey, or a confirmed TOTP secret — so the two can never disagree about
 * whether an account "has MFA".
 */
@Service
public class SecondFactorStatusService implements SecondFactorStatus {

    private final WebauthnCredentialRepository webauthnCredentials;
    private final TotpRepository totp;

    public SecondFactorStatusService(WebauthnCredentialRepository webauthnCredentials, TotpRepository totp) {
        this.webauthnCredentials = webauthnCredentials;
        this.totp = totp;
    }

    @Override
    @Transactional(readOnly = true)
    public boolean hasSecondFactor(UUID userId) {
        return webauthnCredentials.hasCredential(userId) || totp.hasConfirmedTotp(userId);
    }
}
