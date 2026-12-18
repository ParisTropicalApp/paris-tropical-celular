// Paris Tropical no celular (PWA). Etapas 3–4: despesas rápidas com foto do recibo, clientes novos e pedidos rápidos;
// fila que funciona sem internet. Clientes e pedidos usam AS MESMAS regras do computador (core/clientes.mjs, core/documentos.mjs).
// O celular SÓ CRIA; corrigir e alterar é no computador. Tudo o que vai ao Gist sai cifrado (mesma cifra do computador).
// Uma despesa é gravada primeiro aqui (IndexedDB) e só sai da fila quando o computador a importa
// (o computador apaga o pacote do Gist: é a "confirmação de recebimento").
import { criarChave, exportarChave, importarChave, cifrar, decifrar } from './core/cifra.mjs';
import { montarPacote } from './core/pacote.mjs';
import { paraCentavos, formatarReais } from './core/dinheiro.mjs';
import { prepararCliente, candidatosDuplicados } from './core/clientes.mjs';
import { calcularDocumento, prepararDocumento, paraMilli, formatarQuantidade, formatarNumero } from './core/documentos.mjs';
import { UFS, soDigitos, formatarTelefone } from './core/validate.mjs';
import { criarTransporteGist, RE_GIST_ID, RE_TOKEN } from './sync/gist.mjs';
import { reduzirFoto } from './imagem.js';
import * as banco from './banco.js';

const raiz = document.getElementById('raiz');
const FORMAS = { pix: 'Pix', dinheiro: 'Dinheiro', cartao: 'Cartão', transferencia: 'Transferência', outro: 'Outro' };
const UM_DIA = 24 * 3600 * 1000;

const est = { config: null, chave: null, inst: null, fila: [], historico: [], sincronizando: false, mensagem: null, ultimaTentativa: 0 };

// ---------- utilidades ----------
/** Pix → conta padrão do Pix (escolhida no computador, Caixa ⚙ Contas); Dinheiro → conta de dinheiro vivo.
 *  Só enquanto a pessoa não mudou a conta à mão. */
function ligarContaForma(conta, forma, contas, contaPixUuid) {
  let mudada = false;
  const propor = () => {
    const alvo = forma.value === 'pix' ? contaPixUuid : forma.value === 'dinheiro' ? (contas.find((c) => c.tipo === 'dinheiro') || {}).uuid : null;
    if (!mudada && alvo && contas.some((c) => c.uuid === alvo)) conta.value = alvo;
  };
  forma.addEventListener('change', propor);
  conta.addEventListener('change', () => { mudada = true; });
  propor();
}

/** Aviso curto embaixo da tela que some sozinho (confirmações). Erros que pedem ação continuam fixos na tela. */
let avisoTimer = null;
function avisar(texto, tipo = 'ok', ms = 4000) {
  let el = document.getElementById('aviso-rapido');
  if (!el) { el = document.createElement('div'); el.id = 'aviso-rapido'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); document.body.append(el); }
  el.className = `aviso-rapido ${tipo}`;
  el.textContent = texto;
  el.onclick = () => el.classList.add('oculto');
  clearTimeout(avisoTimer);
  avisoTimer = setTimeout(() => el.classList.add('oculto'), ms);
}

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
  est.ultimaSync = await banco.lerConfig('ultima_sync') || null;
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
  if (!silencioso) { est.mensagem = null; desenhar(); } // o botão já mostra "Sincronizando…"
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
    est.mensagem = null;
    if (!silencioso) avisar('Sincronizado ✓');
  } catch (e) {
    const semRede = e.dados?.semRede || /fetch|network|internet/i.test(e.message);
    // sem internet não é erro: o que foi salvo fica na fila (o contador "em espera" mostra) e vai quando a rede voltar
    if (semRede) { est.mensagem = null; avisar('Sem internet: fica guardado no celular e vai quando a conexão voltar.', 'info', 6000); }
    else est.mensagem = { tipo: 'erro', texto: e.message }; // erro que pede ação: fica na tela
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
  if (tela === 'cliente') return raiz.replaceChildren(telaCliente());
  if (tela === 'pedido') return raiz.replaceChildren(telaPedido());
  if (tela === 'historico') return raiz.replaceChildren(telaHistorico());
  if (tela === 'config') return raiz.replaceChildren(telaConfig());
  return raiz.replaceChildren(telaConsultar()); // a tela inicial é a consulta (Entregas, Agenda, Produtos, Clientes)
}

