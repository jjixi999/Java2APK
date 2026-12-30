// The signed-in application. app.html shows user pages; admin.html (served only to admins) adds admin pages.
import { h, icon, act, table, pill, modal, toast, card, field, fmtDate, fmtSize } from './ui.js';
import { api, loadMe } from './api.js';
import { buildTable, projectTable, showBuild, detectionView, downloadLink, isRunning } from './builds.js';
import { convertPage } from './convert.js';

const ADMIN = location.pathname.endsWith('admin.html');
const me = await loadMe();
if (me.mustChangePassword && ADMIN) location.replace('/app.html#account');
if (me.mustChangePassword && location.hash !== '#account') location.hash = 'account';

const USER_PAGES = {
  overview: ['layout-dashboard', 'Overview'], new: ['cloud-upload', 'New conversion'], projects: ['folder', 'My projects'],
  history: ['history', 'Build history'], downloads: ['download', 'Downloads'], account: ['settings', 'Account settings'],
};
const ADMIN_PAGES = {
  overview: ['layout-dashboard', 'Overview'], users: ['users', 'User management'], create: ['user-plus', 'Create user'],
  approvals: ['clipboard-check', 'Pending approvals'], projects: ['layers', 'All projects'], queue: ['list-ordered', 'Build queue'],
  active: ['activity', 'Active builds'], history: ['history', 'Build history'], logs: ['scroll-text', 'Build logs'],
  settings: ['sliders-horizontal', 'System settings'], audit: ['shield-check', 'Security audit'],
};
const PAGES = ADMIN ? ADMIN_PAGES : USER_PAGES;
const route = () => (PAGES[location.hash.slice(1)] ? location.hash.slice(1) : 'overview');
window.addEventListener('hashchange', () => location.reload());
const page = route();

const send = (url, method, data) => api(url, { method, body: data });
const stats = (items) => h('div', { class: 'stats' }, items.map(([label, n, cls]) => h('div', { class: `card stat ${cls || ''}` }, h('span', { class: 'muted small' }, label), h('strong', {}, String(n)))));
const button = (label, ic, fn, cls = '') => h('button', { class: `btn ${cls}`, onclick: act(async () => { await fn(); await render(true); }) }, ic && icon(ic), label);
const refresh = () => render(true);

function secret(email, password) {
  if (!password) { toast('Account created. It signs in with Google.'); return; }
  modal('Temporary password', h('p', {}, `For ${email}. It is shown only once, and must be changed at first sign-in.`), h('pre', {}, password),
    h('button', { class: 'btn', onclick: act(async () => { await navigator.clipboard.writeText(password); toast('Copied'); }) }, 'Copy'));
}

async function approvalsView() {
  const list = await api('/admin/approvals');
  return table(['Project', 'Uploaded by', 'Date', 'Size', 'Type', ''], list.map((p) => [p.name, p.owner, fmtDate(p.created_at), fmtSize(p.size), p.project_type,
    h('button', { class: 'btn', onclick: act(() => review(p)) }, icon('eye'), 'Review')]), 'Nothing is waiting for review.');
}

async function review(p) {
  const f = await api(`/admin/projects/${p.id}/files`);
  const preview = h('pre', { hidden: true });
  const reason = h('textarea', { rows: 2, maxlength: 300, placeholder: 'Reason (required to reject)' });
  const decide = (what, body) => act(async () => {
    await send(`/admin/approvals/${p.id}/${what}`, 'POST', body());
    toast(what === 'approve' ? 'Approved' : 'Rejected');
    d.close(); await render(true);
  });
  const d = modal(`Review: ${p.name}`,
    h('p', { class: 'small muted wrap' }, `${p.owner} · ${p.file_name} · package ${p.package_name || 'automatic'} · version ${p.version_name} (${p.version_code}) · SHA-256 ${p.sha256}`),
    p.description && h('p', { class: 'wrap' }, p.description),
    h('p', { class: 'small muted' }, `Orientation ${p.app.orientation ?? 'auto'} · internet ${p.app.internet ? 'YES' : 'no'} · external links ${p.app.externalLinks ?? 'block'}`),
    p.has_icon && h('img', { src: `/api/admin/projects/${p.id}/icon`, alt: 'App icon', width: 64, height: 64 }),
    detectionView(f.detection),
    h('h3', {}, `Files (${f.entries.length}). Select one to read it.`),
    h('div', { class: 'files' }, f.entries.map((n) => h('button', { type: 'button', onclick: act(async () => {
      const r = await api(`/admin/projects/${p.id}/file?name=${encodeURIComponent(n)}`);
      preview.textContent = r.text; preview.hidden = false;
    }) }, n))),
    preview,
    h('a', { class: 'btn alt', href: `/api/admin/projects/${p.id}/archive` }, icon('download'), 'Download the ZIP'),
    reason,
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: decide('approve', () => ({ note: reason.value })) }, icon('check'), 'Approve'),
      h('button', { class: 'btn danger', onclick: decide('reject', () => { if (reason.value.trim().length < 3) throw new Error('Give a reason'); return { reason: reason.value.trim() }; }) }, icon('x'), 'Reject')));
}

