// =====================================================================
// recursos.js — CRUD (criar, listar, editar, excluir) de TODOS os dados.
//
// Em vez de escrever 10 vezes as mesmas rotas, descrevemos cada "recurso"
// numa tabela (objeto "recursos") e um laço cria as rotas automaticamente:
//   GET    /api/<recurso>        lista
//   POST   /api/<recurso>        cria
//   PUT    /api/<recurso>/:id    edita
//   DELETE /api/<recurso>/:id    manda para a LIXEIRA (não apaga de verdade)
// Depois vêm rotas especiais (comprar estoque, aportes da meta etc.).
// =====================================================================
const express = require('express');
const M = require('../models');
const { auth } = require('../middleware');
const { wrap, HttpErro, DIA, ehEntrada } = require('../util');
const { comPrevisao } = require('../estoque');

const router = express.Router();
router.use(auth); // tudo aqui exige usuário logado

// ---------- ajudantes ----------

// Pega só os campos permitidos do corpo da requisição (segurança: o usuário
// não consegue mandar "userId" ou "excluidoEm" por conta própria).
// Texto vazio vira null, o que também serve para "limpar" um campo.
function limpar(corpo, campos) {
  const saida = {};
  for (const c of campos) if (corpo[c] !== undefined) saida[c] = corpo[c] === '' ? null : corpo[c];
  return saida;
}

// Procura um registro que seja DO usuário e que não esteja na lixeira.
async function achar(Model, req) {
  const doc = await Model.findOne({ _id: req.params.id, userId: req.user._id, excluidoEm: null });
  if (!doc) throw new HttpErro(404, 'Registro não encontrado.');
  return doc;
}

// Garante que um id (ex.: veiculoId) pertence ao usuário.
async function exigir(Model, id, req, mensagem) {
  const ok = await Model.exists({ _id: id, userId: req.user._id, excluidoEm: null });
  if (!ok) throw new HttpErro(400, mensagem);
}

// ---------- regras ligadas à manutenção ----------
// UM registro de manutenção vira também uma DESPESA no financeiro.
// Assim você cadastra uma vez só e aparece em tudo (histórico, relatórios, agenda).
async function sincronizarDespesa(m, userId) {
  const veiculo = await M.Veiculo.findById(m.veiculoId);
  const existente = await M.Movimentacao.findOne({ userId, 'origem.tipo': 'manutencao', 'origem.refId': m._id });

  if (!(m.valor > 0)) { // sem valor: não existe despesa
    if (existente && !existente.excluidoEm) { existente.excluidoEm = new Date(); await existente.save(); }
    return;
  }
  const campos = {
    tipo: 'despesa', pago: true, categoria: 'veiculo', excluidoEm: null,
    descricao: `${m.descricao} — ${veiculo ? veiculo.modelo : 'veículo'}`,
    valor: m.valor, data: m.data,
  };
  if (existente) { existente.set(campos); await existente.save(); }
  else await M.Movimentacao.create({ ...campos, userId, origem: { tipo: 'manutencao', refId: m._id } });
}

// Se o serviço informa uma quilometragem maior, atualiza o km do veículo.
async function atualizarKm(m) {
  const v = await M.Veiculo.findById(m.veiculoId);
  if (v && m.km && m.km > (v.km || 0)) { v.km = m.km; await v.save(); }
}

