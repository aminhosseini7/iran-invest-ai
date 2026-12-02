import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

async function files(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    const children = await Promise.all(entries.map((entry) => {
        const path = join(dir, entry.name);
        return entry.isDirectory() ? files(path) : path;
    }));
    return children.flat().sort();
}

const modules = await files('src');
for (const file of modules.filter((file) => file.endsWith('.js'))) {
    const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(1);
}
await mkdir('dist', { recursive: true });
await cp('src', 'dist/src', { recursive: true });
await cp('public', 'dist', { recursive: true });
await cp('index.html', 'dist/index.html');
const shellFiles = ['index.html', ...modules, ...(await files('public')).map((file) => file.slice(7)).filter((file) => !['sw.js', '_headers', 'config.json'].includes(file))];
const hash = createHash('sha256');
for (const file of [...modules, ...await files('public'), 'index.html']) hash.update(await readFile(file));
const sw = (await readFile('public/sw.js', 'utf8'))
    .replace('__SHELL_HASH__', hash.digest('hex').slice(0, 12))
    .replace('["__SHELL_FILES__"]', JSON.stringify(shellFiles));
await writeFile('dist/sw.js', sw);
console.log(`Built ${shellFiles.length} static files in dist/`);
