// Cifra dos pacotes de sincronização (computador <-> celular). Usa só a WebCrypto (globalThis.crypto.subtle),
// que existe igual no Node (22+) e no navegador do celular: o MESMO arquivo serve aos dois lados.
// Senha -> chave: PBKDF2-SHA256 (sal de 16 bytes). Cifra: AES-256-GCM (IV de 12 bytes novo a cada mensagem).
// O GCM também autentica: um envelope alterado, ou criado sem a senha, é recusado.
import { ErroNegocio } from './erro.mjs';

export const ITERACOES_PADRAO = 600_000;
const ITER_MIN = 100_000;
const ITER_MAX = 10_000_000;
const KDF = 'PBKDF2-SHA256';
const ALG = 'AES-256-GCM';

const sutil = () => globalThis.crypto.subtle;
const aleatorio = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

export function paraBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function deBase64(texto) {
  const s = atob(String(texto));
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}

function conferirIteracoes(iter) {
  if (!Number.isInteger(iter) || iter < ITER_MIN || iter > ITER_MAX) throw new ErroNegocio('Parâmetro de cifra inválido (iterações).', 400);
}

/**
 * Deriva a chave a partir da senha. Lento de propósito (centenas de milissegundos): no celular, derivar uma vez por sessão.
 * Sem `sal`, cria um novo. Devolve { chave, sal (base64), iter }.
 * `exportavel`: permite guardar a chave derivada (exportarChave) para não pedir a senha a cada vez.
 */
export async function criarChave(senha, { sal = null, iter = ITERACOES_PADRAO, exportavel = false } = {}) {
  if (typeof senha !== 'string' || !senha) throw new ErroNegocio('Informe a senha da sincronização.', 400);
  conferirIteracoes(iter);
  const salBytes = sal ? deBase64(sal) : aleatorio(16);
  if (salBytes.length !== 16) throw new ErroNegocio('Parâmetro de cifra inválido (sal).', 400);
  const base = await sutil().importKey('raw', new TextEncoder().encode(senha), 'PBKDF2', false, ['deriveKey']);
  const chave = await sutil().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salBytes, iterations: iter },
    base, { name: 'AES-GCM', length: 256 }, exportavel, ['encrypt', 'decrypt'],
  );
  return { chave, sal: paraBase64(salBytes), iter };
}

/** Objeto simples (JSON) com a chave já derivada: quem o tem abre os envelopes SEM saber a senha. Guardar com cuidado. */
export async function exportarChave({ chave, sal, iter }) {
  const bruta = new Uint8Array(await sutil().exportKey('raw', chave));
  return { v: 1, kdf: KDF, alg: ALG, sal, iter, chave: paraBase64(bruta) };
}

/** Recria a chave a partir de exportarChave(). Dados inválidos -> ErroNegocio. */
export async function importarChave(obj) {
  const o = obj || {};
  if (o.v !== 1 || o.kdf !== KDF || o.alg !== ALG || typeof o.sal !== 'string' || typeof o.chave !== 'string') {
    throw new ErroNegocio('Chave guardada em formato desconhecido.', 400);
  }
  conferirIteracoes(o.iter);
  const bruta = deBase64(o.chave);
  if (bruta.length !== 32) throw new ErroNegocio('Chave guardada inválida.', 400);
  const chave = await sutil().importKey('raw', bruta, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
  return { chave, sal: o.sal, iter: o.iter };
}

// O cabeçalho entra como "dado adicional autenticado": mudar iter/sal/iv no envelope também faz a abertura falhar.
const cabecalho = (e) => new TextEncoder().encode(JSON.stringify([e.v, e.kdf, e.iter, e.sal, e.alg, e.iv]));

/** Cifra um objeto (vira JSON) com a chave de criarChave(). Devolve o envelope (objeto simples, pronto para JSON). */
export async function cifrar(objeto, { chave, sal, iter }) {
  const env = { v: 1, kdf: KDF, iter, sal, alg: ALG, iv: paraBase64(aleatorio(12)) };
  const claro = new TextEncoder().encode(JSON.stringify(objeto));
  const cifrado = await sutil().encrypt({ name: 'AES-GCM', iv: deBase64(env.iv), additionalData: cabecalho(env) }, chave, claro);
  return { ...env, dados: paraBase64(new Uint8Array(cifrado)) };
}

/**
 * Abre um envelope. `senhaOuChave`: a senha (string; a chave é derivada com o sal e as iterações do envelope)
 * ou o resultado de criarChave() (precisa ter o mesmo sal e iterações). Senha errada ou envelope alterado -> ErroNegocio.
 */
export async function decifrar(envelope, senhaOuChave) {
  const e = envelope || {};
  if (e.v !== 1 || e.kdf !== KDF || e.alg !== ALG || typeof e.sal !== 'string' || typeof e.iv !== 'string' || typeof e.dados !== 'string') {
    throw new ErroNegocio('Pacote de sincronização em formato desconhecido.', 400);
  }
  conferirIteracoes(e.iter);
  let ck = senhaOuChave;
  if (typeof senhaOuChave === 'string') ck = await criarChave(senhaOuChave, { sal: e.sal, iter: e.iter });
  else if (!ck || ck.sal !== e.sal || ck.iter !== e.iter) ck = null;
  const falha = () => new ErroNegocio('Não foi possível abrir o pacote: senha errada ou pacote alterado.', 400);
  if (!ck) throw falha();
  try {
    const iv = deBase64(e.iv);
    if (iv.length !== 12) throw falha();
    const claro = await sutil().decrypt({ name: 'AES-GCM', iv, additionalData: cabecalho(e) }, ck.chave, deBase64(e.dados));
    return JSON.parse(new TextDecoder().decode(claro));
  } catch {
    throw falha();
  }
}
