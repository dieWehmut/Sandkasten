package dev.sandkasten.mobile;

final class LanPlugins {
    static void register(MainActivity activity) {
        activity.registerPlugin(LanHttpPlugin.class);
    }
}
