'use strict';
// Runs INSIDE the sandbox: node compile.js <input.zip> <workDir>
// Produces <workDir>/out/unsigned.apk. Signing happens outside, so keys never meet uploaded code.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const zip = require('../../backend/services/zip');

const [input, work] = process.argv.slice(2);
const src = path.join(work, 'src');
const out = path.join(work, 'out');
const gen = path.join(work, 'gen');

class BuildError extends Error {}
const log = (m) => console.log(m);
const stage = (m) => console.log(`##stage ${m}`);

function findSdk() {
  const home = process.env.ANDROID_HOME;
  if (home && fs.existsSync(path.join(home, 'platforms'))) {
    const latest = (d) => fs.readdirSync(path.join(home, d)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop();
    const tools = path.join(home, 'build-tools', latest('build-tools'));
    return { androidJar: path.join(home, 'platforms', latest('platforms'), 'android.jar'), aapt: path.join(tools, 'aapt'), d8: path.join(tools, 'd8'), zipalign: path.join(tools, 'zipalign') };
  }
  // Debian/Ubuntu packaged toolchain (API 23 + dx). Fine for simple apps.
  return { androidJar: process.env.ANDROID_JAR || '/usr/lib/android-sdk/platforms/android-23/android.jar', aapt: 'aapt', dx: 'dalvik-exchange', zipalign: 'zipalign' };
}

function run(cmd, args, opts = {}) {
  try {
    const o = execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024, ...opts });
    if (o.trim()) log(o.trim().slice(-20000));
  } catch (e) {
    const text = `${e.stdout || ''}\n${e.stderr || ''}`.replaceAll(work, '.').split('\n').filter((l) => !l.startsWith('Picked up ')).join('\n').trim();
    log(text.slice(-20000) || e.message);
    throw new BuildError(`${path.basename(cmd)} failed. See the compiler output above.`);
  }
}

const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])) : []);
const xml = (s) => s.replace(/[<>&"'\\@?]/g, ' ').trim();

function readOptions(root) {
  const file = path.join(root, 'java2apk.json');
  if (!fs.existsSync(file)) return {};
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new BuildError('java2apk.json is not valid JSON'); }
}

function classInfo(file) {
  const code = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(code)?.[1] || '';
  const cls = path.basename(file, '.java');
  return {
    file, code, fqcn: pkg ? `${pkg}.${cls}` : cls, pkg,
    activity: new RegExp(`class\\s+${cls}\\b[^{]*extends\\s+(android\\.app\\.)?Activity\\b`).test(code),
    main: /\bstatic\s+(public\s+)?void\s+main\s*\(/.test(code),
  };
}

const ORIENTATION = { portrait: 'portrait', landscape: 'landscape' };

function manifest(pkg, label, activity, o) {
  const orientation = ORIENTATION[o.app.orientation] ? ` android:screenOrientation="${ORIENTATION[o.app.orientation]}"` : '';
  return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="${pkg}" android:versionCode="${o.versionCode}" android:versionName="${o.versionName}">
  <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="34" />
${o.app.internet ? '  <uses-permission android:name="android.permission.INTERNET" />\n' : ''}  <application android:label="${xml(label) || 'App'}" android:allowBackup="false"${o.icon ? ' android:icon="@drawable/j2a_icon"' : ''}${o.variant === 'debug' ? ' android:debuggable="true"' : ''}>
    <activity android:name="${activity}" android:exported="true" android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboardHidden" android:windowSoftInputMode="adjustResize"${orientation}>
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>
`;
}

// Wrapper for console programs: live output, plus an input line that feeds System.in.
const consoleActivity = (pkg, main) => `package ${pkg};
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PipedInputStream;
import java.io.PipedOutputStream;
import java.io.PrintStream;

public class J2aMainActivity extends Activity {
  private final ByteArrayOutputStream buffer = new ByteArrayOutputStream();
  private final Handler handler = new Handler();
  private int shown = -1;

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    final TextView view = new TextView(this);
    view.setPadding(32, 32, 32, 32);
    view.setTextIsSelectable(true);
    final ScrollView scroll = new ScrollView(this);
    scroll.addView(view);
    final EditText input = new EditText(this);
    input.setSingleLine(true);
    input.setHint("Type input here");
    Button send = new Button(this);
    send.setText("Send");
    LinearLayout bar = new LinearLayout(this);
    bar.addView(input, new LinearLayout.LayoutParams(0, -2, 1));
    bar.addView(send);
    LinearLayout root = new LinearLayout(this);
    root.setOrientation(LinearLayout.VERTICAL);
    root.setFitsSystemWindows(true);
    root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
    root.addView(bar);
    setContentView(root);

    final PipedOutputStream keyboard = new PipedOutputStream();
    try { System.setIn(new PipedInputStream(keyboard, 65536)); } catch (IOException e) { throw new RuntimeException(e); }
    final PrintStream capture = new PrintStream(buffer, true);
    System.setOut(capture);
    System.setErr(capture);

    send.setOnClickListener(new View.OnClickListener() { public void onClick(View v) {
      String line = input.getText().toString() + "\\n";
      if (line.length() > 4000) return;
      input.setText("");
      capture.print(line);
      try { keyboard.write(line.getBytes("UTF-8")); keyboard.flush(); }
      catch (IOException e) { capture.println("[The program is no longer reading input]"); }
    } });

    handler.post(new Runnable() { public void run() {
      if (buffer.size() != shown) {
        shown = buffer.size();
        String text = buffer.toString();
        view.setText(text.length() > 50000 ? text.substring(text.length() - 50000) : text);
        scroll.post(new Runnable() { public void run() { scroll.fullScroll(View.FOCUS_DOWN); } });
      }
      handler.postDelayed(this, 200);
    } });

    new Thread(new Runnable() { public void run() {
      try { ${main}.main(new String[0]); } catch (Throwable t) { t.printStackTrace(capture); }
      capture.println("\\n[Program finished]");
    } }).start();
  }
}
`;

const argb = (hex) => `0xff${hex.slice(1).toLowerCase()}`;

// Every value interpolated here was validated by readApp(): colours, booleans, numbers and fixed words.
const webActivity = (pkg, bridge, app, hasIcon) => `package ${pkg};
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.view.Gravity;
import android.view.View;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;

public class J2aMainActivity extends Activity {
  private WebView web;
  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    getWindow().setStatusBarColor(${argb(app.statusBarColor)});
    getWindow().setNavigationBarColor(${argb(app.navBarColor)});
    web = new WebView(this);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(${app.javascript});
    s.setDomStorageEnabled(${app.domStorage});
    s.setBuiltInZoomControls(${app.zoom});
    s.setDisplayZoomControls(false);
    s.setAllowContentAccess(false);
    s.setAllowFileAccessFromFileURLs(false);
    s.setAllowUniversalAccessFromFileURLs(false);
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView v, String url) {
        if (url.startsWith("file:///android_asset/")) return false;
        boolean web = url.startsWith("https://") || url.startsWith("http://") || url.startsWith("mailto:") || url.startsWith("tel:");
${app.externalLinks === 'inapp' ? '        if (url.startsWith("https://")) return false;\n' : ''}${app.externalLinks === 'block' ? '' : `        if (web) {
          try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (ActivityNotFoundException e) { return true; }
        }
`}        return true;
      }
    });
