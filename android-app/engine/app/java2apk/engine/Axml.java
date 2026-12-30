package app.java2apk.engine;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;

/** Writes the compiled (binary) AndroidManifest.xml, so no native aapt is needed on the phone. */
final class Axml {
    // attribute names that have framework resource ids come first in the string pool, in this order
    private static final String[] NAMES = {"label", "name", "exported", "configChanges", "versionCode", "versionName",
            "windowSoftInputMode", "minSdkVersion", "targetSdkVersion", "allowBackup",
            "screenOrientation", "usesCleartextTraffic", "icon", "theme", "largeHeap", "extractNativeLibs"};
    private static final int[] IDS = {0x01010001, 0x01010003, 0x01010010, 0x0101001f, 0x0101021b, 0x0101021c,
            0x0101022b, 0x0101020c, 0x01010270, 0x01010280,
            0x0101001e, 0x010104ec, 0x01010002, 0x01010000, 0x0101035a, 0x010104ea};
    private static final String ANDROID = "http://schemas.android.com/apk/res/android";

    private final List<String> strings = new ArrayList<String>();
    private final ByteArrayOutputStream body = new ByteArrayOutputStream();

    private int str(String s) {
        int i = strings.indexOf(s);
        if (i < 0) { strings.add(s); i = strings.size() - 1; }
        return i;
    }

    private static void u16(ByteArrayOutputStream o, int v) { o.write(v); o.write(v >> 8); }
    private static void u32(ByteArrayOutputStream o, int v) { u16(o, v); u16(o, v >> 16); }

    private void node(int type, int... words) {
        u16(body, type);
        u16(body, 16);
        u32(body, 16 + words.length * 4);
        u32(body, 1);
        u32(body, -1);
        for (int w : words) u32(body, w);
    }

    private static Object[] attr(String name, Object value) { return new Object[] {name, value}; }

    private void start(String tag, Object[]... attrs) {
        u16(body, 0x0102);
        u16(body, 16);
        u32(body, 36 + attrs.length * 20);
        u32(body, 1);
        u32(body, -1);
        u32(body, -1);
        u32(body, str(tag));
        u16(body, 20);
        u16(body, 20);
        u16(body, attrs.length);
        u16(body, 0);
        u16(body, 0);
        u16(body, 0);
        for (Object[] a : attrs) {
            String name = (String) a[0];
            Object v = a[1];
            u32(body, name.equals("package") ? -1 : str(ANDROID));
            u32(body, str(name));
            u32(body, v instanceof String ? str((String) v) : -1);
            u16(body, 8);
            body.write(0);
            body.write(v instanceof Ref ? 0x01 : v instanceof String ? 3 : v instanceof Boolean ? 0x12 : 0x10);
            u32(body, v instanceof Ref ? ((Ref) v).id : v instanceof String ? str((String) v) : v instanceof Boolean ? ((Boolean) v ? -1 : 0) : (Integer) v);
        }
    }

    private void end(String tag) { node(0x0103, -1, str(tag)); }

    /** A reference into the resource table. */
    private static final class Ref {
        final int id;
        Ref(int id) { this.id = id; }
    }

