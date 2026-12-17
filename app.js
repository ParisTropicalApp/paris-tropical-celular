// Paris Tropical no celular (PWA). Etapa 3: configurar, despesas rápidas com foto do recibo, fila que funciona sem internet.
// O celular SÓ CRIA; corrigir e alterar é no computador. Tudo o que vai ao Gist sai cifrado (mesma cifra do computador).
// Uma despesa é gravada primeiro aqui (IndexedDB) e só sai da fila quando o computador a importa
// (o computador apaga o pacote do Gist: é a "confirmação de recebimento").
import { criarChave, exportarChave, importarChave, cifrar, decifrar } from './core/cifra.mjs';
import { montarPacote } from './core/pacote.mjs';
import { paraCentavos, formatarReais } from './core/dinheiro.mjs';
import { criarTransporteGist, RE_GIST_ID, RE_TOKEN } from './sync/gist.mjs';
import { reduzirFoto } from './imagem.js';
import * as banco from './banco.js';

const raiz = document.getElementById('raiz');
const FORMAS = { pix: 'Pix', dinheiro: 'Dinheiro', cartao: 'Cartão', transferencia: 'Transferência', outro: 'Outro' };
const UM_DIA = 24 * 3600 * 1000;

const est = { config: null, chave: null, inst: null, fila: [], historico: [], sincronizando: false, mensagem: null, ultimaTentativa: 0 };

// ---------- utilidades ----------
function h(tag, attrs = {}, ...filhos) {
  const el = document.createElement(tag);
  let valor;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') valor = v;
    else if (['checked', 'disabled', 'required', 'selected'].includes(k)) el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const anexar = (f) => {
    if (f === null || f === undefined || f === false) return;
    if (Array.isArray(f)) return f.forEach(anexar);
    el.append(f instanceof Node ? f : document.createTextNode(String(f)));
  };
  filhos.forEach(anexar);
  if (valor !== undefined) el.value = valor;
  return el;
}
const hojeLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const dataBR = (iso) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '');
const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');

/** Endereço da API: o GitHub de verdade. Só ao testar no próprio computador (localhost) aceita ?api=… (GitHub falso). */
function enderecoApi() {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const p = new URLSearchParams(location.search).get('api');
  return local && p ? p : 'https://api.github.com';
}
const gist = (cfg = est.config) => criarTransporteGist({ token: cfg.token, gistId: cfg.gist_id, base: cfg.api || 'https://api.github.com', navegador: true });

async function carregarTudo() {
  est.config = await banco.lerConfig('conexao') || null;
  est.inst = await banco.lerConfig('instantaneo') || null;
  est.fila = (await banco.listarFila()).sort((a, b) => (a.criado_em < b.criado_em ? 1 : -1));
  est.historico = (await banco.listarHistorico()).sort((a, b) => (a.recebido_em < b.recebido_em ? 1 : -1));
  est.chave = est.config ? await importarChave(est.config.chave) : null;
}

// ---------- conectar este celular ----------
async function conectar({ gist_id, token, senha }) {
  gist_id = gist_id.trim().toLowerCase(); token = token.trim();
  if (!RE_GIST_ID.test(gist_id)) throw new Error('ID do Gist inválido.');
  if (!RE_TOKEN.test(token)) throw new Error('Token inválido: cole o token inteiro.');
  const cfg = { gist_id, token, api: enderecoApi() };
  const arquivos = await gist(cfg).listar();
  if (!arquivos['instantaneo.json']) throw new Error('O Gist ainda está vazio: no computador, abra "📱 Celular" e sincronize uma vez.');
  const env = JSON.parse(arquivos['instantaneo.json']);
  const ck = await criarChave(senha, { sal: env.sal, iter: env.iter, exportavel: true });
  let inst;
  try { inst = await decifrar(env, ck); } catch { throw new Error('Senha de sincronização incorreta.'); }
  // o id do celular não muda ao reconectar (fica guardado à parte)
  let dispositivo = await banco.lerConfig('dispositivo');
  if (!dispositivo) { dispositivo = crypto.randomUUID(); await banco.gravarConfig('dispositivo', dispositivo); }
  await banco.gravarConfig('conexao', { ...cfg, chave: await exportarChave(ck), dispositivo, conectado_em: new Date().toISOString() });
  await banco.gravarConfig('instantaneo', inst);
  try { await navigator.storage?.persist?.(); } catch { /* sem suporte */ }
}

