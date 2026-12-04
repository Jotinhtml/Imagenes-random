// Copia pdf.js y el generador de QR a public/vendor para que el sitio
// no dependa de ningún CDN externo.
import { cpSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
const out = join(root, 'public', 'vendor');

if (!existsSync(join(nm, 'pdfjs-dist'))) {
  console.log('vendor: node_modules no existe todavía, se omite.');
  process.exit(0);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'pdfjs', 'build'), { recursive: true });

const p = join(nm, 'pdfjs-dist');
// Se usa la compilación "legacy": trae sus propios polyfills (Map.getOrInsertComputed,
// Promise.try, etc.). La compilación moderna los llama directo y falla en navegadores
// que no tengan esas funciones, que es lo que pasa en muchas computadoras.
for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
  cpSync(join(p, 'legacy', 'build', f), join(out, 'pdfjs', 'build', f));
}
for (const d of ['cmaps', 'standard_fonts', 'wasm', 'iccs', 'image_decoders']) {
  cpSync(join(p, d), join(out, 'pdfjs', d), { recursive: true });
}
mkdirSync(join(out, 'qr'), { recursive: true });
cpSync(join(nm, 'qrcode-generator', 'dist', 'qrcode.mjs'), join(out, 'qr', 'qrcode.mjs'));
console.log('vendor: listo');
