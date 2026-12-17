// Regras de cliente: limpeza e validação dos dados, e detecção de cadastros duplicados. Lógica pura (sem banco).
import {
  soDigitos, UFS, validarCPF, validarCNPJ, validarEmail, validarDataISO,
} from './validate.mjs';

/** Minúsculas, sem acentos, espaços simples: para comparar e buscar nomes ("João" = "joao"). */
export function normalizarTexto(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function limparDocumento(tipo, doc) {
  const bruto = String(doc || '');
  return tipo === 'PJ' ? bruto.toUpperCase().replace(/[^0-9A-Z]/g, '') : soDigitos(bruto);
}

export function limparTelefone(t) {
  const bruto = String(t || '').trim();
  return bruto.startsWith('+') ? `+${soDigitos(bruto)}` : soDigitos(bruto);
}

const texto = (v, max) => String(v ?? '').trim().slice(0, max);

/**
 * Limpa e valida os dados de um cliente vindos da tela ou do celular.
 * Devolve { dados, erros }: `dados` já normalizados (documento só com dígitos/letras, telefone só com dígitos...).
 */
export function prepararCliente(entrada = {}) {
  const erros = [];
  const tipo = entrada.tipo;
  if (tipo !== 'PF' && tipo !== 'PJ') erros.push('Informe o tipo do cliente: pessoa física (PF) ou jurídica (PJ).');

  const nome = texto(entrada.nome, 150);
  if (!nome) erros.push('O nome é obrigatório.');
  if (String(entrada.nome ?? '').trim().length > 150) erros.push('O nome pode ter no máximo 150 caracteres.');

  const documento = limparDocumento(tipo, entrada.documento) || null;
  if (documento && tipo === 'PF' && !validarCPF(documento)) erros.push('CPF inválido.');
  if (documento && tipo === 'PJ' && !validarCNPJ(documento)) erros.push('CNPJ inválido.');

  let data_nascimento = null;
  if (tipo === 'PF' && entrada.data_nascimento) {
    const d = String(entrada.data_nascimento);
    const hoje = new Date().toISOString().slice(0, 10);
    if (!validarDataISO(d)) erros.push('Data de nascimento inválida.');
    else if (d > hoje) erros.push('A data de nascimento não pode estar no futuro.');
    else if (d < '1900-01-01') erros.push('Data de nascimento anterior a 1900: confira o ano.');
    else data_nascimento = d;
  }

  const email = texto(entrada.email, 150).toLowerCase() || null;
  if (email && !validarEmail(email)) erros.push('E-mail inválido.');

  const telefone = limparTelefone(entrada.telefone) || null;
  if (telefone) {
    const n = soDigitos(telefone).length;
    const ok = telefone.startsWith('+') ? n >= 8 && n <= 15 : n === 10 || n === 11;
    if (!ok) erros.push('Telefone inválido: informe o DDD e o número (ou use + e o código do país).');
  }

  const e = entrada.endereco || {};
  const uf = texto(e.uf, 2).toUpperCase();
  const cep = soDigitos(e.cep);
  if (uf && !UFS.includes(uf)) erros.push('UF inválida.');
  if (cep && cep.length !== 8) erros.push('CEP inválido: deve ter 8 dígitos.');
  const endereco = {
    logradouro: texto(e.logradouro, 150),
    numero: texto(e.numero, 20),
    complemento: texto(e.complemento, 80),
    bairro: texto(e.bairro, 80),
    cidade: texto(e.cidade, 80),
    uf,
    cep,
  };

  const observacoes = texto(entrada.observacoes, 2000) || null;
  const ativo = entrada.ativo === undefined ? true : !!entrada.ativo;

  return { dados: { tipo, nome, documento, data_nascimento, email, telefone, endereco, observacoes, ativo }, erros };
}

/**
 * Procura cadastros que possam ser a mesma pessoa/empresa.
 * Força 2 = forte (mesmo documento, ou mesmo nome e data de nascimento); força 1 = fraca (só o mesmo nome).
 * `ignorarId` serve ao editar: o próprio cliente não conta.
 */
export function candidatosDuplicados(alvo, lista, { ignorarId = null } = {}) {
  const nome = normalizarTexto(alvo.nome);
  const documento = alvo.documento || null;
  const documentoValido = documento && (alvo.tipo === 'PJ' ? validarCNPJ(documento) : validarCPF(documento));
  const saida = [];
  for (const r of lista) {
    if (ignorarId != null && r.id === ignorarId) continue;
    const motivos = [];
    let forca = 0;
    let alerta = null;
    const mesmoNome = !!nome && normalizarTexto(r.nome) === nome;
    if (documentoValido && r.documento === documento) {
      motivos.push(alvo.tipo === 'PJ' ? 'mesmo CNPJ' : 'mesmo CPF');
      forca += 2;
      if (!mesmoNome) alerta = 'Mesmo documento com nome diferente: confira se é o mesmo cliente.';
    }
    if (mesmoNome && alvo.data_nascimento && r.data_nascimento === alvo.data_nascimento) {
      motivos.push('mesmo nome e data de nascimento');
      forca += 2;
    } else if (mesmoNome) {
      motivos.push('mesmo nome');
      forca += 1;
    }
    if (forca) saida.push({ registro: r, motivos, alerta, forca });
  }
  return saida.sort((a, b) => b.forca - a.forca);
}
