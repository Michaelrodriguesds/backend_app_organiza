// =====================================================================
// painel.js — as rotas que CRUZAM dados de várias áreas:
//   /api/dashboard   -> tela inicial (saldo, projeção, alertas)
//   /api/agenda      -> tudo que tem data, em ordem
//   /api/relatorios  -> totais por mês, categoria, veículo, evento
//   /api/busca       -> procura uma palavra em todo o app
// Aqui está a ideia central do app: registrar UMA vez e enxergar em tudo.
// =====================================================================
const express = require('express');
const M = require('../models');
const { auth } = require('../middleware');
const { wrap, diasAte, ehEntrada, soma, reais } = require('../util');
const { comPrevisao } = require('../estoque');

const router = express.Router();
router.use(auth);

// ---------------------------------------------------------------------
// Textos e níveis de prioridade
// ---------------------------------------------------------------------
function textoDias(dias) {
  if (dias < 0) return `Atrasado há ${-dias} dia(s)`;
  if (dias === 0) return 'Hoje';
  if (dias === 1) return 'Amanhã';
  return `Em ${dias} dias`;
}

// Define a urgência de um item conforme o tipo e quantos dias faltam.
// urgente = vermelho | atencao = laranja | info = azul | futuro = não alerta
function nivelPor(tipo, dias, janela) {
  if (tipo === 'conta' || tipo === 'divida') {
    if (dias <= 2) return 'urgente';
    return dias <= janela ? 'atencao' : 'futuro';
  }
  if (tipo === 'manutencao') {
    if (dias < 0) return 'urgente';
    return dias <= Math.max(janela, 15) ? 'atencao' : 'futuro'; // manutenção avisa com mais antecedência
  }
  if (tipo === 'estoque') {
    if (dias < 0) return 'urgente';
    return dias <= janela ? 'atencao' : 'futuro';
  }
  if (tipo === 'lembrete') return dias <= 0 ? 'atencao' : dias <= janela ? 'info' : 'futuro';
  return dias <= janela ? 'info' : 'futuro'; // receber, evento, meta
}

const ordemNivel = { urgente: 0, atencao: 1, info: 2, futuro: 3 };
const porPrioridade = (a, b) =>
  ordemNivel[a.nivel] - ordemNivel[b.nivel] || (a.dias ?? -999) - (b.dias ?? -999) || (b.valor || 0) - (a.valor || 0);

