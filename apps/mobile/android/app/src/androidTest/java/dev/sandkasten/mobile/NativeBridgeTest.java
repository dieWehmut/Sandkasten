package dev.sandkasten.mobile;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.SystemClock;
import android.util.TypedValue;
import androidx.core.view.WindowCompat;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;
import org.json.JSONTokener;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Exercises the installed WebView bridge, Android Keystore and native HTTP stack. */
@RunWith(AndroidJUnit4.class)
public class NativeBridgeTest {
    private static final String KEY = "native-qa-device";
    private static final String OTHER_KEY = "native-qa-other-device";
    private static final String TOKEN = "native-qa-only-token-not-a-real-credential";

    @Test
    public void compactDashboardKeepsDeviceManagementAndTouchTargetsReachable() throws Exception {
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            awaitBridge(app);
            String savedDevices = evaluate(app, "localStorage.getItem('sandkasten.devices')");
            String savedPanels = evaluate(app, "localStorage.getItem('sandkasten.panels')");
            try {
                app.onActivity(activity -> activity.getBridge().getWebView().evaluateJavascript(
                    "localStorage.removeItem('sandkasten.panels');localStorage.setItem('sandkasten.devices',JSON.stringify(["
                        + "{name:'Saved workstation',address:'http://127.0.0.1:1'},"
                        + "{name:'Other workstation',address:'http://127.0.0.1:2'}]));location.reload()", null));
            awaitCondition(app, "document.querySelector('.launch-screen') === null && document.querySelector('button[aria-label=\"管理 Saved workstation\"]') !== null", "Saved device management did not appear");
            JSONObject layout = new JSONObject(evaluate(app,
                    "(() => { const refresh = document.querySelector('button[aria-label=\"刷新所有设备\"]').getBoundingClientRect(); const nav = document.querySelector('.bottom-navigation').getBoundingClientRect(); return {refreshWidth:refresh.width,refreshHeight:refresh.height,navBottom:nav.bottom,viewportHeight:innerHeight,viewportWidth:innerWidth}; })()"));
            assertTrue("Refresh target must be at least 48 CSS px wide", layout.getDouble("refreshWidth") >= 48);
            assertTrue("Refresh target must be at least 48 CSS px tall", layout.getDouble("refreshHeight") >= 48);
            assertTrue("Saved device management must fit the WebView width", evaluate(app,
                "document.querySelector('.page-content').scrollWidth <= document.querySelector('.page-content').clientWidth").equals("true"));
            assertTrue("Bottom navigation must not extend below the WebView", layout.getDouble("navBottom") <= layout.getDouble("viewportHeight") + 1);
            evaluate(app, "document.querySelector('button[aria-label=\"管理 Saved workstation\"]').click()");
            awaitCondition(app, "document.querySelector('.form-panel input[inputmode=url]') !== null", "Saved device editor did not open");
            assertEquals("Saved workstation", evaluateString(app, "document.querySelector('.form-panel input[maxlength=\"64\"]').value"));
            assertTrue("Both saved-device actions must fit their container", evaluate(app,
                "[...document.querySelectorAll('.saved-device')].every(device => [...device.querySelectorAll('button')].every(button => {const rect=button.getBoundingClientRect();const container=device.getBoundingClientRect();return rect.left>=container.left-1 && rect.right<=container.right+1;}))").equals("true"));
            evaluate(app, "document.querySelector('button[aria-label=\"返回\"]').click()");
            awaitCondition(app, "document.querySelectorAll('.device-dashboard').length === 2", "Dashboard did not reopen");
            for (int index = 0; index < 2; index++) {
                awaitCondition(app, "document.querySelectorAll('.device-dashboard').length === 2", "Dashboard was not available for project selection");
                evaluate(app, "document.querySelectorAll('.device-dashboard')[" + index
                    + "].querySelector('button.tonal-button').click()");
                awaitCondition(app, "document.querySelector('.project-grid') !== null && document.querySelector('.picker-trigger')?.textContent.includes('"
                    + (index == 0 ? "Saved workstation" : "Other workstation") + "')", "Project device was not selected");
                evaluate(app, "document.querySelector('.project-grid .primary-button').click()");
                awaitCondition(app, "document.querySelectorAll('.workbench > .workbench-heading > button').length === " + (index + 1), "Workbench did not open");
                if (index == 0) evaluate(app, "document.querySelector('nav[aria-label=主导航] button').click()");
            }
            JSONObject workbenches = new JSONObject(evaluate(app,
                "({closeButtons:[...document.querySelectorAll('.workbench > .workbench-heading > button')].map(button => {"
                    + "const rect=button.getBoundingClientRect();const workbench=button.closest('.workbench');const scrollRect=workbench.parentElement.getBoundingClientRect();"
                    + "const workbenchRect=button.closest('.workbench').getBoundingClientRect();const styles=getComputedStyle(button);"
                    + "return {width:rect.width,height:rect.height,minWidth:parseFloat(styles.minWidth),minHeight:parseFloat(styles.minHeight),"
                    + "left:rect.left,right:rect.right,scrollLeft:scrollRect.left,scrollRight:scrollRect.right,"
                    + "workbenchLeft:workbenchRect.left,workbenchRight:workbenchRect.right};})})"));
            assertEquals(2, workbenches.getJSONArray("closeButtons").length());
            for (int index = 0; index < workbenches.getJSONArray("closeButtons").length(); index++) {
                JSONObject button = workbenches.getJSONArray("closeButtons").getJSONObject(index);
                assertTrue("Close button is narrower than 48 CSS pixels: " + button, button.getDouble("width") >= 48);
                assertTrue("Close button is shorter than 48 CSS pixels: " + button, button.getDouble("height") >= 48);
                assertTrue("Close button width override is below 48 CSS pixels: " + button, button.getDouble("minWidth") >= 48);
                assertTrue("Close button height override is below 48 CSS pixels: " + button, button.getDouble("minHeight") >= 48);
                assertTrue("Close button is clipped on the left by its workbench scroller: " + button, button.getDouble("left") >= button.getDouble("scrollLeft") - 1);
                assertTrue("Close button is clipped on the right by its workbench scroller: " + button, button.getDouble("right") <= button.getDouble("scrollRight") + 1);
                assertTrue("Workbench content is clipped on the left by its scroller: " + button, button.getDouble("workbenchLeft") >= button.getDouble("scrollLeft") - 1);
                assertTrue("Workbench content is clipped on the right by its scroller: " + button, button.getDouble("workbenchRight") <= button.getDouble("scrollRight") + 1);
                assertTrue("Workbench scroller is clipped by the WebView: " + button, button.getDouble("scrollRight") <= layout.getDouble("viewportWidth") + 1);
            }
            } finally {
                evaluate(app, "const restore=(key,value) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key,value);"
                    + "restore('sandkasten.devices'," + savedDevices + ");restore('sandkasten.panels'," + savedPanels + ");void 0");
            }
        }
    }

    @Test
    public void savedDeviceControlsUpdateTokenAndRemoveDevice() throws Exception {
        String address = "http://127.0.0.1:39997";
        String key = "sandkasten.token:" + address;
        String historyKey = "sandkasten.jobs:" + address;
        String originalToken = "native-device-original-token";
        String replacementToken = "native-device-replacement-token";
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            awaitBridge(app);
            JSONObject previousStorage = new JSONObject(evaluate(app,
                "Object.fromEntries(['sandkasten.devices','sandkasten.panels'," + JSONObject.quote(historyKey)
                    + "].map(key => [key,localStorage.getItem(key)]))"));
            JSONObject previousCredential = call(app, "Capacitor.Plugins.Credentials.get({key:" + JSONObject.quote(key) + "})");
            try {
                call(app, "Capacitor.Plugins.Credentials.set({key:" + JSONObject.quote(key)
                    + ",value:" + JSONObject.quote(originalToken) + "})");
                evaluate(app, "localStorage.setItem('sandkasten.devices',JSON.stringify([{name:'Managed workstation',address:"
                    + JSONObject.quote(address) + "}]));localStorage.setItem(" + JSONObject.quote(historyKey)
                    + ",JSON.stringify([{jobId:'managed-history'}]));location.reload()");
                String manage = "Array.from(document.querySelectorAll('button[aria-label^=\"管理 \"]')).find(button => button.getAttribute('aria-label') === '管理 Managed workstation')";
                awaitCondition(app, manage + " && !" + manage + ".disabled", "Saved device did not become manageable");
                evaluate(app, "document.querySelector('.primary-button.full-button').click()");
                awaitCondition(app, "document.querySelector('.saved-device') !== null", "Saved device management page did not open");
                call(app, "Capacitor.Plugins.Credentials.set({key:" + JSONObject.quote(key)
                    + ",value:" + JSONObject.quote(originalToken) + "})");
                evaluate(app, "Array.from(document.querySelectorAll('.saved-device .remove-device')).find(button => button.textContent === '更新访问令牌').click()");
                awaitCondition(app, "document.querySelector('.form-panel input[type=password]') !== null", "Token update form did not open");
                assertEquals(address, evaluateString(app, "document.querySelector('.form-panel input[inputmode=url]').value"));
                assertEquals("Managed workstation", evaluateString(app, "document.querySelector('.form-panel input[maxlength=\"64\"]').value"));
                assertEquals("", evaluateString(app, "document.querySelector('.form-panel input[type=password]').value"));
                evaluate(app, "const input=document.querySelector('.form-panel input[type=password]');input.value=" + JSONObject.quote(replacementToken)
                    + ";input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.form-panel').requestSubmit()");
                awaitCondition(app, "Array.from(document.querySelectorAll('.saved-device strong')).some(name => name.textContent === 'Managed workstation')",
                    "Token update did not return to saved device management");
                assertEquals(replacementToken, call(app, "Capacitor.Plugins.Credentials.get({key:" + JSONObject.quote(key) + "})").getString("value"));
                awaitCondition(app, "Array.from(document.querySelectorAll('.saved-device .remove-device')).some(button => button.textContent === '从本机移除' && !button.disabled)",
                    "Saved device removal did not become available");
                evaluate(app, "Array.from(document.querySelectorAll('.saved-device .remove-device')).find(button => button.textContent === '从本机移除').click()");
                awaitCondition(app, "document.querySelector('.saved-device') === null && document.querySelector('.form-panel') !== null",
                    "Saved device was not removed from management");
                assertEquals("[]", evaluateString(app, "localStorage.getItem('sandkasten.devices')"));
                assertEquals("null", evaluate(app, "localStorage.getItem(" + JSONObject.quote(historyKey) + ")"));
                assertTrue(call(app, "Capacitor.Plugins.Credentials.get({key:" + JSONObject.quote(key) + "})").isNull("value"));
            } finally {
                evaluate(app, "Object.entries(" + previousStorage + ").forEach(([key,value]) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key,value));void 0");
                if (previousCredential.isNull("value")) {
                    call(app, "Capacitor.Plugins.Credentials.remove({key:" + JSONObject.quote(key) + "})");
                } else {
                    call(app, "Capacitor.Plugins.Credentials.set({key:" + JSONObject.quote(key)
                        + ",value:" + JSONObject.quote(previousCredential.getString("value")) + "})");
                }
            }
        }
    }

    @Test
    public void themeChangesAllSurfacesAndSurvivesActivityRecreation() throws Exception {
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            awaitBridge(app);
            String previous = evaluate(app, "localStorage.getItem('sandkasten.theme')");
            String initialTheme = evaluate(app, "document.documentElement.dataset.theme");
            try {
                evaluate(app, "document.querySelectorAll('nav button')[3].click()");
                awaitThemeButtons(app);
                String[] themes = {"coral", "rose", "sea", "forest", "indigo", "amber"};
                int[] colors = {Color.rgb(27, 17, 14), Color.rgb(26, 17, 23), Color.rgb(14, 24, 26), Color.rgb(17, 24, 17), Color.rgb(18, 19, 30), Color.rgb(27, 22, 12)};
                for (int index = 0; index < themes.length; index++) {
                    evaluate(app, "document.querySelectorAll('.theme-option')[" + index + "].click()");
                    awaitAppearanceReady(app);
                    assertEquals(JSONObject.quote(themes[index]), evaluate(app, "document.documentElement.dataset.theme"));
                    awaitNativeBackground(app, colors[index]);
                    // Exercise the exact reset that previously replaced dark insets with white.
                    call(app, "Capacitor.Plugins.SystemBars.setStyle({style:'DARK'})");
                    awaitNativeBackground(app, colors[index]);
                }
                evaluate(app, "document.querySelectorAll('.theme-option')[2].click()");
                awaitAppearanceReady(app);
                assertEquals("\"sea\"", evaluate(app, "document.documentElement.dataset.theme"));
                assertEquals("\"#0e181a\"", evaluate(app, "getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()"));
                assertEquals("\"sea\"", evaluate(app, "localStorage.getItem('sandkasten.theme')"));
                // Model a WebView disk cache that lagged behind the acknowledged
                // native commit. Recreating must restore the native preference.
                evaluate(app, "localStorage.setItem('sandkasten.theme','amber')");
                app.recreate();
                awaitBridge(app);
                assertEquals("\"sea\"", evaluate(app, "document.documentElement.dataset.theme"));
                assertEquals("\"sea\"", evaluate(app, "localStorage.getItem('sandkasten.theme')"));
                awaitNativeBackground(app, Color.rgb(14, 24, 26));
            } finally {
                evaluate(app, previous.equals("null") ? "localStorage.removeItem('sandkasten.theme')" : "localStorage.setItem('sandkasten.theme'," + previous + ")");
                call(app, "Capacitor.Plugins.Appearance.set({theme:" + initialTheme + "})");
            }
        }
    }

    private String evaluateString(ActivityScenario<MainActivity> app, String expression) throws Exception {
        Object result = new JSONTokener(evaluate(app, expression)).nextValue();
        assertTrue("WebView returned a non-string value for " + expression, result instanceof String);
        return (String) result;
    }

    private void awaitAppearanceReady(ActivityScenario<MainActivity> app) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 10000;
        while (SystemClock.elapsedRealtime() < deadline) {
            if (evaluate(app, "document.documentElement.dataset.appearanceReady === 'true'").equals("true")) return;
            Thread.sleep(30);
        }
        fail("Theme preference was not durably saved");
    }

    private void awaitCondition(ActivityScenario<MainActivity> app, String expression, String message) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 30000;
        while (SystemClock.elapsedRealtime() < deadline) {
            if (evaluate(app, expression).equals("true")) return;
            SystemClock.sleep(100);
        }
        fail(message);
    }

    private void awaitNativeBackground(ActivityScenario<MainActivity> app, int expected) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 10000;
        while (SystemClock.elapsedRealtime() < deadline) {
            AtomicReference<Boolean> matches = new AtomicReference<>(false);
            app.onActivity(activity -> {
                TypedValue color = new TypedValue();
                boolean themed = activity.getTheme().resolveAttribute(android.R.attr.windowBackground, color, true) && color.data == expected;
                android.graphics.drawable.Drawable background = activity.getWindow().getDecorView().getBackground();
                boolean nativeSurface = background instanceof ColorDrawable && ((ColorDrawable) background).getColor() == expected;
                androidx.core.view.WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(activity.getWindow(), activity.getWindow().getDecorView());
                matches.set(themed && nativeSurface && !controller.isAppearanceLightStatusBars() && !controller.isAppearanceLightNavigationBars());
            });
            if (matches.get()) return;
            SystemClock.sleep(100);
        }
        fail("Native system bar surfaces did not match selected theme: " + Integer.toHexString(expected));
    }

    private void awaitThemeButtons(ActivityScenario<MainActivity> app) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 10000;
        while (SystemClock.elapsedRealtime() < deadline) {
            if (evaluate(app, "document.querySelectorAll('.theme-option').length").equals("6")) return;
            // Navigate using the rendered theme entry, independent of its palette label.
            evaluate(app, "Array.from(document.querySelectorAll('.list-row')).find(button => button.textContent.includes('选择你的配色'))?.click()");
            SystemClock.sleep(100);
        }
        fail("Theme page did not render six choices");
    }

    @Test
    public void systemBackReturnsFromThemeToSettingsWithoutLeavingActivity() throws Exception {
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            awaitBridge(app);
            evaluate(app, "document.querySelectorAll('nav button')[3].click()");
            awaitThemeButtons(app);
            assertEquals("6", evaluate(app, "document.querySelectorAll('.theme-option').length"));
            app.onActivity(activity -> activity.getOnBackPressedDispatcher().onBackPressed());
            long deadline = SystemClock.elapsedRealtime() + 10000;
            while (SystemClock.elapsedRealtime() < deadline) {
                if (evaluate(app, "document.querySelectorAll('.theme-option').length").equals("0")) {
                    assertEquals("true", evaluate(app, "document.querySelector('.page-header')?.textContent.includes('设置')"));
                    assertEquals("true", evaluate(app, "document.querySelector('nav[aria-label=主导航]') !== null"));
                    return;
                }
                SystemClock.sleep(100);
            }
            fail("System Back did not return from the theme page to settings");
        }
    }

    @Test
    public void credentialsSurviveRecreationAndAreEncryptedAtRest() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals("dev.sandkasten.mobile", context.getPackageName());
        SharedPreferences preferences = context.getSharedPreferences("remote_credentials", Context.MODE_PRIVATE);
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            awaitBridge(app);
            assertEquals("true", evaluate(app, "document.querySelector('nav[aria-label=主导航]') !== null"));
            call(app, "Capacitor.Plugins.Credentials.set({key:" + JSONObject.quote(KEY) + ",value:" + JSONObject.quote(TOKEN) + "})");
            String encrypted = preferences.getString(KEY, null);
            assertNotNull(encrypted);
            assertFalse(encrypted.contains(TOKEN));
            assertTrue("Stored record has nonce and ciphertext", encrypted.contains(":"));

            app.recreate();
            awaitBridge(app);
            assertEquals(TOKEN, call(app, "Capacitor.Plugins.Credentials.get({key:" + JSONObject.quote(KEY) + "})").getString("value"));

            // AES-GCM associated data must bind a credential to its device key.
            assertTrue(preferences.edit().putString(OTHER_KEY, encrypted).commit());
            JSONObject result = call(app, "Capacitor.Plugins.Credentials.get({key:" + JSONObject.quote(OTHER_KEY) + "})"
                + ".then(() => ({rejected:false}), () => ({rejected:true}))");
            assertTrue("Moving ciphertext to another device must fail", result.getBoolean("rejected"));

            call(app, "Capacitor.Plugins.Credentials.remove({key:" + JSONObject.quote(KEY) + "})");
            assertTrue(call(app, "Capacitor.Plugins.Credentials.get({key:" + JSONObject.quote(KEY) + "})").isNull("value"));
            assertFalse(preferences.contains(KEY));
        } finally {
            assertTrue(preferences.edit().remove(KEY).remove(OTHER_KEY).commit());
        }
    }

    @Test
    public void nativeHttpCanReachCleartextServerWithBearerHeaderWithoutCors() throws Exception {
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
             ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            server.setSoTimeout(30000);
            FutureTask<String> request = new FutureTask<>(() -> {
                try (Socket socket = server.accept()) {
                    socket.setSoTimeout(15000);
                    BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
                    StringBuilder headers = new StringBuilder();
                    for (String line; (line = reader.readLine()) != null && !line.isEmpty();) {
                        headers.append(line).append('\n');
                    }
                    byte[] body = "{\"device\":\"native-qa\"}".getBytes(StandardCharsets.UTF_8);
                    String response = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
                        + body.length + "\r\nConnection: close\r\n\r\n";
                    socket.getOutputStream().write(response.getBytes(StandardCharsets.UTF_8));
                    socket.getOutputStream().write(body);
                    socket.getOutputStream().flush();
                    return headers.toString();
                }
            });
            Thread responder = new Thread(request, "native-qa-http");
            responder.setDaemon(true);
            responder.start();
            awaitBridge(app);
            JSONObject response = call(app, "Capacitor.Plugins.CapacitorHttp.request({method:'GET',url:"
                + JSONObject.quote("http://127.0.0.1:" + server.getLocalPort() + "/healthz")
                + ",headers:{Authorization:'Bearer native-qa'},connectTimeout:10000,readTimeout:10000})");
            assertEquals(200, response.getInt("status"));
            assertEquals("native-qa", response.getJSONObject("data").getString("device"));
            String headers = request.get(15, TimeUnit.SECONDS);
            assertTrue(headers.startsWith("GET /healthz HTTP/1.1\n"));
            assertTrue(headers.toLowerCase(java.util.Locale.ROOT).contains("authorization: bearer native-qa\n"));
        }
    }

    private void awaitBridge(ActivityScenario<MainActivity> app) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 30000;
        while (SystemClock.elapsedRealtime() < deadline) {
            if (evaluate(app, "Boolean(window.Capacitor?.Plugins?.Credentials && window.Capacitor?.Plugins?.Appearance && window.Capacitor?.Plugins?.CapacitorHttp && document.querySelector('#app')?.textContent && !document.querySelector('.launch-screen') && document.documentElement.dataset.appearanceReady === 'true')").equals("true")) return;
            SystemClock.sleep(100);
        }
        fail("Packaged app did not register its native bridge within 30 seconds");
    }

    private JSONObject call(ActivityScenario<MainActivity> app, String expression) throws Exception {
        evaluate(app, "window.__nativeQaResult = undefined; Promise.resolve().then(() => (" + expression
            + ")).then(value => {window.__nativeQaResult = {ok:true,value:value ?? {}}}, error => {window.__nativeQaResult = {ok:false,error:String(error)}}); void 0");
        long deadline = SystemClock.elapsedRealtime() + 30000;
        while (SystemClock.elapsedRealtime() < deadline) {
            String result = evaluate(app, "window.__nativeQaResult ?? null");
            if (!result.equals("null")) {
                JSONObject parsed = new JSONObject(result);
                assertTrue("Native bridge rejected: " + parsed.optString("error"), parsed.getBoolean("ok"));
                return parsed.getJSONObject("value");
            }
            SystemClock.sleep(100);
        }
        throw new AssertionError("Native bridge call timed out");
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
}
