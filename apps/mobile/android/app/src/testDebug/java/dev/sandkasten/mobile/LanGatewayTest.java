package dev.sandkasten.mobile;

import static org.junit.Assert.*;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import org.junit.Test;

public class LanGatewayTest {
    @Test public void acceptsOnlyPrivateDottedDecimalAndExistingLoopbackHosts() throws Exception {
        for (String host : new String[]{"10.0.2.2", "10.255.255.255", "172.16.0.1", "172.31.255.254",
                "192.168.1.2", "127.0.0.1", "localhost"}) {
            LanGateway gateway = LanGateway.parse("http://" + host + ":18082/");
            assertEquals(host + ":18082", gateway.authority());
            assertEquals(host.equals("localhost") ? "127.0.0.1" : host, gateway.endpoint().getAddress().getHostAddress());
            assertEquals(18082, gateway.endpoint().getPort());
        }
        assertEquals("10.1.2.3", LanGateway.parse("http://10.1.2.3:80").authority());
        for (String host : new String[]{"0.0.0.0", "8.8.8.8", "127.0.0.2", "169.254.1.1", "100.64.1.1",
                "172.15.255.255", "172.32.0.0", "192.169.0.1", "10.1.2.256", "10.01.2.3", "012.1.2.3",
                "10.1", "167772161", "0x0a000001", "[::ffff:10.1.2.3]", "10.1.2.3.", "10.1.2.3.example",
                "example.com", "localhost.example", "local%68ost", "user@10.1.2.3", "@10.1.2.3", "10.1.2.3@public",
                "10.1.2.3:0", "10.1.2.3:00080", "10.1.2.3:65536", "10.1.2.3/path", "10.1.2.3?",
                "10.1.2.3#", "10.1.2.3\\@public", "10.1.2.3\r\n"}) {
            assertThrows(host, IllegalArgumentException.class, () -> LanGateway.parse("http://" + host));
        }
    }

    @Test public void rejectsUnrelatedRoutesAndHeaderInjectionBeforeConnecting() throws Exception {
        LanGateway gateway = LanGateway.parse("http://127.0.0.1");
        for (String path : new String[]{"/healthz", "/v1/run", "/v1/jobs/..", "/v1/jobs/a%2fb", "//example.com"}) {
            assertThrows(IllegalArgumentException.class, () -> gateway.request("GET", path, "fixture", null));
        }
        assertThrows(IllegalArgumentException.class, () -> gateway.request("GET", "/v1/runtimes", "a\r\nHost: b", null));
        assertThrows(IllegalArgumentException.class, () -> gateway.request("POST", "/v1/runtimes", "fixture", "{}"));
    }

    @Test public void sendsUtf8AndBearerAndHandlesChunkedOutput() throws Exception {
        String body = "{\"source\":\"print('你好')\"}";
        LanGateway.Response response = exchange("POST", "/v1/run", body,
            "202 Accepted\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n");
        assertEquals(202, response.status());
        assertEquals("{}", response.data());
    }

    @Test public void returnsAuthenticationFailuresAndNeverFollowsRedirects() throws Exception {
        assertEquals(401, exchange("GET", "/v1/runtimes", null, "401 Unauthorized\r\nContent-Length: 0\r\n\r\n").status());
        assertEquals(307, exchange("POST", "/v1/jobs/test-id/cancel", null,
            "307 Temporary Redirect\r\nLocation: /v1/run\r\nContent-Length: 0\r\n\r\n").status());
    }

    private LanGateway.Response exchange(String method, String path, String body, String response) throws Exception {
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            server.setSoTimeout(3000);
            String authority = "127.0.0.1:" + server.getLocalPort();
            LanGateway gateway = LanGateway.parse("http://" + authority);
            FutureTask<LanGateway.Response> task = new FutureTask<>(() -> gateway.request(method, path, "fixture", body));
            Thread client = new Thread(task);
            client.setDaemon(true);
            client.start();
            try (Socket socket = server.accept()) {
                socket.setSoTimeout(3000);
                BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
                assertEquals(method + " " + path + " HTTP/1.1", reader.readLine());
                StringBuilder headers = new StringBuilder();
                for (String line; !(line = reader.readLine()).isEmpty();) headers.append(line).append('\n');
                assertTrue(headers.toString().contains("Host: " + authority + "\n"));
                assertTrue(headers.toString().contains("Authorization: Bearer fixture\n"));
                if (body != null) {
                    assertTrue(headers.toString().contains("Content-Length: " + body.getBytes(StandardCharsets.UTF_8).length + "\n"));
                    for (char c : body.toCharArray()) assertEquals(c, reader.read());
                }
                socket.getOutputStream().write(("HTTP/1.1 " + response).getBytes(StandardCharsets.US_ASCII));
            }
            return task.get(3, TimeUnit.SECONDS);
        }
    }
}
