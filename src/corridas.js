// =====================================================================
// corridas.js — análise do seu rendimento de aplicativo (Uber/99...).
//
// Entrada: as RECEITAS que você lança como "valor limpo do dia".
// Saída: melhor/pior dia da semana, mês, semana do mês, efeito de feriados,
// o que esperar de hoje e dos próximos dias e a projeção do mês.
//
// Como ler os números (honestidade estatística):
//  • Dia SEM lançamento conta como folga: as médias são "por dia rodado".
//  • "Bom/ruim" só aparece quando a diferença é maior que a variação normal
//    dos seus próprios dias (senão fica "sem diferença clara").
//  • Poucos dias = confiança baixa. Com o tempo o quadro fica mais nítido.
// Tudo calculado aqui, só com os seus dados — sem IA externa e sem custo.
// =====================================================================
const { chave } = require('./inteligencia');
const { classificarDia, proximosFeriados, chaveDia, somarDias } = require('./feriados');

const NOMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const PALAVRAS = /uber|corrida|99|diaria|diária|rodei|gigu|indrive|motorista|app/;

const media = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const mediana = (a) => { if (!a.length) return 0; const o = [...a].sort((x, y) => x - y); const m = Math.floor(o.length / 2); return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2; };
const desvio = (a) => { if (a.length < 2) return 0; const m = media(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const r2 = (n) => Math.round(n * 100) / 100;
const meioDia = (chaveStr) => { const [y, m, d] = chaveStr.split('-').map(Number); return new Date(y, m - 1, d, 12); };

// ---------- Quais receitas são "do aplicativo"? ----------
function candidatos(movs) {
  const g = new Map();
  for (const m of movs) {
    if (m.tipo !== 'receita' || m.pago === false) continue;
    const k = chave(m.descricao);
    if (k.length < 2) continue;
    const x = g.get(k) || { chave: k, nomes: {}, n: 0, total: 0, ultimo: null };
    x.n++; x.total += m.valor; x.nomes[m.descricao] = (x.nomes[m.descricao] || 0) + 1;
    if (!x.ultimo || new Date(m.data) > x.ultimo) x.ultimo = new Date(m.data);
    g.set(k, x);
  }
  return [...g.values()].filter((x) => x.n >= 3).map((x) => ({
    chave: x.chave, nome: Object.entries(x.nomes).sort((a, b) => b[1] - a[1])[0][0], n: x.n, total: r2(x.total), ultimo: x.ultimo,
    sugerido: PALAVRAS.test(x.chave),
  })).sort((a, b) => (b.sugerido - a.sugerido) || (b.n - a.n));
}

// ---------- Soma por dia ----------
function diasDe(movs, chaves) {
  const set = new Set(chaves);
  const mapa = new Map();
  for (const m of movs) {
    if (m.tipo !== 'receita' || m.pago === false || !set.has(chave(m.descricao))) continue;
    const k = chaveDia(new Date(m.data));
    mapa.set(k, (mapa.get(k) || 0) + m.valor);
  }
  return [...mapa.entries()].map(([data, valor]) => ({ data, valor: r2(valor) })).sort((a, b) => a.data.localeCompare(b.data));
}

// Compara um grupo de dias com a média geral e diz se é "bom", "ruim" ou "sem diferença clara".
function avaliar(valores, mediaGeral) {
  const n = valores.length;
  const m = media(valores);
  const base = { n, media: r2(m), mediana: r2(mediana(valores)), total: r2(valores.reduce((s, x) => s + x, 0)),
    vsMedia: mediaGeral ? r2((m / mediaGeral - 1) * 100) : null, tendencia: 'neutro', confianca: 'baixa' };
  if (n < 3 || !mediaGeral) return base;
  const se = desvio(valores) / Math.sqrt(n);
  const dif = m - mediaGeral;
  const pct = dif / mediaGeral;
  if (pct >= 0.1 && dif > se) base.tendencia = 'bom';
  else if (pct <= -0.1 && -dif > se) base.tendencia = 'ruim';
  base.confianca = n >= 8 && Math.abs(dif) > 2 * se ? 'alta' : n >= 4 && Math.abs(dif) > se ? 'media' : 'baixa';
  if (base.tendencia === 'neutro') base.confianca = n >= 8 ? 'media' : 'baixa';
  return base;
}

const semanaDoMes = (d) => Math.min(5, Math.ceil(d.getDate() / 7));

function analisar(dias, agora = new Date(), opts = {}) {
  const hoje = chaveDia(agora);
  const passados = dias.filter((d) => d.data <= hoje);
  const out = { diasRodados: passados.length, avisos: [] };
  if (!passados.length) { out.vazio = true; return out; }

  const valores = passados.map((d) => d.valor);
  const mediaGeral = media(valores);
  const melhor = passados.reduce((a, b) => (b.valor > a.valor ? b : a));
  const pior = passados.reduce((a, b) => (b.valor < a.valor ? b : a));
  const primeira = passados[0].data;
  const ultima = passados[passados.length - 1].data;
  const oito = chaveDia(somarDias(agora, -56));
  const ultimas8 = passados.filter((d) => d.data > oito);
  const ritmo = r2(ultimas8.length / 8); // dias rodados por semana (últimas 8 semanas)

  out.resumo = { total: r2(valores.reduce((s, x) => s + x, 0)), mediaDia: r2(mediaGeral), mediana: r2(mediana(valores)), melhorDia: melhor, piorDia: pior,
    primeira, ultima, diasPorSemana: ritmo, mediaDiaRecente: r2(media(ultimas8.map((d) => d.valor))) };

  // ----- dia da semana -----
  const nomesPorDia = [...Array(7)].map(() => []);
  for (const d of passados) nomesPorDia[meioDia(d.data).getDay()].push(d.valor);
  const ocorrencias = [...Array(7)].map(() => 0); // quantos "sábados" etc. existiram no período
  for (let t = meioDia(primeira); chaveDia(t) <= hoje; t = somarDias(t, 1)) ocorrencias[t.getDay()]++;
  out.semana = nomesPorDia.map((v, i) => ({ dia: i, nome: NOMES[i], ...avaliar(v, mediaGeral), frequencia: ocorrencias[i] ? r2(v.length / ocorrencias[i]) : 0 }));

  // ----- mês (só meses fechados entram em melhor/pior) -----
  const porMes = new Map();
  for (const d of passados) { const k = d.data.slice(0, 7); (porMes.get(k) || porMes.set(k, []).get(k)).push(d.valor); }
  const mesAtual = hoje.slice(0, 7);
  out.meses = [...porMes.entries()].sort().map(([mes, v]) => ({ mes, dias: v.length, total: r2(v.reduce((s, x) => s + x, 0)), mediaDia: r2(media(v)), atual: mes === mesAtual }));
  const fechados = out.meses.filter((m) => !m.atual && m.mes !== primeira.slice(0, 7)); // o 1º mês pode estar incompleto
  if (fechados.length >= 2) {
    out.melhorMes = fechados.reduce((a, b) => (b.total > a.total ? b : a));
    out.piorMes = fechados.reduce((a, b) => (b.total < a.total ? b : a));
  }

  // ----- semana do mês (1ª = dias 1-7 ... 5ª = 29+) -----
  const sm = [[], [], [], [], []];
  for (const d of passados) sm[semanaDoMes(meioDia(d.data)) - 1].push(d.valor);
  out.semanaDoMes = sm.map((v, i) => ({ semana: i + 1, ...avaliar(v, mediaGeral) }));

  // ----- feriados, vésperas e emendas (comparados com o mesmo dia da semana) -----
  const normaisPorDow = [...Array(7)].map(() => []);
  const grupos = { feriado: [], vespera: [], emenda: [], normal: [] };
  const lista = [];
  for (const d of passados) {
    const dt = meioDia(d.data);
    const c = classificarDia(dt);
    grupos[c.tipo].push(d.valor);
    if (c.tipo === 'normal') normaisPorDow[dt.getDay()].push(d.valor);
    else lista.push({ data: d.data, nome: c.nome, tipo: c.tipo, valor: d.valor });
  }
  const mediaNormal = media(grupos.normal);
  const fator = (tipo) => { // quanto o dia especial rende em relação a um dia normal da MESMA semana
    const razoes = [];
    for (const l of lista.filter((x) => x.tipo === tipo)) {
      const ref = normaisPorDow[meioDia(l.data).getDay()];
      if (ref.length >= 2 && media(ref) > 0) razoes.push(l.valor / media(ref));
    }
    return razoes.length >= 2 ? { fator: r2(media(razoes)), n: razoes.length } : null;
  };
  out.feriados = {
    normal: { n: grupos.normal.length, media: r2(mediaNormal) },
    feriado: { n: grupos.feriado.length, media: r2(media(grupos.feriado)), ...(fator('feriado') || {}) },
    vespera: { n: grupos.vespera.length, media: r2(media(grupos.vespera)), ...(fator('vespera') || {}) },
    emenda: { n: grupos.emenda.length, media: r2(media(grupos.emenda)), ...(fator('emenda') || {}) },
    registros: lista.slice(-12).reverse(),
  };

  // ----- hoje e próximos 7 dias -----
  const fatores = { feriado: fator('feriado'), vespera: fator('vespera'), emenda: fator('emenda') };
  out.proximos = [];
  for (let i = 0; i < 7; i++) {
    const dt = somarDias(agora, i);
    const w = out.semana[dt.getDay()];
    const c = classificarDia(dt);
    let previsto = w.n >= 2 ? w.media : null;
    let motivo = previsto == null ? 'poucos dias rodados neste dia da semana' : `média das suas ${w.nome}s`;
    const ft = c.tipo !== 'normal' ? fatores[c.tipo] : null;
    if (previsto != null && ft) { previsto = r2(previsto * Math.min(1.5, Math.max(0.5, ft.fator))); motivo += `, ajustada pelo efeito de ${c.tipo === 'feriado' ? 'feriados' : c.tipo === 'vespera' ? 'vésperas' : 'emendas'} nos seus dados`; }
    else if (c.tipo !== 'normal') motivo += `; ${c.nome} (ainda sem dados seus de ${c.tipo === 'feriado' ? 'feriados' : c.tipo === 'vespera' ? 'vésperas' : 'emendas'} para comparar)`;
    // sem ajuste de feriado: vale o veredito já testado do dia da semana; com ajuste: só a razão com a média
    let tend = ft ? 'neutro' : w.tendencia;
    if (ft && previsto != null && mediaGeral) { const r = previsto / mediaGeral; tend = r >= 1.1 ? 'bom' : r <= 0.9 ? 'ruim' : 'neutro'; }
    out.proximos.push({ data: chaveDia(dt), diaSemana: NOMES[dt.getDay()], especial: c.tipo === 'normal' ? null : c.nome, previsto: previsto == null ? null : r2(previsto),
      tendencia: tend, confianca: ft ? 'baixa' : w.confianca, motivo, jaRegistrado: (passados.find((d) => d.data === chaveDia(dt)) || {}).valor ?? null });
  }
  out.hoje = out.proximos[0];

  // ----- próximos feriados e o que seus dados já mostram -----
  out.proximosFeriados = proximosFeriados(agora, 45).filter((f) => f.diasAte > 0 || true).map((f) => ({ ...f,
    seusDados: fatores.feriado ? { fator: fatores.feriado.fator, n: fatores.feriado.n } : null }));

  // ----- projeção do mês -----
  const [ano, mes] = [agora.getFullYear(), agora.getMonth()];
  const diasNoMes = new Date(ano, mes + 1, 0).getDate();
  const doMes = passados.filter((d) => d.data.slice(0, 7) === mesAtual);
  const acumulado = doMes.reduce((s, d) => s + d.valor, 0);
  const restantes = diasNoMes - agora.getDate();
  const mediaRef = ultimas8.length >= 4 ? media(ultimas8.map((d) => d.valor)) : mediaGeral;
  const projecao = acumulado + (restantes / 7) * ritmo * mediaRef;
  out.mes = { acumulado: r2(acumulado), diasRodados: doMes.length, restantes, projecao: r2(projecao), confianca: passados.length >= 30 ? 'media' : 'baixa' };
  if (opts.metaMes > 0) {
    const falta = Math.max(0, opts.metaMes - acumulado);
    const diasDeTrabalho = (restantes / 7) * ritmo;
    out.mes.meta = { valor: opts.metaMes, falta: r2(falta), porDiaRodado: diasDeTrabalho >= 1 ? r2(falta / diasDeTrabalho) : null, diasDeTrabalhoEstimados: Math.round(diasDeTrabalho * 10) / 10,
      atingida: acumulado >= opts.metaMes };
  }

  if (passados.length < 14) out.avisos.push('Ainda são poucos dias registrados. As previsões ficam bem mais confiáveis a partir de ~30 dias (4 a 5 de cada dia da semana).');
  out.avisos.push('Dia sem lançamento é tratado como folga: as médias são por dia rodado.');
  return out;
}

module.exports = { analisar, candidatos, diasDe, avaliar, NOMES };
