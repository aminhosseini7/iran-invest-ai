import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadArchive } from '../src/domain/archive.js';

const project = new URL('../public/', import.meta.url);

function filesOnly(calls) {
    return async (path) => {
        calls.push(path);
        assert.match(path, /^\/market-archives\/[a-z0-9.-]+$/);
        const contents = await readFile(new URL(path.slice(1), project));
        return new Response(contents);
    };
}

test('published Iranian archives load with attributed provenance and exact boundaries', async () => {
    const calls = [];
    const stock = await loadArchive('foolad', filesOnly(calls));
    assert.deepEqual([stock.observations, stock.first, stock.last, stock.points.at(-1).value],
        [1678, '2018-10-22', '2025-10-22', '2739']);
    assert.equal(stock.unit, 'مقدار گزارش‌شده');
    assert.equal(stock.license, 'CC BY 4.0');

    const index = await loadArchive('tedpix', filesOnly(calls));
    assert.deepEqual([index.observations, index.first, index.last, index.points.at(-1).value],
        [300, '2025-06-15', '2026-09-14', '7393247.1']);
    assert.equal(index.unit, 'واحد شاخص');
    assert.equal(calls.length, 4);
    assert.ok(calls.every((path) => path.startsWith('/market-archives/')));
});

test('rejects unknown archives and files whose contents changed', async () => {
    await assert.rejects(loadArchive('constructor', () => { throw new Error('unexpected network request'); }), /فهرست/);
    const fetcher = filesOnly([]);
    await assert.rejects(loadArchive('foolad', async (path) => path.endsWith('.csv')
        ? new Response('date,close\n2025-10-22,100\n') : fetcher(path)), /یکسان نیست/);
});

test('market page displays archive data outside the latest-quote rows', async () => {
    const { marketsView } = await import('../src/components/views.js');
    const { emptySnapshot } = await import('../src/domain/model.js');
    const data = await loadArchive('foolad', filesOnly([]));
    const state = {
        snapshot: emptySnapshot, chartAsset: 'foolad',
        archive: { selected: 'foolad', loading: false, error: '', data },
    };
    const html = marketsView(state);
    assert.match(html, /آرشیو بورس ایران/);
    assert.match(html, /مقدار گزارش‌شده/);
    assert.match(html, /foolad-plos-2025-10-22\.csv/);
    assert.doesNotMatch(html.match(/<tbody>.*<\/tbody>/s)[0], /۲٬۷۳۹/);
    assert.equal(state.snapshot.marks.length, 0);
});
