import { formatted, money, solar } from '../domain/format.js';
import { portfolioRisk, valuePortfolio } from '../domain/market.js';
import { assetCatalog, findAsset, marketNames } from '../domain/model.js';
import { newsTopic } from '../domain/research.js';
import { archiveChoices } from '../domain/archive.js';
import { action, assetOptions, empty, escape, ledgerTable, marketTable, metric, panel, positionTable, signalList, status } from './ui.js';
import { cloudHealth, evaluationSummary, inboxContent, operationsSettings } from './operations.js';
import { fundamentalsPanel } from './fundamentals.js';

const pageHead = (title, note = '', controls = '') => `<div class="page-head"><div><h1>${title}</h1>${note ? `<p>${note}</p>` : ''}</div>${controls ? `<div class="page-actions">${controls}</div>` : ''}</div>`;
const count = (value) => formatted(value);

function listNews(news, compact) {
    if (!news.length) return empty('خبری ثبت نشده است', compact ? '' : 'برای پیگیری، عنوان و پیوند خبر را ثبت کنید.', compact ? '' : action('news-add', 'ثبت خبر'));
    return `<div class="list">${news.map((item) => `<article class="news-item">
        <a href="${escape(item.sourceUrl)}" rel="noopener noreferrer" target="_blank" dir="auto">${escape(item.title)}</a>
        <div>${status(newsTopic(item.title))}<span>${escape(item.sourceTitle)} · ${solar(item.publishedAt, true)}</span>${compact ? '' : status(item.language === 'fa' ? 'فارسی' : 'انگلیسی')}</div>
    </article>`).join('')}</div>`;
}

function chartBlock(state, assetId = state.chartAsset) {
    const asset = findAsset(assetId);
    return panel('نمودار بازار', `<div class="chart-toolbar">
        <label><span class="sr-only">دارایی نمودار</span><select data-select="chart">${assetOptions(assetCatalog, assetId)}</select></label>
        <span class="hint" id="chart-source">${escape(asset?.name ?? '')}</span>
        </div><canvas id="market-chart" class="chart" role="img" aria-label="نمودار قیمت پایانی روزانه"></canvas><div class="chart-info" id="chart-info"></div>`, '', 'chart-panel');
}

export function homeView(state) {
    const { real, marks, signals, news } = state.snapshot;
    const value = valuePortfolio(real, marks);
    const active = signals.filter((item) => Date.parse(item.expiresAt) > Date.now());
    const missing = value.missing ? `${count(value.missing)} دارایی بدون قیمت مرجع` : value.old ? `${count(value.old)} قیمت قدیمی یا بدون زمان انتشار` : 'سبد واقعی';
    const list = assetCatalog.filter((item) => marks.some((mark) => mark.assetId === item.id));
    const followed = list.length ? list.slice(0, 5) : assetCatalog.filter(({ id }) => ['foolad', 'tala', 'yaghoot', 'usdirr'].includes(id));
    return pageHead('دیدبان سرمایه', 'خلاصهٔ پرتفوی و آخرین داده‌های ثبت‌شده', action('record', 'ثبت گردش مالی', 'button primary')) +
        `<div class="metrics-grid">
        ${metric('ارزش برآوردی سبد', real.entries.length && value.value !== null ? money(value.value) : '—', 'تومان', missing)}
        ${metric('نقد قابل استفاده', real.entries.length ? money(real.cash) : '—', 'تومان', real.pending !== '0' ? `${money(real.pending)} تومان در انتظار تسویه` : 'سبد واقعی')}
        ${metric('داده‌های بازار', count(marks.length), 'دارایی', marks.length ? 'آخرین رکوردهای در دسترس' : 'در انتظار ورود اولین منبع')}
        ${metric('سیگنال‌های فعال', count(active.length), 'آزمایشی', 'راهبرد میانگین متحرک')}
        </div><div class="dashboard-grid">${chartBlock(state)}
          ${panel('سیگنال‌های آزمایشی', signalList(active.slice(0, 4), true), '<a class="quiet-link" href="#signals">همه</a>')}
          ${panel('دیدبان بازار', marketTable(followed, marks, false), '<a class="quiet-link" href="#markets">بازارها</a>')}
          ${panel('آخرین اخبار', listNews(news.slice(0, 4), true), '<a class="quiet-link" href="#news">اخبار</a>')}
        </div>`;
}

