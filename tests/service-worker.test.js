import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('Web Push worker shows a generic alert and opens the same-site inbox', async () => {
    const script = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
    const registrations = new Map();
    const alerts = [];
    let opened;
    const self = {
        location: { origin: 'https://invest.test' },
        addEventListener: (type, listener) => registrations.set(type, listener),
        registration: { showNotification: async (...value) => alerts.push(value) },
        clients: {
            matchAll: async () => [{ url: 'https://foreign.test/home' }],
            openWindow: async (target) => { opened = target; },
        },
    };
    runInNewContext(script, { self, URL });
    let pending;
    const waitUntil = (work) => { pending = work; };
    registrations.get('push')({ data: { text: () => 'private sample' }, waitUntil });
    await pending;
    assert.equal(alerts[0][0], 'ایران اینوست');
    assert.doesNotMatch(JSON.stringify(alerts), /private sample/);
    let closed = false;
    registrations.get('notificationclick')({ notification: { close: () => { closed = true; } }, waitUntil });
    await pending;
    assert.equal(closed, true);
    assert.equal(opened, 'https://invest.test/#inbox');
});
