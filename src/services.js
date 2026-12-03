import { localCommand, newWorkspace } from './domain/workspace.js';

const messages = {
    NOT_A_MEMBER: 'این حساب در فهرست مجاز برنامه نیست.',
    INSUFFICIENT_CASH: 'نقد قابل استفاده کافی نیست. مطالبات تسویه‌نشده در این مبلغ حساب نمی‌شوند.',
    INSUFFICIENT_QUANTITY: 'مقدار فروش از موجودی دارایی بیشتر است.',
    INVALID_REFERENCE: 'ثبت مرجع معتبر نیست یا قبلاً ابطال شده است.',
    INVALID_SETTLEMENT: 'تسویه قابل ثبت نیست. تاریخ، وضعیت یا تسویهٔ قبلی را بررسی کنید.',
    INVALID_ENTRY: 'نوع یا تاریخ ثبت معتبر نیست.',
    INVALID_TRADE: 'مقدار، قیمت یا کارمزد با واحد دارایی سازگار نیست.',
    INVALID_CASH_MOVEMENT: 'مبلغ گردش نقدی را بررسی کنید.',
    INVALID_NEWS_TIME: 'زمان انتشار خبر معتبر نیست.',
    INVALID_IMPORT: 'فایل و مشخصات منبع داده را بررسی کنید.',
    INVALID_SIGNAL_FILL: 'زمان اجرا باید بعد از صدور سیگنال باشد.',
    INVALID_FUNDAMENTAL: 'تاریخ‌ها، نوع گزارش و ارقام ثبت‌شده را بررسی کنید.',
    INVALID_PUSH_ENDPOINT: 'سرویس اعلان این مرورگر پشتیبانی نمی‌شود.',
    PUSH_NOT_READY: 'یک بار همگام‌سازی ابری را در سلامت سیستم اجرا کنید.',
    PUSH_ENDPOINT_IN_USE: 'این اشتراک متعلق به حساب دیگر است. اعلان مرورگر را دوباره فعال کنید.',
    TOO_MANY_DEVICES: 'سقف پنج مرورگر فعال پر شده است.',
    INVALID_NUMBER: 'یک مقدار عددی معتبر نیست.',
    SIGNAL_UNAVAILABLE: 'مهلت ثبت تصمیم برای این پیشنهاد گذشته است.',
    invalid_credentials: 'ایمیل یا گذرواژهٔ حساب برنامه نادرست است.',
    STORE_UNAVAILABLE: 'مرورگر اجازهٔ ذخیره‌سازی محلی نمی‌دهد.',
    SERVER_SETUP: 'مهاجرت‌های پایگاه داده باید در پروژه اعمال شوند.',
};

export function readableError(error) {
    const code = error?.message ?? '';
    return messages[code] ?? (/[\u0600-\u06FF]/.test(code) ? code : 'درخواست انجام نشد. اتصال و داده‌های واردشده را بررسی کنید.');
}

let opening;
function openWorkspace() {
    if (!opening) opening = new Promise((resolve, reject) => {
        const request = indexedDB.open('iran-invest-workspace', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('state');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('STORE_UNAVAILABLE'));
        request.onblocked = () => reject(new Error('STORE_UNAVAILABLE'));
    });
    return opening;
}

export const localStore = {
    async execute(name, args = {}) {
        const db = await openWorkspace();
        const isRead = name === 'invest_snapshot' || name === 'invest_series';
        return new Promise((resolve, reject) => {
            const tx = db.transaction('state', isRead ? 'readonly' : 'readwrite');
            const store = tx.objectStore('state');
            const access = store.get('workspace');
            let result;
            let failure;
            access.onsuccess = () => {
                const state = access.result ?? newWorkspace();
                try {
                    result = localCommand(state, name, args);
                    if (!isRead) store.put(state, 'workspace');
                } catch (error) {
                    failure = error;
                    tx.abort();
                }
            };
            tx.onabort = () => reject(failure ?? new Error('STORE_UNAVAILABLE'));
            tx.onerror = () => reject(failure ?? new Error('STORE_UNAVAILABLE'));
            tx.oncomplete = () => resolve(result);
        });
    },
};

export async function loadConfig() {
    try {
        const response = await fetch('/config.json', { cache: 'no-store' });
        if (!response.ok) return null;
        const config = await response.json();
        if (!config.enabled || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(config.publishableKey)) return null;
        const url = new URL(config.supabaseUrl);
        if (url.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/.test(url.hostname) || url.username || url.password) return null;
        return { url: url.origin, key: config.publishableKey };
    } catch { return null; }
}

export class CloudStore {
    #config;
    #session = null;
    #refresh = null;

    constructor(config) { this.#config = config; }

    async #post(path, data, token) {
        const headers = { apikey: this.#config.key, 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        const response = await fetch(this.#config.url + path, { method: 'POST', headers, body: JSON.stringify(data) });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
            if (payload?.code === 'PGRST202') throw new Error('SERVER_SETUP');
            throw new Error(payload?.error_code || payload?.message || 'REQUEST_FAILED');
        }
        return payload;
    }

    async signIn(email, password) {
        this.#session = await this.#post('/auth/v1/token?grant_type=password', { email, password });
        return this.#session.user.email;
    }

    async #token() {
        if (!this.#session) throw new Error('ابتدا وارد حساب برنامه شوید.');
        if (this.#session.expires_at * 1000 > Date.now() + 30_000) return this.#session.access_token;
        const previous = this.#session;
        this.#refresh ??= this.#post('/auth/v1/token?grant_type=refresh_token', { refresh_token: previous.refresh_token })
            .then((session) => {
                if (this.#session !== previous) throw new Error('ابتدا وارد حساب برنامه شوید.');
                this.#session = session;
                return session.access_token;
            })
            .finally(() => { this.#refresh = null; });
        return this.#refresh;
    }

    async signOut() {
        const session = this.#session;
        this.#session = null;
        if (session) await this.#post('/auth/v1/logout', {}, session.access_token);
    }

    async execute(name, args = {}) {
        return this.#post('/rest/v1/rpc/' + name, args, await this.#token());
    }
}
