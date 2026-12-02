import { Decimal } from './decimal.js';
import { marketDay } from './format.js';
import { barFreshness } from './market.js';
import { assetCatalog, findAsset } from './model.js';
import { strategyId } from './research.js';

export function newWorkspace() {
    return { ledger: { real: [], paper: [] }, imports: [], assumptions: null, signals: [], decisions: [], news: [] };
}

const decimal = (n) => new Decimal(n ?? 0);
const amountOf = (entry) => decimal(entry.quantity).mul(entry.price).toDecimalPlaces(2);

export function ledgerSummary(entries) {
    const voided = new Set(entries.filter((entry) => entry.kind === 'reversal').map((entry) => entry.reference));
    const saleSettlements = new Set();
    const effective = entries.filter((entry) => entry.kind !== 'reversal' && !voided.has(entry.id))
        .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
    const effectiveLookup = new Map(effective.map((entry) => [entry.id, entry]));
    let cash = decimal(0);
    let pending = decimal(0);
    let realized = decimal(0);
    let fees = decimal(0);
    const positions = new Map();

    for (const entry of effective) {
        const { kind, assetId } = entry;
        if (['deposit', 'withdrawal', 'expense', 'dividend'].includes(kind)) {
            const amount = decimal(entry.amount);
            if (!amount.gt(0)) throw new Error('INVALID_CASH_MOVEMENT');
            cash = ['deposit', 'dividend'].includes(kind) ? cash.plus(amount) : cash.minus(amount);
            if (kind === 'expense') realized = realized.minus(amount);
            if (kind === 'dividend') realized = realized.plus(amount);
        } else if (kind === 'settlement') {
            const sale = effectiveLookup.get(entry.reference);
            if (sale?.kind !== 'sell' || sale.settled || saleSettlements.has(sale.id) ||
                Date.parse(sale.occurredAt) > Date.parse(entry.occurredAt)) throw new Error('INVALID_SETTLEMENT');
            const net = amountOf(sale).minus(sale.fee);
            pending = pending.minus(net);
            cash = cash.plus(net);
            saleSettlements.add(sale.id);
        } else {
            const position = positions.get(assetId) ?? { quantity: decimal(0), basis: decimal(0) };
            const quantity = decimal(entry.quantity);
            const fee = decimal(entry.fee);
            const gross = amountOf(entry);
            fees = fees.plus(fee);
            if (kind === 'buy') {
                cash = cash.minus(gross).minus(fee);
                position.quantity = position.quantity.plus(quantity);
                position.basis = position.basis.plus(gross).plus(fee);
            } else {
                if (position.quantity.lt(quantity)) throw new Error('INSUFFICIENT_QUANTITY');
                const reduction = position.quantity.gt(quantity)
                    ? position.basis.mul(quantity).div(position.quantity).toDecimalPlaces(2)
                    : position.basis;
                const net = gross.minus(fee);
                position.quantity = position.quantity.minus(quantity);
                position.basis = position.basis.minus(reduction);
                realized = realized.plus(net).minus(reduction);
                if (entry.settled) cash = cash.plus(net);
                else pending = pending.plus(net);
            }
            if (position.quantity.isZero()) positions.delete(assetId);
            else positions.set(assetId, position);
        }
        if (cash.lt(0)) throw new Error('INSUFFICIENT_CASH');
    }

    return {
        cash: cash.toFixed(), pending: pending.toFixed(), realized: realized.toFixed(), fees: fees.toFixed(),
        positions: Object.fromEntries([...positions].map(([id, position]) => [id, {
            quantity: position.quantity.toFixed(), basis: position.basis.toFixed(),
        }])),
        entries: entries.toReversed().sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt)).slice(0, 200)
            .map((entry) => ({ ...entry, voided: voided.has(entry.id), hasSettlement: saleSettlements.has(entry.id) })),
    };
}

