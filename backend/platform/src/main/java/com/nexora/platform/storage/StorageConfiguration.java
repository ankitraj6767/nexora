package com.nexora.platform.storage;

import com.nexora.platform.config.NexoraProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.DefaultCredentialsProvider;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

import java.net.URI;
import java.time.Clock;

/**
 * Chooses the object-storage implementation.
 *
 * <h2>Credentials</h2>
 * Against real S3 the default provider chain is used, which in production resolves the task role — no
 * access key exists anywhere for anybody to leak. Against MinIO there is no role to assume, so static
 * credentials are read from the environment, and the two cases are kept visibly separate here rather than
 * hidden behind a conditional inside a builder.
 *
 * <h2>Why {@code pathStyleAccess} is configuration</h2>
 * MinIO serves buckets as path segments ({@code localhost:9000/nexora-uploads/key}); S3 prefers virtual
 * host style ({@code nexora-uploads.s3.region.amazonaws.com/key}). Signatures differ between the two, so
 * getting it wrong produces a 403 on upload that looks like a permissions problem and is not.
 */
@Configuration
public class StorageConfiguration {

    private static final Logger log = LoggerFactory.getLogger(StorageConfiguration.class);

    /** Set together in local/CI to point the SDK at MinIO. Absent in production, where a role is used. */
    private static final String ACCESS_KEY_ENV = "NEXORA_S3_ACCESS_KEY";
    private static final String SECRET_KEY_ENV = "NEXORA_S3_SECRET_KEY";

    @Bean
    public ObjectStoragePort objectStoragePort(NexoraProperties properties, Clock clock) {
        NexoraProperties.Storage storage = properties.storage();

        if ("local".equalsIgnoreCase(storage.provider())) {
            return new LocalFilesystemObjectStorage(storage, properties.branding(), clock);
        }

        S3Client client = s3Client(storage);
        S3Presigner presigner = s3Presigner(storage);
        log.info("Object storage: s3 (endpoint={}, region={}, pathStyle={}, uploads={}, media={})",
                storage.endpoint(), storage.region(), storage.pathStyleAccess(),
                storage.uploadsBucket(), storage.mediaBucket());
        return new S3ObjectStorage(client, presigner, storage);
    }

    private static S3Client s3Client(NexoraProperties.Storage storage) {
        var builder = S3Client.builder()
                .region(Region.of(storage.region()))
                .serviceConfiguration(S3Configuration.builder()
                        .pathStyleAccessEnabled(storage.pathStyleAccess())
                        .build())
                .credentialsProvider(credentials());
        applyEndpointOverride(storage, builder::endpointOverride);
        return builder.build();
    }

    private static S3Presigner s3Presigner(NexoraProperties.Storage storage) {
        var builder = S3Presigner.builder()
                .region(Region.of(storage.region()))
                .serviceConfiguration(S3Configuration.builder()
                        .pathStyleAccessEnabled(storage.pathStyleAccess())
                        .build())
                .credentialsProvider(credentials());
        applyEndpointOverride(storage, builder::endpointOverride);
        return builder.build();
    }

    /**
     * Overrides the endpoint only when one is configured and is not the real AWS endpoint.
     *
     * <p>An override pointing at {@code s3.amazonaws.com} defeats the SDK's own regional endpoint
     * resolution and produces signatures for the wrong region, so it is treated as "not configured".
     */
    private static void applyEndpointOverride(NexoraProperties.Storage storage,
                                              java.util.function.Consumer<URI> apply) {
        String endpoint = storage.endpoint();
        if (endpoint != null && !endpoint.isBlank() && !endpoint.contains("amazonaws.com")) {
            apply.accept(URI.create(endpoint));
        }
    }

    private static software.amazon.awssdk.auth.credentials.AwsCredentialsProvider credentials() {
        String accessKey = System.getenv(ACCESS_KEY_ENV);
        String secretKey = System.getenv(SECRET_KEY_ENV);
        if (accessKey != null && !accessKey.isBlank() && secretKey != null && !secretKey.isBlank()) {
            log.info("Object storage credentials: static, from {} / {}", ACCESS_KEY_ENV, SECRET_KEY_ENV);
            return StaticCredentialsProvider.create(AwsBasicCredentials.create(accessKey, secretKey));
        }
        log.info("Object storage credentials: default provider chain (task role in production)");
        return DefaultCredentialsProvider.create();
    }
}
