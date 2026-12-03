import test from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from '../src/domain/decimal.js';
import { formatted, inputDay, jalaliInput, localTehranTime, marketDay } from '../src/domain/format.js';
import { barFreshness, parseMarketCsv, sourceLink, valuePortfolio } from '../src/domain/market.js';
import { emptyPortfolio, findAsset } from '../src/domain/model.js';
import { checkChronologicalWindows, evaluateTrial, rsi, movingAverage, technicalSnapshot, testStrategy } from '../src/domain/research.js';
import { fundamentalRatios } from '../src/domain/fundamental.js';
import { ledgerSummary, localCommand, localPaperCheck, localSeries, localSnapshot, newWorkspace, recordEntry } from '../src/domain/workspace.js';
import { parseBrent } from '../scripts/brent.mjs';

// Synthetic test input. This file is outside the deployed application.
const now = new Date('2026-12-03T19:00:00Z');
const at = '2026-12-03T09:00:00Z';
const file = 'date,close,open,low,high,volume,opened_at,available_at,trade_status\n2026-12-02,۱۲۵٫۲۵,120,110,130,1000,2026-12-02T09:00:00+03:30,2026-12-02T14:00:00+03:30,open';
const asset = findAsset('foolad');
const source = 'https://example.test/series';

function ledgerArgs(id, kind, options = {}) {
    return { p_id: id, p_book: 'real', p_kind: kind, p_at: at, p_asset: null, p_quantity: null,
        p_price: null, p_amount: null, p_fee: '0', p_settled: true, p_reference: null, p_note: '', ...options };
}
function entry(state, id, kind, options) { return recordEntry(state, ledgerArgs(id, kind, options), now); }

test('precise decimal math, currency display and Persian dates', () => {
    assert.equal(new Decimal('999999999999999999.68').plus('0.12').toFixed(), '999999999999999999.8');
    assert.equal(new Decimal('-3.01').floor().toFixed(), '-4');
    assert.equal(new Decimal('1.355').toDecimalPlaces(2).toFixed(), '1.36');
    assert.equal(formatted('9007199254740993'), '۹٬۰۰۷٬۱۹۹٬۲۵۴٬۷۴۰٬۹۹۳');
    assert.equal(jalaliInput('2026-12-03'), '۱۴۰۵/۰۹/۱۲');
    assert.equal(inputDay('۱۴۰۵/۰۹/۱۲'), '2026-12-03');
    assert.throws(() => inputDay('۱۴۰۵/۰۷/۳۱'), /معتبر نیست/);
    assert.equal(localTehranTime('2026-12-03T10:00'), '2026-12-03T06:30:00.000Z');
    assert.equal(localTehranTime('2026-12-03T10:00:15'), '2026-12-03T06:30:15.000Z');
    assert.equal(marketDay(new Date('2026-12-02T22:42:00Z')), '2026-12-03');
});

test('CSV preserves time and currency, and rejects duplicate or malformed prices', () => {
    const [bar] = parseMarketCsv(file, asset, 'IRT', now);
    assert.equal(bar.close, '1252.5');
    assert.equal(bar.openedAt, '2026-12-02T05:30:00.000Z');
    assert.equal(barFreshness(bar, '2026-12-03'), 'recent');
    assert.equal(barFreshness(bar, '2026-12-05'), 'old');
    assert.throws(() => parseMarketCsv(file + '\n' + file.split('\n')[1], asset, 'IRR', now), /تکراری/);
    assert.throws(() => parseMarketCsv(file.replace(',120,110,130,', ',140,110,130,'), asset, 'IRR', now), /سازگار/);
    assert.throws(() => parseMarketCsv(file, asset, 'USD', now), /واحد/);
    assert.throws(() => sourceLink('javascript:alert(1)'), /HTTPS/);
    assert.throws(() => sourceLink('https://owner:secret@example.test/'), /HTTPS/);
    const [reference] = parseMarketCsv('date,close\n2026-12-02,-0.25', findAsset('dgs10'), 'PCT', now);
    assert.equal(reference.close, '-0.25');
    assert.equal(barFreshness(reference), 'unspecified');
});

