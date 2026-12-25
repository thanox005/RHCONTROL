// Service worker do RHCONTROL v1.017: guarda o app no aparelho para abrir sem internet.
// As chamadas ao servidor (Apps Script) não passam pelo cache: os registros sem sinal
// ficam na fila do próprio app e são enviados quando a internet volta.
const CACHE = "rhcontrol-v1.017";
const ARQUIVOS = ["./", "./index.html", "./jsQR.js", "./manifest.json", "./icon-192.png", "./icon-512.png"]; // [v1.007] jsQR local
const EXTERNOS = [
  "https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js" // só o RH usa (gerar QR)
];

self.addEventListener("install", e => {
  // [v1.015] sem o index.html novo a instalação é cancelada e a versão anterior continua inteira no aparelho.
  // Antes, um sinal ruim na hora da atualização deixava o app sem nada guardado para abrir sem internet.
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    const baixar = async u => { // [v1.012] busca a versão nova, sem cache do navegador
      const r = await fetch(new Request(u, { cache: "reload" }));
      if (!r.ok) throw new Error("não baixou " + u);
      await c.put(u, r);
    };
    await baixar("./index.html");
    await Promise.all([...ARQUIVOS.filter(u => u !== "./index.html"), ...EXTERNOS].map(u => baixar(u).catch(async () => {
      const antigo = await caches.match(u, { ignoreVary: true }); // aproveita a cópia que o aparelho já tinha
      if (antigo && u !== "./") await c.put(u, antigo);
    })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    // [v1.016] só as cópias antigas do próprio RHCONTROL: os outros apps do mesmo endereço ficam como estão
    .then(ks => Promise.all(ks.filter(k => k.startsWith("rhcontrol-") && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// [v1.012] o app abre SEMPRE do que está guardado no aparelho (na hora, com ou sem internet).
// Com internet, a cópia guardada é atualizada por trás; a versão nova vale na próxima abertura
// (ou logo, quando o sw.js muda: o app recarrega sozinho uma vez).
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (EXTERNOS.includes(req.url)) {
    e.respondWith(caches.match(req, { ignoreVary: true }).then(r => r || fetch(req).then(resp => {
      const copia = resp.clone();
      caches.open(CACHE).then(c => c.put(req, copia));
      return resp;
    })));
    return;
  }
  if (url.origin !== self.location.origin) return;
  // [v1.014] a busca na rede começa já e o "esperar" é pedido na hora (alguns navegadores recusam pedir depois)
  const daRede = fetch(req).then(resp => {
    if (resp.ok && resp.type === "basic") {
      const copia = resp.clone();
      caches.open(CACHE).then(c => c.put(url.origin + url.pathname, copia)).catch(() => {}); // [v1.015] uma cópia só por arquivo, sem o "?..."
    }
    return resp;
  });
  e.waitUntil(daRede.then(() => {}, () => {}));
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const op = { ignoreSearch: true, ignoreVary: true };
    const guardado = await cache.match(req, op)
      || (req.mode === "navigate" ? (await cache.match("./index.html", op) || await cache.match("./", op)) : undefined);
    if (guardado) return guardado; // abre na hora com o que está no aparelho
    try { return await daRede; } catch (err) { return Response.error(); }
  })());
});

/* [v1.010] ENVIO EM SEGUNDO PLANO (Android/Chrome)
   Quando a internet volta, o navegador acorda este arquivo e ele envia os pontos
   guardados no aparelho, mesmo com o app fechado. No iPhone isso não existe:
   lá o envio acontece quando o app é aberto. */
const LOTE_SW = 5;

function abrirBanco() {
  return new Promise((ok, erro) => {
    const req = indexedDB.open("rhcontrol", 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("fila")) db.createObjectStore("fila", { keyPath: "idLocal" });
      if (!db.objectStoreNames.contains("cfg")) db.createObjectStore("cfg");
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => erro(req.error);
  });
}

function op(db, loja, modo, fn) {
  return new Promise((ok, erro) => {
    const tx = db.transaction(loja, modo);
    const req = fn(tx.objectStore(loja));
    tx.oncomplete = () => ok(req ? req.result : undefined);
    tx.onerror = () => erro(tx.error);
    tx.onabort = () => erro(tx.error || new Error("abortado")); // [v1.015]
  });
}

async function enviarFila(esperas) {
  const db = await abrirBanco();
  const sessao = await op(db, "cfg", "readonly", st => st.get("sessao"));
  if (!sessao || !sessao.token || !sessao.api) return; // sem login guardado: envia ao abrir o app
  while (true) {
    const todos = await op(db, "fila", "readonly", st => st.getAll());
    const fila = todos.filter(it => it.colabId && sessao.colabId ? it.colabId === sessao.colabId : String(it.matricula) === String(sessao.matricula)) // [v1.015]
      .sort((a, b) => a.horaAparelho - b.horaAparelho);
    if (!fila.length) return;
    const lote = fila.slice(0, LOTE_SW);
    // [v1.011] a internet costuma demorar alguns segundos para funcionar depois que o sinal volta:
    // tenta várias vezes antes de devolver o erro (aí o Chrome agenda nova tentativa)
    const j = await postarComRetentativas(sessao.api, { acao: "pontoLote", token: sessao.token, itens: lote }, esperas);
    if (!j.ok) {
      if (/expirada|acesso não permitido/i.test(j.erro)) return; // o app pede login quando for aberto
      throw new Error(j.erro); // [v1.015] falha do servidor: o Chrome agenda nova tentativa
    }
    let avancou = false;
    const recusados = [];
    for (const r of j.dados.resultados) {
      if (r.ok || r.definitivo) {
        await op(db, "fila", "readwrite", st => st.delete(r.idLocal));
        avancou = true;
        if (!r.ok) {
          const it = lote.find(x => x.idLocal === r.idLocal);
          recusados.push({ matricula: sessao.matricula, quando: it ? it.horaAparelho : Date.now(), erro: r.erro });
        }
      }
    }
    if (recusados.length) {
      const antes = (await op(db, "cfg", "readonly", st => st.get("recusados"))) || [];
      await op(db, "cfg", "readwrite", st => st.put(antes.concat(recusados).slice(-20), "recusados"));
    }
    if (!avancou) return;
  }
}

const ESPERAS_SYNC = [0, 3000, 7000, 15000, 30000, 45000];            // ~1min40s (o Chrome repete depois)
const ESPERAS_LONGAS = [0, 3000, 7000, 15000, 30000, 45000, 60000, 60000]; // ~3min40s, ao fechar o app

async function postarComRetentativas(url, corpo, esperas) {
  let ultimoErro = null;
  for (const ms of esperas) {
    if (ms) await new Promise(r => setTimeout(r, ms));
    const controle = new AbortController();
    const limite = setTimeout(() => controle.abort(), 90000); // [v1.015] sinal fraco não prende o envio para sempre
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ ...corpo, relogio: Date.now() }),
        signal: controle.signal
      });
      return await resp.json();
    } catch (e) { ultimoErro = e; } finally { clearTimeout(limite); }
  }
  throw ultimoErro || new Error("sem rede");
}

function enviarComTrava(esperas = ESPERAS_SYNC) {
  if (self.navigator && navigator.locks) return navigator.locks.request("rhcontrol-fila", () => enviarFila(esperas));
  return enviarFila(esperas);
}

self.addEventListener("sync", e => {
  if (e.tag === "rhcontrol-fila") e.waitUntil(enviarComTrava());
});

// [v1.011] reserva: verificação periódica do Chrome (app instalado)
self.addEventListener("periodicsync", e => {
  if (e.tag === "rhcontrol-fila-periodico") e.waitUntil(enviarComTrava().catch(() => {}));
});

// [v1.011] o app avisa ao ser minimizado ou fechado: o service worker tenta enviar enquanto pode
self.addEventListener("message", e => {
  if (e.data === "rhcontrol-enviar") e.waitUntil(enviarComTrava(ESPERAS_LONGAS).catch(() => {}));
});
