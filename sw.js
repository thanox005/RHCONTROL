// Service worker do RHCONTROL v1.005: guarda o app no aparelho para abrir sem internet.
// As chamadas ao servidor (Apps Script) não passam pelo cache: os registros sem sinal
// ficam na fila do próprio app e são enviados quando a internet volta.
const CACHE = "rhcontrol-v1.005";
const ARQUIVOS = ["./", "./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png"];
const EXTERNOS = [
  "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js",
  "https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"
];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(
    [...ARQUIVOS, ...EXTERNOS].map(u => c.add(u).catch(() => {})) // um arquivo que falhar não impede a instalação
  )).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (EXTERNOS.includes(req.url)) {
    // bibliotecas do QR: usa a cópia guardada
    e.respondWith(caches.match(req).then(r => r || fetch(req).then(resp => {
      const copia = resp.clone();
      caches.open(CACHE).then(c => c.put(req, copia));
      return resp;
    })));
    return;
  }
  if (url.origin !== self.location.origin) return;
  // arquivos do app: tenta a internet (pega atualizações) e cai no cache sem sinal
  e.respondWith(fetch(req).then(resp => {
    if (resp.ok) { const copia = resp.clone(); caches.open(CACHE).then(c => c.put(req, copia)); }
    return resp;
  }).catch(() => caches.match(req, { ignoreSearch: true })
    .then(r => r || (req.mode === "navigate" ? caches.match("./index.html") : undefined))
    .then(r => r || Response.error())));
});
