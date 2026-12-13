package dev.sandkasten.mobile;

final class DebugPlugins {
    static void register(MainActivity activity) {
        activity.registerPlugin(LanHttpPlugin.class);
    }
}
