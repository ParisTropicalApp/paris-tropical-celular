// Transporte da sincronização pelo GitHub Gist. É o ÚNICO arquivo que conhece o GitHub:
// trocar de meio (ex.: HTTPS direto para o Raspberry Pi) = escrever outro arquivo com os mesmos métodos.
//   listar()                       -> { nome: conteudo } de todos os arquivos do Gist
//   gravar({ nome: texto|null })   -> grava (texto) ou apaga (null) vários arquivos numa só chamada
// Os conteúdos já chegam cifrados: aqui nada é lido nem decifrado.
// O MESMO arquivo é usado no celular (PWA): lá `navegador: true` manda só cabeçalhos aceitos pelo CORS do GitHub.
import { ErroNegocio } from '../core/erro.mjs';

export const RE_GIST_ID = /^[0-9a-f]{20,40}$/i;
export const RE_TOKEN = /^[A-Za-z0-9_]{20,255}$/;

export function criarTransporteGist({ token, gistId, fetchFn = globalThis.fetch.bind(globalThis), base = 'https://api.github.com', navegador = false }) {
  if (!RE_GIST_ID.test(gistId || '')) throw new ErroNegocio('ID do Gist inválido.', 400);
  if (!RE_TOKEN.test(token || '')) throw new ErroNegocio('Token do GitHub inválido.', 400);
  const cab = navegador
    ? { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` }
    : { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'paris-tropical-app' };

  async function chamar(metodo, url, corpo) {
    let r;
    try {
      r = await fetchFn(url, {
        method: metodo,
        headers: corpo ? { ...cab, 'Content-Type': 'application/json' } : cab,
        body: corpo ? JSON.stringify(corpo) : undefined,
        signal: AbortSignal.timeout ? AbortSignal.timeout(60_000) : undefined,
        ...(navegador ? { cache: 'no-store' } : {}), // a API do GitHub manda cache de 60 s: o celular precisa ver o estado atual
      });
    } catch (e) {
      throw new ErroNegocio(`Não foi possível falar com o GitHub (sem internet?): ${e.message}`, 502, { semRede: true });
    }
    if (r.status === 401) throw new ErroNegocio('O GitHub recusou o token (vencido ou apagado?). Gere outro e salve na configuração.', 502);
    if (r.status === 403) throw new ErroNegocio('O GitHub negou o acesso: confira se o token tem a permissão "gist" (ou se o limite de uso foi atingido; tente mais tarde).', 502);
    if (r.status === 404) throw new ErroNegocio('Gist não encontrado: confira o ID e se ele pertence à conta do token.', 502);
    if (!r.ok) throw new ErroNegocio(`O GitHub respondeu com erro ${r.status}. Tente de novo mais tarde.`, 502);
    return r;
  }

  return {
    async listar() {
      const j = await (await chamar('GET', `${base}/gists/${gistId}`)).json();
      const saida = {};
      for (const [nome, f] of Object.entries(j.files || {})) {
        // arquivos grandes (> ~1 MB) chegam truncados: o conteúdo completo vem do raw_url
        saida[nome] = f.truncated && f.raw_url ? await (await chamar('GET', f.raw_url)).text() : f.content;
      }
      return saida;
    },
    async gravar(arquivos) {
      const files = {};
      for (const [nome, texto] of Object.entries(arquivos)) files[nome] = texto === null ? null : { content: texto };
      if (Object.keys(files).length) await chamar('PATCH', `${base}/gists/${gistId}`, { files });
    },
  };
}
