import { Decimal } from './domain/decimal.js';
import { currentTehranInput, decimalInput, formatted, inputDay, jalaliInput, localTehranTime, solar, toEnglish } from './domain/format.js';
import { parseMarketCsv, sourceLink } from './domain/market.js';
import { assetCatalog, emptySnapshot, entryNames, findAsset, currencyNames } from './domain/model.js';
import { loadArchive } from './domain/archive.js';
import { evaluateTrial, rsi, testStrategy } from './domain/research.js';
import { action, assetOptions, drawChart, escape, nav, routes, status } from './components/ui.js';
import { views } from './components/views.js';
import { CloudStore, loadConfig, localStore, readableError } from './services.js';

const root = document.querySelector('#root');
root.innerHTML = `<div id="shell"></div><dialog id="modal" aria-labelledby="modal-title"></dialog>
    <div id="notice" class="toast" role="status" aria-live="polite" hidden></div>`;
const shell = root.querySelector('#shell');
const modal = root.querySelector('#modal');
const notice = root.querySelector('#notice');

const state = {
    snapshot: emptySnapshot, mode: 'local', email: '', cloudReady: false,
    chartAsset: 'foolad', series: null, book: 'real', backtest: null, saving: false, more: false,
    archive: { selected: null, loading: false, error: '', data: null },
};
let store = localStore;
let cloud;
let chartRequest = 0;
let archiveRequest = 0;
const archiveCache = new Map();
let snapshotRequest = 0;
let toastTimer;
let installPrompt;

function readPreference(key) {
    try { return localStorage.getItem('iran-invest:' + key); } catch { return null; }
}

let theme = readPreference('theme') || 'light';
document.documentElement.dataset.theme = theme;

function getRoute() {
    const route = location.hash.slice(1);
    return routes.includes(route) ? route : 'home';
}

function announce(text, failure = false) {
    clearTimeout(toastTimer);
    notice.textContent = text;
    notice.classList.toggle('failure', failure);
    notice.hidden = false;
    toastTimer = setTimeout(() => { notice.hidden = true; }, failure ? 9000 : 4500);
}

function render() {
    const route = getRoute();
    const brand = '<a class="brand" href="#home"><img src="/icons/mark-64.png" alt="" width="42" height="42"><span><strong>ایران اینوست</strong><small>پایش سرمایه</small></span></a>';
    shell.innerHTML = `<a href="#main-content" class="skip" data-action="skip">رفتن به محتوای اصلی</a>
        <aside class="sidebar">${brand}<nav aria-label="ناوبری اصلی">${nav(route)}</nav>
        <div class="side-foot"><span class="dot"></span>${state.mode === 'cloud' ? 'فضای متصل' : 'ذخیره در این مرورگر'}</div></aside>
        <div class="workspace"><header class="topbar"><div class="mobile-brand">${brand}</div><span class="date">${solar(new Date().toISOString())}</span>
        <div class="top-actions">${status(state.mode === 'cloud' ? 'Supabase' : 'حالت محلی', state.mode === 'cloud' ? 'green' : 'muted')}
        ${installPrompt ? action('install', 'نصب', 'text-button') : ''}${action('theme', theme === 'dark' ? 'روشن' : 'تاریک', 'icon-button')}
        <a href="#settings" class="avatar" aria-label="تنظیمات حساب">${state.mode === 'cloud' ? 'ح' : 'م'}</a></div></header>
        <main class="content" id="main-content" tabindex="-1">${views[route](state)}</main></div>
        <nav class="mobile-nav" aria-label="ناوبری موبایل">${nav(route, true)}
        <button data-action="more" aria-expanded="${state.more}"><span class="nav-icon" aria-hidden="true">⋯</span>بیشتر</button></nav>
        ${state.more ? `<nav class="mobile-more" aria-label="صفحات بیشتر">${nav(route)}</nav>` : ''}`;
    paint();
}

