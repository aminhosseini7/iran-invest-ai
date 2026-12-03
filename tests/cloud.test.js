import assert from 'node:assert/strict';
import test from 'node:test';
import { brentUrl, collectSource, createWorker, generateVapid, parseFeed, parseYieldCsv, pushAuthorization, pushDestination, sendDelivery } from '../supabase/functions/iran-invest-sync/index.ts';
import { portfolioRisk } from '../src/domain/market.js';
import { emptyPortfolio } from '../src/domain/model.js';
import { cloudHealth, evaluationDetail } from '../src/components/operations.js';

const now = Date.parse('2026-12-03T02:00:00Z');
const at = new Date(now - 3600000).toUTCString();
const news = (items) => '<?xml version="1.0"?><rss><channel>' + items.join('') + '</channel></rss>';
function item(title, url, date = at) {
    return '<item><title>' + title + '</title><link>' + url + '</link><pubDate>' + date + '</pubDate></item>';
}

test('feeds require published dates and trusted links, preserve titles and remove identical articles', () => {
    const link = 'https://www.mehrnews.com/news/321/عنوان';
    const result = parseFeed(news([
        item('کالا &amp; بازار', link), item('عنوان تکراری', link + '?utm_source=test'),
        item('نشانی دیگر', 'https://www.mehrnews.com.attacker.invalid/news/1'),
        item('بدون منطقهٔ زمانی', link + '-زمان', 'Thu, 03 Dec 2026 01:00:00'),
        item('در آینده', link + '-آینده', 'Thu, 03 Dec 2026 03:00:00 GMT'),
        item('آرشیوی', link + '-قدیمی', 'Thu, 03 Sep 2026 01:00:00 GMT'),
    ]), 'mehr', now);
    assert.deepEqual(result, [{ title: 'کالا & بازار', url: new URL(link).href, publishedAt: '2026-12-03T01:00:00.000Z' }]);
    assert.throws(() => parseFeed('<!DOCTYPE rss SYSTEM "https://invalid.invalid/"> ' + news([]), 'mehr', now));
    assert.throws(() => parseFeed('<html>HTTP proxy</html>', 'eia_news', now));
});

test('feed collection bounds responses, retries service failures, and detects old or missing Brent', async () => {
    let count = 0;
    const valid = news([item('Issue', 'https://www.eia.gov/todayinenergy/detail.php?id=42')]);
    const received = await collectSource('eia_news', async (_url, request) => {
        assert.equal(request.redirect, 'error');
        count++;
        return count === 1 ? new Response('', { status: 503 }) : new Response(valid);
    }, now);
    assert.equal(count, 2);
    assert.equal(received.rows[0].publishedAt, '2026-12-03T01:00:00.000Z');
    assert.deepEqual(await collectSource('brent', async (url) => {
        assert.equal(url, brentUrl);
        return new Response('unbounded', { headers: { 'Content-Length': '5000000' } });
    }, now), { status: 'invalid' });
    assert.deepEqual(await collectSource('brent', async () =>
        new Response('<tr><td>2025 Jan-06 to Jan-10</td><td>10.00</td><td>11.01</td><td></td><td></td><td></td></tr>'), now), { status: 'invalid' });
    assert.deepEqual(await collectSource('mehr', async () => new Response(null, { status: 404 }), now), { status: 'unavailable' });
});

