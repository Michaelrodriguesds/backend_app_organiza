// =====================================================================
// carteira.js — a "carteira digital pessoal": resumo, extrato, importação
// do extrato do banco, Pix (receber com confirmação do provedor; enviar =
// registrar) e registro de atividade.
//
// REGRAS DE OURO:
//  1) O app NÃO move dinheiro do seu banco. Saldo aqui = o que VOCÊ registrou
//     (ou importou do extrato). Não é o saldo do banco.
//  2) Pix recebido só vira dinheiro quando o PROVEDOR confirma (e o valor bate).
//  3) O frontend nunca grava saldo: só pede ações; quem decide é esta API.
// =====================================================================
const crypto = require('crypto');
const express = require('express');
const M = require('../models');
const { config } = require('../config');
const { auth } = require('../middleware');
const { wrap, HttpErro, DIA, ehEntrada, soma, limitar } = require('../util');
const { auditar } = require('../auditoria');
const { lerExtrato } = require('../importar');
const { validarChavePix } = require('../pixChave');
const mp = require('../pixProvedor');

const router = express.Router();
const publico = express.Router(); // rotas SEM login (só o webhook)
router.use(auth);

const arred = (n) => Math.round(n * 100) / 100;
const escapar = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// "2026-11-05" -> Date no começo desse dia (hora local do servidor)
function dia(texto) {
  const r = String(texto || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!r) return null;
  const d = new Date(+r[1], +r[2] - 1, +r[3]);
  return isNaN(d) ? null : d;
}

async function exigirConta(contaId, req) {
  if (!contaId) return null;
  const c = await M.Conta.findOne({ _id: contaId, userId: req.user._id, excluidoEm: null });
  if (!c) throw new HttpErro(400, 'Conta não encontrada.');
  return c._id;
}

// ---------------------------------------------------------------------
// GET /api/carteira — tudo da tela inicial da carteira
// ---------------------------------------------------------------------
router.get('/carteira', wrap(async (req, res) => {
  const uid = req.user._id;
  const [contas, feitos, metas] = await Promise.all([
    M.Conta.find({ userId: uid, excluidoEm: null }).sort({ createdAt: 1 }).lean(),
    M.Movimentacao.find({ userId: uid, excluidoEm: null, pago: true }).sort({ data: -1, _id: -1 }).lean(),
    M.Meta.find({ userId: uid, excluidoEm: null }).lean(),
  ]);

  const saldo = soma(contas, 'saldoInicial')
    + soma(feitos.filter((m) => ehEntrada(m.tipo)))
    - soma(feitos.filter((m) => !ehEntrada(m.tipo)));

  // saldo de cada conta (saldo inicial + entradas - saídas ligadas a ela)
  const contasSaldo = contas.map((c) => {
    let s = c.saldoInicial || 0;
    for (const m of feitos) if (String(m.contaId) === String(c._id)) s += ehEntrada(m.tipo) ? m.valor : -m.valor;
    return { _id: c._id, nome: c.nome, tipo: c.tipo, saldoAtual: arred(s) };
  });

  // dinheiro guardado em objetivos (organização virtual dentro do app)
  const guardado = Math.max(0, soma(metas.flatMap((m) => m.aportes || []).map((a) => ({ valor: a.valor }))));

  // últimos 6 meses (entradas x saídas) e gastos do mês atual por categoria
  const agora = new Date();
  const meses = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(agora.getFullYear(), agora.getMonth() - i, 1);
    meses.push({ ano: d.getFullYear(), mes: d.getMonth() + 1, entradas: 0, saidas: 0 });
  }
  const categorias = {};
  for (const m of feitos) {
    const d = new Date(m.data);
    const alvo = meses.find((x) => x.ano === d.getFullYear() && x.mes === d.getMonth() + 1);
    if (!alvo) continue;
    if (ehEntrada(m.tipo)) alvo.entradas += m.valor;
    else {
      alvo.saidas += m.valor;
      if (alvo === meses[5]) categorias[m.categoria] = (categorias[m.categoria] || 0) + m.valor;
    }
  }
  const mesAtual = meses[5];

  res.json({
    saldo: arred(saldo),
    guardado: arred(guardado),
    livre: arred(saldo - guardado),
    contas: contasSaldo,
    mesAtual: { entradas: arred(mesAtual.entradas), saidas: arred(mesAtual.saidas) },
    meses: meses.map((m) => ({ ...m, entradas: arred(m.entradas), saidas: arred(m.saidas) })),
    porCategoria: Object.entries(categorias).map(([categoria, total]) => ({ categoria, total: arred(total) })).sort((a, b) => b.total - a.total),
    ultimas: feitos.slice(0, 8).map(linhaExtrato),
    pix: { receberAtivo: mp.configurado() },
    aviso: 'O saldo é calculado a partir dos seus registros. Não é o saldo do banco.',
  });
}));