const userViews = {
  async overview() {
    const [p, b] = await Promise.all([api('/projects?mine=1'), api('/builds?mine=1')]);
    return [stats([['Projects', p.length], ['Waiting for approval', p.filter((x) => x.status === 'PENDING_APPROVAL').length, 'wait'],
      ['Builds running', b.filter((x) => isRunning(x.status)).length], ['APKs ready', b.filter((x) => x.status === 'COMPLETED').length, 'good'], ['Failed builds', b.filter((x) => x.status === 'FAILED').length, 'bad']]),
    h('div', { class: 'row' }, h('a', { class: 'btn', href: '#new' }, icon('cloud-upload'), 'New conversion')),
    card('Recent builds', buildTable(b.slice(0, 5), refresh))];
  },
  async new() { return [convertPage()]; },
  async projects() { return [card(null, projectTable(await api('/projects?mine=1'), refresh))]; },
  async history() { return [card(null, buildTable(await api('/builds?mine=1'), refresh))]; },
  async downloads() {
    const d = await api('/downloads?mine=1');
    return [card('Your APKs', table(['Project', 'Version', 'Type', 'Size', 'SHA-256', ''], d.artifacts.map((b) => [b.project, `${b.artifact.versionName} (${b.artifact.versionCode})`, b.variant, fmtSize(b.artifact.size),
      h('code', { class: 'small', title: b.artifact.sha256 }, `${b.artifact.sha256.slice(0, 16)}…`), downloadLink(b)]), 'No APKs yet.')),
    card('Download history', table(['When', 'Project', 'Build'], d.history.map((x) => [fmtDate(x.created_at), x.project, `#${x.build_id}`]), 'No downloads yet.'))];
  },
  async account() {
    const sessions = me.mustChangePassword ? [] : await api('/auth/sessions');
    const name = h('input', { value: me.name, maxlength: 100 });
    const notify = h('input', { type: 'checkbox' });
    notify.checked = me.notify;
    const current = h('input', { type: 'password', autocomplete: 'current-password' });
    const next = h('input', { type: 'password', autocomplete: 'new-password', minlength: 12, required: true });
    const again = h('input', { type: 'password', autocomplete: 'new-password', minlength: 12, required: true });
    return [me.mustChangePassword && h('div', { class: 'note' }, 'Choose your own password to finish setting up your account.'),
      card('Profile', h('p', { class: 'muted' }, `${me.email} · ${me.role}`),
        h('form', { class: 'stack-v', onsubmit: act(async () => { await send('/auth/me', 'PATCH', { name: name.value, notify: notify.checked }); toast('Saved'); }) },
          field('Name', name), h('label', { class: 'check' }, notify, 'In-app notifications'), h('div', {}, h('button', { class: 'btn' }, 'Save')))),
      card(me.hasPassword ? 'Change password' : 'Set a password', h('form', { class: 'stack-v', onsubmit: act(async () => {
        if (next.value !== again.value) throw new Error('The new passwords differ');
        await send('/auth/password', 'POST', { current: current.value, next: next.value });
        location.hash = 'overview'; location.reload();
      }) }, me.hasPassword && field('Current password', current), h('div', { class: 'grid' }, field('New password (12+ characters)', next), field('Repeat it', again)), h('div', {}, h('button', { class: 'btn' }, 'Update password')))),
      !me.mustChangePassword && card('Signed-in sessions', table(['Signed in', 'Last active', ''], sessions.map((s) => [fmtDate(s.createdAt), fmtDate(s.seenAt),
        s.current ? 'This device' : button('Sign out', 'log-out', () => send(`/auth/sessions/${s.id}`, 'DELETE'), 'danger')])))];
  },
};

