// =====================================================================
// insights.js — GET /api/insights : as sugestões do assistente.
// Só LÊ os dados do próprio usuário e faz contas (veja inteligencia.js).
// Não altera nada e não envia nada para fora.
// =====================================================================
const express = require('express');
const M = require('../models');
const { auth } = require('../middleware');
const { wrap, ehEntrada, soma } = require('../util');
const { gerar } = require('../inteligencia');
const { analisar, diasDe } = require('../corridas');
const { gerarMes, planoRecorrentes } = require('../recorrentes');

const router = express.Router();
router.use(auth);

router.get('/insights', wrap(async (req, res) => {
  const f = { userId: req.user._id, excluidoEm: null };
  await gerarMes(req.user._id, new Date()); // lança a conta do mês das que se repetem
  const [itens, movs, veiculos, mans, metas, contas] = await Promise.all([
    M.Item.find(f).lean(), M.Movimentacao.find(f).select('tipo descricao valor data pago origem').lean(),
    M.Veiculo.find(f).lean(), M.Manutencao.find(f).lean(), M.Meta.find(f).lean(), M.Conta.find(f).lean(),
  ]);
  const feitos = movs.filter((m) => m.pago);
  const saldo = soma(contas, 'saldoInicial') + soma(feitos.filter((m) => ehEntrada(m.tipo))) - soma(feitos.filter((m) => !ehEntrada(m.tipo)));
  const guardado = Math.max(0, soma(metas.flatMap((m) => m.aportes || []).map((a) => ({ valor: a.valor }))));
  // Corridas: só se o usuário já escolheu quais receitas contam como rendimento do app
  let corridas = null;
  const fontes = req.user.config?.fontesCorridas || [];
  if (fontes.length) corridas = analisar(diasDe(movs.filter((m) => m.tipo === 'receita'), fontes), new Date());
  const [recs, movsRec] = await Promise.all([M.Recorrente.find(f).lean(), M.Movimentacao.find({ userId: req.user._id, 'origem.tipo': 'recorrente' }).select('valor pago data origem excluidoEm').lean()]);
  const recorrentes = planoRecorrentes(recs, movsRec, new Date()).planos;
  const r = gerar({ itens, movs, veiculos, mans, metas, saldoLivre: saldo - guardado, corridas, recorrentes });
  res.json({
    ...r,
    aviso: 'São estimativas feitas com os seus próprios registros. Quanto mais você registra, mais precisas ficam.',
  });
}));

module.exports = router;
