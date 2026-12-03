package dev.sandkasten.mobile;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.content.Context;
import android.net.Uri;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Exercises the production WebUI's compact Search sheet in Android's installed WebView. */
@RunWith(AndroidJUnit4.class)
public class CompactSearchWebViewTest {
    private static final String BOOTSTRAP = """
        <script>
        window.__sandkastenTestConsole = [];
        const recordTestConsole = (level, values) => {
            let message;
            try {
                message = values.map(value => typeof value === 'string' ? value : JSON.stringify(value)).join(' ');
            } catch {
                message = values.map(String).join(' ');
            }
            window.__sandkastenTestConsole.push({level, message});
            if (window.__sandkastenTestConsole.length > 40) window.__sandkastenTestConsole.shift();
        };
        for (const level of ['warn', 'error']) {
            const original = console[level].bind(console);
            console[level] = (...values) => {
                recordTestConsole(level, values);
                original(...values);
            };
        }
        window.addEventListener('error', event => recordTestConsole('error', [event.message]));
        window.addEventListener('unhandledrejection', event => recordTestConsole('error', [event.reason]));
        localStorage.setItem('sandkasten-install-guide-seen', 'true');
        const fixtureBridge = {
            platform: 'android',
            versions: {},
            workspace: {
                openFolder: async () => ({path: '/fixture', name: 'fixture'}),
                root: async () => ({path: '/fixture', name: 'fixture'}),
                list: async () => [{path: 'main.py', name: 'main.py', type: 'file'}],
                read: async () => 'print("fixture")\\n',
                write: async () => {},
                create: async () => {},
                createFolder: async (path) => ({path}),
                remove: async () => {},
                search: async (request) => ({
                    query: request.query,
                    caseSensitive: false,
                    truncated: false,
                    fileCount: 1,
                    matchCount: 1,
                    files: [{
                        path: 'main.py',
                        name: 'main.py',
                        matches: [{line: 1, text: 'print("fixture")'}],
                    }],
                }),
                status: async () => ({}),
                stage: async () => {},
                commit: async () => ({}),
            },
            runner: {
                detect: async () => [],
                run: async () => ({}),
                stop: async () => false,
            },
            onMenuCommand: () => {},
        };
        try {
            Object.defineProperty(window, 'sandkastenDesktop', {
                value: fixtureBridge,
                configurable: false,
                writable: false,
            });
        } catch {
            window.sandkastenDesktop = fixtureBridge;
        }
        window.__sandkastenFixtureBridge = fixtureBridge;
        </script>
        """;

    @Test
    public void opensFromShortcutAndButtonFocusesInputAndDismissesWithEscapeAndBack() throws Exception {
        try (TestAssetServer server = new TestAssetServer();
             ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            loadProductionWebUi(app, server.url());
            // MainActivity briefly keeps its packaged first page while navigation
            // to the fixture is pending. Wait for a view from the fixture itself
            // before deciding whether onboarding needs to be dismissed.
            await(app, "Boolean(document.querySelector('[data-testid=\"setup-dismiss\"]') || document.querySelector('[data-testid=\"workbench-shell\"]'))",
                "Packaged WebUI did not mount its initial view");
            evaluate(app, "(() => { const dismiss = document.querySelector('[data-testid=\"setup-dismiss\"]'); if (dismiss) dismiss.click(); return Boolean(dismiss); })()");
            await(app, "localStorage.getItem('sandkasten-install-guide-seen') === 'true'",
                "Setup dismissal did not persist");
            await(app, "Boolean(document.querySelector('[data-testid=\"workbench-shell\"]'))", "Packaged WebUI did not render");
            assertTrue("The Android WebView must use a compact WebUI layout",
                evaluate(app, "!document.querySelector('[data-testid=\"workbench-shell\"]').classList.contains('layout-desktop')").equals("true"));
            assertFalse("Search sheet unexpectedly rendered at startup", sheetIsOpen(app));
            await(app, "(() => { const bridge = window.sandkastenDesktop; return Boolean(bridge) && typeof bridge.platform === 'string' && Boolean(bridge.versions) && ['openFolder','root','list','read','write','create','createFolder','remove','search','status','stage','commit'].every(method => typeof bridge.workspace?.[method] === 'function') && ['detect','run','stop'].every(method => typeof bridge.runner?.[method] === 'function') && typeof bridge.onMenuCommand === 'function'; })()",
                "Fixture desktop bridge was rejected by the WebUI");

            dispatchSearchShortcut(app);
            awaitSearchSheet(app);
            await(app, "(() => { const input = document.querySelector('[data-testid=\"workspace-search-input\"]'); return Boolean(input) && !input.disabled && !document.querySelector('[data-testid=\"workspace-search-unavailable\"]'); })()",
                "Fixture desktop bridge did not enable Search");
            awaitFocus(app, "Opening Search with Ctrl+Shift+F must focus its query input");

            evaluate(app, "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))");
            awaitClosed(app);

            evaluate(app, "document.querySelector('[data-action=\"quick-open\"]').click()");
            await(app, "Boolean(document.querySelector('[data-command=\"palette.commands\"]'))", "Command palette did not open from the header button");
            evaluate(app, "document.querySelector('[data-command=\"palette.commands\"]').click()");
            await(app, "Boolean(document.querySelector('[data-command=\"view.showSearch\"]'))", "Search command is missing from the palette");
            evaluate(app, "document.querySelector('[data-command=\"view.showSearch\"]').click()");
            awaitSearchSheet(app);
            awaitFocus(app, "Opening Search through the button and palette must focus its query input");

            app.onActivity(activity -> activity.getOnBackPressedDispatcher().onBackPressed());
            awaitClosed(app);
            assertTrue("System Back must leave the WebUI open after closing its Search sheet", evaluate(app,
                "Boolean(document.querySelector('[data-testid=\"workbench-shell\"]'))").equals("true"));
        }
    }