// ---------- sincronizar: confirma recebidos, atualiza o instantâneo, envia a fila ----------
async function sincronizar({ silencioso = false } = {}) {
  if (!est.config || est.sincronizando) return;
  est.sincronizando = true; est.ultimaTentativa = Date.now();
  if (!silencioso) { est.mensagem = { tipo: 'info', texto: 'Sincronizando…' }; desenhar(); }
  try {
    const g = gist();
    const arquivos = await g.listar();
    // 1) o que o computador já importou (o pacote sumiu do Gist) sai da fila
    for (const item of est.fila.filter((i) => i.estado === 'enviado' && !arquivos[`pacote-${i.pacote_id}.json`])) await banco.confirmarRecebido(item);
    // 2) instantâneo (produtos, clientes, categorias, contas…)
    if (arquivos['instantaneo.json']) {
      const env = JSON.parse(arquivos['instantaneo.json']);
      if (env.sal !== est.chave.sal || env.iter !== est.chave.iter) throw new Error('A senha de sincronização foi trocada no computador: toque em "Configuração" e conecte de novo (a fila fica guardada).');
      const inst = await decifrar(env, est.chave);
      if (!est.inst || inst.gerado_em >= est.inst.gerado_em) await banco.gravarConfig('instantaneo', inst);
    }
    // 3) envia o que está esperando: um pacote por item (a foto vai junto)
    for (const item of (await banco.listarFila()).filter((i) => i.estado === 'espera')) {
      const p = montarPacote({ dispositivo: est.config.dispositivo, itens: [{ tipo: item.tipo, uuid: item.uuid, criado_em: item.criado_em, dados: item.dados }] });
      await g.gravar({ [`pacote-${p.id}.json`]: JSON.stringify(await cifrar(p, est.chave)) });
      await banco.gravarNaFila({ ...item, estado: 'enviado', pacote_id: p.id, enviado_em: new Date().toISOString() });
    }
    await banco.gravarConfig('ultima_sync', new Date().toISOString());
    est.mensagem = silencioso ? null : { tipo: 'ok', texto: 'Sincronizado.' };
  } catch (e) {
    est.mensagem = { tipo: 'erro', texto: e.dados?.semRede || /fetch|network|internet/i.test(e.message) ? 'Sem internet: o que foi salvo fica guardado e vai quando a conexão voltar.' : e.message };
  } finally {
    est.sincronizando = false;
    await carregarTudo();
    desenhar();
  }
}

// ---------- telas ----------
let tela = 'inicio';
function ir(t) { tela = t; desenhar(); window.scrollTo(0, 0); }

function desenhar() {
  if (!est.config) return raiz.replaceChildren(telaConectar());
  if (tela === 'despesa') return raiz.replaceChildren(telaDespesa());
  if (tela === 'config') return raiz.replaceChildren(telaConfig());
  return raiz.replaceChildren(telaInicio());
}

const topo = (titulo, voltar) => h('header', { class: 'topo' },
  voltar ? h('button', { class: 'voltar', type: 'button', 'aria-label': 'Voltar', onClick: () => ir('inicio') }, '‹') : h('img', { src: 'icone-192.png', alt: '', class: 'logo' }),
  h('h1', {}, titulo));

function telaConectar() {
  const erro = h('p', { class: 'msg erro', role: 'alert' });
  const gistId = h('input', { autocomplete: 'off', autocapitalize: 'off', spellcheck: false, required: true });
  const token = h('input', { type: 'password', autocomplete: 'off', required: true });
  const senha = h('input', { type: 'password', autocomplete: 'off', required: true });
  const botao = h('button', { class: 'principal' }, 'Conectar');
  const form = h('form', { onSubmit: async (ev) => {
    ev.preventDefault();
    botao.disabled = true; erro.className = 'msg info'; erro.textContent = 'Conectando… (a primeira vez demora alguns segundos)';
    try { await conectar({ gist_id: gistId.value, token: token.value, senha: senha.value }); await carregarTudo(); ir('inicio'); sincronizar({ silencioso: true }); }
    catch (e) { erro.className = 'msg erro'; erro.textContent = e.message; botao.disabled = false; }
  } },
  h('p', {}, 'Use os mesmos dados da janela "📱 Celular" do computador. Eles ficam guardados só neste celular.'),
  h('label', {}, 'ID do Gist', gistId),
  h('label', {}, 'Token do GitHub', token),
  h('label', {}, 'Senha de sincronização', senha),
  botao, erro);
  return h('div', {}, topo('Conectar celular'), h('section', { class: 'cartao' }, form));
}

function contagens() {
  const espera = est.fila.filter((i) => i.estado === 'espera');
  const enviados = est.fila.filter((i) => i.estado === 'enviado');
  const velhos = est.fila.filter((i) => Date.now() - Date.parse(i.criado_em) > UM_DIA);
  return { espera, enviados, velhos };
}

