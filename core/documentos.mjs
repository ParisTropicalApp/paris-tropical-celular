// Documentos (orçamento, pedido, fatura): cálculo, validação, estados e numeração. Lógica pura, sem banco.
// Fonte única: o navegador usa este mesmo arquivo para a pré-visualização dos totais e o servidor para gravar.
import { validarDataISO } from './validate.mjs';
import { normalizarTexto } from './clientes.mjs';

export const TIPOS = { ORC: 'Orçamento', PED: 'Pedido', FAT: 'Fatura' };
export const PREFIXO = { ORC: 'ORC', PED: 'PED', FAT: 'FAT' };

export const STATUS_LABEL = {
  rascunho: 'Rascunho', enviado: 'Enviado', aceito: 'Aceito', recusado: 'Recusado', expirado: 'Expirado', convertido: 'Virou pedido',
  aberto: 'Aberto', pronto: 'Pronto', entregue: 'Entregue', cancelado: 'Cancelado',
  emitida: 'Emitida', cancelada: 'Cancelada',
};

export const STATUS_INICIAL = { ORC: 'rascunho', PED: 'aberto', FAT: 'emitida' };

/** Transições permitidas do estado GRAVADO ("expirado", "convertido" e "atrasado" são calculados, nunca gravados). */
export const TRANSICOES = {
  ORC: { rascunho: ['enviado', 'aceito', 'recusado'], enviado: ['aceito', 'recusado', 'rascunho'], aceito: ['enviado', 'recusado'], recusado: ['enviado'] },
  PED: { aberto: ['pronto', 'entregue', 'cancelado'], pronto: ['aberto', 'entregue', 'cancelado'], entregue: ['pronto'], cancelado: ['aberto'] },
  FAT: { emitida: ['cancelada'], cancelada: [] },
};
export const podeTransitar = (tipo, de, para) => (TRANSICOES[tipo]?.[de] || []).includes(para);

/** Só se edita o conteúdo enquanto o documento está "vivo". */
export const EDITAVEL = { ORC: ['rascunho', 'enviado', 'aceito', 'recusado'], PED: ['aberto', 'pronto'], FAT: [] };
export const podeEditar = (tipo, status) => (EDITAVEL[tipo] || []).includes(status);

