import { formatted, solar } from '../domain/format.js';
import { findAsset } from '../domain/model.js';
import { action, empty, escape, panel, status } from './ui.js';

const sources = {
    brent: ['برنت روزانه', 'https://www.eia.gov/dnav/pet/hist/RBRTED.htm', 7],
    dgs10: ['بازده اوراق ۱۰سالهٔ آمریکا', 'https://fred.stlouisfed.org/series/DGS10', 7],
    mehr: ['خبرگزاری مهر', 'https://www.mehrnews.com/rss', 1],
    irna: ['ایرنا', 'https://www.irna.ir/rss', 1],
    eia_news: ['اخبار انرژی EIA', 'https://www.eia.gov/todayinenergy/', 7],
};
const sourceLabels = {
    ok: ['دریافت موفق', 'green'], unavailable: ['دسترسی ناموفق', 'amber'],
    invalid: ['پاسخ نامعتبر', 'amber'], store_error: ['خطای ثبت', 'amber'],
};
const runLabels = {
    queued: ['در صف', 'muted'], running: ['در حال دریافت', 'muted'], ok: ['کامل شد', 'green'],
    partial: ['با خطا در بخشی از دریافت', 'amber'], timed_out: ['زمان اجرا گذشت', 'amber'],
};
const deliveryLabels = {
    pending: 'در صف', sending: 'در حال ارسال', sent: 'پذیرفته‌شده توسط سرویس',
    retry: 'در انتظار تلاش بعدی', failed: 'ارسال ناموفق', expired: 'اشتراک منقضی',
    disabled: 'کانال غیرفعال', not_configured: 'تنظیم نشده', uncertain: 'نتیجهٔ ارسال نامشخص',
};
const reasons = {
    halted: 'جلسه با توقف نماد ثبت شده است.',
    late: 'بازگشایی در بازهٔ اعتبار پیشنهاد قرار نداشت.',
    out_of_range: 'قیمت اجرای فرضی خارج از بازهٔ ثبت‌شدهٔ جلسه است.',
    volume_limit: 'حجم پیشنهادی از سقف یک درصد حجم جلسه بیشتر بود.',
};

const time = (value) => value ? solar(value, true) : '—';
const flag = (value) => value ? 'checked' : '';
const setup = (state) => state.mode === 'local' ? 'با ورود به حساب پروژه، امکانات ابری فعال می‌شوند.'
    : state.cloudError ? 'اتصال به پردازش ابری برقرار نشد. نتیجهٔ اجرای SQL ارتقا و اتصال را بررسی کنید.'
        : 'در حال دریافت وضعیت ابری…';

export function operationsSettings(state) {
    if (state.mode !== 'cloud') return '';
    if (!state.operations) return panel('پردازش و اعلان', '<p class="hint">' + setup(state) + '</p>');
    const { settings, devices, pushKey } = state.operations;
    const pushButton = !pushKey || !state.canPush ? '' : state.pushActive
        ? action('push-disable', 'قطع اعلان این مرورگر') : action('push-enable', 'فعال‌کردن اعلان این مرورگر');
    return panel('پردازش و اعلان', [
        '<form data-form="cloud-settings" class="field-grid">',
        '<label class="check field-wide"><input name="automatic" type="checkbox" ' + flag(settings.automatic) + '>دریافت دوره‌ای داده و ارزیابی نتیجه با مرورگر بسته</label>',
        '<label class="check field-wide"><input name="autoPaper" type="checkbox" ' + flag(settings.autoPaper) + '>بررسی دوره‌ای راهبرد آزمایشی روی دادهٔ معتبر</label>',
        '<label class="check field-wide"><input name="paused" type="checkbox" ' + flag(settings.paused) + '>توقف صدور سیگنال آزمایشی</label>',
        '<label class="check field-wide"><input name="telegram" type="checkbox" ' + flag(settings.telegram) + '>ارسال به ربات تلگرامِ تنظیم‌شده برای این حساب</label>',
        '<div class="field-wide"><button class="button primary">ذخیرهٔ تنظیمات ابری</button></div><p class="error field-wide" role="alert" hidden></p></form>',
        '<dl class="stats"><div><dt>مرورگرهای دارای اشتراک</dt><dd>' + formatted(devices) + '</dd></div>',
        '<div><dt>اعلان روی این مرورگر</dt><dd>' + (!state.canPush ? 'در دسترس نیست' : state.pushActive ? 'فعال' : pushKey ? 'غیرفعال' : 'در انتظار نخستین همگام‌سازی') + '</dd></div></dl>',
        '<div class="inline-actions">' + pushButton + '<a href="#inbox">صندوق اعلان‌ها</a><a href="#health">سلامت دریافت داده</a>' +
            action('export-workspace', 'دانلود داده‌های حساب') + '</div>',
    ].join(''));
}