// banner como no computador: fundo creme com abacaxis. Tela inicial: logo à esquerda e "+" à direita (menu Novo pedido/despesa/cliente);
// outras telas: "‹" + título.
let menuAberto = false;
const topo = (titulo, voltar) => {
  if (voltar) return h('header', { class: 'topo' }, h('button', { class: 'voltar', type: 'button', 'aria-label': 'Voltar', onClick: () => ir('inicio') }, '‹'), h('h1', {}, titulo));
  const novo = (t, classe, destino) => h('button', { type: 'button', class: `principal ${classe}`, onClick: () => { menuAberto = false; ir(destino); } }, t);
  return h('header', { class: 'topo' },
    h('img', { src: 'logo-paris-tropical.png', alt: 'Paris Tropical', class: 'logo' }),
    h('span', { class: 'espaco' }),
    !!est.config && h('button', { type: 'button', class: `mais${menuAberto ? ' aberto' : ''}`, 'aria-label': 'Novo…', 'aria-expanded': menuAberto, onClick: () => { menuAberto = !menuAberto; desenhar(); } }, menuAberto ? '×' : '+'),
    menuAberto && h('button', { type: 'button', class: 'fundo-menu', 'aria-label': 'Fechar menu', onClick: () => { menuAberto = false; desenhar(); } }),
    menuAberto && h('nav', { class: 'menu-novo', 'aria-label': 'Novo' },
      novo('+ Novo pedido', 'vendas', 'pedido'), novo('+ Nova despesa', 'financas', 'despesa'), novo('+ Novo cliente', 'cadastro', 'cliente')));
};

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
    : i.estado === 'enviado' ? h('span', { class: 'selo enviado' }, 'Enviado')
      : h('span', { class: 'selo ok' }, 'Recebido ✓');
  if (i.tipo === 'cliente') {
    return h('li', {}, h('div', { class: 'linha1' }, h('strong', {}, `👤 ${d.nome}`)), h('div', { class: 'linha2' }, d.telefone ? formatarTelefone(d.telefone) : 'sem telefone', ' ', selo));
  }
  if (i.tipo === 'marcacao') {
    const p = (est.inst?.proximas_entregas || []).find((x) => x.uuid === d.pedido_uuid) || (est.inst?.pedidos_a_receber || []).find((x) => x.uuid === d.pedido_uuid);
    return h('li', {},
      h('div', { class: 'linha1' }, h('strong', {}, `${d.acao === 'entregue' ? '✓ Entregue' : `💰 Pagamento ${formatarReais(d.valor_cents)}`} · ${p ? p.numero : 'pedido'}`)),
      h('div', { class: 'linha2' }, i.estado !== 'recebido' ? selo : marcacaoPendente(i) ? 'No computador, a conferir' : 'Tratado no computador ✓'));
  }
  if (i.tipo === 'pedido') {
    const oficial = (est.inst?.pedidos_a_receber || []).find((p) => p.uuid === i.uuid);
    return h('li', {},
      h('div', { class: 'linha1' }, h('strong', {}, `🧾 ${oficial ? oficial.numero : d.codigo} · ${d.cliente_rotulo || 'Venda direta'}`), h('span', { class: 'valor' }, formatarReais(d.total_estimado_cents))),
      h('div', { class: 'linha2' }, d.data_entrega ? `entrega ${dataBR(d.data_entrega)}${d.hora_entrega ? ` ${d.hora_entrega}` : ''}` : 'sem data de entrega', ' ', selo));
  }
  return h('li', {},
    h('div', { class: 'linha1' }, h('strong', {}, d.descricao), h('span', { class: 'valor' }, formatarReais(d.total_cents))),
    h('div', { class: 'linha2' }, dataBR(d.data), d.fornecedor ? ` · ${d.fornecedor}` : '', d.foto ? ' · 📷' : '', d.pagamento ? '' : ' · a pagar', ' ', selo));
}

/** Grava na fila do celular (ANTES de qualquer envio), volta ao início e tenta enviar. */
async function guardar(tipo, dados, mensagem, erroEl, botao) {
  const item = { tipo, uuid: crypto.randomUUID(), criado_em: new Date().toISOString(), estado: 'espera', dados };
  try { await banco.gravarNaFila(item); } catch (e) { erroEl.textContent = `Não foi possível guardar no celular: ${e.message}`; botao.disabled = false; return; }
  await carregarTudo();
  avisar(mensagem);
  ir('inicio');
  sincronizar({ silencioso: true });
}

/** Pé da tela inicial: avisos da fila, Sincronizar (com a hora da última sincronização), Histórico e Configuração. */
function rodapeInicio() {
  const { espera, velhos } = contagens();
  return h('div', { class: 'rodape-inicio' },
    velhos.length > 0 && h('div', { class: 'alerta' }, `⚠ ${velhos.length} item(ns) há mais de um dia sem chegar ao computador. Abra o app com internet e confira se o programa do computador está sincronizando.`),
    // contador = o que ainda não saiu do celular (fica guardado aqui até haver internet)
    h('button', { class: 'grande sincronizar', type: 'button', disabled: est.sincronizando, onClick: () => sincronizar() },
      est.sincronizando ? 'Sincronizando…' : '🔄 Sincronizar',
      !est.sincronizando && espera.length > 0 && h('span', { class: 'contador', 'aria-label': `${espera.length} em espera de envio` }, String(espera.length))),
    h('p', { class: 'suave ultima' }, est.ultimaSync ? `Última sincronização: ${dataHora(est.ultimaSync)}` : 'Ainda não sincronizado'),
    h('footer', {}, h('button', { class: 'link', type: 'button', onClick: () => ir('historico') }, 'Histórico'), ' · ', h('button', { class: 'link', type: 'button', onClick: () => ir('config') }, 'Configuração')));
}

