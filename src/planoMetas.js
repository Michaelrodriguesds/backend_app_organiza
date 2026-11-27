// =====================================================================
// planoMetas.js — o PLANO das suas metas (inclusive "reservas" para repor
// gás, galão de água etc.).
//
// Para cada meta com prazo ele responde, com números claros:
//   • quanto guardar por dia / semana / mês para chegar lá;
//   • quanto guardar HOJE para ficar em dia;
//   • se, no SEU ritmo de aportes, você chega no prazo (e a chance disso);
//   • quanto faltaria e quando você chegaria se nada mudar.
//
// A "chance" usa o seu histórico de aportes por semana (precisa de pelo menos
// 3 semanas). Antes disso o app diz que ainda não dá para estimar — não chuta.
// =====================================================================
const { cdf, previsaoEstoque } = require('./inteligencia');

const DIA = 24 * 60 * 60 * 1000;
const media = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const desvio = (a) => { if (a.length < 2) return 0; const m = media(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const r2 = (n) => Math.round(n * 100) / 100;
const reais = (n) => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dm = (d) => { const x = new Date(d); return `${String(x.getDate()).padStart(2, '0')}/${String(x.getMonth() + 1).padStart(2, '0')}`; };
const inicioDoDia = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
// dias inteiros de "hoje" até o prazo (prazo em hoje = 0)
const diasAte = (agora, prazo) => Math.round((inicioDoDia(prazo) - inicioDoDia(agora)) / DIA);

const ROTULOS = { concluida: 'CONCLUÍDA', no_caminho: 'NO CAMINHO', atencao: 'ATENÇÃO', risco: 'EM RISCO', atrasada: 'PRAZO CHEGOU', sem_historico: 'SEM HISTÓRICO', sem_prazo: 'SEM PRAZO' };

// aportes de "uso na compra" (saída automática ao repor) não contam como ritmo de guardar
const ehUso = (a) => /^usado na compra/i.test(a.obs || '');

/** Plano de UMA meta. */
function planoMeta(meta, agora = new Date()) {
  const aportes = meta.aportes || [];
  const acumulado = Math.max(0, aportes.reduce((s, a) => s + (a.valor || 0), 0));
  const falta = Math.max(0, r2(meta.valorAlvo - acumulado));
  const base = { id: String(meta._id), nome: meta.nome, alvo: meta.valorAlvo, acumulado: r2(acumulado), falta, prazo: meta.prazo || null,
    reposicao: !!meta.itemId, itemId: meta.itemId ? String(meta.itemId) : null, percentual: meta.valorAlvo > 0 ? Math.min(100, Math.round((acumulado / meta.valorAlvo) * 100)) : 0 };

  if (falta <= 0) return { ...base, status: 'concluida', rotulo: ROTULOS.concluida, dias: null, chance: null, sugeridoHoje: 0,
    texto: `Meta concluída! Você já tem ${reais(acumulado)} guardados.` };
  if (!meta.prazo) return { ...base, status: 'sem_prazo', rotulo: ROTULOS.sem_prazo, dias: null, chance: null, sugeridoHoje: 0,
    texto: `Faltam ${reais(falta)}. Defina um prazo (data) para eu calcular quanto guardar por semana.` };

  const dias = diasAte(agora, meta.prazo);
  const guardas = aportes.filter((a) => a.valor > 0 && !ehUso(a)).map((a) => ({ v: a.valor, d: new Date(a.data) })).sort((a, b) => a.d - b.d);

  // ---- ritmo semanal: últimas até 8 semanas completas desde o 1º aporte ----
  let semanasObs = 0, mu = 0, sigma = 0;
  if (guardas.length) {
    semanasObs = Math.min(8, Math.max(1, Math.ceil((agora - guardas[0].d) / (7 * DIA))));
    const soma = Array(semanasObs).fill(0);
    for (const g of guardas) {
      const k = Math.floor((agora - g.d) / (7 * DIA));
      if (k >= 0 && k < semanasObs) soma[k] += g.v;
    }
    mu = media(soma);
    sigma = Math.max(desvio(soma), 0.15 * mu);
  }
  const temHistorico = semanasObs >= 3;

  // ---- o que é preciso guardar ----
  if (dias <= 0) {
    return { ...base, status: 'atrasada', rotulo: ROTULOS.atrasada, dias, chance: 0, sugeridoHoje: falta,
      necessario: { dia: falta, semana: falta, mes: falta }, ritmo: { semana: r2(mu), semanas: semanasObs },
      texto: `${dias === 0 ? 'O prazo é hoje' : `O prazo (${dm(meta.prazo)}) já passou`} e ainda faltam ${reais(falta)}. Para completar agora, guarde ${reais(falta)}.` };
  }
  const porDia = falta / dias;
  const necessario = { dia: r2(porDia), semana: r2(porDia * 7), mes: r2(porDia * 30) };

  // "guarde hoje": reparte o que falta pelas oportunidades de guardar até o prazo (no seu intervalo médio entre aportes; sem histórico, 1 por semana)
  let intervalo = 7;
  if (guardas.length >= 2) {
    const gaps = []; for (let i = 1; i < guardas.length; i++) gaps.push((guardas[i].d - guardas[i - 1].d) / DIA);
    intervalo = Math.min(30, Math.max(1, media(gaps)));
  }
  const oportunidades = Math.max(1, Math.floor(dias / intervalo) + 1);
  const sugeridoHoje = Math.min(falta, Math.ceil(falta / oportunidades));

  const semanas = dias / 7;
  const projecao = acumulado + mu * semanas;
  const faltaria = Math.max(0, r2(falta - mu * semanas));
  let chance = null;
  if (temHistorico) {
    const s = sigma * Math.sqrt(Math.max(semanas, 1));
    chance = mu <= 0 ? 0 : r2(1 - cdf((falta - mu * semanas) / s));
  }
  const dataNoRitmo = mu > 0 ? new Date(agora.getTime() + (falta / (mu / 7)) * DIA) : null;

  let status;
  if (!temHistorico) status = 'sem_historico';
  else if (chance >= 0.8) status = 'no_caminho';
  else if (chance >= 0.4) status = 'atencao';
  else status = 'risco';

  const linhas = [`Faltam ${reais(falta)} até ${dm(meta.prazo)} (${dias} dia${dias === 1 ? '' : 's'}).`,
    `Para chegar lá: ${reais(necessario.semana)} por semana (${reais(necessario.dia)} por dia). Sugestão para hoje: guarde ${reais(sugeridoHoje)}.`];
  if (temHistorico) {
    linhas.push(mu > 0
      ? `No seu ritmo (${reais(mu)} por semana, nas últimas ${semanasObs} semanas) você teria ${reais(Math.min(meta.valorAlvo, projecao))} no prazo${faltaria > 0 ? ` — faltariam ${reais(faltaria)}` : ' — dá certo'}.`
      : `Você não guardou nada nas últimas ${semanasObs} semanas: no ritmo atual não chega lá.`);
    linhas.push(`Chance de conseguir no prazo: ${Math.round(chance * 100)}%.`);
    if (faltaria > 0 && dataNoRitmo) linhas.push(`Se continuar assim, chegaria só em ${dm(dataNoRitmo)}/${String(dataNoRitmo.getFullYear()).slice(2)}.`);
  } else {
    linhas.push(guardas.length
      ? `Ainda tenho só ${semanasObs} semana(s) de aportes; com 3 semanas eu calculo a chance de dar certo.`
      : 'Ainda não há aportes: assim que você guardar por 3 semanas eu calculo a chance de dar certo.');
  }
  return { ...base, status, rotulo: ROTULOS[status], dias, chance, necessario, sugeridoHoje, ritmo: { semana: r2(mu), semanas: semanasObs },
    projecaoNoPrazo: r2(Math.min(meta.valorAlvo, projecao)), faltaria, dataNoRitmo, texto: linhas.join(' ') };
}

// ---------- Reservas de reposição (gás, galão de água...) ----------
/** Valor e data da próxima reposição de um item do estoque. */
function alvoReposicao(item, agora = new Date()) {
  const compras = (item.compras || []).filter((c) => c.valor > 0 && c.quantidade > 0).sort((a, b) => new Date(a.data) - new Date(b.data));
  if (!compras.length) return { erro: 'sem_preco' };
  const unit = compras[compras.length - 1].valor / compras[compras.length - 1].quantidade;
  const qtds = compras.map((c) => c.quantidade).sort((a, b) => a - b);
  const qtd = Math.max(1, qtds[Math.floor(qtds.length / 2)]);          // quantidade típica por compra
  const pv = previsaoEstoque(item, agora);
  if (!pv) return { erro: 'sem_previsao', valor: r2(unit * qtd) };
  return { valor: r2(unit * qtd), qtd, prazo: pv.fim, dias: Math.round(pv.dias), confianca: pv.conf, amostras: pv.n, zerado: !!pv.zerado };
}

/** Atualiza (em memória) as metas ligadas a itens: valor e prazo seguem o preço e a previsão do estoque. */
function ajustarReposicao(metas, itens, agora = new Date()) {
  const porId = new Map(itens.map((i) => [String(i._id), i]));
  const mudancas = [];
  const ajustadas = metas.map((m) => {
    if (!m.itemId) return m;
    const it = porId.get(String(m.itemId));
    if (!it) return m;
    const a = alvoReposicao(it, agora);
    if (a.erro && !a.valor) return m;
    const novo = { ...m, valorAlvo: a.valor ?? m.valorAlvo, prazo: a.prazo ?? m.prazo };
    const mudou = Math.abs(novo.valorAlvo - m.valorAlvo) > 0.005 || (a.prazo && inicioDoDia(a.prazo) - inicioDoDia(m.prazo || 0) !== 0);
    if (mudou) mudancas.push({ id: m._id, valorAlvo: novo.valorAlvo, prazo: novo.prazo });
    return novo;
  });
  return { metas: ajustadas, mudancas };
}

/** Itens que ainda não têm reserva e para os quais dá para criar uma. */
function sugestoesReposicao(itens, metas, agora = new Date()) {
  const comMeta = new Set(metas.filter((m) => m.itemId).map((m) => String(m.itemId)));
  return itens.filter((i) => !comMeta.has(String(i._id))).map((i) => {
    const a = alvoReposicao(i, agora);
    if (a.erro === 'sem_preco') return { itemId: String(i._id), nome: i.nome, possivel: false, texto: `Registre uma compra de ${i.nome} com o valor pago para eu saber quanto guardar.` };
    if (a.erro) return { itemId: String(i._id), nome: i.nome, possivel: false, valor: a.valor, texto: `Preciso de mais dados de consumo de ${i.nome} (toque em "Acabou 1" quando acabar uma unidade, ou informe quanto dura).` };
    return { itemId: String(i._id), nome: i.nome, possivel: true, valor: a.valor, prazo: a.prazo, dias: a.dias, confianca: a.confianca,
      texto: `${i.nome}: ${reais(a.valor)} para repor, previsto ${a.zerado ? 'agora (estoque zerado)' : `para ${dm(a.prazo)} (em ${a.dias} dias)`}.` };
  });
}

const PESO = { atrasada: 0, risco: 1, atencao: 2, sem_historico: 3, no_caminho: 4, sem_prazo: 5, concluida: 6 };

/** Plano de todas as metas + resumo. */
function planoGeral(metas, agora = new Date()) {
  const planos = metas.map((m) => planoMeta(m, agora)).sort((a, b) => (PESO[a.status] - PESO[b.status]) || ((a.dias ?? 9999) - (b.dias ?? 9999)));
  const ativos = planos.filter((p) => p.necessario);
  return {
    planos,
    resumo: {
      ativas: ativos.length,
      emRisco: planos.filter((p) => p.status === 'risco' || p.status === 'atrasada').length,
      semanaTotal: r2(ativos.reduce((s, p) => s + p.necessario.semana, 0)),
      mesTotal: r2(ativos.reduce((s, p) => s + p.necessario.mes, 0)),
      hojeTotal: r2(ativos.reduce((s, p) => s + p.sugeridoHoje, 0)),
    },
  };
}

module.exports = { planoMeta, planoGeral, alvoReposicao, ajustarReposicao, sugestoesReposicao, ROTULOS };
