export const brentUrl = 'https://www.eia.gov/dnav/pet/hist/RBRTED.htm';

const sources = {
    brent: { url: brentUrl, maxBytes: 1_200_000 },
    dgs10: { url: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10&cosd=2025-12-01', maxBytes: 80_000 },
    mehr: { url: 'https://www.mehrnews.com/rss', maxBytes: 200_000 },
    irna: { url: 'https://www.irna.ir/rss', maxBytes: 200_000 },
    eia_news: { url: 'https://www.eia.gov/rss/todayinenergy.xml', maxBytes: 200_000 },
};
const articleHosts = {
    mehr: ['www.mehrnews.com', 'mehrnews.com'],
    irna: ['www.irna.ir', 'irna.ir'],
    eia_news: ['www.eia.gov'],
};
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const byte = new TextEncoder();
const dayMillis = 86_400_000;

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
        const monday = new Date(beginning);
        if (monday.getUTCDay() !== 1 || monday.getUTCMonth() !== month || monday.getUTCDate() !== Number(week[3])) continue;
        cells.slice(1).forEach((value, i) => {
            if (!/^\d{1,6}\.\d{2}$/.test(value) || Number(value) <= 0) return;
            const key = new Date(beginning + i * dayMillis).toISOString().slice(0, 10);
            if (key <= until) dates.set(key, value);
        });
    }
    if (!dates.size) throw new Error('No price observations matched the EIA archive.');
    return [...dates].sort(([a],[b]) => a.localeCompare(b));
}

export function parseYieldCsv(csv, until) {
    const [header, ...lines] = csv.trim().split(/\r?\n/);
    if (header !== 'observation_date,DGS10') throw new Error('Invalid H.15 series header.');
    const rows = new Map();
    for (const line of lines) {
        const [day, value, extra] = line.split(',');
        if (extra !== undefined || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
            new Date(day).toISOString().slice(0, 10) !== day || value === undefined) throw new Error('Invalid H.15 observation.');
        if (!value || value === '.' || day > until) continue;
        if (!/^-?\d{1,2}(\.\d{1,6})?$/.test(value) || rows.has(day)) throw new Error('Invalid H.15 value.');
        rows.set(day, value);
    }
    return [...rows].sort(([a],[b]) => a.localeCompare(b));
}

function xmlValue(field) {
    const literal = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(field.trim());
    if (literal) return literal[1].trim();
    const entities = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"', nbsp: ' ' };
    return field.trim().replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|apos|quot|nbsp);/gi, (whole, entity) => {
        if (entity[0] !== '#') return entities[entity.toLowerCase()] ?? whole;
        const number = entity[1].toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
        return number >= 32 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)
            ? String.fromCodePoint(number) : whole;
    });
}

function rssField(item, name) {
    return xmlValue(new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)</' + name + '>', 'i').exec(item)?.[1] ?? '');
}

function articleUrl(value, source) {
    try {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
            !articleHosts[source]?.includes(url.hostname)) return '';
        url.protocol = 'https:';
        url.hash = '';
        if (source !== 'eia_news') {
            if (!/^\/news\/\d+(?:\/|$)/.test(url.pathname)) return '';
            url.search = '';
        } else if (url.pathname !== '/todayinenergy/detail.php' || !/^\d+$/.test(url.searchParams.get('id') ?? '')) {
            return '';
        }
        for (const name of [...url.searchParams.keys()]) {
            if (/^(utm_|fbclid$|gclid$)/i.test(name)) url.searchParams.delete(name);
        }
        return url.href.length <= 500 ? url.href : '';
    } catch { return ''; }
}

export function parseFeed(xml, source, now = Date.now()) {
    if (!Object.hasOwn(articleHosts, source) || /<!DOCTYPE|<!ENTITY/i.test(xml) || !/<rss\b/i.test(xml)) {
        throw new Error('Invalid RSS feed.');
    }
    const byUrl = new Map();
    const cutoff = now - 30 * dayMillis;
    for (const [, item] of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
        const title = rssField(item, 'title').replace(/[\x00-\x20\u007f]+/g, ' ').trim().slice(0, 300);
        const url = articleUrl(rssField(item, 'link'), source);
        const date = rssField(item, 'pubDate');
        const timestamp = /(?:[+-]\d{4}|GMT|UTC|EST|EDT)$/i.test(date) ? Date.parse(date) : NaN;
        if (title.length < 2 || !url || byUrl.has(url) || !Number.isFinite(timestamp) || timestamp > now || timestamp < cutoff) continue;
        byUrl.set(url, { title, url, publishedAt: new Date(timestamp).toISOString() });
    }
    if (!byUrl.size) throw new Error('No usable articles.');
    return [...byUrl.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, 30);
}

