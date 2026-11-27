// =====================================================================
// recorrentes.js — contas que se repetem todo mês (aluguel, luz, internet...).
//
//  • gerarMes(): lança sozinho a conta "a pagar" do mês (uma vez só, mesmo que
//    você abra o app 100 vezes) — você não precisa lançar todo mês.
//  • planoRecorrentes(): para cada conta diz o vencimento, quanto já separou e
//    QUANTO GUARDAR POR DIA até lá para não se enrolar.
//
// Conta de valor variável (luz, água): usa a média das últimas contas pagas e
// marca como "estimado". Nada aqui mexe no seu dinheiro: é organização.
// =====================================================================
const M = require('./models');

const DIA = 86400000;
const arred = (n) => Math.round(n * 100) / 100;
const reais = (n) => 'R$ ' + (Math.round(n * 100) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const ddmm = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
const diaBase = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
const diasAte = (data, agora) => Math.round((diaBase(new Date(data)) - diaBase(agora)) / DIA);
const chaveMes = (ano, mes) => `${ano}-${String(mes + 1).padStart(2, '0')}`;

// Vencimento de um mês: meio-dia UTC (mesmo padrão das datas do app) e mês curto usa o último dia.
function vencimento(rec, ano, mes) {
  const ultimo = new Date(ano, mes + 1, 0).getDate();
  return new Date(Date.UTC(ano, mes, Math.min(rec.dia, ultimo), 12));
}

// Valor esperado: fixo = o cadastrado; variável = média das últimas 3 contas pagas (se houver).
function valorEsperado(rec, movs) {
  if (!rec.variavel) return { valor: rec.valor, estimado: false };
  const pagas = movs.filter((m) => m.pago && m.origem && m.origem.tipo === 'recorrente' && String(m.origem.refId) === String(rec._id) && m.valor > 0)
    .sort((a, b) => new Date(b.data) - new Date(a.data)).slice(0, 3);
  if (!pagas.length) return { valor: rec.valor, estimado: true };
  return { valor: arred(pagas.reduce((s, m) => s + m.valor, 0) / pagas.length), estimado: true };
}

// Lança a conta do mês atual de cada recorrente ativa (idempotente).
async function gerarMes(userId, agora = new Date()) {
  const f = { userId, excluidoEm: null, ativo: true };
  const recs = await M.Recorrente.find(f).lean();
  if (!recs.length) return 0;
  const movs = await M.Movimentacao.find({ userId, 'origem.tipo': 'recorrente' }).select('valor pago data origem excluidoEm externoId').lean();
  let criadas = 0;
  for (const r of recs) {
    const venc = vencimento(r, agora.getFullYear(), agora.getMonth());
    const inicio = new Date(r.inicio || r.createdAt || 0);
    if (diaBase(venc) < diaBase(inicio)) continue;               // vencimento deste mês é anterior à criação: começa no próximo
    const externoId = `rec:${r._id}:${chaveMes(agora.getFullYear(), agora.getMonth())}`;
    if (movs.some((m) => m.externoId === externoId)) continue;   // já lançada (mesmo que você tenha apagado: não volta)
    const { valor } = valorEsperado(r, movs.filter((m) => !m.excluidoEm));
    try {
      await M.Movimentacao.create({ userId, tipo: 'a_pagar', descricao: r.descricao, valor, data: venc, pago: false,
        categoria: r.categoria || 'outros', origem: { tipo: 'recorrente', refId: r._id }, externoId });
      criadas++;
    } catch (e) { if (!(e && e.code === 11000)) throw e; }
  }
  return criadas;
}

// Plano de cada conta que se repete.
function planoRecorrentes(recs, movs, agora = new Date()) {
  const planos = [];
  for (const r of recs.filter((x) => x.ativo !== false && !x.excluidoEm)) {
    const doRec = movs.filter((m) => !m.excluidoEm && m.origem && m.origem.tipo === 'recorrente' && String(m.origem.refId) === String(r._id));
    const abertas = doRec.filter((m) => !m.pago).sort((a, b) => new Date(a.data) - new Date(b.data));
    const esp = valorEsperado(r, doRec);
    let venc, valor, lancada = false, movId = null;
    if (abertas.length) { venc = new Date(abertas[0].data); valor = abertas[0].valor; lancada = true; movId = String(abertas[0]._id); }
    else {                                                       // este mês já está pago (ou ainda não começou): olha o próximo vencimento
      let ano = agora.getFullYear(), mes = agora.getMonth();
      venc = vencimento(r, ano, mes);
      if (diasAte(venc, agora) < 0 || doRec.some((m) => m.pago && new Date(m.data).getMonth() === venc.getMonth() && new Date(m.data).getFullYear() === venc.getFullYear())) {
        venc = vencimento(r, mes === 11 ? ano + 1 : ano, (mes + 1) % 12);
      }
      valor = esp.valor;
    }
    // o que já separou: só conta o que foi guardado depois do vencimento anterior
    const anterior = new Date(venc); anterior.setUTCMonth(anterior.getUTCMonth() - 1);
    const guardado = arred(Math.max(0, (r.aportes || []).filter((a) => new Date(a.data) > anterior).reduce((s, a) => s + (a.valor || 0), 0)));
    const dias = diasAte(venc, agora);
    const falta = arred(Math.max(valor - guardado, 0));
    const porDia = dias > 0 ? arred(falta / dias) : falta;
    let status = 'guardando';
    if (falta === 0) status = 'garantida';
    else if (dias < 0) status = 'atrasada';
    else if (dias === 0) status = 'vence_hoje';
    const est = esp.estimado ? ' (valor estimado pela média das últimas contas)' : '';
    let texto;
    if (status === 'garantida') texto = `Já separado ${reais(guardado)}: o valor da conta (${reais(valor)}) está garantido para ${ddmm(venc)}.`;
    else if (status === 'atrasada') texto = `Venceu em ${ddmm(venc)} (${-dias} dia(s) atrás). Faltam ${reais(falta)}${est}. Pague assim que puder.`;
    else if (status === 'vence_hoje') texto = `Vence HOJE: ${reais(valor)}${est}. Já separado ${reais(guardado)}; faltam ${reais(falta)}.`;
    else texto = `Vence ${ddmm(venc)} (em ${dias} dia${dias > 1 ? 's' : ''}): ${reais(valor)}${est}. Já separado ${reais(guardado)}. Guarde ${reais(porDia)} por dia (${reais(arred(porDia * 7))} por semana) para chegar sem sufoco.`;
    planos.push({ id: String(r._id), nome: r.descricao, valor, valorBase: r.valor, estimado: esp.estimado, variavel: !!r.variavel, dia: r.dia,
      vencimento: venc, dias, guardado, falta, porDia, status, texto, lancada, movId, categoria: r.categoria });
  }
  const ordem = { atrasada: 0, vence_hoje: 1, guardando: 2, garantida: 3 };
  planos.sort((a, b) => (ordem[a.status] - ordem[b.status]) || (a.dias - b.dias));
  const abertos = planos.filter((p) => p.falta > 0 && p.dias >= 0);
  return {
    planos,
    resumo: {
      total: planos.length,
      mesTotal: arred(planos.reduce((s, p) => s + p.valorBase, 0)),
      porDiaTotal: arred(abertos.reduce((s, p) => s + p.porDia, 0)),
      proximos7: planos.filter((p) => p.dias >= 0 && p.dias <= 7 && p.status !== 'garantida').length,
      atrasadas: planos.filter((p) => p.status === 'atrasada').length,
    },
  };
}

// Alertas do Assistente: conta chegando e ainda sem o valor separado.
function insightsRecorrentes(planos) {
  const saida = [];
  for (const p of planos) {
    if (p.status === 'garantida') continue;
    const base = { id: `rec:${p.id}`, tipo: 'conta', ref: p.id, destino: 'recorrentes', amostras: 0, faltam: 0, dias: p.dias, confianca: p.estimado ? 'baixa' : 'media' };
    if (p.status === 'atrasada') saida.push({ ...base, prioridade: 'alta', titulo: `${p.nome} venceu: faltam ${reais(p.falta)}`, texto: p.texto });
    else if (p.status === 'vence_hoje') saida.push({ ...base, prioridade: 'alta', titulo: `${p.nome} vence hoje (${reais(p.valor)})`, texto: p.texto });
    else if (p.dias <= 10) saida.push({ ...base, prioridade: p.dias <= 3 ? 'alta' : 'media', titulo: `${p.nome}: guarde ${reais(p.porDia)} por dia (vence em ${p.dias} dia${p.dias > 1 ? 's' : ''})`, texto: p.texto });
  }
  return saida;
}

module.exports = { gerarMes, planoRecorrentes, insightsRecorrentes, vencimento, valorEsperado };
