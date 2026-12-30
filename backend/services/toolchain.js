'use strict';
// Version compatibility tables. Adapted from AndroidForge's config/toolchain-rules.yaml (MIT licence),
// cross-checked against the Android Gradle plugin release notes. Unlike AndroidForge we never rewrite a
// project: we choose tools to fit it, and report a problem if no safe choice exists.
const AGP_MIN_GRADLE = {
  '8.13': '8.13', '8.12': '8.13', '8.11': '8.13', '8.10': '8.11.1', '8.9': '8.11.1', '8.8': '8.10.2', '8.7': '8.9', '8.6': '8.7', '8.5': '8.7',
  '8.4': '8.6', '8.3': '8.4', '8.2': '8.2', '8.1': '8.0', '8.0': '8.0', '7.4': '7.5', '7.3': '7.4', '7.2': '7.3.3', '7.1': '7.2',
  '7.0': '7.0.2', '4.2': '6.7.1', '4.1': '6.5', '4.0': '6.1.1', '3.6': '5.6.4', '3.5': '5.4.1', '3.4': '5.1.1', '3.3': '4.10.1',
};

const cmp = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true });
const major = (v) => Number(String(v).split('.')[0]);
const minor = (v) => String(v).split('.').slice(0, 2).join('.');

function select({ agp, gradle, compileSdk, buildTools }) {
  const problems = [];
  const warnings = [];
  const min = agp ? AGP_MIN_GRADLE[minor(agp)] : null;
  if (agp && !min) warnings.push(`Android Gradle plugin ${agp} is not in the compatibility table; the project's own Gradle version is used unchanged.`);
  let chosen = gradle || min || null;
  if (gradle && min && cmp(gradle, min) < 0) {
    warnings.push(`The wrapper asks for Gradle ${gradle}, but plugin ${agp} needs at least ${min}. Gradle ${min} will be used.`);
    chosen = min;
  }
  if (gradle && agp && major(gradle) >= 9 && major(agp) < 8) problems.push(`Gradle ${gradle} cannot run Android Gradle plugin ${agp}.`);
  if (!chosen) problems.push('Neither a Gradle wrapper nor a recognisable Android Gradle plugin version was found.');
  const jdk = agp ? (major(agp) >= 8 ? 17 : major(agp) >= 7 ? 11 : 8)
    : chosen ? (major(chosen) >= 8 ? 17 : major(chosen) >= 7 ? 11 : 8) : 17;
  return { jdk, gradle: chosen, agp: agp || null, platform: compileSdk ? `android-${compileSdk}` : null, buildTools: buildTools || null, problems, warnings };
}

module.exports = { select, AGP_MIN_GRADLE, cmp };