const run = '2e5ad8eb-054a-4820-b751-cd752d0c74ca';
const fakeEnv = (name) => ({
    SUPABASE_URL: 'https://unittest.supabase.co',
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_test' }),
    SB_REGION: 'eu-west-1',
})[name];
function request(body) {
    return new Request('https://unittest.supabase.co/functions/v1/iran-invest-sync', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
}

test('job handler rejects malformed input before any network operation and never processes a rejected claim', async () => {
    const called = [];
    const worker = createWorker(fakeEnv, async (url, opts) => {
        assert.deepEqual(JSON.parse(opts.body), { p_run: run });
        called.push(new URL(url).pathname);
        return Response.json(null);
    });
    assert.equal((await worker(new Request('https://unittest.supabase.co'))).status, 405);
    assert.equal((await worker(request({ run, owner: 'injected' }))).status, 400);
    assert.equal((await worker(request({ run: 'a'.repeat(1000) }))).status, 400);
    assert.deepEqual(called, []);
    assert.equal((await worker(request({ run }))).status, 403);
    assert.deepEqual(called, ['/rest/v1/rpc/invest_worker_claim']);
});

test('claimed job persists source failures without fake data and provisions the push key', async () => {
    const calls = [];
    const worker = createWorker(fakeEnv, async (url, opts) => {
        const name = new URL(url).pathname.split('/').at(-1);
        calls.push(name);
        if (name === 'rss') return new Response(null, { status: 403 });
        assert.equal(opts.headers.apikey, 'sb_secret_test');
        assert.equal(opts.headers.Authorization, undefined);
        const body = JSON.parse(opts.body);
        assert.equal(body.p_run, run);
        if (name === 'invest_worker_claim') return Response.json({ sources: ['mehr'], hasPushKey: false });
        if (name === 'invest_worker_vapid') {
            assert.match(body.p_public, /^B[A-Za-z0-9_-]{86}$/);
            assert.equal(body.p_private.kty, 'EC');
            return new Response(null, { status: 204 });
        }
        if (name === 'invest_worker_finish') {
            assert.deepEqual(body.p_results, { mehr: { status: 'unavailable' } });
            assert.equal(body.p_region, 'eu-west-1');
            return Response.json('partial');
        }
        assert.equal(name, 'invest_worker_deliveries');
        assert.equal(body.p_telegram_owner, null);
        return Response.json({ items: [], vapid: null });
    });
    assert.deepEqual(await (await worker(request({ run }))).json(), { status: 'partial', delivery: 'ok' });
    assert.deepEqual(calls, ['invest_worker_claim', 'rss', 'invest_worker_vapid', 'invest_worker_finish', 'invest_worker_deliveries']);
});

function decode(value) { return Buffer.from(value, 'base64url'); }

test('payload-free web push uses a verifiable ES256 authorization and rejects unapproved endpoints', async () => {
    const key = await generateVapid();
    const destination = pushDestination('https://fcm.googleapis.com/fcm/send/subscription-id');
    for (const forbidden of ['http://fcm.googleapis.com/fcm/id', 'https://fcm.googleapis.com@127.0.0.1/x',
        'https://fcm.googleapis.com.other.invalid/x', 'https://fcm.googleapis.com:444/x', 'https://web.push.apple.com/x#fragment']) {
        assert.equal(pushDestination(forbidden), null);
    }
    const header = await pushAuthorization(destination, key, 'https://unittest.supabase.co', now);
    const [pubJWT, pubKey] = header.slice(8).split(', k=');
    assert.equal(pubKey, key.publicKey);
    const [head, payload, sig] = pubJWT.split('.');
    assert.deepEqual(JSON.parse(decode(head)), { typ: 'JWT', alg: 'ES256' });
    assert.deepEqual(JSON.parse(decode(payload)), { aud: destination.origin, exp: now / 1000 + 3600, sub: 'https://unittest.supabase.co' });
    const cryptoKey = await crypto.subtle.importKey('raw', decode(pubKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, cryptoKey, decode(sig), Buffer.from(head + '.' + payload)), true);

    const message = { id: run, channel: 'push', endpoint: destination.href };
    assert.equal(await sendDelivery(message, key, null, fakeEnv, async (_url, options) => {
        assert.equal(options.body, undefined);
        assert.equal(options.redirect, 'error');
        return new Response(null, { status: 410 });
    }), 'expired');
    assert.equal(await sendDelivery(message, key, null, fakeEnv, async () => new Response(null, { status: 429 })), 'retry');
    assert.equal(await sendDelivery(message, key, null, fakeEnv, async () => { throw new Error('network'); }), 'uncertain');
});

test('Telegram classifies quota and ambiguous failure without retrying the transport in place', async () => {
    const delivery = { id: run, channel: 'telegram' };
    const settings = { token: 'TEST', chat: '42' };
    let calls = 0;
    const mocked = (status) => async (url, opts) => {
        calls++;
        assert.equal(new URL(url).origin, 'https://api.telegram.org');
        const body = JSON.parse(opts.body);
        assert.equal(body.chat_id, '42');
        assert.match(body.text, /اعلان/);
        return Response.json({ ok: status === 200 }, { status });
    };
    assert.equal(await sendDelivery(delivery, null, settings, fakeEnv, mocked(200)), 'sent');
    assert.equal(await sendDelivery(delivery, null, settings, fakeEnv, mocked(429)), 'retry');
    assert.equal(await sendDelivery(delivery, null, settings, fakeEnv, mocked(403)), 'failed');
    assert.equal(calls, 3);
});

test('portfolio risk uses marked position weight and excludes unsettled proceeds from liquid cash', () => {
    const book = { ...emptyPortfolio, cash: '100', pending: '50', positions: { foolad: { quantity: '3', basis: '20' } } };
    const marks = [{ assetId: 'foolad', basis: 'raw', bar: { close: '50', availableAt: null, day: '2026-12-01' } }];
    const calc = portfolioRisk(book, marks, { reserveBps: 3500, allocationBps: 4000 });
    assert.deepEqual(calc, { cash: '33.3333333333', largest: { assetId: 'foolad', share: '50' }, lowCash: true, excess: 1, old: 1 });
    assert.equal(portfolioRisk(book, [], null), null);
});

test('cloud panels show a failed run and retain its last market data that can be inspected', () => {
    const html = cloudHealth({ mode: 'cloud', operations: {
        endpointReady: true, settings: { automatic: true }, run: { status: 'partial', results: { region: 'eu-west-1' } },
        sources: [{ id: 'brent', status: 'unavailable', dataAt: '2026-11-25T00:00:00+00:00', changed: 0 }],
    } });
    assert.match(html, /با خطا/);
    assert.match(html, /دسترسی ناموفق/);
    assert.match(html, /eu-west-1/);
    assert.match(evaluationDetail({ execution: { status: 'not_executable', reason: 'volume_limit' } }), /حجم پیشنهادی/);
});

test('benchmark CSV preserves observed yields and skips missing or future observations', () => {
    const header = 'observation_date,DGS10\r\n';
    const samples = header + '2026-11-27,4.90\r\n2026-11-30,.\r\n2026-12-01,\r\n2026-12-02,0.00\r\n2026-12-04,4.91';
    assert.deepEqual(parseYieldCsv(samples, '2026-12-03'), [['2026-11-27', '4.90'], ['2026-12-02', '0.00']]);
    assert.throws(() => parseYieldCsv(header + '2026-11-31,4.90', '2026-12-03'));
    assert.throws(() => parseYieldCsv(header + '2026-11-27,4.90\n2026-11-27,4.91', '2026-12-03'));
});
