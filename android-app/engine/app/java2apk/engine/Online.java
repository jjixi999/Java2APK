package app.java2apk.engine;

import java.io.*;
import java.util.*;
import java.util.regex.*;
import java.util.zip.*;

/**
 * Online build: compiles a desktop Java project (Swing, AWT, any folder layout) into a JAR, and wraps it in an app
 * that runs it with CheerpJ. The finished app needs the internet. Uploaded code is compiled, never run.
 */
final class Online {
    static final class Result {
        final Map<String, byte[]> assets = new LinkedHashMap<String, byte[]>();
    }

    private static final class Candidate {
        String path, dir, pkg, type, code;
        boolean main;
        int score;
        String fqcn() { return pkg.isEmpty() ? type : pkg + "." + type; }
        Builder.Source source() {
            Builder.Source s = new Builder.Source();
            s.path = (dir + type + ".java");
            s.code = code;
            s.pkg = pkg;
            s.name = type;
            return s;
        }
    }

    private static boolean ignored(String n) {
        return n.matches("(?i)(.*/)?(\\.[^/]*|target|out|build|bin|node_modules|nbproject)/.*")
                || n.matches("(?i)(.*/)?(\\.[^/]*|thumbs\\.db|module-info\\.java)")
                || n.matches("(?i).*\\.(class|zip|rar|7z|exe|iml)");
    }

    private static String first(String regex, String text) {
        Matcher m = Pattern.compile(regex, Pattern.MULTILINE).matcher(text);
        return m.find() ? m.group(1) : null;
    }

    static Result build(Builder builder, Map<String, byte[]> files, String label, File work, Builder.Log log) throws Exception {
        return build(builder, files, label, work, log, false);
    }

