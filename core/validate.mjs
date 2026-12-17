// Validação e formatação de documentos e dados brasileiros. Lógica pura: roda no servidor e no navegador.
// CPF, CNPJ (inclusive alfanumérico) e formatações adaptados do Módulo Faturamento (código verificado lá).

export const soDigitos = (s) => String(s || '').replace(/\D/g, '');

export const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];

export function validarCPF(cpf) {
  const c = soDigitos(cpf);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const dv = (len) => {
    let s = 0;
    for (let i = 0; i < len; i++) s += Number(c[i]) * (len + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(9) === Number(c[9]) && dv(10) === Number(c[10]);
}

/** CNPJ numérico e alfanumérico (IN RFB 2.229/2024: letras valem código ASCII − 48; dígitos verificadores numéricos). */
export function validarCNPJ(cnpj) {
  const c = String(cnpj || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(\d)\1{13}$/.test(c)) return false;
  const val = (ch) => ch.charCodeAt(0) - 48;
  const dv = (len) => {
    const pesos = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let s = 0;
    for (let i = 0; i < len; i++) s += val(c[i]) * pesos[i];
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return dv(12) === Number(c[12]) && dv(13) === Number(c[13]);
}

export function formatarCPF(cpf) {
  const c = soDigitos(cpf);
  return c.length === 11 ? `${c.slice(0, 3)}.${c.slice(3, 6)}.${c.slice(6, 9)}-${c.slice(9)}` : String(cpf || '');
}

export function formatarCNPJ(cnpj) {
  const c = String(cnpj || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  return c.length === 14 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}` : String(cnpj || '');
}

export function formatarCEP(cep) {
  const c = soDigitos(cep);
  return c.length === 8 ? `${c.slice(0, 5)}-${c.slice(5)}` : String(cep || '');
}

/** Telefone brasileiro (com ou sem +55) ou internacional com "+". */
export function formatarTelefone(t) {
  const bruto = String(t || '').trim();
  if (bruto.startsWith('+')) {
    const d = soDigitos(bruto);
    if (d.startsWith('55') && (d.length === 13 || d.length === 12)) return `+55 ${formatarTelefone(d.slice(2))}`;
    return `+${d}`;
  }
  const c = soDigitos(t);
  if (c.length === 11) return `(${c.slice(0, 2)}) ${c.slice(2, 7)}-${c.slice(7)}`;
  if (c.length === 10) return `(${c.slice(0, 2)}) ${c.slice(2, 6)}-${c.slice(6)}`;
  return String(t || '');
}

export function validarEmail(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || ''));
}

/** Data ISO (AAAA-MM-DD) que existe no calendário (recusa 2026-02-31). */
export function validarDataISO(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  const [a, me, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(a, me - 1, d));
  return dt.getUTCFullYear() === a && dt.getUTCMonth() === me - 1 && dt.getUTCDate() === d;
}

/** CPF/CNPJ para exibição conforme o tipo (PF / PJ). */
export function documentoFormatado(tipo, documento) {
  if (!documento) return '';
  return tipo === 'PJ' ? formatarCNPJ(documento) : formatarCPF(documento);
}

/** Linhas do endereço para tela e PDF. */
export function enderecoLinhas(e) {
  if (!e) return [];
  const l1 = [e.logradouro, e.numero].filter(Boolean).join(', ') + (e.complemento ? ` – ${e.complemento}` : '');
  const l2 = [e.bairro, [e.cidade, e.uf].filter(Boolean).join('/')].filter(Boolean).join(' · ');
  const l3 = e.cep ? `CEP ${formatarCEP(e.cep)}` : '';
  return [l1, l2, l3].map((s) => s.trim()).filter(Boolean);
}
