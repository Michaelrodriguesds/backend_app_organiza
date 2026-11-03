// =====================================================================
// middleware.js — "porteiros" que rodam ANTES das rotas.
// =====================================================================
const jwt = require('jsonwebtoken');
const { config } = require('./config');
const { User } = require('./models');
const { wrap, erro, statusConta } = require('./util');

// Porteiro do usuário: confere o token de login e se a conta pode usar o app.
// Se passar, coloca o usuário em req.user e deixa a rota continuar (next).
const auth = wrap(async (req, res, next) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  let dados;
  try {
    dados = jwt.verify(token, config.jwtSecret);
  } catch {
    return erro(res, 401, 'Sessão expirada. Entre novamente.');
  }
  const u = await User.findById(dados.id);
  if (!u) return erro(res, 401, 'Usuário não encontrado.');
  if (!u.ativo) return erro(res, 403, `Conta bloqueada. Fale com ${config.contato}`, { contato: config.contato });
  if (statusConta(u).expirou) {
    return erro(res, 402, `Seu teste grátis terminou. Fale com ${config.contato} para liberar.`, { contato: config.contato, expirou: true });
  }
  req.user = u;
  next();
});

// Porteiro do administrador: exige a ADMIN_KEY no cabeçalho "x-admin-key".
const admin = (req, res, next) =>
  req.headers['x-admin-key'] === config.adminKey ? next() : erro(res, 401, 'Senha de admin incorreta.');

module.exports = { auth, admin };