function paint() {
    const chart = document.querySelector('#market-chart');
    const inspected = state.series?.assetId === state.chartAsset ? state.series : null;
    if (chart) {
        const points = inspected?.bars.slice(-120).map((bar) => ({ day: bar.day, value: bar.close })) ?? [];
        drawChart(chart, points);
        const info = document.querySelector('#chart-info');
        if (inspected && inspected.bars.length) {
            const last = inspected.bars.at(-1);
            const asset = findAsset(inspected.assetId);
            const strength = rsi(inspected.bars.map(({ close }) => Number(close)));
            const price = formatted(last.close, 4) + ' ' + currencyNames[asset.currency];
            info.innerHTML = `<span>پایانی <bdi>${price}</bdi> · ${solar(last.day)}</span>
                <span>RSI۱۴ ${strength === null ? '—' : formatted(strength.toFixed(6), 1)}</span>
                <a target="_blank" rel="noopener noreferrer" href="${escape(inspected.sourceUrl)}">${escape(inspected.sourceTitle)}</a>
                <span>${last.availableAt ? 'انتشار ' + solar(last.availableAt, true) : 'زمان انتشار نامشخص'}</span>`;
            chart.setAttribute('aria-label', `قیمت پایانی ${asset.symbol}، ${price} در ${solar(last.day)}`);
        }
    }
    const archive = document.querySelector('#archive-chart');
    if (archive && state.archive.data) drawChart(archive, state.archive.data.points);
    const result = document.querySelector('#backtest-chart');
    if (result && state.backtest) drawChart(result, state.backtest.curve);
}

async function refreshChart() {
    if (!document.querySelector('#market-chart')) return;
    const generation = ++chartRequest;
    const asset = state.chartAsset;
    try {
        const loaded = await store.execute('invest_series', { p_asset: asset });
        if (generation !== chartRequest || asset !== state.chartAsset) return;
        state.series = loaded;
        paint();
    } catch (error) {
        if (generation === chartRequest) announce(readableError(error), true);
    }
}

async function showArchive(id) {
    const request = ++archiveRequest;
    state.archive = { selected: id, loading: true, error: '', data: null };
    render();
    let data = null;
    let error = '';
    try {
        data = archiveCache.get(id) ?? await loadArchive(id);
        archiveCache.set(id, data);
    } catch (problem) {
        error = readableError(problem);
    }
    if (request !== archiveRequest) return;
    state.archive = { selected: id, loading: false, error, data };
    if (getRoute() === 'markets') render();
}

async function reload(resetChart = false) {
    const generation = ++snapshotRequest;
    const snapshot = await store.execute('invest_snapshot');
    if (generation !== snapshotRequest) return;
    state.snapshot = snapshot;
    if (resetChart && snapshot.marks.length && !snapshot.marks.some((mark) => mark.assetId === state.chartAsset)) {
        state.chartAsset = snapshot.marks[0].assetId;
    }
    render();
    await refreshChart();
}

function openModal(title, html) {
    modal.innerHTML = `<div class="modal-head"><h2 id="modal-title">${title}</h2><button class="icon-button" data-action="close" type="button" aria-label="بستن">×</button></div>${html}`;
    if (!modal.open) modal.showModal();
}

const finishForm = (label) => `<div class="field-wide"><button class="button primary">${label}</button></div><p class="error field-wide" role="alert" hidden></p>`;
function dateFields() {
    return `<label>تاریخ شمسی<input name="day" dir="ltr" value="${jalaliInput()}" required></label>
        <label>ساعت تهران<input name="time" type="time" required value="${currentTehranInput().split('T')[1]}"></label>`;
}
const irAssets = assetCatalog.filter((asset) => asset.currency === 'IRR');

function recordModal(relation = null, kind = '') {
    if (relation) {
        const label = kind === 'settlement' ? 'ثبت تسویه' : 'ابطال ثبت';
        openModal(label, `<form data-form="record" class="field-grid" novalidate>
            <input type="hidden" name="kind" value="${kind}"><input type="hidden" name="reference" value="${escape(relation)}">
            ${dateFields()}<label class="field-wide">یادداشت<input name="note" maxlength="500"></label>
            ${finishForm(label)}
        </form>`);
        return;
    }
    openModal('ثبت گردش مالی', `<form data-form="record" class="field-grid" novalidate>
        <label>نوع ثبت<select name="kind" data-select="entry-kind">${['deposit', 'withdrawal', 'buy', 'sell', 'dividend', 'expense'].map((key) => `<option value="${key}">${entryNames[key]}</option>`).join('')}</select></label>
        <label>سبد<select name="book"><option value="real" ${state.book === 'real' ? 'selected' : ''}>واقعی</option><option value="paper" ${state.book === 'paper' ? 'selected' : ''}>آزمایشی</option></select></label>
        ${dateFields()}
        <label data-fields="asset" hidden>دارایی<select name="asset">${assetOptions(irAssets)}</select></label>
        <label data-fields="trade" hidden>تعداد یا وزن<input name="quantity" inputmode="decimal" dir="ltr"></label>
        <label data-fields="trade" hidden>قیمتِ واحد (تومان)<input name="price" inputmode="decimal" dir="ltr"></label>
        <label data-fields="trade" hidden>کارمزد (تومان)<input name="fee" inputmode="decimal" dir="ltr" value="0"></label>
        <label data-fields="cash">مبلغ (تومان)<input name="amount" inputmode="decimal" dir="ltr"></label>
        <label data-fields="sell" class="check field-wide" hidden><input name="settled" type="checkbox">وجه فروش تسویه شده است</label>
        <label class="field-wide">یادداشت یا شناسهٔ سفارش<input name="note" maxlength="500"></label>
        ${finishForm('ثبت در دفتر')}
    </form>`);
}