const buildsWhere = async (filter, empty) => [card(null, buildTable((await api('/builds')).filter(filter), refresh, empty))];
const adminViews = {
  async overview() {
    const d = await api('/admin/dashboard');
    return [h('div', { class: 'row' }, pill(d.workerOnline ? 'ONLINE' : 'OFFLINE'), h('span', {}, d.workerOnline ? 'Build worker is online' : 'Build worker is offline: builds stay queued')),
      stats([['Users', d.users], ['Pending approvals', d.pending, 'wait'], ['Approved projects', d.approved, 'good'], ['Rejected', d.rejected, 'bad'],
        ['Queued', d.queued], ['Building', d.active], ['Successful builds', d.success, 'good'], ['Failed builds', d.failed, 'bad']]),
      card('Pending approvals', await approvalsView()), card('Recent builds', buildTable(d.recent, refresh))];
  },
  async users() {
    const users = await api('/users');
    const patch = (u, data) => send(`/users/${u.id}/status`, 'PATCH', data);
    return [card(null, table(['Account', 'Role', 'Status', 'Projects / builds', 'Last sign-in', 'Actions'], users.map((u) => [
      h('span', {}, u.name || u.email, h('br'), h('small', { class: 'muted' }, u.email)), u.owner ? 'OWNER' : u.role, pill(u.status), `${u.projects} / ${u.builds}`, fmtDate(u.last_login_at),
      u.owner ? 'Protected' : h('span', { class: 'row' },
        u.status === 'ACTIVE' ? button('Suspend', 'ban', () => patch(u, { status: 'SUSPENDED' }), 'alt') : button('Activate', 'check', () => patch(u, { status: 'ACTIVE' })),
        h('button', { class: 'btn alt', onclick: () => editUser(u) }, 'Edit'),
        button('Reset password', 'key-round', async () => { if (window.confirm(`Reset the password of ${u.email}?`)) secret(u.email, (await send(`/users/${u.id}/password`, 'POST')).temporaryPassword); }, 'alt'),
        button(`Revoke sessions (${u.sessions})`, 'log-out', () => send(`/users/${u.id}/sessions`, 'DELETE'), 'alt'),
        h('button', { class: 'btn alt', onclick: act(async () => {
          const rows = await api(`/users/${u.id}/activity`);
          const projects = (await api('/projects')).filter((p) => p.owner_id === u.id);
          modal(u.email, h('h3', {}, 'Projects'), projectTable(projects, refresh), h('h3', {}, 'Activity'), table(['Time', 'Action', 'Detail'], rows.map((r) => [fmtDate(r.created_at), r.action, r.detail])));
        }) }, icon('activity'), 'Activity'),
        button('Delete', 'trash-2', async () => { if (window.confirm(`Delete ${u.email} and all their files?`)) await send(`/users/${u.id}`, 'DELETE'); }, 'danger'))])))];
  },
  async create() {
    const email = h('input', { type: 'email', required: true, maxlength: 200 });
    const name = h('input', { maxlength: 100 });
    const role = h('select', {}, h('option', { value: 'USER' }, 'User'), me.owner && h('option', { value: 'ADMIN' }, 'Delegated administrator (enable it in System settings)'));
    const method = h('select', {}, h('option', { value: 'password' }, 'Temporary password'), h('option', { value: 'google' }, 'Google sign-in only'));
    return [card('Create an account', h('form', { class: 'stack-v', onsubmit: act(async (e) => {
      const r = await send('/users', 'POST', { email: email.value, name: name.value, role: role.value, withPassword: method.value === 'password' });
      secret(email.value, r.temporaryPassword); e.target.reset();
    }) }, h('div', { class: 'grid' }, field('Email', email), field('Name', name), field('Role', role), field('Sign-in', method)), h('div', {}, h('button', { class: 'btn' }, icon('user-plus'), 'Create user'))))];
  },
  async approvals() {
    const history = await api('/admin/approvals/history');
    return [card('Waiting for review', await approvalsView()),
      card('Decision history', table(['When', 'Project', 'Owner', 'Decision', 'Reviewer', 'Reason / note'], history.map((a) => [fmtDate(a.created_at), a.project, a.owner, pill(a.decision), a.reviewer, a.reason || '–'])))];
  },
  async projects() { return [card(null, projectTable(await api('/projects'), refresh, true))]; },
  async queue() { return buildsWhere((b) => b.status === 'QUEUED', 'The queue is empty.'); },
  async active() { return buildsWhere((b) => ['PREPARING', 'BUILDING', 'SIGNING'].includes(b.status), 'Nothing is building right now.'); },
  async history() { return buildsWhere((b) => !isRunning(b.status), 'No finished builds.'); },
  async logs() {
    const builds = await api('/builds');
    return [card(null, table(['Build', 'Project', 'Owner', 'Status', 'Problem', ''], builds.map((b) => [`#${b.id}`, b.project, b.owner, pill(b.status), b.error || '–',
      h('button', { class: 'btn alt', onclick: () => showBuild(b.id) }, icon('file-text'), 'Log')]), 'No builds yet.'))];
  },
  async settings() {
    const s = await api('/admin/settings');
    const labels = { maxUploadMb: 'Maximum upload (MB)', maxEntries: 'Maximum files per ZIP', maxUncompressedMb: 'Maximum unpacked size (MB)', buildTimeoutSec: 'Build time limit (seconds)',
      buildMemoryMb: 'Build memory (MB)', buildCpus: 'Build CPUs (Docker)', buildDiskMb: 'Build disk (MB, Docker)', maxActiveBuildsPerUser: 'Running builds per user',
      allowJava: 'Allow Java projects', allowHybrid: 'Allow web projects', allowGradle: 'Allow Gradle projects (needs the Gradle builder image)', allowDelegatedAdmin: 'Allow delegated administrators' };
    const inputs = Object.entries(labels).map(([k, label]) => {
      const bool = typeof s[k] === 'boolean';
      const input = h('input', { name: k, type: bool ? 'checkbox' : 'number', disabled: !me.owner });
      if (bool) input.checked = s[k]; else input.value = s[k];
      return bool ? h('label', { class: 'check' }, input, label) : field(label, input);
    });
    return [card('Limits and features', !me.owner && h('p', { class: 'note' }, 'Only the owner can change these.'), h('form', { class: 'stack-v', onsubmit: act(async (e) => {
      const data = {};
      for (const i of e.target.querySelectorAll('input')) data[i.name] = i.type === 'checkbox' ? i.checked : Number(i.value);
      await send('/admin/settings', 'PATCH', data);
      toast('Settings saved');
    }) }, h('div', { class: 'grid' }, inputs), me.owner && h('div', {}, h('button', { class: 'btn' }, 'Save settings'))))];
  },
  async audit() {
    const [s, logs] = await Promise.all([api('/admin/security'), api('/admin/logs')]);
    const yes = (v) => (v ? 'Yes' : 'No');
    return [card('Security posture', table(['Control', 'State'], [['HTTPS enforced', s.https ? 'Yes' : 'No (development mode)'], ['Build isolation', s.buildIsolation === 'docker' ? 'Docker container' : 'Process only: NOT a sandbox'],
      ['Gradle build network', s.gradleNetwork], ['Job queue', s.queue], ['Malware scanner', s.malwareScanner ? 'Enabled' : 'Not configured'], ['Google sign-in configured', yes(s.googleSignIn)], ['Delegated administrators', yes(s.delegatedAdmin)],
      ['Active sessions', String(s.activeSessions)], ['Rejected sign-ins, last 24 h', String(s.failedLogins24h)], ['Session lifetime', `${s.sessionMinutes} min (idle ${s.idleMinutes} min)`]])),
    card('Audit log', table(['Time', 'Actor', 'Action', 'Detail', 'IP'], logs.map((l) => [fmtDate(l.created_at), l.actor || 'system', l.action, l.detail, l.ip || '–'])))];
  },
};

