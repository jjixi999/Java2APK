package app.java2apk.engine;

import com.android.apksig.ApkSigner;
import com.android.dx.cf.direct.DirectClassFile;
import com.android.dx.cf.direct.StdAttributeFactory;
import com.android.dx.command.dexer.DxContext;
import com.android.dx.dex.DexOptions;
import com.android.dx.dex.cf.CfOptions;
import com.android.dx.dex.cf.CfTranslator;
import com.android.dx.dex.code.PositionList;
import com.android.dx.dex.file.DexFile;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.*;
import java.util.regex.*;
import java.util.zip.*;
import org.eclipse.jdt.core.compiler.CategorizedProblem;
import org.eclipse.jdt.internal.compiler.*;
import org.eclipse.jdt.internal.compiler.batch.CompilationUnit;
import org.eclipse.jdt.internal.compiler.classfmt.ClassFileReader;
import org.eclipse.jdt.internal.compiler.env.*;
import org.eclipse.jdt.internal.compiler.impl.CompilerOptions;
import org.eclipse.jdt.internal.compiler.problem.DefaultProblemFactory;

/** Turns a .java file or project ZIP into a signed APK. Pure Java: compiles only, never runs uploaded code. */
public final class Builder {
    public static final class Failed extends Exception {
        Failed(String message) { super(message); }
    }

    public interface Log {
        void line(String text);
    }

    private static final long MAX_UNPACKED = 60L * 1024 * 1024;

    private final File androidJar;
    private final Map<String, String> templates;
    private final PrivateKey key;
    private final X509Certificate cert;

    public Builder(File androidJar, Map<String, String> templates, PrivateKey key, X509Certificate cert) {
        this.androidJar = androidJar;
        this.templates = templates;
        this.key = key;
        this.cert = cert;
    }

    File jdkJar;

    private byte[] iconTable;
    private int iconId;

    /** A resource table with one drawable, made when this app was built; lets built apps have an icon. */
    public void icons(byte[] resourceTable, int id) {
        iconTable = resourceTable;
        iconId = id;
    }

    /** Writes the manifest and, with an icon, the resource table. The table goes first so it is 4-byte aligned. */
    private void head(ZipOutputStream z, String appId, String label, String activity, boolean internet, Options o) throws IOException {
        put(z, "AndroidManifest.xml", Axml.manifest(appId, label, activity, internet, o, writeIcon(z, o)));
    }

    private int writeIcon(ZipOutputStream z, Options o) throws IOException {
        int icon = o.icon != null && iconTable != null ? iconId : 0;
        if (icon != 0) {
            ZipEntry e = new ZipEntry("resources.arsc");
            CRC32 crc = new CRC32();
            crc.update(iconTable);
            e.setMethod(ZipEntry.STORED);
            e.setSize(iconTable.length);
            e.setCrc(crc.getValue());
            z.putNextEntry(e);
            z.write(iconTable);
            z.closeEntry();
            put(z, "res/drawable/j2a_icon.png", o.icon);
        }
        return icon;
    }

    /** Looks up the Swing Pack APK. Throws IllegalStateException with a reason when it cannot be used. */
    public interface SwingPack {
        File apk();
    }

    private SwingPack swingPack;

    /** Asked at every build, so a pack installed while the server runs is found. */
    public void swingPack(SwingPack packApk) {
        swingPack = packApk;
    }

    /** Desktop Java class signatures; turns the online build on. */
    public void online(File desktopJavaJar) {
        jdkJar = desktopJavaJar;
    }

    String template(String name) {
        return templates.get(name);
    }