function importModal() {
    openModal('ورود دادهٔ CSV', `<form data-form="import" class="field-grid" novalidate>
        <label>دارایی<select name="asset" data-select="import-asset">${assetOptions(assetCatalog, state.chartAsset)}</select></label>
        <label>واحد فایل<select name="currency" id="import-currency"></select></label>
        <label>نام منبع<input name="source" minlength="2" maxlength="120" required></label>
        <label>قیمت<select name="basis"><option value="raw">خام</option><option value="adjusted">تعدیل‌شده</option></select></label>
        <label class="field-wide">نشانی منبع<input name="url" type="url" dir="ltr" placeholder="https://" required></label>
        <label class="field-wide">فایل CSV<input name="file" type="file" accept=".csv,text/csv" required></label>
        <label class="check field-wide"><input name="rights" type="checkbox">اجازهٔ ذخیره و استفاده از این داده را دارم</label>
        <details class="field-wide"><summary>ساختار فایل</summary><p>برای مشاهدهٔ قیمت، ستون‌های <bdi>date,close</bdi> لازم هستند. تاریخ فایل میلادی و با قالب <bdi>YYYY-MM-DD</bdi> است.</p>
        <p>برای آزمون اجرا، ستون‌های <bdi>open,high,low,volume,opened_at,available_at,trade_status</bdi> را اضافه کنید. زمان‌ها ISO 8601 با منطقهٔ زمانی و وضعیت جلسه <bdi>open, halted, unknown</bdi> هستند.</p></details>
        ${finishForm('اعتبارسنجی و ورود')}
    </form>`);
    fillImportCurrency();
}

function fillImportCurrency() {
    const asset = findAsset(modal.querySelector('[name="asset"]')?.value);
    const select = modal.querySelector('#import-currency');
    if (!asset || !select) return;
    select.innerHTML = `<option value="${asset.currency}">${currencyNames[asset.currency]}</option>${asset.currency === 'IRR' ? '<option value="IRT">تومان</option>' : ''}`;
}

function signalModal() {
    openModal('بررسی سیگنال آزمایشی', `<form data-form="check" class="field-grid">
        <label class="field-wide">دارایی<select name="asset">${assetOptions(assetCatalog.filter((asset) => asset.tradeable), state.chartAsset)}</select></label>
        <p class="hint field-wide">کنترل تازگی، سابقهٔ قیمت، فرض‌های ثبت‌شده و موجودی سبد آزمایشی پیش از صدور انجام می‌شود.</p>
        ${finishForm('بررسی داده و راهبرد')}</form>`);
}

function newsModal() {
    openModal('ثبت خبر', `<form data-form="news" class="field-grid" novalidate>
        <label class="field-wide">عنوان<input name="title" maxlength="300" required></label>
        <label>منبع<input name="source" maxlength="120" required></label>
        <label>زبان<select name="language"><option value="fa">فارسی</option><option value="en">انگلیسی</option></select></label>
        <label class="field-wide">پیوند خبر<input name="url" dir="ltr" type="url" required></label>
        ${dateFields()}${finishForm('ثبت خبر')}</form>`);
}