function editUser(u) {
  const name = h('input', { value: u.name, maxlength: 100 });
  const role = h('select', { disabled: !me.owner }, h('option', { value: 'USER' }, 'User'), h('option', { value: 'ADMIN' }, 'Delegated administrator'));
  role.value = u.role;
  const d = modal(`Edit ${u.email}`, field('Name', name), field('Role', role), h('button', { class: 'btn', onclick: act(async () => {
    await send(`/users/${u.id}`, 'PATCH', { name: name.value, ...(me.owner ? { role: role.value } : {}) });
    d.close(); await render(true);
  }) }, 'Save'));
}

// ---- shell ----
const aside = h('aside', { id: 'nav' });
const link = (href, [ic, label], on) => h('a', { href, class: on ? 'on' : '', 'aria-current': on ? 'page' : null }, icon(ic), label);
const logout = act(async () => { await api('/auth/logout', { method: 'POST' }); location.href = '/login.html'; });
aside.append(h('a', { class: 'brand', href: '/app.html' }, h('img', { src: '/assets/logo.svg', alt: '' }), 'Java2APK'),
  ...(ADMIN ? [h('div', { class: 'group' }, 'Administration'), ...Object.entries(ADMIN_PAGES).map(([k, v]) => link(`#${k}`, v, k === page)), h('div', { class: 'group' }, 'Personal'), link('/app.html', ['arrow-right', 'My workspace'])]
    : [...Object.entries(USER_PAGES).map(([k, v]) => link(`#${k}`, v, k === page)), ...(me.admin ? [h('div', { class: 'group' }, 'Administration'), link('/admin.html', ['shield-check', 'Admin panel'])] : [])]),
  h('span', { class: 'grow' }), h('button', { onclick: logout }, icon('log-out'), 'Sign out'));
