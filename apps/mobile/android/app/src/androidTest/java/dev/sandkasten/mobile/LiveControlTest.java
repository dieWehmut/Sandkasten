package dev.sandkasten.mobile;

import static dev.sandkasten.mobile.WebViewTestSupport.*;
import static org.junit.Assert.*;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.os.SystemClock;
import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Connect to the trusted LAN gateway or use adb reverse. Run and stop go through the installed UI. */
@RunWith(AndroidJUnit4.class)
public class LiveControlTest {
    private static final String CONNECTED = ".device-dashboard .connection-badge[data-status=connected]";
    private static final String VERIFY = ".execution-check button.tonal-button";
    private static final String SUMMARY = ".workbench .task-summary";
    private ActivityScenario<MainActivity> app;
    private String gateway, token, key, history, previousCiphertext;
    private SharedPreferences credentials;
    private JSONObject previousStorage;

    @Before public void isolateTestProject() throws Exception {
        Bundle args = InstrumentationRegistry.getArguments();
        try {
            // Use the same canonical origin as the UI for history and encrypted credentials.
            gateway = "http://" + LanGateway.parse(args.getString("gateway", "")).authority();
        } catch (IllegalArgumentException invalid) {
            throw new AssertionError("Pass -e gateway http://IP:PORT with a private IPv4 or loopback address");
        }
        token = args.getString("token", "");
        assertFalse("Pass -e token with the temporary gateway credential", token.trim().isEmpty());
        key = "sandkasten.token:" + gateway;
        history = "sandkasten.jobs:" + gateway;
        credentials = InstrumentationRegistry.getInstrumentation().getTargetContext()
            .getSharedPreferences("remote_credentials", Context.MODE_PRIVATE);
        previousCiphertext = credentials.getString(key, null);
        app = ActivityScenario.launch(MainActivity.class);
        awaitBridge(app);
        JSONArray keys = new JSONArray(Arrays.asList("sandkasten.devices", "sandkasten.panels",
            "sandkasten.projects", "sandkasten.panel-columns", history));
        previousStorage = new JSONObject(evaluate(app,
            "Object.fromEntries(" + keys + ".map(k => [k,localStorage.getItem(k)]))"));
        assertEquals("true", evaluate(app, keys + ".forEach(k => localStorage.removeItem(k)); true"));
        recreate();
        waitFor("!document.querySelector('.device-dashboard')", "Isolated dashboard did not open");
    }

    @After public void restoreTestProject() throws Exception {
        if (app == null) return;
        try {
            if (previousStorage != null) {
                assertEquals("true", evaluate(app, "Object.entries(" + previousStorage + ").forEach(([k,v]) => "
                    + "v === null ? localStorage.removeItem(k) : localStorage.setItem(k,v)); true"));
            }
        } finally {
            app.close();
            if (previousStorage != null) {
                // Restore the exact encrypted record without decrypting any preexisting credential.
                assertTrue(credentials.edit().putString(key, previousCiphertext).commit());
            }
        }
    }

