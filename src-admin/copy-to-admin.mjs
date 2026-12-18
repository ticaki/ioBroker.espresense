// Copies the vite build (module federation remote) to ../admin/custom, where jsonConfig loads it from.
import { cpSync, existsSync, rmSync } from 'node:fs';

const src = './build';
const dest = '../admin/custom';
if (!existsSync(src)) {
    console.error('No build directory - run vite build first');
    process.exit(1);
}
rmSync(dest, { recursive: true, force: true });
cpSync(src, dest, { recursive: true });
console.log(`copied ${src} -> ${dest}`);