aside.addEventListener('click', (e) => { if (e.target.closest('a')) aside.classList.remove('open'); });

const menu = h('div', { class: 'menu', hidden: true });
const dot = h('span', { class: 'dot', hidden: true });
let notes = [];
const loadNotes = async () => { notes = await api('/notifications'); dot.hidden = !notes.some((n) => !n.read); };
const search = () => {
  const q = document.getElementById('search').value.toLowerCase();
  for (const el of document.querySelectorAll('main [data-search]')) el.hidden = !el.textContent.toLowerCase().includes(q);
};
const body = h('div', { class: 'stack-v' });
document.body.replaceChildren(h('div', { class: 'layout' }, aside, h('div', {},
  h('header', {},
    h('button', { class: 'icon-btn burger', 'aria-label': 'Menu', 'aria-controls': 'nav', onclick: () => aside.classList.toggle('open') }, icon('menu')),
    h('input', { id: 'search', type: 'search', placeholder: 'Filter this page…', 'aria-label': 'Filter this page', oninput: search }),
    h('span', { class: 'grow' }),
    h('button', { class: 'icon-btn', 'aria-label': 'Notifications', onclick: act(async () => {
      if (!menu.hidden) { menu.hidden = true; return; }
      await loadNotes();
      menu.replaceChildren(...(notes.length ? notes.map((n) => h('p', { class: 'wrap' }, n.message, h('br'), h('small', { class: 'muted' }, fmtDate(n.created_at)))) : [h('p', {}, 'No notifications.')]));
      menu.hidden = false;
      await api('/notifications/read', { method: 'POST' });
      dot.hidden = true;
    }) }, icon('bell'), dot),
    menu),
  h('main', {}, h('h1', {}, PAGES[page][1]), body))));

let last = '';
async function render(force) {
  const views = ADMIN ? adminViews : userViews;
  const nodes = (await views[page]()).filter(Boolean);
  const next = nodes.map((n) => n.outerHTML).join('');
  // swap only on change, so buttons do not move under the pointer
  if (force || next !== last) {
    last = next;
    body.replaceChildren(...nodes);
    search();
  }
}
await act(() => render(true))();
loadNotes().catch(() => {});
// Live refresh for pages that show status. Forms are never redrawn under the user.
if (['overview', 'approvals', 'projects', 'queue', 'active', 'history', 'logs'].includes(page)) {
  setInterval(() => { if (!document.hidden && !document.querySelector('dialog')) render().catch(() => {}); }, 3000);
}