const linhaExtrato = (m) => ({
  _id: m._id, tipo: m.tipo, descricao: m.descricao, valor: m.valor, data: m.data,
  categoria: m.categoria, meio: m.meio || null, contaId: m.contaId || null, importado: !!m.externoId,
});

// ---------------------------------------------------------------------
// GET /api/extrato?de=2026-11-01&ate=2026-11-30&tipo=entrada|saida&categoria=&q=&pagina=1
// Só movimentações REAIS (pagas). Padrão: mês atual. Máximo 400 dias por consulta.
// ---------------------------------------------------------------------
router.get('/extrato', wrap(async (req, res) => {
  const hoje = new Date();
  const de = dia(req.query.de) || new Date(hoje.getFullYear(), hoje.getMonth(), 1);
  const ate = dia(req.query.ate) || new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0);
  const fim = new Date(ate.getTime() + DIA); // "até" inclui o dia inteiro
  if (fim <= de) throw new HttpErro(400, 'A data final precisa ser depois da inicial.');
  if (fim - de > 400 * DIA) throw new HttpErro(400, 'Escolha um período de até 400 dias.');

  const filtro = { userId: req.user._id, excluidoEm: null, pago: true, data: { $gte: de, $lt: fim } };
  // a_pagar / a_receber já pagos também são saídas / entradas reais
  if (req.query.tipo === 'entrada') filtro.tipo = { $in: ['receita', 'a_receber'] };
  else if (req.query.tipo === 'saida') filtro.tipo = { $in: ['despesa', 'a_pagar'] };
  if (req.query.categoria) filtro.categoria = String(req.query.categoria);
  if (req.query.q) filtro.descricao = { $regex: escapar(String(req.query.q).slice(0, 60)), $options: 'i' };

  const todas = await M.Movimentacao.find(filtro).sort({ data: -1, _id: -1 }).lean();
  const entradas = soma(todas.filter((m) => ehEntrada(m.tipo)));
  const saidas = soma(todas.filter((m) => !ehEntrada(m.tipo)));

  const limite = Math.min(Math.max(Number(req.query.limite) || 30, 1), 100);
  const pagina = Math.max(Number(req.query.pagina) || 1, 1);
  res.json({
    de: de.toISOString().slice(0, 10), ate: ate.toISOString().slice(0, 10),
    itens: todas.slice((pagina - 1) * limite, pagina * limite).map(linhaExtrato),
    total: todas.length, pagina, paginas: Math.max(Math.ceil(todas.length / limite), 1),
    entradas: arred(entradas), saidas: arred(saidas), saldoPeriodo: arred(entradas - saidas),
  });
}));

