// =====================================================================
// auditoria.js — grava "quem fez o quê" em operações sensíveis (login, Pix,
// importação de extrato). Nunca grava senhas, tokens ou chaves.
// =====================================================================
const { Auditoria } = require('./models');

async function auditar(req, acao, ok = true, detalhe = {}, userId) {
  try {
    await Auditoria.create({ userId: userId || req.user?._id, acao, ok, detalhe, ip: req.ip });
  } catch (e) {
    console.error('Auditoria falhou:', e.message); // auditoria nunca derruba a operação
  }
}

module.exports = { auditar };