    @Test public void verifyExecutionRunWithInputStopAndRecoverWithoutReplay() throws Exception {
        JSONObject before = catalogCounters();
        connect();
        click(VERIFY);
        waitFor("document.querySelector('.execution-check [data-result=passed]')", "Python stdin verification failed");
        String verified = evaluate(app, "document.querySelector('.check-detail code').textContent");
        assertTrue("Missing verification nonce", verified.matches("\"SANDKASTEN-[0-9A-F]{8}\""));
        click(".check-detail");
        waitFor("document.querySelector('.source-output')?.textContent.trim() === " + verified,
            "Verification output did not match the dashboard");
        String verifiedId = jobId(".task-summary");
        click(".back-button");
        click(".device-dashboard .output-actions button");
        waitFor("document.querySelector('.project-grid')", "Project list did not open");
        assertEquals("true", evaluate(app, """
            (() => {
              const python = [...document.querySelectorAll('.project-grid article')]
                .find(row => row.querySelector('.project-path').textContent.startsWith('python'));
              if (!python) return false;
              python.querySelector('.primary-button').click();
              return true;
            })()
            """));
        String input = "android-" + SystemClock.elapsedRealtime();
        String expected = JSONObject.quote("START " + input.toUpperCase(java.util.Locale.ROOT) + "\n");
        fill(".pane-composer .source-editor", "import time\nprint('START', input().upper(), flush=True)\n"
            + "time.sleep(25)\nprint('unexpected completion')\n");
        click(".project-editor summary");
        fill(".project-inputs textarea", input + "\n");
        fill(".project-inputs input[type=number]", "30000");
        click(".pane-composer button.primary-button");
        waitFor("document.querySelector('.workbench [data-status=JOB_STATUS_RUNNING]')", "Python did not start");
        String id = jobId(SUMMARY);
        assertNotEquals(verifiedId, id);
        app.moveToState(Lifecycle.State.CREATED);
        app.moveToState(Lifecycle.State.RESUMED);
        recreate();
        openOutput(id);
        // The Python gateway streams flushed output. The Go API commits
        // stdout only after the worker exits, including after cancellation.
        if (before != null) waitFor(outputIs(expected), "No flushed output while running");
        click(".workbench .task-summary .primary-button");
        waitForStopped(expected);
        recreate();
        waitFor("document.querySelector('.execution-check [data-result=passed]')", "Check did not recover");
        assertEquals(verified, evaluate(app, "document.querySelector('.check-detail code').textContent"));
        openOutput(id);
        waitForStopped(expected);
        JSONArray jobs = new JSONArray(evaluate(app, "JSON.parse(localStorage.getItem(" + JSONObject.quote(history) + "))"));
        assertEquals(2, jobs.length());
        assertEquals(id, jobs.getJSONObject(0).getString("jobId"));
        assertEquals(verifiedId, jobs.getJSONObject(1).getString("jobId"));
        assertFalse(jobs.getJSONObject(0).has("stdout"));
        if (before != null) {
            JSONObject after = catalogCounters();
            assertNotNull(after);
            assertEquals("Reconnection replayed a run", before.getInt("submissions") + 2, after.getInt("submissions"));
            assertEquals("Reconnection replayed a cancel", before.getInt("cancellations") + 1, after.getInt("cancellations"));
            assertTrue("No remote output read", after.getInt("reads") > before.getInt("reads"));
        }
    }

    @Test public void savedDeviceControlsUpdateTokenAndRemoveDevice() throws Exception {
        connect();
        click(VERIFY);
        waitFor("document.querySelector('.execution-check [data-result=passed]')", "Missing test job");
        assertEquals("1", evaluate(app, "JSON.parse(localStorage.getItem(" + JSONObject.quote(history) + ")).length"));
        call(app, "Capacitor.Plugins.Credentials.set({key:" + JSONObject.quote(key) + ",value:'expired-test-value'})");
        recreate();
        waitFor("document.querySelector('.connection-badge[data-status=needs_token]')", "Expired credential was not rejected");
        click(".manage-device");
        click(".saved-device .remove-device:first-child");
        assertEquals("\"\"", evaluate(app, "document.querySelector('input[type=password]').value"));
        assertEquals("true", evaluate(app, "document.querySelector('input[inputmode=url]').value === " + JSONObject.quote(gateway)));
        saveToken();
        // The dashboard appears only after the asynchronous Keystore commit.
        assertTrue("Replacement token was not committed", call(app,
            "Capacitor.Plugins.Credentials.get({key:" + JSONObject.quote(key) + "}).then(r => ({matches:r.value === "
            + JSONObject.quote(token) + "}))").getBoolean("matches"));
        recreate();
        waitFor("document.querySelector('.execution-check [data-result=passed]')", "Saved credential did not restore history");
        click(".manage-device");
        click(".saved-device .remove-device:last-child");
        waitFor("!document.querySelector('.saved-device') && document.querySelector('.form-panel button[type=submit]:enabled')",
            "Device removal never finished");
        assertEquals("\"[]\"", evaluate(app, "localStorage.getItem('sandkasten.devices')"));
        assertEquals("null", evaluate(app, "localStorage.getItem(" + JSONObject.quote(history) + ")"));
        assertFalse("Encrypted credential still exists", credentials.contains(key));
        recreate();
        assertEquals("null", evaluate(app, "localStorage.getItem(" + JSONObject.quote(history) + ")"));
        assertEquals("0", evaluate(app, "document.querySelectorAll('.device-dashboard').length"));
    }

