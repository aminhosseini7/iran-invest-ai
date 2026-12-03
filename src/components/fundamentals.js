import { fundamentalRatios } from '../domain/fundamental.js';
import { formatted, solar } from '../domain/format.js';
import { findAsset } from '../domain/model.js';
import { action, empty, escape, panel } from './ui.js';

const figure = (value, unit = '') => value === undefined || value === null ? '—' : formatted(value, 2) + unit;
const source = (report) => '<a href="' + escape(report.sourceUrl) + '" rel="noopener noreferrer" target="_blank">' + escape(report.sourceTitle) + '</a>';

export function fundamentalsPanel(state) {
    if (!state.fundamentals) return '';
    const items = state.fundamentals.map((report) => {
        const { pe, pb, premium } = fundamentalRatios(report);
        const asset = findAsset(report.assetId);
        const ratios = asset.market === 'equity'
            ? '<div>سود هر سهم ' + figure(report.eps, ' ریال') + ' · ارزش دفتری هر سهم ' + figure(report.book, ' ریال') +
                ' · P/E ' + figure(pe) + ' · P/B ' + figure(pb) + '</div>'
            : '<div>ارزش خالص واحد ' + figure(report.nav, ' ریال') + ' · فاصلهٔ قیمت از NAV ' + figure(premium, '٪') +
                (asset.market === 'fixed' ? ' · بازده یک‌سالهٔ گزارش‌شده ' + figure(report.annualReturn, '٪') : '') + '</div>';
        const quote = report.quote ? '<div>قیمت مبنا ' + figure(report.quote.close, ' ریال') + ' · ' +
            solar(report.quote.day) + ' · ' + source(report.quote) + '</div>' : '<div>قیمت خام سازگار در دسترس نیست.</div>';
        return '<article class="news-item"><strong>' + escape(asset.symbol) + '</strong><div>' + source(report) +
            ' · تاریخ گزارش ' + solar(report.day) + ' · انتشار ' + solar(report.publishedDay) + '</div>' + ratios + quote + '</article>';
    });
    return panel('تحلیل بنیادی',
        items.length ? '<div class="list">' + items.join('') + '</div>' :
            empty('گزارش بنیادی ثبت نشده است', 'برای محاسبهٔ نسبت‌ها، ارقام گزارش رسمی را همراه پیوند و تاریخ آن وارد کنید.'),
        action('fundamental-add', 'ثبت گزارش'));
}