// ---------- tabela de recursos ----------
// campos       : o que o app pode enviar
// ordem        : como ordenar a lista
// filtros      : parâmetros aceitos na URL (?veiculoId=...)
// titulo       : como o item aparece na lixeira
// validar      : checagens extras antes de salvar
// antesDeSalvar: ajustes automáticos
// aoMudarLixeira(doc, quando, req): o que acontece junto ao excluir/restaurar
// enriquecer   : acrescenta campos calculados na resposta
const recursos = {
  contas: {
    Model: M.Conta, campos: ['nome', 'tipo', 'saldoInicial'], ordem: { createdAt: 1 },
    titulo: (d) => d.nome,
    // Saldo atual de cada conta = saldo inicial + entradas pagas - saídas pagas.
    async listar(docs, req) {
      const movs = await M.Movimentacao.find({ userId: req.user._id, excluidoEm: null, pago: true, contaId: { $ne: null } }).lean();
      return docs.map((c) => {
        let saldo = c.saldoInicial || 0;
        for (const m of movs) if (String(m.contaId) === String(c._id)) saldo += ehEntrada(m.tipo) ? m.valor : -m.valor;
        return { ...c, saldoAtual: saldo };
      });
    },
  },

  veiculos: {
    Model: M.Veiculo, campos: ['tipo', 'marca', 'modelo', 'ano', 'placa', 'km', 'obs'], ordem: { createdAt: 1 },
    titulo: (d) => d.modelo,
    // Excluir/restaurar um veículo leva junto o histórico e as despesas dele.
    async aoMudarLixeira(doc, quando, req) {
      const uid = req.user._id;
      const mans = await M.Manutencao.find({ userId: uid, veiculoId: doc._id }).select('_id');
      await M.Manutencao.updateMany({ userId: uid, veiculoId: doc._id }, { excluidoEm: quando });
      await M.Movimentacao.updateMany(
        { userId: uid, 'origem.tipo': 'manutencao', 'origem.refId': { $in: mans.map((m) => m._id) } },
        { excluidoEm: quando });
    },
  },

  manutencoes: {
    Model: M.Manutencao, ordem: { data: -1 }, filtros: ['veiculoId'],
    campos: ['veiculoId', 'descricao', 'data', 'km', 'valor', 'oficina', 'obs', 'proximaData', 'proximoKm'],
    titulo: (d) => d.descricao,
    async validar(dados, req) {
      if (dados.veiculoId !== undefined) await exigir(M.Veiculo, dados.veiculoId, req, 'Veículo não encontrado.');
    },
    async aoSalvar(doc, req) { await sincronizarDespesa(doc, req.user._id); await atualizarKm(doc); },
    async aoMudarLixeira(doc, quando, req) {
      await M.Movimentacao.updateMany({ userId: req.user._id, 'origem.tipo': 'manutencao', 'origem.refId': doc._id }, { excluidoEm: quando });
    },
  },

  movimentacoes: {
    Model: M.Movimentacao, ordem: { data: -1 },
    campos: ['tipo', 'descricao', 'valor', 'data', 'pago', 'categoria', 'contaId'],
    titulo: (d) => `${d.descricao} (R$ ${Number(d.valor).toFixed(2)})`,
    async validar(dados, req) {
      if (dados.contaId) await exigir(M.Conta, dados.contaId, req, 'Conta não encontrada.');
    },
  },

  dividas: {
    Model: M.Divida, campos: ['sentido', 'pessoa', 'valor', 'vencimento', 'obs'], // "pago" muda só pela rota de pagamentos
    titulo: (d) => d.pessoa,
  },

  metas: {
    Model: M.Meta, campos: ['nome', 'tipo', 'valorAlvo', 'prazo', 'prioridade', 'obs'],
    titulo: (d) => d.nome,
    enriquecer(m) {
      const acumulado = (m.aportes || []).reduce((s, a) => s + (a.valor || 0), 0);
      return {
        ...m, acumulado,
        faltante: Math.max(m.valorAlvo - acumulado, 0),
        percentual: m.valorAlvo > 0 ? Math.min(Math.round((acumulado / m.valorAlvo) * 100), 100) : 0,
      };
    },
  },

  estoque: {
    Model: M.Item, campos: ['nome', 'unidade', 'quantidade', 'duracaoDias'],
    titulo: (d) => d.nome,
    // Se há unidades e ninguém marcou quando começou o uso, começa hoje.
    antesDeSalvar(doc) {
      if (doc.quantidade > 0 && !doc.inicioUso) doc.inicioUso = new Date();
      if (!(doc.quantidade > 0)) doc.inicioUso = null;
    },
    enriquecer: (d) => comPrevisao(d),
  },

  eventos: {
    Model: M.Evento, ordem: { data: 1 }, campos: ['nome', 'data', 'hora', 'local', 'obs'],
    titulo: (d) => d.nome,
    enriquecer(e) {
      const totalPrevisto = (e.itens || []).reduce((s, i) => s + (i.previsto || 0), 0);
      const totalReal = (e.itens || []).reduce((s, i) => s + (i.real || 0), 0);
      return { ...e, totalPrevisto, totalReal, diferenca: totalReal - totalPrevisto };
    },
  },

  notas: {
    Model: M.Nota, ordem: { fixada: -1, updatedAt: -1 }, campos: ['titulo', 'texto', 'categoria', 'fixada', 'favorita'],
    titulo: (d) => d.titulo,
  },

  lembretes: {
    Model: M.Lembrete, ordem: { feito: 1, data: 1 }, campos: ['titulo', 'data', 'feito'],
    titulo: (d) => d.titulo,
  },
};

