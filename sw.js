/* sw.js — Service Worker：讓 App 可安裝、離線可用 */
/* 快取版本：每次更新 App 檔案時請 +1，否則舊版會被 Service Worker 一直留著 */
const CACHE = 'bowling-tracker-v2';
const CORE = [
  './',
  './index.html',
  './engine.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.allSettled(CORE.map(u => c.add(u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  /* Firebase / Google 資源一律走網路，不快取 */
  if (url.hostname.endsWith('gstatic.com') ||
      url.hostname.includes('firebase') ||
      url.hostname === 'fonts.googleapis.com') {
    return;
  }

  /* 導覽請求：network-first，離線時回退到首頁 */
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).catch(() => caches.match('./index.html'))
    );
    return;
  }

  /* 其他同源靜態資源：cache-first */
  if (url.origin === self.location.origin) {
    e.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy));
        }
        return res;
      }).catch(() => hit))
    );
  }
});