// ---------------------------------------------------------------------
// montarAgenda: junta num só lugar tudo que tem data.
// Devolve { itens (com data), semData (alertas sem data, ex.: último botijão) }
// ---------------------------------------------------------------------
async function montarAgenda(user, limiteDias) {
  const uid = user._id;
  const janela = user.config?.lembreteDias || 7;
  const itens = [];
  const semData = [];
  const filtro = { userId: uid, excluidoEm: null };

  const [movs, dividas, mans, veiculos, eventos, lembretes, estoque, metas] = await Promise.all([
    M.Movimentacao.find({ ...filtro, pago: false, tipo: { $in: ['a_pagar', 'a_receber'] } }).lean(),
    M.Divida.find(filtro).lean(),
    M.Manutencao.find(filtro).sort({ data: -1 }).lean(),
    M.Veiculo.find(filtro).lean(),
    M.Evento.find(filtro).lean(),
    M.Lembrete.find({ ...filtro, feito: false }).lean(),
    M.Item.find(filtro).lean(),
    M.Meta.find(filtro).lean(),
  ]);

  // Adiciona um item na agenda (ignora o que está além do limite de dias).
  const add = (data, tipo, titulo, extra = {}) => {
    const dias = diasAte(data);
    if (dias > limiteDias) return;
    itens.push({ data, dias, tipo, titulo, detalhe: textoDias(dias), nivel: nivelPor(tipo, dias, janela), ...extra });
  };

  // Contas a pagar / a receber que ainda não foram pagas
  for (const m of movs) {
    add(m.data, m.tipo === 'a_pagar' ? 'conta' : 'receber', m.descricao, { valor: m.valor, id: m._id, rota: 'movimentacoes' });
  }

  // Dívidas e empréstimos com vencimento
  for (const d of dividas) {
    const restante = d.valor - d.pago;
    if (restante <= 0 || !d.vencimento) continue;
    if (d.sentido === 'devo') add(d.vencimento, 'divida', `Dívida com ${d.pessoa}`, { valor: restante, id: d._id, rota: 'dividas' });
    else add(d.vencimento, 'receber', `${d.pessoa} deve a você`, { valor: restante, id: d._id, rota: 'dividas' });
  }

  // Manutenções: só vale a ÚLTIMA de cada tipo por veículo
  const veiculoPorId = new Map(veiculos.map((v) => [String(v._id), v]));
  const vistos = new Set();
  for (const m of mans) {
    const v = veiculoPorId.get(String(m.veiculoId));
    const chave = `${m.veiculoId}|${m.descricao.toLowerCase()}`;
    if (!v || vistos.has(chave)) continue;
    vistos.add(chave);
    const titulo = `${m.descricao} — ${v.modelo}`;
    if (m.proximaData) add(m.proximaData, 'manutencao', titulo, { valor: m.valor || null, estimado: true });
    if (m.proximoKm && (v.km || 0) >= m.proximoKm - 500) { // "avisar 500 km antes"
      const passou = (v.km || 0) >= m.proximoKm;
      semData.push({
        tipo: 'manutencao', titulo, nivel: passou ? 'urgente' : 'atencao',
        detalhe: passou ? 'Quilometragem atingida' : `Faltam ${m.proximoKm - v.km} km`,
      });
    }
  }

  // Eventos futuros (valor = orçamento previsto)
  for (const e of eventos) {
    if (diasAte(e.data) < 0) continue;
    add(e.data, 'evento', e.nome, { valor: (e.itens || []).reduce((s, i) => s + (i.previsto || 0), 0) || null, id: e._id, rota: 'eventos' });
  }

  // Lembretes
  for (const l of lembretes) add(l.data, 'lembrete', l.titulo, { id: l._id, rota: 'lembretes' });

  // Estoque: acabou, última unidade, ou previsão de compra
  for (const raw of estoque) {
    const it = comPrevisao(raw);
    if (it.quantidade <= 0) {
      semData.push({ tipo: 'estoque', nivel: 'urgente', titulo: `Acabou: ${it.nome}`, detalhe: 'Hora de comprar' });
      continue;
    }
    if (it.quantidade === 1) {
      semData.push({ tipo: 'estoque', nivel: 'atencao', titulo: `Última unidade de ${it.nome}`, detalhe: `É seu último(a) ${it.unidade} em uso` });
    }
    if (it.previsao.fim) {
      add(it.previsao.fim, 'estoque', `Comprar ${it.nome}`, { valor: it.ultimoValor, estimado: true, detalhe: `Estimativa: ${textoDias(it.previsao.diasRestantes).toLowerCase()}` });
    }
  }

  // Metas com prazo
  for (const meta of metas) {
    if (!meta.prazo) continue;
    const acumulado = (meta.aportes || []).reduce((s, a) => s + (a.valor || 0), 0);
    if (acumulado >= meta.valorAlvo) continue;
    add(meta.prazo, 'meta', `Meta: ${meta.nome}`, { valor: meta.valorAlvo - acumulado });
  }

  itens.sort((a, b) => new Date(a.data) - new Date(b.data));
  return { itens, semData, movs, dividas, metas, estoque };
}

// ---------------------------------------------------------------------
// GET /api/agenda
// ---------------------------------------------------------------------
router.get('/agenda', wrap(async (req, res) => {
  const dias = Math.min(Number(req.query.dias) || 60, 365);
  const { itens } = await montarAgenda(req.user, dias);
  res.json(itens);
}));