const saida = (r, doc) => (r.enriquecer ? r.enriquecer(doc.toObject()) : doc);

// ---------- cria as rotas padrão para cada recurso ----------
for (const [rota, r] of Object.entries(recursos)) {
  const { Model } = r;

  // LISTAR
  router.get(`/${rota}`, wrap(async (req, res) => {
    const filtro = { userId: req.user._id, excluidoEm: null };
    for (const k of r.filtros || []) if (req.query[k]) filtro[k] = String(req.query[k]); // String() evita injeção
    let docs = await Model.find(filtro).sort(r.ordem || { createdAt: -1 }).limit(1000).lean();
    if (r.listar) docs = await r.listar(docs, req);
    res.json(docs.map((d) => (r.enriquecer ? r.enriquecer(d) : d)));
  }));

  // CRIAR
  router.post(`/${rota}`, wrap(async (req, res) => {
    const dados = limpar(req.body || {}, r.campos);
    if (r.validar) await r.validar(dados, req);
    const doc = new Model({ ...dados, userId: req.user._id });
    if (r.antesDeSalvar) r.antesDeSalvar(doc);
    await doc.save();
    if (r.aoSalvar) await r.aoSalvar(doc, req);
    res.status(201).json(saida(r, doc));
  }));

  // EDITAR
  router.put(`/${rota}/:id`, wrap(async (req, res) => {
    const doc = await achar(Model, req);
    const dados = limpar(req.body || {}, r.campos);
    if (r.validar) await r.validar(dados, req, doc);
    doc.set(dados);
    if (r.antesDeSalvar) r.antesDeSalvar(doc);
    await doc.save();
    if (r.aoSalvar) await r.aoSalvar(doc, req);
    res.json(saida(r, doc));
  }));

  // EXCLUIR -> vai para a lixeira
  router.delete(`/${rota}/:id`, wrap(async (req, res) => {
    const doc = await achar(Model, req);
    doc.excluidoEm = new Date();
    await doc.save();
    if (r.aoMudarLixeira) await r.aoMudarLixeira(doc, doc.excluidoEm, req);
    res.json({ ok: true });
  }));
}

// =====================================================================
// ROTAS ESPECIAIS
// =====================================================================

// ---------- Estoque: comprar (entra no estoque E vira despesa) ----------
router.post('/estoque/:id/comprar', wrap(async (req, res) => {
  const item = await achar(M.Item, req);
  const qtd = Number(req.body.quantidade);
  if (!(qtd > 0)) throw new HttpErro(400, 'Informe a quantidade comprada.');
  const valor = Number(req.body.valor) || 0;
  const data = req.body.data ? new Date(req.body.data) : new Date();

  item.quantidade += qtd;
  if (!item.inicioUso) item.inicioUso = data;
  item.compras.push({ data, quantidade: qtd, valor });
  await item.save();

  if (valor > 0) { // um registro só: estoque + financeiro
    await M.Movimentacao.create({
      userId: req.user._id, tipo: 'despesa', pago: true, categoria: 'casa',
      descricao: `Compra: ${item.nome}`, valor, data, origem: { tipo: 'estoque', refId: item._id },
    });
    // Se existe uma RESERVA para repor este item, o dinheiro guardado foi usado na compra:
    // tira da reserva (no máximo o que havia) para o "guardado" do app não ficar inflado.
    const reserva = await M.Meta.findOne({ userId: req.user._id, itemId: item._id, excluidoEm: null });
    if (reserva) {
      const guardado = (reserva.aportes || []).reduce((s, a) => s + (a.valor || 0), 0);
      const usar = Math.min(valor, Math.max(0, guardado));
      if (usar > 0.004) {
        reserva.aportes.push({ valor: -Math.round(usar * 100) / 100, data, obs: `Usado na compra de ${item.nome}` });
        await reserva.save();
      }
    }
  }
  res.status(201).json(comPrevisao(item.toObject()));
}));

