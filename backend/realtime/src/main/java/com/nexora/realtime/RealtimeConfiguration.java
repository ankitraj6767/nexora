package com.nexora.realtime;

import com.nexora.platform.config.NexoraProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.jspecify.annotations.NonNull;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.server.HandshakeInterceptor;
import org.springframework.web.socket.server.standard.ServletServerContainerFactoryBean;

import java.net.InetSocketAddress;
import java.util.Map;

/**
 * Maps the gateway at {@code /ws} and bounds what a socket may buffer.
 *
 * <h2>No SockJS and no allowed-origins wildcard</h2>
 * SockJS exists for browsers without WebSocket support, which by now means none, and it adds an HTTP fallback
 * transport with its own session semantics — a second protocol to secure for no benefit.
 *
 * <p>Origins are <b>not</b> configured here and are therefore Spring's default: same-origin only, plus
 * whatever {@code setAllowedOrigins} would permit — which is nothing extra, because it is not called. That is
 * the opposite of convenient for local development, where the console runs on port 3200 and this on 8081, so
 * the origins that need to work are listed explicitly from the branding configuration rather than opened with
 * a wildcard. A WebSocket handshake is not subject to the same-origin policy the way {@code fetch} is: a page
 * on any origin can open a socket, and the browser sends cookies with it. The gateway does not authenticate
 * from a cookie — it requires an {@code AUTH} frame carrying a bearer token, which a hostile page cannot read
 * — so origin checking is defence in depth here rather than the primary control. It is configured anyway,
 * because "the primary control is elsewhere" is how the secondary one comes to be missing when the primary
 * changes.
 */
@Configuration
@EnableWebSocket
public class RealtimeConfiguration implements WebSocketConfigurer {

    private static final Logger log = LoggerFactory.getLogger(RealtimeConfiguration.class);

    private final RealtimeGateway gateway;
    private final NexoraProperties properties;

    public RealtimeConfiguration(RealtimeGateway gateway, NexoraProperties properties) {
        this.gateway = gateway;
        this.properties = properties;
    }

    @Override
    public void registerWebSocketHandlers(@NonNull WebSocketHandlerRegistry registry) {
        String[] origins = allowedOrigins();
        log.info("Mapping the realtime gateway at /ws for origin(s) {}", String.join(", ", origins));

        registry.addHandler(gateway, "/ws")
                .setAllowedOrigins(origins)
                .addInterceptors(new RemoteAddressInterceptor());
    }

    /**
     * The web and admin origins, from branding configuration.
     *
     * <p>Reused rather than given their own keys: these are the same two origins WebAuthn is pinned to and the
     * same two the API's CORS policy admits, and a third list would be a third thing to keep in step.
     */
    private String[] allowedOrigins() {
        return new String[]{
                properties.branding().webBaseUrl(),
                properties.branding().adminBaseUrl()
        };
    }

    /**
     * Caps what one socket can make the container buffer.
     *
     * <p>The gateway also checks frame size itself, and both are needed. This is the transport-level bound: it
     * stops a client streaming a 100 MiB frame into the pod's heap before any application code sees it. The
     * check in {@code RealtimeGateway} exists so that a frame between the two limits gets a protocol-level
     * answer — an {@code ERROR} frame and a {@code 4400} close — rather than a bare transport close the client
     * cannot interpret.
     *
     * <p>The idle timeout is generous on purpose. It has to exceed the ping interval by a wide margin, because
     * a mobile client whose radio slept through one ping must not be dropped; the timers that actually decide
     * whether a connection is alive are in {@code RealtimeMaintenance}.
     */
    @Bean
    public ServletServerContainerFactoryBean webSocketContainer() {
        NexoraProperties.Realtime realtime = properties.realtime();
        ServletServerContainerFactoryBean container = new ServletServerContainerFactoryBean();
        container.setMaxTextMessageBufferSize(realtime.maxFrameBytes());
        // Binary frames are not part of this protocol. The buffer is set small rather than to zero because
        // zero is not a valid size; a binary frame is refused by the handler either way.
        container.setMaxBinaryMessageBufferSize(1024);
        container.setMaxSessionIdleTimeout(realtime.pingInterval().toMillis() * 4);
        return container;
    }

    /**
     * Carries the client's address from the handshake onto the session.
     *
     * <p>Needed because the per-address connection cap is applied in {@code afterConnectionEstablished}, where
     * the HTTP request is gone. Read from the servlet request's remote address, which is the same source
     * {@code ClientContext} uses for every rate limit in the API — {@code server.forward-headers-strategy:
     * framework} has already resolved {@code X-Forwarded-For} at that point, so this is the client's address
     * and not the load balancer's. Reading the header directly here would trust a value a client can set, and
     * would let anybody bypass the cap by inventing an address.
     */
    private static final class RemoteAddressInterceptor implements HandshakeInterceptor {

        @Override
        public boolean beforeHandshake(@NonNull ServerHttpRequest request,
                                       @NonNull ServerHttpResponse response,
                                       @NonNull WebSocketHandler wsHandler,
                                       @NonNull Map<String, Object> attributes) {
            InetSocketAddress remote = request.getRemoteAddress();
            attributes.put(RealtimeGateway.REMOTE_ADDRESS,
                    remote == null || remote.getAddress() == null
                            ? "unknown"
                            : remote.getAddress().getHostAddress());
            return true;
        }

        @Override
        public void afterHandshake(@NonNull ServerHttpRequest request,
                                   @NonNull ServerHttpResponse response,
                                   @NonNull WebSocketHandler wsHandler,
                                   Exception exception) {
            // Nothing. The connection is established or it is not, and afterConnectionEstablished is where
            // the gateway takes over.
        }
    }
}