    private void loadProductionWebUi(ActivityScenario<MainActivity> app, String url) {
        app.onActivity(activity -> {
            WebView webView = activity.getBridge().getWebView();
            webView.loadUrl(url);
        });
    }

    private String evaluate(ActivityScenario<MainActivity> app, String script) throws Exception {
        CountDownLatch completed = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        app.onActivity(activity -> activity.getBridge().getWebView().evaluateJavascript(script, value -> {
            result.set(value);
            completed.countDown();
        }));
        assertTrue("WebView JavaScript timed out", completed.await(10, TimeUnit.SECONDS));
        return result.get();
    }

    private void await(ActivityScenario<MainActivity> app, String expression, String failure) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 30000;
        while (SystemClock.elapsedRealtime() < deadline) {
            if (evaluate(app, expression).equals("true")) return;
            SystemClock.sleep(100);
        }
        String diagnostics = evaluate(app, "JSON.stringify({"
            + "readyState:document.readyState,url:location.href,title:document.title,"
            + "root:Boolean(document.querySelector('#app')),"
            + "shell:Boolean(document.querySelector('[data-testid=\"workbench-shell\"]')),"
            + "setup:Boolean(document.querySelector('[data-testid=\"setup-welcome\"]')),"
            + "guideSeen:localStorage.getItem('sandkasten-install-guide-seen'),"
            + "documentFocus:document.hasFocus(),"
            + "activeTestId:document.activeElement?.getAttribute?.('data-testid') ?? null,"
            + "bridgePresent:Boolean(window.sandkastenDesktop),"
            + "fixtureBridgePresent:Boolean(window.__sandkastenFixtureBridge),"
            + "bridgeMatches:window.sandkastenDesktop === window.__sandkastenFixtureBridge,"
            + "bridgePlatform:window.sandkastenDesktop?.platform ?? null,"
            + "missingWorkspaceMethods:['openFolder','root','list','read','write','create','createFolder','remove','search','status','stage','commit'].filter(method => typeof window.sandkastenDesktop?.workspace?.[method] !== 'function'),"
            + "missingRunnerMethods:['detect','run','stop'].filter(method => typeof window.sandkastenDesktop?.runner?.[method] !== 'function'),"
            + "console:window.__sandkastenTestConsole ?? [],"
            + "body:(document.body?.innerText ?? '').slice(0,500)"
            + "})");
        fail(failure + ": " + diagnostics);
    }

    private void awaitSearchSheet(ActivityScenario<MainActivity> app) throws Exception {
        await(app, "Boolean(document.querySelector('[data-testid=\"edge-sheet-panel\"] [data-testid=\"workspace-search-input\"]'))",
            "Compact Search sheet did not render its query input");
    }

    private void awaitClosed(ActivityScenario<MainActivity> app) throws Exception {
        await(app, "!document.querySelector('[data-testid=\"edge-sheet-panel\"]')", "Compact Search sheet remained open");
    }

    private void awaitFocus(ActivityScenario<MainActivity> app, String failure) throws Exception {
        await(app, "document.activeElement === document.querySelector('[data-testid=\"workspace-search-input\"]')", failure);
    }

    private void dispatchSearchShortcut(ActivityScenario<MainActivity> app) {
        app.onActivity(activity -> {
            WebView webView = activity.getBridge().getWebView();
            webView.requestFocus();
            webView.requestFocusFromTouch();
            long now = SystemClock.uptimeMillis();
            int meta = KeyEvent.META_CTRL_ON | KeyEvent.META_CTRL_LEFT_ON
                | KeyEvent.META_SHIFT_ON | KeyEvent.META_SHIFT_LEFT_ON;
            webView.dispatchKeyEvent(new KeyEvent(now, now, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_F, 0, meta));
            webView.dispatchKeyEvent(new KeyEvent(now, now + 1, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_F, 0, meta));
        });
    }

    private boolean sheetIsOpen(ActivityScenario<MainActivity> app) throws Exception {
        return evaluate(app, "Boolean(document.querySelector('[data-testid=\"edge-sheet-panel\"]'))").equals("true");
    }

    private static final class TestAssetServer implements Closeable {
        private final Context context = InstrumentationRegistry.getInstrumentation().getContext();
        private final ServerSocket server;
        private final Thread worker;
        private volatile boolean running = true;

        TestAssetServer() throws Exception {
            server = new ServerSocket(0, 20, InetAddress.getByName("127.0.0.1"));
            worker = new Thread(this::serve, "compact-search-assets");
            worker.start();
        }

        String url() {
            return "http://127.0.0.1:" + server.getLocalPort() + "/index.html";
        }

        private void serve() {
            while (running) {
                try (Socket socket = server.accept()) {
                    handle(socket);
                } catch (Exception error) {
                    if (running) throw new AssertionError("Test asset server failed", error);
                }
            }
        }

        private void handle(Socket socket) throws Exception {
            InputStream requestInput = socket.getInputStream();
            String requestLine = readRequestLine(requestInput);
            if (requestLine.isEmpty()) return;
            // Consume every request header before closing the connection. Leaving
            // unread bytes can make the socket reset and discard the response.
            while (!readRequestLine(requestInput).isEmpty()) {
                // Static fixture requests have no body.
            }
            String target = requestLine.split(" ")[1];
            String path = Uri.decode(target.split("\\?", 2)[0]);
            String asset = path.equals("/") ? "index.html" : path.replaceFirst("^/", "");
            byte[] body;
            try (InputStream input = context.getAssets().open(asset);
                 ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                input.transferTo(output);
                body = output.toByteArray();
            } catch (IOException missing) {
                writeResponse(socket.getOutputStream(), 404, "Not Found", "text/plain; charset=utf-8",
                    "Not Found".getBytes(StandardCharsets.UTF_8));
                return;
            }
            if (asset.equals("index.html")) {
                String html = new String(body, StandardCharsets.UTF_8).replace("<head>", "<head>" + BOOTSTRAP);
                body = html.getBytes(StandardCharsets.UTF_8);
            }
            writeResponse(socket.getOutputStream(), 200, "OK", contentType(asset), body);
        }

        private String readRequestLine(InputStream input) throws Exception {
            StringBuilder line = new StringBuilder();
            int current;
            while ((current = input.read()) != -1) {
                if (current == '\n') break;
                if (current != '\r') line.append((char) current);
            }
            return line.toString();
        }

        private void writeResponse(OutputStream output, int status, String reason, String type, byte[] body) throws Exception {
            String response = "HTTP/1.1 " + status + " " + reason + "\r\nContent-Type: " + type
                + "\r\nContent-Length: " + body.length + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
            output.write(response.getBytes(StandardCharsets.UTF_8));
            output.write(body);
            output.flush();
        }

        private String contentType(String asset) {
            String path = asset.toLowerCase(Locale.ROOT);
            if (path.endsWith(".html")) return "text/html; charset=utf-8";
            if (path.endsWith(".js")) return "text/javascript; charset=utf-8";
            if (path.endsWith(".css")) return "text/css; charset=utf-8";
            if (path.endsWith(".svg")) return "image/svg+xml";
            if (path.endsWith(".png")) return "image/png";
            if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
            if (path.endsWith(".json")) return "application/json; charset=utf-8";
            return "application/octet-stream";
        }

        @Override public void close() throws IOException {
            running = false;
            server.close();
            try {
                worker.join(2000);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new IOException("Interrupted while stopping the test asset server", interrupted);
            }
            assertFalse("Test asset server did not stop", worker.isAlive());
        }
    }
}
