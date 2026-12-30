// The phone app reuses the server worker's wrapper activities.
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../worker/compiler/compile.js'), 'utf8');
const cut = (name) => src.slice(src.indexOf(`const ${name} =`), src.indexOf('`;\n', src.indexOf(`const ${name} =`)) + 2);
const argb = src.slice(src.indexOf('const argb ='), src.indexOf('\n', src.indexOf('const argb =')));
const make = new Function(`${argb}\n${cut('consoleActivity')}\n${cut('webActivity')}\nreturn { consoleActivity, webActivity };`)();
// phone builds keep the defaults; external links stay blocked and there is no splash screen
const app = { statusBarColor: '#0b1020', navBarColor: '#0b1020', splashColor: '#0b1020', splashMs: 0, javascript: true, domStorage: true, zoom: false, externalLinks: 'block' };
fs.writeFileSync(path.join(process.argv[2], 'console.java.txt'), make.consoleActivity('%PKG%', '%MAIN%'));
fs.writeFileSync(path.join(process.argv[2], 'web.java.txt'), make.webActivity('%PKG%', undefined, app, false));
