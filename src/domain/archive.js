import { parseMarketCsv, sourceLink } from './market.js';

export const archiveChoices = {
    foolad: 'فولاد مبارکه',
    tedpix: 'شاخص کل بورس',
};

const pathPrefix = '/market-archives/';
const manifestFile = pathPrefix + 'sources.json';

async function readFile(fetcher, path) {
    const response = await fetcher(path);
    if (!response.ok) throw new Error('آرشیو از این نسخهٔ برنامه دریافت نشد.');
    return response;
}

export async function loadArchive(id, fetcher = (path) => fetch(path)) {
    if (!Object.hasOwn(archiveChoices, id)) throw new Error('این آرشیو در فهرست موجود نیست.');

    const manifest = await (await readFile(fetcher, manifestFile)).json();
    const meta = manifest[id];
    if (!meta || typeof meta.file !== 'string' || !/^[a-z0-9-]+\.csv$/.test(meta.file) ||
        !Number.isInteger(meta.observations) || !/^[a-f0-9]{64}$/.test(meta.sha256)) {
        throw new Error('مشخصات آرشیو معتبر نیست.');
    }

    const sourceUrl = sourceLink(meta.sourceUrl);
    const licenseUrl = sourceLink(meta.licenseUrl);
    const fileUrl = pathPrefix + meta.file;
    const csv = await (await readFile(fetcher, fileUrl)).text();
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(csv));
    const digest = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
    if (digest !== meta.sha256) throw new Error('محتوای فایل با نسخهٔ ثبت‌شدهٔ آرشیو یکسان نیست.');

    // The reported values are for display. This unit is never sent to the market ledger.
    const bars = parseMarketCsv(csv, { currency: 'REPORTED' }, 'REPORTED');
    if (bars.length !== meta.observations || bars[0].day !== meta.first || bars.at(-1).day !== meta.last) {
        throw new Error('بازه یا تعداد مشاهده‌های آرشیو ناسازگار است.');
    }

    return {
        ...meta, sourceUrl, licenseUrl, fileUrl,
        points: bars.map((bar) => ({ day: bar.day, value: bar.close })),
    };
}