// ---------------------------------------------------------------------
// POST /api/extrato/importar { texto, contaId?, invertido?, simular? }
// Cola o CSV/OFX do seu banco. Com "simular" só mostra o que seria importado.
// Linhas repetidas (mesmo identificador) são ignoradas: dá para importar de novo.
// ---------------------------------------------------------------------
router.post('/extrato/importar', wrap(async (req, res) => {
  const { texto, invertido, simular } = req.body || {};
  if (typeof texto !== 'string' || texto.trim().length < 10) throw new HttpErro(400, 'Cole o conteúdo do extrato (CSV ou OFX).');
  if (texto.length > 700000) throw new HttpErro(400, 'Arquivo grande demais. Importe em partes (por mês).');
  const contaId = await exigirConta(req.body.contaId, req);

  const { linhas, ignoradas } = lerExtrato(texto);
  if (!linhas.length) throw new HttpErro(400, 'Não encontrei movimentações. Confira se colou o extrato completo, com a linha de títulos (CSV) ou o arquivo OFX.');
  if (linhas.length > 2000) throw new HttpErro(400, 'Mais de 2.000 linhas. Importe em partes (por mês).');

  // identificador de cada linha: o do banco, ou um "resumo" estável (data+valor+texto+nº da repetição)
  const vistos = {};
  const itens = linhas.map((l) => {
    const valor = invertido ? -l.valor : l.valor;
    let id;
    if (l.idExterno) id = `imp:${l.idExterno}`;
    else {
      const base = `${l.data.toISOString().slice(0, 10)}|${l.valor}|${l.descricao}`;
      vistos[base] = (vistos[base] || 0) + 1;
      id = `imp:${crypto.createHash('sha1').update(`${req.user._id}|${base}`).digest('hex').slice(0, 20)}:${vistos[base]}`;
    }
    const descricao = String(l.descricao).replace(/\s+/g, ' ').trim().slice(0, 120) || 'Movimentação';
    return {
      userId: req.user._id, tipo: valor > 0 ? 'receita' : 'despesa', descricao, valor: arred(Math.abs(valor)),
      data: l.data, pago: true, categoria: 'outros', contaId, meio: /pix/i.test(descricao) ? 'pix' : null,
      origem: { tipo: 'importacao' }, externoId: id,
    };
  });

  const existentes = new Set((await M.Movimentacao.find({ userId: req.user._id, externoId: { $in: itens.map((i) => i.externoId) } }).select('externoId').lean()).map((m) => m.externoId));
  const novos = itens.filter((i) => !existentes.has(i.externoId));
  const resumo = {
    lidas: itens.length, novas: novos.length, duplicadas: itens.length - novos.length, ignoradas: ignoradas.length,
    entradas: arred(soma(novos.filter((i) => i.tipo === 'receita'))), saidas: arred(soma(novos.filter((i) => i.tipo === 'despesa'))),
    amostra: novos.slice(0, 5).map((i) => ({ data: i.data, descricao: i.descricao, tipo: i.tipo, valor: i.valor })),
  };
  if (simular) return res.json({ ...resumo, simulacao: true });

  let gravadas = 0;
  if (novos.length) {
    try {
      gravadas = (await M.Movimentacao.insertMany(novos, { ordered: false })).length;
    } catch (e) {
      if (e.code !== 11000 && !e.writeErrors) throw e; // duplicata na disputa: ignora
      gravadas = e.insertedDocs?.length ?? novos.length - (e.writeErrors?.length || 0);
    }
  }
  await auditar(req, 'extrato.importar', true, { lidas: itens.length, gravadas });
  res.status(201).json({ ...resumo, gravadas });
}));

// ---------------------------------------------------------------------
// PIX
// ---------------------------------------------------------------------
router.get('/pix/status', (_req, res) => res.json({
  receber: { ativo: mp.configurado(), provedor: 'Mercado Pago' },
  enviar: {
    automatico: false,
    motivo: 'Enviar Pix pelo app exige uma instituição autorizada pelo Banco Central e normalmente é pago. Aqui você prepara o Pix, paga no app do seu banco e confirma.',
  },
}));

// Cria uma cobrança Pix (QR Code + copia e cola) pelo provedor.
router.post('/pix/cobrancas', limitar(30, 60 * 60 * 1000), wrap(async (req, res) => {
  if (!mp.configurado()) throw new HttpErro(503, 'Receber Pix ainda não está ativo. Veja INTEGRACAO-PIX.md para ligar o Mercado Pago.');
  const chave = String(req.get('Idempotency-Key') || '').trim();
  if (chave.length < 16 || chave.length > 80) throw new HttpErro(400, 'Falta o cabeçalho Idempotency-Key (proteção contra cobrança duplicada).');

  // mesma chave = mesma cobrança (se o app repetir o pedido, não cria outra)
  const repetida = await M.PixCobranca.findOne({ userId: req.user._id, chaveIdempotencia: chave });
  if (repetida) return res.json(cobrancaPublica(repetida, true));

  const valor = arred(Number(req.body.valor));
  if (!(valor >= 0.01) || valor > 100000) throw new HttpErro(400, 'Informe um valor entre R$ 0,01 e R$ 100.000,00.');
  const minutos = Math.min(Math.max(Number(req.body.minutos) || 60, 30), 1440);
  const descricao = String(req.body.descricao || 'Pix recebido').trim().slice(0, 100) || 'Pix recebido';
  const contaId = await exigirConta(req.body.contaId, req);
  const documento = String(req.body.documento || '').replace(/\D/g, '');

  if ((await M.PixCobranca.countDocuments({ userId: req.user._id, status: 'pendente' })) >= 20) {
    throw new HttpErro(429, 'Você tem muitas cobranças pendentes. Aguarde expirarem ou receba as que já criou.');
  }

  const expiraEm = new Date(Date.now() + minutos * 60 * 1000);
  let r;
  try {
    r = await mp.criarCobranca({ valor, descricao, email: req.user.email, documento: [11, 14].includes(documento.length) ? documento : null, expiraEm, chave });
  } catch (e) {
    await auditar(req, 'pix.cobranca.criar', false, { valor, erro: e.message });
    throw e;
  }
  const cob = await M.PixCobranca.create({
    userId: req.user._id, valor, descricao, providerId: r.providerId, chaveIdempotencia: chave,
    copiaECola: r.copiaECola, qrBase64: r.qrBase64, expiraEm, contaId, status: mp.traduzirStatus(r.status),
  });
  await auditar(req, 'pix.cobranca.criar', true, { id: cob._id, valor });
  res.status(201).json(cobrancaPublica(cob, true));
}));

