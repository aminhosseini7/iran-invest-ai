import { Decimal } from './decimal.js';
const persian = '۰۱۲۳۴۵۶۷۸۹';
const arabic = '٠١٢٣٤٥٦٧٨٩';
export const toEnglish = (text)=>text.replace(/[۰-۹٠-٩]/g, (c)=>String(Math.max(persian.indexOf(c), arabic.indexOf(c)))).replace(/٫/g, '.');
export const toPersian = (text)=>text.replace(/[0-9]/g, (c)=>persian[Number(c)]);
export function decimalInput(input, label, options = {}) {
    const clean = toEnglish(input.trim()).replace(/[٬,]/g, '');
    const places = options.places ?? 6;
    if (!/^-?\d+(\.\d+)?$/.test(clean) || clean.replace(/^-/, '').split('.')[0].length > 18) {
        throw new Error(`${label} باید عدد معتبر باشد.`);
    }
    const value = new Decimal(clean);
    if (!options.negative && value.lt(0) || !options.zero && value.isZero() || value.decimalPlaces() > places) {
        throw new Error(`${label} خارج از محدودهٔ مجاز است.`);
    }
    return value.toFixed();
}
export function formatted(value, places = 0) {
    const fixed = new Decimal(value).toDecimalPlaces(places).toFixed();
    const [whole, fraction] = fixed.split('.');
    return toPersian(whole.replace(/\B(?=(\d{3})+(?!\d))/g, '٬') + (fraction ? `٫${fraction}` : '')).replace(/^-/, '−');
}
export const money = (value)=>formatted(new Decimal(value).div(10), 1);
export const validDay = (value)=>/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const tehranDay = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
});
export function marketDay(date = new Date()) {
    const parts = Object.fromEntries(tehranDay.formatToParts(date).map(({ type, value })=>[
            type,
            value
        ]));
    return `${parts.year}-${parts.month}-${parts.day}`;
}
export function solar(value, time = false) {
    const date = new Date(validDay(value) ? `${value}T12:00:00Z` : value);
    if (!Number.isFinite(date.valueOf())) return '—';
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
        dateStyle: 'medium',
        ...time ? {
            timeStyle: 'short'
        } : {},
        timeZone: 'Asia/Tehran'
    }).format(date);
}
export function instrumentDateTime(text) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/i.test(text) || !validDay(text.slice(0, 10)) || !Number.isFinite(Date.parse(text))) {
        throw new Error('زمان را در قالب ISO 8601 با منطقهٔ زمانی وارد کنید.');
    }
    return new Date(text).toISOString();
}
export function localTehranTime(dateTime) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(dateTime)) throw new Error('تاریخ و ساعت را کامل وارد کنید.');
    const [day, time] = dateTime.split('T');
    if (!validDay(day)) throw new Error('تاریخ معتبر نیست.');
    const fullTime = time.length === 5 ? time + ':00' : time;
    const asUtc = Date.parse(day + 'T' + fullTime + 'Z');
    if (!Number.isFinite(asUtc)) throw new Error('ساعت معتبر نیست.');
    const options = {
        timeZone: 'Asia/Tehran',
        hourCycle: 'h23',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    };
    const formatter = new Intl.DateTimeFormat('en-GB', options);
    for (const offset of [
        210,
        270
    ]){
        const candidate = new Date(asUtc - offset * 60_000);
        if (marketDay(candidate) === day && formatter.format(candidate) === fullTime) return candidate.toISOString();
    }
    throw new Error('این ساعت در تقویم آن روز تهران معتبر نیست.');
}
export const currentTehranInput = (seconds = false)=>`${marketDay()}T${new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Tehran',
        hour: '2-digit',
        minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}),
        hourCycle: 'h23'
    }).format(new Date())}`;

const persianParts = new Intl.DateTimeFormat('en-CA-u-ca-persian', {
    timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
});

function jalaliParts(date) {
    return Object.fromEntries(persianParts.formatToParts(date).map(({ type, value }) => [type, value]));
}

export function jalaliInput(day = marketDay()) {
    const parts = jalaliParts(new Date(day + 'T12:00:00Z'));
    return toPersian(`${parts.year}/${parts.month}/${parts.day}`);
}

export function inputDay(text) {
    const input = toEnglish(text.trim());
    if (validDay(input) && Number(input.slice(0, 4)) >= 1900) return input;
    const match = input.match(/^(1\d{3})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (!match) throw new Error('تاریخ شمسی را مانند ۱۴۰۵/۰۹/۱۲ وارد کنید.');
    const year = Number(match[1]);
    const goal = year * 10000 + Number(match[2]) * 100 + Number(match[3]);
    const epoch = 86_400_000;
    let low = Math.floor(Date.UTC(year + 621, 0, 1, 12) / epoch);
    let high = Math.floor(Date.UTC(year + 623, 0, 1, 12) / epoch);
    while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const date = new Date(mid * epoch + epoch / 2);
        const parts = jalaliParts(date);
        const value = Number(parts.year) * 10000 + Number(parts.month) * 100 + Number(parts.day);
        if (value === goal) return date.toISOString().slice(0, 10);
        if (value < goal) low = mid + 1;
        else high = mid - 1;
    }
    throw new Error('این تاریخ در تقویم شمسی معتبر نیست.');
}
