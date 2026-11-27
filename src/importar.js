// =====================================================================
// importar.js — lê o EXTRATO que você baixa do seu banco (CSV ou OFX) e
// transforma em uma lista de movimentações. Funciona com qualquer banco
// que deixe exportar o extrato, de graça, sem API.
// Cada linha vira { data, descricao, valor (positivo = entrou, negativo = saiu), idExterno }.
// =====================================================================

// tira acentos e deixa minúsculo: "Descrição" -> "descricao"
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// "1.234,56" | "-12,50" | "R$ 10,00" | "(5,00)" | "1234.56" -> número (ou null)
function lerNumero(texto) {
  let t = String(texto ?? '').replace(/R\$|\s/g, '');
  if (!t) return null;
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  if (t.startsWith('-')) { neg = !neg; t = t.slice(1); }
  if (t.startsWith('+')) t = t.slice(1);
  if (t.includes(',') && t.includes('.')) t = t.replace(/\./g, '').replace(',', '.');   // 1.234,56
  else if (t.includes(',')) t = t.replace(',', '.');                                      // 12,50
  else if (/^\d{1,3}(\.\d{3}){2,}$/.test(t)) t = t.replace(/\./g, '');                     // 1.234.567
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return neg ? -n : n;
}

// "25/12/2026" | "25/12/26" | "2026-12-25" | "2026-12-25T10:00:00" -> Date ao meio-dia UTC (ou null)
function lerData(texto) {
  const t = String(texto || '').trim();
  let a, m, d;
  let r = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/);
  if (r) { d = +r[1]; m = +r[2]; a = +r[3]; if (a < 100) a += 2000; }
  else if ((r = t.match(/^(\d{4})-(\d{2})-(\d{2})/))) { a = +r[1]; m = +r[2]; d = +r[3]; }
  else if ((r = t.match(/^(\d{4})(\d{2})(\d{2})/))) { a = +r[1]; m = +r[2]; d = +r[3]; } // OFX: 20261225...
  else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31 || a < 2000 || a > 2100) return null;
  const data = new Date(Date.UTC(a, m - 1, d, 12));
  return data.getUTCMonth() === m - 1 ? data : null; // recusa 31/02
}

// divide uma linha de CSV respeitando aspas
function dividirLinha(linha, sep) {
  const cel = []; let atual = ''; let aspas = false;
  for (let i = 0; i < linha.length; i++) {
    const c = linha[i];
    if (aspas) {
      if (c === '"' && linha[i + 1] === '"') { atual += '"'; i++; }
      else if (c === '"') aspas = false;
      else atual += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) { cel.push(atual); atual = ''; }
    else atual += c;
  }
  cel.push(atual);
  return cel.map((x) => x.trim());
}

const NOMES = {
  data: ['data', 'date', 'dt', 'data lancamento', 'data do lancamento', 'data da compra', 'data movimento'],
  desc: ['descricao', 'description', 'historico', 'lancamento', 'titulo', 'title', 'memo', 'detalhes', 'estabelecimento', 'nome'],
  valor: ['valor', 'amount', 'quantia', 'valor (r$)', 'valor r$', 'valor rs'],
  credito: ['credito', 'entrada', 'entradas', 'credito (r$)'],
  debito: ['debito', 'saida', 'saidas', 'debito (r$)'],
  id: ['identificador', 'id', 'fitid', 'id da transacao', 'codigo da transacao', 'transaction id'],
};

function parseCsv(texto) {
  const linhas = String(texto).replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  // procura a linha de cabeçalho nas primeiras 20 (alguns bancos põem título antes)
  for (let i = 0; i < Math.min(linhas.length, 20); i++) {
    const sep = [';', '\t', ','].map((s) => [s, (linhas[i].match(new RegExp(s === '\t' ? '\t' : '\\' + s, 'g')) || []).length]).sort((a, b) => b[1] - a[1])[0][0];
    const cab = dividirLinha(linhas[i], sep).map(norm);
    const col = (lista) => cab.findIndex((c) => lista.includes(c));
    const iData = col(NOMES.data), iDesc = col(NOMES.desc);
    const iValor = col(NOMES.valor), iCred = col(NOMES.credito), iDeb = col(NOMES.debito), iId = col(NOMES.id);
    if (iData < 0 || (iValor < 0 && iCred < 0 && iDeb < 0)) continue;

    const saida = []; const ignoradas = [];
    for (let j = i + 1; j < linhas.length; j++) {
      const c = dividirLinha(linhas[j], sep);
      const data = lerData(c[iData]);
      let valor = iValor >= 0 ? lerNumero(c[iValor]) : null;
      if (valor === null) {
        const cr = iCred >= 0 ? lerNumero(c[iCred]) : null, de = iDeb >= 0 ? lerNumero(c[iDeb]) : null;
        if (cr || de) valor = (cr ? Math.abs(cr) : 0) - (de ? Math.abs(de) : 0);
      }
      if (!data || valor === null || valor === 0) { ignoradas.push(j + 1); continue; }
      saida.push({ data, valor, descricao: (iDesc >= 0 ? c[iDesc] : '') || 'Movimentação', idExterno: iId >= 0 && c[iId] ? c[iId] : null });
    }
    return { linhas: saida, ignoradas };
  }
  return { linhas: [], ignoradas: [] };
}

function parseOfx(texto) {
  const saida = []; const ignoradas = [];
  const blocos = String(texto).match(/<STMTTRN>[\s\S]*?(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>|$)/gi) || [];
  const campo = (b, tag) => (b.match(new RegExp('<' + tag + '>([^<\\r\\n]*)', 'i')) || [])[1]?.trim();
  blocos.forEach((b, i) => {
    const data = lerData(campo(b, 'DTPOSTED') || '');
    const valor = lerNumero(campo(b, 'TRNAMT') || '');
    if (!data || valor === null || valor === 0) { ignoradas.push(i + 1); return; }
    saida.push({ data, valor, descricao: campo(b, 'MEMO') || campo(b, 'NAME') || 'Movimentação', idExterno: campo(b, 'FITID') || null });
  });
  return { linhas: saida, ignoradas };
}

function lerExtrato(texto) {
  return /<OFX|<STMTTRN>/i.test(texto) ? parseOfx(texto) : parseCsv(texto);
}

module.exports = { lerExtrato, lerNumero, lerData };
