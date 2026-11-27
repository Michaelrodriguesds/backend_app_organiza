// =====================================================================
// pixProvedor.js — conversa com o Mercado Pago para RECEBER Pix.
// Baseado na documentação pública do Mercado Pago ("Checkout API — Pix"):
//   POST /v1/payments   (com o cabeçalho X-Idempotency-Key)  -> cria o Pix
//   GET  /v1/payments/{id}                                     -> consulta o status
// Só funciona se MP_ACCESS_TOKEN estiver no .env. O dinheiro cai na sua conta
// do Mercado Pago (não direto no seu banco).
// ATENÇÃO: este arquivo foi testado só contra um servidor simulado; confira com a
// conta real do Mercado Pago (veja INTEGRACAO-PIX.md).
// =====================================================================
const { config } = require('./config');
const { HttpErro } = require('./util');

const configurado = () => !!config.mpToken;

const cabecalhos = (extra = {}) => ({
  Authorization: `Bearer ${config.mpToken}`,
  'Content-Type': 'application/json',
  ...extra,
});

// Data no formato com fuso de Brasília (-03:00), como nos exemplos da documentação.
function dataComFuso(d) {
  const x = new Date(d.getTime() - 3 * 3600 * 1000);
  return x.toISOString().replace('Z', '-03:00');
}

async function chamar(url, opcoes) {
  let r;
  try {
    r = await fetch(url, { ...opcoes, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new HttpErro(502, 'Não consegui falar com o Mercado Pago. Tente de novo em instantes.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpErro(502, `Mercado Pago recusou a operação: ${j.message || j.error || r.status}`);
  return j;
}

// Cria uma cobrança Pix (QR Code + copia e cola).
async function criarCobranca({ valor, descricao, email, documento, expiraEm, chave }) {
  const corpo = {
    transaction_amount: Number(valor.toFixed(2)),
    description: descricao,
    payment_method_id: 'pix',
    date_of_expiration: dataComFuso(expiraEm),
    payer: { email, ...(documento ? { identification: { type: documento.length === 14 ? 'CNPJ' : 'CPF', number: documento } } : {}) },
  };
  const j = await chamar(`${config.mpUrl}/v1/payments`, {
    method: 'POST', headers: cabecalhos({ 'X-Idempotency-Key': chave }), body: JSON.stringify(corpo),
  });
  const dados = j.point_of_interaction?.transaction_data || {};
  if (!j.id || !dados.qr_code) throw new HttpErro(502, 'O Mercado Pago não devolveu o QR Code do Pix.');
  return { providerId: String(j.id), status: j.status, copiaECola: dados.qr_code, qrBase64: dados.qr_code_base64 || null };
}

// Pergunta ao Mercado Pago como está um pagamento. NUNCA confiamos só no aviso (webhook).
async function consultar(providerId) {
  const j = await chamar(`${config.mpUrl}/v1/payments/${encodeURIComponent(providerId)}`, { method: 'GET', headers: cabecalhos() });
  return { providerId: String(j.id), status: j.status, valor: Number(j.transaction_amount) };
}

// status do Mercado Pago -> status nosso
function traduzirStatus(s) {
  if (s === 'approved') return 'confirmado';
  if (s === 'rejected') return 'falhou';
  if (s === 'cancelled' || s === 'refunded' || s === 'charged_back') return 'cancelado';
  return 'pendente'; // pending, in_process, authorized...
}

module.exports = { configurado, criarCobranca, consultar, traduzirStatus };
