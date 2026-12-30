'use strict';
// Static project detection. Reads text only; nothing from the upload is executed.
// The list of indicator files follows AndroidForge's detect_project.py (MIT); the code is our own.
const zip = require('./zip');
const toolchain = require('./toolchain');

const INTERESTING = /(^|\/)(settings\.gradle(\.kts)?|build\.gradle(\.kts)?|gradle-wrapper\.properties|libs\.versions\.toml|gradle\.properties|AndroidManifest\.xml|pubspec\.yaml|java2apk\.json|index\.html)$|\.(java|kt)$/;

const first = (text, patterns) => {
  for (const re of patterns) { const m = re.exec(text); if (m) return m[1]; }
  return null;
};
const uncomment = (s) => s.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');

function analyse(names, texts) {
  const root = zip.commonRoot(names);
  const rel = names.map((n) => n.slice(root.length)).filter((n) => !n.startsWith('__MACOSX/'));
  const read = (n) => texts.get(root + n) || '';
  const has = (re) => rel.some((n) => re.test(n));
  const matching = (re) => rel.filter((n) => re.test(n));
  const d = { problems: [], warnings: [], modules: [], languages: [], rootFolder: root.replace(/\/$/, '') };
  if (has(/\.java$/)) d.languages.push('Java');
  if (has(/\.kt$/)) d.languages.push('Kotlin');

  if (has(/^pubspec\.yaml$/)) {
    Object.assign(d, { type: 'flutter', kind: 'ANDROID' });
    d.problems.push('Flutter projects are not supported.');
  } else if (has(/^(settings|build)\.gradle(\.kts)?$/)) {
    Object.assign(d, { type: 'gradle', kind: 'ANDROID', engine: 'Native Android build (Gradle)' });
    const builds = matching(/(^|\/)build\.gradle(\.kts)?$/);
    const all = uncomment([...matching(/(^|\/)(settings|build)\.gradle(\.kts)?$/), ...matching(/(^|\/)libs\.versions\.toml$/), ...matching(/^gradle\.properties$/)].map(read).join('\n'));
    for (const file of builds) {
      const text = uncomment(read(file));
      const app = /com\.android\.application|libs\.plugins\.android\.application|android\.application\b/.test(text);
      const lib = /com\.android\.library|libs\.plugins\.android\.library|android\.library\b/.test(text);
      const dir = file.replace(/\/?build\.gradle(\.kts)?$/, '');
      const declaresOnly = /apply\s+false/.test(text) && !/\bandroid\s*\{/.test(text);
      if ((app || lib) && !declaresOnly) d.modules.push({ path: dir || '.', type: app ? 'application' : 'library' });
    }
    d.hasWrapper = has(/^gradle\/wrapper\/gradle-wrapper\.properties$/);
    d.agp = first(all, [/com\.android\.tools\.build:gradle:(\d[\w.-]*)/, /id\s*\(?\s*["']com\.android\.(?:application|library)["']\s*\)?\s*version\s*["'](\d[\w.-]*)/,
      /^\s*(?:agp|androidGradlePlugin|android-gradle-plugin)\s*=\s*["'](\d[\w.-]*)/m]);
    d.kotlin = first(all, [/kotlin[_-]?[Vv]ersion\s*=\s*["'](\d[\w.-]*)/, /^\s*kotlin\s*=\s*["'](\d[\w.-]*)/m, /kotlin-gradle-plugin:(\d[\w.-]*)/, /org\.jetbrains\.kotlin[.\w]*["']\s*\)?\s*version\s*["'](\d[\w.-]*)/]);
    const wrapper = read('gradle/wrapper/gradle-wrapper.properties');
    d.gradle = first(wrapper, [/gradle-(\d+(?:\.\d+)+)(?:-rc-\d+)?-(?:bin|all)\.zip/]);
    if (wrapper && !/distributionUrl\s*=\s*https\\?:\/\/services\.gradle\.org\//.test(wrapper)) d.warnings.push('The Gradle wrapper points somewhere other than services.gradle.org. The wrapper is never used; review this upload carefully.');
    const sdk = (k) => Number(first(all, [new RegExp(`${k}(?:Version)?\\s*(?:=|\\s|\\()\\s*(\\d{2})\\b`)])) || null;
    Object.assign(d, { compileSdk: sdk('compileSdk'), minSdk: sdk('minSdk'), targetSdk: sdk('targetSdk') });
    d.buildTools = first(all, [/buildToolsVersion\s*=?\s*["']([\d.]+)["']/]);
    if (!d.hasWrapper) d.warnings.push('No Gradle wrapper settings; a Gradle version is chosen from the Android plugin version.');
    if (!d.modules.some((m) => m.type === 'application')) d.problems.push('No Android application module (com.android.application) was found.');
    d.toolchain = toolchain.select(d);
    d.problems.push(...d.toolchain.problems);
    d.warnings.push(...d.toolchain.warnings);
  } else if (has(/^(assets\/www\/|www\/)?index\.html$/)) {
    Object.assign(d, { type: 'hybrid', kind: 'WEB', engine: 'Web-to-APK (your pages inside an Android WebView; not native code)' });
    d.languages.push('HTML/CSS/JavaScript');
  } else if (has(/\.java$/)) {
    Object.assign(d, { type: 'java', kind: 'ANDROID', engine: 'Native Android build (Java, built-in builder)' });
    const sources = matching(/\.java$/).map((n) => uncomment(read(n)));
    if (sources.some((s) => /import\s+(static\s+)?(javax\.swing|java\.awt)\./.test(s))) d.problems.push('The code uses Swing/AWT desktop windows, which do not exist on Android.');
    d.packageName = first(sources.join('\n'), [/^\s*package\s+([\w.]+)\s*;/m]);
    if (d.languages.includes('Kotlin')) d.warnings.push('Kotlin files are ignored without a Gradle build.');
  } else if (has(/\.kt$/)) {
    Object.assign(d, { type: 'gradle', kind: 'ANDROID' });
    d.problems.push('Kotlin needs a Gradle project (build.gradle or build.gradle.kts).');
  } else {
    throw new zip.ZipError('No Gradle build file, index.html or .java sources were found at the project root');
  }
  return d;
}

async function detect(file, names, limits) {
  return analyse(names, await zip.readText(file, (n) => INTERESTING.test(n), limits));
}

module.exports = { detect, analyse };
