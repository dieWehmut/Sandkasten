package dev.diewehmut.companion;

import static dev.diewehmut.companion.GithubUpdater.*;
import static org.junit.Assert.*;

import java.net.URI;
import org.junit.Test;

public class SandkastenCompanionTest {
    private static final String PACKAGE = "dev.sandkasten.mobile";
    private static final String FILE = "Sandkasten-Android.apk";
    private static final String URL = "https://github.com/dieWehmut/Sandkasten/releases/download/android-v1.0.2/" + FILE;

    @Test public void directedDiscoveryAcceptsPrivateIpsWithoutCredentialsOrPaths() {
        assertEquals("10.1.2.3", DeviceDiscovery.parseHint("http://10.1.2.3:18082/"));
        assertEquals("192.168.1.5", DeviceDiscovery.parseHint("192.168.1.5"));
        for (String value : new String[]{"http://token@10.1.2.3", "10.1.2.3?token=a", "10.1.2.3/path",
                "10.01.2.3", "10.1.2.3:65536", "8.8.8.8", "http://example.org"}) {
            assertNull(value, DeviceDiscovery.parseHint(value));
        }
    }

    @Test public void onlyAcceptsNewerMatchingSandkastenApks() throws Exception {
        assertEquals(10001, versionCode("android-v1.0.1"));
        Release release = new Release("android-v1.0.2", 10002, FILE, URL, 100);
        Apk current = new Apk(PACKAGE, "1.0.1", 10001, "fixture");
        Apk next = new Apk(PACKAGE, "1.0.2", 10002, "fixture");
        verify(release, current, next);
        assertThrows(UpdateException.class, () -> verify(release, next, next));
        for (Apk invalid : new Apk[]{new Apk(PACKAGE, "1.0.2", 10002, "other"),
                new Apk("dev.other", "1.0.2", 10002, "fixture"), new Apk(PACKAGE, "1.0.3", 10003, "fixture")}) {
            assertThrows(UpdateException.class, () -> verify(release, current, invalid));
        }
    }

    @Test public void rejectsUntrustedUpdateRedirectsAndUnrelatedChecksums() throws Exception {
        for (String url : new String[]{"http://github.com/file", "https://github.com.example.org/file", "https://github.com@other.org/file"}) {
            assertThrows(UpdateException.class, () -> redirect(URI.create(URL), url));
        }
        String digest = "ab".repeat(32);
        assertEquals(32, checksum(digest + "  " + FILE + "\n", FILE).length);
        assertThrows(UpdateException.class, () -> checksum(digest + "  other.apk\n", FILE));
    }
}