export function recordEntry(workspace, args, now = new Date()) {
    const book = workspace.ledger[args.p_book];
    if (!Array.isArray(book)) throw new Error('INVALID_ENTRY');
    const entry = {
        id: args.p_id, kind: args.p_kind, occurredAt: args.p_at, assetId: args.p_asset,
        quantity: args.p_quantity, price: args.p_price, amount: args.p_amount, fee: args.p_fee,
        settled: args.p_settled, reference: args.p_reference, note: args.p_note, recordedAt: now.toISOString(),
    };
    if (!entry.id || !Number.isFinite(Date.parse(entry.occurredAt)) || Date.parse(entry.occurredAt) > +now) throw new Error('INVALID_ENTRY');
    const prior = book.find(({ id }) => id === entry.id);
    if (prior) {
        const { recordedAt, ...fields } = prior;
        const { recordedAt: nextRecordedAt, ...nextFields } = entry;
        if (JSON.stringify(fields) !== JSON.stringify(nextFields)) throw new Error('REQUEST_CONFLICT');
        return entry.id;
    }

    if (['buy', 'sell'].includes(entry.kind)) {
        const asset = findAsset(entry.assetId);
        const size = decimal(entry.quantity);
        if (!asset || asset.currency !== 'IRR' || !size.gt(0) ||
            size.div(asset.lot).floor().mul(asset.lot).toFixed() !== size.toFixed() || !decimal(entry.price).gt(0) ||
            !amountOf(entry).gt(0) || decimal(entry.fee).lt(0) || (entry.kind === 'sell' && decimal(entry.fee).gt(amountOf(entry)))) {
            throw new Error('INVALID_TRADE');
        }
    } else if (['settlement', 'reversal'].includes(entry.kind)) {
        const target = book.find(({ id }) => id === entry.reference);
        if (!target || target.kind === 'reversal' || book.some((item) => item.kind === 'reversal' && item.reference === target.id) ||
            Date.parse(target.occurredAt) > Date.parse(entry.occurredAt)) throw new Error('INVALID_REFERENCE');
    } else if (!['deposit', 'withdrawal', 'expense', 'dividend'].includes(entry.kind)) {
        throw new Error('INVALID_ENTRY');
    }

    const proposed = [...book, entry];
    ledgerSummary(proposed);
    workspace.ledger[args.p_book] = proposed;
    return entry.id;
}

export function localSeries(workspace, assetId) {
    const batches = workspace.imports.filter((item) => item.assetId === assetId);
    const latest = batches.at(-1);
    if (!latest) return null;
    const days = new Map();
    for (const batch of batches) {
        if (batch.sourceUrl !== latest.sourceUrl || batch.basis !== latest.basis || batch.currency !== latest.currency) continue;
        for (const bar of batch.bars) days.set(bar.day, bar);
    }
    const bars = [...days.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-4000);
    return { ...latest, bars };
}

