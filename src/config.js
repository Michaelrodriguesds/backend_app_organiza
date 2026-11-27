// =====================================================================
// config.js — lê as configurações do arquivo .env e valida.
// Assim o resto do código usa "config.jwtSecret" em vez de process.env.
// =====================================================================
require('dotenv').config();
// Fuso horário: "hoje" e "vence amanhã" dependem disso (o servidor do Render usa UTC).
process.env.TZ = process.env.TZ || 'America/Sao_Paulo';
const env = process.env;

const config = {
  porta: Number(env.PORT || 3000),
  mongoUri: env.MONGODB_URI,
  jwtSecret: env.JWT_SECRET,
  adminKey: env.ADMIN_KEY,
  diasTeste: Number(env.TRIAL_DAYS || 30),
  diasLixeira: Number(env.TRASH_DAYS || 30),
  contato: env.CONTATO_EMAIL || 'myshelrodrigues@gmail.com',
  // Pix para RECEBER (opcional): só funciona se você criar uma conta no Mercado Pago
  // e colocar o token aqui. Sem isso, a tela "Receber Pix" avisa que não está ativa.
  mpToken: env.MP_ACCESS_TOKEN || '',
  mpUrl: env.MP_API_URL || 'https://api.mercadopago.com',
  mpWebhookToken: env.MP_WEBHOOK_TOKEN || '', // senha extra na URL do webhook
};

// Sem essas três, a API não pode funcionar com segurança: avisa e para.
if (!config.mongoUri || !config.jwtSecret || !config.adminKey) {
  console.error('Faltam variáveis no arquivo .env: MONGODB_URI, JWT_SECRET e ADMIN_KEY.');
  console.error('Copie o .env.example para .env e preencha.');
  process.exit(1);
}

module.exports = { config };