    public static Map<String, byte[]> readZip(InputStream in, long limit) throws IOException {
        Map<String, byte[]> files = new LinkedHashMap<String, byte[]>();
        long total = 0;
        try (ZipInputStream z = new ZipInputStream(in)) {
            byte[] buf = new byte[65536];
            for (ZipEntry e; (e = z.getNextEntry()) != null; ) {
                if (e.isDirectory()) continue;
                String n = e.getName();
                if (n.startsWith("/") || n.contains("\\") || Arrays.asList(n.split("/")).contains("..")) throw new IOException("Unsafe path in ZIP");
                ByteArrayOutputStream o = new ByteArrayOutputStream();
                for (int r; (r = z.read(buf)) > 0; ) {
                    total += r;
                    if (total > limit) throw new IOException("The project is too large to build on a phone");
                    o.write(buf, 0, r);
                }
                if (files.size() >= 20000) throw new IOException("Too many files in ZIP");
                files.put(n, o.toByteArray());
            }
        }
        return files;
    }

    static void put(ZipOutputStream z, String name, byte[] data) throws IOException {
        z.putNextEntry(new ZipEntry(name));
        z.write(data);
        z.closeEntry();
    }

    private static Map<String, byte[]> load(String fileName, byte[] upload) throws IOException, Failed {
        Map<String, byte[]> files = new LinkedHashMap<String, byte[]>();
        if (fileName.toLowerCase(Locale.ROOT).endsWith(".java")) {
            files.put(fileName, upload);
        } else if (fileName.toLowerCase(Locale.ROOT).endsWith(".zip")) {
            if (upload.length < 4 || upload[0] != 'P' || upload[1] != 'K') throw new Failed("This is not a ZIP file");
            files = readZip(new ByteArrayInputStream(upload), MAX_UNPACKED);
        } else {
            throw new Failed("Choose a .java file or a .zip project");
        }
        for (Iterator<String> it = files.keySet().iterator(); it.hasNext(); ) {
            if (it.next().startsWith("__MACOSX/")) it.remove();
        }
        if (files.isEmpty()) throw new Failed("The archive is empty");
        // strip a single wrapping folder
        String first = files.keySet().iterator().next();
        int slash = first.indexOf('/');
        if (slash < 0) return files;
        String root = first.substring(0, slash + 1);
        for (String n : files.keySet()) if (!n.startsWith(root)) return files;
        Map<String, byte[]> stripped = new LinkedHashMap<String, byte[]>();
        for (Map.Entry<String, byte[]> e : files.entrySet()) stripped.put(e.getKey().substring(root.length()), e.getValue());
        return stripped;
    }

    static final class Source {
        String path, code, pkg, name;
        boolean activity, main;
        String fqcn() { return pkg.isEmpty() ? name : pkg + "." + name; }
    }

    private static String find(String regex, String text) {
        Matcher m = Pattern.compile(regex, Pattern.MULTILINE).matcher(text);
        return m.find() ? m.group(1) : null;
    }

    private static String label(String fileName) {
        String label = fileName.replaceAll("\\.(zip|java)$", "").replaceAll("[^A-Za-z0-9 _-]", " ").trim();
        if (label.isEmpty()) label = "My App";
        return label.length() > 30 ? label.substring(0, 30) : label;
    }

