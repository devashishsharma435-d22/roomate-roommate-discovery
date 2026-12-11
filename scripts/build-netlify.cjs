const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'dist');
const assets = ['index.html', 'styles.css', 'responsive.css', 'admin.css', 'india.css', 'locales.js', 'script.js', 'robots.txt', 'sitemap.xml'];

fs.mkdirSync(output, { recursive: true });
for (const asset of assets) fs.copyFileSync(path.join(root, asset), path.join(output, asset));
console.log(`Prepared ${assets.length} ROOMATE site files for Netlify.`);