function signInModal() {
    openModal('ورود به حساب پروژه', `<form data-form="signin" class="field-grid" novalidate>
        <label class="field-wide">ایمیل حساب برنامه<input name="email" type="email" autocomplete="username" dir="ltr" required></label>
        <label class="field-wide">گذرواژه<input name="password" type="password" autocomplete="current-password" dir="ltr" required></label>
        ${finishForm('ورود')}</form>`);
}

const recordTime = (form) => localTehranTime(inputDay(form.get('day')) + 'T' + toEnglish(form.get('time') || ''));
const rial = (value, label, options) => new Decimal(decimalInput(value, label, options)).mul(10).toFixed();

async function record(form, element) {
    const kind = form.get('kind');
    const trade = kind === 'buy' || kind === 'sell';
    const reference = form.get('reference') || null;
    const book = form.get('book') || state.book;
    const result = await store.execute('invest_record', {
        p_id: element.dataset.requestId ||= crypto.randomUUID(), p_kind: kind, p_book: book, p_at: recordTime(form),
        p_asset: trade ? form.get('asset') : null, p_quantity: trade ? decimalInput(form.get('quantity'), 'مقدار') : null,
        p_price: trade ? rial(form.get('price'), 'قیمت', { places: 6 }) : null,
        p_amount: trade || reference ? null : rial(form.get('amount'), 'مبلغ', { places: 2 }),
        p_fee: trade ? rial(form.get('fee'), 'کارمزد', { zero: true, places: 2 }) : '0',
        p_settled: kind !== 'sell' || form.get('settled') === 'on', p_reference: reference, p_note: form.get('note') || '',
    });
    if (result) {
        state.book = book;
        modal.close();
        await reload();
        announce('ثبت در دفتر انجام شد.');
    }
}

async function loadImport(form, element) {
    const file = form.get('file');
    if (!(file instanceof File) || !file.size || file.size > 1_000_000) throw new Error('یک فایل CSV حداکثر یک مگابایتی انتخاب کنید.');
    if (form.get('rights') !== 'on') throw new Error('مجوز استفاده از داده را تأیید کنید.');
    const asset = findAsset(form.get('asset'));
    const title = form.get('source').trim();
    if (!asset || title.length < 2) throw new Error('دارایی و نام منبع را وارد کنید.');
    const currency = form.get('currency');
    const data = parseMarketCsv(await file.text(), asset, currency);
    const count = await store.execute('invest_import', {
        p_id: element.dataset.requestId ||= crypto.randomUUID(), p_asset: asset.id, p_title: title,
        p_url: sourceLink(form.get('url')), p_basis: form.get('basis'), p_currency: currency, p_rows: data,
    });
    state.chartAsset = asset.id;
    state.series = null;
    modal.close();
    await reload();
    announce(`${formatted(count)} رکورد با منبع ثبت شد.`);
}

const signalMessages = {
    issued: 'سیگنال آزمایشی ثبت شد.',
    existing: 'سیگنال این جلسه قبلاً ثبت شده است.',
    reference: 'این دارایی فقط برای پایش قیمت است.',
    assumptions: 'ابتدا هزینه، لغزش و سقف‌های آزمون را در تنظیمات ثبت کنید.',
    no_data: 'قیمت خام لازم است. فایل بازار را ابتدا وارد کنید.',
    old: 'تاریخ یا زمان انتشار تازه و معتبر نیست.',
    quality: 'حداقل ۵۱ جلسهٔ دارای وضعیت باز، حجم و زمان معتبر لازم است.',
    no_cross: 'شرط تقاطع امروز برقرار نیست.',
    budget: 'نقد، موجودی یا حد حجم در سبد آزمایشی کافی نیست.',
};

function bounded(input, label, min, max, percent = false) {
    const value = new Decimal(decimalInput(input, label, { zero: min === 0, places: percent ? 2 : 0 })).mul(percent ? 100 : 1);
    if (value.lt(min) || value.gt(max)) throw new Error(`${label} خارج از محدودهٔ این آزمون است.`);
    return Number(value.toFixed());
}

