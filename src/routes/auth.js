// =====================================================================
// auth.js — cadastro, login e recuperação de senha (rotas públicas).
// =====================================================================
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { config } = require('../config');
const { User } = require('../models');
const { auditar } = require('../auditoria');
const { wrap, erro, publico, limitar } = require('../util');

const router = express.Router();
router.use(limitar(30, 15 * 60 * 1000)); // no máx. 30 tentativas por IP a cada 15 min

// O token é um "crachá" assinado: prova quem você é por 30 dias.
const gerarToken = (u) => jwt.sign({ id: u._id }, config.jwtSecret, { expiresIn: '30d' });

// ---------- Cadastro ----------
router.post('/cadastro', wrap(async (req, res) => {
  const { nome, email, senha } = req.body || {};
  if (!nome || !email || !senha) return erro(res, 400, 'Preencha nome, e-mail e senha.');
  if (String(senha).length < 6) return erro(res, 400, 'A senha precisa ter pelo menos 6 caracteres.');
  if (await User.findOne({ email: String(email).toLowerCase().trim() })) return erro(res, 409, 'Este e-mail já está cadastrado.');

  // bcrypt embaralha a senha de um jeito que não tem volta (hash).
  const u = await User.create({ nome, email, senhaHash: await bcrypt.hash(String(senha), 10) });
  res.status(201).json({ token: gerarToken(u), usuario: publico(u) });
}));

// ---------- Login ----------
router.post('/login', wrap(async (req, res) => {
  const { email, senha } = req.body || {};
  const u = await User.findOne({ email: String(email || '').toLowerCase().trim() });
  // Mesma mensagem para e-mail errado e senha errada (não ajuda quem tenta adivinhar).
  if (!u || !(await bcrypt.compare(String(senha || ''), u.senhaHash))) {
    await auditar(req, 'login.falha', false, { email: String(email || '').slice(0, 80) }, u?._id);
    return erro(res, 401, 'E-mail ou senha incorretos.');
  }
  if (!u.ativo) return erro(res, 403, `Conta bloqueada. Fale com ${config.contato}`, { contato: config.contato });
  await auditar(req, 'login.ok', true, {}, u._id);
  res.json({ token: gerarToken(u), usuario: publico(u) });
}));

// ---------- Esqueci a senha ----------
// Ainda não enviamos e-mail: o código de 6 dígitos aparece no terminal da API
// (e o admin também pode gerar uma senha temporária no painel).
router.post('/esqueci', wrap(async (req, res) => {
  const u = await User.findOne({ email: String(req.body?.email || '').toLowerCase().trim() });
  if (u) {
    const codigo = String(crypto.randomInt(100000, 999999));
    u.resetCodeHash = await bcrypt.hash(codigo, 8);
    u.resetExpira = new Date(Date.now() + 15 * 60 * 1000);
    await u.save();
    console.log(`\n[RECUPERAR SENHA] ${u.email} -> código ${codigo} (vale 15 minutos)\n`);
  }
  // Resposta igual exista o e-mail ou não (não revela quem tem conta).
  res.json({ ok: true, mensagem: 'Se o e-mail existir, um código foi gerado.' });
}));

// ---------- Redefinir a senha com o código ----------
router.post('/redefinir', wrap(async (req, res) => {
  const { email, codigo, novaSenha } = req.body || {};
  const u = await User.findOne({ email: String(email || '').toLowerCase().trim() });
  const valido = u && u.resetCodeHash && u.resetExpira > new Date() && (await bcrypt.compare(String(codigo || ''), u.resetCodeHash));
  if (!valido) return erro(res, 400, 'Código inválido ou expirado.');
  if (String(novaSenha || '').length < 6) return erro(res, 400, 'A senha precisa ter pelo menos 6 caracteres.');

  u.senhaHash = await bcrypt.hash(String(novaSenha), 10);
  u.resetCodeHash = undefined;
  u.resetExpira = undefined;
  await u.save();
  res.json({ ok: true });
}));

module.exports = router;
