import { Decimal } from './decimal.js';
import { decimalInput, instrumentDateTime, marketDay, validDay } from './format.js';
function csvRows(raw) {
    const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (new TextEncoder().encode(text).length > 1_000_000) throw new Error('حداکثر اندازهٔ فایل یک مگابایت است.');
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    let closed = false;
    for(let i = 0; i <= text.length; i++){
        const char = text[i] ?? '\n';
        if (quoted) {
            if (char !== '"') field += char;
            else if (text[i + 1] === '"') {
                field += '"';
                i++;
            } else {
                quoted = false;
                closed = true;
            }
            continue;
        }
        if (char === ',' || char === '\n') {
            row.push(field.trim());
            field = '';
            closed = false;
            if (char === '\n') {
                if (row.some(Boolean)) rows.push(row);
                row = [];
            }
            continue;
        }
        if (closed) {
            if (!/\s/.test(char)) throw new Error('ساختار نقل‌قول در CSV معتبر نیست.');
            continue;
        }
        if (char === '"') {
            if (field.trim()) throw new Error('ساختار نقل‌قول در CSV معتبر نیست.');
            quoted = true;
            field = '';
        } else field += char;
    }
    if (quoted) throw new Error('نقل‌قول در CSV بسته نشده است.');
    return rows;
}
const optionalColumns = [
    'open',
    'high',
    'low',
    'volume',
    'opened_at',
    'available_at',
    'trade_status'
];
export function parseMarketCsv(raw, asset, currency, now = new Date()) {
    const [header, ...rows] = csvRows(raw);
    if (!header || !header.includes('date') || !header.includes('close')) throw new Error('ستون‌های date و close لازم‌اند.');
    if (new Set(header).size !== header.length || header.some((name)=>![
            'date',
            'close',
            ...optionalColumns
        ].includes(name))) {
        throw new Error('نام ستون‌های فایل را با راهنمای CSV تطبیق دهید.');
    }
    if (!rows.length || rows.length > 2000) throw new Error('در هر فایل از یک تا ۲۰۰۰ ردیف مجاز است.');
    if (currency !== asset.currency && !(asset.currency === 'IRR' && currency === 'IRT')) throw new Error('واحد قیمت با دارایی سازگار نیست.');
    const today = marketDay(now);
    const knownDays = new Set();
    const getPrice = (text, title) => {
        const input = decimalInput(text, title, { zero: currency === 'PCT', negative: currency === 'PCT' });
        const normalized = new Decimal(input).mul(currency === 'IRT' ? 10 : 1).toFixed();
        return decimalInput(normalized, title, { zero: currency === 'PCT', negative: currency === 'PCT' });
    };
    return rows.map((row, i)=>{
        try {
            if (row.length !== header.length) throw new Error('تعداد ستون‌ها یکسان نیست.');
            const values = Object.fromEntries(header.map((name, j)=>[
                    name,
                    row[j]
                ]));
            const day = values.date;
            if (!validDay(day) || day < '1900-01-01' || day > today || knownDays.has(day)) throw new Error('تاریخ نامعتبر، آینده یا تکراری است.');
            knownDays.add(day);
            const close = getPrice(values.close, 'قیمت پایانی');
            const [open, low, high] = [
                'open',
                'low',
                'high'
            ].map((key)=>values[key] ? getPrice(values[key], key) : null);
            const prices = [
                open,
                low,
                high
            ];
            if (prices.some((price)=>price !== null)) {
                if (!open || !low || !high || new Decimal(low).gt(Decimal.min(open, close)) || new Decimal(high).lt(Decimal.max(open, close))) {
                    throw new Error('بازگشایی، کف و سقف باید کامل و سازگار باشند.');
                }
            }
            const volume = values.volume ? decimalInput(values.volume, 'حجم', {
                zero: true
            }) : null;
            const openedAt = values.opened_at ? instrumentDateTime(values.opened_at) : null;
            const availableAt = values.available_at ? instrumentDateTime(values.available_at) : null;
            if (openedAt && (Date.parse(openedAt) > now.valueOf() || marketDay(new Date(openedAt)) !== day) || availableAt && (Date.parse(availableAt) > now.valueOf() || marketDay(new Date(availableAt)) < day) || openedAt && availableAt && openedAt >= availableAt) throw new Error('زمان بازگشایی یا انتشار با تاریخ بازار سازگار نیست.');
            const status = values.trade_status || 'unknown';
            if (![
                'open',
                'halted',
                'unknown'
            ].includes(status)) throw new Error('وضعیت جلسه معتبر نیست.');
            return {
                day,
                close,
                open,
                low,
                high,
                volume,
                openedAt,
                availableAt,
                status
            };
        } catch (error) {
            throw new Error(`ردیف ${i + 2}، ${error instanceof Error ? error.message : 'دادهٔ نامعتبر'}`);
        }
    }).sort((a, b)=>a.day.localeCompare(b.day));
}
export function sourceLink(value) {
    try {
        const url = new URL(value.trim());
        if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 500) throw new Error();
        url.hash = '';
        return url.href;
    } catch  {
        throw new Error('یک نشانی HTTPS عمومی و بدون اطلاعات ورود وارد کنید.');
    }
}
export function barFreshness(bar, day = marketDay()) {
    if (!bar.availableAt) return 'unspecified';
    const elapsed = (Date.parse(day) - Date.parse(bar.day)) / 86_400_000;
    return elapsed >= 0 && elapsed <= 1 ? 'recent' : 'old';
}
export function valuePortfolio(portfolio, marks, today = marketDay()) {
    const markByAsset = new Map(marks.map((mark)=>[
            mark.assetId,
            mark
        ]));
    let total = new Decimal(portfolio.cash).plus(portfolio.pending);
    let cost = new Decimal(0);
    let missing = 0;
    let old = 0;
    for (const [assetId, position] of Object.entries(portfolio.positions)){
        const mark = markByAsset.get(assetId);
        cost = cost.plus(position.basis);
        if (!mark || mark.basis !== 'raw') {
            missing++;
            continue;
        }
        total = total.plus(new Decimal(position.quantity).mul(mark.bar.close));
        if (barFreshness(mark.bar, today) !== 'recent') old++;
    }
    return {
        value: missing ? null : total.toFixed(),
        unrealized: missing ? null : total.minus(portfolio.cash).minus(portfolio.pending).minus(cost).toFixed(),
        missing,
        old
    };
}

export function portfolioRisk(portfolio, marks, assumptions, today = marketDay()) {
    const value = valuePortfolio(portfolio, marks, today);
    if (value.value === null || new Decimal(value.value).lte(0)) return null;
    const total = new Decimal(value.value);
    const byId = new Map(marks.map((mark) => [mark.assetId, mark]));
    const shares = Object.entries(portfolio.positions).map(([assetId, position]) => ({
        assetId,
        share: new Decimal(position.quantity).mul(byId.get(assetId).bar.close).div(total).mul(100),
    }));
    const cash = new Decimal(portfolio.cash).div(total).mul(100);
    const largest = shares.reduce((top, item) => !top || item.share.gt(top.share) ? item : top, null);
    return {
        cash: cash.toFixed(),
        largest: largest ? { assetId: largest.assetId, share: largest.share.toFixed() } : null,
        lowCash: assumptions ? cash.mul(100).lt(assumptions.reserveBps) : null,
        excess: assumptions ? shares.filter(({ share }) => share.mul(100).gt(assumptions.allocationBps)).length : null,
        old: value.old,
    };
}
