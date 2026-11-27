// =====================================================================
// app.js — monta o servidor Express: liga os "porteiros" e as rotas.
// (Separado do server.js para ficar fácil de testar.)
// =====================================================================
const express = require('express');
const cors = require('cors');
const path = require('path');
const { erro, HttpErro } = require('./util');

const app = express();

app.set('trust proxy', 1);                 // no Render o IP real vem por um proxy
app.use(cors());                           // deixa o app (outra porta/endereço) falar com a API
app.use(express.json({ limit: '1mb' }));   // entende o corpo das requisições em JSON

// Painel de administração (página HTML simples)
app.use('/admin', express.static(path.join(__dirname, '..', 'admin')));

// Rotas públicas
app.get('/', (_req, res) => res.json({ app: 'Organiza+ API', ok: true }));
app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api', require('./routes/carteira').publico); // webhook do Pix (o provedor não tem login)

// Rotas que exigem login
app.use('/api', require('./routes/conta'));
app.use('/api', require('./routes/recursos').router);
app.use('/api', require('./routes/painel'));
app.use('/api', require('./routes/carteira').router);
app.use('/api', require('./routes/insights'));
app.use('/api', require('./routes/corridas'));
app.use('/api', require('./routes/planoMetas'));
app.use('/api', require('./routes/recorrentes'));

// Rota que não existe
app.use('/api', (_req, res) => erro(res, 404, 'Rota não encontrada.'));

// TRATADOR DE ERROS: qualquer erro cai aqui e vira uma resposta amigável.
app.use((err, _req, res, _next) => {
  if (err instanceof HttpErro) return erro(res, err.status, err.message, err.extra);
  if (err.name === 'ValidationError') return erro(res, 400, 'Dados inválidos: ' + Object.keys(err.errors).join(', '));
  if (err.name === 'CastError') return erro(res, 400, 'Valor inválido no campo: ' + err.path);
  if (err.code === 11000) return erro(res, 409, 'Já existe um registro com esses dados.');
  if (err.type === 'entity.parse.failed') return erro(res, 400, 'JSON inválido.');
  console.error(err);
  erro(res, 500, 'Erro interno no servidor.');
});

module.exports = app;