function linhaItem(i) {
  const d = i.dados;
  const selo = i.estado === 'espera' ? h('span', { class: 'selo espera' }, 'Em espera')
    : i.estado === 'enviado' ? h('span', { class: 'selo enviado' }, 'Enviada')
      : h('span', { class: 'selo ok' }, 'Recebida ✓');
  return h('li', {},
    h('div', { class: 'linha1' }, h('strong', {}, d.descricao), h('span', { class: 'valor' }, formatarReais(d.total_cents))),
    h('div', { class: 'linha2' }, dataBR(d.data), d.fornecedor ? ` · ${d.fornecedor}` : '', d.foto ? ' · 📷' : '', d.pagamento ? '' : ' · a pagar', ' ', selo));
}

function telaInicio() {
  const { espera, enviados, velhos } = contagens();
  const msg = est.mensagem && h('p', { class: `msg ${est.mensagem.tipo}`, role: 'status' }, est.mensagem.texto);
  const recentes = [...est.fila, ...est.historico].slice(0, 20);
  return h('div', {},
    topo('Paris Tropical'),
    h('section', { class: 'cartao estado' },
      h('div', {}, espera.length ? `${espera.length} despesa(s) em espera de envio` : 'Nada em espera de envio'),
      enviados.length > 0 && h('div', {}, `${enviados.length} enviada(s), aguardando o computador`),
      velhos.length > 0 && h('div', { class: 'alerta' }, `⚠ ${velhos.length} item(ns) há mais de um dia sem chegar ao computador. Abra o app com internet e confira se o programa do computador está sincronizando.`),
      h('div', { class: 'suave' }, est.inst ? `Dados do computador de ${dataHora(est.inst.gerado_em)}` : 'Ainda sem dados do computador'),
      msg),
    h('button', { class: 'grande principal', type: 'button', onClick: () => ir('despesa') }, '+ Nova despesa'),
    h('button', { class: 'grande', type: 'button', disabled: est.sincronizando, onClick: () => sincronizar() }, est.sincronizando ? 'Sincronizando…' : '🔄 Sincronizar'),
    recentes.length > 0 && h('section', { class: 'cartao' }, h('h2', {}, 'Recentes'), h('ul', { class: 'lista' }, recentes.map(linhaItem))),
    h('footer', {}, h('button', { class: 'link', type: 'button', onClick: () => ir('config') }, 'Configuração')));
}