async function boundedBody(response, limit) {
    const declared = Number(response.headers.get('content-length'));
    if (declared > limit || !response.body) {
        await response.body?.cancel();
        throw new Error('BODY_SIZE');
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > limit) {
                await reader.cancel();
                throw new Error('BODY_SIZE');
            }
            chunks.push(value);
        }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    const label = /charset="?iso-8859-1/i.test(response.headers.get('content-type') ?? '') ||
        /encoding=["']ISO-8859-1["']/i.test(new TextDecoder().decode(bytes.slice(0, 100))) ? 'iso-8859-1' : 'utf-8';
    return new TextDecoder(label).decode(bytes);
}

export async function collectSource(id, fetcher, now = Date.now()) {
    if (!Object.hasOwn(sources, id)) return { status: 'invalid' };
    const source = sources[id];
    const reference = id === 'brent' || id === 'dgs10';
    const csv = id === 'dgs10';
    let document;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const response = await fetcher(source.url, {
                redirect: 'error',
                signal: AbortSignal.timeout(8000),
                headers: { Accept: csv ? 'text/csv, application/csv' : id === 'brent' ? 'text/html' : 'application/rss+xml, application/xml, text/xml' },
            });
            if (!response.ok) {
                await response.body?.cancel();
                if (response.status < 500 && response.status !== 429) return { status: 'unavailable' };
                continue;
            }
            document = await boundedBody(response, source.maxBytes);
            break;
        } catch (error) {
            if (error?.message === 'BODY_SIZE') return { status: 'invalid' };
        }
    }
    if (!document) return { status: 'unavailable' };
    try {
        if (!reference) return { status: 'ok', rows: parseFeed(document, id, now) };
        const until = new Date(now).toISOString().slice(0, 10);
        const items = (csv ? parseYieldCsv(document, until) : parseBrent(document, until)).slice(-260);
        if (items.length < 50 || Date.parse(items.at(-1)[0]) < now - 15 * dayMillis) return { status: 'invalid' };
        return { status: 'ok', rows: items.map(([day, close]) => ({ day, close })) };
    } catch { return { status: 'invalid' }; }
}

function rpcClient(fetcher, env) {
    const origin = new URL(env('SUPABASE_URL') ?? '');
    if (origin.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/.test(origin.hostname) ||
        origin.username || origin.password || origin.port) throw new Error('SUPABASE_URL');
    const keys = env('SUPABASE_SECRET_KEYS');
    const secret = keys ? JSON.parse(keys).default : null;
    const legacy = env('SUPABASE_SERVICE_ROLE_KEY');
    const headers = { 'Content-Type': 'application/json' };
    if (typeof secret === 'string' && secret.startsWith('sb_secret_')) {
        headers.apikey = secret;
    } else if (typeof legacy === 'string' && legacy.split('.').length === 3) {
        headers.apikey = legacy;
        headers.Authorization = 'Bearer ' + legacy;
    } else throw new Error('SUPABASE_KEY');

    return async (name, body) => {
        const response = await fetcher(origin.origin + '/rest/v1/rpc/' + name, {
            method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) {
            await response.body?.cancel();
            throw new Error('DATABASE_REQUEST');
        }
        if (response.status === 204) return null;
        return response.json();
    };
}

function b64url(bytes) {
    return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function encodedObject(value) { return b64url(byte.encode(JSON.stringify(value))); }

export async function generateVapid() {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    return {
        publicKey: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)),
        privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey),
    };
}

export function pushDestination(value) {
    try {
        if (typeof value !== 'string' || value.length > 2048) return null;
        const url = new URL(value);
        const allowed = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)?web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/i;
        return url.protocol === 'https:' && allowed.test(url.hostname) && !url.port &&
            !url.username && !url.password && !url.hash && url.pathname.length > 1 ? url : null;
    } catch { return null; }
}