export function localSnapshot(workspace) {
    const marks = assetCatalog.flatMap(({ id }) => {
        const series = localSeries(workspace, id);
        if (!series) return [];
        const { bars, ...source } = series;
        return [{ ...source, bar: bars.at(-1), count: bars.length }];
    });
    const decisions = new Map(workspace.decisions.map((event) => [event.id, event.decision]));
    return {
        real: ledgerSummary(workspace.ledger.real), paper: ledgerSummary(workspace.ledger.paper),
        marks, assumptions: workspace.assumptions,
        signals: workspace.signals.toReversed().slice(0, 200).map((signal) => ({ ...signal, decision: decisions.get(signal.id) ?? null })),
        news: workspace.news.toSorted((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).slice(0, 100),
    };
}

function average(bars) {
    return bars.reduce((sum, bar) => sum.plus(bar.close), decimal(0)).div(bars.length);
}

export function localPaperCheck(workspace, assetId, now = new Date()) {
    const asset = findAsset(assetId);
    if (!asset?.tradeable) return { status: 'reference' };
    const settings = workspace.assumptions;
    if (!settings) return { status: 'assumptions' };
    const series = localSeries(workspace, assetId);
    if (!series || series.basis !== 'raw') return { status: 'no_data' };
    const bars = series.bars.slice(-51);
    const bar = bars.at(-1);
    if (barFreshness(bar, marketDay(now)) !== 'recent') return { status: 'old' };
    if (bars.length < 51 || bars.some((item) => item.status !== 'open' || !item.open || !item.openedAt ||
        !item.availableAt || Date.parse(item.availableAt) > +now || !decimal(item.volume).gt(0))) return { status: 'quality' };

    const fast = average(bars.slice(-20));
    const slow = average(bars.slice(-50));
    const prevFast = average(bars.slice(-21, -1));
    const prevSlow = average(bars.slice(0, -1));
    const side = prevFast.lte(prevSlow) && fast.gt(slow) ? 'buy' : !prevFast.lt(prevSlow) && fast.lt(slow) ? 'sell' : null;
    if (!side) return { status: 'no_cross' };
    const existing = workspace.signals.find((item) => item.assetId === assetId &&
        (Date.parse(item.expiresAt) > +now || (item.marketDay === bar.day && item.strategy === strategyId)));
    if (existing) return { status: 'existing', id: existing.id };

    const portfolio = ledgerSummary(workspace.ledger.paper);
    const position = portfolio.positions[assetId];
    const cash = decimal(portfolio.cash);
    const capital = Object.values(portfolio.positions).reduce((sum, item) => sum.plus(item.basis), cash);
    const budget = Decimal.min(cash.minus(capital.mul(settings.reserveBps).div(10000)),
        capital.mul(settings.allocationBps).div(10000).minus(position?.basis ?? 0));
    const fees = decimal(settings.feeBps).div(10000).plus(1);
    const impact = decimal(settings.impactBps).div(10000).plus(1);
    const price = decimal(bar.close);
    const maxVolume = decimal(bar.volume).mul('0.01').div(asset.lot).floor().mul(asset.lot);
    const size = side === 'buy' ? budget.div(price.mul(fees).mul(impact)).div(asset.lot).floor().mul(asset.lot) : decimal(position?.quantity);
    const quantity = Decimal.min(size, maxVolume);
    if (!quantity.gt(0)) return { status: 'budget' };

    const id = crypto.randomUUID();
    workspace.signals.push({
        id, assetId, side, quantity: quantity.toFixed(), price: bar.close, marketDay: bar.day,
        issuedAt: now.toISOString(), expiresAt: new Date(+now + 86_400_000).toISOString(),
        strategy: strategyId, sourceTitle: series.sourceTitle, sourceUrl: series.sourceUrl,
        feeBps: settings.feeBps, impactBps: settings.impactBps,
        evidence: { bars, allocationBps: settings.allocationBps, reserveBps: settings.reserveBps },
    });
    return { status: 'issued', id };
}

export function localCommand(workspace, name, args) {
    switch (name) {
        case 'invest_snapshot': return localSnapshot(workspace);
        case 'invest_series': return localSeries(workspace, args.p_asset);
        case 'invest_record': return recordEntry(workspace, args);
        case 'invest_import': {
            if (!workspace.imports.some((item) => item.id === args.p_id)) workspace.imports.push({
                id: args.p_id, assetId: args.p_asset, sourceTitle: args.p_title, sourceUrl: args.p_url, basis: args.p_basis,
                currency: args.p_currency, importedAt: new Date().toISOString(), bars: args.p_rows,
            });
            return args.p_rows.length;
        }
        case 'invest_save_assumptions':
            workspace.assumptions = { feeBps: args.p_fee, impactBps: args.p_impact, allocationBps: args.p_allocation, reserveBps: args.p_reserve };
            return null;
        case 'invest_save_news':
            if (!workspace.news.some((item) => item.sourceUrl === args.p_url)) workspace.news.push({
                id: crypto.randomUUID(), title: args.p_title, sourceTitle: args.p_source, sourceUrl: args.p_url,
                publishedAt: args.p_at, language: args.p_language,
            });
            return null;
        case 'invest_check_paper': return localPaperCheck(workspace, args.p_asset);
        case 'invest_decide': {
            const signal = workspace.signals.find((item) => item.id === args.p_id);
            if (!signal || Date.parse(signal.expiresAt) <= Date.now()) throw new Error('SIGNAL_UNAVAILABLE');
            if (workspace.decisions.findLast((event) => event.id === args.p_id)?.decision !== args.p_decision) {
                workspace.decisions.push({ id: args.p_id, decision: args.p_decision, at: new Date().toISOString() });
            }
            return null;
        }
        default: throw new Error('INVALID_OPERATION');
    }
}
