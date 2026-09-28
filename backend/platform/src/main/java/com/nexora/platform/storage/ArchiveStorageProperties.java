package com.nexora.platform.storage;

import com.nexora.platform.config.SecretString;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * The audit archive's object store: {@code nexora.audit.archive.*}.
 *
 * <p>Deliberately not {@code nexora.storage}. Every value here — bucket, endpoint, region, credentials — is
 * independent of the media storage, so the archive can live in another AWS account (production) or another MinIO
 * bucket with its own keys (local), and a mistake in one configuration cannot point the other at the wrong place.
 *
 * @param enabled              off by default: nothing is sealed and the verifier reports {@code headProtected=false}
 * @param provider             {@code s3} (S3 or MinIO) or {@code local} (a directory, for development only)
 * @param bucket               the archive bucket. Required when enabled with {@code s3}
 * @param endpoint             optional endpoint override (MinIO, or a VPC endpoint); blank uses the AWS endpoint
 * @param region               the bucket's region
 * @param pathStyleAccess      true for MinIO
 * @param accessKey            static credentials, for MinIO only. Blank uses the default provider chain, which in
 *                             production is the task role the archive bucket policy trusts
 * @param secretKey            see {@code accessKey}
 * @param prefix               key prefix inside the bucket
 * @param localDirectory       root for {@code provider=local}
 * @param interval             how often the sealer runs
 * @param initialDelay         delay before the first run after startup
 * @param batchMaxRows         the most rows one seal covers; a backlog is sealed over several runs
 * @param verifyAgainstArchive whether the verifier also reads the archive (needs {@code GetObject}; see
 *                             {@code RUNBOOKS.md} RB-23)
 */
@ConfigurationProperties(prefix = "nexora.audit.archive")
public record ArchiveStorageProperties(
        boolean enabled,
        String provider,
        String bucket,
        String endpoint,
        String region,
        boolean pathStyleAccess,
        SecretString accessKey,
        SecretString secretKey,
        String prefix,
        String localDirectory,
        Duration interval,
        Duration initialDelay,
        Integer batchMaxRows,
        boolean verifyAgainstArchive
) {

    public ArchiveStorageProperties {
        provider = provider == null || provider.isBlank() ? "s3" : provider.strip();
        region = region == null || region.isBlank() ? "ap-south-1" : region.strip();
        prefix = prefix == null || prefix.isBlank() ? "audit-seals/v1" : trimSlashes(prefix.strip());
        interval = interval == null ? Duration.ofHours(1) : interval;
        initialDelay = initialDelay == null ? Duration.ofMinutes(10) : initialDelay;
        batchMaxRows = batchMaxRows == null || batchMaxRows < 1 ? 5_000 : batchMaxRows;
        accessKey = accessKey == null ? SecretString.empty() : accessKey;
        secretKey = secretKey == null ? SecretString.empty() : secretKey;
    }

    public boolean staticCredentials() {
        return !accessKey.isEmpty() && !secretKey.isEmpty();
    }

    private static String trimSlashes(String value) {
        String trimmed = value;
        while (trimmed.startsWith("/")) {
            trimmed = trimmed.substring(1);
        }
        while (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        return trimmed;
    }
}
