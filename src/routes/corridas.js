// =====================================================================
// corridas.js — GET /api/corridas : análise do seu rendimento de aplicativo.
// Só lê as suas receitas. Quais receitas contam? Você escolhe (fontesCorridas
// em /api/eu/config); na primeira vez devolvemos as candidatas para escolher.
// =====================================================================
const express = require('express');
const M = require('../models');
const { auth } = require('../middleware');
const { wrap, DIA } = require('../util');
const { analisar, candidatos, diasDe } = require('../corridas');

const router = express.Router();
router.use(auth);

router.get('/corridas', wrap(async (req, res) => {
  const desde = new Date(Date.now() - 800 * DIA);
  const movs = await M.Movimentacao.find({ userId: req.user._id, excluidoEm: null, tipo: 'receita', data: { $gte: desde } })
    .select('tipo descricao valor data pago').lean();
  const cands = candidatos(movs);
  let fontes = req.user.config?.fontesCorridas || [];
  if (!fontes.length) fontes = cands.filter((c) => c.sugerido).map((c) => c.chave).slice(0, 1); // sugestão automática (não grava)
  const escolhidas = fontes.filter((f) => cands.some((c) => c.chave === f));
  const base = { candidatos: cands, fontes: escolhidas, fonteSalva: (req.user.config?.fontesCorridas || []).length > 0, metaMes: req.user.config?.metaCorridasMes || 0 };
  if (!escolhidas.length) return res.json({ ...base, precisaEscolher: true });
  const dias = diasDe(movs, escolhidas);
  res.json({ ...base, ...analisar(dias, new Date(), { metaMes: base.metaMes }) });
}));

module.exports = router;
