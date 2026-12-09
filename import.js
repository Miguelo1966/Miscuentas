'use strict';
/* =========================================================
   Mis Cuentas — Fase 2: importación de extractos bancarios
   Lee Excel (.xlsx / .xls) o CSV, detecta columnas, evita
   duplicados, sugiere categorías, enlaza fijos y cuadra saldo.
   Todo se procesa en el propio dispositivo.
   ========================================================= */

/* ---------- Lectura del fichero ---------- */
function loadXLSX(){
  if (window.XLSX) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'lib/xlsx.full.min.js';
    s.onload = res;
    s.onerror = () => rej(new Error('No se pudo cargar el lector de Excel. Abre la app con conexión una vez y vuelve a intentarlo.'));
    document.head.appendChild(s);
  });
}
async function readRows(file){
  await loadXLSX();
  const buf = await file.arrayBuffer();
  let wb;
  if (/\.(csv|txt)$/i.test(file.name)){
    let text;
    try { text = new TextDecoder('utf-8', {fatal:true}).decode(buf); } catch { text = new TextDecoder('windows-1252').decode(buf); }
    wb = XLSX.read(text.replace(/^﻿/, ''), {type:'string', raw:true});
  } else {
    wb = XLSX.read(buf, {type:'array'});
  }
  const ws = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(ws, {header:1, raw:true, defval:'', blankrows:false});
}

/* ---------- Interpretación de valores ---------- */
const nrm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const conceptKey = s => nrm(s).replace(/\d+/g, ' ').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const shortKey = s => conceptKey(s).split(' ').filter(w => w.length > 2).slice(0, 3).join(' ');

function parseSigned(v){
  if (typeof v === 'number') return Math.round(v * 100) / 100;
  let s = String(v ?? '').trim().replace(/\s|€|eur/gi, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)){ neg = true; s = s.slice(1, -1); }
  if (s.endsWith('-')){ neg = true; s = s.slice(0, -1); }
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^[+-]?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = parseFloat(s);
  if (isNaN(n)) return null;
  return Math.round((neg ? -n : n) * 100) / 100;
}
function validYmd(y, m, d){
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}
function parseDateCell(v){
  if (typeof v === 'number' && v > 20000 && v < 80000){
    const d = new Date(Math.round((v - 25569) * 86400000));
    return validYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/);
  if (m){ let y = +m[3]; if (y < 100) y += 2000; return validYmd(y, +m[2], +m[1]); }
  m = s.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})\b/);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  return null;
}

/* ---------- Detección de cabecera y columnas ---------- */
const HDR_WORDS = ['fecha','concepto','importe','saldo','descripcion','movimiento','cargo','abono','debe','haber','cantidad','detalle'];
function detectHeader(rows){
  let best = 0, score = 0;
  rows.slice(0, 40).forEach((r, i) => {
    const sc = r.filter(c => HDR_WORDS.some(k => nrm(c).includes(k))).length;
    if (sc > score){ score = sc; best = i; }
  });
  return best;
}
function guessMap(header){
  const h = header.map(nrm);
  const find = (re, not = -1) => h.findIndex((x, i) => i !== not && re.test(x));
  const m = {date:-1, concept:-1, concept2:-1, amount:-1, debit:-1, credit:-1, balance:-1, mode:'single', invert:false};
  m.date = h.findIndex(x => x.includes('fecha') && !x.includes('valor'));
  if (m.date < 0) m.date = find(/fecha/);
  m.concept = find(/concepto|descripcion|detalle|movimiento/);
  m.concept2 = find(/observ|mas datos|informacion adicional|beneficiario|ordenante|referencia/, m.concept);
  m.amount = find(/importe|cantidad/);
  m.debit = find(/cargo|debe|reintegro/);
  m.credit = find(/abono|haber|ingreso/);
  m.balance = find(/saldo/);
  if (m.amount < 0 && m.debit >= 0 && m.credit >= 0) m.mode = 'split';
  return m;
}
// La plantilla se guarda por nombre de columna para que sirva aunque cambie el orden
function mapToNames(map, header){
  const o = {mode:map.mode, invert:map.invert};
  ['date','concept','concept2','amount','debit','credit','balance'].forEach(k => o[k] = map[k] >= 0 ? nrm(header[map[k]]) : '');
  return o;
}
function namesToMap(saved, header){
  const h = header.map(nrm), m = {mode:saved.mode, invert:!!saved.invert};
  let ok = true;
  ['date','concept','concept2','amount','debit','credit','balance'].forEach(k => {
    m[k] = saved[k] ? h.indexOf(saved[k]) : -1;
    if (saved[k] && m[k] < 0) ok = false;
  });
  return ok ? m : null;
}