export function cloudHealth(state) {
    const data = state.operations;
    if (!data) return panel('پردازش ابری', '<p class="hint">' + setup(state) + '</p>');
    const { run } = data;
    const controls = (data.endpointReady ? action('sync-now', 'دریافت و بررسی', 'button primary') : '') + action('cloud-refresh', 'به‌روزرسانی وضعیت');
    const items = Object.entries(sources).map(([id, [label, url, staleDays]]) => {
        const sample = data.sources.find((row) => row.id === id);
        const aged = sample?.dataAt && Date.now() - Date.parse(sample.dataAt) > staleDays * 86400000;
        const values = sample
            ? '<div>آخرین بررسی ' + time(sample.checkedAt) + ' · آخرین داده ' +
                (['brent','dgs10'].includes(id) && sample.dataAt ? solar(sample.dataAt.slice(0, 10)) : time(sample.dataAt)) +
                ' · ثبت تازه ' + formatted(sample.changed) + '</div>' : '';
        return '<article class="news-item"><a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a><div>' +
            status(...(sourceLabels[sample?.status] || ['در انتظار دریافت', 'muted'])) +
            (aged ? status('دادهٔ قدیمی', 'amber') : '') + '</div>' + values + '</article>';
    });
    return panel('پردازش ابری',
        '<dl class="stats"><div><dt>آخرین کار</dt><dd>' + status(...(runLabels[run?.status] || ['هنوز اجرا نشده', 'muted'])) + '</dd></div>' +
        '<div><dt>درخواست کار</dt><dd>' + time(run?.queuedAt) + '</dd></div>' +
        '<div><dt>پایان کار</dt><dd>' + time(run?.finishedAt) + '</dd></div>' +
        '<div><dt>منطقهٔ گزارش‌شده</dt><dd><bdi>' + escape(run?.results?.region || '—') + '</bdi></dd></div>' +
        '<div><dt>دریافت دوره‌ای</dt><dd>' + (data.settings.automatic ? 'فعال' : 'غیرفعال') + '</dd></div>' +
        '<div><dt>کار بعدی</dt><dd>' + time(data.settings.nextRunAt) + '</dd></div>' +
        '<div><dt>صدور آزمایشی</dt><dd>' + (data.settings.paused ? 'متوقف' : 'قابل بررسی') + '</dd></div></dl>' +
        '<div class="inline-actions">' + controls + '</div>' +
        (!data.endpointReady ? '<p class="hint">نشانی پردازشگر پروژه باید در SQL ارتقا ثبت شود.</p>' : '') +
        '<div class="list source-list">' + items.join('') + '</div>');
}

function notificationTitle(item) {
    if (item.kind === 'test') return 'آزمون دریافت اعلان';
    if (item.kind === 'signal') return 'سیگنال آزمایشی ' + (findAsset(item.subject)?.symbol ?? item.subject);
    const publisher = sources[item.subject]?.[0] ?? item.subject;
    return item.kind === 'source_failure' ? 'دریافت ناموفق از ' + publisher : 'بازیابی منبع ' + publisher;
}