function archivePanel(state) {
    const { selected, loading, error, data } = state.archive;
    const buttons = Object.entries(archiveChoices).map(([id, label]) =>
        `<button type="button" class="button subtle" data-action="show-archive" data-key="${id}" aria-pressed="${selected === id}">${label}</button>`
    ).join('');
    const content = loading ? '<p class="hint" role="status">در حال باز کردن آرشیو…</p>' :
        error ? `<p class="error" role="alert">${escape(error)}</p>` :
        data ? `<div class="archive-summary">
          <div><strong>${escape(data.name)}</strong><small>${count(data.observations)} مشاهده · ${solar(data.first)} تا ${solar(data.last)}</small></div>
          <div><strong>${formatted(data.points.at(-1).value, 4)}</strong><small>${escape(data.unit)} · آخرین مقدار بایگانی</small></div>
        </div><canvas id="archive-chart" class="chart" role="img" aria-label="نمودار تاریخی ${escape(data.name)}"></canvas>
        <p class="hint">${escape(data.limitations)}</p>
        <div class="archive-links">
            <a href="${escape(data.sourceUrl)}" rel="noopener noreferrer" target="_blank">منبع · ${escape(data.publisher)}</a>
            <a href="${escape(data.licenseUrl)}" rel="noopener noreferrer" target="_blank">${escape(data.license)}</a>
            <a href="${escape(data.fileUrl)}" download>دانلود CSV آرشیوی</a>
        </div>` : '';
    return panel('آرشیو بورس ایران',
        `<div class="archive-tabs" aria-label="سری‌های تاریخی">${buttons}</div>${content || '<p class="hint">برای دیدن قیمت پایانی تاریخی، یک سری را انتخاب کنید.</p>'}`,
        status('دادهٔ تاریخی', 'amber'), 'archive-panel');
}

export function marketsView(state) {
    return pageHead('بازارها', 'قیمت پایان‌روز، منبع و زمان داده', action('import', 'ورود دادهٔ CSV', 'button primary')) +
        archivePanel(state) +
        panel('جست‌وجوی دارایی', `<div class="filters">
            <label><span class="sr-only">نماد یا نام دارایی</span><input id="market-search" type="search" placeholder="نماد یا نام دارایی" autocomplete="off"></label>
            <label><span class="sr-only">فیلتر گروه بازار</span><select id="market-filter"><option value="">همهٔ گروه‌ها</option>
            ${Object.entries(marketNames).map(([id, name]) => `<option value="${id}">${name}</option>`).join('')}</select></label>
        </div>${marketTable(assetCatalog, state.snapshot.marks, true, 'market-table')}<p class="hint" id="no-markets" hidden>دارایی مطابق جست‌وجو پیدا نشد.</p>`) + chartBlock(state) + fundamentalsPanel(state);
}