const submissions = {
    record,
    import: loadImport,
    async check(form) {
        const result = await store.execute('invest_check_paper', { p_asset: form.get('asset') });
        modal.close();
        await reload();
        announce(signalMessages[result.status] || 'شرایط آزمون بررسی شد.');
    },
    async news(form) {
        const title = form.get('title').trim();
        const source = form.get('source').trim();
        const time = recordTime(form);
        if (title.length < 2 || source.length < 2) throw new Error('عنوان و نام منبع خبر را وارد کنید.');
        if (Date.parse(time) > Date.now()) throw new Error('زمان انتشار در آینده است.');
        await store.execute('invest_save_news', {
            p_title: title, p_source: source, p_url: sourceLink(form.get('url')),
            p_language: form.get('language'), p_at: time,
        });
        modal.close();
        await reload();
        announce('خبر با پیوند منبع ثبت شد.');
    },
    async assumptions(form) {
        await store.execute('invest_save_assumptions', {
            p_fee: bounded(form.get('fee'), 'کارمزد', 0, 1000),
            p_impact: bounded(form.get('impact'), 'لغزش', 0, 1000),
            p_allocation: bounded(form.get('allocation'), 'تخصیص', 1, 10000, true),
            p_reserve: bounded(form.get('reserve'), 'ذخیره', 0, 9999, true),
        });
        await reload();
        announce('فرض‌های آزمون ذخیره شد.');
    },
    async backtest(form) {
        if (!state.snapshot.assumptions) throw new Error('ابتدا فرض‌های آزمون را در تنظیمات ذخیره کنید.');
        const asset = findAsset(form.get('asset'));
        const start = inputDay(form.get('from'));
        const end = inputDay(form.get('to'));
        if (start >= end) throw new Error('پایان بازه باید بعد از آغاز آن باشد.');
        const series = await store.execute('invest_series', { p_asset: asset.id });
        if (!series) throw new Error('داده برای دارایی انتخابی موجود نیست.');
        state.backtest = testStrategy(series, asset, state.snapshot.assumptions,
            rial(form.get('cash'), 'سرمایهٔ آغازین', { places: 2 }), start, end);
        render();
        announce('آزمون تاریخی کامل شد.');
    },
    async signin(form) {
        const email = await cloud.signIn(form.get('email').trim(), form.get('password'));
        let verified;
        try { verified = await cloud.execute('invest_snapshot'); }
        catch (error) { await cloud.signOut().catch(() => undefined); throw error; }
        state.email = email; state.mode = 'cloud'; store = cloud; state.snapshot = verified;
        state.backtest = null; state.series = null;
        modal.close(); render(); await refreshChart();
        announce('به حساب پروژه متصل شدید.');
    },
};

modal.addEventListener('cancel', (event) => {
    if (state.saving) event.preventDefault();
});

root.addEventListener('submit', async (event) => {
    const element = event.target;
    const submit = submissions[element.dataset.form];
    if (!submit) return;
    event.preventDefault();
    if (state.saving) return;
    state.saving = true;
    const button = element.querySelector('button:not([type="button"])');
    const errorBox = element.querySelector('.error');
    const contents = new FormData(element);
    if (button) button.disabled = true;
    if (errorBox) errorBox.hidden = true;
    try { await submit(contents, element); }
    catch (error) {
        const message = readableError(error);
        if (element.isConnected && errorBox) {
            errorBox.textContent = message;
            errorBox.hidden = false;
        } else announce(message, true);
    } finally { state.saving = false; if (button) button.disabled = false; }
});

async function evaluate(id) {
    const signal = state.snapshot.signals.find((item) => item.id === id);
    if (!signal) return;
    const series = await store.execute('invest_series', { p_asset: signal.assetId });
    const result = evaluateTrial(signal, series);
    const note = {
        source: 'سری خام منبع اولیه برای ارزیابی موجود نیست.',
        pending: 'هنوز هیچ جلسهٔ بعدی برای این پیشنهاد ثبت نشده است.',
        unfillable: 'مدل با وضعیت جلسه، زمان اعتبار یا سقف حجم ثبت‌شده امکان اجرای این پیشنهاد را تأیید نمی‌کند.',
    }[result.status];
    openModal('نتیجهٔ آزمایشی سیگنال', note ? `<p>${note}</p>` : `<p>قیمت اجرای مدل ${formatted(result.fill, 4)} ریال در ${solar(result.day)}.</p>
        ${result.rows.length ? `<dl class="stats">${result.rows.map((row) => `<div><dt>${formatted(row.sessions)} جلسه · ${solar(row.day)}</dt><dd>${formatted(row.result, 2)}٪</dd></div>`).join('')}</dl>` : '<p>هنوز پایانی معتبر برای ارزیابی ثبت نشده است.</p>'}
        <p class="hint">کارمزد و لغزش فرض‌شده لحاظ شده‌اند. برآورد فروش در مقایسه با ادامهٔ نگهداری نمایش داده می‌شود.</p>`);
}