// ---------- datas (sempre data LOCAL, nunca toISOString: lição herdada do Prontuário) ----------
export function hojeLocalISO(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function somarDias(iso, dias) {
  const [y, m, d] = iso.split('-').map(Number);
  return hojeLocalISO(new Date(y, m - 1, d + Number(dias || 0), 12));
}
export function isoParaBR(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

export function formatarNumero(tipo, ano, numero) {
  return numero ? `${PREFIXO[tipo]}-${ano}-${String(numero).padStart(4, '0')}` : '';
}

/** Estado exibido = gravado + fatos (data, pedido gerado). */
export function statusEfetivo(doc, { hoje = hojeLocalISO(), temPedido = false } = {}) {
  if (doc.tipo === 'ORC') {
    if (temPedido) return 'convertido';
    if (doc.status === 'enviado' && doc.validade && doc.validade < hoje) return 'expirado';
  }
  return doc.status;
}
export const pedidoAtrasado = (doc, hoje = hojeLocalISO()) =>
  doc.tipo === 'PED' && ['aberto', 'pronto'].includes(doc.status) && !!doc.data_entrega && doc.data_entrega < hoje;

// ---------- quantidades ----------
/** "2" -> 2000, "1,5" -> 1500, "0,250" -> 250 (milésimos). null se vazio, NaN se inválido. */
export function paraMilli(texto) {
  if (texto === null || texto === undefined) return null;
  if (typeof texto === 'number') return Number.isFinite(texto) ? Math.round(texto * 1000) : NaN;
  const s = String(texto).trim().replace(/\s/g, '');
  if (s === '') return null;
  if (!/^\d+([.,]\d{1,3})?$/.test(s)) return NaN;
  const [i, d = ''] = s.replace(',', '.').split('.');
  return Number(i) * 1000 + Number((d + '000').slice(0, 3));
}
export function formatarQuantidade(milli) {
  if (!Number.isInteger(milli)) return '';
  const i = Math.floor(milli / 1000);
  const d = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return d ? `${i},${d}` : String(i);
}

// ---------- cálculo ----------
const inteiro = (v) => (Number.isInteger(v) ? v : 0);
const limitar = (v, min, max) => Math.min(Math.max(v, min), max);
const somar = (xs) => xs.reduce((a, b) => a + b, 0);
/** Divisão inteira com arredondamento "meio para cima" (valores não negativos), em BigInt para não estourar. */
function divArred(a, b) { return (a * 2n + b) / (2n * b); }

/** Sinal em centavos a partir do total: 'pct' em pontos-base, 'valor' em centavos (nunca acima do total). */
export function calcularSinal(total, tipo, valor) {
  if (tipo === 'pct') return Number(divArred(BigInt(total) * BigInt(limitar(inteiro(valor), 0, 10000)), 10000n));
  if (tipo === 'valor') return limitar(inteiro(valor), 0, total);
  return 0;
}

/**
 * doc: { itens:[{quantidade_milli, preco_unit_cents}], desconto_tipo:'pct'|'valor'|null, desconto_valor, taxa_entrega_cents, sinal_tipo, sinal_valor }
 * desconto_valor/sinal_valor: pontos-base (10000 = 100%) se 'pct', centavos se 'valor'.
 */
export function calcularDocumento(doc) {
  const itens = (doc.itens || []).map((it) => ({
    total: Number(divArred(BigInt(inteiro(it.quantidade_milli)) * BigInt(inteiro(it.preco_unit_cents)), 1000n)),
  }));
  const subtotal = somar(itens.map((i) => i.total));
  let desconto = 0;
  if (doc.desconto_tipo === 'pct') desconto = Number(divArred(BigInt(subtotal) * BigInt(limitar(inteiro(doc.desconto_valor), 0, 10000)), 10000n));
  else if (doc.desconto_tipo === 'valor') desconto = limitar(inteiro(doc.desconto_valor), 0, subtotal);
  const taxa = Math.max(0, inteiro(doc.taxa_entrega_cents));
  const total = subtotal - desconto + taxa;
  const sinal = calcularSinal(total, doc.sinal_tipo, doc.sinal_valor);
  return { itens, subtotal, desconto, taxa_entrega: taxa, total, sinal, saldo: total - sinal };
}

// ---------- validação ----------
export const MAX_ITENS = 100;
const QTD_MAX = 1_000_000_000; // 1.000.000 unidades, só para barrar erro de digitação
const PRECO_MAX = 100_000_000; // R$ 1.000.000,00
const texto = (v) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim());

/**
 * Valida e limpa a entrada de um orçamento ou pedido. Devolve { erros, dados, itens }.
 * Regras de cliente: orçamento e pedido normal exigem cliente cadastrado (cliente_id);
 * pedido de "venda direta" aceita cliente, um nome livre ou nada, e uma etiqueta de contexto (feira, escola…).
 */
export function prepararDocumento(entrada = {}, tipo, { hoje = hojeLocalISO() } = {}) {
  const erros = [];
  const dados = {};
  const direta = tipo === 'PED' && !!entrada.venda_direta;

  let cid = entrada.cliente_id;
  if (cid === '' || cid === undefined || cid === null) cid = null;
  else if (!Number.isInteger(cid) || cid <= 0) { erros.push('Cliente inválido.'); cid = null; }
  if (!direta && cid === null && !erros.length) erros.push(tipo === 'ORC' ? 'Escolha o cliente do orçamento.' : 'Escolha o cliente ou marque "Venda direta".');
  dados.cliente_id = cid;
  dados.venda_direta = direta;
  const nomeLivre = texto(entrada.cliente_nome);
  if (nomeLivre.length > 150) erros.push('Nome do cliente muito longo (máximo 150 letras).');
  dados.cliente_nome_livre = direta && cid === null ? (nomeLivre || null) : null;
  const contexto = texto(entrada.contexto);
  if (contexto.length > 60) erros.push('Contexto muito longo (máximo 60 letras).');
  dados.contexto = direta ? (contexto || null) : null;

  const data = (valor, rotulo, padrao = null) => {
    const v = texto(valor);
    if (!v) return padrao;
    if (!validarDataISO(v)) { erros.push(`${rotulo} inválida.`); return null; }
    return v;
  };
  dados.data_emissao = data(entrada.data_emissao, 'Data do documento', hoje);
  dados.validade = tipo === 'ORC' ? data(entrada.validade, 'Validade') : null;
  dados.data_entrega = tipo === 'FAT' ? null : data(entrada.data_entrega, 'Data de entrega');
  if (dados.validade && dados.data_emissao && dados.validade < dados.data_emissao) erros.push('A validade não pode ser anterior à data do orçamento.');
  const hora = texto(entrada.hora_entrega);
  if (hora && !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) erros.push('Hora de entrega inválida (use HH:MM).');
  dados.hora_entrega = hora || null;
  const et = texto(entrada.entrega_tipo) || 'retirada';
  if (!['retirada', 'entrega'].includes(et)) erros.push('Tipo de entrega inválido.');
  dados.entrega_tipo = et === 'entrega' ? 'entrega' : 'retirada';
  const local = texto(entrada.local_entrega);
  if (local.length > 300) erros.push('Local de entrega muito longo (máximo 300 letras).');
  dados.local_entrega = dados.entrega_tipo === 'entrega' ? (local || null) : null;

  const valorOuNulo = (v, rotulo, maximo = PRECO_MAX) => {
    if (v === null || v === undefined || v === '') return 0;
    if (!Number.isInteger(v) || v < 0 || v > maximo) { erros.push(`${rotulo} inválida.`); return 0; }
    return v;
  };
  const tipoValor = (t, v, rotulo) => {
    if (t === null || t === undefined || t === '') return [null, 0];
    if (!['pct', 'valor'].includes(t)) { erros.push(`Tipo de ${rotulo} inválido.`); return [null, 0]; }
    return [t, valorOuNulo(v, `Valor do ${rotulo}`, t === 'pct' ? 10000 : PRECO_MAX)];
  };
  [dados.desconto_tipo, dados.desconto_valor] = tipoValor(entrada.desconto_tipo, entrada.desconto_valor, 'desconto');
  [dados.sinal_tipo, dados.sinal_valor] = tipoValor(entrada.sinal_tipo, entrada.sinal_valor, 'sinal');
  if (!dados.desconto_tipo) dados.desconto_valor = 0;
  if (!dados.sinal_tipo) dados.sinal_valor = 0;
  dados.taxa_entrega_cents = valorOuNulo(entrada.taxa_entrega_cents, 'Taxa de entrega');

  const obs = String(entrada.observacoes ?? '').trim();
  if (obs.length > 2000) erros.push('Observações muito longas (máximo 2000 letras).');
  dados.observacoes = obs || null;

  const brutos = Array.isArray(entrada.itens) ? entrada.itens : [];
  if (!brutos.length) erros.push('Inclua pelo menos um item.');
  if (brutos.length > MAX_ITENS) erros.push(`No máximo ${MAX_ITENS} itens.`);
  const itens = brutos.slice(0, MAX_ITENS).map((it, k) => {
    const n = k + 1;
    const descricao = texto(it.descricao);
    if (!descricao) erros.push(`Item ${n}: descreva o produto.`);
    else if (descricao.length > 200) erros.push(`Item ${n}: descrição muito longa (máximo 200 letras).`);
    const unidade = texto(it.unidade).toLowerCase();
    if (!unidade) erros.push(`Item ${n}: escolha a unidade.`);
    const q = it.quantidade_milli;
    if (!Number.isInteger(q) || q <= 0 || q > QTD_MAX) erros.push(`Item ${n}: quantidade inválida.`);
    const p = it.preco_unit_cents;
    if (!Number.isInteger(p) || p < 0 || p > PRECO_MAX) erros.push(`Item ${n}: preço inválido.`);
    let pid = it.produto_id;
    if (pid === '' || pid === undefined || pid === null) pid = null;
    else if (!Number.isInteger(pid) || pid <= 0) { erros.push(`Item ${n}: produto inválido.`); pid = null; }
    return { produto_id: pid, descricao, unidade, quantidade_milli: q, preco_unit_cents: p };
  });

  if (!erros.length) {
    const c = calcularDocumento({ ...dados, itens });
    if (dados.desconto_tipo === 'valor' && dados.desconto_valor > c.subtotal) erros.push('O desconto não pode ser maior que o subtotal.');
    if (dados.sinal_tipo === 'valor' && dados.sinal_valor > c.total) erros.push('O sinal não pode ser maior que o total.');
  }
  return { erros, dados, itens };
}

/** Texto para busca: número, cliente, contexto. */
export const textoBusca = (d) => normalizarTexto([d.numero_formatado, d.cliente_nome, d.contexto].filter(Boolean).join(' '));
