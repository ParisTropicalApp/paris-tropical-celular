// Armazenamento no celular (IndexedDB): sobrevive ao fechar o app e ao desligar o celular.
//   config    -> { chave: valor }   (gist, token, chave da cifra exportada, id do celular, instantâneo)
//   fila      -> itens criados no celular ainda não confirmados pelo computador (estado 'espera' ou 'enviado')
//   historico -> últimos itens já recebidos pelo computador (só para mostrar; no máximo 50)
const NOME = 'paris-tropical-celular';
const MAX_HISTORICO = 50;
let conexao = null;

function abrir() {
  if (conexao) return conexao;
  conexao = new Promise((resolve, reject) => {
    const r = indexedDB.open(NOME, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore('config');
      db.createObjectStore('fila', { keyPath: 'uuid' });
      db.createObjectStore('historico', { keyPath: 'uuid' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return conexao;
}

async function tx(lojas, modo, fn) {
  const db = await abrir();
  return new Promise((resolve, reject) => {
    const t = db.transaction(lojas, modo);
    let resultado;
    Promise.resolve(fn(t)).then((v) => { resultado = v; });
    t.oncomplete = () => resolve(resultado);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Gravação cancelada.'));
  });
}
const pedido = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

export const lerConfig = (chave) => tx(['config'], 'readonly', (t) => pedido(t.objectStore('config').get(chave)));
export const gravarConfig = (chave, valor) => tx(['config'], 'readwrite', (t) => { t.objectStore('config').put(valor, chave); });
export const apagarConfig = () => tx(['config'], 'readwrite', (t) => { t.objectStore('config').clear(); });

export const listarFila = () => tx(['fila'], 'readonly', (t) => pedido(t.objectStore('fila').getAll()));
export const gravarNaFila = (item) => tx(['fila'], 'readwrite', (t) => { t.objectStore('fila').put(item); });
export const listarHistorico = () => tx(['historico'], 'readonly', (t) => pedido(t.objectStore('historico').getAll()));

/** Para o histórico só o necessário para mostrar: sem foto e, dos clientes, sem CPF/endereço (já estão no computador). */
function resumirParaHistorico(item) {
  const d = item.dados;
  if (item.tipo === 'cliente') return { tipo: d.tipo, nome: d.nome, telefone: d.telefone };
  return { ...d, foto: d.foto ? '[foto]' : null };
}

/** O computador confirmou: sai da fila e entra no histórico. */
export const confirmarRecebido = (item) => tx(['fila', 'historico'], 'readwrite', async (t) => {
  t.objectStore('fila').delete(item.uuid);
  const h = t.objectStore('historico');
  h.put({ ...item, estado: 'recebido', recebido_em: new Date().toISOString(), dados: resumirParaHistorico(item) });
  const todos = await pedido(h.getAll());
  todos.sort((a, b) => (a.recebido_em < b.recebido_em ? 1 : -1)).slice(MAX_HISTORICO).forEach((x) => h.delete(x.uuid));
});