    /** internet: needed by online apps and by web apps that load things from the web. icon: resource id, or 0 for none. */
    static byte[] manifest(String pkg, String label, String activity, boolean internet, Options o, int icon) {
        Axml x = new Axml();
        for (String n : NAMES) x.str(n);
        x.node(0x0100, x.str("android"), x.str(ANDROID));
        // attributes must be ordered by resource id
        x.start("manifest", attr("versionCode", o.versionCode), attr("versionName", o.versionName), attr("package", pkg));
        x.start("uses-sdk", attr("minSdkVersion", 26), attr("targetSdkVersion", 34));
        x.end("uses-sdk");
        if (internet) {
            x.start("uses-permission", attr("name", "android.permission.INTERNET"));
            x.end("uses-permission");
        }
        List<Object[]> app = new ArrayList<Object[]>();
        app.add(attr("label", label));
        if (icon != 0) app.add(attr("icon", new Ref(icon)));
        app.add(attr("allowBackup", false));
        if (internet) app.add(attr("usesCleartextTraffic", true));
        x.start("application", app.toArray(new Object[0][]));
        List<Object[]> activityAttrs = new ArrayList<Object[]>();
        activityAttrs.add(attr("name", activity));
        activityAttrs.add(attr("exported", true));
        if (o.orientation >= 0) activityAttrs.add(attr("screenOrientation", o.orientation));
        activityAttrs.add(attr("configChanges", 0x4a0));
        activityAttrs.add(attr("windowSoftInputMode", 0x10));
        x.start("activity", activityAttrs.toArray(new Object[0][]));
        x.start("intent-filter");
        x.start("action", attr("name", "android.intent.action.MAIN"));
        x.end("action");
        x.start("category", attr("name", "android.intent.category.LAUNCHER"));
        x.end("category");
        x.end("intent-filter");
        x.end("activity");
        x.end("application");
        x.end("manifest");
        x.node(0x0101, x.str("android"), x.str(ANDROID));
        return x.finish();
    }

    /** Manifest of an offline Swing app; the settings match the Swing Pack it is made from. */
    static byte[] desktop(String pkg, String label, Options o, int icon) {
        Axml x = new Axml();
        for (String n : NAMES) x.str(n);
        x.node(0x0100, x.str("android"), x.str(ANDROID));
        x.start("manifest", attr("versionCode", o.versionCode), attr("versionName", o.versionName), attr("package", pkg));
        x.start("uses-sdk", attr("minSdkVersion", 26), attr("targetSdkVersion", 28));
        x.end("uses-sdk");
        List<Object[]> app = new ArrayList<Object[]>();
        app.add(attr("theme", new Ref(0x01030129))); // Theme.DeviceDefault.NoActionBar
        app.add(attr("label", label));
        if (icon != 0) app.add(attr("icon", new Ref(icon)));
        app.add(attr("allowBackup", false));
        app.add(attr("largeHeap", true));
        app.add(attr("extractNativeLibs", true));
        x.start("application", app.toArray(new Object[0][]));
        List<Object[]> a = new ArrayList<Object[]>();
        a.add(attr("name", "io.github.xerootg.ghidroid.SwingActivity"));
        a.add(attr("exported", true));
        if (o.orientation >= 0) a.add(attr("screenOrientation", o.orientation));
        a.add(attr("configChanges", 0xfb0));
        a.add(attr("windowSoftInputMode", 0x10));
        x.start("activity", a.toArray(new Object[0][]));
        x.start("intent-filter");
        x.start("action", attr("name", "android.intent.action.MAIN"));
        x.end("action");
        x.start("category", attr("name", "android.intent.category.LAUNCHER"));
        x.end("category");
        x.end("intent-filter");
        x.end("activity");
        x.end("application");
        x.end("manifest");
        x.node(0x0101, x.str("android"), x.str(ANDROID));
        return x.finish();
    }

    private byte[] finish() {
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        int[] offsets = new int[strings.size()];
        for (int i = 0; i < strings.size(); i++) {
            String s = strings.get(i);
            offsets[i] = data.size();
            u16(data, s.length());
            for (int k = 0; k < s.length(); k++) u16(data, s.charAt(k));
            u16(data, 0);
        }
        while (data.size() % 4 != 0) data.write(0);
        int header = 28 + strings.size() * 4;
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        u16(o, 0x0003);
        u16(o, 8);
        u32(o, 8 + header + data.size() + 8 + IDS.length * 4 + body.size());
        u16(o, 0x0001);
        u16(o, 28);
        u32(o, header + data.size());
        u32(o, strings.size());
        u32(o, 0);
        u32(o, 0);
        u32(o, header);
        u32(o, 0);
        for (int off : offsets) u32(o, off);
        byte[] d = data.toByteArray();
        o.write(d, 0, d.length);
        u16(o, 0x0180);
        u16(o, 8);
        u32(o, 8 + IDS.length * 4);
        for (int id : IDS) u32(o, id);
        byte[] b = body.toByteArray();
        o.write(b, 0, b.length);
        return o.toByteArray();
    }
}
