package app.java2apk.engine;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.*;

/** A tiny HTTP server bound to this device only. Every request needs the secret token. */
public final class Server {
    public static final int MAX_UPLOAD = 20 * 1024 * 1024;

    public static final class Job {
        public final int id;
        public final String name;
        public final File apk;
        public volatile String state = "BUILDING";
        public volatile String appId;
        final StringBuffer log = new StringBuffer();
        Job(int id, String name, File apk) { this.id = id; this.name = name; this.apk = apk; }
    }

    private final Builder builder;
    private final File dir;
    private final String page;
    private final String token;
    private final ServerSocket socket;
    private final ExecutorService clients = Executors.newFixedThreadPool(4);
    // compiling recurses deeply; a phone's default thread stack is small
    private final ExecutorService builds = Executors.newSingleThreadExecutor(new ThreadFactory() {
        public Thread newThread(Runnable r) {
            return new Thread(null, r, "build", 16L * 1024 * 1024);
        }
    });
    private final Map<Integer, Job> jobs = new ConcurrentHashMap<Integer, Job>();
    private int nextId;
    private volatile byte[] icon; // for the next build

    public Server(Builder builder, File dir, String page) throws IOException {
        this.builder = builder;
        this.dir = dir;
        this.page = page;
        delete(dir);
        dir.mkdirs();
        byte[] random = new byte[24];
        new SecureRandom().nextBytes(random);
        StringBuilder b = new StringBuilder();
        for (byte x : random) b.append(String.format("%02x", x & 255));
        token = b.toString();
        socket = new ServerSocket(0, 20, InetAddress.getByName("127.0.0.1"));
        Thread accept = new Thread(new Runnable() {
            public void run() {
                while (!socket.isClosed()) {
                    try {
                        final Socket client = socket.accept();
                        clients.execute(new Runnable() { public void run() { handle(client); } });
                    } catch (IOException e) {
                        // closed by stop()
                    }
                }
            }
        });
        accept.setDaemon(true);
        accept.start();
    }

    public String url() { return "http://127.0.0.1:" + socket.getLocalPort() + "/?t=" + token; }
    public int port() { return socket.getLocalPort(); }
    public Job job(int id) { return jobs.get(id); }

    public void stop() {
        try { socket.close(); } catch (IOException ignored) { }
        clients.shutdownNow();
        builds.shutdown();
    }

    private static void delete(File f) {
        File[] children = f.listFiles();
        if (children != null) for (File c : children) delete(c);
        f.delete();
    }

    private static String readLine(InputStream in) throws IOException {
        StringBuilder b = new StringBuilder();
        for (int c; (c = in.read()) >= 0 && c != '\n'; ) {
            if (c != '\r') b.append((char) c);
            if (b.length() > 4096) throw new IOException("header too long");
        }
        return b.toString();
    }

    private void handle(Socket client) {
        try (Socket s = client) {
            s.setSoTimeout(30000);
            InputStream in = new BufferedInputStream(s.getInputStream());
            String[] request = readLine(in).split(" ");
            if (request.length < 2) return;
            Map<String, String> headers = new HashMap<String, String>();
            for (String line; !(line = readLine(in)).isEmpty(); ) {
                int i = line.indexOf(':');
                if (i > 0) headers.put(line.substring(0, i).toLowerCase(Locale.ROOT), line.substring(i + 1).trim());
                if (headers.size() > 60) return;
            }
            URI uri = new URI(request[1]);
            Map<String, String> query = new HashMap<String, String>();
            if (uri.getRawQuery() != null) {
                for (String pair : uri.getRawQuery().split("&")) {
                    int i = pair.indexOf('=');
                    if (i > 0) query.put(pair.substring(0, i), URLDecoder.decode(pair.substring(i + 1), "UTF-8"));
                }
            }
            String given = headers.containsKey("x-token") ? headers.get("x-token") : query.get("t");
            OutputStream out = s.getOutputStream();
            if (!("127.0.0.1:" + port()).equals(headers.get("host")) || given == null
                    || !MessageDigest.isEqual(given.getBytes("UTF-8"), token.getBytes("UTF-8"))) {
                send(out, 403, "text/plain", "Forbidden".getBytes("UTF-8"));
                return;
            }
            String path = uri.getPath();
            if (request[0].equals("GET") && path.equals("/")) {
                send(out, 200, "text/html; charset=utf-8", page.getBytes(StandardCharsets.UTF_8));
            } else if (request[0].equals("POST") && path.equals("/build") && headers.containsKey("x-token")) {
                build(in, out, headers, query.get("name"), "online".equals(query.get("mode")), query);
            } else if (request[0].equals("POST") && path.equals("/icon") && headers.containsKey("x-token")) {
                icon(in, out, headers);
            } else if (request[0].equals("GET") && path.equals("/status")) {
                Job j = find(query.get("id"));
                if (j == null) send(out, 404, "text/plain", "Not found".getBytes("UTF-8"));
                else json(out, 200, "{\"id\":" + j.id + ",\"state\":" + quote(j.state) + ",\"log\":" + quote(j.log.toString()) + "}");
            } else {
                send(out, 404, "text/plain", "Not found".getBytes("UTF-8"));
            }
        } catch (Exception ignored) {
            // a broken request only affects its own connection
        }
    }

