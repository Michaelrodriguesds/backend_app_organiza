// =====================================================================
// models.js — o "molde" de cada tipo de dado guardado no MongoDB.
// Pense assim: cada Model é uma gaveta; cada Schema diz o que vai em cada ficha.
// =====================================================================
const mongoose = require('mongoose');
const { Schema, model } = mongoose;

// ---------- Usuário ----------
const User = model('User', new Schema({
  nome: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  senhaHash: { type: String, required: true },      // a senha NUNCA é guardada pura
  ativo: { type: Boolean, default: true },          // false = bloqueado pelo admin
  liberado: { type: Boolean, default: false },      // true = acesso liberado depois do teste
  config: {
    reservaMinima: { type: Number, default: 0, min: 0 },     // saldo que você não quer ficar abaixo
    lembreteDias: { type: Number, default: 7, min: 1, max: 60 }, // com quantos dias avisar
  },
  resetCodeHash: String,   // código de "esqueci a senha" (também guardado como hash)
  resetExpira: Date,
}, { timestamps: true })); // timestamps cria createdAt e updatedAt sozinho

// ---------- Campos que TODO dado do usuário tem ----------
// userId  -> de quem é o registro (cada pessoa só enxerga o que é dela)
// excluidoEm -> LIXEIRA: em vez de apagar, marcamos a data. null = ativo.
const comum = () => ({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  excluidoEm: { type: Date, default: null, index: true },
});

// Fábrica de modelos: junta os campos comuns com os campos específicos.
function criar(nome, campos, extra) {
  const schema = new Schema({ ...comum(), ...campos }, { timestamps: true });
  if (extra) extra(schema); // permite criar índices
  return model(nome, schema);
}

// ---------- Contas e cartões ("de onde sai/entra o dinheiro") ----------
const Conta = criar('Conta', {
  nome: { type: String, required: true, trim: true },
  tipo: { type: String, enum: ['conta', 'carteira', 'cartao', 'outro'], default: 'conta' },
  saldoInicial: { type: Number, default: 0 },
});

// ---------- Veículos e manutenções ----------
const Veiculo = criar('Veiculo', {
  tipo: { type: String, enum: ['carro', 'moto', 'outro'], default: 'carro' },
  marca: String,
  modelo: { type: String, required: true, trim: true },
  ano: Number,
  placa: String,
  km: { type: Number, default: 0 },
  obs: String,
});

const Manutencao = criar('Manutencao', {
  veiculoId: { type: Schema.Types.ObjectId, ref: 'Veiculo', required: true, index: true },
  descricao: { type: String, required: true, trim: true },
  data: { type: Date, required: true },
  km: Number,
  valor: { type: Number, default: 0, min: 0 },
  oficina: String,
  obs: String,
  // "Próxima manutenção": por data OU por km (o que chegar primeiro avisa).
  proximaData: Date,
  proximoKm: Number,
});

// ---------- Dinheiro: entradas, saídas, contas a pagar e a receber ----------
const Movimentacao = criar('Movimentacao', {
  // receita/despesa = já aconteceu | a_pagar/a_receber = ainda vai acontecer (pago=false)
  tipo: { type: String, enum: ['receita', 'despesa', 'a_receber', 'a_pagar'], required: true },
  descricao: { type: String, required: true, trim: true },
  valor: { type: Number, required: true, min: 0 },
  data: { type: Date, required: true },           // data do fato ou do vencimento
  pago: { type: Boolean, default: true },
  categoria: { type: String, default: 'outros' },
  contaId: { type: Schema.Types.ObjectId, ref: 'Conta', default: null },
  // De onde veio este lançamento (ex.: de uma manutenção). Evita cadastrar 2 vezes.
  origem: { tipo: String, refId: Schema.Types.ObjectId },
}, (s) => s.index({ userId: 1, data: -1 }));

// ---------- Dívidas e empréstimos ----------
const Divida = criar('Divida', {
  sentido: { type: String, enum: ['devo', 'devem_me'], required: true },
  pessoa: { type: String, required: true, trim: true },
  valor: { type: Number, required: true, min: 0 },
  pago: { type: Number, default: 0, min: 0 },
  vencimento: Date,
  obs: String,
});

// ---------- Metas e compras futuras (NÃO são despesa!) ----------
const Meta = criar('Meta', {
  nome: { type: String, required: true, trim: true },
  tipo: { type: String, enum: ['meta', 'compra'], default: 'meta' },
  valorAlvo: { type: Number, required: true, min: 0 },
  prazo: Date,
  prioridade: { type: String, enum: ['baixa', 'media', 'alta'], default: 'media' },
  obs: String,
  aportes: [{ valor: Number, data: Date, obs: String }], // dinheiro guardado (ou retirado)
});

// ---------- Casa: estoque de itens que acabam (gás, água...) ----------
const Item = criar('Item', {
  nome: { type: String, required: true, trim: true },
  unidade: { type: String, default: 'un' },
  quantidade: { type: Number, default: 0, min: 0 },
  duracaoDias: Number,             // quanto dura 1 unidade (sua estimativa inicial)
  inicioUso: Date,                 // quando a unidade ATUAL começou a ser usada
  historicoDuracao: [Number],      // quantos dias cada unidade realmente durou
  compras: [{ data: Date, quantidade: Number, valor: Number }],
});

// ---------- Eventos com orçamento ----------
const Evento = criar('Evento', {
  nome: { type: String, required: true, trim: true },
  data: { type: Date, required: true },
  hora: String,
  local: String,
  obs: String,
  itens: [{ descricao: String, previsto: { type: Number, default: 0 }, real: { type: Number, default: 0 } }],
});

// ---------- Notas e lembretes ----------
const Nota = criar('Nota', {
  titulo: { type: String, required: true, trim: true },
  texto: String,
  categoria: { type: String, default: 'pessoal' },
  fixada: { type: Boolean, default: false },
  favorita: { type: Boolean, default: false },
});

const Lembrete = criar('Lembrete', {
  titulo: { type: String, required: true, trim: true },
  data: { type: Date, required: true },
  feito: { type: Boolean, default: false },
});

// ---------- Feedback dos usuários ----------
const Feedback = criar('Feedback', { texto: { type: String, required: true } });

module.exports = { User, Conta, Veiculo, Manutencao, Movimentacao, Divida, Meta, Item, Evento, Nota, Lembrete, Feedback };