    private static String appId(String label) {
        return "app.java2apk.p" + label.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]", "");
    }

    /** Offline build. Returns the package name of the finished app. */
    public String build(String fileName, byte[] upload, File work, File apk, Log log) throws Exception {
        return build(fileName, upload, work, apk, log, false);
    }

    public String build(String fileName, byte[] upload, File work, File apk, Log log, boolean online) throws Exception {
        return build(fileName, upload, work, apk, log, online, new Options());
    }

    public String build(String fileName, byte[] upload, File work, File apk, Log log, boolean online, Options options) throws Exception {
        log.line("Reading " + fileName);
        Map<String, byte[]> files = load(fileName, upload);
        if (online) return buildOnline(fileName, files, work, apk, log, options);
        if (isDesktop(files)) return buildDesktop(fileName, files, work, apk, log, options);
        List<Source> sources = new ArrayList<Source>();
        String webRoot = null;
        for (String candidate : new String[] {"assets/www/", "www/", ""}) {
            if (webRoot == null && files.containsKey(candidate + "index.html")) webRoot = candidate;
        }
        for (Map.Entry<String, byte[]> e : files.entrySet()) {
            String n = e.getKey();
            if (n.matches("(settings|build)\\.gradle(\\.kts)?")) throw new Failed("Gradle projects cannot be built offline. Choose Online build.");
            if (n.startsWith("res/") || n.startsWith("app/src/main/res/")) throw new Failed("Android resource folders (res/) cannot be built on the phone. Create your screen in Java code.");
            if (n.endsWith(".jar") || n.endsWith(".aar")) throw new Failed("External libraries (JAR/AAR) are not supported offline");
            if (!n.endsWith(".java")) continue;
            Source s = new Source();
            s.path = n;
            s.code = new String(e.getValue(), StandardCharsets.UTF_8);
            if (s.code.startsWith("\ufeff")) s.code = s.code.substring(1);
            String bare = s.code.replaceAll("(?s)/\\*.*?\\*/|//[^\n]*", "");
            s.name = n.substring(n.lastIndexOf('/') + 1, n.length() - 5);
            String pkg = find("^\\s*package\\s+([\\w.]+)\\s*;", bare);
            s.pkg = pkg == null ? "" : pkg;
            s.activity = Pattern.compile("class\\s+" + Pattern.quote(s.name) + "\\b[^{]*extends\\s+(android\\.app\\.)?Activity\\b").matcher(bare).find();
            s.main = Pattern.compile("\\bstatic\\s+(public\\s+)?void\\s+main\\s*\\(").matcher(bare).find();
            sources.add(s);
        }
        if (webRoot == null && sources.isEmpty()) throw new Failed("No .java files or index.html found");

        String label = options.name.isEmpty() ? label(fileName) : options.name;
        String appId = options.packageName.isEmpty() ? appId(label(fileName)) : options.packageName;

        String activity = appId + ".J2aMainActivity";
        String wrapper = null;
        if (webRoot != null) {
            wrapper = templates.get("web").replace("%PKG%", appId);
        } else {
            Source launcher = null;
            for (Source s : sources) if (s.activity && launcher == null) launcher = s;
            for (Source s : sources) if (s.main && launcher == null) launcher = s;
            if (launcher == null) throw new Failed("No Activity class or static void main(String[]) method found");
            if (launcher.pkg.isEmpty()) {
                for (Source s : sources) {
                    if (!s.pkg.isEmpty()) throw new Failed("Give your main class a package line");
                }
                // same line as the first line of code, so error line numbers stay correct
                for (Source s : sources) { s.code = "package " + appId + "; " + s.code; s.pkg = appId; }
            }
            if (launcher.activity) activity = launcher.fqcn();
            else wrapper = templates.get("console").replace("%PKG%", appId).replace("%MAIN%", launcher.fqcn());
        }
        if (wrapper != null) {
            Source s = new Source();
            s.path = "J2aMainActivity.java";
            s.code = wrapper;
            sources.add(s);
        }

        log.line("Compiling " + sources.size() + " Java file(s)");
        Map<String, byte[]> classes = Desugar.run(compile(sources, Collections.singletonList(androidJar), "1.8"));

        log.line("Converting to DEX");
        byte[] dex = dex(classes);

        log.line("Packaging");
        File unsigned = new File(work, "unsigned.apk");
        try (ZipOutputStream z = new ZipOutputStream(new FileOutputStream(unsigned))) {
            head(z, appId, label, activity, webRoot != null && options.internet, options);
            put(z, "classes.dex", dex);
            if (webRoot != null) {
                for (Map.Entry<String, byte[]> e : files.entrySet()) {
                    String n = e.getKey();
                    if (n.startsWith(webRoot) && !n.endsWith(".java")) put(z, "assets/www/" + n.substring(webRoot.length()), e.getValue());
                }
            }
        }

        sign(unsigned, apk, log);
        return appId;
    }

    /** A Swing/AWT program: some file uses desktop windows and none uses Android classes. */
    static boolean isDesktop(Map<String, byte[]> files) {
        boolean desktop = false;
        for (Map.Entry<String, byte[]> e : files.entrySet()) {
            if (!e.getKey().endsWith(".java")) continue;
            String bare = new String(e.getValue(), StandardCharsets.UTF_8).replaceAll("//[^\n]*+|/\\*[\\s\\S]*?\\*/", " ");
            if (Pattern.compile("\\bimport\\s+android\\.").matcher(bare).find()) return false;
            if (Pattern.compile("\\b(javax\\.swing|java\\.awt)\\.").matcher(bare).find()) desktop = true;
        }
        return desktop;
    }

    /** The window size the program asks for, as "width height"; "0 0" if it does not say. */
    static String designSize(Map<String, byte[]> files) {
        int w = 0, h = 0;
        Pattern size = Pattern.compile("(?:\\bsetSize\\s*\\(|\\bset(?:Preferred|Minimum)Size\\s*\\(\\s*new\\s+(?:java\\.awt\\.)?Dimension\\s*\\()\\s*(\\d{2,4})\\s*,\\s*(\\d{2,4})\\s*\\)");
        for (Map.Entry<String, byte[]> e : files.entrySet()) {
            if (!e.getKey().endsWith(".java")) continue;
            Matcher m = size.matcher(new String(e.getValue(), StandardCharsets.UTF_8));
            while (m.find()) {
                int x = Integer.parseInt(m.group(1)), y = Integer.parseInt(m.group(2));
                if (x < 200 || y < 150 || x > 2400 || y > 2400) continue; // a button or panel, not a window
                w = Math.max(w, x);
                h = Math.max(h, y);
            }
        }
        return w + " " + h;
    }

    /** Offline build of a desktop program: the Swing Pack's Java runtime plus the compiled project. */
    private String buildDesktop(String fileName, Map<String, byte[]> files, File work, File apk, Log log, Options options) throws Exception {
        if (jdkJar == null) throw new Failed("Offline Swing build is not available");
        File packApk;
        try {
            if (swingPack == null) throw new IllegalStateException("Offline Swing build is not available");
            packApk = swingPack.apk();
        } catch (IllegalStateException e) {
            throw new Failed("This is a Swing/AWT program. " + e.getMessage() + " Or choose Online build.");
        }
        String label = options.name.isEmpty() ? label(fileName) : options.name;
        String appId = options.packageName.isEmpty() ? appId(label(fileName)) : options.packageName;
        log.line("Offline Swing build: the finished app works without internet");
        Online.Result program = Online.build(this, files, label, work, log, true);
        String size = designSize(files);
        program.assets.put("size.txt", size.getBytes("UTF-8"));
        String[] wh = size.split(" ");
        if (options.orientation < 0 && Integer.parseInt(wh[0]) > Integer.parseInt(wh[1])) options.orientation = 0;

        log.line("Adding the Java runtime (this takes a moment)");
        File unsigned = new File(work, "unsigned.apk");
        try (ZipFile pack = new ZipFile(packApk); ZipOutputStream z = new ZipOutputStream(new BufferedOutputStream(new FileOutputStream(unsigned)))) {
            headDesktop(z, appId, label, options);
            boolean runtime = false;
            for (Enumeration<? extends ZipEntry> all = pack.entries(); all.hasMoreElements(); ) {
                ZipEntry in = all.nextElement();
                String n = in.getName();
                if (!(n.equals("classes.dex") || n.startsWith("lib/") || n.equals("assets/runtime.zip.xz"))) continue;
                ZipEntry out = new ZipEntry(n);
                if (in.getMethod() == ZipEntry.STORED) {
                    out.setMethod(ZipEntry.STORED);
                    out.setSize(in.getSize());
                    out.setCompressedSize(in.getSize());
                    out.setCrc(in.getCrc());
                }
                z.putNextEntry(out);
                try (InputStream data = pack.getInputStream(in)) {
                    byte[] buf = new byte[65536];
                    for (int r; (r = data.read(buf)) > 0; ) z.write(buf, 0, r);
                }
                z.closeEntry();
                runtime |= n.equals("assets/runtime.zip.xz");
            }
            if (!runtime) throw new Failed("The Swing Pack is damaged or out of date. Install it again.");
            for (Map.Entry<String, byte[]> e : program.assets.entrySet()) put(z, "assets/" + e.getKey(), e.getValue());
        }
        sign(unsigned, apk, log);
        return appId;
    }

    private void headDesktop(ZipOutputStream z, String appId, String label, Options o) throws IOException {
        int icon = writeIcon(z, o);
        put(z, "AndroidManifest.xml", Axml.desktop(appId, label, o, icon));
    }

    private void sign(File unsigned, File apk, Log log) throws Exception {
        log.line("Signing");
        ApkSigner.SignerConfig signer = new ApkSigner.SignerConfig.Builder("app", key, Collections.singletonList(cert)).build();
        new ApkSigner.Builder(Collections.singletonList(signer)).setInputApk(unsigned).setOutputApk(apk)
                .setMinSdkVersion(26).setV1SigningEnabled(false).setV2SigningEnabled(true).build().sign();
        log.line("Done");
    }

    private String buildOnline(String fileName, Map<String, byte[]> files, File work, File apk, Log log, Options options) throws Exception {
        if (jdkJar == null) throw new Failed("Online build is not available");
        String label = options.name.isEmpty() ? label(fileName) : options.name;
        String appId = options.packageName.isEmpty() ? appId(label(fileName)) : options.packageName;
        log.line("Online build: the finished app needs mobile data or Wi-Fi");
        Online.Result online = Online.build(this, files, label, work, log);

        Source wrapper = new Source();
        wrapper.path = "J2aMainActivity.java";
        wrapper.pkg = appId;
        wrapper.code = template("swing").replace("%PKG%", appId).replace("%PORT%", "" + (20000 + (appId.hashCode() & 0x7fffffff) % 20000));
        log.line("Converting to DEX");
        byte[] dex = dex(Desugar.run(compile(Collections.singletonList(wrapper), Collections.singletonList(androidJar), "1.8")));

        log.line("Packaging");
        File unsigned = new File(work, "unsigned.apk");
        try (ZipOutputStream z = new ZipOutputStream(new FileOutputStream(unsigned))) {
            head(z, appId, label, appId + ".J2aMainActivity", true, options);
            put(z, "classes.dex", dex);
            for (Map.Entry<String, byte[]> e : online.assets.entrySet()) put(z, "assets/" + e.getKey(), e.getValue());
        }
        sign(unsigned, apk, log);
        return appId;
    }

    /** In memory on purpose: dx's command-line front end walks folders, which failed on a real phone. */
    private static byte[] dex(Map<String, byte[]> classes) throws IOException {
        DexOptions dexOptions = new DexOptions();
        dexOptions.minSdkVersion = 26;
        CfOptions cfOptions = new CfOptions();
        cfOptions.positionInfo = PositionList.LINES;
        cfOptions.localInfo = false;
        DxContext context = new DxContext();
        DexFile dexFile = new DexFile(dexOptions);
        for (Map.Entry<String, byte[]> e : classes.entrySet()) {
            DirectClassFile parsed = new DirectClassFile(e.getValue(), e.getKey() + ".class", false);
            parsed.setAttributeFactory(StdAttributeFactory.THE_ONE);
            parsed.getMagic();
            dexFile.add(CfTranslator.translate(context, parsed, e.getValue(), cfOptions, dexOptions, dexFile));
        }
        return dexFile.toDex(null, false);
    }

    public static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        for (int r; (r = in.read(buf)) > 0; ) o.write(buf, 0, r);
        return o.toByteArray();
    }

    Map<String, byte[]> compile(List<Source> sources, List<File> classpath, String version) throws Exception {
        final Map<String, byte[]> classes = new LinkedHashMap<String, byte[]>();
        final StringBuilder errors = new StringBuilder();
        final Set<String> packages = new HashSet<String>();
        final List<ZipFile> jars = new ArrayList<ZipFile>();
        try {
            for (File file : classpath) {
                ZipFile jar = new ZipFile(file);
                jars.add(jar);
                for (Enumeration<? extends ZipEntry> e = jar.entries(); e.hasMoreElements(); ) {
                    String n = e.nextElement().getName();
                    for (int i = n.lastIndexOf('/'); i > 0; i = n.lastIndexOf('/', i - 1)) packages.add(n.substring(0, i));
                }
            }
            for (Source s : sources) {
                for (String p = s.pkg == null ? "" : s.pkg.replace('.', '/'); !p.isEmpty(); p = p.substring(0, Math.max(p.lastIndexOf('/'), 0))) packages.add(p);
            }
            INameEnvironment names = new INameEnvironment() {
                private NameEnvironmentAnswer answer(String name) {
                    for (ZipFile jar : jars) {
                        ZipEntry entry = jar.getEntry(name + ".class");
                        if (entry == null) continue;
                        try (InputStream in = jar.getInputStream(entry)) {
                            return new NameEnvironmentAnswer(new ClassFileReader(readAll(in), name.toCharArray()), null);
                        } catch (Exception ex) {
                            throw new IllegalStateException(ex);
                        }
                    }
                    return null;
                }
                private String join(char[][] parts) {
                    StringBuilder b = new StringBuilder();
                    for (char[] p : parts) b.append(b.length() > 0 ? "/" : "").append(p);
                    return b.toString();
                }
                public NameEnvironmentAnswer findType(char[][] compound) { return answer(join(compound)); }
                public NameEnvironmentAnswer findType(char[] type, char[][] pkg) {
                    return answer(pkg.length == 0 ? new String(type) : join(pkg) + "/" + new String(type));
                }
                public boolean isPackage(char[][] parent, char[] name) {
                    String p = parent == null || parent.length == 0 ? new String(name) : join(parent) + "/" + new String(name);
                    return packages.contains(p);
                }
                public void cleanup() { }
            };
            Map<String, String> options = new HashMap<String, String>();
            options.put(CompilerOptions.OPTION_Source, version);
            options.put(CompilerOptions.OPTION_Compliance, version);
            options.put(CompilerOptions.OPTION_TargetPlatform, version);
            options.put(CompilerOptions.OPTION_Encoding, "UTF-8");
            options.put(CompilerOptions.OPTION_LineNumberAttribute, CompilerOptions.GENERATE);
            options.put(CompilerOptions.OPTION_Process_Annotations, CompilerOptions.DISABLED);
            ICompilationUnit[] units = new ICompilationUnit[sources.size()];
            for (int i = 0; i < units.length; i++) units[i] = new CompilationUnit(sources.get(i).code.toCharArray(), sources.get(i).path, "UTF-8");
            ICompilerRequestor requestor = new ICompilerRequestor() {
                public void acceptResult(CompilationResult result) {
                    CategorizedProblem[] problems = result.getErrors();
                    if (problems != null) {
                        for (CategorizedProblem p : problems) {
                            if (errors.length() < 6000) errors.append(new String(p.getOriginatingFileName())).append(" line ").append(p.getSourceLineNumber()).append(": ").append(p.getMessage()).append('\n');
                        }
                    }
                    for (org.eclipse.jdt.internal.compiler.ClassFile c : result.getClassFiles()) {
                        StringBuilder n = new StringBuilder();
                        for (char[] part : c.getCompoundName()) n.append(n.length() > 0 ? "/" : "").append(part);
                        classes.put(n.toString(), c.getBytes());
                    }
                }
            };
            new org.eclipse.jdt.internal.compiler.Compiler(names, DefaultErrorHandlingPolicies.proceedWithAllProblems(),
                    new CompilerOptions(options), requestor, new DefaultProblemFactory(Locale.ENGLISH)).compile(units);
        } finally {
            for (ZipFile jar : jars) jar.close();
        }
        if (errors.length() > 0) {
            if (version.equals("1.8") && errors.toString().matches("(?s).*(java\\.util\\.stream|java\\.util\\.function|java\\.time|stream\\(\\)|forEach\\().*")) {
                errors.append("Note: Streams, java.util.function, java.time and forEach are not available in this builder. Use loops.\n");
            }
            throw new Failed("Your code has errors:\n" + errors);
        }
        return classes;
    }
}