export function portfolioView(state) {
    const book = state.snapshot[state.book];
    const value = valuePortfolio(book, state.snapshot.marks);
    const risk = portfolioRisk(book, state.snapshot.marks, state.snapshot.assumptions);
    return pageHead('پرتفوی', 'دفتر ثبت دارایی، گردش نقد و تسویه', action('record', 'ثبت گردش مالی', 'button primary')) +
        `<div class="segmented" aria-label="نوع سبد">${action('book', 'سبد واقعی', `segment ${state.book === 'real' ? 'selected' : ''}`, 'real')}
        ${action('book', 'سبد آزمایشی', `segment ${state.book === 'paper' ? 'selected' : ''}`, 'paper')}</div>
        <div class="metrics-grid">
        ${metric('نقد قابل استفاده', money(book.cash), 'تومان')}
        ${metric('مطالبات فروش', money(book.pending), 'تومان')}
        ${metric('سود تحقق‌یافته', money(book.realized), 'تومان')}
        ${metric('سود تحقق‌نیافته', value.unrealized === null ? '—' : money(value.unrealized), 'تومان',
            value.old ? 'بر مبنای قیمت مرجع قدیمی یا بدون زمان' : value.missing ? 'قیمت یک یا چند دارایی در دسترس نیست' : '')}
        </div>` +
        panel('دارایی‌های سبد', positionTable(book, state.snapshot.marks)) +
        (risk ? panel('نقدینگی و تمرکز سبد', `<dl class="stats">
            <div><dt>سهم نقد قابل استفاده</dt><dd>${formatted(risk.cash, 2)}٪</dd></div>
            <div><dt>بزرگ‌ترین موقعیت ${escape(findAsset(risk.largest?.assetId)?.symbol || '')}</dt>
                <dd>${risk.largest ? formatted(risk.largest.share, 2) + '٪' : '—'}</dd></div>
            <div><dt>ذخیرهٔ نقد بر اساس تنظیمات</dt><dd>${risk.lowCash === null ? 'سقف تنظیم نشده' : risk.lowCash ? 'کمتر از حد تنظیم‌شده' : 'در حد تنظیم‌شده'}</dd></div>
            <div><dt>دارایی بالاتر از سقف تخصیص</dt><dd>${risk.excess === null ? 'سقف تنظیم نشده' : count(risk.excess)}</dd></div></dl>
            ${risk.old ? '<p class="hint">برخی قیمت‌های مرجع قدیمی‌اند یا زمان انتشار ندارند.</p>' : ''}`)
            : Object.keys(book.positions).length ? panel('نقدینگی و تمرکز سبد', '<p class="hint">برای برآورد تمرکز، قیمت خام همهٔ دارایی‌های سبد لازم است.</p>') : '') +
        panel('دفتر ثبت', ledgerTable(book.entries), status('حداکثر ۲۰۰ ثبت اخیر'));
}

export function signalsView(state) {
    return pageHead('سیگنال‌ها', 'سوابق و تصمیم‌های آزمایشی', action('check', 'بررسی سیگنال', 'button primary')) +
        `<div class="inline-notice">پذیرش، تصمیم شما را ثبت می‌کند. برای ثبت معامله‌ای که انجام داده‌اید از «ثبت اجرای معامله» یا دفتر پرتفوی استفاده کنید.</div>` +
        panel('تاریخچهٔ سیگنال', signalList(state.snapshot.signals, false, !!state.report));
}

export function performanceView(state) {
    const { real, paper, marks, signals } = state.snapshot;
    const panelFor = (book, title) => {
        const value = valuePortfolio(book, marks);
        return panel(title, `<dl class="stats">
            <div><dt>ارزش مرجع</dt><dd>${value.value === null ? '—' : money(value.value) + ' تومان'}</dd></div>
            <div><dt>سود تحقق‌یافته</dt><dd>${money(book.realized)} تومان</dd></div>
            <div><dt>کارمزد ثبت‌شده</dt><dd>${money(book.fees)} تومان</dd></div>
            <div><dt>مطالبات</dt><dd>${money(book.pending)} تومان</dd></div>
        </dl>`);
    };
    return pageHead('عملکرد', 'مقایسهٔ حسابداری دو سبد با آخرین قیمت مرجع') +
        `<div class="two-col">${panelFor(real, 'سبد واقعی')}${panelFor(paper, 'سبد آزمایشی')}</div>` +
        evaluationSummary(state) +
        panel('ارزیابی مستقل سیگنال‌ها', signalList(signals, false, !!state.report));
}

export function newsView(state) {
    return pageHead('اخبار', 'مرور اخبار فارسی و انگلیسی با پیوند منبع', action('news-add', 'ثبت خبر', 'button primary')) +
        panel('اخبار ثبت‌شده', listNews(state.snapshot.news, false), '<a class="quiet-link" href="#health">سلامت دریافت خبر</a>');
}

