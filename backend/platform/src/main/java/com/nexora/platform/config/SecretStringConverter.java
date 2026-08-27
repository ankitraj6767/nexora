package com.nexora.platform.config;

import org.springframework.boot.context.properties.ConfigurationPropertiesBinding;
import org.springframework.core.convert.converter.Converter;
import org.springframework.lang.NonNull;
import org.springframework.stereotype.Component;

/**
 * Lets {@link NexoraProperties} declare secrets as {@link SecretString} instead of {@code String}.
 *
 * <p>The point is that the type is chosen at the boundary. Once a value is bound as a
 * {@code SecretString}, no amount of downstream carelessness — logging the properties record,
 * interpolating it into an exception, exposing it through an actuator endpoint — will print it.
 */
@Component
@ConfigurationPropertiesBinding
public class SecretStringConverter implements Converter<String, SecretString> {

    @Override
    public SecretString convert(@NonNull String source) {
        return source.isEmpty() ? SecretString.empty() : SecretString.of(source);
    }
}
