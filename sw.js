// Service worker: guarda o "esqueleto" do app para abrir sem internet. Os dados (fila, instantâneo) ficam no IndexedDB;
// as chamadas ao GitHub nunca passam pelo cache. VERSAO é trocada pelo script preparar-celular a cada publicação,
// o que faz o celular baixar a versão nova.
const VERSAO = '0.9.15-202612191519';
const CACHE = `pt-celular-${VERSAO}`;
const ARQUIVOS = [
  './', 'index.html', 'estilo.css', 'app.js', 'banco.js', 'imagem.js', 'manifest.webmanifest',
  'icone-180.png', 'icone-192.png', 'icone-512.png', 'icone-maskable-512.png', 'logo-paris-tropical.png', 'abacaxis.svg',
  'core/erro.mjs', 'core/cifra.mjs', 'core/pacote.mjs', 'core/dinheiro.mjs', 'core/validate.mjs', 'core/clientes.mjs', 'core/documentos.mjs',
  'sync/gist.mjs',
];

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(caches.keys()
    .then((nomes) => Promise.all(nomes.filter((n) => n.startsWith('pt-celular-') && n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (ev) => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== 'GET' || url.origin !== self.location.origin) return; // GitHub e afins: direto na rede
  ev.respondWith(caches.match(ev.request, { ignoreSearch: true }).then((r) => r || fetch(ev.request)));
});
