// =====================================================================
// recorrentes.js (rotas) — contas que se repetem todo mês.
//   GET    /api/recorrentes             lança o mês (se faltar) e devolve o plano
//   POST   /api/recorrentes             cadastra
//   PUT    /api/recorrentes/:id         edita (vale para as próximas contas)
//   DELETE /api/recorrentes/:id         para de repetir (a conta em aberto do mês também sai)
//   POST   /api/recorrentes/:id/guardar { valor }  separa dinheiro para a conta
// =====================================================================
const express = require('express');
const mongoose = require('mongoose');
const M = require('../models');
const { auth } = require('../middleware');
const { wrap, HttpErro } = require('../util');
const { gerarMes, planoRecorrentes } = require('../recorrentes');

const router = express.Router();
router.use(auth);

async function carregar(userId, agora) {
  await gerarMes(userId, agora);
  const f = { userId, excluidoEm: null };
  const [recs, movs] = await Promise.all([
    M.Recorrente.find(f).lean(),
    M.Movimentacao.find({ userId, 'origem.tipo': 'recorrente' }).select('valor pago data origem excluidoEm').lean(),
  ]);
  return planoRecorrentes(recs, movs, agora);
}

function dados(b, parcial) {
  const o = {};
  if (!parcial || b.descricao !== undefined) {
    o.descricao = String(b.descricao || '').trim();
    if (!o.descricao) throw new HttpErro(400, 'Informe o nome da conta (ex.: Aluguel).');
  }
  if (!parcial || b.valor !== undefined) {
    o.valor = Number(b.valor);
    if (!(o.valor > 0)) throw new HttpErro(400, 'Informe o valor da conta.');
  }
  if (!parcial || b.dia !== undefined) {
    o.dia = Math.floor(Number(b.dia));
    if (!(o.dia >= 1 && o.dia <= 31)) throw new HttpErro(400, 'O dia do vencimento deve ser de 1 a 31.');
  }
  if (b.categoria !== undefined) o.categoria = String(b.categoria || 'outros');
  if (b.variavel !== undefined) o.variavel = !!b.variavel;
  if (b.ativo !== undefined) o.ativo = !!b.ativo;
  return o;
}
const achar = async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpErro(404, 'Conta não encontrada.');
  const r = await M.Recorrente.findOne({ _id: req.params.id, userId: req.user._id, excluidoEm: null });
  if (!r) throw new HttpErro(404, 'Conta não encontrada.');
  return r;
};

router.get('/recorrentes', wrap(async (req, res) => {
  res.json({ ...(await carregar(req.user._id, new Date())),
    aviso: 'O app lança a conta de cada mês sozinho. O valor por dia é só uma organização: o dinheiro continua onde você o deixou.' });
}));

router.post('/recorrentes', wrap(async (req, res) => {
  const r = await M.Recorrente.create({ ...dados(req.body, false), userId: req.user._id, inicio: new Date() });
  await gerarMes(req.user._id, new Date());
  res.status(201).json(r);
}));

router.put('/recorrentes/:id', wrap(async (req, res) => {
  const r = await achar(req);
  const novo = dados(req.body, true);
  r.set(novo); await r.save();
  // a conta em aberto deste ciclo acompanha o novo valor (só se não for variável: essa o usuário acerta ao pagar)
  if (!r.variavel && (novo.valor !== undefined || novo.dia !== undefined || novo.descricao !== undefined)) {
    const m = await M.Movimentacao.findOne({ userId: req.user._id, 'origem.tipo': 'recorrente', 'origem.refId': r._id, pago: false, excluidoEm: null }).sort({ data: 1 });
    if (m) {
      if (novo.valor !== undefined) m.valor = r.valor;
      if (novo.descricao !== undefined) m.descricao = r.descricao;
      if (novo.dia !== undefined) { const d = new Date(m.data); m.data = require('../recorrentes').vencimento(r, d.getFullYear(), d.getMonth()); }
      await m.save();
    }
  }
  res.json(r);
}));

router.delete('/recorrentes/:id', wrap(async (req, res) => {
  const r = await achar(req);
  const agora = new Date();
  r.excluidoEm = agora; await r.save();
  await M.Movimentacao.updateMany({ userId: req.user._id, 'origem.tipo': 'recorrente', 'origem.refId': r._id, pago: false, excluidoEm: null }, { $set: { excluidoEm: agora } });
  res.json({ ok: true });
}));

router.post('/recorrentes/:id/guardar', wrap(async (req, res) => {
  const r = await achar(req);
  const valor = Number(req.body.valor);
  if (!(valor > 0)) throw new HttpErro(400, 'Informe quanto vai guardar.');
  r.aportes.push({ valor, data: new Date() }); await r.save();
  const p = (await carregar(req.user._id, new Date())).planos.find((x) => x.id === String(r._id));
  res.status(201).json(p);
}));

module.exports = router;