const DIAS_HISTORICO = 7;
/** O que foi feito neste celular nos últimos 7 dias (em espera, enviado, recebido pelo computador). */
function telaHistorico() {
  const limite = Date.now() - DIAS_HISTORICO * UM_DIA;
  const itens = [...est.fila, ...est.historico].filter((i) => Date.parse(i.criado_em) >= limite)
    .sort((a, b) => (a.criado_em < b.criado_em ? 1 : -1));
  return h('div', {}, topo('Histórico', true),
    h('p', { class: 'suave' }, `O que foi registrado neste celular nos últimos ${DIAS_HISTORICO} dias.`),
    h('section', { class: 'cartao' }, itens.length ? h('ul', { class: 'lista' }, itens.map(linhaItem)) : h('p', { class: 'suave' }, 'Nada nos últimos dias.')));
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
  ligarContaForma(conta, forma, contas, inst.conta_pix_uuid);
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
    avisar('Despesa guardada no celular.');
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

// ---------- novo cliente (todos os campos do computador; obrigatórios só tipo e nome) ----------
/** Clientes conhecidos no celular: os do computador (instantâneo) + os criados aqui e ainda não confirmados. */
function clientesConhecidos() {
  const doComputador = (est.inst?.clientes || []).map((c) => ({ id: c.uuid, uuid: c.uuid, tipo: c.tipo, nome: c.nome, telefone: c.telefone, novo: false }));
  const vistos = new Set(doComputador.map((c) => c.uuid));
  const daqui = est.fila.filter((i) => i.tipo === 'cliente' && !vistos.has(i.uuid))
    .map((i) => ({ id: i.uuid, uuid: i.uuid, tipo: i.dados.tipo, nome: i.dados.nome, telefone: i.dados.telefone, documento: i.dados.documento, data_nascimento: i.dados.data_nascimento, novo: true }));
  return [...doComputador, ...daqui].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

function telaCliente() {
  const erro = h('p', { class: 'msg erro', role: 'alert' });
  const aviso = h('div');
  const tipo = h('select', {}, h('option', { value: 'PF' }, 'Pessoa física'), h('option', { value: 'PJ' }, 'Pessoa jurídica'));
  const nome = h('input', { maxlength: 150, required: true, autocomplete: 'off' });
  const documento = h('input', { inputmode: 'numeric', autocomplete: 'off', placeholder: 'opcional' });
  const rotuloDoc = h('span', {}, 'CPF');
  const nascimento = h('input', { type: 'date', max: hojeLocal() });
  const blocoNasc = h('label', {}, 'Data de nascimento (opcional)', nascimento);
  const telefone = h('input', { type: 'tel', inputmode: 'tel', autocomplete: 'off', placeholder: '(34) 99999-0000' });
  const email = h('input', { type: 'email', inputmode: 'email', autocomplete: 'off', autocapitalize: 'off', placeholder: 'opcional' });
  const end = Object.fromEntries(['cep', 'logradouro', 'numero', 'complemento', 'bairro', 'cidade'].map((k) => [k, h('input', { autocomplete: 'off' })]));
  end.cep.setAttribute('inputmode', 'numeric');
  const uf = h('select', {}, h('option', { value: '' }, '—'), UFS.map((u) => h('option', { value: u, selected: u === 'MG' }, u)));
  const obs = h('textarea', { rows: 3, maxlength: 2000, placeholder: 'opcional' });
  const ajustarTipo = () => { const pf = tipo.value === 'PF'; rotuloDoc.textContent = pf ? 'CPF (opcional)' : 'CNPJ (opcional)'; blocoNasc.classList.toggle('oculto', !pf); };
  tipo.addEventListener('change', ajustarTipo);
  ajustarTipo();

  let confirmarDuplicado = false;
  const salvar = h('button', { class: 'grande principal' }, 'Salvar');
  const form = h('form', { onSubmit: async (ev) => {
    ev.preventDefault();
    erro.textContent = '';
    const { dados, erros } = prepararCliente({
      tipo: tipo.value, nome: nome.value, documento: documento.value, data_nascimento: nascimento.value || null,
      telefone: telefone.value, email: email.value, observacoes: obs.value,
      endereco: { ...Object.fromEntries(Object.entries(end).map(([k, el]) => [k, el.value])), uf: uf.value && (end.cidade.value || end.logradouro.value) ? uf.value : '' },
    });
    if (erros.length) { erro.textContent = erros.join(' '); confirmarDuplicado = false; salvar.textContent = 'Salvar'; return; }
    if (!confirmarDuplicado) {
      const lista = clientesConhecidos();
      const parecidos = candidatosDuplicados(dados, lista).map((c) => c.registro);
      const tel = dados.telefone && soDigitos(dados.telefone);
      for (const c of lista) if (tel && soDigitos(c.telefone || '') === tel && !parecidos.includes(c)) parecidos.push(c);
      if (parecidos.length) {
        aviso.replaceChildren(h('div', { class: 'alerta' }, 'Já existe: ', parecidos.map((c) => `${c.nome}${c.telefone ? ` (${formatarTelefone(c.telefone)})` : ''}`).join('; '), '. É a mesma pessoa? Se não for, toque de novo em "Salvar mesmo assim".'));
        confirmarDuplicado = true; salvar.textContent = 'Salvar mesmo assim';
        aviso.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
    salvar.disabled = true;
    await guardar('cliente', dados, 'Cliente guardado no celular.', erro, salvar);
  } },
  h('label', {}, 'Tipo', tipo),
  h('label', {}, 'Nome', nome),
  h('label', {}, rotuloDoc, documento),
  blocoNasc,
  h('label', {}, 'Telefone / WhatsApp', telefone),
  h('label', {}, 'E-mail', email),
  h('details', {}, h('summary', {}, 'Endereço (opcional)'),
    h('label', {}, 'CEP', end.cep), h('label', {}, 'Rua / avenida', end.logradouro), h('label', {}, 'Número', end.numero),
    h('label', {}, 'Complemento', end.complemento), h('label', {}, 'Bairro', end.bairro), h('label', {}, 'Cidade', end.cidade), h('label', {}, 'UF', uf)),
  h('label', {}, 'Observações', obs),
  aviso, erro, salvar);
  setTimeout(() => nome.focus(), 50);
  return h('div', {}, topo('Novo cliente', true), h('section', { class: 'cartao' }, form));
}

// ---------- novo pedido (cálculos com as mesmas regras do computador; o preço final é o do computador) ----------
function codigoProvisorio() {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O e 1/I, que se confundem
  return `CEL-${[...crypto.getRandomValues(new Uint8Array(4))].map((b) => letras[b % letras.length]).join('')}`;
}
/** "10" ou "10,5" (%) -> pontos-base (1000 / 1050); valor em R$ -> centavos. */
function lerValor(tipo, texto) {
  if (!tipo || !String(texto).trim()) return 0;
  if (tipo === 'valor') return paraCentavos(texto);
  const n = Number(String(texto).replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

function telaPedido() {
  const inst = est.inst || {};
  const produtos = (inst.produtos || []).slice().sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const erro = h('p', { class: 'msg erro', role: 'alert' });
  const clientes = clientesConhecidos();
  const cliente = h('select', {},
    h('option', { value: '' }, '— Venda direta (sem cadastro) —'),
    clientes.map((c) => h('option', { value: c.uuid }, `${c.nome}${c.novo ? ' (novo)' : ''}`)));
  const nomeLivre = h('input', { maxlength: 150, placeholder: 'opcional', autocomplete: 'off' });
  const blocoNomeLivre = h('label', {}, 'Nome de quem comprou', nomeLivre);
  cliente.addEventListener('change', () => blocoNomeLivre.classList.toggle('oculto', !!cliente.value));

  // itens
  const linhas = [];
  const listaItens = h('div', { class: 'itens' });
  function novaLinha() {
    const prod = h('select', {}, h('option', { value: '' }, 'Produto…'),
      produtos.map((p) => h('option', { value: p.uuid, disabled: p.preco_cents == null }, `${p.nome} — ${p.preco_cents == null ? 'sem preço' : `${formatarReais(p.preco_cents)}/${p.unidade}`}`)));
    const qtd = h('input', { inputmode: 'decimal', value: '1', 'aria-label': 'Quantidade', class: 'qtd' });
    const linha = { prod, qtd };
    const el = h('div', { class: 'item' }, prod, h('div', { class: 'item-linha2' }, h('span', { class: 'suave' }, 'Qtd.'), qtd,
      h('button', { type: 'button', class: 'link', onClick: () => { linhas.splice(linhas.indexOf(linha), 1); el.remove(); recalcular(); } }, 'Remover')));
    prod.addEventListener('change', recalcular);
    qtd.addEventListener('input', recalcular);
    linhas.push(linha);
    listaItens.append(el);
    return linha;
  }
  const itensValidos = () => linhas.map((l) => {
    const p = produtos.find((x) => x.uuid === l.prod.value);
    const q = paraMilli(l.qtd.value);
    return p && Number.isInteger(q) && q > 0 ? { p, q } : null;
  });

  // entrega, desconto, sinal
  const dataEntrega = h('input', { type: 'date', min: hojeLocal() });
  const horaEntrega = h('input', { type: 'time' });
  let entrega = false;
  const local = h('input', { maxlength: 300, placeholder: 'endereço da entrega' });
  const taxa = h('input', { inputmode: 'decimal', placeholder: '0,00' });
  const blocoEntrega = h('div', { class: 'oculto' }, h('label', {}, 'Local de entrega', local), h('label', {}, 'Taxa de entrega (R$)', taxa));
  const escolha = (v) => { entrega = v; bRet.classList.toggle('ativo', !v); bEnt.classList.toggle('ativo', v); blocoEntrega.classList.toggle('oculto', !v); recalcular(); };
  const bRet = h('button', { type: 'button', class: 'opcao ativo', onClick: () => escolha(false) }, 'Retirada');
  const bEnt = h('button', { type: 'button', class: 'opcao', onClick: () => escolha(true) }, 'Entrega');
  const tipoSel = () => h('select', {}, h('option', { value: '' }, 'Nenhum'), h('option', { value: 'valor' }, 'R$'), h('option', { value: 'pct' }, '%'));
  const descTipo = tipoSel(); const descValor = h('input', { inputmode: 'decimal', placeholder: '0' });
  const sinalTipo = tipoSel(); const sinalValor = h('input', { inputmode: 'decimal', placeholder: '0' });
  for (const el of [taxa, descTipo, descValor, sinalTipo, sinalValor]) el.addEventListener('input', recalcular);
  const obs = h('textarea', { rows: 3, maxlength: 1800, placeholder: 'ex.: sinal de R$ 50 recebido por Pix (conta Inter); sabores; recados' });
  const resumo = h('div', { class: 'resumo' });

  function montarEntrada() {
    const ok = itensValidos().filter(Boolean);
    return {
      cliente_id: cliente.value ? 1 : null, venda_direta: !cliente.value, cliente_nome: cliente.value ? '' : nomeLivre.value,
      data_emissao: hojeLocal(), data_entrega: dataEntrega.value, hora_entrega: horaEntrega.value,
      entrega_tipo: entrega ? 'entrega' : 'retirada', local_entrega: entrega ? local.value : '',
      desconto_tipo: descTipo.value || null, desconto_valor: lerValor(descTipo.value, descValor.value),
      taxa_entrega_cents: entrega ? (paraCentavos(taxa.value) ?? 0) : 0,
      sinal_tipo: sinalTipo.value || null, sinal_valor: lerValor(sinalTipo.value, sinalValor.value),
      observacoes: obs.value,
      itens: ok.map(({ p, q }) => ({ produto_id: 1, descricao: p.nome, unidade: p.unidade, quantidade_milli: q, preco_unit_cents: p.preco_cents })),
    };
  }
  function recalcular() {
    const c = calcularDocumento(montarEntrada());
    resumo.replaceChildren(
      h('div', {}, `Subtotal ${formatarReais(c.subtotal)}`, c.desconto ? ` · desconto ${formatarReais(c.desconto)}` : '', c.taxa_entrega ? ` · entrega ${formatarReais(c.taxa_entrega)}` : ''),
      h('div', { class: 'total' }, `Total estimado ${formatarReais(c.total)}`),
      c.sinal ? h('div', {}, `Sinal pedido ${formatarReais(c.sinal)} · restante ${formatarReais(c.saldo)}`) : null,
      h('div', { class: 'suave' }, 'Preços do computador de ', dataHora(inst.gerado_em), '. O preço final é o do computador ao receber o pedido.'));
  }

  const salvar = h('button', { class: 'grande principal' }, 'Salvar pedido');
  const form = h('form', { onSubmit: async (ev) => {
    ev.preventDefault();
    erro.textContent = '';
    const erros = [];
    if (itensValidos().some((x) => !x)) erros.push('Confira os itens: escolha o produto e uma quantidade maior que zero (ou remova a linha).');
    const entrada = montarEntrada();
    const v = prepararDocumento(entrada, 'PED', { hoje: hojeLocal() });
    erros.push(...v.erros);
    if (entrada.data_entrega && entrada.data_entrega < hojeLocal()) erros.push('A data de entrega já passou.');
    if (erros.length) { erro.textContent = erros.join(' '); return; }
    salvar.disabled = true;
    const c = calcularDocumento(entrada);
    const escolhido = clientes.find((x) => x.uuid === cliente.value);
    await guardar('pedido', {
      codigo: codigoProvisorio(), cliente_uuid: cliente.value || null, venda_direta: !cliente.value, cliente_nome: v.dados.cliente_nome_livre,
      data_emissao: v.dados.data_emissao, data_entrega: v.dados.data_entrega, hora_entrega: v.dados.hora_entrega,
      entrega_tipo: v.dados.entrega_tipo, local_entrega: v.dados.local_entrega,
      desconto_tipo: v.dados.desconto_tipo, desconto_valor: v.dados.desconto_valor, taxa_entrega_cents: v.dados.taxa_entrega_cents,
      sinal_tipo: v.dados.sinal_tipo, sinal_valor: v.dados.sinal_valor, observacoes: v.dados.observacoes,
      itens: itensValidos().map(({ p, q }) => ({ produto_uuid: p.uuid, quantidade_milli: q })),
      // só para mostrar no celular (o computador ignora):
      cliente_rotulo: escolhido ? escolhido.nome : (v.dados.cliente_nome_livre || 'Venda direta'),
      total_estimado_cents: c.total, resumo_itens: itensValidos().map(({ p, q }) => `${formatarQuantidade(q)} ${p.unidade} ${p.nome}`).join('; '),
    }, 'Pedido guardado no celular.', erro, salvar);
  } },
  !produtos.length && h('p', { class: 'msg erro' }, 'Ainda não chegaram os produtos do computador: sincronize com internet.'),
  h('label', {}, 'Cliente', cliente),
  blocoNomeLivre,
  h('h2', {}, 'Itens'), listaItens,
  h('button', { type: 'button', onClick: () => { novaLinha().prod.focus(); } }, '+ Adicionar produto'),
  h('h2', {}, 'Entrega'),
  h('div', { class: 'opcoes' }, bRet, bEnt),
  h('div', { class: 'duas' }, h('label', {}, 'Data', dataEntrega), h('label', {}, 'Hora', horaEntrega)),
  blocoEntrega,
  h('details', {}, h('summary', {}, 'Desconto e sinal (opcional)'),
    h('div', { class: 'duas' }, h('label', {}, 'Desconto', descTipo), h('label', {}, 'Valor', descValor)),
    h('div', { class: 'duas' }, h('label', {}, 'Sinal a pedir', sinalTipo), h('label', {}, 'Valor', sinalValor)),
    h('p', { class: 'suave' }, 'Pagamento já recebido? Escreva nas observações: ele é registrado no Caixa ao conferir o pedido no computador.')),
  h('label', {}, 'Observações', obs),
  resumo, erro, salvar);
  novaLinha();
  recalcular();
  return h('div', {}, topo('Novo pedido', true), h('section', { class: 'cartao' }, form));
}

// ---------- consultar (só leitura) + marcar "Entregue" / "Recebi pagamento" (vira aviso no computador) ----------
const consulta = { aba: 'entregas', filtro: 'hoje', busca: '', mes: null, dia: null }; // mes 'AAAA-MM' e dia 'AAAA-MM-DD' da Agenda
const somarDias = (iso, n) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const linkWhats = (tel) => { const d = soDigitos(tel || ''); return d.length >= 10 ? `https://wa.me/${d.length <= 11 ? `55${d}` : d}` : null; };

/** Uma marcação já recebida pelo computador ainda está lá esperando "Aplicar"? (depois de aplicada/ignorada some da lista) */
const marcacaoPendente = (i) => i.estado !== 'recebido' || (est.inst?.marcacoes_pendentes || []).includes(i.uuid);
/** Marcações deste celular para um pedido que ainda não foram aplicadas nem ignoradas no computador. */
function marcacoesDe(uuidPedido) {
  return [...est.fila, ...est.historico].filter((i) => i.tipo === 'marcacao' && i.dados.pedido_uuid === uuidPedido && marcacaoPendente(i));
}

async function guardarMarcacao(dados, mensagem) {
  const item = { tipo: 'marcacao', uuid: crypto.randomUUID(), criado_em: new Date().toISOString(), estado: 'espera', dados };
  try { await banco.gravarNaFila(item); } catch (e) { alert(`Não foi possível guardar no celular: ${e.message}`); return; }
  await carregarTudo();
  avisar(mensagem);
  desenhar();
  sincronizar({ silencioso: true });
}

function cartaoEntrega(p) {
  const hoje = hojeLocal();
  const quando = !p.data_entrega ? 'Sem data de entrega'
    : p.data_entrega < hoje ? `⚠ Atrasado: ${dataBR(p.data_entrega)}`
      : p.data_entrega === hoje ? 'Hoje' : p.data_entrega === somarDias(hoje, 1) ? 'Amanhã' : dataBR(p.data_entrega);
  const marcas = marcacoesDe(p.uuid);
  const jaEntregue = marcas.some((m) => m.dados.acao === 'entregue');
  const pagosAqui = marcas.filter((m) => m.dados.acao === 'pagamento').reduce((s, m) => s + m.dados.valor_cents, 0);
  const falta = Math.max(0, p.saldo_cents - pagosAqui);
  const caixaPg = h('div');
  const contas = est.inst?.contas || [];

  function abrirPagamento() {
    const valor = h('input', { inputmode: 'decimal', value: falta ? formatarReais(falta).replace(/^R\$\s?/, '') : '' });
    const conta = h('select', {}, contas.map((c) => h('option', { value: c.uuid }, c.nome)));
    const forma = h('select', {}, Object.entries(FORMAS).map(([k, t]) => h('option', { value: k }, t)));
    ligarContaForma(conta, forma, contas, est.inst?.conta_pix_uuid);
    const erro = h('p', { class: 'msg erro' });
    const poeValor = (c) => { valor.value = formatarReais(c).replace(/^R\$\s?/, ''); };
    const rapidos = falta > 0 && h('div', { class: 'valores-rapidos' },
      h('button', { type: 'button', onClick: () => poeValor(falta) }, `Tudo o que falta · ${formatarReais(falta)}`),
      falta >= 200 && h('button', { type: 'button', onClick: () => poeValor(Math.round(falta / 2)) }, `Metade · ${formatarReais(Math.round(falta / 2))}`));
    caixaPg.replaceChildren(h('div', { class: 'pagamento' },
      rapidos,
      h('div', { class: 'duas' }, h('label', {}, 'Valor (R$)', valor), h('label', {}, 'Conta', conta)),
      h('label', {}, 'Forma', forma), erro,
      h('div', { class: 'duas' },
        h('button', { type: 'button', onClick: () => caixaPg.replaceChildren() }, 'Cancelar'),
        h('button', { type: 'button', class: 'principal', onClick: () => {
          const v = paraCentavos(valor.value);
          if (!Number.isInteger(v) || v <= 0) { erro.textContent = 'Informe o valor recebido.'; return; }
          guardarMarcacao({ pedido_uuid: p.uuid, acao: 'pagamento', quando: new Date().toISOString(), data: hojeLocal(), valor_cents: v, conta_uuid: conta.value, forma: forma.value, observacao: 'Informado pelo celular' },
            `Pagamento de ${formatarReais(v)} anotado: aparece no computador para aplicar.`);
        } }, 'Confirmar'))));
    valor.focus();
  }

  return h('li', { class: 'entrega' },
    h('div', { class: 'linha1' }, h('strong', {}, `${p.numero} · ${p.cliente_nome || 'Venda direta'}`), p.status === 'pronto' && h('span', { class: 'selo ok' }, 'Pronto')),
    h('div', { class: `quando${p.data_entrega && p.data_entrega < hoje ? ' atrasado' : ''}` }, quando, p.hora_entrega ? ` · ${p.hora_entrega}` : '', p.entrega_tipo === 'entrega' ? ' · 🚗 Entrega' : ' · 🏠 Retirada'),
    p.entrega_tipo === 'entrega' && p.local_entrega && h('div', { class: 'suave' }, p.local_entrega),
    h('div', { class: 'itens-ped' }, p.itens.map((i) => `${formatarQuantidade(i.quantidade_milli)} ${i.unidade} ${i.descricao}`).join(' · ')),
    h('div', { class: 'linha1' }, h('span', {}, `Total ${formatarReais(p.total_cents)}`),
      falta ? h('span', { class: 'falta' }, `Falta ${formatarReais(falta)}`) : h('span', { class: 'pago' }, 'Pago ✓')),
    marcas.map((m) => h('div', { class: 'selo enviado marca' }, m.dados.acao === 'entregue' ? '✓ Entregue' : `💰 ${formatarReais(m.dados.valor_cents)}`,
      m.estado === 'recebido' ? ' · no computador, a conferir' : ' · aguardando envio')),
    p.telefone && h('div', { class: 'contato' },
      h('a', { href: `tel:${soDigitos(p.telefone)}` }, `📞 ${formatarTelefone(p.telefone)}`),
      linkWhats(p.telefone) && h('a', { href: linkWhats(p.telefone), target: '_blank', rel: 'noopener' }, 'WhatsApp')),
    h('div', { class: 'duas acoes-ped' },
      h('button', { type: 'button', disabled: jaEntregue, onClick: () => {
        if (confirm(`Marcar ${p.numero} como entregue?`)) guardarMarcacao({ pedido_uuid: p.uuid, acao: 'entregue', quando: new Date().toISOString(), data: hojeLocal() }, `${p.numero} marcado como entregue: aparece no computador para aplicar.`);
      } }, jaEntregue ? 'Entregue ✓' : '✓ Entregue'),
      h('button', { type: 'button', disabled: !contas.length, onClick: abrirPagamento }, '💰 Recebi pagamento')),
    caixaPg);
}

// Agenda do celular: mês compacto (cada dia mostra quantos pedidos em andamento tem; mais pedidos = cor mais forte)
// e, embaixo, os pedidos do dia tocado, com os mesmos cartões de "Entregas". Só pedidos abertos/prontos (os que o computador manda).
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const DIAS_SEMANA = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
function agendaCelular(pedidos, hoje) {
  const mes = consulta.mes || hoje.slice(0, 7);
  const dia = consulta.dia || hoje;
  const porDia = new Map();
  for (const p of pedidos) if (p.data_entrega) porDia.set(p.data_entrega, [...(porDia.get(p.data_entrega) || []), p]);
  const [ano, m] = mes.split('-').map(Number);
  const primeiro = `${mes}-01`;
  const semana = (iso) => new Date(`${iso}T12:00:00`).getDay();
  const diasNoMes = new Date(ano, m, 0).getDate();
  const mudarMes = (n) => { const d = new Date(ano, m - 1 + n, 1); consulta.mes = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; desenhar(); };
  const celulas = [];
  for (let i = 0; i < semana(primeiro); i++) celulas.push(h('span', { class: 'ag-vazio' }));
  for (let d = 1; d <= diasNoMes; d++) {
    const iso = `${mes}-${String(d).padStart(2, '0')}`;
    const n = (porDia.get(iso) || []).length;
    const classes = ['ag-dia', n ? `ag-n${Math.min(n, 3)}` : '', iso === hoje ? 'ag-hoje' : '', iso === dia ? 'ag-escolhido' : '', n && iso < hoje ? 'ag-atrasado' : ''].filter(Boolean).join(' ');
    celulas.push(h('button', { type: 'button', class: classes, 'aria-label': `${d}: ${n} pedido${n === 1 ? '' : 's'}`, 'aria-pressed': iso === dia, onClick: () => { consulta.dia = iso; desenhar(); } },
      h('span', { class: 'ag-num' }, String(d)), n ? h('span', { class: 'ag-qtd' }, String(n)) : null));
  }
  const doMes = pedidos.filter((p) => p.data_entrega && p.data_entrega.startsWith(mes)).length;
  const semData = pedidos.filter((p) => !p.data_entrega).length;
  const doDia = (porDia.get(dia) || []).sort((a, b) => (a.hora_entrega || '99').localeCompare(b.hora_entrega || '99'));
  const nomeDia = new Date(`${dia}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  return [
    h('div', { class: 'ag-cabeca' },
      h('button', { type: 'button', 'aria-label': 'Mês anterior', onClick: () => mudarMes(-1) }, '‹'),
      h('strong', {}, `${MESES[m - 1]} ${ano}`),
      h('button', { type: 'button', 'aria-label': 'Próximo mês', onClick: () => mudarMes(1) }, '›')),
    h('div', { class: 'ag-grade' }, DIAS_SEMANA.map((t) => h('span', { class: 'ag-sem' }, t)), celulas),
    h('p', { class: 'suave ag-resumo' }, `${doMes} pedido${doMes === 1 ? '' : 's'} em andamento neste mês`, semData ? ` · ${semData} sem data` : '',
      (mes !== hoje.slice(0, 7) || dia !== hoje) ? h('button', { type: 'button', class: 'link ag-ir-hoje', onClick: () => { consulta.mes = null; consulta.dia = null; desenhar(); } }, 'Voltar a hoje') : null),
    h('p', { class: 'suave ag-legenda' }, 'Cor mais forte = mais pedidos · borda vermelha = atrasado'),
    h('h2', { class: 'ag-titulo-dia' }, nomeDia.charAt(0).toUpperCase() + nomeDia.slice(1)),
    doDia.length ? h('ul', { class: 'lista' }, doDia.map(cartaoEntrega)) : h('p', { class: 'suave' }, 'Nenhum pedido em andamento neste dia.'),
  ];
}

function telaConsultar() {
  const inst = est.inst || {};
  const hoje = hojeLocal();
  const msg = est.mensagem && h('p', { class: `msg ${est.mensagem.tipo}`, role: 'status' }, est.mensagem.texto);
  const abas = h('div', { class: 'abas' }, [['entregas', 'Entregas'], ['agenda', 'Agenda'], ['produtos', 'Produtos'], ['clientes', 'Clientes']].map(([k, t]) =>
    h('button', { type: 'button', class: `aba${consulta.aba === k ? ' ativa' : ''}`, onClick: () => { consulta.aba = k; consulta.busca = ''; est.mensagem = null; desenhar(); } }, t)));
  const corpo = h('div');
  const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  if (consulta.aba === 'entregas') {
    const filtros = [['hoje', 'Hoje'], ['amanha', 'Amanhã'], ['semana', '7 dias'], ['receber', 'A receber'], ['todos', 'Todos']];
    const fim = somarDias(hoje, 6);
    const passa = (p) => ({
      hoje: p.data_entrega && p.data_entrega <= hoje,
      amanha: p.data_entrega === somarDias(hoje, 1),
      semana: p.data_entrega && p.data_entrega <= fim,
      receber: p.saldo_cents > 0,
      todos: true,
    })[consulta.filtro];
    const lista = (inst.proximas_entregas || []).filter(passa)
      .sort((a, b) => `${a.data_entrega || '9999'}${a.hora_entrega || ''}`.localeCompare(`${b.data_entrega || '9999'}${b.hora_entrega || ''}`));
    corpo.append(
      h('div', { class: 'filtros' }, filtros.map(([k, t]) => h('button', { type: 'button', class: `opcao${consulta.filtro === k ? ' ativo' : ''}`, onClick: () => { consulta.filtro = k; desenhar(); } }, t))),
      lista.length ? h('ul', { class: 'lista' }, lista.map(cartaoEntrega)) : h('p', { class: 'suave' }, 'Nenhum pedido aberto neste filtro.'));
  } else if (consulta.aba === 'agenda') {
    corpo.append(...agendaCelular(inst.proximas_entregas || [], hoje));
  } else {
    const busca = h('input', { type: 'search', placeholder: consulta.aba === 'produtos' ? 'Buscar produto…' : 'Buscar cliente…', value: consulta.busca, autocomplete: 'off' });
    const lista = h('ul', { class: 'lista' });
    const preencher = () => {
      consulta.busca = busca.value;
      const q = norm(busca.value);
      if (consulta.aba === 'produtos') {
        const itens = (inst.produtos || []).filter((p) => !q || norm(`${p.nome} ${p.categoria}`).includes(q)).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
        lista.replaceChildren(...itens.map((p) => h('li', {},
          h('div', { class: 'linha1' }, h('strong', {}, p.nome), h('span', { class: 'valor' }, p.preco_cents == null ? 'a combinar' : `${formatarReais(p.preco_cents)}/${p.unidade}`)),
          (p.categoria || p.descricao) && h('div', { class: 'linha2' }, [p.categoria, p.descricao].filter(Boolean).join(' · ')))));
      } else {
        const itens = (inst.clientes || []).filter((c) => !q || norm(c.nome).includes(q) || soDigitos(c.telefone || '').includes(soDigitos(busca.value) || '#')).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
        lista.replaceChildren(...itens.map((c) => h('li', {},
          h('div', { class: 'linha1' }, h('strong', {}, c.nome)),
          c.telefone ? h('div', { class: 'contato' }, h('a', { href: `tel:${soDigitos(c.telefone)}` }, `📞 ${formatarTelefone(c.telefone)}`),
            linkWhats(c.telefone) && h('a', { href: linkWhats(c.telefone), target: '_blank', rel: 'noopener' }, 'WhatsApp'))
            : h('div', { class: 'linha2' }, 'sem telefone'))));
      }
      if (!lista.children.length) lista.replaceChildren(h('li', { class: 'suave' }, 'Nada encontrado.'));
    };
    busca.addEventListener('input', preencher);
    preencher();
    corpo.append(busca, lista);
  }
  return h('div', {}, topo('Paris Tropical'),
    !inst.gerado_em && h('p', { class: 'msg info' }, 'Ainda sem dados do computador: sincronize com internet.'),
    msg, abas, h('section', { class: 'cartao' }, corpo), rodapeInicio());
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
      pendentes > 0 && h('p', { class: 'msg erro' }, `Atenção: ${pendentes} item(ns) ainda não chegaram ao computador. Não apague os dados do app antes de sincronizar.`)));
}

// ---------- início ----------
window.addEventListener('online', () => sincronizar({ silencioso: true }));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - est.ultimaTentativa > 30_000) sincronizar({ silencioso: true });
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* sem cache offline */ });

carregarTudo().then(() => { desenhar(); sincronizar({ silencioso: true }); })
  .catch((e) => { raiz.replaceChildren(h('p', { class: 'msg erro' }, `Erro ao abrir os dados do celular: ${e.message}`)); });
