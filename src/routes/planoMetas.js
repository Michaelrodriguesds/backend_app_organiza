// =====================================================================
// planoMetas.js (rotas) — o plano das suas metas e as reservas de reposição.
//   GET  /api/plano-metas             plano de cada meta + resumo + sugestões
//   POST /api/plano-metas/reposicao   cria a reserva para repor um item (gás, água...)
// Só calcula e (na reserva) mantém valor/prazo em dia; não mexe no seu dinheiro.
// =====================================================================
const express = require('express');
const mongoose = require('mongoose');
const M = require('../models');
const { auth } = require('../middleware');
const { wrap, HttpErro } = require('../util');
const { planoGeral, ajustarReposicao, sugestoesReposicao, alvoReposicao } = require('../planoMetas');
const { insightsDinheiro } = require('../inteligencia');

const router = express.Router();
router.use(auth);

router.get('/plano-metas', wrap(async (req, res) => {
  const agora = new Date();
  const f = { userId: req.user._id, excluidoEm: null };
  const [metasBrutas, itens, movs] = await Promise.all([
    M.Meta.find(f).lean(), M.Item.find(f).lean(), M.Movimentacao.find(f).select('tipo valor data pago origem descricao').lean(),
  ]);
  const { metas, mudancas } = ajustarReposicao(metasBrutas, itens, agora);
  // mantém salvos o valor e o prazo das reservas (o app deixa de mostrar dados velhos nas outras telas)
  await Promise.all(mudancas.map((c) => M.Meta.updateOne({ _id: c.id, userId: req.user._id }, { $set: { valorAlvo: c.valorAlvo, prazo: c.prazo } })));
  const geral = planoGeral(metas, agora);
  const sobraMedia = insightsDinheiro(movs, 0, agora, 0).resumo.sobraMedia;
  res.json({
    ...geral,
    sugestoes: sugestoesReposicao(itens, metas, agora),
    comparacao: sobraMedia == null ? null : { sobraMedia, necessarioMes: geral.resumo.mesTotal, cabe: sobraMedia >= geral.resumo.mesTotal },
    aviso: 'Estimativas com base nos seus aportes. A chance só aparece com 3+ semanas de histórico.',
  });
}));

router.post('/plano-metas/reposicao', wrap(async (req, res) => {
  const itemId = String(req.body.itemId || '');
  if (!mongoose.isValidObjectId(itemId)) throw new HttpErro(400, 'Escolha um item do estoque.');
  const item = await M.Item.findOne({ _id: itemId, userId: req.user._id, excluidoEm: null }).lean();
  if (!item) throw new HttpErro(404, 'Item não encontrado.');
  const ja = await M.Meta.findOne({ userId: req.user._id, itemId, excluidoEm: null });
  if (ja) throw new HttpErro(409, `Já existe uma reserva para ${item.nome}.`);
  const a = alvoReposicao(item, new Date());
  if (a.erro === 'sem_preco') throw new HttpErro(400, `Registre antes uma compra de ${item.nome} com o valor pago, para eu saber quanto guardar.`);
  if (a.erro) throw new HttpErro(400, `Ainda não sei quando ${item.nome} acaba. Informe quanto dura ou toque em "Acabou 1" quando acabar uma unidade.`);
  const meta = await M.Meta.create({
    userId: req.user._id, nome: `Repor ${item.nome}`, tipo: 'compra', valorAlvo: a.valor, prazo: a.prazo, prioridade: 'alta', itemId: item._id,
    obs: 'Reserva automática: valor e prazo acompanham o preço da última compra e a previsão do estoque.',
  });
  res.status(201).json(meta);
}));

module.exports = router;
