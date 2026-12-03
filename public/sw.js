const shell = 'iran-invest-shell-__SHELL_HASH__';
const files = ["__SHELL_FILES__"].map((file) => '/' + file);

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(shell).then((cache) => cache.addAll(files)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
    event.waitUntil(caches.keys().then((keys) => Promise.all(keys
        .filter((key) => key.startsWith('iran-invest-shell-') && key !== shell).map((key) => caches.delete(key))))
        .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    const url = new URL(req.url);
    if (req.method !== 'GET' || url.origin !== self.location.origin || req.headers.has('authorization')) return;
    if (req.mode === 'navigate') {
        event.respondWith(fetch(req).catch(() => caches.match('/index.html')));
    } else if (files.includes(url.pathname) && url.pathname !== '/config.json') {
        event.respondWith(caches.match(url.pathname).then((cached) => cached || fetch(req)));
    }
});

self.addEventListener('push', (event) => {
    event.waitUntil(self.registration.showNotification('ایران اینوست', {
        body: 'یک اعلان تازه در برنامه دارید.',
        icon: '/icons/mark-192.png',
        tag: 'iran-invest-inbox',
    }));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const target = new URL('/#inbox', self.location.origin).href;
    event.waitUntil((async () => {
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        const page = windows.find((client) => new URL(client.url).origin === self.location.origin);
        if (page) {
            const opened = await page.navigate(target);
            if (opened) return opened.focus();
        }
        return self.clients.openWindow(target);
    })());
});
