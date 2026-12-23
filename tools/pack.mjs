// dist/win-unpacked klasöründen tek dosyalık dist/XR-SensLab.exe üretir (bkz. portable.nsi).
// Önce: electron-builder --win dir --x64
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.join(root, 'dist', 'win-unpacked');
const asar = path.join(app, 'resources', 'app.asar');
const out = path.join(root, 'dist', 'XR-SensLab.exe');

if (!existsSync(asar)) {
  console.error(`Paket bulunamadı: ${asar}\nÖnce "npm run dist" ile electron-builder adımını çalıştır.`);
  process.exit(1);
}
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
// Aynı sürüm yeniden derlenirse de eski kopya kullanılmasın: kimlik içerikten gelir
const hash = createHash('sha256').update(readFileSync(asar)).update(readFileSync(path.join(root, 'tools', 'portable.nsi'))).digest('hex').slice(0, 8);

const require = createRequire(import.meta.url);
const builderRequire = createRequire(require.resolve('electron-builder/package.json'));
const lib = path.dirname(builderRequire.resolve('app-builder-lib/package.json'));
const { getMakeNsisPath } = require(path.join(lib, 'out', 'toolsets', 'windows.js'));
const makensis = await getMakeNsisPath(undefined, undefined);

const defs = { OUT: out, ICON: path.join(root, 'build', 'icon.ico'), APP: app, VERSION: version, BUILD_ID: `${version}-${hash}` };
const args = ['-V2', '-WX', '-INPUTCHARSET', 'UTF8', ...Object.entries(defs).map(([k, v]) => `-D${k}=${v}`), path.join(root, 'tools', 'portable.nsi')];
const run = spawnSync(makensis.path, args, { stdio: 'inherit', env: { ...process.env, ...makensis.env } });
if (run.status !== 0) {
  console.error(run.error?.message || `makensis ${run.status} koduyla bitti.`);
  process.exit(1);
}
console.log(`${out}  ${(statSync(out).size / 1048576).toFixed(1)} MB  (${defs.BUILD_ID})`);
