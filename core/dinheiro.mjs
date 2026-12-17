// Dinheiro: sempre em centavos inteiros (nunca número com vírgula dentro do programa).
// Moeda: R$ (BRL). Outras moedas só por configuração manual, em fase posterior.

/** Converte texto digitado ("12,50", "1.234,56", "R$ 7", "12.5") em centavos inteiros. Devolve null se vazio, NaN se inválido. */
export function paraCentavos(texto) {
  if (texto === null || texto === undefined) return null;
  if (typeof texto === 'number') return Number.isFinite(texto) ? Math.round(texto * 100) : NaN;
  let s = String(texto).replace(/R\$/gi, '').replace(/\s/g, '');
  if (s === '') return null;
  if (!/^\d[\d.,]*$/.test(s)) return NaN;
  const ultimaVirg = s.lastIndexOf(',');
  const ultimoPonto = s.lastIndexOf('.');
  if (ultimaVirg >= 0) s = s.replace(/\./g, '').replace(',', '.'); // 1.234,56
  else if (ultimoPonto >= 0) {
    const casas = s.length - ultimoPonto - 1;
    const varios = s.indexOf('.') !== ultimoPonto;
    if (varios || casas === 3) s = s.replace(/\./g, ''); // 1.234 ou 1.234.567: milhar
    // senão "12.5" ou "12.50": decimal
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  const [inteiro, dec = ''] = s.split('.');
  return Number(inteiro) * 100 + Number((dec + '00').slice(0, 2));
}

/** Centavos -> "1.234,56" (sem o símbolo). */
export function formatarNumero(centavos) {
  if (!Number.isInteger(centavos)) return '';
  const neg = centavos < 0;
  const c = Math.abs(centavos);
  const inteiro = String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${neg ? '-' : ''}${inteiro},${String(c % 100).padStart(2, '0')}`;
}

/** Centavos -> "R$ 1.234,56". */
export function formatarReais(centavos) {
  return Number.isInteger(centavos) ? `R$ ${formatarNumero(centavos)}` : '';
}