test('ledger prevents oversell and use of unsettled cash, and preserves both books', () => {
    const workspace = newWorkspace();
    entry(workspace, 'd', 'deposit', { p_amount: '10000' });
    entry(workspace, 'd', 'deposit', { p_amount: '10000' });
    assert.throws(() => entry(workspace, 'd', 'deposit', { p_amount: '12000' }), /REQUEST_CONFLICT/);
    entry(workspace, 'b', 'buy', { p_asset: 'foolad', p_quantity: '9', p_price: '1000', p_fee: '100' });
    assert.throws(() => entry(workspace, 'bad', 'sell', { p_asset: 'foolad', p_quantity: '10', p_price: '1500' }), /INSUFFICIENT_QUANTITY/);
    entry(workspace, 's', 'sell', { p_asset: 'foolad', p_quantity: '3', p_price: '1500', p_fee: '50', p_settled: false });
    let result = localSnapshot(workspace);
    assert.equal(result.real.cash, '900');
    assert.equal(result.real.pending, '4450');
    assert.equal(result.real.realized, '1416.67');
    assert.equal(result.paper.cash, '0');
    assert.throws(() => entry(workspace, 'w', 'withdrawal', { p_amount: '1000' }), /INSUFFICIENT_CASH/);
    assert.throws(() => entry(workspace, 'v', 'reversal', { p_reference: 'b' }), /INSUFFICIENT_QUANTITY/);
    entry(workspace, 't', 'settlement', { p_reference: 's' });
    assert.throws(() => entry(workspace, 't2', 'settlement', { p_reference: 's' }), /INVALID_SETTLEMENT/);
    assert.throws(() => entry(workspace, 'v2', 'reversal', { p_reference: 's' }), /INVALID_SETTLEMENT/);
    entry(workspace, 'v3', 'reversal', { p_reference: 't' });
    result = ledgerSummary(workspace.ledger.real);
    assert.equal(result.cash, '900');
    assert.equal(result.pending, '4450');
    assert.equal(result.entries.find((item) => item.id === 't').voided, true);
});

function bars(count) {
    return Array.from({ length: count }, (_, i) => {
        const day = new Date(Date.UTC(2026, 11, 3 - 50 + i)).toISOString().slice(0, 10);
        return { day, close: i >= 50 ? '120' : '100', open: '100', low: '95', high: '140', volume: '100000',
            openedAt: day + 'T05:30:00.000Z', availableAt: day + 'T10:30:00.000Z', status: 'open' };
    });
}
const assumptions = { feeBps: 10, impactBps: 30, allocationBps: 1500, reserveBps: 1000 };

test('immutable source history and conservative latest-paper check', () => {
    const workspace = newWorkspace();
    workspace.assumptions = assumptions;
    const raw = bars(51);
    localCommand(workspace, 'invest_import', { p_id: 'p', p_asset: 'foolad', p_title: 'Development test', p_url: source, p_basis: 'raw', p_currency: 'IRR', p_rows: raw });
    assert.equal(localPaperCheck(workspace, 'foolad', now).status, 'budget');
    entry(workspace, 'paper', 'deposit', { p_book: 'paper', p_amount: '1000000' });
    const check = localPaperCheck(workspace, 'foolad', now);
    assert.equal(check.status, 'issued');
    assert.equal(localPaperCheck(workspace, 'foolad', now).status, 'existing');
    assert.equal(localPaperCheck(workspace, 'brent', now).status, 'reference');
    localCommand(workspace, 'invest_decide', { p_id: check.id, p_decision: 'rejected' });
    assert.equal(localSnapshot(workspace).signals[0].decision, 'rejected');
    assert.equal(localSnapshot(workspace).paper.cash, '1000000');
    const changed = { ...raw.at(-1), close: '139' };
    localCommand(workspace, 'invest_import', { p_id: 'r', p_asset: 'foolad', p_title: 'Development test', p_url: source, p_basis: 'raw', p_currency: 'IRR', p_rows: [changed] });
    assert.equal(localSeries(workspace, 'foolad').bars.at(-1).close, '139');
    assert.equal(workspace.signals[0].evidence.bars.at(-1).close, '120');
    assert.equal(localPaperCheck(workspace, 'foolad', new Date('2026-12-06T12:00Z')).status, 'old');
});