    private JSONObject catalogCounters() throws Exception {
        JSONObject response = call(app, "Capacitor.Plugins.LanHttp.request({method:'GET',path:'/v1/runtimes',address:"
            + JSONObject.quote(gateway) + ",token:" + JSONObject.quote(token) + "})");
        assertEquals("Test gateway authentication failed", 200, response.getInt("status"));
        return new JSONObject(response.getString("data")).optJSONObject("testCounters");
    }

    private void connect() throws Exception {
        click(".primary-button.full-button");
        fill(".form-panel input[inputmode=url]", gateway);
        fill(".form-panel input[maxlength='64']", "Android live");
        saveToken();
    }

    private void saveToken() throws Exception {
        fill(".form-panel input[type=password]", token);
        click(".form-panel button[type=submit]");
        waitFor("document.querySelector('" + CONNECTED + "') && !document.querySelector('.form-panel')",
            "Device was not saved and connected");
    }

    private void recreate() throws Exception {
        app.recreate();
        awaitBridge(app);
    }

    private void openOutput(String id) throws Exception {
        waitFor("document.querySelector('" + CONNECTED + "')", "Saved device did not reconnect");
        click(".bottom-navigation button:nth-child(2)");
        click(".workbench .pane-tabs button:nth-child(2)");
        assertEquals(id, jobId(SUMMARY));
    }

    private String jobId(String selector) throws Exception {
        waitFor("document.querySelector('" + selector + "')?.dataset.jobId", "Missing job ID");
        String id = evaluate(app, "document.querySelector('" + selector + "').dataset.jobId");
        assertTrue("Empty job ID", id.length() > 2);
        return new JSONArray("[" + id + "]").getString(0);
    }

    private String outputIs(String expected) {
        return "document.querySelector('.workbench .source-output')?.textContent === " + expected;
    }

    private void waitForStopped(String expected) throws Exception {
        waitFor("document.querySelector('.workbench [data-status=JOB_STATUS_CANCELED][data-output-ready=true]') && "
            + outputIs(expected), "Missing final output from the stopped process");
    }

    private void fill(String selector, String value) throws Exception {
        String field = "document.querySelector(" + JSONObject.quote(selector) + ")";
        waitFor(field, "Missing input " + selector);
        assertEquals("Input rejected " + selector, "true", evaluate(app,
            "(() => {const el=" + field + "; el.value=" + JSONObject.quote(value)
                + "; el.dispatchEvent(new Event('input',{bubbles:true}));return true;})()"));
    }

    private void click(String selector) throws Exception {
        String button = "document.querySelector(" + JSONObject.quote(selector) + ")";
        waitFor(button + " && !" + button + ".disabled", "Control did not become available " + selector);
        assertEquals("true", evaluate(app, button + ".click(); true"));
    }

    private void waitFor(String condition, String message) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 30000;
        while (SystemClock.elapsedRealtime() < deadline) {
            if ("true".equals(evaluate(app, "Boolean(" + condition + ")"))) return;
            SystemClock.sleep(100);
        }
        fail(message + " (connection / job / outputReady) " + evaluate(app,
            "[document.querySelector('.connection-badge')?.dataset.status,"
            + "document.querySelector('.task-summary')?.dataset.status,document.querySelector('.task-summary')?.dataset.outputReady]"));
    }
}
