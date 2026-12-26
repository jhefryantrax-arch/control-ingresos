const CACHE_NAME = 'control-ingresos-v4';
// Plan de recordatorios escrito por app.js; sobrevive a los cambios de versión
const REMINDERS_CACHE = 'control-ingresos-recordatorios';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.webmanifest',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== REMINDERS_CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigation requests: network first with cached fallback so updates arrive cleanly
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', clone));
          return response;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Static assets: cache first, update cache in background (stale-while-revalidate)
  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (event.data && event.data.type === 'CHECK_REMINDERS') {
    event.waitUntil(checkReminders());
  }
});

// --- Recordatorios (solo navegador / PWA; dentro del APK no hay service worker) ---
self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'recordatorios') event.waitUntil(checkReminders());
});

let reminderQueue = Promise.resolve();
function checkReminders() {
  // En cola, para que dos llamadas simultáneas no muestren el mismo aviso dos veces
  reminderQueue = reminderQueue.then(showDueReminders).catch(() => {});
  return reminderQueue;
}

async function showDueReminders() {
  if (!self.Notification || Notification.permission !== 'granted') return;
  const cache = await caches.open(REMINDERS_CACHE);
  const read = async (key) => {
    const res = await cache.match(key);
    return res ? res.json() : [];
  };
  const plan = await read('./reminders-plan');
  const shown = await read('./reminders-shown');
  const now = Date.now();
  const peruDay = (ms) => Math.floor((ms - 5 * 3600000) / 86400000); // Perú: UTC-5

  const due = plan.filter((r) =>
    r.at <= now && peruDay(r.at) === peruDay(now) && !shown.includes(r.id));
  for (const r of due) {
    await self.registration.showNotification(r.title, {
      body: r.body,
      tag: r.id,
      icon: './icons/icon-192.png'
    });
    shown.push(r.id);
  }
  if (due.length) await cache.put('./reminders-shown', new Response(JSON.stringify(shown.slice(-100))));
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((wins) =>
      wins.length ? wins[0].focus() : self.clients.openWindow('./'))
  );
});