// ---------------------------------------------------------------------
// GET /api/dashboard — a tela inicial
// ---------------------------------------------------------------------
router.get('/dashboard', wrap(async (req, res) => {
  const uid = req.user._id;
  const reserva = req.user.config?.reservaMinima || 0;
  const PERIODO = 30; // "quanto falta" considera os próximos 30 dias

  const [{ itens, semData, movs, dividas, metas }, contas, feitos] = await Promise.all([
    montarAgenda(req.user, 60),
    M.Conta.find({ userId: uid, excluidoEm: null }).lean(),
    M.Movimentacao.find({ userId: uid, excluidoEm: null, pago: true }).lean(),
  ]);

  // --- REAL: dinheiro que você tem agora (contas + o que já entrou - o que já saiu) ---
  const saldo = soma(contas, 'saldoInicial')
    + soma(feitos.filter((m) => ehEntrada(m.tipo)))
    - soma(feitos.filter((m) => !ehEntrada(m.tipo)));

  // --- A PAGAR / A RECEBER (tudo que ainda está pendente) ---
  const restante = (d) => d.valor - d.pago;
  const aPagar = soma(movs.filter((m) => m.tipo === 'a_pagar')) + soma(dividas.filter((d) => d.sentido === 'devo').map((d) => ({ valor: restante(d) })));
  const aReceber = soma(movs.filter((m) => m.tipo === 'a_receber')) + soma(dividas.filter((d) => d.sentido === 'devem_me').map((d) => ({ valor: restante(d) })));
  const devo = soma(dividas.filter((d) => d.sentido === 'devo').map((d) => ({ valor: restante(d) })));
  const projetado = saldo + aReceber - aPagar;

  // --- QUANTO FALTA nos próximos 30 dias (considera as datas) ---
  const noPeriodo = (i) => i.dias <= PERIODO && i.valor;
  const periodoAPagar = soma(itens.filter((i) => (i.tipo === 'conta' || i.tipo === 'divida') && noPeriodo(i)));
  const periodoAReceber = soma(itens.filter((i) => i.tipo === 'receber' && noPeriodo(i)));
  const falta = Math.max(periodoAPagar - (saldo + periodoAReceber), 0);

  // --- PENDÊNCIAS: contas vencidas + o que vem logo depois ---
  const janela = req.user.config?.lembreteDias || 7;
  const atrasadas = itens.filter((i) => i.tipo === 'conta' && i.dias < 0);
  const proximas = itens.filter((i) => (i.tipo === 'conta' || i.tipo === 'divida') && i.dias >= 0 && i.dias <= janela);
  let pendencia = null;
  if (atrasadas.length) {
    const atrasado = soma(atrasadas);
    const seguinte = proximas[0];
    pendencia = {
      atrasado, quantidade: atrasadas.length,
      proximoTitulo: seguinte ? seguinte.titulo : null,
      proximoDias: seguinte ? seguinte.dias : null,
      proximoValor: seguinte ? seguinte.valor : null,
      total: atrasado + soma(proximas), // "total necessário considerando os próximos compromissos"
    };
  }

  // --- PREVISTO e PLANEJADO (separados: NÃO são despesa real) ---
  const planejado = soma(metas.map((m) => ({ valor: Math.max(m.valorAlvo - (m.aportes || []).reduce((s, a) => s + (a.valor || 0), 0), 0) })));
  const manutencoesPrevistas = soma(itens.filter((i) => i.tipo === 'manutencao' && i.valor));
  const eventosPlanejados = soma(itens.filter((i) => i.tipo === 'evento' && i.valor));
  const comprasPrevistas = soma(itens.filter((i) => i.tipo === 'estoque' && i.valor));

  // --- STATUS: controlado / atenção / risco ---
  let status = 'controlado';
  if (falta > 0) status = 'risco';
  else if (saldo + periodoAReceber - periodoAPagar < reserva || atrasadas.length) status = 'atencao';

  // --- ALERTAS por prioridade ---
  const alertas = [...semData, ...itens.filter((i) => i.nivel !== 'futuro')].sort(porPrioridade);
  if (falta > 0) {
    alertas.unshift({
      tipo: 'risco', nivel: 'urgente', titulo: 'Risco financeiro',
      detalhe: `Sua projeção indica que faltam ${reais(falta)} para cobrir os compromissos dos próximos ${PERIODO} dias.`,
    });
  }

  // --- Metas (resumo) ---
  const resumoMetas = metas.slice(0, 3).map((m) => {
    const acumulado = (m.aportes || []).reduce((s, a) => s + (a.valor || 0), 0);
    return { id: m._id, nome: m.nome, acumulado, alvo: m.valorAlvo, percentual: m.valorAlvo > 0 ? Math.min(Math.round((acumulado / m.valorAlvo) * 100), 100) : 0 };
  });

  res.json({
    saldo, aReceber, aPagar, projetado, devo, status, falta, reservaMinima: reserva,
    periodo: { dias: PERIODO, aPagar: periodoAPagar, aReceber: periodoAReceber },
    previsto: { manutencoes: manutencoesPrevistas, compras: comprasPrevistas },
    planejado: { metas: planejado, eventos: eventosPlanejados },
    pendencia, alertas: alertas.slice(0, 15), metas: resumoMetas,
  });
}));

