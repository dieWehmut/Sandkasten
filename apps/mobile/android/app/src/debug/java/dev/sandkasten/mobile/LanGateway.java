package dev.sandkasten.mobile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.apache.http.HttpException;
import org.apache.http.HttpResponse;
import org.apache.http.config.MessageConstraints;
import org.apache.http.entity.ByteArrayEntity;
import org.apache.http.impl.DefaultBHttpClientConnection;
import org.apache.http.message.BasicHttpEntityEnclosingRequest;
import org.apache.http.protocol.BasicHttpContext;
import org.apache.http.protocol.HttpRequestExecutor;

/** Debug only. Android domain-config cannot express an IPv4 range. Keep its default deny. */
record LanGateway(String authority, InetSocketAddress endpoint) {
    private static final Pattern ORIGIN = Pattern.compile(
        "http://(localhost|[0-9]{1,3}(?:\\.[0-9]{1,3}){3})(?::([1-9][0-9]{0,4}))?/?");
    private static final MessageConstraints LIMITS = MessageConstraints.custom()
        .setMaxHeaderCount(64).setMaxLineLength(8192).build();
    record Response(int status, String data) {}

    static LanGateway parse(String input) throws UnknownHostException {
        Matcher match = ORIGIN.matcher(input);
        if (!match.matches()) throw new IllegalArgumentException();
        String host = match.group(1);
        int port = match.group(2) == null ? 80 : Integer.parseInt(match.group(2));
        String literal = host.equals("localhost") ? "127.0.0.1" : host;
        String[] octets = literal.split("\\.");
        byte[] ip = new byte[4];
        for (int i = 0; i < ip.length; i++) {
            int n = Integer.parseInt(octets[i]);
            if (n > 255 || !Integer.toString(n).equals(octets[i])) throw new IllegalArgumentException();
            ip[i] = (byte) n;
        }
        InetAddress address = InetAddress.getByAddress(ip);
        if (!address.isSiteLocalAddress() && !literal.equals("127.0.0.1")) throw new IllegalArgumentException();
        return new LanGateway(port == 80 ? host : host + ":" + port, new InetSocketAddress(address, port));
    }

    Response request(String method, String path, String token, String body) throws IOException, HttpException {
        boolean read = method.equals("GET") && path.matches("/v1/(runtimes|jobs/[a-zA-Z0-9_-]+)");
        boolean write = method.equals("POST") && path.matches("/v1/(run|jobs/[a-zA-Z0-9_-]+/cancel)");
        if ((!read && !write) || (body != null) != path.equals("/v1/run") || !token.matches("[!-~]*")) {
            throw new IllegalArgumentException();
        }
        BasicHttpEntityEnclosingRequest request = new BasicHttpEntityEnclosingRequest(method, path);
        request.setHeader("Host", authority);
        request.setHeader("Connection", "close");
        request.setHeader("Accept", "application/json");
        if (!token.isEmpty()) request.setHeader("Authorization", "Bearer " + token);
        if (write) {
            byte[] bytes = body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8);
            request.setHeader("Content-Length", Integer.toString(bytes.length));
            request.setHeader("Content-Type", "application/json");
            request.setEntity(new ByteArrayEntity(bytes));
        }

        // Exactly one HTTP exchange on the validated IP. No DNS, proxy, cookies, replay or redirect.
        try (Socket socket = new Socket(Proxy.NO_PROXY);
             DefaultBHttpClientConnection connection = new DefaultBHttpClientConnection(8192, null, null, LIMITS)) {
            socket.connect(endpoint, 10_000);
            socket.setSoTimeout(20_000);
            connection.bind(socket);
            HttpResponse response = new HttpRequestExecutor().execute(request, connection, new BasicHttpContext());
            int status = response.getStatusLine().getStatusCode();
            if (status / 100 == 3 || response.getEntity() == null) return new Response(status, "");
            InputStream stream = response.getEntity().getContent();
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            for (int size; (size = stream.read(buffer)) != -1;) {
                if (output.size() + size > 4 * 1024 * 1024) throw new IOException("Gateway response too large");
                output.write(buffer, 0, size);
            }
            return new Response(status, output.toString("UTF-8"));
        }
    }
}
