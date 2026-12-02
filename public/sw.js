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
