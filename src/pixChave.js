// =====================================================================
// pixChave.js — confere o FORMATO de uma chave Pix (CPF, CNPJ, telefone,
// e-mail ou chave aleatória). Isto NÃO consulta o banco: não dá para saber
// de quem é a chave sem o banco; só descobrimos se ela está bem escrita.
// =====================================================================
const soDigitos = (s) => String(s).replace(/\D/g, '');

function cpfValido(c) {
  if (c.length !== 11 || /^(\d)\1+$/.test(c)) return false;
  for (const t of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < t; i++) soma += Number(c[i]) * (t + 1 - i);
    if (((soma * 10) % 11) % 10 !== Number(c[t])) return false;
  }
  return true;
}

function cnpjValido(c) {
  if (c.length !== 14 || /^(\d)\1+$/.test(c)) return false;
  for (const t of [12, 13]) {
    let soma = 0, peso = t - 7;
    for (let i = 0; i < t; i++) { soma += Number(c[i]) * peso--; if (peso < 2) peso = 9; }
    const dv = soma % 11 < 2 ? 0 : 11 - (soma % 11);
    if (dv !== Number(c[t])) return false;
  }
  return true;
}

// Devolve { tipo, chave } (chave já normalizada) ou null se estiver inválida.
function validarChavePix(entrada) {
  const bruto = String(entrada || '').trim();
  if (!bruto) return null;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bruto) && bruto.length <= 77) return { tipo: 'email', chave: bruto.toLowerCase() };
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bruto)) return { tipo: 'aleatoria', chave: bruto.toLowerCase() };
  if (bruto.startsWith('+')) { // telefone: +55 DDD número
    const d = soDigitos(bruto);
    return /^55\d{10,11}$/.test(d) ? { tipo: 'telefone', chave: '+' + d } : null;
  }
  const d = soDigitos(bruto);
  if (d.length === 11 && cpfValido(d)) return { tipo: 'cpf', chave: d };
  if (d.length === 14 && cnpjValido(d)) return { tipo: 'cnpj', chave: d };
  return null;
}

module.exports = { validarChavePix, cpfValido, cnpjValido };