test('backtest and evaluation use the next open and reject unavailable fills', () => {
    const candles = bars(56);
    const series = { sourceUrl: source, basis: 'raw', bars: candles };
    assert.deepEqual(movingAverage([1, 2, 3], 2), [null, 1.5, 2.5]);
    assert.equal(rsi(Array(15).fill(100)), 50);
    const result = testStrategy(series, asset, assumptions, '100000', candles[50].day, candles[55].day);
    assert.equal(result.trades[0].day, candles[51].day);
    assert.equal(result.trades[0].fill, '100.3');
    assert.ok(Number(result.fees) > 0);
    candles[51].status = 'halted';
    const blocked = testStrategy(series, asset, assumptions, '100000', candles[50].day, candles[55].day);
    assert.equal(blocked.trades.length, 0);
    assert.equal(blocked.blocked, 1);
    const signal = { sourceUrl: source, marketDay: candles[50].day, issuedAt: candles[50].availableAt, expiresAt: candles[51].availableAt,
        quantity: '5', side: 'buy', feeBps: 10, impactBps: 30 };
    assert.equal(evaluateTrial(signal, series).status, 'unfillable');
    candles[51].status = 'open';
    assert.equal(evaluateTrial(signal, series).status, 'evaluated');
    assert.equal(evaluateTrial(signal, series).rows[0].day, candles[51].day);
    assert.equal(valuePortfolio({ ...emptyPortfolio, positions: { foolad: { quantity: '3', basis: '10' } } }, []).value, null);
});

test('EIA reader retains dated positive close observations only', () => {
    const fixtures = '<tr><td class="B6">&nbsp;2026 Nov-30 to Dec- 4</td><td>12.01</td><td>13.01</td><td></td><td>14.01</td><td></td></tr>';
    assert.deepEqual(parseBrent(fixtures, '2026-12-02'), [['2026-11-30', '12.01'], ['2026-12-01', '13.01']]);
    assert.throws(() => parseBrent('<html>unavailable</html>'), /No price/);
});

test('technical metrics decline to infer OHLC and volume from close-only observations', () => {
    const observed = bars(55);
    const full = technicalSnapshot(observed);
    assert.equal(full.low20, 95);
    assert.equal(full.high20, 140);
    assert.equal(full.volume20, 100000);
    assert.ok(full.sma20 > full.sma50 && full.volatility20 > 0);
    const reference = technicalSnapshot(observed.map(({ close }) => ({ close })));
    assert.equal(reference.low20, null);
    assert.equal(reference.volume20, null);
    assert.equal(reference.sma20, full.sma20);
});

test('fundamental ratios require a compatible observation at or after publication', () => {
    const equity = { eps: '20', book: '-30', nav: null, publishedDay: '2026-11-10', day: '2026-10-10' };
    assert.deepEqual(fundamentalRatios({ ...equity, quote: { day: '2026-11-20', close: '100' } }), { pe: '5.0000', pb: null });
    assert.deepEqual(fundamentalRatios({ ...equity, quote: { day: '2026-11-09', close: '100' } }), {});
    const fund = { eps: null, book: null, nav: '100', publishedDay: '2026-11-12', day: '2026-11-11' };
    assert.deepEqual(fundamentalRatios({ ...fund, quote: { day: '2026-11-11', close: '95' } }), { premium: '-5.0000' });
    assert.equal(fundamentalRatios({ ...fund, quote: { day: '2026-11-12', close: '95' } }).premium, undefined);
});

test('three independent chronological backtests have no overlapping execution windows', () => {
    const candles = bars(111);
    const series = { sourceUrl: source, basis: 'raw', bars: candles };
    const windows = checkChronologicalWindows(series, asset, assumptions, '100000', candles[50].day, candles[110].day);
    assert.equal(windows.length, 3);
    assert.equal(windows[0].from, candles[50].day);
    assert.equal(windows[2].to, candles[110].day);
    assert.ok(windows[0].to < windows[1].from && windows[1].to < windows[2].from);
    assert.throws(() => checkChronologicalWindows(series, asset, assumptions, '100000', candles[70].day, candles[110].day), /۶۰/);
});