const handlers = {
    record: () => recordModal(),
    import: importModal, check: signalModal, 'news-add': newsModal, signin: signInModal,
    reverse: (key) => recordModal(key, 'reversal'),
    settle: (key) => recordModal(key, 'settlement'),
    evaluate,
    'show-archive': showArchive,
    close: () => { if (!state.saving) modal.close(); },
    book: (key) => { state.book = key; render(); },
    more: () => { state.more = !state.more; render(); },
    skip: () => document.querySelector('main').focus(),
    theme: () => {
        theme = theme === 'light' ? 'dark' : 'light';
        document.documentElement.dataset.theme = theme;
        try { localStorage.setItem('iran-invest:theme', theme); } catch { /* The theme is usable in memory. */ }
        render();
    },
    async 'chart-asset'(key) {
        state.chartAsset = key;
        state.series = null;
        if (getRoute() !== 'markets') location.hash = 'markets';
        else { render(); await refreshChart(); document.querySelector('#market-chart')?.scrollIntoView({ block: 'center' }); }
    },
    async accept(id) { await decide(id, 'accepted'); },
    async reject(id) { await decide(id, 'rejected'); },
    async signout() {
        try { await cloud.signOut(); } finally {
            store = localStore; state.mode = 'local'; state.email = ''; state.series = null; state.backtest = null;
            state.snapshot = emptySnapshot;
            render(); await reload(true);
        }
    },
    async install() {
        if (!installPrompt) return;
        await installPrompt.prompt();
        installPrompt = null;
        render();
    },
};

async function decide(id, decision) {
    await store.execute('invest_decide', { p_id: id, p_decision: decision });
    await reload();
    announce('تصمیم ثبت شد.');
}

root.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    event.preventDefault();
    if (state.saving && button.dataset.action !== 'close') return;
    try { await handlers[button.dataset.action]?.(button.dataset.key); }
    catch (error) { announce(readableError(error), true); }
});

function filterMarkets() {
    const normalize = (text) => text.replace(/ي/g, 'ی').replace(/ك/g, 'ک').trim().toLowerCase();
    const query = normalize(document.querySelector('#market-search')?.value || '');
    const filter = document.querySelector('#market-filter')?.value;
    let visible = 0;
    for (const row of root.querySelectorAll('#market-table tbody tr')) {
        row.hidden = (!!filter && row.dataset.market !== filter) || !normalize(row.dataset.symbol).includes(query);
        if (!row.hidden) visible++;
    }
    const noMarkets = document.querySelector('#no-markets');
    if (noMarkets) noMarkets.hidden = visible > 0;
}
root.addEventListener('input', (event) => {
    if (event.target.id === 'market-search') filterMarkets();
    const form = event.target.closest('form');
    if (form) delete form.dataset.requestId;
});

root.addEventListener('change', async (event) => {
    const select = event.target;
    if (select.id === 'market-filter') filterMarkets();
    if (select.dataset.select === 'chart') {
        state.chartAsset = select.value; state.series = null; render(); await refreshChart();
    }
    if (select.dataset.select === 'entry-kind') {
        const trade = select.value === 'buy' || select.value === 'sell';
        for (const label of modal.querySelectorAll('[data-fields]')) {
            const fields = label.dataset.fields;
            label.hidden = !({ asset: trade, trade, cash: !trade, sell: select.value === 'sell' }[fields]);
        }
    }
    if (select.dataset.select === 'import-asset') fillImportCurrency();
});

window.addEventListener('hashchange', () => { state.more = false; render(); refreshChart(); window.scrollTo(0, 0); });
window.addEventListener('resize', paint);
window.addEventListener('online', () => { if (getRoute() === 'health') render(); });
window.addEventListener('offline', () => { if (getRoute() === 'health') render(); });
window.addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); installPrompt = event; render(); });

render();
const [initial, config] = await Promise.allSettled([reload(true), loadConfig()]);
if (initial.status === 'rejected') announce(readableError(initial.reason), true);
if (config.status === 'fulfilled' && config.value) {
    cloud = new CloudStore(config.value);
    state.cloudReady = true;
    render();
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => undefined);
