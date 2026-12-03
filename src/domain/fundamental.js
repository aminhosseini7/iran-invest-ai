import { Decimal } from './decimal.js';

export function fundamentalRatios(report) {
    const quote = report.quote;
    if (!quote || !new Decimal(quote.close).gt(0)) return {};
    const price = new Decimal(quote.close);
    if (report.nav !== null && quote.day === report.day && new Decimal(report.nav).gt(0)) {
        return { premium: price.div(report.nav).minus(1).mul(100).toFixed(4) };
    }
    if (quote.day < report.publishedDay) return {};
    const ratio = (value) => value !== null && new Decimal(value).gt(0) ? price.div(value).toFixed(4) : null;
    return { pe: ratio(report.eps), pb: ratio(report.book) };
}
