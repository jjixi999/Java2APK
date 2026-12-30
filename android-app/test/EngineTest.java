import app.java2apk.engine.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.security.cert.X509Certificate;
import java.util.*;
import java.util.zip.*;

/** Runs the phone's engine and server on a desktop JVM. args: android.jar assetsDir outDir keystore (password in KEYSTORE_PASSWORD) */
public class EngineTest {
    static Server server;
    static String token;
    static int failures;

    static void check(boolean ok, String what) {
        System.out.println((ok ? "ok   " : "FAIL ") + what);
        if (!ok) failures++;
    }

    static String[] http(String method, String path, byte[] body, boolean auth) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL("http://127.0.0.1:" + server.port() + path).openConnection();
        c.setRequestMethod(method);
        if (auth) c.setRequestProperty("X-Token", token);
        if (body != null) {
            c.setDoOutput(true);
            c.getOutputStream().write(body);
        }
        int code = c.getResponseCode();
        InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream();
        return new String[] {"" + code, new String(Builder.readAll(in), "UTF-8")};
    }

    static Server.Job build(String name, byte[] data) throws Exception {
        String[] r = http("POST", "/build?name=" + URLEncoder.encode(name, "UTF-8"), data, true);
        if (!r[0].equals("202")) throw new IllegalStateException(r[0] + r[1]);
        Server.Job job = server.job(Integer.parseInt(r[1].replaceAll("\\D", "")));
        while (job.state.equals("BUILDING")) Thread.sleep(100);
        if (job.state.equals("FAILED") && !name.contains("bad") && !name.contains("evil")) System.out.println(http("GET", "/status?id=" + job.id, null, true)[1]);
        return job;
    }

    static Server.Job online(String name, byte[] data) throws Exception {
        String[] r = http("POST", "/build?mode=online&name=" + URLEncoder.encode(name, "UTF-8"), data, true);
        Server.Job job = server.job(Integer.parseInt(r[1].replaceAll("\\D", "")));
        while (job.state.equals("BUILDING")) Thread.sleep(100);
        System.out.println(http("GET", "/status?id=" + job.id, null, true)[1].replace("\\u000a", "\n     "));
        return job;
    }

    static byte[] zip(String... pairs) throws Exception {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        try (ZipOutputStream z = new ZipOutputStream(o)) {
            for (int i = 0; i < pairs.length; i += 2) {
                z.putNextEntry(new ZipEntry(pairs[i]));
                z.write(pairs[i + 1].getBytes("UTF-8"));
            }
        }
        return o.toByteArray();
    }

    public static void main(String[] args) throws Exception {
        File assets = new File(args[1]), out = new File(args[2]);
        char[] password = System.getenv("KEYSTORE_PASSWORD").toCharArray();
        KeyStore store = KeyStore.getInstance("PKCS12");
        try (InputStream in = new FileInputStream(args[3])) { store.load(in, password); }
        Map<String, String> templates = new HashMap<String, String>();
        templates.put("console", new String(Files.readAllBytes(new File(assets, "console.java.txt").toPath()), "UTF-8"));
        templates.put("web", new String(Files.readAllBytes(new File(assets, "web.java.txt").toPath()), "UTF-8"));
        Builder builder = new Builder(new File(args[0]), templates, (PrivateKey) store.getKey("app", password), (X509Certificate) store.getCertificate("app"));
        templates.put("swing", new String(Files.readAllBytes(new File(assets, "J2aMainActivity.java.txt").toPath()), "UTF-8"));
        templates.put("swinghtml", new String(Files.readAllBytes(new File(assets, "index.html.txt").toPath()), "UTF-8"));
        templates.put("launcher", new String(Files.readAllBytes(new File(assets, "J2aLauncher.java.txt").toPath()), "UTF-8"));
        builder.online(new File(assets, "jdk.jar"));
        builder.icons(Files.readAllBytes(new File(assets, "icon.arsc").toPath()), Integer.decode(new String(Files.readAllBytes(new File(assets, "icon.id").toPath()), "UTF-8").trim()));
        server = new Server(builder, new File(out, "builds"), "<p>page</p>");
        token = server.url().substring(server.url().indexOf("t=") + 2);

        check(http("GET", "/", null, false)[0].equals("403"), "no token is refused");
        check(http("GET", "/?t=wrong", null, false)[0].equals("403"), "wrong token is refused");
        check(http("GET", "/?t=" + token, null, false)[0].equals("200"), "page loads with token");
        check(http("POST", "/build?name=A.java&t=" + token, "x".getBytes(), false)[0].equals("404"), "build needs the token header");

        String hello = "import java.util.*;\npublic class Main {\n  interface Op { int run(int a, int b); }\n"
                + "  public static void main(String[] args) {\n    Op add = (a, b) -> a + b;\n"
                + "    List<String> names = Arrays.asList(\"b\", \"a\");\n"
                + "    Collections.sort(names, String::compareTo);\n    System.out.println(add.run(2, 3) + \" \" + names);\n"
                + "    Scanner in = new Scanner(System.in);\n    switch (in.nextLine()) { case \"x\": System.out.println(new Inner().secret()); break; default: break; }\n  }\n"
                + "  static class Inner { private String secret() { return \"s\"; } }\n}\n";
        Server.Job job = build("Main.java", hello.getBytes("UTF-8"));
        check(job.state.equals("SUCCESS"), "single .java with lambdas, method references, Scanner");
        if (job.apk.exists()) Files.copy(job.apk.toPath(), new File(out, "console.apk").toPath(), StandardCopyOption.REPLACE_EXISTING);
        else System.out.println(http("GET", "/status?id=" + job.id, null, true)[1]);

        job = build("Screen.zip", zip("p/src/demo/A.java", "package demo; import android.app.Activity; import android.os.Bundle; import android.widget.Button;\npublic class A extends Activity { int n; protected void onCreate(Bundle b) { super.onCreate(b); Button x = new Button(this); x.setOnClickListener(v -> x.setText(\"n=\" + (++n))); setContentView(x); } }"));
        check(job.state.equals("SUCCESS"), "ZIP with an Activity");
        if (job.apk.exists()) Files.copy(job.apk.toPath(), new File(out, "activity.apk").toPath(), StandardCopyOption.REPLACE_EXISTING);

        job = build("Web.zip", zip("index.html", "<h1>Hi</h1>", "app.js", "1"));
        check(job.state.equals("SUCCESS"), "web project ZIP");
        if (job.apk.exists()) Files.copy(job.apk.toPath(), new File(out, "web.apk").toPath(), StandardCopyOption.REPLACE_EXISTING);

        byte[] png = Files.readAllBytes(new File(System.getenv("ICON")).toPath());
        check(http("POST", "/icon", "<svg/>".getBytes(), true)[0].equals("400"), "non-PNG icon refused");
        check(http("POST", "/icon", png, false)[0].equals("403"), "icon needs the token");
        check(http("POST", "/icon", png, true)[0].equals("200"), "icon accepted");
        check(http("POST", "/build?name=Web.zip&pkg=Bad.Name", zip("index.html", "x"), true)[0].equals("400"), "bad package name refused");
        String[] r = http("POST", "/build?name=Web.zip&app=My%20Caf%C3%A9&pkg=com.example.cafe&vn=2.5&vc=9&or=landscape&net=1", zip("index.html", "<h1>Hi</h1>"), true);
        check(r[0].equals("202"), "build with app details starts " + r[1]);
        job = server.job(Integer.parseInt(r[1].replaceAll("\\D", "")));
        while (job.state.equals("BUILDING")) Thread.sleep(100);
        check(job.state.equals("SUCCESS"), "build with name, package, version, orientation, icon, internet");
        if (job.apk.exists()) Files.copy(job.apk.toPath(), new File(out, "details.apk").toPath(), StandardCopyOption.REPLACE_EXISTING);
        check(http("POST", "/icon", new byte[0], true)[0].equals("200"), "icon cleared");

        job = build("Main.java", "public class Main { public static void main(String[] a) { oops } }".getBytes());
        String status = http("GET", "/status?id=" + job.id, null, true)[1];
        check(job.state.equals("FAILED") && status.contains("Main.java line 1"), "compile error is reported with its line: " + status);
        check(build("Main.java", "import javax.swing.JFrame; public class Main { public static void main(String[] a){} }".getBytes()).state.equals("FAILED"), "Swing without the pack is refused");
        builder.swingPack(() -> new File(System.getenv("PACK")));
        job = build("Main.java", "import javax.swing.*; public class Main { public static void main(String[] a){ JFrame f = new JFrame(); f.setSize(800, 600); f.setVisible(true); } }".getBytes());
        check(job.state.equals("SUCCESS"), "offline Swing build");
        if (job.apk.exists()) Files.copy(job.apk.toPath(), new File(out, "desktop.apk").toPath(), StandardCopyOption.REPLACE_EXISTING);
        check(build("bad.zip", "not a zip".getBytes()).state.equals("FAILED"), "non-ZIP refused");
        check(build("evil.zip", zip("../Main.java", "class Main {}")).state.equals("FAILED"), "path traversal refused");
        check(!new File(out, "builds/work").exists(), "work folder cleaned");
        job = build("Main.java", "import java.util.stream.*; public class Main { public static void main(String[] a){} }".getBytes());
        check(job.state.equals("FAILED") && http("GET", "/status?id=" + job.id, null, true)[1].contains("Use loops"), "Streams explained");
        job = online("Deep.zip", zip("x/src/main/java/a/b/Main.java", "package a.b; import javax.swing.*; public class Main { record P(String n){} public static void main(String[] s){ var f = new JFrame(new P(\"hi\").n()); switch (s.length) { case 0 -> f.setVisible(true); default -> {} } Runnable r = () -> f.pack(); r.run(); } }",
                "x/src/main/resources/q.txt", "1", "x/readme.md", "r"));
        check(job.state.equals("SUCCESS"), "online: Swing Maven layout with Java 17 syntax");
        if (job.apk.exists()) Files.copy(job.apk.toPath(), new File(out, "swing.apk").toPath(), StandardCopyOption.REPLACE_EXISTING);
        check(online("Main.java", "public class Main { int x; }".getBytes()).state.equals("FAILED"), "online: no main method is explained");
        for (int i = 4; i < args.length; i++) {
            Server.Job real = build(new File(args[i]).getName(), Files.readAllBytes(new File(args[i]).toPath()));
            System.out.println(http("GET", "/status?id=" + real.id, null, true)[1]);
            check(real.state.equals("SUCCESS"), "offline build of " + new File(args[i]).getName());
            if (real.apk.exists()) Files.copy(real.apk.toPath(), new File(out, "real" + i + ".apk").toPath(), StandardCopyOption.REPLACE_EXISTING);
        }
        for (int i = 4; i < args.length; i++) {
            Server.Job desktop = online(new File(args[i]).getName(), Files.readAllBytes(new File(args[i]).toPath()));
            check(desktop.state.equals("SUCCESS"), "online build of " + new File(args[i]).getName());
            if (desktop.apk.exists()) Files.copy(desktop.apk.toPath(), new File(out, "online" + i + ".apk").toPath(), StandardCopyOption.REPLACE_EXISTING);
        }
        for (int i = 4; i < args.length; i++) {
            File source = new File(args[i]);
            Server.Job mine = build(source.getName(), Files.readAllBytes(source.toPath()));
            check(mine.state.equals("SUCCESS"), "extra file " + source.getName());
        }
        server.stop();
        System.out.println(failures + " failure(s)");
        System.exit(failures == 0 ? 0 : 1);
    }
}
