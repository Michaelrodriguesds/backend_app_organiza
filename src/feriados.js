// =====================================================================
// feriados.js — calendário de feriados do Brasil (calculado, sem internet).
// Páscoa pelo algoritmo clássico (Meeus/Jones/Butcher); Carnaval, Sexta-feira
// Santa e Corpus Christi são datas "móveis" contadas a partir da Páscoa.
// Inclui São Jorge (23/04), feriado estadual do Rio de Janeiro.
// Não inclui feriados municipais (cada cidade tem os seus).
// =====================================================================
const pad = (n) => String(n).padStart(2, '0');
const chaveDia = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const somarDias = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12);

function pascoa(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(ano, mes - 1, dia, 12);
}

const cache = new Map();
function feriadosDoAno(ano) {
  if (cache.has(ano)) return cache.get(ano);
  const p = pascoa(ano);
  const m = new Map();
  const add = (d, nome, tipo = 'nacional') => m.set(chaveDia(d), { nome, tipo });
  const fixo = (mes, dia, nome, tipo) => add(new Date(ano, mes - 1, dia, 12), nome, tipo);
  fixo(1, 1, 'Confraternização Universal');
  add(somarDias(p, -48), 'Carnaval (segunda)', 'facultativo');
  add(somarDias(p, -47), 'Carnaval (terça)', 'facultativo');
  add(somarDias(p, -2), 'Sexta-feira Santa');
  add(p, 'Páscoa');
  fixo(4, 21, 'Tiradentes');
  fixo(4, 23, 'Dia de São Jorge (RJ)', 'estadual');
  fixo(5, 1, 'Dia do Trabalho');
  add(somarDias(p, 60), 'Corpus Christi', 'facultativo');
  fixo(9, 7, 'Independência');
  fixo(10, 12, 'Nossa Senhora Aparecida');
  fixo(11, 2, 'Finados');
  fixo(11, 15, 'Proclamação da República');
  if (ano >= 2024) fixo(11, 20, 'Consciência Negra'); // feriado nacional desde 2024
  fixo(12, 25, 'Natal');
  cache.set(ano, m);
  return m;
}

const ehFeriado = (d) => feriadosDoAno(d.getFullYear()).get(chaveDia(d)) || null;

/**
 * Como esse dia se encaixa no calendário?
 *  feriado  → é feriado
 *  vespera  → o dia seguinte é feriado (ex.: 24/12)
 *  emenda   → segunda ou sexta "enforcada" (feriado na terça ou na quinta)
 *  normal   → dia comum
 */
function classificarDia(d) {
  const f = ehFeriado(d);
  if (f) return { tipo: 'feriado', nome: f.nome };
  const dow = d.getDay();
  const amanha = ehFeriado(somarDias(d, 1));
  if (dow === 1 && amanha && somarDias(d, 1).getDay() === 2) return { tipo: 'emenda', nome: `Emenda (${amanha.nome})` };
  if (dow === 5 && ehFeriado(somarDias(d, -1)) && somarDias(d, -1).getDay() === 4) return { tipo: 'emenda', nome: `Emenda (${ehFeriado(somarDias(d, -1)).nome})` };
  if (amanha && somarDias(d, 1).getDay() !== 0) return { tipo: 'vespera', nome: `Véspera de ${amanha.nome}` };
  return { tipo: 'normal', nome: null };
}

/** Próximos feriados a partir de uma data, dentro de `dias` dias. */
function proximosFeriados(de, dias = 45) {
  const lista = [];
  for (let i = 0; i <= dias; i++) {
    const d = somarDias(de, i);
    const f = ehFeriado(d);
    if (f) lista.push({ data: chaveDia(d), nome: f.nome, tipo: f.tipo, diasAte: i });
  }
  return lista;
}

module.exports = { pascoa, feriadosDoAno, ehFeriado, classificarDia, proximosFeriados, chaveDia, somarDias };