    /** offline: lay the program out for the Java runtime inside the APK instead of for CheerpJ. */
    static Result build(Builder builder, Map<String, byte[]> files, String label, File work, Builder.Log log, boolean offline) throws Exception {
        List<Candidate> all = new ArrayList<Candidate>();
        Map<String, byte[]> data = new LinkedHashMap<String, byte[]>();
        List<String> jars = new ArrayList<String>();
        for (Map.Entry<String, byte[]> e : files.entrySet()) {
            String n = e.getKey();
            if (n.toLowerCase(Locale.ROOT).endsWith(".jar") && !n.matches("(.*/)?(target|out|build|dist)/.*")) {
                jars.add(n);
            } else if (ignored(n) || n.toLowerCase(Locale.ROOT).endsWith(".jar")) {
                continue;
            } else if (!n.endsWith(".java")) {
                data.put(n, e.getValue());
            } else {
                Candidate c = new Candidate();
                c.path = n;
                c.dir = n.substring(0, n.lastIndexOf('/') + 1);
                c.code = new String(e.getValue(), "UTF-8");
                if (c.code.startsWith("\ufeff")) c.code = c.code.substring(1);
                // comments and text are removed so they cannot be mistaken for code
                String bare = c.code.replaceAll("\"(\\\\.|[^\"\\\\\n])*+\"|'(\\\\.|[^'\\\\\n])++'|//[^\n]*+|/\\*[\\s\\S]*?\\*/", " ");
                if (bare.contains("import org.junit")) continue;
                String pkg = first("^\\s*package\\s+([\\w.]+)\\s*;", bare);
                c.pkg = pkg == null ? "" : pkg;
                c.type = first("^\\s*public\\s+(?:(?:final|abstract|sealed|non-sealed|strictfp)\\s+)*(?:class|interface|enum|record|@interface)\\s+(\\w+)", bare);
                if (c.type == null) c.type = n.substring(c.dir.length(), n.length() - 5);
                c.main = Pattern.compile("\\bvoid\\s+main\\s*\\(\\s*(final\\s+)?String").matcher(bare).find();
                all.add(c);
            }
        }
        if (all.isEmpty()) throw new Builder.Failed("No .java files found");

        // the same class may exist in several folders: use the copy that sits with the most data files
        Map<String, List<Candidate>> byName = new LinkedHashMap<String, List<Candidate>>();
        for (Candidate c : all) {
            if (!byName.containsKey(c.fqcn())) byName.put(c.fqcn(), new ArrayList<Candidate>());
            byName.get(c.fqcn()).add(c);
        }
        List<Candidate> chosen = new ArrayList<Candidate>();
        for (List<Candidate> copies : byName.values()) {
            for (Candidate c : copies) {
                c.score = 0;
                for (String n : data.keySet()) {
                    boolean mine = n.startsWith(c.dir);
                    for (Candidate other : copies) {
                        if (other.dir.length() > c.dir.length() && other.dir.startsWith(c.dir) && n.startsWith(other.dir)) mine = false;
                    }
                    if (mine) c.score++;
                }
            }
            Candidate best = copies.get(0);
            for (Candidate c : copies) {
                if (c.score > best.score || (c.score == best.score && c.code.length() > best.code.length())) best = c;
            }
            chosen.add(best);
            if (copies.size() > 1) {
                log.line("Found " + copies.size() + " copies of class " + best.type + ". Using " + best.path);
                for (Candidate c : copies) if (c != best) log.line("  skipped " + c.path);
            }
        }

        Candidate main = null;
        int rank = -1;
        for (Candidate c : chosen) {
            if (!c.main) continue;
            int r = c.type.equalsIgnoreCase(label.replace(" ", "")) ? 3 : c.type.equals("Main") ? 2 : c.type.endsWith("App") ? 1 : 0;
            if (r > rank) { main = c; rank = r; }
        }
        if (main == null) throw new Builder.Failed("No static void main(String[]) method found");
        log.line("Main class: " + main.fqcn());

        List<Builder.Source> sources = new ArrayList<Builder.Source>();
        for (Candidate c : chosen) sources.add(c.source());
        Builder.Source launcher = new Builder.Source();
        launcher.path = "J2aLauncher.java";
        launcher.pkg = "";
        launcher.code = builder.template("launcher").replace("%MAIN%", main.fqcn());
        sources.add(launcher);

        List<File> classpath = new ArrayList<File>();
        classpath.add(builder.jdkJar);
        Result result = new Result();
        StringBuilder runPath = new StringBuilder("/app/app.jar");
        for (int i = 0; i < jars.size(); i++) {
            File lib = new File(work, "lib" + i + ".jar");
            try (OutputStream out = new FileOutputStream(lib)) {
                out.write(files.get(jars.get(i)));
            }
            classpath.add(lib);
            result.assets.put((offline ? "lib" : "www/lib") + i + ".jar", files.get(jars.get(i)));
            runPath.append(":/app/lib").append(i).append(".jar");
            log.line("Library: " + jars.get(i));
        }

        log.line("Compiling " + sources.size() + " Java file(s) for Java " + (offline ? "17" : "16"));
        Map<String, byte[]> classes = builder.compile(sources, classpath, offline ? "17" : "16");

        // data files: inside the JAR for getResource(), and copied to the working folder for new File()
        Set<String> roots = new LinkedHashSet<String>();
        for (Candidate c : chosen) {
            String p = c.pkg.isEmpty() ? "" : c.pkg.replace('.', '/') + "/";
            if (c.dir.endsWith(p)) roots.add(c.dir.substring(0, c.dir.length() - p.length()));
        }
        for (String n : data.keySet()) {
            int i = ("/" + n).indexOf("/src/main/resources/");
            if (i >= 0) roots.add(n.substring(0, i + "src/main/resources/".length()));
        }
        Map<String, byte[]> resources = new LinkedHashMap<String, byte[]>();
        for (String root : roots) {
            for (Map.Entry<String, byte[]> e : data.entrySet()) {
                if (e.getKey().startsWith(root)) resources.put(e.getKey().substring(root.length()), e.getValue());
            }
        }
        Map<String, byte[]> working = new LinkedHashMap<String, byte[]>(data);
        for (Map.Entry<String, byte[]> e : data.entrySet()) {
            if (e.getKey().startsWith(main.dir)) working.put(e.getKey().substring(main.dir.length()), e.getValue());
        }

        ByteArrayOutputStream jar = new ByteArrayOutputStream();
        try (ZipOutputStream z = new ZipOutputStream(jar)) {
            for (Map.Entry<String, byte[]> e : classes.entrySet()) Builder.put(z, e.getKey() + ".class", e.getValue());
            StringBuilder list = new StringBuilder();
            int number = 0;
            for (Map.Entry<String, byte[]> e : working.entrySet()) {
                list.append(e.getKey()).append('\n');
                Builder.put(z, "j2a-files/" + number++, e.getValue());
            }
            Builder.put(z, "j2a-files.txt", list.toString().getBytes("UTF-8"));
            for (Map.Entry<String, byte[]> e : resources.entrySet()) {
                if (!e.getKey().startsWith("j2a-files") && !classes.containsKey(e.getKey().replaceAll("\\.class$", ""))) Builder.put(z, e.getKey(), e.getValue());
            }
        }
        if (offline) {
            result.assets.put("app.jar", jar.toByteArray());
            result.assets.put("main.txt", "J2aLauncher".getBytes("UTF-8"));
            return result;
        }
        result.assets.put("www/app.jar", jar.toByteArray());
        result.assets.put("www/index.html", builder.template("swinghtml").replace("%CLASSPATH%", runPath).getBytes("UTF-8"));
        return result;
    }
}
