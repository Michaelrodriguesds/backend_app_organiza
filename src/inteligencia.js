// =====================================================================
// inteligencia.js — o "assistente" do Organiza+.
//
// NÃO usa IA na nuvem nem serviço pago: são contas de estatística simples
// (médias, variação e probabilidade) feitas só com o que VOCÊ já registrou.
// Por isso é grátis, privado e explicável: cada sugestão diz em quê se baseou.
//
// Regra de ouro: tudo aqui é ESTIMATIVA, nunca certeza. Quanto mais registros,
// menor a variação e maior a "confiança" (baixa → média → alta).
// =====================================================================
const { DIA } = require('./util');

// ---------- ferramentas de estatística ----------
const media = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const mediana = (a) => {
  const o = [...a].sort((x, y) => x - y);
  const m = Math.floor(o.length / 2);
  return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
};
const desvio = (a) => {
  if (a.length < 2) return 0;
  const m = media(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};
const arred = (n) => Math.round(n * 100) / 100;

// Probabilidade acumulada da curva normal (aproximação clássica de Abramowitz-Stegun).
function cdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

// Confiança: depende de QUANTOS registros existem e de QUANTO eles variam (cv = desvio/média).
function confianca(n, cv) {
  if (n >= 5 && cv < 0.25) return 'alta';
  if (n >= 3 && cv < 0.5) return 'media';
  return 'baixa';
}
const faltam = (n) => Math.max(0, 5 - n); // registros que faltam para a confiança poder ser "alta"

const semAcento = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// "Internet - parcela 3/10" e "INTERNET" viram a mesma chave: "internet"
const chave = (t) => semAcento(t)
  .replace(/\b(parcela|pagamento|pgto|ref|referente|mes|fatura|conta|compra|boleto)\b/g, ' ')
  .replace(/[0-9\W_]+/g, ' ').replace(/\s+/g, ' ').trim();

const diasEntre = (a, b) => (new Date(b) - new Date(a)) / DIA;
const ndias = (n) => `${Math.round(n)} dia${Math.round(n) === 1 ? '' : 's'}`;
const quando = (dias) => {
  const d = Math.round(dias);
  if (d < -1) return `há ${-d} dias`;
  if (d === -1) return 'ontem';
  if (d === 0) return 'hoje';
  if (d === 1) return 'amanhã';
  return `em ${d} dias`;
};
const reais = (n) => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const PESO = { alta: 0, media: 1, info: 2 };

// =====================================================================
// 1) ESTOQUE (gás, água, ração...): quando vai acabar e com que chance
// =====================================================================
// Quando acaba o estoque de um item? (compartilhado com o plano de metas de reposição)
// Devolve null se não há dados suficientes. Com estoque zerado, "dias" = 0 (precisa agora).
function previsaoEstoque(it, agora) {
  if (it.quantidade <= 0) return { m: null, n: 0, fonte: 'estoque zerado', fim: agora, dias: 0, sigma: 0, chance7: 1, margem: 0, conf: 'alta', zerado: true };
  // durações reais (dias que cada unidade durou); se não houver, tenta deduzir das compras
  let dur = (it.historicoDuracao || []).filter((x) => x > 0);
  let fonte = 'seus registros de consumo';
  if (dur.length < 2) {
    const c = [...(it.compras || [])].sort((a, b) => new Date(a.data) - new Date(b.data));
    const deduzidas = [];
    for (let i = 1; i < c.length; i++) if (c[i - 1].quantidade > 0) deduzidas.push(diasEntre(c[i - 1].data, c[i].data) / c[i - 1].quantidade);
    if (deduzidas.length >= 2) { dur = deduzidas; fonte = 'o intervalo entre suas compras'; }
  }
  let m, s, n;
  if (dur.length >= 2) { dur = dur.slice(-6); m = media(dur); s = desvio(dur); n = dur.length; }
  else if (it.duracaoDias) { m = it.duracaoDias; s = 0.3 * m; n = dur.length; fonte = 'a sua estimativa inicial'; }
  else return null;
  if (!it.inicioUso) return null;
  const q = it.quantidade;
  const fim = new Date(new Date(it.inicioUso).getTime() + m * q * DIA);
  const dias = diasEntre(agora, fim);
  // incerteza do fim: cada unidade varia; somar q unidades => cresce com a raiz de q. Piso de 15%.
  const sigma = Math.max(s, 0.15 * m) * Math.sqrt(q);
  const chance7 = n >= 2 ? cdf((7 - dias) / sigma) : null;
  const margem = Math.max(1, Math.round(sigma));
  const cv = m ? s / m : 1;
  return { m, s, n, fonte, fim, dias, sigma, chance7, margem, conf: n >= 2 ? confianca(n, cv) : 'baixa' };
}

function insightsEstoque(itens, agora) {
  const saida = [];
  for (const it of itens) {
    const id = `estoque:${it._id}`;
    if (it.quantidade <= 0) {
      saida.push({ id, tipo: 'estoque', prioridade: 'alta', confianca: 'alta', amostras: 0, faltam: 0, ref: String(it._id),
        titulo: `${it.nome} acabou`, texto: 'O estoque está zerado. Hora de comprar.', dias: 0, chance7: 1, destino: 'casa' });
      continue;
    }
    const pv = previsaoEstoque(it, agora);
    if (!pv) continue; // sem dados (ou sem início de uso): nada a prever
    const { m, n, fonte, fim, dias, chance7, margem, conf } = pv;

    if (dias > 60) continue; // longe demais para ser útil
    const prioridade = dias <= 7 ? 'alta' : dias <= 14 ? 'media' : 'info';
    const faixa = `entre ${Math.max(0, Math.round(dias - margem))} e ${Math.round(dias + margem)} dias`;
    const pct = chance7 == null ? '' : ` Chance de acabar nos próximos 7 dias: ${Math.round(chance7 * 100)}%.`;
    saida.push({
      id, tipo: 'estoque', prioridade, confianca: conf, amostras: n, faltam: faltam(n), ref: String(it._id), destino: 'casa',
      titulo: dias < 0 ? `${it.nome} deve ter acabado` : `${it.nome} deve acabar ${quando(dias)}`,
      texto: `Estimativa ${faixa}. Cada ${it.unidade || 'unidade'} dura em média ${ndias(m)} (baseado em ${fonte}).${pct}`,
      dias: Math.round(dias), chance7: chance7 == null ? null : arred(chance7), quando: fim,
    });
  }

  // preço: subiu desde a compra anterior?
  for (const it of itens) {
    const c = (it.compras || []).filter((x) => x.valor > 0 && x.quantidade > 0).sort((a, b) => new Date(a.data) - new Date(b.data));
    if (c.length < 2) continue;
    const ult = c[c.length - 1].valor / c[c.length - 1].quantidade;
    const ant = c[c.length - 2].valor / c[c.length - 2].quantidade;
    if (ant > 0 && ult / ant >= 1.1) {
      saida.push({ id: `preco:${it._id}`, tipo: 'preco', prioridade: 'info', confianca: 'alta', amostras: c.length, faltam: 0, ref: String(it._id), destino: 'casa',
        titulo: `${it.nome} ficou ${Math.round((ult / ant - 1) * 100)}% mais caro`,
        texto: `Na última compra você pagou ${reais(ult)} por unidade; antes eram ${reais(ant)}. Vale comparar preços antes da próxima.`, dias: null });
    }
  }
  return saida;
}

// =====================================================================
// 2) CONTAS QUE SE REPETEM (internet, luz, aluguel...): quando vence e quanto
// =====================================================================
const IGNORAR_ORIGEM = ['manutencao', 'estoque', 'pix_estorno'];

function contasRecorrentes(movs) {
  const grupos = {};
  for (const m of movs) {
    if (!['despesa', 'a_pagar'].includes(m.tipo)) continue;
    if (m.origem && IGNORAR_ORIGEM.includes(m.origem.tipo)) continue;
    const k = chave(m.descricao);
    if (k.length < 3) continue;
    (grupos[k] = grupos[k] || []).push(m);
  }
  const lista = [];
  for (const [k, g] of Object.entries(grupos)) {
    g.sort((a, b) => new Date(a.data) - new Date(b.data));
    // uma ocorrência por mês (se lançou 2x no mesmo mês, fica a última)
    const porMes = new Map();
    for (const m of g) { const d = new Date(m.data); porMes.set(`${d.getFullYear()}-${d.getMonth()}`, m); }
    const o = [...porMes.values()];
    if (o.length < 3) continue;
    const intervalos = [];
    for (let i = 1; i < o.length; i++) intervalos.push(diasEntre(o[i - 1].data, o[i].data));
    if (mediana(intervalos) < 25 || mediana(intervalos) > 35) continue; // só contas mensais
    const dias = o.map((m) => new Date(m.data).getDate());
    const valores = o.slice(-6).map((m) => m.valor);
    lista.push({ chave: k, nome: o[o.length - 1].descricao.replace(/\s*[-–]?\s*parcela.*$/i, '').trim() || k, ocorrencias: o,
      diaTipico: Math.round(mediana(dias)), desvioDia: desvio(dias), valorTipico: mediana(valores), cvValor: media(valores) ? desvio(valores) / media(valores) : 0 });
  }
  return lista;
}

function insightsContas(movs, agora) {
  const saida = [];
  const mesAtual = `${agora.getFullYear()}-${agora.getMonth()}`;
  for (const c of contasRecorrentes(movs)) {
    const ult = c.ocorrencias[c.ocorrencias.length - 1];
    const dUlt = new Date(ult.data);
    const n = c.ocorrencias.length;
    const conf = confianca(n, c.desvioDia / 15);
    const base = { tipo: 'conta', confianca: conf, amostras: n, faltam: faltam(n), ref: c.chave, destino: 'financas' };

    // já existe lançamento (pago ou a pagar) deste mês?
    const temNoMes = `${dUlt.getFullYear()}-${dUlt.getMonth()}` === mesAtual;
    const mesAlvo = temNoMes ? new Date(agora.getFullYear(), agora.getMonth() + 1, 1) : new Date(agora.getFullYear(), agora.getMonth(), 1);
    const ultimoDia = new Date(mesAlvo.getFullYear(), mesAlvo.getMonth() + 1, 0).getDate();
    const esperado = new Date(mesAlvo.getFullYear(), mesAlvo.getMonth(), Math.min(c.diaTipico, ultimoDia), 12);
    const dias = diasEntre(agora, esperado);

    // aumento de valor (a última ficou bem acima do normal anterior)
    const anteriores = c.ocorrencias.slice(-7, -1).map((m) => m.valor);
    if (anteriores.length >= 2 && mediana(anteriores) > 0 && ult.valor >= mediana(anteriores) * 1.15) {
      saida.push({ ...base, id: `aumento:${c.chave}`, prioridade: 'info', dias: null,
        titulo: `${c.nome} veio ${Math.round((ult.valor / mediana(anteriores) - 1) * 100)}% mais cara`,
        texto: `Último valor: ${reais(ult.valor)}. O normal era ${reais(mediana(anteriores))}. Confira se houve reajuste ou cobrança extra.` });
    }

    if (temNoMes && !(ult.tipo === 'a_pagar' && !ult.pago)) {
      // já lançada e (se era "a pagar") paga: só avisa a próxima se estiver perto
      if (dias > 10) continue;
    } else if (temNoMes) {
      continue; // já está como "a pagar" neste mês: o app já avisa pelo vencimento
    }
    if (dias < -15 || dias > 10) continue; // até 15 dias depois do esperado ainda avisa que esqueceu
    const atrasado = dias < -2 && !temNoMes;
    saida.push({ ...base, id: `conta:${c.chave}:${mesAlvo.getMonth()}`,
      prioridade: atrasado ? 'media' : dias <= 3 ? 'media' : 'info', dias: Math.round(dias), quando: esperado,
      titulo: atrasado ? `${c.nome}: ainda não registrada neste mês` : `${c.nome} costuma vencer ${quando(dias)}`,
      texto: `Você costuma pagar por volta do dia ${c.diaTipico}, valor típico ${reais(c.valorTipico)} (${n} meses registrados). `
        + (temNoMes ? 'Ainda não está lançada para o próximo mês.' : 'Não há lançamento neste mês ainda.'), valor: arred(c.valorTipico) });
  }
  return saida;
}

// =====================================================================
// 3) VEÍCULOS: troca de óleo, pneus, revisão... pelo seu próprio ritmo
// =====================================================================
function insightsVeiculos(veiculos, mans, agora) {
  const saida = [];
  for (const v of veiculos) {
    const doVeic = mans.filter((m) => String(m.veiculoId) === String(v._id));
    // km por dia do veículo: da primeira à última manutenção com km informado
    const comKm = doVeic.filter((m) => m.km > 0).sort((a, b) => new Date(a.data) - new Date(b.data));
    let kmDia = null;
    if (comKm.length >= 2) {
      const span = diasEntre(comKm[0].data, comKm[comKm.length - 1].data);
      const kms = comKm[comKm.length - 1].km - comKm[0].km;
      if (span >= 30 && kms > 0) kmDia = kms / span;
    }
    const grupos = {};
    for (const m of doVeic) { const k = chave(m.descricao); if (k.length >= 3) (grupos[k] = grupos[k] || []).push(m); }

    for (const [k, g] of Object.entries(grupos)) {
      g.sort((a, b) => new Date(a.data) - new Date(b.data));
      if (g.length < 2) continue;
      const ult = g[g.length - 1];
      if (ult.proximaData || ult.proximoKm) continue; // você já agendou: o app avisa pelo agendamento
      const intDias = [];
      const intKm = [];
      for (let i = 1; i < g.length; i++) {
        intDias.push(diasEntre(g[i - 1].data, g[i].data));
        if (g[i].km > 0 && g[i - 1].km > 0 && g[i].km > g[i - 1].km) intKm.push(g[i].km - g[i - 1].km);
      }
      const mDias = media(intDias);
      const cv = mDias ? desvio(intDias) / mDias : 1;
      let dias = diasEntre(agora, new Date(new Date(ult.data).getTime() + mDias * DIA));
      let porKm = '';
      if (intKm.length >= 1 && ult.km > 0 && v.km > 0) {
        const mKm = media(intKm);
        const kmRestante = ult.km + mKm - v.km;
        porKm = ` e cerca de ${Math.round(mKm).toLocaleString('pt-BR')} km`;
        if (kmDia) dias = Math.min(dias, kmRestante / kmDia);
        else if (kmRestante <= 0) dias = Math.min(dias, 0);
      }
      if (dias > 60) continue;
      const n = g.length - 1; // quantos intervalos observados
      const sigma = Math.max(desvio(intDias), 0.15 * mDias);
      const nome = ult.descricao;
      saida.push({ id: `veiculo:${v._id}:${k}`, tipo: 'veiculo', ref: String(v._id), destino: 'veiculos',
        prioridade: dias <= 0 ? 'alta' : dias <= 14 ? 'media' : 'info', confianca: confianca(n, cv), amostras: n, faltam: faltam(n),
        titulo: dias <= 0 ? `${nome} (${v.modelo}): já passou do seu intervalo normal` : `${nome} (${v.modelo}) deve ser feita ${quando(dias)}`,
        texto: `Você costuma fazer a cada ${ndias(mDias)}${porKm}. A última foi há ${ndias(diasEntre(ult.data, agora))}`
          + `${ult.km ? ` (${ult.km.toLocaleString('pt-BR')} km)` : ''}. Estimativa ± ${ndias(Math.max(1, sigma))}.`,
        dias: Math.round(dias), quando: new Date(agora.getTime() + dias * DIA) });
    }
  }
  return saida;
}

// =====================================================================
// 4) METAS: no ritmo atual, quando você chega lá?
// =====================================================================
function insightsMetas(metas, agora) {
  const { planoMeta } = require('./planoMetas'); // (carregado aqui para evitar dependência circular)
  const saida = [];
  for (const m of metas) {
    const p = planoMeta(m, agora);
    if (p.status === 'concluida' || p.status === 'sem_prazo') continue;
    const base = { id: `meta:${p.id}`, tipo: 'meta', ref: p.id, destino: 'plano', amostras: (m.aportes || []).length, faltam: 0, dias: p.dias,
      confianca: p.status === 'sem_historico' ? 'baixa' : p.ritmo && p.ritmo.semanas >= 6 ? 'alta' : 'media', chance: p.chance };
    const nome = p.reposicao ? `Reserva: ${m.nome}` : m.nome;
    if (p.status === 'atrasada') saida.push({ ...base, prioridade: 'alta', titulo: `${nome}: prazo chegou e faltam ${reais(p.falta)}`, texto: p.texto });
    else if (p.status === 'risco') saida.push({ ...base, prioridade: p.dias <= 14 ? 'alta' : 'media', titulo: `${nome}: dificilmente fecha no prazo (chance ${Math.round(p.chance * 100)}%)`, texto: p.texto });
    else if (p.status === 'atencao') saida.push({ ...base, prioridade: 'media', titulo: `${nome}: no limite (chance ${Math.round(p.chance * 100)}%)`, texto: p.texto });
    else if (p.dias <= 14) saida.push({ ...base, prioridade: p.dias <= 7 ? 'media' : 'info', titulo: `${nome}: guarde ${reais(p.sugeridoHoje)} hoje`, texto: p.texto });
  }
  return saida;
}

// =====================================================================
// 5) DINHEIRO: quantos dias o saldo aguenta, ritmo de gastos e sobra do mês
// =====================================================================
function insightsDinheiro(movs, saldoLivre, agora, fixasMes) {
  const saida = [];
  const reais_ = movs.filter((m) => m.pago !== false && !(m.origem && m.origem.tipo === 'pix_estorno'));
  const gastos = reais_.filter((m) => m.tipo === 'despesa' || m.tipo === 'a_pagar');
  const ganhos = reais_.filter((m) => m.tipo === 'receita' || m.tipo === 'a_receber');
  const resumo = { coberturaDias: null, sobraMedia: null, fixasMes: arred(fixasMes || 0), gastoMedioMes: null };

  // ritmo diário: média dos últimos 90 dias (precisa de pelo menos 14 dias de histórico)
  const ini90 = new Date(agora.getTime() - 90 * DIA);
  const g90 = gastos.filter((m) => new Date(m.data) >= ini90 && new Date(m.data) <= agora);
  const primeira = movs.length ? Math.min(...movs.map((m) => +new Date(m.data))) : +agora;
  const janela = Math.min(90, (+agora - primeira) / DIA);
  if (janela >= 14 && g90.length >= 5) {
    const porDia = g90.reduce((s, m) => s + m.valor, 0) / janela;
    resumo.gastoMedioMes = arred(porDia * 30);
    if (porDia > 0 && saldoLivre > 0) {
      const cobertura = saldoLivre / porDia;
      resumo.coberturaDias = Math.round(cobertura);
      saida.push({ id: 'caixa:cobertura', tipo: 'caixa', destino: 'carteira', confianca: janela >= 60 ? 'media' : 'baixa', amostras: g90.length, faltam: 0,
        prioridade: cobertura < 30 ? 'alta' : cobertura < 60 ? 'media' : 'info', dias: Math.round(cobertura),
        titulo: `Seu dinheiro livre cobre ~${Math.round(cobertura)} dias de gastos`,
        texto: `No seu ritmo dos últimos ${Math.round(janela)} dias (${reais(porDia)} por dia), o saldo livre de ${reais(saldoLivre)} dura ${Math.round(cobertura)} dias, sem novas entradas.`
          + (cobertura < 30 ? ' É pouco: vale segurar gastos que não são essenciais.' : cobertura >= 90 ? ' Boa folga: dá para pensar em reforçar suas metas.' : '') });
    }
  }

  // projeção do mês: no ritmo de agora, quanto fecha o mês?
  const diaMes = agora.getDate();
  const diasNoMes = new Date(agora.getFullYear(), agora.getMonth() + 1, 0).getDate();
  const doMes = (a, mes, ano) => a.filter((m) => { const d = new Date(m.data); return d.getMonth() === mes && d.getFullYear() === ano; });
  const gastoAtual = doMes(gastos, agora.getMonth(), agora.getFullYear()).reduce((s, m) => s + m.valor, 0);
  const totais = [];
  const sobras = [];
  for (let i = 1; i <= 3; i++) {
    const d = new Date(agora.getFullYear(), agora.getMonth() - i, 1);
    if (+d + 28 * DIA < primeira) continue; // mês anterior ao primeiro registro
    const g = doMes(gastos, d.getMonth(), d.getFullYear()).reduce((s, m) => s + m.valor, 0);
    const r = doMes(ganhos, d.getMonth(), d.getFullYear()).reduce((s, m) => s + m.valor, 0);
    if (g > 0) totais.push(g);
    if (g > 0 || r > 0) sobras.push(r - g);
  }
  if (totais.length >= 1 && diaMes >= 7) {
    const projecao = (gastoAtual / diaMes) * diasNoMes;
    const mediaAnt = media(totais);
    if (projecao >= mediaAnt * 1.15 && projecao - mediaAnt >= 50) {
      saida.push({ id: 'gasto:ritmo', tipo: 'gasto', destino: 'relatorios', confianca: totais.length >= 3 ? 'media' : 'baixa', amostras: totais.length, faltam: faltam(totais.length),
        prioridade: projecao >= mediaAnt * 1.3 ? 'media' : 'info', dias: null,
        titulo: `Gastos deste mês estão ${Math.round((projecao / mediaAnt - 1) * 100)}% acima do normal`,
        texto: `Até hoje você gastou ${reais(gastoAtual)}. Nesse ritmo o mês fecha em cerca de ${reais(projecao)}; a média dos ${totais.length} mês(es) anterior(es) é ${reais(mediaAnt)}.` });
    }
  }
  if (sobras.length >= 2) {
    const sobra = media(sobras);
    resumo.sobraMedia = arred(sobra);
    if (sobra > 0) {
      saida.push({ id: 'caixa:sobra', tipo: 'caixa', destino: 'metas', confianca: sobras.length >= 3 ? 'media' : 'baixa', amostras: sobras.length, faltam: faltam(sobras.length),
        prioridade: 'info', dias: null, titulo: `Sobra média de ${reais(sobra)} por mês`,
        texto: `Nos últimos ${sobras.length} meses entrou mais do que saiu. Se separar 20% disso (${reais(sobra * 0.2)} por mês) num objetivo, em 12 meses são ${reais(sobra * 0.2 * 12)}. Isto é organização, não recomendação de investimento.` });
    } else {
      saida.push({ id: 'caixa:sobra', tipo: 'caixa', destino: 'relatorios', confianca: sobras.length >= 3 ? 'media' : 'baixa', amostras: sobras.length, faltam: faltam(sobras.length),
        prioridade: 'media', dias: null, titulo: `Nos últimos meses saiu ${reais(-sobra)} a mais do que entrou, em média`,
        texto: 'Isso consome o saldo todo mês. Veja em Relatórios onde dá para cortar primeiro.' });
    }
  }
  return { saida, resumo };
}

// =====================================================================
// JUNTA TUDO
// =====================================================================
// Corridas: o que esperar de HOJE, com base no seu histórico (só quando há diferença clara).
function insightsCorridas(c) {
  if (!c || c.vazio || !c.hoje || c.hoje.previsto == null || c.hoje.jaRegistrado != null) return [];
  const h = c.hoje;
  if (h.tendencia === 'neutro' || h.confianca === 'baixa') return [];
  const bom = h.tendencia === 'bom';
  return [{ id: 'corridas:hoje', tipo: 'corridas', destino: 'corridas', prioridade: 'info', confianca: h.confianca, amostras: c.diasRodados, faltam: 0, dias: 0,
    titulo: bom ? `Hoje (${h.diaSemana}) costuma ser um bom dia para rodar` : `Hoje (${h.diaSemana}) costuma render menos`,
    texto: `Seus dias assim rendem em média ${reais(h.previsto)}; sua média geral é ${reais(c.resumo.mediaDia)}. ${h.especial ? h.especial + '. ' : ''}É uma tendência dos seus registros, não garantia.` }];
}

function gerar({ itens = [], movs = [], veiculos = [], mans = [], metas = [], saldoLivre = 0, corridas = null, recorrentes = [] }, agora = new Date()) {
  const { ajustarReposicao } = require('./planoMetas');
  metas = ajustarReposicao(metas, itens, agora).metas; // reservas de reposição seguem preço e previsão do estoque
  const contas = insightsContas(movs, agora);
  const fixasMes = contasRecorrentes(movs).reduce((s, c) => s + c.valorTipico, 0);
  const din = insightsDinheiro(movs, saldoLivre, agora, fixasMes);
  const todas = [
    ...insightsEstoque(itens, agora), ...contas, ...insightsVeiculos(veiculos, mans, agora),
    ...insightsMetas(metas, agora), ...require('./recorrentes').insightsRecorrentes(recorrentes), ...din.saida, ...insightsCorridas(corridas),
  ];
  todas.sort((a, b) => (PESO[a.prioridade] - PESO[b.prioridade]) || ((a.dias ?? 9999) - (b.dias ?? 9999)));
  const dados = itens.length + movs.length + mans.length;
  return { insights: todas, resumo: din.resumo, registros: dados, gerado: agora };
}

module.exports = { previsaoEstoque, gerar, cdf, chave, confianca, contasRecorrentes, insightsEstoque, insightsContas, insightsVeiculos, insightsMetas, insightsDinheiro };
