import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { brentUrl as source, parseBrent } from '../supabase/functions/iran-invest-sync/index.ts';

export { source, parseBrent };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const file = process.argv[2];
    let html;
    if (file) html = await readFile(file, 'utf8');
    else {
        const response = await fetch(source, { signal: AbortSignal.timeout(12_000) });
        if (!response.ok) throw new Error('EIA returned HTTP ' + response.status);
        html = await response.text();
    }
    const rows = parseBrent(html).slice(-180);
    process.stdout.write('date,close\n' + rows.map((row) => row.join(',')).join('\n') + '\n');
}