// ---------- Estoque: "acabou 1 unidade" (alimenta o histórico de consumo) ----------
router.post('/estoque/:id/consumir', wrap(async (req, res) => {
  const item = await achar(M.Item, req);
  if (item.quantidade <= 0) throw new HttpErro(400, 'O estoque já está zerado.');

  if (item.inicioUso) { // quantos dias essa unidade durou de verdade
    const dias = Math.max(1, Math.round((Date.now() - item.inicioUso.getTime()) / DIA));
    item.historicoDuracao.push(dias);
    item.historicoDuracao = item.historicoDuracao.slice(-10); // guarda as 10 últimas
  }
  item.quantidade -= 1;
  item.inicioUso = item.quantidade > 0 ? new Date() : null; // a próxima unidade começa agora
  await item.save();
  res.json(comPrevisao(item.toObject()));
}));

// ---------- Metas: guardar (ou retirar) dinheiro ----------
router.post('/metas/:id/aportes', wrap(async (req, res) => {
  const meta = await achar(M.Meta, req);
  const valor = Number(req.body.valor);
  if (!valor) throw new HttpErro(400, 'Informe o valor.');
  // Retirada = valor negativo. Não dá para retirar mais do que está guardado.
  const guardado = (meta.aportes || []).reduce((s, a) => s + (a.valor || 0), 0);
  if (valor < 0 && guardado + valor < -0.005) throw new HttpErro(400, 'Você não pode retirar mais do que está guardado nesta meta.');
  meta.aportes.push({ valor, data: req.body.data ? new Date(req.body.data) : new Date(), obs: req.body.obs });
  await meta.save();
  res.status(201).json(recursos.metas.enriquecer(meta.toObject()));
}));

router.delete('/metas/:id/aportes/:aporteId', wrap(async (req, res) => {
  const meta = await achar(M.Meta, req);
  meta.aportes.pull({ _id: req.params.aporteId });
  await meta.save();
  res.json(recursos.metas.enriquecer(meta.toObject()));
}));

// ---------- Eventos: itens do orçamento (previsto x real) ----------
router.post('/eventos/:id/itens', wrap(async (req, res) => {
  const ev = await achar(M.Evento, req);
  if (!req.body.descricao) throw new HttpErro(400, 'Informe a descrição.');
  ev.itens.push(limpar(req.body, ['descricao', 'previsto', 'real']));
  await ev.save();
  res.status(201).json(recursos.eventos.enriquecer(ev.toObject()));
}));

router.put('/eventos/:id/itens/:itemId', wrap(async (req, res) => {
  const ev = await achar(M.Evento, req);
  const it = ev.itens.id(req.params.itemId);
  if (!it) throw new HttpErro(404, 'Item não encontrado.');
  it.set(limpar(req.body, ['descricao', 'previsto', 'real']));
  await ev.save();
  res.json(recursos.eventos.enriquecer(ev.toObject()));
}));

router.delete('/eventos/:id/itens/:itemId', wrap(async (req, res) => {
  const ev = await achar(M.Evento, req);
  ev.itens.pull({ _id: req.params.itemId });
  await ev.save();
  res.json(recursos.eventos.enriquecer(ev.toObject()));
}));

// ---------- Dívidas: registrar pagamento (também lança no financeiro) ----------
router.post('/dividas/:id/pagamentos', wrap(async (req, res) => {
  const d = await achar(M.Divida, req);
  const restante = d.valor - d.pago;
  if (restante <= 0) throw new HttpErro(400, 'Esta dívida já está quitada.');
  const valor = Math.min(Number(req.body.valor), restante);
  if (!(valor > 0)) throw new HttpErro(400, 'Informe o valor pago.');

  d.pago += valor;
  await d.save();
  await M.Movimentacao.create({
    userId: req.user._id, pago: true, categoria: 'divida', valor,
    tipo: d.sentido === 'devo' ? 'despesa' : 'receita',
    descricao: d.sentido === 'devo' ? `Pagamento a ${d.pessoa}` : `Recebido de ${d.pessoa}`,
    data: req.body.data ? new Date(req.body.data) : new Date(),
    origem: { tipo: 'divida', refId: d._id },
  });
  res.json(d);
}));

// ---------- Limpeza automática da lixeira (chamada pelo server.js) ----------
async function limparLixeira() {
  const { config } = require('../config');
  const limite = new Date(Date.now() - config.diasLixeira * DIA);
  for (const r of Object.values(recursos)) await r.Model.deleteMany({ excluidoEm: { $lt: limite } });
}

module.exports = { router, recursos, limparLixeira };