${bridge ? `    web.addJavascriptInterface(new ${bridge}(), "Android");\n` : ''}    final FrameLayout root = new FrameLayout(this);
    root.setFitsSystemWindows(true);
    root.addView(web, new FrameLayout.LayoutParams(-1, -1));
    setContentView(root);
${app.splashMs ? `    final FrameLayout splash = new FrameLayout(this);
    splash.setBackgroundColor(${argb(app.splashColor)});
${hasIcon ? `    ImageView logo = new ImageView(this);
    logo.setImageResource(R.drawable.j2a_icon);
    int side = (int) (128 * getResources().getDisplayMetrics().density);
    splash.addView(logo, new FrameLayout.LayoutParams(side, side, Gravity.CENTER));
` : ''}    root.addView(splash, new FrameLayout.LayoutParams(-1, -1));
    new Handler().postDelayed(new Runnable() { public void run() { root.removeView(splash); } }, ${app.splashMs});
` : ''}    web.loadUrl("file:///android_asset/www/index.html");
  }
  @Override public void onBackPressed() {
    if (web.canGoBack()) web.goBack(); else super.onBackPressed();
  }
}
`;

function packageApk(sdk, { manifestFile, resDirs, assetsDir, sources }) {
  const classes = path.join(work, 'classes');
  fs.mkdirSync(classes, { recursive: true });
  fs.mkdirSync(gen, { recursive: true });
  const unaligned = path.join(work, 'unaligned.apk');
  const aaptArgs = ['package', '-f', '-m', '-0', 'arsc', '-M', manifestFile, '-I', sdk.androidJar, '-J', gen, '-F', unaligned];
  for (const d of resDirs) aaptArgs.push('-S', d);
  if (resDirs.length > 1) aaptArgs.push('--auto-add-overlay');
  if (assetsDir) aaptArgs.push('-A', assetsDir);
  stage('Packaging resources');
  run(sdk.aapt, aaptArgs);
  stage('Compiling Java');
  // -proc:none: uploaded annotation processors must never run at compile time
  run('javac', ['-proc:none', '-nowarn', '-encoding', 'UTF-8', '-source', '8', '-target', '8', '-bootclasspath', sdk.androidJar, '-d', classes, ...sources, ...walk(gen).filter((f) => f.endsWith('.java'))]);
  stage('Converting to DEX');
  const dexDir = path.join(work, 'dex');
  fs.mkdirSync(dexDir, { recursive: true });
  if (sdk.d8) run(sdk.d8, ['--min-api', '26', '--lib', sdk.androidJar, '--output', dexDir, ...walk(classes)]);
  else {
    if (sources.some((f) => /->|::/.test(fs.readFileSync(f, 'utf8').replace(/"(\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')))) {
      throw new BuildError('Lambdas and method references need the full Android SDK builder (d8). This worker only has dx.');
    }
    run(sdk.dx, ['--dex', '--min-sdk-version=26', `--output=${path.join(dexDir, 'classes.dex')}`, classes]);
  }
  run(sdk.aapt, ['add', unaligned, ...fs.readdirSync(dexDir)], { cwd: dexDir });
  stage('Aligning');
  run(sdk.zipalign, ['-f', '4', unaligned, path.join(out, 'unsigned.apk')]);
}

// Uses the Gradle and JDK that detection chose; the project's own gradlew and wrapper JAR are never run.
function buildGradle(root) {
  // Gradle build scripts are arbitrary code: container only.
  if (process.env.J2A_SANDBOX !== 'container') throw new BuildError('Gradle projects can only be built in the container sandbox (BUILD_ISOLATION=docker).');
  const gradle = pickGradle(process.env.J2A_GRADLE);
  const jdk = `/opt/jdk/${process.env.J2A_JDK}`;
  if (process.env.J2A_JDK && !fs.existsSync(jdk)) throw new BuildError(`JDK ${process.env.J2A_JDK} is not installed in the builder image`);
  const task = process.env.J2A_VARIANT === 'debug' ? 'assembleDebug' : 'assembleRelease';
  stage(`Running Gradle ${task}`);
  const home = path.join(work, 'gradle-home');
  // stdio is inherited so the log reaches the dashboard while Gradle is still running
  try {
    execFileSync(gradle, ['--no-daemon', '--stacktrace', '--console=plain', '--gradle-user-home', home, '--project-cache-dir', path.join(work, 'gradle-cache'), task], {
      cwd: root, stdio: 'inherit', env: { ...process.env, HOME: work, ...(process.env.J2A_JDK ? { JAVA_HOME: jdk } : {}) },
    });
  } catch {
    throw new BuildError('Gradle failed. See the output above.');
  }
  const apks = walk(root).filter((f) => /outputs[\\/]apk[\\/].*\.apk$/.test(f) && !/androidTest/.test(f));
  apks.sort((a, b) => Number(/[\\/]app[\\/]/.test(b)) - Number(/[\\/]app[\\/]/.test(a)) || fs.statSync(b).size - fs.statSync(a).size);
  if (!apks.length) throw new BuildError('Gradle finished but produced no APK');
  run(findSdk().zipalign, ['-f', '4', apks[0], path.join(out, 'unsigned.apk')]);
}

function pickGradle(wanted) {
  const dir = '/opt/gradles';
  const have = fs.existsSync(dir) ? fs.readdirSync(dir).map((n) => n.replace('gradle-', '')) : [];
  const cmp = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  const fit = wanted && have.filter((v) => v.split('.')[0] === wanted.split('.')[0] && cmp(v, wanted) >= 0).sort(cmp)[0];
  if (!fit) throw new BuildError(`Gradle ${wanted || '(unknown)'} is not installed in the builder image (installed: ${have.join(', ') || 'none'})`);
  return path.join(dir, `gradle-${fit}`, 'bin', 'gradle');
}

function readApp() {
  const colour = (v) => /^#[0-9a-fA-F]{6}$/.test(v) ? v : '#0B1020';
  let c = {};
  try { c = JSON.parse(process.env.J2A_CONFIG || '{}'); } catch { /* defaults */ }
  return {
    orientation: c.orientation, statusBarColor: colour(c.statusBarColor), navBarColor: colour(c.navBarColor), splashColor: colour(c.splashColor),
    splashMs: Math.min(3000, Math.max(0, Number(c.splashMs) || 0)), internet: c.internet === true, javascript: c.javascript !== false,
    domStorage: c.domStorage !== false, zoom: c.zoom === true, externalLinks: ['browser', 'inapp'].includes(c.externalLinks) ? c.externalLinks : 'block',
  };
}

async function main() {
  fs.mkdirSync(src, { recursive: true });
  fs.mkdirSync(out, { recursive: true });
  stage('Extracting archive');
  await zip.extract(input, src);
  const names = walk(src).map((f) => path.relative(src, f).split(path.sep).join('/')).filter((n) => !n.startsWith('__MACOSX/'));
  const root = path.join(src, zip.commonRoot(names));
  const type = zip.detectType(names);
  log(`Project type: ${type}`);
  if (type === 'gradle') return buildGradle(root);

  const sdk = findSdk();
  const opts = readOptions(root);
  const label = String(process.env.J2A_APP_NAME || opts.appName || 'My App').slice(0, 40);
  // What was entered (and approved) on the upload form wins over java2apk.json inside the archive.
  const appId = String(process.env.J2A_PACKAGE || opts.packageName || process.env.J2A_DEFAULT_PACKAGE || 'app.java2apk.project');
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(appId)) throw new BuildError('The package name is not a valid Android package name');
  const icon = process.env.J2A_ICON && fs.existsSync(process.env.J2A_ICON) ? process.env.J2A_ICON : null;
  const settings = {
    app: readApp(), icon,
    versionCode: Math.max(1, Math.trunc(Number(process.env.J2A_VERSION_CODE)) || 1),
    versionName: /^[0-9A-Za-z._-]{1,30}$/.test(process.env.J2A_VERSION_NAME || '') ? process.env.J2A_VERSION_NAME : '1.0',
    variant: process.env.J2A_VARIANT === 'debug' ? 'debug' : 'release',
  };
  const classes = walk(root).filter((f) => f.endsWith('.java')).map(classInfo);
  const sources = classes.map((c) => c.file);
  const desktop = classes.find((c) => /import\s+(javax\.swing|java\.awt)\./.test(c.code));
  if (desktop) throw new BuildError(`${path.basename(desktop.file)} uses Swing/AWT. Desktop UI libraries do not exist on Android.`);

  stage('Generating Android wrapper');
  const resDir = ['res', 'app/src/main/res'].map((d) => path.join(root, d)).find((d) => fs.existsSync(d));
  let activity;
  let assetsDir;
  if (type === 'hybrid') {
    const webRoot = ['assets/www', 'www', '.'].map((d) => path.join(root, d)).find((d) => fs.existsSync(path.join(d, 'index.html')));
    assetsDir = path.join(work, 'assets');
    fs.cpSync(webRoot, path.join(assetsDir, 'www'), { recursive: true, filter: (f) => !/(\.java|java2apk\.json)$/.test(f) });
    const bridge = opts.bridgeClass;
    if (bridge && !classes.some((c) => c.fqcn === bridge)) throw new BuildError(`bridgeClass ${bridge} was not found`);
    if (bridge && !bridge.includes('.')) throw new BuildError('bridgeClass must be inside a package');
    activity = `${appId}.J2aMainActivity`;
    sources.push(writeSource(appId, webActivity(appId, bridge, settings.app, !!icon)));
  } else {
    const wanted = opts.mainClass;
    const launcher = wanted ? classes.find((c) => c.fqcn === wanted) : classes.find((c) => c.activity) || classes.find((c) => c.main);
    if (!launcher) throw new BuildError('No Activity subclass or static void main(String[]) method found');
    if (launcher.activity) activity = launcher.pkg ? launcher.fqcn : `${appId}.${launcher.fqcn}`;
    if (launcher.activity && !launcher.pkg) throw new BuildError('Your Activity needs a package declaration');
    if (!launcher.activity) {
      if (!launcher.pkg) {
        // a packaged class cannot reference the default package, so move these copies into one
        if (classes.some((c) => c.pkg)) throw new BuildError('Give your main class a package declaration');
        for (const c of classes) fs.writeFileSync(c.file, `package ${appId}; ${fs.readFileSync(c.file, 'utf8')}`);
      }
      const main = launcher.pkg ? launcher.fqcn : `${appId}.${launcher.fqcn}`;
      activity = `${appId}.J2aMainActivity`;
      sources.push(writeSource(appId, consoleActivity(appId, main)));
    }
  }
  const manifestFile = path.join(work, 'AndroidManifest.xml');
  fs.writeFileSync(manifestFile, manifest(appId, label, activity, settings));
  const resDirs = resDir ? [resDir] : [];
  if (icon) {
    const iconRes = path.join(work, 'icon-res');
    fs.mkdirSync(path.join(iconRes, 'drawable'), { recursive: true });
    fs.copyFileSync(icon, path.join(iconRes, 'drawable', 'j2a_icon.png'));
    resDirs.unshift(iconRes);
  }
  packageApk(sdk, { manifestFile, resDirs, assetsDir, sources });
}

function writeSource(pkg, code) {
  const file = path.join(gen, 'wrapper', ...pkg.split('.'), 'J2aMainActivity.java');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, code);
  return file;
}

main().then(() => stage('Compiled')).catch((e) => {
  console.log(`ERROR: ${e instanceof BuildError || e instanceof zip.ZipError ? e.message : 'Unexpected build failure'}`);
  if (!(e instanceof BuildError)) console.error(e.message);
  process.exit(1);
});
