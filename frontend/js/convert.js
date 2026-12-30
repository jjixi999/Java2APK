// "New conversion": choose a file or folder, describe the app, confirm, upload with progress.
import { h, icon, act, toast, card, field, fmtSize } from './ui.js';
import { me } from './api.js';
import { zipFolder, fromDrop } from './zipfolder.js';

export function convertPage() {
  const limit = me.maxUploadMb * 1048576;
  let chosen = null; // { name, blob }
  const picked = h('p', { class: 'muted small' }, 'Nothing chosen yet.');
  const text = (attrs) => h('input', { type: 'text', ...attrs });
  const name = text({ maxlength: 60, required: true });
  const pkg = text({ maxlength: 100, placeholder: 'com.example.myapp (optional)', pattern: '[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+' });
  const versionName = text({ value: '1.0', maxlength: 30, required: true });
  const versionCode = h('input', { type: 'number', value: 1, min: 1, max: 2100000000, required: true });
  const description = h('textarea', { rows: 2, maxlength: 1000 });
  const select = (options) => h('select', {}, options.map(([v, l]) => h('option', { value: v }, l)));
  const color = () => h('input', { type: 'color', value: '#0b1020' });
  const check = (on) => { const c = h('input', { type: 'checkbox' }); c.checked = on; return c; };
  const orientation = select([['auto', 'Automatic'], ['portrait', 'Portrait'], ['landscape', 'Landscape']]);
  const statusBarColor = color(); const navBarColor = color(); const splashColor = color();
  const splashMs = select([['0', 'No splash screen'], ['1000', '1 second'], ['2000', '2 seconds']]);
  const externalLinks = select([['block', 'Block them'], ['browser', 'Open in the phone browser'], ['inapp', 'Open HTTPS pages inside the app']]);
  const internet = check(false); const javascript = check(true); const domStorage = check(true); const zoom = check(false);
  const icon_ = h('input', { type: 'file', accept: 'image/png' });
  const confirm = check(false);
  confirm.required = true;
  const bar = h('progress', { max: 100, value: 0, hidden: true });
  const result = h('div', {});
  const send = h('button', { class: 'btn', type: 'submit', disabled: true }, icon('cloud-upload'), 'Submit for approval');

  const choose = (label, blob, fileName) => {
    if (!blob.size || blob.size > limit) throw new Error(`${label}: must be between 1 byte and ${me.maxUploadMb} MB`);
    chosen = { blob, name: fileName };
    picked.textContent = `${label} (${fmtSize(blob.size)})`;
    if (!name.value) name.value = fileName.replace(/\.(zip|java)$/i, '').slice(0, 60);
    send.disabled = false;
  };
  const chooseFile = (f) => {
    if (!/\.(zip|java)$/i.test(f.name)) throw new Error('Choose a .zip, a .java file or a folder');
    choose(f.name, f, f.name);
  };
  const chooseFolder = async (entries, folder) => choose(`Folder ${folder} (${entries.length} files)`, await zipFolder(entries, limit), `${folder}.zip`);

  const file = h('input', { type: 'file', accept: '.zip,.java', hidden: true, onchange: act(async () => { if (file.files[0]) chooseFile(file.files[0]); }) });
  const dir = h('input', { type: 'file', webkitdirectory: true, hidden: true, onchange: act(async () => {
    const list = [...dir.files];
    if (list.length) await chooseFolder(list.map((f) => ({ path: f.webkitRelativePath, file: f })), list[0].webkitRelativePath.split('/')[0]);
  }) });
  const drop = h('div', { class: 'drop' }, icon('cloud-upload'), h('h3', {}, 'Drag and drop a ZIP, a .java file or a project folder'),
    h('p', { class: 'muted small' }, `Up to ${me.maxUploadMb} MB. Android (Java, Kotlin, Gradle) or web (HTML, CSS, JavaScript).`),
    h('div', { class: 'row' }, h('button', { class: 'btn alt', type: 'button', onclick: () => file.click() }, icon('file-text'), 'Choose file'),
      h('button', { class: 'btn alt', type: 'button', onclick: () => dir.click() }, icon('folder-up'), 'Choose folder')), picked, file, dir);
  for (const ev of ['dragover', 'dragleave', 'drop']) {
    drop.addEventListener(ev, act(async (e) => {
      e.preventDefault();
      drop.classList.toggle('over', ev === 'dragover');
      if (ev !== 'drop') return;
      const files = [...e.dataTransfer.files];
      const found = await fromDrop(e.dataTransfer.items);
      if (found.folder) await chooseFolder(found.entries, found.folder);
      else if (files.length === 1) chooseFile(files[0]);
      else throw new Error('Drop one file or one folder');
    }));
  }

  // XMLHttpRequest because fetch() cannot report upload progress.
  const upload = (meta) => new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/uploads');
    x.setRequestHeader('Content-Type', /\.java$/i.test(chosen.name) ? 'text/x-java' : 'application/zip');
    x.setRequestHeader('X-CSRF-Token', me.csrf);
    x.setRequestHeader('X-File-Name', encodeURIComponent(chosen.name));
    x.setRequestHeader('X-Project-Meta', encodeURIComponent(JSON.stringify(meta)));
    x.upload.onprogress = (e) => { bar.value = (e.loaded / e.total) * 100; };
    x.onloadend = () => {
      let data = {};
      try { data = JSON.parse(x.responseText); } catch { /* aborted */ }
      if (x.status === 201) ok(data); else no(new Error(data.error || 'Upload failed'));
    };
    x.send(chosen.blob);
  });

  const form = h('form', { class: 'stack-v', onsubmit: act(async () => {
    const image = icon_.files[0];
    if (image && image.size > 512 * 1024) throw new Error('The icon must be 512 KB or smaller');
    bar.hidden = false; bar.value = 0;
    const done = await upload({
      name: name.value.trim(), packageName: pkg.value.trim(), versionName: versionName.value.trim(), versionCode: Number(versionCode.value), description: description.value,
      app: { orientation: orientation.value, statusBarColor: statusBarColor.value, navBarColor: navBarColor.value, splashColor: splashColor.value,
        splashMs: Number(splashMs.value), internet: internet.checked, javascript: javascript.checked, domStorage: domStorage.checked, zoom: zoom.checked, externalLinks: externalLinks.value },
    });
    if (image) {
      const res = await fetch(`/api/projects/${done.id}/icon`, { method: 'PUT', headers: { 'Content-Type': 'image/png', 'X-CSRF-Token': me.csrf }, body: image });
      if (!res.ok) toast(`Uploaded, but the icon was not accepted: ${(await res.json()).error}`, true);
    }
    toast('Uploaded. Waiting for approval.');
    result.replaceChildren(h('div', { class: 'note ok' }, `Submitted as project #${done.id}: ${done.kind === 'WEB' ? 'web pages in an Android WebView' : `native Android build (${done.type})`}. `, h('a', { href: '#projects' }, 'See My projects.')),
      ...[...done.problems, ...done.warnings].map((w) => h('div', { class: 'note' }, w)));
    form.reset(); chosen = null; send.disabled = true; bar.hidden = true; picked.textContent = 'Nothing chosen yet.';
  }) },
  card('1. Your project', drop),
  card('2. App details', h('div', { class: 'grid' }, field('Project and app name', name), field('Package name', pkg), field('Version name', versionName), field('Version code', versionCode)),
    field('Description for the reviewer', description)),
  card('3. App options', h('details', {}, h('summary', {}, 'Icon, splash, colours, orientation, WebView'),
    h('p', { class: 'small muted' }, 'Used for web and plain Java projects. Gradle projects keep their own settings.'),
    h('div', { class: 'grid' }, field('Icon (square PNG)', icon_), field('Orientation', orientation), field('Splash screen', splashMs), field('Splash colour', splashColor),
      field('Status bar colour', statusBarColor), field('Navigation bar colour', navBarColor), field('Links to other sites (web apps)', externalLinks)),
    h('div', { class: 'grid' }, [[internet, 'Internet permission'], [javascript, 'JavaScript'], [domStorage, 'Local storage'], [zoom, 'Pinch zoom']].map(([c, l]) => h('label', { class: 'check' }, c, l))))),
  card('4. Confirm', h('label', { class: 'check' }, confirm, 'I have the right to build this code and understand an administrator will inspect it.'),
    bar, h('div', { class: 'row' }, send), result));
  return form;
}
