import { Decimal } from './decimal.js';
export const strategyId = 'sma20-50-next-open-v1';
export function movingAverage(values, window) {
    let sum = 0;
    return values.map((value, i)=>{
        sum += value;
        if (i >= window) sum -= values[i - window];
        return i + 1 < window ? null : sum / window;
    });
}
export function rsi(values, window = 14) {
    if (values.length <= window) return null;
    let gain = 0;
    let loss = 0;
    values.slice(1).forEach((value, i)=>{
        const change = value - values[i];
        const up = Math.max(change, 0);
        const down = Math.max(-change, 0);
        if (i < window) {
            gain += up / window;
            loss += down / window;
        } else {
            gain = (gain * (window - 1) + up) / window;
            loss = (loss * (window - 1) + down) / window;
        }
    });
    return loss === 0 ? gain === 0 ? 50 : 100 : 100 - 100 / (1 + gain / loss);
}
export function technicalSnapshot(bars) {
    const closes = bars.map(({ close }) => Number(close));
    const recent = bars.slice(-20);
    const liquid = recent.length === 20 && recent.every((bar) => bar.status === 'open' && bar.volume !== null && bar.volume !== undefined);
    const ranges = recent.length === 20 && recent.every((bar) => bar.low && bar.high);
    const changes = closes.slice(-21).flatMap((close, i, latest) => i > 0 && latest[i - 1] > 0 ? [close / latest[i - 1] - 1] : []);
    const mean = changes.length ? changes.reduce((sum, value) => sum + value, 0) / changes.length : null;
    return {
        rsi14: rsi(closes),
        sma20: movingAverage(closes, 20).at(-1) ?? null,
        sma50: movingAverage(closes, 50).at(-1) ?? null,
        low20: ranges ? Math.min(...recent.map((bar) => Number(bar.low))) : null,
        high20: ranges ? Math.max(...recent.map((bar) => Number(bar.high))) : null,
        volume20: liquid ? recent.reduce((sum, bar) => sum + Number(bar.volume), 0) / 20 : null,
        volatility20: changes.length === 20 ? 100 * Math.sqrt(changes.reduce((sum, change) => sum + (change - mean) ** 2, 0) / 19) : null,
    };
}
function canExecute(bar) {
    return bar.status === 'open' && !!bar.open && !!bar.high && !!bar.low && !!bar.openedAt && !!bar.volume && new Decimal(bar.volume).gt(0);
}
export function testStrategy(series, asset, assumptions, capital, start, end) {
    if (!asset.tradeable || series.basis !== 'raw' || asset.currency !== 'IRR') throw new Error('آزمون اجرا به ابزار بورسی و قیمت خام ریالی نیاز دارد.');
    const bars = series.bars.filter((bar)=>bar.day <= end);
    const first = bars.findIndex((bar)=>bar.day >= start);
    if (first < 50 || bars.length - first < 2) throw new Error('حداقل ۵۰ جلسه قبل از بازه و دو جلسه در بازهٔ آزمون لازم است.');
    if (!bars.slice(first - 50).every((bar)=>bar.availableAt) || !bars.slice(first).some((bar)=>canExecute(bar) && bar.availableAt)) {
        throw new Error('زمان، حجم و وضعیت اجرای جلسات برای آزمون کافی نیست.');
    }
    const ascending = bars.map(({ close })=>Number(close));
    const short = movingAverage(ascending, 20);
    const long = movingAverage(ascending, 50);
    const balance = new Decimal(capital);
    if (!balance.gt(0)) throw new Error('سرمایهٔ آغازین باید مثبت باشد.');
    const costRate = new Decimal(assumptions.feeBps).div(10_000);
    const impact = new Decimal(assumptions.impactBps).div(10_000);
    const lot = new Decimal(asset.lot);
    let cash = balance;
    let quantity = new Decimal(0);
    let fees = new Decimal(0);
    let peak = cash;
    let maxDrawdown = new Decimal(0);
    let blocked = 0;
    let attempts = 0;
    const trades = [];
    const curve = [];
    for(let i = first; i < bars.length; i++){
        const bar = bars[i];
        const prior = bars[i - 1];
        const crossUp = i >= 51 && short[i - 2] <= long[i - 2] && short[i - 1] > long[i - 1];
        const crossDown = i >= 51 && short[i - 2] >= long[i - 2] && short[i - 1] < long[i - 1];
        const side = crossUp && quantity.isZero() ? 'buy' : crossDown && quantity.gt(0) ? 'sell' : null;
        if (side) {
            attempts++;
            if (!canExecute(bar) || prior.status !== 'open' || !prior.availableAt || bars.slice(i - 51, i).some((input)=>!input.availableAt || Date.parse(input.availableAt) >= Date.parse(bar.openedAt))) {
                blocked++;
            } else {
                const execution = new Decimal(bar.open).mul(side === 'buy' ? impact.plus(1) : new Decimal(1).minus(impact));
                const volumeLimit = new Decimal(bar.volume).mul('0.01').div(lot).floor().mul(lot);
                const reserve = balance.mul(assumptions.reserveBps).div(10_000);
                const budget = Decimal.min(cash.minus(reserve), balance.mul(assumptions.allocationBps).div(10_000));
                const buySize = budget.div(execution.mul(costRate.plus(1))).div(lot).floor().mul(lot);
                const size = side === 'buy' ? Decimal.min(buySize, volumeLimit) : Decimal.min(quantity, volumeLimit);
                if (size.lte(0) || execution.lt(bar.low) || execution.gt(bar.high)) {
                    blocked++;
                } else {
                    const gross = execution.mul(size).toDecimalPlaces(2);
                    const fee = gross.mul(costRate).toDecimalPlaces(2);
                    fees = fees.plus(fee);
                    cash = side === 'buy' ? cash.minus(gross).minus(fee) : cash.plus(gross).minus(fee);
                    quantity = side === 'buy' ? quantity.plus(size) : quantity.minus(size);
                    trades.push({
                        day: bar.day,
                        side,
                        quantity: size.toFixed(),
                        fill: execution.toFixed()
                    });
                }
            }
        }
        const value = cash.plus(quantity.mul(bar.close));
        peak = Decimal.max(peak, value);
        maxDrawdown = Decimal.max(maxDrawdown, peak.minus(value).div(peak).mul(100));
        curve.push({
            day: bar.day,
            value: value.toFixed()
        });
    }
    const final = new Decimal(curve.at(-1).value);
    return {
        strategy: strategyId,
        curve,
        trades,
        attempts,
        blocked,
        final: final.toFixed(),
        net: final.div(balance).minus(1).mul(100).toFixed(4),
        drawdown: maxDrawdown.toFixed(4),
        fees: fees.toFixed(2),
        priceBenchmark: new Decimal(bars.at(-1).close).div(bars[first].close).minus(1).mul(100).toFixed(4),
        openQuantity: quantity.toFixed()
    };
}
export function newsTopic(title) {
    const normalized = title.normalize('NFKC').replace(/ي/g, 'ی').replace(/ك/g, 'ک').toLowerCase();
    if (/تحریم|sanction|ofac|embargo/.test(normalized)) return 'تحریم';
    if (/نرخ بهره|سیاست پولی|بانک مرکزی|federal reserve|interest rate|central bank/.test(normalized)) return 'سیاست پولی';
    if (/جنگ|حمله|درگیری|تنش نظامی|military|airstrike/.test(normalized)) return 'تنش امنیتی';
    if (/نفت|انرژی|گاز طبیعی|brent|crude|energy/.test(normalized)) return 'انرژی';
    if (/تعطیلی|توقف|اختلال|halt|closure|disruption/.test(normalized)) return 'اختلال';
    return 'خبر عمومی';
}

