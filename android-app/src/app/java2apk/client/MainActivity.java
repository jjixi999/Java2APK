package app.java2apk.client;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.Toast;
import app.java2apk.engine.Builder;
import app.java2apk.engine.Server;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends Activity {
    private static final int PICK = 1;
    private static final int SAVE = 2;
    private static final String INSTALL_RESULT = "app.java2apk.INSTALL_RESULT";
    // static: the server survives the screen being recreated
    private static Server server;
    private static boolean recording;

    private LinearLayout root;
    private WebView web;
    private ValueCallback<Uri[]> picker;
    private File saving;
    private boolean starting;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        recordCrashes();
        root = new LinearLayout(this);
        root.setBackgroundColor(0xff03001a);
        root.setFitsSystemWindows(true);
        getWindow().setStatusBarColor(0xff03001a);
        getWindow().setNavigationBarColor(0xff03001a);
        web = createWebView();
        root.addView(web, new LinearLayout.LayoutParams(-1, -1));
        setContentView(root);
        showPage();
        showLastCrash();
        if (state != null && state.getString("saving") != null) saving = new File(state.getString("saving"));
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        if (saving != null) state.putString("saving", saving.getPath());
    }

    private File crashFile() {
        return new File(getFilesDir(), "crash.txt");
    }

    /** If the app ever closes by itself, keep the reason so it can be shown next time. */
    private void recordCrashes() {
        final File file = crashFile();
        final Thread.UncaughtExceptionHandler next = Thread.getDefaultUncaughtExceptionHandler();
        if (recording) return;
        recording = true;
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            public void uncaughtException(Thread thread, Throwable e) {
                try (PrintWriter out = new PrintWriter(file)) {
                    e.printStackTrace(out);
                } catch (Throwable ignored) {
                    // nothing else can be done while crashing
                }
                if (next != null) next.uncaughtException(thread, e);
            }
        });
    }

    private void showLastCrash() {
        File file = crashFile();
        if (!file.exists()) return;
        try (InputStream in = new FileInputStream(file)) {
            String text = new String(Builder.readAll(in), "UTF-8");
            new AlertDialog.Builder(this).setTitle("The app closed last time. Screenshot this:")
                    .setMessage(text.length() > 1500 ? text.substring(0, 1500) : text).setPositiveButton("OK", null).show();
        } catch (Exception e) {
            toast("Could not read the last error");
        }
        file.delete();
    }

    private void startServer() {
        if (starting) return;
        starting = true;
        status("Starting server…");
        new Thread(new Runnable() {
            public void run() {
                try {
                    final Server s = create();
                    runOnUiThread(new Runnable() {
                        public void run() {
                            starting = false;
                            server = s;
                            showPage();
                        }
                    });
                } catch (final Exception e) {
                    runOnUiThread(new Runnable() {
                        public void run() {
                            starting = false;
                            status("Could not start: " + e);
                        }
                    });
                }
            }
        }).start();
    }

    private void status(String text) {
        web.evaluateJavascript("setStatus(" + org.json.JSONObject.quote(text) + ")", null);
    }

    private String asset(String name) throws Exception {
        try (InputStream in = getAssets().open(name)) {
            return new String(Builder.readAll(in), "UTF-8");
        }
    }

    /** Copies a packaged file to storage, unpacking ".xz" ones. Done again after each app update. */
    private File unpack(String name) throws Exception {
        File file = new File(getFilesDir(), name);
        File mark = new File(getFilesDir(), name + ".stamp");
        long updated = getPackageManager().getPackageInfo(getPackageName(), 0).lastUpdateTime;
        if (!file.exists() || mark.lastModified() != updated) {
            File part = new File(getFilesDir(), name + ".part");
            boolean xz = name.endsWith(".jar");
            try (InputStream in = xz ? new org.tukaani.xz.XZInputStream(getAssets().open(name + ".xz")) : getAssets().open(name);
                 OutputStream out = new FileOutputStream(part)) {
                copy(in, out);
            }
            if (!part.renameTo(file)) throw new Exception("Not enough storage");
            new FileOutputStream(mark).close();
            mark.setLastModified(updated);
        }
        return file;
    }

    /** The Java runtime that offline Swing apps carry. It runs on 64-bit ARM only. */
    private File swingRuntime() {
        if (!java.util.Arrays.asList(android.os.Build.SUPPORTED_ABIS).contains("arm64-v8a")) {
            throw new IllegalStateException("Offline Swing apps need a 64-bit ARM phone, and this one is not.");
        }
        try {
            return unpack("swing.zip");
        } catch (Exception e) {
            throw new IllegalStateException("Could not unpack the Swing runtime: " + e.getMessage() + ". Free some storage and try again.");
        }
    }

    private Server create() throws Exception {
        File jar = unpack("android.jar");
        File desktopJava = unpack("jdk.jar");
        // each phone gets its own signing key, held by Android's keystore
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias("apk-signer")) {
            KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder("apk-signer", KeyProperties.PURPOSE_SIGN)
                    .setKeySize(2048)
                    .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA512)
                    .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1)
                    .build());
            generator.generateKeyPair();
        }
        Map<String, String> templates = new HashMap<String, String>();
        templates.put("console", asset("console.java.txt"));
        templates.put("web", asset("web.java.txt"));
        templates.put("swing", asset("J2aMainActivity.java.txt"));
        templates.put("swinghtml", asset("index.html.txt"));
        templates.put("launcher", asset("J2aLauncher.java.txt"));
        Builder builder = new Builder(jar, templates, (PrivateKey) store.getKey("apk-signer", null),
                (X509Certificate) store.getCertificate("apk-signer"));
        builder.online(desktopJava);
        builder.swingPack(new Builder.SwingPack() {
            public File apk() {
                return swingRuntime();
            }
        });
        try (InputStream table = getAssets().open("icon.arsc")) {
            builder.icons(Builder.readAll(table), Integer.decode(asset("icon.id").trim()));
        }
        return new Server(builder, new File(getCacheDir(), "builds"), asset("page.html"));
    }

    /** The same page serves both states; without a server it shows the Start button. */
    private void showPage() {
        if (server != null) {
            web.loadUrl(server.url());
            return;
        }
        try {
            web.loadDataWithBaseURL(null, asset("page.html"), "text/html", "utf-8", null);
        } catch (Exception e) {
            toast("Could not open the screen: " + e.getMessage());
        }
    }

    private WebView createWebView() {
        final WebView web = new WebView(this);
        web.setBackgroundColor(0xff03001a);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                Uri uri = Uri.parse(url);
                if ("j2a".equals(uri.getScheme())) {
                    if ("toggle".equals(uri.getHost())) toggleServer();
                    else action(uri.getHost(), uri.getLastPathSegment());
                }
                return true; // the page never navigates anywhere else
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (picker != null) picker.onReceiveValue(null);
                picker = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                // the icon box asks for pictures only; the project box takes any file
                String[] types = params.getAcceptTypes();
                intent.setType(types.length > 0 && types[0].startsWith("image/") ? "image/*" : "*/*");
                startActivityForResult(intent, PICK);
                return true;
            }
        });
        return web;
    }

    private void toggleServer() {
        if (server == null) {
            startServer();
        } else {
            server.stop();
            server = null;
            showPage();
        }
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    private static void copy(InputStream in, OutputStream out) throws Exception {
        byte[] buffer = new byte[65536];
        for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
    }

    private void action(String what, String id) {
        Server.Job job = server == null || id == null || !id.matches("\\d{1,6}") ? null : server.job(Integer.parseInt(id));
        if (job == null || !"SUCCESS".equals(job.state)) {
            toast("That build is no longer available");
        } else if ("save".equals(what)) {
            saving = job.apk;
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/vnd.android.package-archive");
            intent.putExtra(Intent.EXTRA_TITLE, job.name.replaceAll("\\.(zip|java)$", "") + ".apk");
            startActivityForResult(intent, SAVE);
        } else if ("install".equals(what)) {
            install(job.apk);
        }
    }

    /** Android always asks the user to confirm before anything is installed. */
    private void install(File apk) {
        try {
            PackageInstaller installer = getPackageManager().getPackageInstaller();
            int id = installer.createSession(new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL));
            try (PackageInstaller.Session session = installer.openSession(id)) {
                try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("app.apk", 0, apk.length())) {
                    copy(in, out);
                    session.fsync(out);
                }
                Intent result = new Intent(this, MainActivity.class).setAction(INSTALL_RESULT);
                int mutable = android.os.Build.VERSION.SDK_INT >= 31 ? 0x02000000 : 0;
                session.commit(PendingIntent.getActivity(this, id, result, PendingIntent.FLAG_UPDATE_CURRENT | mutable).getIntentSender());
            }
        } catch (Exception e) {
            toast("Install failed: " + e.getMessage());
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (!INSTALL_RESULT.equals(intent.getAction())) return;
        int code = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (code == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            startActivity((Intent) intent.getParcelableExtra(Intent.EXTRA_INTENT));
        } else {
            toast(code == PackageInstaller.STATUS_SUCCESS ? "App installed" : "Not installed: " + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (request == PICK && picker != null) {
            picker.onReceiveValue(uri == null ? null : new Uri[] {uri});
            picker = null;
        } else if (request == SAVE && uri != null && saving != null) {
            try (InputStream in = new FileInputStream(saving); OutputStream out = getContentResolver().openOutputStream(uri)) {
                copy(in, out);
                toast("APK saved");
            } catch (Exception e) {
                toast("Could not save: " + e.getMessage());
            }
        }
    }
}