const cobrancaPublica = (c, comQr = false) => ({
  _id: c._id, valor: c.valor, descricao: c.descricao, status: c.status, expiraEm: c.expiraEm,
  confirmadoEm: c.confirmadoEm || null, criadoEm: c.createdAt, provedor: c.provedor, contaId: c.contaId || null,
  ...(comQr ? { copiaECola: c.copiaECola, qrBase64: c.qrBase64 } : {}),
});

// Pergunta ao provedor como está a cobrança e atualiza (de forma segura e sem duplicar).
async function atualizarCobranca(cob) {
  if (['expirado', 'cancelado', 'falhou'].includes(cob.status)) return cob;
  const info = await mp.consultar(cob.providerId);

  // Estorno de um Pix que já tinha sido confirmado: lança a saída correspondente.
  if (cob.status === 'confirmado') {
    if (['refunded', 'charged_back'].includes(info.status)) {
      const antes = await M.PixCobranca.findOneAndUpdate({ _id: cob._id, status: 'confirmado' }, { status: 'cancelado' });
      if (antes) {
        await M.Movimentacao.create({
          userId: cob.userId, tipo: 'despesa', descricao: `Estorno de Pix recebido (${cob.descricao})`.slice(0, 120), valor: cob.valor,
          data: new Date(), pago: true, categoria: 'outros', contaId: cob.contaId, meio: 'pix',
          origem: { tipo: 'pix_estorno', refId: cob._id }, externoId: `pixrev:${cob.providerId}`,
        }).catch((e) => { if (e.code !== 11000) throw e; });
      }
    }
    return M.PixCobranca.findById(cob._id);
  }

  const novo = mp.traduzirStatus(info.status);
  if (novo === 'confirmado') {
    // segurança: o valor pago pelo provedor tem que ser o valor da cobrança
    if (Math.abs(info.valor - cob.valor) > 0.005) {
      await M.PixCobranca.findOneAndUpdate({ _id: cob._id, status: 'pendente' }, { status: 'falhou' });
      await M.Auditoria.create({ userId: cob.userId, acao: 'pix.cobranca.valor_divergente', ok: false, detalhe: { id: cob._id, esperado: cob.valor, recebido: info.valor } });
      return M.PixCobranca.findById(cob._id);
    }
    // só UMA chamada consegue passar de 'pendente' para 'confirmado' (evita lançar 2 vezes)
    const antes = await M.PixCobranca.findOneAndUpdate({ _id: cob._id, status: 'pendente' }, { status: 'confirmado', confirmadoEm: new Date() });
    if (antes) {
      await M.Movimentacao.create({
        userId: cob.userId, tipo: 'receita', descricao: `Pix recebido: ${cob.descricao}`.slice(0, 120), valor: cob.valor,
        data: new Date(), pago: true, categoria: 'outros', contaId: cob.contaId, meio: 'pix',
        origem: { tipo: 'pix_cobranca', refId: cob._id }, externoId: `pix:${cob.providerId}`,
      }).catch((e) => { if (e.code !== 11000) throw e; });
      await M.Auditoria.create({ userId: cob.userId, acao: 'pix.cobranca.confirmada', ok: true, detalhe: { id: cob._id, valor: cob.valor } });
    }
  } else if (novo !== 'pendente') {
    await M.PixCobranca.findOneAndUpdate({ _id: cob._id, status: 'pendente' }, { status: novo });
  } else if (cob.expiraEm && cob.expiraEm < new Date()) {
    await M.PixCobranca.findOneAndUpdate({ _id: cob._id, status: 'pendente' }, { status: 'expirado' });
  }
  return M.PixCobranca.findById(cob._id);
}

router.get('/pix/cobrancas', wrap(async (req, res) => {
  const lista = await M.PixCobranca.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(30).lean();
  res.json(lista.map((c) => cobrancaPublica(c)));
}));