function telaDespesa() {
  const inst = est.inst || {};
  const cats = inst.categorias_despesa || [];
  const contas = inst.contas || [];
  const erro = h('p', { class: 'msg erro', role: 'alert' });
  const valor = h('input', { inputmode: 'decimal', placeholder: '0,00', autocomplete: 'off', required: true });
  const descricao = h('input', { maxlength: 200, required: true, placeholder: 'ex.: manteiga e açúcar' });
  const fornecedores = [...new Set([...est.fila, ...est.historico].map((i) => i.dados.fornecedor).filter(Boolean))];
  const fornecedor = h('input', { maxlength: 100, list: 'lista-forn', placeholder: 'opcional' });
  const data = h('input', { type: 'date', value: hojeLocal(), max: hojeLocal(), required: true });
  const categoria = h('select', { required: true }, h('option', { value: '' }, 'Escolha…'), cats.map((c) => h('option', { value: c.uuid }, c.nome)));
  const conta = h('select', {}, contas.map((c) => h('option', { value: c.uuid }, c.nome)));
  const forma = h('select', {}, Object.entries(FORMAS).map(([k, t]) => h('option', { value: k }, t)));
  const vencimento = h('input', { type: 'date', min: hojeLocal() });
  let paga = true;
  const blocoPaga = h('div', {}, h('label', {}, 'Conta', conta), h('label', {}, 'Forma', forma));
  const blocoAPagar = h('div', { class: 'oculto' }, h('label', {}, 'Vencimento (opcional)', vencimento));
  const escolha = (v) => { paga = v; bPaga.classList.toggle('ativo', v); bAPagar.classList.toggle('ativo', !v); blocoPaga.classList.toggle('oculto', !v); blocoAPagar.classList.toggle('oculto', v); };
  const bPaga = h('button', { type: 'button', class: 'opcao ativo', onClick: () => escolha(true) }, 'Já paga');
  const bAPagar = h('button', { type: 'button', class: 'opcao', onClick: () => escolha(false) }, 'A pagar');

  let foto = null;
  const miniatura = h('div', { class: 'foto' });
  const arquivo = h('input', { type: 'file', accept: 'image/*', class: 'oculto', onChange: async () => {
    const f = arquivo.files[0]; arquivo.value = '';
    if (!f) return;
    miniatura.replaceChildren(h('span', { class: 'suave' }, 'Reduzindo a foto…'));
    try { foto = await reduzirFoto(f); } catch (e) { foto = null; erro.textContent = e.message; }
    desenharFoto();
  } });
  function desenharFoto() {
    miniatura.replaceChildren(foto
      ? h('div', { class: 'com-foto' }, h('img', { src: foto, alt: 'Foto do recibo' }), h('button', { type: 'button', class: 'link', onClick: () => { foto = null; desenharFoto(); } }, 'Remover foto'))
      : h('button', { type: 'button', onClick: () => arquivo.click() }, '📷 Foto do recibo'));
  }
  desenharFoto();

  const salvarBtn = h('button', { class: 'grande principal' }, 'Salvar');
  const form = h('form', { onSubmit: async (ev) => {
    ev.preventDefault();
    erro.textContent = '';
    const total = paraCentavos(valor.value);
    const erros = [];
    if (!Number.isInteger(total) || total <= 0) erros.push('Informe o valor.');
    if (!descricao.value.trim()) erros.push('Descreva a despesa.');
    if (!categoria.value) erros.push('Escolha a categoria.');
    if (!data.value || data.value > hojeLocal()) erros.push('A data não pode ser futura.');
    if (paga && !conta.value) erros.push('Escolha a conta.');
    if (!paga && vencimento.value && vencimento.value < data.value) erros.push('O vencimento não pode ser antes da data da compra.');
    if (erros.length) { erro.textContent = erros.join(' '); return; }
    salvarBtn.disabled = true;
    const item = {
      tipo: 'despesa', uuid: crypto.randomUUID(), criado_em: new Date().toISOString(), estado: 'espera',
      dados: {
        data: data.value, fornecedor: fornecedor.value.trim() || null, descricao: descricao.value.trim(), categoria_uuid: categoria.value,
        total_cents: total, vencimento: !paga && vencimento.value ? vencimento.value : null, observacoes: null,
        pagamento: paga ? { conta_uuid: conta.value, forma: forma.value } : null, foto,
      },
    };
    try {
      await banco.gravarNaFila(item); // gravada no celular ANTES de qualquer envio
    } catch (e) { erro.textContent = `Não foi possível guardar no celular: ${e.message}`; salvarBtn.disabled = false; return; }
    await carregarTudo();
    est.mensagem = { tipo: 'ok', texto: 'Despesa guardada no celular.' };
    ir('inicio');
    sincronizar({ silencioso: true });
  } },
  !cats.length && h('p', { class: 'msg erro' }, 'Ainda não chegaram as categorias do computador: sincronize com internet.'),
  h('label', {}, 'Valor (R$)', valor),
  h('label', {}, 'Descrição', descricao),
  h('label', {}, 'Fornecedor', fornecedor, h('datalist', { id: 'lista-forn' }, fornecedores.map((f) => h('option', { value: f })))),
  h('label', {}, 'Data da compra', data),
  h('label', {}, 'Categoria', categoria),
  h('div', { class: 'opcoes' }, bPaga, bAPagar),
  blocoPaga, blocoAPagar,
  miniatura, arquivo,
  erro, salvarBtn);
  setTimeout(() => valor.focus(), 50);
  return h('div', {}, topo('Nova despesa', true), h('section', { class: 'cartao' }, form));
}

function telaConfig() {
  const { espera, enviados } = contagens();
  const pendentes = espera.length + enviados.length;
  return h('div', {}, topo('Configuração', true),
    h('section', { class: 'cartao' },
      h('p', {}, `Gist: …${est.config.gist_id.slice(-6)}`),
      h('p', {}, `Conectado em ${dataHora(est.config.conectado_em)}`),
      h('p', { class: 'suave' }, 'Se a senha de sincronização mudar no computador, conecte de novo: a fila deste celular fica guardada.'),
      h('button', { type: 'button', class: 'grande', onClick: async () => { await banco.gravarConfig('conexao', null); est.config = null; desenhar(); } }, 'Conectar de novo'),
      pendentes > 0 && h('p', { class: 'msg erro' }, `Atenção: ${pendentes} despesa(s) ainda não chegaram ao computador. Não apague os dados do app antes de sincronizar.`)));
}

// ---------- início ----------
window.addEventListener('online', () => sincronizar({ silencioso: true }));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - est.ultimaTentativa > 30_000) sincronizar({ silencioso: true });
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* sem cache offline */ });

carregarTudo().then(() => { desenhar(); sincronizar({ silencioso: true }); })
  .catch((e) => { raiz.replaceChildren(h('p', { class: 'msg erro' }, `Erro ao abrir os dados do celular: ${e.message}`)); });
