// =====================================================================
// server.js — PONTO DE PARTIDA da API.
// Aqui só fazemos 3 coisas: conectar no banco, ligar o servidor e
// agendar a limpeza da lixeira. O resto fica na pasta "src/".
// =====================================================================
const mongoose = require('mongoose');
const { config } = require('./src/config');
const app = require('./src/app');
const { limparLixeira } = require('./src/routes/recursos');

mongoose
  .connect(config.mongoUri)
  .then(() => {
    app.listen(config.porta, () => {
      console.log(`API rodando em http://localhost:${config.porta}`);
      console.log(`Painel admin:  http://localhost:${config.porta}/admin/`);
    });
    // Apaga de vez o que está na lixeira há mais de TRASH_DAYS dias (1x por dia).
    limparLixeira().catch((e) => console.error('Limpeza da lixeira:', e.message));
    setInterval(() => limparLixeira().catch(() => {}), 24 * 60 * 60 * 1000);
  })
  .catch((e) => {
    console.error('Não consegui conectar no MongoDB:', e.message);
    console.error('Confira a MONGODB_URI no .env e se seu IP está liberado no Atlas (Network Access).');
    process.exit(1);
  });