router.get('/pix/cobrancas/:id', wrap(async (req, res) => {
  let cob = await M.PixCobranca.findOne({ _id: req.params.id, userId: req.user._id });
  if (!cob) throw new HttpErro(404, 'Cobrança não encontrada.');
  let aviso = null;
  try {
    if (mp.configurado()) cob = await atualizarCobranca(cob);
  } catch (e) {
    aviso = 'Não consegui confirmar agora com o provedor: ' + e.message; // mantém o status que já temos
  }
  res.json({ ...cobrancaPublica(cob, cob.status === 'pendente'), aviso });
}));

// Aviso automático do Mercado Pago (webhook). Não confiamos no conteúdo: usamos só o
// id e PERGUNTAMOS ao provedor. Opcional: senha extra na URL (MP_WEBHOOK_TOKEN).
publico.post('/pix/webhook/mercadopago', limitar(300, 60 * 1000), wrap(async (req, res) => {
  if (config.mpWebhookToken) {
    const dado = Buffer.from(String(req.query.segredo || ''));
    const certo = Buffer.from(config.mpWebhookToken);
    if (dado.length !== certo.length || !crypto.timingSafeEqual(dado, certo)) {
      await M.Auditoria.create({ acao: 'pix.webhook.segredo_invalido', ok: false, ip: req.ip });
      return res.status(401).json({ erro: 'Não autorizado.' });
    }
  }
  const id = req.body?.data?.id || req.query['data.id'] || (req.query.topic === 'payment' ? req.query.id : null);
  if (id && mp.configurado()) {
    const cob = await M.PixCobranca.findOne({ providerId: String(id) });
    if (cob) {
      try { await atualizarCobranca(cob); }
      catch (e) { await M.Auditoria.create({ userId: cob.userId, acao: 'pix.webhook.falha', ok: false, detalhe: { erro: e.message } }); }
    }
  }
  res.json({ ok: true }); // sempre 200 rápido, para o provedor não ficar reenviando
}));

// ---------------------------------------------------------------------
// POST /api/pix/envios — REGISTRA um Pix que você vai pagar no app do seu banco.
// O Organiza+ NÃO envia dinheiro. Cria uma conta "a pagar"; depois que você pagar
// no banco, marque como paga (ou importe o extrato).
// ---------------------------------------------------------------------
router.post('/pix/envios', wrap(async (req, res) => {
  const chave = validarChavePix(req.body.chave);
  if (!chave) throw new HttpErro(400, 'Chave Pix inválida. Use CPF, CNPJ, telefone com +55, e-mail ou chave aleatória.');
  const nome = String(req.body.nome || '').trim().slice(0, 60);
  if (nome.length < 2) throw new HttpErro(400, 'Informe o nome de quem vai receber (para você se lembrar).');
  const valor = arred(Number(req.body.valor));
  if (!(valor >= 0.01) || valor > 10000000) throw new HttpErro(400, 'Informe um valor válido.');
  const contaId = await exigirConta(req.body.contaId, req);
  const descricao = `Pix para ${nome}`;

  // proteção contra duplicidade: mesmo destinatário e valor em 2 minutos
  if (!req.body.forcar) {
    const repetido = await M.Movimentacao.findOne({
      userId: req.user._id, 'origem.tipo': 'pix_envio', descricao, valor, createdAt: { $gt: new Date(Date.now() - 2 * 60 * 1000) },
    });
    if (repetido) throw new HttpErro(409, 'Você acabou de registrar um Pix igual a este. Se for outro, confirme novamente.', { duplicado: true });
  }

  const mov = await M.Movimentacao.create({
    userId: req.user._id, tipo: 'a_pagar', descricao, valor, data: new Date(), pago: false,
    categoria: 'outros', contaId, meio: 'pix', origem: { tipo: 'pix_envio' },
  });
  await auditar(req, 'pix.envio.registrado', true, { id: mov._id, valor, tipoChave: chave.tipo }); // a chave NÃO é gravada
  res.status(201).json({
    movimentacao: linhaExtrato(mov.toObject()), tipoChave: chave.tipo, chave: chave.chave,
    aviso: 'Registrado como CONTA A PAGAR. O Organiza+ não envia o Pix: pague no app do seu banco e depois confirme aqui.',
  });
}));

// ---------------------------------------------------------------------
// GET /api/auditoria — últimas atividades da sua conta
// ---------------------------------------------------------------------
router.get('/auditoria', wrap(async (req, res) => {
  const lista = await M.Auditoria.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(60).lean();
  res.json(lista.map((a) => ({ _id: a._id, acao: a.acao, ok: a.ok, quando: a.createdAt, detalhe: a.detalhe || null })));
}));

module.exports = { router, publico };
