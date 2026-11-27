// =====================================================================
// conta.js — tudo sobre a PRÓPRIA conta do usuário:
// perfil, configurações, trocar senha, exportar dados, feedback,
// excluir conta e a LIXEIRA.
// =====================================================================
const express = require('express');
const bcrypt = require('bcryptjs');
const M = require('../models');
const { auth } = require('../middleware');
const { wrap, erro, HttpErro, publico } = require('../util');
const { recursos } = require('./recursos');

const router = express.Router();
router.use(auth);

// ---------- Perfil e configurações ----------
router.get('/eu', (req, res) => res.json(publico(req.user)));

router.put('/eu/config', wrap(async (req, res) => {
  const u = req.user;
  const reserva = Number(req.body.reservaMinima);
  const dias = Number(req.body.lembreteDias);
  if (!Number.isNaN(reserva) && req.body.reservaMinima !== undefined) u.config.reservaMinima = Math.max(reserva, 0);
  if (!Number.isNaN(dias) && req.body.lembreteDias !== undefined) u.config.lembreteDias = Math.min(Math.max(Math.round(dias), 1), 60);
  if (Array.isArray(req.body.fontesCorridas)) {
    u.config.fontesCorridas = [...new Set(req.body.fontesCorridas.map((x) => String(x).trim().toLowerCase().slice(0, 60)).filter(Boolean))].slice(0, 10);
  }
  if (req.body.metaCorridasMes !== undefined) {
    const meta = Number(req.body.metaCorridasMes);
    if (!Number.isNaN(meta)) u.config.metaCorridasMes = Math.min(Math.max(meta, 0), 1000000);
  }
  if (req.body.nome) u.nome = String(req.body.nome).trim();
  await u.save();
  res.json(publico(u));
}));

router.put('/eu/senha', wrap(async (req, res) => {
  const { senhaAtual, novaSenha } = req.body || {};
  if (!(await bcrypt.compare(String(senhaAtual || ''), req.user.senhaHash))) throw new HttpErro(400, 'A senha atual está incorreta.');
  if (String(novaSenha || '').length < 6) throw new HttpErro(400, 'A nova senha precisa ter pelo menos 6 caracteres.');
  req.user.senhaHash = await bcrypt.hash(String(novaSenha), 10);
  await req.user.save();
  res.json({ ok: true });
}));

// Apaga a conta e TODOS os dados (exige a senha para confirmar).
router.delete('/eu', wrap(async (req, res) => {
  if (!(await bcrypt.compare(String(req.body?.senha || ''), req.user.senhaHash))) throw new HttpErro(400, 'Senha incorreta.');
  const uid = req.user._id;
  await Promise.all([...Object.values(recursos).map((r) => r.Model), M.Feedback].map((Model) => Model.deleteMany({ userId: uid })));
  await M.User.findByIdAndDelete(uid);
  res.json({ ok: true });
}));

// ---------- Exportar todos os dados (cópia de segurança em JSON) ----------
router.get('/exportar', wrap(async (req, res) => {
  const dados = { exportadoEm: new Date(), usuario: publico(req.user) };
  for (const [rota, r] of Object.entries(recursos)) {
    dados[rota] = await r.Model.find({ userId: req.user._id, excluidoEm: null }).lean();
  }
  res.json(dados);
}));

// ---------- Feedback ----------
router.post('/feedback', wrap(async (req, res) => {
  if (!req.body?.texto) return erro(res, 400, 'Escreva sua mensagem.');
  await M.Feedback.create({ userId: req.user._id, texto: String(req.body.texto).slice(0, 2000) });
  res.status(201).json({ ok: true });
}));

// =====================================================================
// LIXEIRA
// =====================================================================

// Lista tudo que foi excluído (os "filhos" aparecem junto do "pai", não sozinhos).
router.get('/lixeira', wrap(async (req, res) => {
  const uid = req.user._id;
  const veiculosExcluidos = new Set(
    (await M.Veiculo.find({ userId: uid, excluidoEm: { $ne: null } }).select('_id').lean()).map((v) => String(v._id)));

  const itens = [];
  for (const [rota, r] of Object.entries(recursos)) {
    const docs = await r.Model.find({ userId: uid, excluidoEm: { $ne: null } }).lean();
    for (const d of docs) {
      if (rota === 'movimentacoes' && d.origem && d.origem.refId) continue;           // despesa criada automaticamente
      if (rota === 'manutencoes' && veiculosExcluidos.has(String(d.veiculoId))) continue; // veio junto do veículo
      itens.push({ rota, id: d._id, titulo: r.titulo(d), excluidoEm: d.excluidoEm });
    }
  }
  itens.sort((a, b) => new Date(b.excluidoEm) - new Date(a.excluidoEm));
  res.json(itens);
}));

router.post('/lixeira/:rota/:id/restaurar', wrap(async (req, res) => {
  const r = recursos[req.params.rota];
  if (!r) throw new HttpErro(404, 'Tipo desconhecido.');
  const doc = await r.Model.findOne({ _id: req.params.id, userId: req.user._id, excluidoEm: { $ne: null } });
  if (!doc) throw new HttpErro(404, 'Item não encontrado na lixeira.');
  doc.excluidoEm = null;
  await doc.save();
  if (r.aoMudarLixeira) await r.aoMudarLixeira(doc, null, req);
  res.json({ ok: true });
}));

router.delete('/lixeira/:rota/:id', wrap(async (req, res) => {
  const r = recursos[req.params.rota];
  if (!r) throw new HttpErro(404, 'Tipo desconhecido.');
  await r.Model.deleteOne({ _id: req.params.id, userId: req.user._id, excluidoEm: { $ne: null } });
  res.json({ ok: true });
}));

router.delete('/lixeira', wrap(async (req, res) => {
  for (const r of Object.values(recursos)) await r.Model.deleteMany({ userId: req.user._id, excluidoEm: { $ne: null } });
  res.json({ ok: true });
}));

module.exports = router;