export function backtestView(state) {
    const ready = state.snapshot.marks.filter((item) => item.count >= 52 && item.basis === 'raw').map((item) => item.assetId);
    const allowed = assetCatalog.filter((asset) => asset.tradeable && ready.includes(asset.id));
    const result = state.backtest;
    return pageHead('بک‌تست', 'تقاطع میانگین‌های ۲۰ و ۵۰ جلسه با مدل اجرای بازگشایی جلسهٔ بعد') +
        panel('آزمون تاریخی', allowed.length ?
            `<form data-form="backtest" class="field-grid" novalidate>
            <label>دارایی<select name="asset">${assetOptions(allowed, state.chartAsset)}</select></label>
            <label>از تاریخ شمسی<input name="from" dir="ltr" placeholder="۱۴۰۴/۰۱/۰۱" required></label>
            <label>تا تاریخ شمسی<input name="to" dir="ltr" placeholder="۱۴۰۵/۰۱/۰۱" required></label>
            <label>سرمایهٔ آغازین (تومان)<input name="cash" inputmode="decimal" dir="ltr" required></label>
            <label>آزمون دوره‌ای<select name="windows"><option value="no">یک بازه</option><option value="yes">بازهٔ کامل و سه دورهٔ جداگانه</option></select></label>
            <div class="field-wide"><button class="button primary">اجرای آزمون</button> <a href="#settings">فرض‌های هزینه و ریسک</a></div>
            <p class="error field-wide" role="alert" hidden></p></form>` :
            empty('تاریخچهٔ کافی نیست', 'برای شروع، فایل قیمت خام با دادهٔ جلسه، حجم و زمان انتشار وارد کنید.', action('import', 'ورود دادهٔ CSV'))) +
        (result ? `<div class="metrics-grid">
            ${metric('بازده خالص مدل', formatted(result.net, 2), 'درصد')}
            ${metric('حداکثر افت', formatted(result.drawdown, 2), 'درصد')}
            ${metric('تغییر قیمت دارایی', formatted(result.priceBenchmark, 2), 'درصد', 'پایانی تا پایانی، پیش از هزینه')}
            ${metric('اجراهای مدل', count(result.trades.length), 'ثبت', `${count(result.blocked)} درخواست متوقف شده`)}
            </div>${panel('ارزش سبد در آزمون', '<canvas id="backtest-chart" class="chart" role="img" aria-label="مسیر ارزش سبد آزمایشی"></canvas><p class="hint">ارزش پایانی با موقعیت‌های باز، کارمزد و لغزش فرض‌شده. صف سفارش، تسویه و اقدامات شرکتی نیازمند دادهٔ تکمیلی‌اند.</p>')}
            ${result.windows ? panel('نتیجهٔ سه دورهٔ متوالی', `<p class="hint">هر دوره با سرمایهٔ اولیه و بدون موقعیت باز آغاز می‌شود. پارامترهای راهبرد در هر سه دوره ثابت‌اند.</p>
                <div class="table-wrap"><table><thead><tr><th>از</th><th>تا</th><th>بازده خالص</th><th>تغییر قیمت</th><th>افت بیشینه</th><th>توقف اجرا</th></tr></thead>
                <tbody>${result.windows.map((item) => `<tr><td>${solar(item.from)}</td><td>${solar(item.to)}</td><td><bdi>${formatted(item.net, 2)}٪</bdi></td>
                <td><bdi>${formatted(item.benchmark, 2)}٪</bdi></td><td><bdi>${formatted(item.drawdown, 2)}٪</bdi></td><td>${formatted(item.blocked)} از ${formatted(item.attempts)}</td></tr>`).join('')}</tbody></table></div>`) : ''}` : '');
}