export function inboxContent(state) {
    if (!state.operations) return panel('صندوق اعلان‌ها', '<p class="hint">' + setup(state) + '</p>');
    const { notifications, unread, endpointReady } = state.operations;
    const items = notifications.map((item) => '<article class="news-item"><strong>' + escape(notificationTitle(item)) +
        '</strong><div><span>' + time(item.createdAt) + '</span>' + (item.readAt ? '' : status('خوانده‌نشده', 'green')) +
        item.delivery.map((delivery) => status((delivery.channel === 'push' ? 'مرورگر' : 'تلگرام') + ' · ' +
            (deliveryLabels[delivery.status] ?? '—'))).join('') + '</div></article>');
    return panel('صندوق اعلان‌ها', '<div class="inline-actions">' +
        (endpointReady ? action('notify-test', 'ارسال اعلان آزمایشی') : '') +
        (unread ? action('mark-notifications', 'خواندن همه') : '') + action('cloud-refresh', 'به‌روزرسانی') + '</div>' +
        (items.length ? '<div class="list">' + items.join('') + '</div>' : empty('هنوز اعلانی دریافت نشده است.')));
}

export function evaluationSummary(state) {
    if (!state.report) return '';
    const data = state.report;
    const rows = data.horizons.map(({ sessions, count, positive, mean }) =>
        '<tr><th scope="row">' + formatted(sessions) + '</th><td>' + formatted(count) + '</td><td>' +
        formatted(positive) + '</td><td><bdi>' + formatted(mean, 2) + '٪</bdi></td></tr>');
    return panel('سوابق ارزیابی', '<dl class="stats">' +
        '<div><dt>پیشنهادهای ثبت‌شده</dt><dd>' + formatted(data.count) + '</dd></div>' +
        '<div><dt>بازگشایی قابل برآورد</dt><dd>' + formatted(data.modeled) + '</dd></div>' +
        '<div><dt>اجرا مسدود در مدل</dt><dd>' + formatted(data.blocked) + '</dd></div></dl>' +
        (rows.length ? '<div class="table-wrap"><table><thead><tr><th>افق (جلسه)</th><th>تعداد</th><th>نتیجهٔ مثبت</th><th>میانگین خالص</th></tr></thead><tbody>' +
            rows.join('') + '</tbody></table></div>' : '<p class="hint">نتیجه پس از ثبت جلسات بعدی با منبع و زمان معتبر نمایش داده می‌شود.</p>') +
        '<div class="inline-actions">' + action('refresh-evaluations', 'ثبت نتایج تازه') + '</div>');
}

export function evaluationDetail(data) {
    const execution = data?.execution;
    const notes = execution?.status === 'not_executable' ? reasons[execution.reason] : '';
    const fills = data?.fills ?? [];
    const marks = (data?.outcomes ?? []).map((row) =>
        '<div><dt>' + formatted(row.sessions) + ' جلسه · ' + solar(row.day) + '</dt><dd><bdi>' + formatted(row.result, 2) + '٪</bdi></dd></div>');
    return '<p>' + (notes ?? '') + (execution?.status === 'modeled' ?
        'قیمت اجرای برآوردی ' + formatted(execution.fill, 4) + ' ریال در ' + time(execution.openedAt) + '.' : execution ? '' :
        'ارزیابی در انتظار دادهٔ معتبر از جلسات بعدی است.') + '</p>' +
        (marks.length ? '<dl class="stats">' + marks.join('') + '</dl><p class="hint">هزینه و لغزش فرض‌شده لحاظ شده‌اند. نتیجهٔ فروش با ادامهٔ نگهداری در همان افق مقایسه شده است.</p>' : '') +
        (fills.length ? '<h3>ثبت‌های متصل در دفتر</h3><dl class="stats">' + fills.map((fill) =>
            '<div><dt>' + (fill.book === 'real' ? 'واقعی' : 'آزمایشی') + ' · ' + time(fill.at) +
            '</dt><dd>' + formatted(fill.quantity, 6) + ' × ' + formatted(fill.price, 4) + ' ریال</dd></div>').join('') + '</dl>' : '');
}
