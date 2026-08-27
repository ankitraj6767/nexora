package com.nexora;

import com.nexora.platform.PlatformConfiguration;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Import;

/**
 * The WebSocket gateway. Serves {@code /ws} and nothing else.
 *
 * <p>Separated from the API because a restart here is <b>user-visible</b>: every connected client
 * reconnects. Tens of thousands of mostly-idle long-lived sockets have a memory profile and a
 * deployment risk that share nothing with a request-serving pod, so an API deploy must not drop them
 * ({@code adr/0009}).
 *
 * <h2>Shutdown behaviour</h2>
 * On {@code SIGTERM} this process stops accepting new connections, sends
 * {@code {"t":"ERROR","code":"SERVER_RESTARTING"}} and closes with code {@code 1012}. Clients then
 * reconnect with jittered backoff to a healthy pod. Without the explicit close frame every client
 * would discover the loss by timeout at roughly the same moment and reconnect in a thundering herd.
 *
 * <p>Writes arriving over a frame go through the same {@code messaging} module services the REST
 * endpoints use. There is exactly one write path, which is the point of sharing the codebase rather
 * than extracting a service.
 */
@SpringBootApplication
@Import(PlatformConfiguration.class)
public class NexoraRealtimeApplication {

    public static void main(String[] args) {
        System.setProperty("user.timezone", "UTC");
        SpringApplication.run(NexoraRealtimeApplication.class, args);
    }
}
