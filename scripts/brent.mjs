import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const source = 'https://www.eia.gov/dnav/pet/hist/RBRTED.htm';

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function parseBrent(html, until = new Date().toISOString().slice(0, 10)) {
    const dates = new Map();
    for (const match of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const cells = [...match[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((item) =>
            item[1].replace(/<[^>]+>/g, '').replace(/&nbsp;|\u00a0/g, ' ').trim());
        const week = cells[0]?.match(/^(\d{4}) ([A-Z][a-z]{2})-\s*(\d{1,2}) to [A-Z][a-z]{2}-\s*\d{1,2}$/);
        if (!week || cells.length !== 6) continue;
        const month = months.indexOf(week[2]);
        if (month < 0) continue;
        const beginning = Date.UTC(Number(week[1]), month, Number(week[3]));
        if (new Date(beginning).getUTCDay() !== 1) continue;
        cells.slice(1).forEach((value, i) => {
            if (!/^\d+\.\d{2}$/.test(value) || Number(value) <= 0) return;
            const key = new Date(beginning + i * 86_400_000).toISOString().slice(0, 10);
            if (key <= until) dates.set(key, value);
        });
    }
    if (!dates.size) throw new Error('No price observations matched the EIA archive.');
    return [...dates].sort(([a],[b]) => a.localeCompare(b));
}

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