export function checkChronologicalWindows(series, asset, assumptions, capital, start, end) {
    const days = series.bars.filter((bar) => bar.day >= start && bar.day <= end);
    if (days.length < 60) throw new Error('آزمون دوره‌ای به حداقل ۶۰ مشاهده در بازهٔ انتخابی و ۵۰ مشاهده پیش از آن نیاز دارد.');
    return Array.from({ length: 3 }, (_, i) => {
        const from = days[Math.floor(days.length * i / 3)].day;
        const to = days[Math.floor(days.length * (i + 1) / 3) - 1].day;
        const result = testStrategy(series, asset, assumptions, capital, from, to);
        return { from, to, net: result.net, benchmark: result.priceBenchmark, drawdown: result.drawdown, attempts: result.attempts, blocked: result.blocked };
    });
}

export function evaluateTrial(signal, series) {
    if (!series || series.basis !== 'raw' || signal.sourceUrl !== series.sourceUrl) return { status: 'source' };
    const after = series.bars.filter((bar) => bar.day > signal.marketDay);
    if (!after.length) return { status: 'pending' };
    const first = after[0];
    if (!canExecute(first) || Date.parse(first.openedAt) < Date.parse(signal.issuedAt) ||
        Date.parse(first.openedAt) > Date.parse(signal.expiresAt)) return { status: 'unfillable' };
    const qty = new Decimal(signal.quantity);
    if (qty.gt(new Decimal(first.volume).mul('0.01'))) return { status: 'unfillable' };
    const impact = new Decimal(signal.impactBps).div(10_000);
    const fee = new Decimal(signal.feeBps).div(10_000);
    const fill = new Decimal(first.open).mul(signal.side === 'buy' ? impact.plus(1) : new Decimal(1).minus(impact));
    if (fill.lt(first.low) || fill.gt(first.high)) return { status: 'unfillable' };
    const entryValue = fill.mul(qty);
    const rows = [1, 3, 5, 20].flatMap((sessions) => {
        const bar = after[sessions - 1];
        if (!bar?.availableAt || bar.status !== 'open') return [];
        const held = new Decimal(bar.close).mul(qty).mul(new Decimal(1).minus(impact)).mul(new Decimal(1).minus(fee));
        const value = signal.side === 'buy'
            ? held.div(entryValue.mul(fee.plus(1))).minus(1)
            : entryValue.mul(new Decimal(1).minus(fee)).minus(held).div(entryValue);
        return [{ sessions, day: bar.day, result: value.mul(100).toFixed(4) }];
    });
    return { status: 'evaluated', fill: fill.toFixed(4), day: first.day, rows };
}
