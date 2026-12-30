// Project and build views shared by users and administrators.
import { h, icon, act, table, pill, modal, toast, card, fmtDate, fmtSize, fmtTime } from './ui.js';
import { api, me } from './api.js';

const RUNNING = ['QUEUED', 'PREPARING', 'BUILDING', 'SIGNING'];
export const isRunning = (s) => RUNNING.includes(s);
const post = (url, body) => api(url, { method: 'POST', body });

export const downloadLink = (b) => h('a', { class: 'btn', href: `/api/builds/${b.id}/download`, download: true }, icon('download'), 'APK');

export function buildActions(b, refresh) {
  return h('span', { class: 'row' },
    h('button', { class: 'btn alt', onclick: () => showBuild(b.id, refresh) }, icon('file-text'), 'Log'),
    ['QUEUED', 'PREPARING', 'BUILDING'].includes(b.status) && h('button', { class: 'btn danger', onclick: act(async () => { await post(`/builds/${b.id}/cancel`); toast('Cancel requested'); await refresh(); }) }, icon('ban'), 'Cancel'),
    ['FAILED', 'CANCELLED'].includes(b.status) && h('button', { class: 'btn alt', onclick: act(async () => { await post(`/builds/${b.id}/retry`); toast('Build queued again'); await refresh(); }) }, icon('rotate-cw'), 'Retry'),
    b.status === 'COMPLETED' && b.artifact && downloadLink(b));
}

export const buildTable = (builds, refresh, empty = 'No builds yet.') => table(['Build', 'Project', 'Owner', 'Status', 'Started', 'Time', 'Actions'],
  builds.map((b) => [`#${b.id} ${b.variant}`, b.project, b.owner,
    h('span', {}, pill(b.status), isRunning(b.status) && h('progress', { max: 100, value: b.progress, 'aria-label': b.stage })),
    fmtDate(b.started_at), fmtTime(b.duration), buildActions(b, refresh)]), empty);

export function showBuild(id, refresh = async () => {}) {
  const head = h('div', { class: 'row' });
  const bar = h('progress', { max: 100, value: 0 });
  const note = h('div', {});
  const log = h('pre', {}, 'Loading…');
  const info = h('div', { class: 'small muted wrap' });
  const d = modal(`Build #${id}`, head, bar, note, log, info);
  let timer;
  const load = async () => {
    const [b, l] = await Promise.all([api(`/builds/${id}`), api(`/builds/${id}/logs`)]);
    head.replaceChildren(pill(b.status), h('span', {}, `${b.project}: ${b.stage}`), h('span', { class: 'grow' }), h('span', { class: 'muted' }, fmtTime(b.duration)));
    bar.value = b.progress;
    note.replaceChildren(...[b.error && h('div', { class: 'note bad' }, b.error), b.diagnosis && h('div', { class: 'note' }, b.diagnosis),
      b.artifact && h('div', { class: 'row' }, downloadLink(b))].filter(Boolean));
    const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
    log.textContent = l.log || 'No output yet.';
    if (atEnd) log.scrollTop = log.scrollHeight;
    info.textContent = b.artifact ? `${b.artifact.package} ${b.artifact.versionName} (${b.artifact.versionCode}) · ${fmtSize(b.artifact.size)} · Android SDK ${b.artifact.minSdk}+ · SHA-256 ${b.artifact.sha256}` : '';
    if (!isRunning(b.status)) { clearInterval(timer); await refresh(); }
  };
  timer = setInterval(() => load().catch(() => {}), 1500);
  d.addEventListener('close', () => clearInterval(timer));
  act(load)();
}

export function detectionView(d) {
  const facts = [['Engine', d.engine], ['Languages', d.languages?.join(', ')], ['Modules', d.modules?.map((m) => `${m.path} (${m.type})`).join(', ')],
    ['Android plugin', d.agp], ['Gradle', d.toolchain?.gradle], ['JDK', d.toolchain?.jdk], ['Kotlin', d.kotlin],
    ['SDK min / target / compile', d.compileSdk ? `${d.minSdk ?? '?'} / ${d.targetSdk ?? '?'} / ${d.compileSdk}` : null]].filter(([, v]) => v);
  return h('div', { class: 'stack-v' },
    facts.length ? table(['Detected', 'Value'], facts.map(([k, v]) => [k, String(v)])) : h('p', { class: 'muted' }, 'No detection data (uploaded before this version).'),
    (d.problems || []).map((p) => h('div', { class: 'note bad' }, p)),
    (d.warnings || []).map((p) => h('div', { class: 'note' }, p)));
}

export async function showProject(id, refresh) {
  const p = await api(`/projects/${id}`);
  const variant = h('select', { 'aria-label': 'Build type' }, h('option', { value: 'release' }, 'Release APK'), h('option', { value: 'debug' }, 'Debug APK'));
  const canBuild = p.status === 'APPROVED' && !isRunning(p.build_status);
  const d = modal(p.name,
    h('div', { class: 'row' }, pill(p.state), h('span', { class: 'muted small' }, `${p.file_name} · ${fmtSize(p.size)} · version ${p.version_name} (${p.version_code})`)),
    p.description && h('p', { class: 'wrap' }, p.description),
    p.status === 'REJECTED' && h('div', { class: 'note bad' }, `Rejected: ${p.reject_reason}`),
    p.status === 'PENDING_APPROVAL' && h('div', { class: 'note' }, 'Waiting for an administrator to review this upload.'),
    canBuild && h('div', { class: 'row' }, variant, h('button', { class: 'btn', onclick: act(async () => {
      const { id: build } = await post(`/projects/${p.id}/build`, { variant: variant.value });
      d.close(); await refresh(); showBuild(build, refresh);
    }) }, icon('play'), 'Build APK')),
    detectionView(p.detection),
    card('Builds', buildTable(p.builds, async () => { d.close(); await refresh(); })),
    p.history.length > 0 && card('Review history', table(['When', 'Decision', 'Reviewer', 'Reason / note'], p.history.map((x) => [fmtDate(x.created_at), pill(x.decision), x.reviewer, x.reason || '–']))),
    me.admin && h('button', { class: 'btn danger', onclick: act(async () => {
      if (!window.confirm(`Delete ${p.name} with its uploads and APKs?`)) return;
      await api(`/admin/projects/${p.id}`, { method: 'DELETE' }); d.close(); await refresh();
    }) }, icon('trash-2'), 'Delete project'));
}

export const projectTable = (projects, refresh, owner) => table(['Project', ...(owner ? ['Owner'] : []), 'Type', 'Uploaded', 'State', ''],
  projects.map((p) => [p.name, ...(owner ? [p.owner] : []), p.project_type, fmtDate(p.created_at), pill(p.state),
    h('button', { class: 'btn alt', onclick: act(() => showProject(p.id, refresh)) }, icon('eye'), 'Open')]), 'No projects yet.');
