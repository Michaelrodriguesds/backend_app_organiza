// =====================================================================
// estoque.js — a "inteligência" do estoque (gás, água, ração...).
//
// Ideia: você informa uma estimativa ("1 botijão dura 120 dias").
// Cada vez que você marca "acabou 1 unidade", guardamos quantos dias ela
// REALMENTE durou. Com 2 ou mais registros, a previsão passa a usar a média
// real em vez do chute inicial. É sempre uma ESTIMATIVA, nunca certeza.
// =====================================================================
const { DIA, diasAte } = require('./util');

function comPrevisao(item) {
  const recentes = (item.historicoDuracao || []).slice(-5); // últimas 5 durações
  let duracao = item.duracaoDias || null;
  let fonte = duracao ? 'configurada' : 'sem dados';

  if (recentes.length >= 2) {
    duracao = Math.round(recentes.reduce((a, b) => a + b, 0) / recentes.length);
    fonte = 'histórico';
  }

  // Quando acaba tudo: início da unidade atual + duração × quantidade de unidades.
  let fim = null;
  let diasRestantes = null;
  if (duracao && item.quantidade > 0 && item.inicioUso) {
    fim = new Date(new Date(item.inicioUso).getTime() + duracao * item.quantidade * DIA);
    diasRestantes = diasAte(fim);
  }

  const ultimaCompra = (item.compras || []).slice(-1)[0];
  return {
    ...item,
    ultimoValor: ultimaCompra ? ultimaCompra.valor : null,
    previsao: {
      duracao,                 // dias por unidade usados na conta
      fonte,                   // 'configurada' ou 'histórico'
      amostras: recentes.length,
      confiavel: recentes.length >= 4, // com 4+ registros a estimativa é mais confiável
      fim,
      diasRestantes,
    },
  };
}

module.exports = { comPrevisao };
