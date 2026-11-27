// =====================================================================
// util.js — pequenas ferramentas usadas em vários lugares.
// =====================================================================
const { config } = require('./config');

const DIA = 24 * 60 * 60 * 1000; // um dia em milissegundos

// Erro "esperado" (ex.: 404 não encontrado). O tratador de erros em app.js
// transforma isso numa resposta JSON com a mensagem e o código certos.
class HttpErro extends Error {
  constructor(status, mensagem, extra = {}) {
    super(mensagem);
    this.status = status;
    this.extra = extra;
  }
}

// Rotas "async" que dão erro precisam avisar o Express; este envelope faz isso.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Resposta de erro padrão: { erro: "mensagem" }
const erro = (res, status, mensagem, extra = {}) => res.status(status).json({ erro: mensagem, ...extra });

// Quantos dias faltam até uma data (negativo = já passou). Compara só o DIA, não a hora.
function inicioDoDia(d = new Date()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
const diasAte = (data) => Math.round((inicioDoDia(data) - inicioDoDia()) / DIA);

// Situação do teste grátis / liberação de um usuário.
function statusConta(u) {
  const fim = new Date(u.createdAt.getTime() + config.diasTeste * DIA);
  const restantes = Math.ceil((fim - Date.now()) / DIA);
  return {
    liberado: u.liberado,
    diasRestantes: u.liberado ? null : Math.max(restantes, 0),
    expirou: !u.liberado && restantes <= 0,
  };
}

// O que mandamos para o app sobre o usuário (nunca a senha!).
const publico = (u) => ({
  id: u._id,
  nome: u.nome,
  email: u.email,
  config: { reservaMinima: u.config?.reservaMinima ?? 0, lembreteDias: u.config?.lembreteDias ?? 7,
    fontesCorridas: u.config?.fontesCorridas ?? [], metaCorridasMes: u.config?.metaCorridasMes ?? 0 },
  ...statusConta(u),
});

// Tipos de movimentação que ENTRAM dinheiro (o resto SAI).
const ehEntrada = (tipo) => tipo === 'receita' || tipo === 'a_receber';
const soma = (lista, campo = 'valor') => lista.reduce((s, x) => s + (Number(x[campo]) || 0), 0);
const reais = (n) => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ',');

// Limitador simples: no máximo "max" chamadas por IP a cada "janelaMs".
// Protege login/cadastro contra tentativas em massa (força bruta).
function limitar(max, janelaMs) {
  const acessos = new Map();
  return (req, res, next) => {
    const agora = Date.now();
    const recentes = (acessos.get(req.ip) || []).filter((t) => agora - t < janelaMs);
    if (recentes.length >= max) return erro(res, 429, 'Muitas tentativas. Aguarde alguns minutos.');
    recentes.push(agora);
    acessos.set(req.ip, recentes);
    next();
  };
}

module.exports = { DIA, HttpErro, wrap, erro, diasAte, inicioDoDia, statusConta, publico, ehEntrada, soma, reais, limitar };
