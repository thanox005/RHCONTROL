// Service worker do RHCONTROL. Nesta versão só habilita a instalação do app.
// O cache para uso offline entra na próxima etapa.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