export function settingsView(state) {
    const current = state.snapshot.assumptions;
    return pageHead('تنظیمات', 'حساب و مفروضات پژوهش') +
        panel('محیط ذخیره‌سازی', `<dl class="stats">
          <div><dt>محیط فعال</dt><dd>${state.mode === 'cloud' ? 'حساب Supabase' : 'این مرورگر'}</dd></div>
          <div><dt>حساب</dt><dd dir="auto">${escape(state.email || 'آزمایش محلی')}</dd></div>
        </dl><div class="inline-actions">${state.mode === 'cloud' ? action('signout', 'خروج از حساب') : state.cloudReady ? action('signin', 'ورود به حساب پروژه', 'button primary') : status('اتصال ابری در انتظار راه‌اندازی', 'amber')}${action('theme', 'تغییر حالت نمایش')}</div>`) +
        panel('فرض‌های سیگنال و بک‌تست', `<p class="hint">هزینه و لغزش را بر حسب واحد پایه وارد کنید. ۱۰۰ واحد پایه برابر ۱٪ است.</p>
         <form data-form="assumptions" class="field-grid" novalidate>
           <label>کارمزد هر سمت<input name="fee" dir="ltr" inputmode="numeric" value="${current?.feeBps ?? ''}" placeholder="واحد پایه"></label>
           <label>لغزش و اختلاف قیمت هر سمت<input name="impact" dir="ltr" inputmode="numeric" value="${current?.impactBps ?? ''}" placeholder="واحد پایه"></label>
           <label>حد تخصیص برای یک نماد (٪)<input name="allocation" dir="ltr" inputmode="decimal" value="${current ? current.allocationBps / 100 : ''}" placeholder="مثلاً ۱۵"></label>
           <label>حداقل ذخیرهٔ نقد (٪)<input name="reserve" dir="ltr" inputmode="decimal" value="${current ? current.reserveBps / 100 : ''}" placeholder="مثلاً ۱۰"></label>
           <div class="field-wide"><button class="button primary">ذخیرهٔ فرض‌ها</button></div><p class="error field-wide" role="alert" hidden></p>
         </form>`) + operationsSettings(state);
}

export function healthView(state) {
    return pageHead('سلامت سیستم', 'منبع، تازگی و وضعیت اتصال') +
        panel('اتصال و پردازش', `<dl class="stats">
        <div><dt>نسخهٔ برنامه</dt><dd><bdi>0.2.0</bdi></dd></div>
        <div><dt>پایگاه عملیاتی</dt><dd>${state.mode === 'cloud' ? status('متصل', 'green') : status('در حال کار محلی')}</dd></div>
        <div><dt>قیمت نمادهای ایران</dt><dd>${status('ورود فایل دارای مجوز')}</dd></div>
        <div><dt>اینترنت مرورگر</dt><dd>${status(navigator.onLine ? 'در دسترس' : 'آفلاین', navigator.onLine ? 'green' : 'amber')}</dd></div>
        </dl>`) + cloudHealth(state) +
        panel('منابع ثبت‌شده', state.snapshot.marks.length ?
        `<div class="list">${state.snapshot.marks.map((mark) => `<article class="news-item"><b>${escape(findAsset(mark.assetId)?.symbol)}</b>
          <a href="${escape(mark.sourceUrl)}" rel="noopener noreferrer" target="_blank">${escape(mark.sourceTitle)}</a>
          <div>${count(mark.count)} مشاهده · دریافت ${solar(mark.importedAt, true)} · آخرین جلسه ${solar(mark.bar.day)}</div></article>`).join('')}</div>` : empty('منبعی ثبت نشده است', 'نتیجهٔ ورود داده در این صفحه نمایش داده می‌شود.'));
}

export const views = {
    home: homeView, markets: marketsView, portfolio: portfolioView, signals: signalsView,
    performance: performanceView, news: newsView, backtest: backtestView, settings: settingsView, health: healthView,
    inbox: (state) => pageHead('اعلان‌ها', 'سیگنال‌ها و وضعیت منابع') + inboxContent(state),
};
