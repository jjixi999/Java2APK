// Runs one Swing program on the Android build of OpenJDK. Uses libghidroid.so and the AWT toolkit
// from Ghidra for Android (https://github.com/xerootg/ghidra-android).
package io.github.xerootg.ghidroid;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.system.Os;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.inputmethod.BaseInputConnection;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

public final class SwingActivity extends Activity implements SurfaceHolder.Callback, Native.Host {
    private static final int RESIZE = 8, REDRAW = 10, KEY_DOWN = 5, KEY_UP = 6, TYPED = 7,
            DOWN = 20, MOVE = 21, UP = 22, CANCEL = 23, SCROLL = 24;
    private static boolean started;      // a process can only start Java once
    private static boolean windowShown;

    private Screen screen;
    private TextView status;
    private LinearLayout panel;
    private File log;
    private float scale = 1;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        log = new File(getFilesDir(), "java.log");
        FrameLayout root = new FrameLayout(this);
        screen = new Screen();
        screen.getHolder().addCallback(this);
        root.addView(screen);

        status = new TextView(this);
        status.setTextColor(Color.WHITE);
        status.setTextSize(13);
        status.setPadding(32, 32, 32, 32);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(status);
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackgroundColor(0xF0202030);
        Button copy = new Button(this);
        copy.setText("Copy this text");
        copy.setOnClickListener(v -> ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE))
                .setPrimaryClip(ClipData.newPlainText("log", status.getText())));
        panel.addView(copy);
        panel.addView(scroll);
        root.addView(panel);

        Button keys = new Button(this);
        keys.setText("\u2328");
        keys.setAlpha(0.45f);
        keys.setPadding(0, 0, 0, 0);
        keys.setOnClickListener(v -> keyboard(true));
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(dp(44), dp(36));
        lp.gravity = android.view.Gravity.BOTTOM | android.view.Gravity.RIGHT;
        root.addView(keys, lp);
        Button add = new Button(this);
        add.setText("\uD83D\uDCC2");
        add.setAlpha(0.45f);
        add.setPadding(0, 0, 0, 0);
        add.setOnClickListener(v -> {
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType("*/*");
            startActivityForResult(pick, 1);
        });
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(dp(44), dp(36));
        at.gravity = android.view.Gravity.BOTTOM | android.view.Gravity.LEFT;
        root.addView(add, at);
        setContentView(root);
        Native.setHost(this);
        panel.setVisibility(windowShown ? View.GONE : View.VISIBLE);
        status.setText("Preparing Java (the first start takes a while)...");
    }

    /** Copies a phone file into the program's folder, where its file chooser can open it. */
    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != 1 || result != RESULT_OK || data == null || data.getData() == null) {
            return;
        }
        android.net.Uri uri = data.getData();
        String name = "imported-file";
        try (android.database.Cursor c = getContentResolver().query(uri,
                new String[] {android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) {
                name = c.getString(0);
            }
        }
        name = new File(name.replace('/', '_')).getName();
        if (name.equals(".") || name.equals("..")) {
            name = "imported-file";
        }
        File home = new File(getFilesDir(), "home");
        home.mkdirs();
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            copy(in, new File(home, name));
            android.widget.Toast.makeText(this, name + " added. Open it from the program's file window.", 1).show();
        } catch (Exception e) {
            android.widget.Toast.makeText(this, "Could not add the file", 1).show();
        }
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void start(final int w, final int h) {
        started = true;
        new Thread(() -> {
            try {
                install();
                String previous = log.isFile() && !new File(getFilesDir(), "ok").exists() ? read(log) : "";
                if (!previous.isEmpty()) {
                    log.renameTo(new File(getFilesDir(), "previous.log"));
                    say("The last start did not show a window. Its log:\n" + previous + "\n\nTrying again...");
                } else {
                    say("Starting Java...");
                }
                new File(getFilesDir(), "ok").delete();
                launch(w, h);
                screen.postDelayed(() -> {
                    if (!windowShown) {
                        panel.setVisibility(View.VISIBLE);
                        status.setText("No window yet. Java log:\n\n" + read(log));
                    }
                }, 30000);
            } catch (Throwable e) {
                say("Failed: " + android.util.Log.getStackTraceString(e));
            }
        }).start();
    }

    private String asset(String name) {
        try (InputStream in = getAssets().open(name)) {
            byte[] b = new byte[64];
            int n = in.read(b);
            return n > 0 ? new String(b, 0, n) : "";
        } catch (IOException e) {
            return "";
        }
    }

    private void launch(int w, int h) {
        File files = getFilesDir();
        File jre = new File(files, "jre"), fonts = new File(files, "fonts"), home = new File(files, "home");
        home.mkdirs();
        String lib = getApplicationInfo().nativeLibraryDir;
        List<String> a = new ArrayList<>();
        a.add("java");
        a.add("-Xmx256m");
        a.add("-Xss4m");
        a.add("-XX:+UseSerialGC");
        a.add("-Xshare:off");
        a.add("--patch-module");
        a.add("java.desktop=" + new File(files, "toolkit.jar"));
        a.add("-Dghidroid.backend=android:" + lib + "/libghidroid.so");
        a.add("-Dcacio.managed.screensize=" + w + "x" + h);
        a.add("-Dghidroid.fonts=" + fonts);
        a.add("-Dghidroid.defaultFont=" + new File(fonts, "DejaVuSans.ttf"));
        a.add("-Dsun.awt.fontconfig=" + new File(files, "fontconfig.properties"));
        a.add("-Djava.awt.headless=false");
        a.add("-Dfile.encoding=UTF8");
        a.add("-Duser.home=" + home);
        a.add("-Duser.dir=" + home);
        a.add("-Djava.io.tmpdir=" + getCacheDir());
        a.add("-Djdk.lang.Process.launchMechanism=FORK");
        a.add("-Dsun.java2d.opengl=false");
        a.add("-Dsun.java2d.xrender=false");
        a.add("-Dsun.java2d.pmoffscreen=false");
        a.add("-Dawt.useSystemAAFontSettings=on");
        a.add("-cp");
        StringBuilder path = new StringBuilder(new File(files, "app.jar").getPath());
        for (int i = 0; new File(files, "lib" + i + ".jar").isFile(); i++) {
            path.append(':').append(new File(files, "lib" + i + ".jar").getPath());
        }
        a.add(path.toString());
        a.add(read(new File(files, "main.txt")).trim());
        try {
            Os.setenv("HOME", home.getPath(), true);
            Os.setenv("JAVA_HOME", jre.getPath(), true);
        } catch (Exception ignored) {
        }
        Native.launchJvm(a.toArray(new String[0]), jre.getPath(), log.getPath());
    }

    private void install() throws IOException {
        File files = getFilesDir();
        String stamp;
        try {
            stamp = String.valueOf(getPackageManager().getPackageInfo(getPackageName(), 0).lastUpdateTime);
        } catch (Exception e) {
            throw new IOException(e);
        }
        File mark = new File(files, "installed");
        if (mark.isFile() && read(mark).equals(stamp)) {
            return;
        }
        try (ZipInputStream zip = new ZipInputStream(
                new org.tukaani.xz.XZInputStream(getAssets().open("runtime.zip.xz")))) {
            String root = files.getCanonicalPath() + File.separator;
            for (ZipEntry e = zip.getNextEntry(); e != null; e = zip.getNextEntry()) {
                File out = new File(files, e.getName());
                if (!out.getCanonicalPath().startsWith(root) || e.isDirectory()) {
                    continue;
                }
                out.getParentFile().mkdirs();
                copy(zip, out);
            }
        }
        // the program itself: app.jar, main.txt and any library jars
        for (String name : getAssets().list("")) {
            if (name.equals("app.jar") || name.equals("main.txt") || name.matches("lib[0-9]+\\.jar")) {
                try (InputStream in = getAssets().open(name)) {
                    copy(in, new File(files, name));
                }
            }
        }
        try (InputStream in = new FileInputStream(getApplicationInfo().nativeLibraryDir + "/libawt_xawt.so")) {
            copy(in, new File(files, "jre/lib/libawt_xawt.so"));
        }
        String map = read(new File(files, "fontconfig.properties.in"));
        try (OutputStream o = new FileOutputStream(new File(files, "fontconfig.properties"))) {
            o.write(map.replace("@FONTS@", new File(files, "fonts").getPath()).getBytes("UTF-8"));
        }
        try (OutputStream o = new FileOutputStream(mark)) {
            o.write(stamp.getBytes("UTF-8"));
        }
    }

    private static void copy(InputStream in, File out) throws IOException {
        try (OutputStream o = new FileOutputStream(out)) {
            byte[] b = new byte[65536];
            for (int n; (n = in.read(b)) > 0; ) {
                o.write(b, 0, n);
            }
        }
    }

    private static String read(File f) {
        try (InputStream in = new FileInputStream(f)) {
            java.io.ByteArrayOutputStream o = new java.io.ByteArrayOutputStream();
            byte[] b = new byte[4096];
            for (int n; (n = in.read(b)) > 0; ) {
                o.write(b, 0, n);
            }
            String s = o.toString("UTF-8");
            return s.length() > 20000 ? s.substring(s.length() - 20000) : s;
        } catch (IOException e) {
            return "";
        }
    }

    private void say(final String text) {
        runOnUiThread(() -> status.setText(text));
    }

    // ---- the screen ----

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        android.util.DisplayMetrics m = getResources().getDisplayMetrics();
        scale = Math.max(1f, Math.min(m.widthPixels, m.heightPixels) / 420f);
        // zoom out when the program's window is bigger than the phone's desktop
        String[] size = asset("size.txt").trim().split(" ");
        if (size.length == 2 && !size[0].equals("0")) {
            float fit = Math.min(width / (Integer.parseInt(size[0]) + 8f), height / (Integer.parseInt(size[1]) + 30f));
            scale = Math.max(0.4f, Math.min(scale, fit));
        }
        int w = Math.round(width / scale), h = Math.round(height / scale);
        Native.setSurface(holder.getSurface());
        if (!started) {
            start(w, h);
        } else {
            Native.pushEvent(RESIZE, w, h, 0, 0);
            Native.pushEvent(REDRAW, 0, 0, 0, 0);
        }
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        Native.setSurface((Surface) null);
    }

    private void keyboard(boolean show) {
        InputMethodManager im = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (show) {
            screen.requestFocus();
            im.showSoftInput(screen, 0);
        } else {
            im.hideSoftInputFromWindow(screen.getWindowToken(), 0);
        }
    }

    private static void key(int vk, int ch) {
        Native.pushEvent(KEY_DOWN, vk, 0, ch, 1);
        Native.pushEvent(KEY_UP, vk, 0, ch, 1);
    }

    private final class Screen extends SurfaceView {
        private float lastX, lastY;
        private boolean two;

        Screen() {
            super(SwingActivity.this);
            setFocusable(true);
            setFocusableInTouchMode(true);
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            int x = Math.round(e.getX() / scale), y = Math.round(e.getY() / scale);
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    two = false;
                    Native.pushEvent(DOWN, x, y, 0, 0);
                    break;
                case MotionEvent.ACTION_POINTER_DOWN:
                    two = true;
                    Native.pushEvent(CANCEL, 0, 0, 0, 0);
                    lastX = e.getX();
                    lastY = e.getY();
                    break;
                case MotionEvent.ACTION_MOVE:
                    if (two) {
                        Native.pushEvent(SCROLL, x, y, Math.round((e.getX() - lastX) / scale * 100),
                                Math.round((e.getY() - lastY) / scale * 100));
                        lastX = e.getX();
                        lastY = e.getY();
                    } else {
                        Native.pushEvent(MOVE, x, y, 0, 0);
                    }
                    break;
                case MotionEvent.ACTION_UP:
                    if (!two) {
                        Native.pushEvent(UP, x, y, 0, 0);
                    }
                    break;
                case MotionEvent.ACTION_CANCEL:
                    Native.pushEvent(CANCEL, 0, 0, 0, 0);
                    break;
                default:
                    break;
            }
            return true;
        }

        @Override
        public boolean onCheckIsTextEditor() {
            return true;
        }

        @Override
        public InputConnection onCreateInputConnection(EditorInfo info) {
            info.inputType = android.text.InputType.TYPE_CLASS_TEXT
                    | android.text.InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD;
            info.imeOptions = EditorInfo.IME_FLAG_NO_FULLSCREEN | EditorInfo.IME_FLAG_NO_EXTRACT_UI;
            return new BaseInputConnection(this, false) {
                @Override
                public boolean commitText(CharSequence text, int cursor) {
                    for (int i = 0; i < text.length(); i++) {
                        char c = text.charAt(i);
                        if (c == '\n') {
                            key(10, '\n');
                        } else {
                            Native.pushEvent(TYPED, c, 0, 0, 0);
                        }
                    }
                    return true;
                }

                @Override
                public boolean deleteSurroundingText(int before, int after) {
                    for (int i = 0; i < Math.max(1, before); i++) {
                        key(8, '\b');
                    }
                    return true;
                }
            };
        }

        @Override
        public boolean onKeyDown(int code, KeyEvent e) {
            if (code == KeyEvent.KEYCODE_DEL) {
                key(8, '\b');
            } else if (code == KeyEvent.KEYCODE_ENTER) {
                key(10, '\n');
            } else if (e.getUnicodeChar() != 0) {
                Native.pushEvent(TYPED, e.getUnicodeChar(), 0, 0, 0);
            } else {
                return super.onKeyDown(code, e);
            }
            return true;
        }
    }

    // ---- calls from Java ----

    @Override
    public void onHostCall(final int what, final int arg, final String text) {
        runOnUiThread(() -> {
            if (what == Native.HOST_WINDOWS && text != null && !text.trim().isEmpty()) {
                windowShown = true;
                panel.setVisibility(View.GONE);
                try {
                    new File(getFilesDir(), "ok").createNewFile();
                } catch (IOException ignored) {
                }
            } else if (what == Native.HOST_TEXT_FOCUS) {
                keyboard(arg != 0);
            } else if (what == Native.HOST_CLIPBOARD_SET && text != null) {
                ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE))
                        .setPrimaryClip(ClipData.newPlainText("text", text));
            } else if (what == Native.HOST_OPEN_URI && text != null) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(text)));
                } catch (Exception ignored) {
                }
            }
        });
    }

    @Override
    public String onHostQuery(int what) {
        ClipData c = ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).getPrimaryClip();
        return c != null && c.getItemCount() > 0 ? String.valueOf(c.getItemAt(0).coerceToText(this)) : null;
    }

    @Override
    public void onJvmExit(int code) {
    }
}