export async function pushAuthorization(destination, key, subject, now = Date.now()) {
    const jwt = [
        encodedObject({ typ: 'JWT', alg: 'ES256' }),
        encodedObject({ aud: destination.origin, exp: Math.floor(now / 1000) + 3600, sub: subject }),
    ].join('.');
    const privateKey = await crypto.subtle.importKey('jwk', key.privateKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, byte.encode(jwt));
    return 'vapid t=' + jwt + '.' + b64url(signature) + ', k=' + key.publicKey;
}

function deliveryStatus(code, push = false) {
    if (push && (code === 404 || code === 410)) return 'expired';
    if (code === 429 || code >= 500) return 'retry';
    return code >= 200 && code < 300 ? 'sent' : 'failed';
}

export async function sendDelivery(item, vapid, telegram, env, fetcher) {
    try {
        if (item.channel === 'push') {
            const to = pushDestination(item.endpoint);
            if (!to || !vapid) return 'failed';
            const authorization = await pushAuthorization(to, vapid, new URL(env('SUPABASE_URL')).origin);
            const response = await fetcher(to.href, {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6500),
                headers: { Authorization: authorization, TTL: '3600', Urgency: 'normal', Topic: item.id.replaceAll('-', '') },
            });
            await response.body?.cancel();
            return deliveryStatus(response.status, true);
        }
        if (item.channel !== 'telegram' || !telegram) return 'failed';
        const response = await fetcher('https://api.telegram.org/bot' + telegram.token + '/sendMessage', {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6500),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: telegram.chat, text: 'ایران اینوست · یک اعلان تازه در برنامه دارید.' }),
        });
        if (!response.ok) {
            await response.body?.cancel();
            return deliveryStatus(response.status);
        }
        const body = await response.json();
        return body?.ok === true ? 'sent' : 'failed';
    } catch {
        // The provider may already have accepted the send before the connection broke.
        return 'uncertain';
    }
}

function telegramSettings(env) {
    const token = env('IRAN_INVEST_TELEGRAM_BOT_TOKEN');
    const chat = env('IRAN_INVEST_TELEGRAM_CHAT_ID');
    const owner = env('IRAN_INVEST_TELEGRAM_OWNER_ID');
    if (!/^\d{5,16}:[A-Za-z0-9_-]{20,80}$/.test(token ?? '') ||
        !/^-?\d{5,20}$/.test(chat ?? '') || !uuid.test(owner ?? '')) return null;
    return { token, chat, owner };
}

export function createWorker(env, fetcher = fetch) {
    return async (request) => {
        if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
        if (!/^application\/json(?:$|;)/i.test(request.headers.get('content-type') ?? '')) return new Response(null, { status: 415 });
        let run;
        try {
            const body = JSON.parse(await boundedBody(request, 128));
            if (body && Object.keys(body).length === 1 && typeof body.run === 'string' && uuid.test(body.run)) run = body.run;
        } catch { /* Invalid input never claims a job. */ }
        if (!run) return new Response(null, { status: 400 });

        try {
            const rpc = rpcClient(fetcher, env);
            const claim = await rpc('invest_worker_claim', { p_run: run });
            if (!claim) return new Response(null, { status: 403 });
            const results = await Promise.all(claim.sources.map(async (id) => [id, await collectSource(id, fetcher)]));
            if (!claim.hasPushKey) {
                try {
                    const key = await generateVapid();
                    await rpc('invest_worker_vapid', { p_run: run, p_public: key.publicKey, p_private: key.privateKey });
                } catch { /* A push provisioning error must leave source ingestion available. */ }
            }
            const result = await rpc('invest_worker_finish', {
                p_run: run, p_results: Object.fromEntries(results), p_region: env('SB_REGION') ?? null,
            });
            const telegram = telegramSettings(env);
            let delivery = 'ok';
            try {
                const batch = await rpc('invest_worker_deliveries', { p_run: run, p_telegram_owner: telegram?.owner ?? null });
                if (batch.items.length) {
                    const statuses = await Promise.all(batch.items.map(async (item) => ({
                        id: item.id, status: await sendDelivery(item, batch.vapid, telegram, env, fetcher),
                    })));
                    await rpc('invest_worker_delivered', { p_run: run, p_results: statuses });
                }
            } catch { delivery = 'unavailable'; }
            return Response.json({ status: result, delivery });
        } catch { return Response.json({ status: 'unavailable' }, { status: 502 }); }
    };
}

if (globalThis.Deno?.serve) {
    Deno.serve(createWorker((key) => Deno.env.get(key)));
}