// ---------------------------------------------------------------------
// GET /api/relatorios?ano=2026
// ---------------------------------------------------------------------
router.get('/relatorios', wrap(async (req, res) => {
  const uid = req.user._id;
  const ano = Number(req.query.ano) || new Date().getFullYear();
  const inicio = new Date(ano, 0, 1);
  const fim = new Date(ano + 1, 0, 1);
  const filtro = { userId: uid, excluidoEm: null };

  const [movs, mans, veiculos, eventos] = await Promise.all([
    M.Movimentacao.find({ ...filtro, pago: true, data: { $gte: inicio, $lt: fim } }).lean(),
    M.Manutencao.find({ ...filtro, data: { $gte: inicio, $lt: fim } }).lean(),
    M.Veiculo.find(filtro).lean(),
    M.Evento.find({ ...filtro, data: { $gte: inicio, $lt: fim } }).lean(),
  ]);

  // Receitas e despesas mês a mês
  const porMes = Array.from({ length: 12 }, (_, i) => ({ mes: i + 1, receitas: 0, despesas: 0 }));
  const categorias = {};
  for (const m of movs) {
    const mes = porMes[new Date(m.data).getMonth()];
    if (ehEntrada(m.tipo)) mes.receitas += m.valor;
    else {
      mes.despesas += m.valor;
      categorias[m.categoria] = (categorias[m.categoria] || 0) + m.valor;
    }
  }

  // "Quanto gastei com meu carro em 2026?" -> gasto por veículo
  const gastoVeiculos = veiculos.map((v) => ({
    veiculo: v.modelo,
    total: soma(mans.filter((m) => String(m.veiculoId) === String(v._id))),
    servicos: mans.filter((m) => String(m.veiculoId) === String(v._id)).length,
  }));

  // Previsto x realizado dos eventos
  const porEvento = eventos.map((e) => {
    const previsto = (e.itens || []).reduce((s, i) => s + (i.previsto || 0), 0);
    const real = (e.itens || []).reduce((s, i) => s + (i.real || 0), 0);
    return { nome: e.nome, previsto, real, diferenca: real - previsto };
  });

  const hoje = new Date();
  const mesAtual = porMes[hoje.getMonth()]?.despesas || 0;
  const mesAnterior = hoje.getMonth() > 0 ? porMes[hoje.getMonth() - 1].despesas : 0;

  res.json({
    ano, porMes,
    totalReceitas: soma(porMes, 'receitas'), totalDespesas: soma(porMes, 'despesas'),
    porCategoria: Object.entries(categorias).map(([categoria, total]) => ({ categoria, total })).sort((a, b) => b.total - a.total),
    gastoVeiculos, porEvento,
    comparacao: { mesAtual, mesAnterior },
  });
}));

// ---------------------------------------------------------------------
// GET /api/busca?q=oleo — procura em todo o app
// ---------------------------------------------------------------------
router.get('/busca', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  // Escapa caracteres especiais para a busca não virar "regra maluca" (segurança).
  const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const filtro = { userId: req.user._id, excluidoEm: null };
  const busca = (Model, campos) => Model.find({ ...filtro, $or: campos.map((c) => ({ [c]: rx })) }).limit(10).lean();

  const [movs, mans, veic, itens, eventos, notas, dividas, metas, lembretes] = await Promise.all([
    busca(M.Movimentacao, ['descricao']), busca(M.Manutencao, ['descricao', 'oficina']),
    busca(M.Veiculo, ['modelo', 'marca', 'placa']), busca(M.Item, ['nome']),
    busca(M.Evento, ['nome', 'local']), busca(M.Nota, ['titulo', 'texto']),
    busca(M.Divida, ['pessoa', 'obs']), busca(M.Meta, ['nome']), busca(M.Lembrete, ['titulo']),
  ]);

  const data = (d) => (d ? new Date(d).toLocaleDateString('pt-BR') : '');
  const grupos = [
    { grupo: 'Financeiro', itens: movs.map((m) => ({ titulo: m.descricao, detalhe: `${reais(m.valor)} · ${data(m.data)}` })) },
    { grupo: 'Veículos', itens: [
      ...veic.map((v) => ({ titulo: `${v.modelo} ${v.placa || ''}`.trim(), detalhe: `${v.km || 0} km` })),
      ...mans.map((m) => ({ titulo: m.descricao, detalhe: `Serviço · ${data(m.data)} · ${reais(m.valor)}` })),
    ] },
    { grupo: 'Casa e estoque', itens: itens.map((i) => ({ titulo: i.nome, detalhe: `${i.quantidade} ${i.unidade}` })) },
    { grupo: 'Eventos', itens: eventos.map((e) => ({ titulo: e.nome, detalhe: data(e.data) })) },
    { grupo: 'Notas', itens: notas.map((n) => ({ titulo: n.titulo, detalhe: (n.texto || '').slice(0, 80) })) },
    { grupo: 'Dívidas', itens: dividas.map((d) => ({ titulo: d.pessoa, detalhe: reais(d.valor) })) },
    { grupo: 'Metas', itens: metas.map((m) => ({ titulo: m.nome, detalhe: reais(m.valorAlvo) })) },
    { grupo: 'Lembretes', itens: lembretes.map((l) => ({ titulo: l.titulo, detalhe: data(l.data) })) },
  ];
  res.json(grupos.filter((g) => g.itens.length));
}));

module.exports = router;
