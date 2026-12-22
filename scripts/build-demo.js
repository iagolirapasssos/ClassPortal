'use strict';
// Monta a versão do GitHub Pages em _site/: copia public/ e troca js/config.js.
// Modo padrão "p2p" (completo, sem servidor). Use MODE=demo para a demonstração antiga.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const out = path.join(root, '_site');

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'public'), out, { recursive: true });
const mode = process.env.MODE === 'demo' ? 'demo' : 'p2p';
fs.writeFileSync(
  path.join(out, 'js', 'config.js'),
  `// Versão do GitHub Pages (${mode}): sem servidor.\nwindow.CLASSPORTAL_CONFIG = { mode: '${mode}', apiBase: '' };\n`
);
fs.writeFileSync(path.join(out, '.nojekyll'), '');
fs.copyFileSync(path.join(out, 'index.html'), path.join(out, '404.html'));
console.log(`Site (${mode}) pronto em ${out}`);