function buildRows(rows, hdr, map){
  const out = [];
  for (let i = hdr + 1; i < rows.length; i++){
    const r = rows[i];
    const date = map.date >= 0 ? parseDateCell(r[map.date]) : null;
    if (!date) continue;
    let amt;
    if (map.mode === 'split'){
      const d = parseSigned(r[map.debit]) || 0, c = parseSigned(r[map.credit]) || 0;
      amt = Math.abs(c) - Math.abs(d);
    } else amt = map.amount >= 0 ? parseSigned(r[map.amount]) : null;
    if (amt === null || Math.abs(amt) < 0.005) continue;
    if (map.invert) amt = -amt;
    amt = Math.round(amt * 100) / 100;
    const concept = [r[map.concept], map.concept2 >= 0 ? r[map.concept2] : '']
      .map(x => String(x ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' · ');
    const balance = map.balance >= 0 ? parseSigned(r[map.balance]) : null;
    out.push({line:i, date, amount:amt, concept, balance});
  }
  return out;
}

/* ---------- Sugerencias ---------- */
const DEFAULT_RULES = [
  [/mercadona|lidl|\bdia\b|super ?amara|\bbm\b|eroski|carrefour|alcampo|caprabo|hipercor/, 'Comida'],
  [/iberdrola|naturgas|endesa|repsol (luz|gas)|totalenergies|aguas?\b|consorcio de aguas/, 'Suministros (luz, gas, agua)'],
  [/movistar|vodafone|orange|euskaltel|jazztel|digi\b|masmovil|yoigo|pepephone|lowi|o2\b/, 'Comunicaciones'],
  [/seguro|mapfre|\baxa\b|allianz|mutua|lagun aro|generali|zurich|ocaso|santalucia/, 'Seguros'],
  [/nomina/, 'Nómina'],
  [/farmacia|clinica|dental|optica/, 'Salud'],
  [/gasolin|repsol|cepsa|galp|petronor|\bbp\b|shell|peaje|parking|aparcamiento|renfe|euskotren|bizkaibus|lurraldebus|dbus/, 'Transporte'],
  [/ayuntamiento|hacienda|diputacion|\bibi\b|tasa|impuesto|ivtm|tributos/, 'Impuestos y tasas'],
  [/zara|primark|decathlon|\bh&m\b|mango|lefties|bershka/, 'Ropa'],
  [/media ?markt|worten|fnac|leroy merlin|ikea|bauhaus/, 'Electrodomésticos']
];
function buildLearner(){
  const full = {}, short = {};
  [...S.movements].sort((a, b) => a.date.localeCompare(b.date)).forEach(m => {
    if (m.kind === 'traspaso' || (!m.categoryId && !m.entityId) || !m.concept) return;
    const v = {cat:m.categoryId, ent:m.entityId};
    full[conceptKey(m.concept)] = v;
    const sk = shortKey(m.concept); if (sk) short[sk] = v;
  });
  const provs = S.entities.filter(e => e.type !== 'banco').map(e => ({id:e.id, k:nrm(e.name)})).filter(e => e.k.length >= 3);
  return (concept, kind) => {
    const k = conceptKey(concept), n = nrm(concept);
    let v = full[k] || short[shortKey(concept)];
    let cat = v?.cat || '', ent = v?.ent || '';
    if (cat && category(cat)?.kind !== kind) cat = '';
    if (!ent){ const p = provs.find(e => n.includes(e.k)); if (p) ent = p.id; }
    if (!cat){
      for (const [re, name] of DEFAULT_RULES){
        if (re.test(n)){ const c = S.categories.find(c => c.name === name && c.kind === kind); if (c){ cat = c.id; break; } }
      }
    }
    return {cat, ent};
  };
}
const signedOf = m => m.kind === 'gasto' ? -m.amount : m.kind === 'ingreso' ? m.amount : null;

/* ---------- Flujo de importación ---------- */
let IMP = null;

function importStart(accId){
  const usable = S.accounts.filter(a => a.active && !DEBT.includes(a.type));
  if (!usable.length) return toast('Primero crea la cuenta en la pestaña Cuentas');
  openSheet(`<h2>Importar extracto</h2>
    <p class="help">Descarga el extracto desde la banca online en <b>Excel o CSV</b> y elígelo aquí. Puedes importar el mismo extracto varias veces: los movimientos repetidos se descartan solos.</p>
    <label>Cuenta de destino<select id="iAcc">${accountOpts(accId || '', '— Elige la cuenta —')}</select></label>
    <label>Archivo (.xlsx, .xls o .csv)<input id="iFile" type="file" accept=".xlsx,.xls,.csv,.txt,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"></label>
    <p id="iErr" class="err"></p>
    <div class="actions"><button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="iGo">Continuar</button></div>`);
  $('#iGo').onclick = async () => {
    const acc = $('#iAcc').value, f = $('#iFile').files[0];
    if (!acc) return toast('Elige la cuenta');
    if (!f) return toast('Elige el archivo');
    $('#iGo').disabled = true; $('#iGo').textContent = 'Leyendo…';
    try {
      const rows = await readRows(f);
      if (!rows.length) throw new Error('El archivo está vacío');
      const hdr = detectHeader(rows);
      const a = account(acc);
      const map = (a.importMap && namesToMap(a.importMap, rows[hdr])) || guessMap(rows[hdr]);
      IMP = {accId:acc, fileName:f.name, rows, hdr, map, remembered:!!(a.importMap && namesToMap(a.importMap, rows[hdr]))};
      mappingSheet();
    } catch (e){
      $('#iErr').textContent = e.message; $('#iGo').disabled = false; $('#iGo').textContent = 'Continuar';
    }
  };
}

function colOpts(sel, optional){
  const header = IMP.rows[IMP.hdr] || [];
  return (optional ? `<option value="-1">— Ninguna —</option>` : `<option value="-1">— Elige —</option>`) +
    header.map((h, i) => `<option value="${i}" ${i === sel ? 'selected' : ''}>${esc(String(h || `Columna ${i + 1}`)).slice(0, 40)}</option>`).join('');
}
function mappingSheet(){
  const m = IMP.map;
  const hdrOpts = IMP.rows.slice(0, 40).map((r, i) => `<option value="${i}" ${i === IMP.hdr ? 'selected' : ''}>Fila ${i + 1}: ${esc(r.filter(c => c !== '').join(' | ')).slice(0, 60)}</option>`).join('');
  openSheet(`<h2>Columnas del extracto</h2>
    <p class="help">${IMP.remembered ? '✅ Se ha aplicado la configuración guardada para esta cuenta.' : 'He detectado las columnas automáticamente. Revisa que sean correctas: se guardarán para la próxima vez.'}</p>
    <label>Fila de cabecera<select id="mHdr">${hdrOpts}</select></label>
    <label>Fecha<select id="mDate">${colOpts(m.date)}</select></label>
    <label>Concepto<select id="mConcept">${colOpts(m.concept)}</select></label>
    <label>Concepto adicional (opcional)<select id="mConcept2">${colOpts(m.concept2, true)}</select></label>
    <label>Formato del importe<select id="mMode"><option value="single" ${m.mode === 'single' ? 'selected' : ''}>Una columna con signo (gastos en negativo)</option>
      <option value="split" ${m.mode === 'split' ? 'selected' : ''}>Dos columnas: cargo y abono</option></select></label>
    <label class="m-single">Importe<select id="mAmount">${colOpts(m.amount)}</select></label>
    <label class="m-split">Cargos (gastos)<select id="mDebit">${colOpts(m.debit)}</select></label>
    <label class="m-split">Abonos (ingresos)<select id="mCredit">${colOpts(m.credit)}</select></label>
    <label class="check m-single"><input type="checkbox" id="mInvert" ${m.invert ? 'checked' : ''}> Invertir signo (si los gastos vienen en positivo)</label>
    <label>Saldo (opcional, sirve para cuadrar la cuenta)<select id="mBalance">${colOpts(m.balance, true)}</select></label>
    <h3 class="sec">Vista previa</h3><div id="mPrev"></div>
    <div class="actions"><button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="mGo">Continuar</button></div>`);
  const read = () => {
    const g = id => +$(id).value;
    IMP.map = {date:g('#mDate'), concept:g('#mConcept'), concept2:g('#mConcept2'), amount:g('#mAmount'), debit:g('#mDebit'),
      credit:g('#mCredit'), balance:g('#mBalance'), mode:$('#mMode').value, invert:$('#mInvert').checked};
  };
  const preview = () => {
    read();
    document.querySelectorAll('.m-single').forEach(x => x.classList.toggle('hidden', IMP.map.mode !== 'single'));
    document.querySelectorAll('.m-split').forEach(x => x.classList.toggle('hidden', IMP.map.mode !== 'split'));
    const p = buildRows(IMP.rows, IMP.hdr, IMP.map);
    $('#mPrev').innerHTML = p.length
      ? `<p class="muted" style="font-size:13px;margin:0 4px 6px">${p.length} movimientos detectados</p><div class="list">` + p.slice(0, 5).map(r =>
        `<div class="item"><div class="item-main"><div class="item-title">${esc(r.concept || '(sin concepto)')}</div><div class="item-sub">${fmtDate(r.date)}${r.balance != null ? ' · saldo ' + money(r.balance) : ''}</div></div>
         <div class="item-end ${r.amount < 0 ? 'neg' : 'pos'}">${r.amount < 0 ? '−' : '+'}${money(Math.abs(r.amount))}</div></div>`).join('') + `</div>`
      : `<p class="err">No se detecta ningún movimiento. Revisa la fila de cabecera y las columnas de fecha e importe.</p>`;
  };
  $('#mHdr').onchange = () => {
    IMP.hdr = +$('#mHdr').value; IMP.map = guessMap(IMP.rows[IMP.hdr]); IMP.remembered = false; mappingSheet();
  };
  ['#mDate','#mConcept','#mConcept2','#mMode','#mAmount','#mDebit','#mCredit','#mBalance','#mInvert'].forEach(id => $(id).onchange = preview);
  preview();
  $('#mGo').onclick = () => {
    read();
    const p = buildRows(IMP.rows, IMP.hdr, IMP.map);
    if (!p.length) return toast('No hay movimientos que importar');
    const a = account(IMP.accId);
    a.importMap = mapToNames(IMP.map, IMP.rows[IMP.hdr]);
    save();
    reviewSheet(p);
  };
}

function analyse(parsed){
  const acc = IMP.accId, a = account(acc);
  const learn = buildLearner();
  // Claves de los movimientos ya importados en esta cuenta (con contador para repetidos del mismo día)
  const existing = {};
  S.movements.forEach(m => { if (m.importKey && m.accountId === acc) existing[m.importKey] = true; });
  const seen = {};
  const manual = S.movements.filter(m => !m.importKey && (m.accountId === acc || m.toAccountId === acc));
  const usedManual = new Set(), usedOcc = new Set();
  const items = [];
  let dup = 0;
  for (const r of parsed){
    const base = `${r.date}|${r.amount.toFixed(2)}|${conceptKey(r.concept)}`;
    seen[base] = (seen[base] || 0) + 1;
    const key = base + '#' + seen[base];
    if (existing[key]){ dup++; continue; }
    const kind = r.amount < 0 ? 'gasto' : 'ingreso';
    const it = {...r, key, kind, amountAbs:Math.abs(r.amount), include:true, possibleDup:null, rec:null};
    // ¿Ya lo apuntaste a mano? (mismo importe y fecha cercana)
    const md = manual.find(m => !usedManual.has(m.id) && signedOf(m) === r.amount && Math.abs(daysBetween(m.date, r.date)) <= 3);
    if (md){ usedManual.add(md.id); it.possibleDup = md; it.include = false; }
    // ¿Corresponde a un fijo pendiente?
    if (!md){
      const n = nrm(r.concept);
      let best = null;
      for (const rec of S.recurring){
        if (!rec.active || rec.kind !== kind || (rec.accountId && rec.accountId !== acc)) continue;
        const tol = rec.variable ? 0.5 : 0.03;
        if (Math.abs(rec.amount - it.amountAbs) > Math.max(1, rec.amount * tol)) continue;
        for (const d of occurrences(rec, addDays(r.date, -7), addDays(r.date, 7))){
          const k = rec.id + '|' + d;
          if (usedOcc.has(k) || paidMovement(rec.id, d) || rec.skipped.includes(d)) continue;
          const words = nrm(rec.name).split(' ').concat(nrm(entity(rec.entityId)?.name || '').split(' ')).filter(w => w.length > 3);
          const score = (words.some(w => n.includes(w)) ? 10 : 0) - Math.abs(daysBetween(d, r.date)) - Math.abs(rec.amount - it.amountAbs) / Math.max(rec.amount, 1);
          if (!best || score > best.score) best = {rec, date:d, score, k};
        }
      }
      if (best){ usedOcc.add(best.k); it.rec = best; }
    }
    const g = learn(r.concept, kind);
    it.cat = it.rec ? (it.rec.rec.categoryId || g.cat) : g.cat;
    it.ent = it.rec ? (it.rec.rec.entityId || g.ent) : g.ent;
    items.push(it);
  }
  // Saldo final del extracto
  let last = null;
  const withBal = parsed.filter(r => r.balance != null);
  if (withBal.length){
    const maxDate = withBal.reduce((mx, r) => r.date > mx ? r.date : mx, '');
    const desc = parsed[0].date > parsed[parsed.length - 1].date;
    const sameDay = withBal.filter(r => r.date === maxDate);
    last = desc ? sameDay[0] : sameDay[sameDay.length - 1];
  }
  return {items, dup, last, canAdjust: !!last && last.date >= (a.openingDate || '')};
}

function reviewSheet(parsed){
  const res = analyse(parsed);
  IMP.res = res;
  const a = account(IMP.accId);
  const items = res.items.sort((x, y) => y.date.localeCompare(x.date) || x.line - y.line);
  const nRec = items.filter(i => i.rec).length, nDup = items.filter(i => i.possibleDup).length;
  let h = `<h2>Revisar importación</h2>
    <div class="card"><div class="row"><span>Cuenta</span><b>${esc(accName(a))}</b></div>
    <div class="row sub"><span>Movimientos nuevos</span><span>${items.length}</span></div>
    ${res.dup ? `<div class="row sub"><span>Ya importados antes (se omiten)</span><span>${res.dup}</span></div>` : ''}
    ${nRec ? `<div class="row sub"><span>Enlazados con fijos 🔁</span><span>${nRec}</span></div>` : ''}
    ${nDup ? `<div class="row sub"><span>Posibles duplicados ⚠️ (desmarcados)</span><span>${nDup}</span></div>` : ''}</div>`;
  if (res.last){
    h += res.canAdjust
      ? `<label class="check"><input type="checkbox" id="vAdj" checked><span>Ajustar el saldo de la cuenta a <b>${money(res.last.balance)}</b> (saldo del extracto el ${fmtDate(res.last.date)})</span></label>`
      : `<p class="help">El extracto es anterior al saldo que ya tienes fijado en la cuenta (${a.openingDate ? fmtDate(a.openingDate) : ''}): los movimientos se guardan como histórico y no cambian el saldo actual.</p>`;
  }
  if (!items.length){
    h += `<p class="empty">No hay movimientos nuevos en este extracto.</p>`;
    if (res.canAdjust) h += `<div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button><button class="btn primary" id="vGo">Solo ajustar saldo</button></div>`;
    else h += `<div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button></div>`;
    openSheet(h); if ($('#vGo')) $('#vGo').onclick = doImport; return;
  }
  h += `<p class="help">Revisa la categoría de cada movimiento. La app aprende de lo que elijas para las próximas importaciones.</p>
    <div class="row" style="padding:0 4px"><label class="check" style="margin:0"><input type="checkbox" id="vAll" checked> Seleccionar todos</label></div>
    <div class="list">` + items.map((it, i) => `
      <div class="item imp-item" style="display:block">
        <div style="display:flex;gap:10px;align-items:flex-start">
          <input type="checkbox" class="vInc" data-i="${i}" ${it.include ? 'checked' : ''} style="width:22px;height:22px;margin-top:2px;flex:none">
          <div class="item-main"><div class="item-title" style="white-space:normal">${esc(it.concept || '(sin concepto)')}</div>
            <div class="item-sub">${fmtDate(it.date)}${it.rec ? ` · 🔁 ${esc(it.rec.rec.name)} (${fmtDate(it.rec.date)})` : ''}${it.possibleDup ? ` · ⚠️ ya apuntado: “${esc(it.possibleDup.concept || '')}” ${fmtDate(it.possibleDup.date)}` : ''}</div></div>
          <div class="item-end ${it.kind === 'gasto' ? 'neg' : 'pos'}">${it.kind === 'gasto' ? '−' : '+'}${money(it.amountAbs)}</div>
        </div>
        <select class="vCat imp-cat" data-i="${i}" data-kind="${it.kind}">${catOpts(it.kind, it.cat)}</select>
      </div>`).join('') + `</div>
    <div class="actions"><button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="vGo">Importar</button></div>`;
  openSheet(h);
  const updBtn = () => { const n = document.querySelectorAll('.vInc:checked').length; $('#vGo').textContent = `Importar ${n}`; };
  document.querySelectorAll('.vInc').forEach(c => c.onchange = () => { items[+c.dataset.i].include = c.checked; updBtn(); });
  document.querySelectorAll('.vCat').forEach(s => s.onchange = () => {
    if (s.value === '__newcat') return;
    const it = items[+s.dataset.i]; it.cat = s.value;
    // Aplica la misma categoría a los movimientos con el mismo concepto que aún no tengan
    const k = conceptKey(it.concept);
    items.forEach((o, j) => { if (j !== +s.dataset.i && !o.cat && o.kind === it.kind && conceptKey(o.concept) === k){ o.cat = s.value; const sel = document.querySelector(`.vCat[data-i="${j}"]`); if (sel) sel.value = s.value; } });
  });
  $('#vAll').onchange = () => { const v = $('#vAll').checked; document.querySelectorAll('.vInc').forEach(c => { c.checked = v; items[+c.dataset.i].include = v; }); updBtn(); };
  updBtn();
  $('#vGo').onclick = doImport;
}

async function doImport(){
  const res = IMP.res, a = account(IMP.accId);
  const chosen = res.items.filter(i => i.include);
  for (const it of chosen){
    const m = {id:uid(), kind:it.kind, amount:it.amountAbs, date:it.date, concept:it.concept, categoryId:it.cat || '',
      entityId:it.ent || '', accountId:a.id, toAccountId:'', note:'', importKey:it.key};
    if (it.rec){ m.recurringId = it.rec.rec.id; m.dueDate = it.rec.date; }
    S.movements.push(m);
  }
  // Posibles duplicados que dejaste sin marcar: se vinculan al apunte manual para no volver a proponerlos
  res.items.filter(i => !i.include && i.possibleDup).forEach(i => { i.possibleDup.importKey = i.key; });
  let msg = `${chosen.length} movimientos importados`;
  if (res.canAdjust && $('#vAdj') && $('#vAdj').checked){
    a.openingBalance = res.last.balance; a.openingDate = res.last.date; a.openingIds = idsOn(a, res.last.date);
    msg += ' · saldo cuadrado';
  }
  IMP = null;
  await commit(msg);
}

ACTIONS.importStart = d => importStart(d.id);

/* =========================================================
   Detección automática de gastos e ingresos fijos
   Busca en el historial movimientos que se repiten con
   concepto parecido, importe similar y periodicidad regular.
   ========================================================= */
const FREQ_STEPS = [1, 2, 3, 4, 6, 12];
const median = arr => { const s = [...arr].sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
const monthsBetween = (a, b) => daysBetween(a, b) / 30.44;
const STOP = new Set(['recibo','recibos','domiciliado','domiciliada','domiciliacion','sepa','adeudo','cargo','pago','compra','compras','tarj','tarjeta','transferencia','transf','trf','favor','orden','emitida','recibida','con','por','para','del','las','los','sau','slu','s.a','cuota','mensual','ref','referencia','num','cliente','clientes','core','b2b']);
const recKey = s => conceptKey(s).split(' ').filter(w => w.length > 2 && !STOP.has(w)).slice(0, 3).join(' ') || shortKey(s);
const titleCase = s => s.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

function detectRecurring(){
  const t = today(), from = addMonths(t, -24);
  const groups = {};
  for (const m of S.movements){
    if (m.kind === 'traspaso' || m.recurringId || m.date < from || !m.concept) continue;
    const k = recKey(m.concept); if (!k) continue;
    const g = `${m.accountId || '-'}|${m.kind}|${k}`;
    (groups[g] = groups[g] || []).push(m);
  }
  const out = [];
  for (const [gk, list] of Object.entries(groups)){
    if (list.length < 2) continue;
    list.sort((a, b) => a.date.localeCompare(b.date));
    // Una sola entrada por mes como máximo: si hay varias en el mismo mes no es un fijo (p. ej. compras)
    const perMonth = {};
    list.forEach(m => perMonth[m.date.slice(0, 7)] = (perMonth[m.date.slice(0, 7)] || 0) + 1);
    const months = Object.values(perMonth);
    if (months.filter(n => n > 1).length > Math.max(0, Math.floor(months.length * 0.15))) continue;
    const gaps = [];
    for (let i = 1; i < list.length; i++) gaps.push(monthsBetween(list[i - 1].date, list[i].date));
    const mg = median(gaps);
    const freq = FREQ_STEPS.find(f => Math.abs(mg - f) <= Math.max(0.25, f * 0.15));
    if (!freq) continue;
    const regular = gaps.filter(g => Math.abs(g - freq) <= Math.max(0.3, freq * 0.2)).length / gaps.length;
    if (regular < 0.7) continue;
    if (list.length < 3 && freq < 3) continue;        // mensual/bimestral: al menos 3 cargos
    const amounts = list.map(m => m.amount);
    const med = median(amounts), lastAmt = amounts[amounts.length - 1];
    const spread = (Math.max(...amounts) - Math.min(...amounts)) / med;
    // Variable si más del 20 % de los cargos se alejan más de un 5 % del importe habitual (una paga extra no cuenta)
    const variable = amounts.filter(x => Math.abs(x - med) > med * 0.05).length > amounts.length * 0.2;
    if (spread > 1.5) continue;                       // importes demasiado dispares
    const last = list[list.length - 1];
    const next = addMonths(last.date, freq);
    const stale = next < addDays(t, -20);             // debería haber llegado y no está: quizá ya no existe
    const [acc, kind] = gk.split('|');
    const mode = key => { const c = {}; list.forEach(m => { if (m[key]) c[m[key]] = (c[m[key]] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || ''; };
    const entityId = mode('entityId'), categoryId = mode('categoryId');
    const name = entity(entityId)?.name || titleCase(recKey(last.concept));
    // ¿Ya existe un fijo equivalente?
    const amount = variable ? Math.round(median(amounts.slice(-3)) * 100) / 100 : lastAmt;
    const exists = S.recurring.find(r => r.kind === kind && (!r.accountId || r.accountId === (acc === '-' ? '' : acc)) &&
      Math.abs(r.amount - amount) <= Math.max(2, amount * (r.variable || variable ? 0.5 : 0.05)) &&
      (r.freq === freq) && ((entityId && r.entityId === entityId) || nrm(last.concept).includes(nrm(r.name).split(' ')[0]) || nrm(r.name).includes(recKey(last.concept).split(' ')[0])));
    out.push({id:gk, kind, accountId:acc === '-' ? '' : acc, name, amount, variable, freq, next, stale, exists,
      entityId, categoryId, movs:list, count:list.length, lastDate:last.date, include:!stale && !exists});
  }
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'gasto' ? -1 : 1) || b.count - a.count);
}

function detectSheet(){
  const found = detectRecurring();
  if (!found.length){
    openSheet(`<h2>Detectar fijos</h2><p class="empty">No he encontrado cargos o ingresos que se repitan con regularidad.<br><br>Necesito al menos 3 meses de movimientos importados (o 2 cargos para pagos trimestrales o más espaciados).</p>
      <div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button></div>`);
    return;
  }
  const row = (p, i) => {
    const note = p.exists ? `<span class="muted">Ya tienes un fijo parecido: “${esc(p.exists.name)}”</span>`
      : p.stale ? `<span class="neg">No aparece desde ${fmtDate(p.lastDate)}: puede que ya no exista</span>` : '';
    return `<div class="item" style="display:block">
      <div style="display:flex;gap:10px;align-items:flex-start">
        <input type="checkbox" class="dInc" data-i="${i}" ${p.include ? 'checked' : ''} style="width:22px;height:22px;margin-top:10px;flex:none">
        <div class="item-main">
          <input class="dName imp-cat" data-i="${i}" value="${esc(p.name)}" style="margin-top:0;font-weight:600;border:1px solid var(--line)" aria-label="Nombre (editable)">
          <div class="item-sub">${freqLabel(p.freq)} · ${p.count} cargos · último ${fmtDate(p.lastDate)}${p.accountId ? ' · ' + esc(accName(account(p.accountId))) : ''}</div>
          <div class="item-sub">Próximo: <b>${fmtDate(p.next)}</b>${p.variable ? ' · importe variable' : ''}${category(p.categoryId) ? ' · ' + esc(category(p.categoryId).name) : ''}</div>
          ${note ? `<div class="item-sub">${note}</div>` : ''}
        </div>
        <div class="item-end ${p.kind === 'gasto' ? 'neg' : 'pos'}">${p.variable ? '≈ ' : ''}${money(p.amount)}</div>
      </div></div>`;
  };
  const g = found.map((p, i) => [p, i]).filter(([p]) => p.kind === 'gasto'), n = found.map((p, i) => [p, i]).filter(([p]) => p.kind === 'ingreso');
  openSheet(`<h2>Fijos detectados</h2>
    <p class="help">He encontrado estos movimientos que se repiten. Marca los que quieras dar de alta y corrige el nombre si hace falta. Después podrás editar cualquier detalle en la pestaña Fijos.</p>
    ${g.length ? `<h3 class="sec">Gastos (${g.length})</h3><div class="list">${g.map(([p, i]) => row(p, i)).join('')}</div>` : ''}
    ${n.length ? `<h3 class="sec">Ingresos (${n.length})</h3><div class="list">${n.map(([p, i]) => row(p, i)).join('')}</div>` : ''}
    <div class="actions"><button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="dGo">Dar de alta</button></div>`);
  const upd = () => { $('#dGo').textContent = `Dar de alta ${document.querySelectorAll('.dInc:checked').length}`; };
  document.querySelectorAll('.dInc').forEach(c => c.onchange = upd);
  upd();
  $('#dGo').onclick = async () => {
    let n = 0;
    document.querySelectorAll('.dInc').forEach(c => {
      if (!c.checked) return;
      const p = found[+c.dataset.i];
      const name = document.querySelector(`.dName[data-i="${c.dataset.i}"]`).value.trim() || p.name;
      const r = {id:uid(), kind:p.kind, name, amount:p.amount, variable:p.variable, freq:p.freq, start:p.next, end:'',
        categoryId:p.categoryId, entityId:p.entityId, accountId:p.accountId, toAccountId:'', active:true, skipped:[]};
      S.recurring.push(r);
      // Los cargos anteriores quedan vinculados al fijo como historial
      p.movs.forEach(m => { m.recurringId = r.id; m.dueDate = m.date; });
      n++;
    });
    if (!n) return toast('No has marcado ninguno');
    await commit(`${n} fijos dados de alta`);
  };
}
ACTIONS.detectFixed = detectSheet;
