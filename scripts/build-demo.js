'use strict';
// Monta a versão de demonstração (GitHub Pages) em _site/:
// copia public/ e troca js/config.js para o modo "demo" (dados só no navegador).
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const out = path.join(root, '_site');

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'public'), out, { recursive: true });
fs.writeFileSync(
  path.join(out, 'js', 'config.js'),
  "// Versão de demonstração: tudo fica salvo no navegador de quem usa.\nwindow.CLASSPORTAL_CONFIG = { mode: 'demo', apiBase: '' };\n"
);
fs.writeFileSync(path.join(out, '.nojekyll'), '');
fs.copyFileSync(path.join(out, 'index.html'), path.join(out, '404.html'));
console.log(`Demonstração pronta em ${out}`);
