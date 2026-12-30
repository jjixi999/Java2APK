package app.java2apk.engine;

import java.util.Map;
import java.util.regex.Pattern;

/** What the person typed about the finished app. Every field is optional and validated here. */
public final class Options {
    public String name = "";
    public String packageName = "";
    public String versionName = "1.0";
    public int versionCode = 1;
    /** -1 automatic, 1 portrait, 0 landscape (the values Android uses). */
    public int orientation = -1;
    public boolean internet;
    public byte[] icon;

    private static final Pattern PACKAGE = Pattern.compile("[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+");
    private static final Pattern RESERVED = Pattern.compile("(^|\\.)(abstract|assert|boolean|break|byte|case|catch|char|class|const|continue|default|do|double|else|enum|extends|final|finally|float|for|goto|if|implements|import|instanceof|int|interface|long|native|new|package|private|protected|public|return|short|static|strictfp|super|switch|synchronized|this|throw|throws|transient|try|void|volatile|while|true|false|null)(\\.|$)");

    static Options from(Map<String, String> query, byte[] icon) throws Builder.Failed {
        Options o = new Options();
        o.icon = icon;
        o.name = get(query, "app", "").trim();
        if (o.name.length() > 40) throw new Builder.Failed("The app name is too long (40 characters at most)");
        o.packageName = get(query, "pkg", "").trim();
        if (!o.packageName.isEmpty() && (o.packageName.length() > 100 || !PACKAGE.matcher(o.packageName).matches() || RESERVED.matcher(o.packageName).find())) {
            throw new Builder.Failed("Package name must look like com.example.myapp (small letters, no Java keywords)");
        }
        o.versionName = get(query, "vn", "1.0").trim();
        if (!o.versionName.matches("[0-9A-Za-z][0-9A-Za-z._-]{0,29}")) throw new Builder.Failed("Version name can only use letters, numbers, dots and dashes");
        String code = get(query, "vc", "1").trim();
        if (!code.matches("[1-9][0-9]{0,8}")) throw new Builder.Failed("Version code must be a whole number from 1");
        o.versionCode = Integer.parseInt(code);
        String turn = get(query, "or", "auto");
        o.orientation = turn.equals("portrait") ? 1 : turn.equals("landscape") ? 0 : -1;
        o.internet = "1".equals(query.get("net"));
        return o;
    }

    private static String get(Map<String, String> m, String key, String fallback) {
        String v = m.get(key);
        return v == null || v.isEmpty() ? fallback : v;
    }

    /** A square PNG between 48 and 1024 pixels. */
    static boolean isIcon(byte[] b) {
        if (b.length < 33 || (b[0] & 255) != 0x89 || b[1] != 'P' || b[2] != 'N' || b[3] != 'G' || b[12] != 'I' || b[13] != 'H') return false;
        int w = java.nio.ByteBuffer.wrap(b, 16, 4).getInt();
        int h = java.nio.ByteBuffer.wrap(b, 20, 4).getInt();
        return w == h && w >= 48 && w <= 1024;
    }
}
