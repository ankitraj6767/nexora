package com.nexora.platform.storage;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.AwsCredentialsProvider;
import software.amazon.awssdk.auth.credentials.DefaultCredentialsProvider;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;

import java.net.URI;
import java.nio.file.Path;

/**
 * Builds the audit archive's {@link WriteOnceObjectStore} — only when {@code nexora.audit.archive.enabled=true}.
 *
 * <p>Its own {@link S3Client}, never the media one: different endpoint, region and credentials are the point
 * ({@link ArchiveStorageProperties}). With no static keys the default provider chain is used, which in production is
 * the task role; the archive account's bucket policy is what grants that role {@code PutObject}, and nothing else.
 */
@Configuration
@EnableConfigurationProperties(ArchiveStorageProperties.class)
public class ArchiveStorageConfiguration {

    private static final Logger log = LoggerFactory.getLogger(ArchiveStorageConfiguration.class);

    @Bean
    @ConditionalOnProperty(name = "nexora.audit.archive.enabled", havingValue = "true")
    public WriteOnceObjectStore auditArchiveStore(ArchiveStorageProperties archive) {
        if ("local".equalsIgnoreCase(archive.provider())) {
            String directory = archive.localDirectory() == null || archive.localDirectory().isBlank()
                    ? System.getProperty("java.io.tmpdir") + "/nexora-audit-archive"
                    : archive.localDirectory();
            log.warn("Audit archive: LOCAL directory {} — development only, provides no tamper protection",
                    directory);
            return new LocalWriteOnceObjectStore(Path.of(directory));
        }
        var builder = S3Client.builder()
                .region(Region.of(archive.region()))
                .serviceConfiguration(S3Configuration.builder()
                        .pathStyleAccessEnabled(archive.pathStyleAccess())
                        .build())
                .credentialsProvider(credentials(archive));
        String endpoint = archive.endpoint();
        if (endpoint != null && !endpoint.isBlank() && !endpoint.contains("amazonaws.com")) {
            builder.endpointOverride(URI.create(endpoint));
        }
        log.info("Audit archive: s3 (bucket={}, region={}, endpoint={}, credentials={})",
                archive.bucket(), archive.region(), endpoint == null || endpoint.isBlank() ? "aws" : endpoint,
                archive.staticCredentials() ? "static" : "default provider chain");
        return new S3WriteOnceObjectStore(builder.build(), archive.bucket());
    }

    private static AwsCredentialsProvider credentials(ArchiveStorageProperties archive) {
        if (archive.staticCredentials()) {
            return StaticCredentialsProvider.create(AwsBasicCredentials.create(
                    archive.accessKey().reveal(), archive.secretKey().reveal()));
        }
        return DefaultCredentialsProvider.create();
    }
}
