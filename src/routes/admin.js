// =====================================================================
// admin.js — rotas do painel de administração (/admin/).
// Protegidas pela ADMIN_KEY. Só você (dono do app) usa.
// =====================================================================
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const M = require('../models');
const { admin } = require('../middleware');
const { wrap, statusConta } = require('../util');
const { recursos } = require('./recursos');

const router = express.Router();
router.use(admin);

// Lista todos os usuários com a situação de cada um.
router.get('/usuarios', wrap(async (_req, res) => {
  const us = await M.User.find().sort({ createdAt: -1 }).lean();
  res.json(us.map((u) => ({ id: u._id, nome: u.nome, email: u.email, ativo: u.ativo, criadoEm: u.createdAt, ...statusConta(u) })));
}));

// Ações simples: cada rota muda um campo do usuário.
const acoes = {
  liberar: { liberado: true, ativo: true },    // acesso liberado depois do teste
  revogar: { liberado: false },                // tira a liberação (volta a depender do teste)
  bloquear: { ativo: false },                  // impede o login
  reativar: { ativo: true },                   // desbloqueia
};
for (const [nome, mudanca] of Object.entries(acoes)) {
  router.post(`/usuarios/:id/${nome}`, wrap(async (req, res) => {
    await M.User.findByIdAndUpdate(req.params.id, mudanca);
    res.json({ ok: true });
  }));
}

// Dá mais um período de teste: "reinicia" a data de criação para agora.
router.post('/usuarios/:id/reiniciar-teste', wrap(async (req, res) => {
  // createdAt é "imutável" no Mongoose; overwriteImmutable permite reiniciar de propósito.
  await M.User.findByIdAndUpdate(req.params.id, { createdAt: new Date(), liberado: false, ativo: true }, { overwriteImmutable: true });
  res.json({ ok: true });
}));

// Usuário perdeu o acesso? Gera uma senha temporária para você passar a ele.
router.post('/usuarios/:id/senha-temporaria', wrap(async (req, res) => {
  const senha = crypto.randomBytes(4).toString('hex'); // ex.: "a3f91c0e"
  await M.User.findByIdAndUpdate(req.params.id, { senhaHash: await bcrypt.hash(senha, 10), ativo: true });
  res.json({ senha });
}));

// Exclui a conta e todos os dados dela, de vez.
router.delete('/usuarios/:id', wrap(async (req, res) => {
  const id = req.params.id;
  await Promise.all([...Object.values(recursos).map((r) => r.Model), M.Feedback].map((Model) => Model.deleteMany({ userId: id })));
  await M.User.findByIdAndDelete(id);
  res.json({ ok: true });
}));

router.get('/feedbacks', wrap(async (_req, res) => {
  const fs = await M.Feedback.find().sort({ createdAt: -1 }).limit(200).populate('userId', 'nome email').lean();
  res.json(fs.map((f) => ({
    id: f._id, texto: f.texto, em: f.createdAt,
    usuario: f.userId ? `${f.userId.nome} <${f.userId.email}>` : '(conta excluída)',
  })));
}));

module.exports = router;
