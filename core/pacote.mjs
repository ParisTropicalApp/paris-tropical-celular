// Formato dos pacotes que o celular envia ao computador (já decifrados). Lógica pura (sem banco).
// O celular SÓ CRIA registros; cada item traz o uuid que o celular lhe deu, e é por ele que o computador
// reconhece um item já recebido (importação idempotente). Tipos aceitos: 'cliente', 'despesa', 'pedido'.
// cliente.dados = os mesmos campos de prepararCliente (core/clientes.mjs): tipo, nome, documento, telefone, e-mail, endereço…
// despesa.dados = { data, fornecedor, descricao, categoria_uuid, total_cents, vencimento, observacoes,
//                   pagamento: { conta_uuid, forma } | null, foto: 'data:image/jpeg;base64,…' | null }
// pedido.dados  = { codigo: 'CEL-XXXX', cliente_uuid | null, venda_direta, cliente_nome, data_emissao, data_entrega, hora_entrega,
//                   entrega_tipo, local_entrega, desconto_tipo, desconto_valor, taxa_entrega_cents, sinal_tipo, sinal_valor,
//                   observacoes, itens: [{ produto_uuid, quantidade_milli }] }   (o preço é o do computador na hora de importar)
// marcacao.dados = { pedido_uuid, acao: 'entregue' | 'pagamento', quando, data, valor_cents, conta_uuid, forma, observacao }
//                   SÓ AVISA: nada muda no pedido até alguém clicar "Aplicar" em "📱 A conferir".

export const FORMATO = 'pt-pacote';
export const VERSAO = 1;
export const TIPOS = ['cliente', 'despesa', 'pedido', 'marcacao'];
export const MAX_ITENS = 500;

const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RE_DATAHORA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export const ehUuid = (s) => typeof s === 'string' && RE_UUID.test(s);
const ehDataHora = (s) => typeof s === 'string' && RE_DATAHORA.test(s) && !Number.isNaN(Date.parse(s));
const ehObjeto = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);

/** Monta um pacote (usado pelo celular e pelos testes). */
export function montarPacote({ id = globalThis.crypto.randomUUID(), dispositivo, criado_em = new Date().toISOString(), itens = [] }) {
  return { formato: FORMATO, versao: VERSAO, id, dispositivo, criado_em, itens };
}

/**
 * Confere a estrutura do pacote (não os dados de cada item: isso é feito por tipo na importação,
 * para que um item ruim não impeça os outros). Devolve { pacote, erros }.
 */
export function validarPacote(p) {
  const erros = [];
  if (!ehObjeto(p) || p.formato !== FORMATO) return { pacote: null, erros: ['Isto não é um pacote de sincronização.'] };
  if (p.versao !== VERSAO) erros.push(`Versão de pacote não suportada (${p.versao}): atualize o programa.`);
  if (!ehUuid(p.id)) erros.push('Pacote sem identificador válido.');
  if (!ehUuid(p.dispositivo)) erros.push('Pacote sem identificador do celular.');
  if (!ehDataHora(p.criado_em)) erros.push('Pacote sem data de criação válida.');
  if (!Array.isArray(p.itens)) erros.push('Pacote sem lista de itens.');
  else {
    if (p.itens.length > MAX_ITENS) erros.push(`Pacote com itens demais (máximo ${MAX_ITENS}).`);
    const vistos = new Set();
    p.itens.forEach((it, i) => {
      const n = i + 1;
      if (!ehObjeto(it)) { erros.push(`Item ${n}: formato inválido.`); return; }
      if (!TIPOS.includes(it.tipo)) erros.push(`Item ${n}: tipo desconhecido (${it.tipo}).`);
      if (!ehUuid(it.uuid)) erros.push(`Item ${n}: identificador inválido.`);
      else if (vistos.has(it.uuid.toLowerCase())) erros.push(`Item ${n}: identificador repetido no pacote.`);
      else vistos.add(it.uuid.toLowerCase());
      if (!ehDataHora(it.criado_em)) erros.push(`Item ${n}: data de criação inválida.`);
      if (!ehObjeto(it.dados)) erros.push(`Item ${n}: sem dados.`);
    });
  }
  if (erros.length) return { pacote: null, erros };
  return {
    pacote: { ...p, id: p.id.toLowerCase(), dispositivo: p.dispositivo.toLowerCase(), itens: p.itens.map((it) => ({ ...it, uuid: it.uuid.toLowerCase() })) },
    erros,
  };
}