    private Job find(String id) {
        return id != null && id.matches("\\d{1,6}") ? jobs.get(Integer.parseInt(id)) : null;
    }

    /** An empty body clears the icon. */
    private void icon(InputStream in, OutputStream out, Map<String, String> headers) throws IOException {
        String declared = headers.get("content-length");
        if (declared == null || !declared.matches("\\d{1,7}") || Integer.parseInt(declared) > 1024 * 1024) {
            json(out, 413, "{\"error\":\"The icon must be 1 MB or smaller\"}");
            return;
        }
        byte[] body = new byte[Integer.parseInt(declared)];
        new DataInputStream(in).readFully(body);
        if (body.length > 0 && !Options.isIcon(body)) {
            json(out, 400, "{\"error\":\"The icon must be a square PNG, 48 to 1024 pixels\"}");
            return;
        }
        icon = body.length == 0 ? null : body;
        json(out, 200, "{\"ok\":true}");
    }

    private void build(InputStream in, OutputStream out, Map<String, String> headers, final String name, final boolean online, Map<String, String> query) throws IOException {
        if (name == null || name.length() > 120 || name.contains("/") || name.contains("\\")) {
            json(out, 400, "{\"error\":\"Bad file name\"}");
            return;
        }
        String declared = headers.get("content-length");
        if (declared == null || !declared.matches("\\d{1,9}") || Integer.parseInt(declared) > MAX_UPLOAD) {
            json(out, 413, "{\"error\":\"File must be 20 MB or smaller\"}");
            return;
        }
        final byte[] body = new byte[Integer.parseInt(declared)];
        new DataInputStream(in).readFully(body);
        final Options options;
        try {
            options = Options.from(query, icon);
        } catch (Builder.Failed e) {
            json(out, 400, "{\"error\":" + quote(e.getMessage()) + "}");
            return;
        }
        final Job job;
        synchronized (this) {
            for (Job j : jobs.values()) {
                if (j.state.equals("BUILDING")) {
                    json(out, 409, "{\"error\":\"A build is already running\"}");
                    return;
                }
            }
            int id = ++nextId;
            job = new Job(id, name, new File(dir, id + ".apk"));
            jobs.put(id, job);
        }
        builds.execute(new Runnable() {
            public void run() {
                File work = new File(dir, "work");
                delete(work);
                work.mkdirs();
                try {
                    job.appId = builder.build(name, body, work, job.apk, new Builder.Log() {
                        public void line(String text) { job.log.append(text).append('\n'); }
                    }, online, options);
                    job.state = "SUCCESS";
                } catch (Builder.Failed e) {
                    job.log.append(e.getMessage()).append('\n');
                    job.state = "FAILED";
                } catch (Throwable e) {
                    job.log.append("Build failed: ").append(e).append('\n');
                    StackTraceElement[] trace = e.getStackTrace();
                    for (int i = 0; i < trace.length && i < 8; i++) job.log.append("  at ").append(trace[i]).append('\n');
                    job.state = "FAILED";
                } finally {
                    delete(work);
                }
            }
        });
        json(out, 202, "{\"id\":" + job.id + "}");
    }

    private static String quote(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') b.append('\\').append(c);
            else if (c < 32) b.append(String.format("\\u%04x", (int) c));
            else b.append(c);
        }
        return b.append('"').toString();
    }

    private static void json(OutputStream out, int status, String body) throws IOException {
        send(out, status, "application/json", body.getBytes(StandardCharsets.UTF_8));
    }

    private static void send(OutputStream out, int status, String type, byte[] body) throws IOException {
        String head = "HTTP/1.1 " + status + " X\r\nContent-Type: " + type + "\r\nContent-Length: " + body.length
                + "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }
}
