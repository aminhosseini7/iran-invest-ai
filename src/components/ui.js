import { Decimal } from '../domain/decimal.js';
import { formatted, money, solar } from '../domain/format.js';
import { barFreshness } from '../domain/market.js';
import { assetCatalog, currencyNames, entryNames, findAsset, marketNames } from '../domain/model.js';

const replacements = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escape = (text) => String(text ?? '').replace(/[&<>"']/g, (char) => replacements[char]);
export const assetOptions = (assets = assetCatalog, selected) => assets.map((asset) =>
    `<option value="${asset.id}" ${asset.id === selected ? 'selected' : ''}>${escape(asset.symbol)}</option>`).join('');
const links = {
    home: ['⌂', 'خانه'], markets: ['◈', 'بازارها'], portfolio: ['▤', 'پرتفوی'],
    signals: ['↗', 'سیگنال‌ها'], performance: ['▥', 'عملکرد'], news: ['☷', 'اخبار'],
    backtest: ['◷', 'بک‌تست'], inbox: ['◌', 'اعلان‌ها'], settings: ['⚙', 'تنظیمات'], health: ['◉', 'سلامت سیستم'],
};
export const routes = Object.keys(links);
export const routeName = (route) => links[route][1];

export function nav(route, mobile = false) {
    const items = mobile ? ['home', 'signals', 'portfolio', 'performance'] : routes;
    return items.map((key) => {
        const [icon, label] = links[key];
        return `<a href="#${key}" ${key === route ? 'aria-current="page"' : ''}>
            <span class="nav-icon" aria-hidden="true">${icon}</span><span>${label}</span></a>`;
    }).join('');
}

export const action = (id, label, css = 'button', key = '') =>
    `<button type="button" class="${css}" data-action="${id}"${key ? ` data-key="${escape(key)}"` : ''}>${label}</button>`;
export const status = (text, tone = 'muted') => `<span class="status ${tone}">${escape(text)}</span>`;

export function panel(title, body, extra = '', className = '') {
    return `<section class="panel ${className}"><div class="panel-top"><h2>${title}</h2>${extra}</div>${body}</section>`;
}
export function empty(title, detail = '', extra = '') {
    return `<div class="empty"><b>${title}</b>${detail ? `<p>${detail}</p>` : ''}${extra}</div>`;
}
export function metric(label, number, unit = '', foot = '') {
    return `<section class="metric"><h2>${label}</h2><p class="metric-value"><bdi>${number}</bdi> <small>${unit}</small></p>${foot ? `<p class="hint">${foot}</p>` : ''}</section>`;
}
export const latestStatus = (bar) => ({
    recent: ['دارای زمان انتشار', 'green'], old: ['قدیمی', 'amber'], unspecified: ['زمان انتشار نامشخص', 'amber'],
}[barFreshness(bar)]);

export function quote(mark, asset) {
    if (!mark) return '—';
    return `<bdi>${formatted(mark.bar.close, 4)}</bdi> <span class="unit">${currencyNames[asset.currency]}</span>`;
}

export function marketRows(assets, marks, showCategory = true) {
    return assets.map((asset) => {
        const mark = marks.find((item) => item.assetId === asset.id);
        const visibleStatus = mark ? status(...latestStatus(mark.bar)) : status('بدون داده');
        return `<tr data-market="${asset.market}" data-symbol="${escape(asset.symbol + ' ' + asset.name)}">
            <th scope="row"><button class="text-button symbol" data-action="chart-asset" data-key="${asset.id}">${escape(asset.symbol)}</button><small>${escape(asset.name)}</small></th>
            ${showCategory ? `<td class="optional-col">${marketNames[asset.market]}</td>` : ''}
            <td class="num">${quote(mark, asset)}</td>
            <td class="optional-col">${mark ? solar(mark.bar.day) : '—'}</td>
            <td>${visibleStatus}</td>
        </tr>`;
    }).join('');
}

export function marketTable(assets, marks, showCategory = true, id = '') {
    return `<div class="table-wrap"><table ${id ? `id="${id}"` : ''}><thead><tr>
        <th>دارایی</th>${showCategory ? '<th class="optional-col">بازار</th>' : ''}<th>پایانی</th><th class="optional-col">آخرین جلسه</th><th>وضعیت</th>
        </tr></thead><tbody>${marketRows(assets, marks, showCategory)}</tbody></table></div>`;
}

export function positionTable(portfolio, marks) {
    const positions = Object.entries(portfolio.positions);
    if (!positions.length) return empty('دارایی ثبت نشده است', 'برای شروع، موجودی نقد و خرید را ثبت کنید.', action('record', 'ثبت گردش'));
    const rows = positions.map(([id, position]) => {
        const asset = findAsset(id);
        const mark = marks.find((item) => item.assetId === id && item.basis === 'raw');
        const value = mark ? new Decimal(position.quantity).mul(mark.bar.close) : null;
        return `<tr><th scope="row">${escape(asset?.symbol ?? id)}</th><td>${formatted(position.quantity, 6)} ${escape(asset?.unit)}</td>
            <td>${money(new Decimal(position.basis).div(position.quantity))} <small>تومان</small></td>
            <td>${value ? money(value) + ' <small>تومان</small>' : '—'}</td>
            <td>${value ? money(value.minus(position.basis)) + ' <small>تومان</small>' : '—'}</td></tr>`;
    }).join('');
    return `<div class="table-wrap"><table><thead><tr><th>دارایی</th><th>موجودی</th><th>میانگین خرید</th><th>ارزش مرجع</th><th>سود باز</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function ledgerTable(entries) {
    if (!entries.length) return empty('دفتر ثبت خالی است');
    return `<div class="table-wrap"><table><thead><tr><th>نوع ثبت</th><th>دارایی</th><th>مبلغ پایه</th><th>زمان</th><th>پیگیری</th></tr></thead><tbody>
    ${entries.map((entry) => {
        const amount = entry.quantity ? new Decimal(entry.quantity).mul(entry.price).toDecimalPlaces(2) : entry.amount;
        const referenceNote = entry.note ? `<small>${escape(entry.note)}</small>` : '';
        const settle = entry.kind === 'sell' && !entry.settled && !entry.hasSettlement && !entry.voided;
        return `<tr><th scope="row">${entryNames[entry.kind]}${referenceNote}</th><td>${escape(findAsset(entry.assetId)?.symbol ?? '—')}</td>
            <td>${amount === null ? '—' : money(amount) + ' <small>تومان</small>'}</td><td>${solar(entry.occurredAt, true)}</td>
            <td class="entry-actions">${entry.voided ? status('ابطال شده') : entry.kind !== 'reversal' ? action('reverse', 'ابطال', 'text-button', entry.id) : ''}
            ${settle ? action('settle', 'تسویه', 'text-button', entry.id) : ''}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

export function signalList(signals, compact = false, canLink = false) {
    if (!signals.length) return empty('سیگنال آزمایشی فعالی نیست', 'دادهٔ معتبر و شرایط راهبرد برای صدور بررسی می‌شوند.');
    return `<div class="list">${signals.map((signal) => {
        const asset = findAsset(signal.assetId);
        const active = Date.parse(signal.expiresAt) > Date.now();
        const decision = signal.decision === 'accepted' ? 'پذیرفته' : signal.decision === 'rejected' ? 'رد شده' : 'بدون تصمیم';
        return `<article class="signal-item">
            <div class="signal-line"><span>${status(signal.side === 'buy' ? 'خرید آزمایشی' : 'فروش آزمایشی', signal.side === 'buy' ? 'green' : 'amber')}</span><strong>${escape(asset?.symbol)}</strong>
            <span class="hint">${solar(signal.issuedAt, true)}</span>${status(decision)}${active ? '' : status('منقضی', 'amber')}</div>
            <p>${formatted(signal.quantity, 6)} ${escape(asset?.unit)} · پایانی ${formatted(signal.price, 4)} ریال · مبلغ مبنا ${money(new Decimal(signal.quantity).mul(signal.price))} تومان</p>
            ${compact ? '' : `<details><summary>جزئیات</summary><p>تقاطع میانگین ۲۰ و ۵۰ جلسه، افق کوتاه‌مدت. پایان اعتبار ${solar(signal.expiresAt, true)}.</p>
              <p>منبع <a href="${escape(signal.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escape(signal.sourceTitle)}</a> · راهبرد <bdi>${escape(signal.strategy)}</bdi></p></details>
              <div class="inline-actions">${active ? action('accept', 'پذیرش', 'button subtle', signal.id) + action('reject', 'رد', 'button subtle', signal.id) : ''}
              ${action('evaluate', 'ارزیابی بعد از صدور', 'text-button', signal.id)}
              ${canLink ? action('link-fill', 'ثبت اجرای معامله', 'text-button', signal.id) : ''}</div>`}
        </article>`;
    }).join('')}</div>`;
}

export function drawChart(canvas, series, emptyLabel = 'دادهٔ قیمتی برای این دارایی ثبت نشده است') {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 2 || height < 2) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.scale(ratio, ratio);
    const style = getComputedStyle(canvas);
    const grid = style.getPropertyValue('--line').trim();
    const text = style.getPropertyValue('--muted').trim();
    const accent = style.getPropertyValue('--accent').trim();
    const start = 16;
    const end = width - 58;
    const top = 14;
    const bottom = height - 31;
    const points = series.filter((point) => Number.isFinite(Number(point.value)));
    const values = points.map((point) => Number(point.value));
    const low = Math.min(...values);
    const high = Math.max(...values);
    const margin = (high - low || Math.abs(high) || 1) * 0.1;
    const min = low - margin;
    const max = high + margin;
    ctx.font = '11px Tahoma, sans-serif';
    ctx.fillStyle = text;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
        const y = top + (bottom - top) * i / 4;
        ctx.strokeStyle = grid;
        ctx.beginPath(); ctx.moveTo(start, y); ctx.lineTo(end, y); ctx.stroke();
        if (values.length) {
            ctx.textAlign = 'left';
            ctx.fillText(new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 2, notation: 'compact' }).format(max - (max - min) * i / 4), end + 5, y + 4);
        }
    }
    if (!points.length) {
        ctx.textAlign = 'center';
        ctx.font = '12px Tahoma, sans-serif';
        ctx.fillText(emptyLabel, width / 2, height / 2);
        return;
    }
    const coords = values.map((value, i) => [
        start + (end - start) * (values.length === 1 ? 0.5 : i / (values.length - 1)),
        bottom - (bottom - top) * (value - min) / (max - min),
    ]);
    if (coords.length > 1) {
        const shade = ctx.createLinearGradient(0, top, 0, bottom);
        shade.addColorStop(0, style.getPropertyValue('--chart-fill').trim());
        shade.addColorStop(1, 'transparent');
        ctx.beginPath();
        ctx.moveTo(coords[0][0], bottom);
        for (const [x, y] of coords) ctx.lineTo(x, y);
        ctx.lineTo(coords.at(-1)[0], bottom);
        ctx.closePath();
        ctx.fillStyle = shade; ctx.fill();
    }
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    coords.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.stroke();
    if (coords.length === 1) {
        ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(coords[0][0], coords[0][1], 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = text;
    ctx.textAlign = 'left'; ctx.fillText(solar(points[0].day), start, height - 7);
    if (points.length > 1) { ctx.textAlign = 'right'; ctx.fillText(solar(points.at(-1).day), end, height - 7); }
}
