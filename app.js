'use strict';
/* =========================================================
   Mis Cuentas — Fase 1
   App personal de ingresos y gastos. Todos los datos se
   guardan SOLO en este dispositivo (IndexedDB).
   ========================================================= */
const APP_VERSION = '1.12.0';
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const DEVICE = IS_IOS ? 'iPhone' : 'móvil';

/* ---------- Utilidades ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
let fmtMoney;
try { fmtMoney = new Intl.NumberFormat('es-ES', {style:'currency', currency:'EUR', useGrouping:'always'}); fmtMoney.format(1); }
catch { fmtMoney = new Intl.NumberFormat('es-ES', {style:'currency', currency:'EUR'}); }
const money = n => fmtMoney.format(n || 0);
const numES = n => String(Math.round(n * 100) / 100).replace('.', ',');
const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
const FREQS = [[1,'Mensual'],[2,'Bimestral'],[3,'Trimestral'],[4,'Cuatrimestral'],[6,'Semestral'],[12,'Anual']];
const ENT_TYPES = {banco:'Bancos', proveedor:'Proveedores', persona:'Personas (préstamos)', otro:'Otros'};
const ENT_TYPE_1 = {banco:'Banco', proveedor:'Proveedor', persona:'Persona', otro:'Otro'};
const ACC_TYPES = {corriente:'Cuenta corriente', ahorro:'Ahorro / depósito', tarjeta:'Tarjeta de crédito', fondo:'Fondo de inversión',
  pension:'Plan de pensiones', hipoteca:'Hipoteca', prestamo:'Préstamo'};
const INVEST = ['fondo', 'pension'], DEBT = ['hipoteca', 'prestamo'];
const KIND_LABEL = {gasto:'Gasto', ingreso:'Ingreso', traspaso:'Traspaso'};
const freqLabel = f => (FREQS.find(a => a[0] === f) || [0, `Cada ${f} meses`])[1];

function parseAmount(v){
  let s = String(v ?? '').trim().replace(/\s|€/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(s);
  return isNaN(n) ? null : Math.round(n * 100) / 100;
}

/* ---------- Fechas (cadenas AAAA-MM-DD en hora local) ---------- */
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => ymd(new Date());
function addMonths(s, n){
  const [y, m, d] = s.split('-').map(Number);
  const total = (m - 1) + n;
  const ny = y + Math.floor(total / 12), nm = ((total % 12) + 12) % 12;
  const last = new Date(ny, nm + 1, 0).getDate();
  return `${ny}-${pad(nm + 1)}-${pad(Math.min(d, last))}`;
}
function addDays(s, n){ const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); }
function daysBetween(a, b){ return Math.round((parseYmd(b) - parseYmd(a)) / 86400000); }
const dtf = new Intl.DateTimeFormat('es-ES', {weekday:'short', day:'numeric', month:'short'});
const dtfLong = new Intl.DateTimeFormat('es-ES', {weekday:'long', day:'numeric', month:'long'});
const fmtDate = s => dtf.format(parseYmd(s));
const fmtDateLong = s => dtfLong.format(parseYmd(s));
const monthLabel = ym => { const [y, m] = ym.split('-').map(Number); return `${MESES[m - 1]} ${y}`; };
function shiftMonth(ym, n){ return addMonths(ym + '-01', n).slice(0, 7); }

/* ---------- Base64 / cifrado ---------- */
const enc = s => new TextEncoder().encode(s);
function toB64(buf){
  const bytes = new Uint8Array(buf); let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function fromB64(b64){ const bin = atob(b64); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
async function pbkdf2Bits(pass, salt, iterations){
  const base = await crypto.subtle.importKey('raw', enc(pass), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({name:'PBKDF2', salt, iterations, hash:'SHA-256'}, base, 256);
}
async function aesKey(pass, salt, iterations){
  const bits = await pbkdf2Bits(pass, salt, iterations);
  return crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function encryptText(text, pass){
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const iterations = 250000;
  const key = await aesKey(pass, salt, iterations);
  const data = await crypto.subtle.encrypt({name:'AES-GCM', iv}, key, enc(text));
  return {app:'MisCuentas', format:1, created:new Date().toISOString(), kdf:'PBKDF2-SHA256', iterations,
          salt:toB64(salt), iv:toB64(iv), data:toB64(data)};
}
async function decryptPayload(p, pass){
  const key = await aesKey(pass, fromB64(p.salt), p.iterations);
  const plain = await crypto.subtle.decrypt({name:'AES-GCM', iv:fromB64(p.iv)}, key, fromB64(p.data));
  return new TextDecoder().decode(plain);
}
async function hashPin(pin, saltB64){
  const salt = saltB64 ? fromB64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const bits = await pbkdf2Bits(pin, salt, 150000);
  return {hash:toB64(bits), salt:toB64(salt)};
}

/* ---------- Almacenamiento local (IndexedDB) ---------- */
let dbPromise = null;
function db(){
  if (!dbPromise) dbPromise = new Promise((res, rej) => {
    const r = indexedDB.open('miscuentas', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbPromise;
}
async function kvGet(key){
  const d = await db();
  return new Promise((res, rej) => { const q = d.transaction('kv').objectStore('kv').get(key); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
}
async function kvSet(key, val){
  const d = await db();
  return new Promise((res, rej) => { const tx = d.transaction('kv', 'readwrite'); tx.objectStore('kv').put(val, key); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
}

/* ---------- Estado ---------- */
let S = null;
function defaultState(){
  const ent = (name, type) => ({id:uid(), name, type, note:''});
  const cat = (name, kind) => ({id:uid(), name, kind});
  return {
    schema:2,
    settings:{prorrateo:true, pinHash:null, pinSalt:null, lastBackup:null, aiKey:'', aiModel:'', keepTicketPhotos:true},
    entities:[ent('Kutxabank','banco'), ent('Santander','banco'), ent('CaixaBank','banco'), ent('Caja Laboral','banco'),
              ent('Iberdrola','proveedor'), ent('Naturgas','proveedor'), ent('Movistar','proveedor')],
    categories:[
      ...['Vivienda','Suministros (luz, gas, agua)','Comunicaciones','Seguros','Comida','Droguería','Ropa','Electrodomésticos',
          'Transporte','Salud','Ocio','Impuestos y tasas','Préstamos','Otros gastos'].map(n => cat(n, 'gasto')),
      ...['Nómina','Devolución de préstamos','Otros ingresos'].map(n => cat(n, 'ingreso'))
    ],
    accounts:[],
    recurring:[],
    movements:[]
  };
}
function migrate(st){
  st.settings = Object.assign({prorrateo:true, pinHash:null, pinSalt:null, lastBackup:null, aiKey:'', aiModel:'', keepTicketPhotos:true}, st.settings || {});
  ['entities','categories','accounts','recurring','movements'].forEach(k => { if (!Array.isArray(st[k])) st[k] = []; });
  if ((st.schema || 1) < 2){
    // v1.0 guardaba el banco directamente: se crea una "Cuenta corriente" por cada banco usado
    const map = {};
    const used = new Set([...st.movements.map(m => m.accountId), ...st.recurring.map(r => r.accountId)].filter(Boolean));
    for (const bid of used){
      if (!st.entities.find(e => e.id === bid)) continue;
      const a = {id:uid(), bankId:bid, name:'Cuenta corriente', type:'corriente', last4:'', openingBalance:0, openingDate:'', active:true};
      st.accounts.push(a); map[bid] = a.id;
    }
    st.movements.forEach(m => { if (m.accountId) m.accountId = map[m.accountId] || ''; });
    st.recurring.forEach(r => { if (r.accountId) r.accountId = map[r.accountId] || ''; });
    st.schema = 2;
  }
  st.recurring.forEach(r => { if (!Array.isArray(r.skipped)) r.skipped = []; });
  return st;
}
async function save(){ await kvSet('state', S); }
const entity = id => S.entities.find(e => e.id === id);
const category = id => S.categories.find(c => c.id === id);
const byOrder = (a, b) => ((a.order ?? 1e9) - (b.order ?? 1e9)) || byName(a, b);
const banks = () => S.entities.filter(e => e.type === 'banco').sort(byOrder);
const bankAccounts = bid => S.accounts.filter(a => a.bankId === bid).sort(byOrder);
function moveInList(list, id, dir){
  list.forEach((x, i) => x.order = i);
  const i = list.findIndex(x => x.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return false;
  list[i].order = j; list[j].order = i; return true;
}
const account = id => S.accounts.find(a => a.id === id);
function accName(a, withBank = true){
  if (!a) return '';
  const b = entity(a.bankId);
  return (withBank && b ? b.name + ' · ' : '') + a.name + (a.last4 ? ' ••' + a.last4 : '');
}
const operable = a => !DEBT.includes(a.type);
function accountOpts(sel, empty){
  let h = empty !== undefined ? `<option value="">${esc(empty)}</option>` : '';
  for (const b of banks()){
    const list = bankAccounts(b.id).filter(a => operable(a) && (a.active || a.id === sel));
    if (list.length) h += `<optgroup label="${esc(b.name)}">` + list.map(a => `<option value="${a.id}" ${a.id === sel ? 'selected' : ''}>${esc(accName(a, false))}</option>`).join('') + `</optgroup>`;
  }
  return h;
}
// Movimientos de la cuenta desde una fecha. Los de ese mismo día que ya existían cuando se fijó
// el saldo (ids) se consideran incluidos en él; los que se registren después sí suman.
const touches = (m, a) => m.accountId === a.id || m.toAccountId === a.id;
const idsOn = (a, date) => S.movements.filter(m => m.date === date && touches(m, a)).map(m => m.id);
// Tarjetas que cargan cada compra en la cuenta corriente (al momento o al día siguiente)
const isImmediateCard = a => !!(a && a.type === 'tarjeta' && a.payFrom && (a.chargeMode === 'inmediato' || a.chargeMode === 'siguiente'));
const cardOf = id => { const a = account(id); return isImmediateCard(a) ? a : null; };
// Cuenta y fecha en que el movimiento afecta realmente al saldo
function effective(accId, date){
  const c = cardOf(accId);
  if (!c) return [accId, date];
  return [c.payFrom, c.chargeMode === 'siguiente' ? addDays(date, 1) : date];
}
function flowsFrom(a, date, ids){
  let s = 0;
  for (const m of S.movements){
    const [acc, d] = effective(m.accountId, m.date);
    const [to, dt] = m.kind === 'traspaso' ? effective(m.toAccountId, m.date) : ['', ''];
    if (acc !== a.id && to !== a.id) continue;
    const md = acc === a.id ? d : dt;
    if (date){ if (md < date) continue; if (md === date && ids && ids.includes(m.id)) continue; }
    if (m.kind === 'traspaso'){ if (acc === a.id) s -= m.amount; if (to === a.id) s += m.amount; }
    else if (acc === a.id) s += m.kind === 'ingreso' ? m.amount : -m.amount;
  }
  return Math.round(s * 100) / 100;
}
const nrmA = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
// Movimientos de una tarjeta en un mes: los apuntados en la tarjeta y, en tarjetas de débito,
// los de la cuenta de cargo cuyo concepto contiene el texto de las compras con tarjeta
function cardMonthMovs(c, ym){
  const key = isImmediateCard(c) && c.cardText ? nrmA(c.cardText) : '';
  return S.movements.filter(m => m.date.startsWith(ym) && m.kind !== 'traspaso' &&
    (m.accountId === c.id || (key && m.accountId === c.payFrom && nrmA(m.concept).includes(key))));
}
const cardSpent = (c, ym) => Math.round(cardMonthMovs(c, ym).reduce((s, m) => s + (isGastoCalc(m) ? m.amount : isIngresoCalc(m) ? -m.amount : 0), 0) * 100) / 100;
function nextCardCharge(c){
  const t = today();
  const dayIn = ym => { const [y, mo] = ym.split('-').map(Number); const last = new Date(y, mo, 0).getDate();
    return `${ym}-${pad(c.chargeDay === 'fin' || !c.chargeDay ? last : Math.min(+c.chargeDay, last))}`; };
  let d = dayIn(t.slice(0, 7));
  if (d < t) d = dayIn(shiftMonth(t.slice(0, 7), 1));
  return d;
}
const accountFlows = a => flowsFrom(a, a.openingDate, a.openingIds);
// Saldo que cuenta para el patrimonio (negativo = deuda)
function accountBalance(a){
  if (DEBT.includes(a.type)) return -(a.debt || 0);
  if (isImmediateCard(a)) return 0;   // sus compras ya restan en la cuenta de cargo
  if (INVEST.includes(a.type) && a.value != null && a.valueDate) return Math.round((a.value + flowsFrom(a, a.valueDate, a.valueIds)) * 100) / 100;
  return Math.round(((a.openingBalance || 0) + accountFlows(a)) * 100) / 100;
}
const contributed = a => (a.openingBalance || 0) + accountFlows(a);
const others = () => S.entities.filter(e => e.type !== 'banco').sort(byName);
const cats = k => S.categories.filter(c => c.kind === k).sort(byName);
function byName(a, b){ return a.name.localeCompare(b.name, 'es'); }

/* ---------- Lógica de gastos/ingresos fijos ---------- */
function occurrences(r, from, to){
  const out = [];
  if (!r.active || !r.start) return out;
  let i = 0;
  if (r.start < from){
    const [fy, fm] = from.split('-').map(Number), [sy, sm] = r.start.split('-').map(Number);
    i = Math.max(0, Math.floor(((fy - sy) * 12 + (fm - sm)) / r.freq) - 1);
  }
  for (; i < 5000; i++){
    const d = addMonths(r.start, i * r.freq);
    if (d > to || (r.end && d > r.end)) break;
    if (d >= from) out.push(d);
  }
  return out;
}
function nextOccurrence(r){ const t = today(); return occurrences(r, t, addMonths(t, r.freq + 1))[0]; }
const paidMovement = (rid, due) => S.movements.find(m => m.recurringId === rid && m.dueDate === due);
function agenda(from, to){
  const list = [];
  for (const r of S.recurring) for (const d of occurrences(r, from, to))
    list.push({r, date:d, paid:paidMovement(r.id, d), skipped:r.skipped.includes(d)});
  return list.sort((a, b) => a.date.localeCompare(b.date) || a.r.name.localeCompare(b.r.name, 'es'));
}
const overdue = () => { const t = today(); return agenda(addDays(t, -60), addDays(t, -1)).filter(o => !o.paid && !o.skipped); };
const proratedMonthly = kind => S.recurring.filter(r => r.active && r.kind === kind).reduce((a, r) => a + r.amount / r.freq, 0);
const monthMovs = ym => S.movements.filter(m => m.date.startsWith(ym));
// ¿Cuenta en los cálculos de gastos/ingresos? (el saldo de las cuentas no se ve afectado)
const isGastoCalc = m => (m.kind === 'gasto' && !m.excl) || (m.kind === 'traspaso' && !!m.countAsGasto);
const isIngresoCalc = m => m.kind === 'ingreso' && !m.excl;
const counts = m => m.kind === 'traspaso' ? !!m.countAsGasto : !m.excl;
const total = (arr, kind) => arr.filter(kind === 'gasto' ? isGastoCalc : kind === 'ingreso' ? isIngresoCalc : (m => m.kind === kind)).reduce((a, m) => a + m.amount, 0);
const catOpts = (kind, sel) => opts(cats(kind), sel, '— Sin categoría —') + `<option value="__newcat">➕ Nueva categoría…</option>`;
const uncategorized = () => S.movements.filter(m => !m.categoryId && counts(m));
const occAmount = list => list.reduce((a, o) => a + o.r.amount, 0);
function personBalance(eid){
  // >0: te debe dinero; <0: le debes tú
  return S.movements.filter(m => m.entityId === eid).reduce((a, m) => a + (m.kind === 'gasto' ? m.amount : -m.amount), 0);
}

/* ---------- Navegación ---------- */
const TITLES = {inicio:'Inicio', agenda:'Próximos 30 días', movimientos:'Movimientos', fijos:'Fijos', cuentas:'Cuentas', ajustes:'Ajustes'};
let route = 'inicio';
let curMonth = today().slice(0, 7);
let movMonth = curMonth;
let movSearch = '';
let sortMode = false;
function go(r){ route = r; sortMode = false; if (location.hash !== '#' + r) history.replaceState(null, '', '#' + r); render(); window.scrollTo(0, 0); }
function render(){
  $('#title').textContent = TITLES[route];
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.route === route));
  $('#addBtn').style.visibility = (route === 'ajustes' || route === 'analisis') ? 'hidden' : 'visible';
  $('#view').innerHTML = VIEWS[route]();
}

/* ---------- Componentes ---------- */
function monthNav(target, ym){
  return `<div class="monthnav"><button data-act="month" data-target="${target}" data-delta="-1">‹</button>
    <b data-act="monthToday" data-target="${target}">${monthLabel(ym)}</b>
    <button data-act="month" data-target="${target}" data-delta="1">›</button></div>`;
}
function backupBanner(){
  if (!S.movements.length && !S.recurring.length) return '';
  const lb = S.settings.lastBackup;
  const d = lb ? daysBetween(lb.slice(0, 10), today()) : null;
  if (lb && d <= 14) return '';
  return `<div class="banner" data-act="backup">⚠️ ${lb ? `Han pasado ${d} días desde tu última copia de seguridad.` : 'Aún no has hecho ninguna copia de seguridad.'} Toca aquí para hacerla.</div>`;
}
const signOf = k => k === 'gasto' ? '−' : k === 'ingreso' ? '+' : '⇄ ';
const clsOf = k => k === 'gasto' ? 'neg' : k === 'ingreso' ? 'pos' : '';
function occRow(o){
  const r = o.r, ent = entity(r.entityId);
  const est = r.variable && !o.paid;
  const amt = o.paid ? o.paid.amount : r.amount;
  const who = r.kind === 'traspaso' ? `${esc(account(r.accountId)?.name || '?')} → ${esc(account(r.toAccountId)?.name || '?')}` : (ent ? esc(ent.name) : '');
  return `<div class="item" data-act="editRec" data-id="${r.id}">
    <div class="item-main"><div class="item-title">${esc(r.name)}</div>
      <div class="item-sub">${fmtDate(o.date)}${who ? ' · ' + who : ''}${est ? ' · estimado' : ''}</div></div>
    <div class="item-end"><div class="${clsOf(r.kind)}">${est ? '≈ ' : ''}${signOf(r.kind)}${money(amt)}</div>
      ${o.paid ? '<span class="badge ok">Registrado</span>' :
        `<div class="mini-actions"><button class="mini" data-act="pay" data-id="${r.id}" data-date="${o.date}">${r.kind === 'gasto' ? 'Pagado' : r.kind === 'ingreso' ? 'Cobrado' : 'Hecho'}</button>
         <button class="mini ghost" data-act="skip" data-id="${r.id}" data-date="${o.date}">Omitir</button></div>`}
    </div></div>`;
}
function movRow(m){
  const c = category(m.categoryId), e = entity(m.entityId), a = account(m.accountId);
  const title = m.concept || (m.kind === 'traspaso' ? 'Traspaso' : c ? c.name : KIND_LABEL[m.kind]);
  const parts = m.kind === 'traspaso'
    ? [fmtDate(m.date), `${accName(a) || '?'} → ${accName(account(m.toAccountId)) || '?'}`]
    : [fmtDate(m.date), c && m.concept ? c.name : '', e ? e.name : '', accName(a)];
  if (m.recurringId) parts.push('🔁');
  if (m.items) parts.push('🧾 ' + m.items.length);
  if (m.excl) parts.push('⊘ no computa');
  if (m.kind === 'traspaso' && m.countAsGasto) parts.push('cuenta como gasto');
  return `<div class="item" data-act="editMov" data-id="${m.id}">
    <div class="item-main"><div class="item-title">${esc(title)}</div><div class="item-sub">${parts.filter(Boolean).map(esc).join(' · ')}</div></div>
    <div class="item-end ${counts(m) || m.kind === 'traspaso' ? clsOf(m.kind) : 'muted'}">${signOf(m.kind)}${money(m.amount)}</div></div>`;
}

/* ---------- Vistas ---------- */
const VIEWS = {
  inicio(){
    const ym = curMonth, ms = monthMovs(ym), t = today();
    const ing = total(ms, 'ingreso'), gas = total(ms, 'gasto');
    const [y, m] = ym.split('-').map(Number);
    const monthStart = ym + '-01', monthEnd = ymd(new Date(y, m, 0));
    const from = t > monthStart ? t : monthStart;
    const pend = from <= monthEnd ? agenda(from, monthEnd).filter(o => !o.paid && !o.skipped) : [];
    const pIng = occAmount(pend.filter(o => o.r.kind === 'ingreso')), pGas = occAmount(pend.filter(o => o.r.kind === 'gasto'));
    let h = backupBanner() + monthNav('inicio', ym);
    h += `<div class="cards"><div class="card stat"><span>Ingresos</span><b class="pos">${money(ing)}</b></div>
          <div class="card stat"><span>Gastos</span><b class="neg">${money(gas)}</b></div></div>`;
    h += `<div class="card"><div class="row"><span>Balance del mes</span><b class="${ing - gas >= 0 ? 'pos' : 'neg'}">${money(ing - gas)}</b></div>`;
    if (pend.length) h += `<div class="row sub"><span>Pendiente de cobrar</span><span>${money(pIng)}</span></div>
          <div class="row sub"><span>Pendiente de pagar</span><span>${money(pGas)}</span></div>
          <div class="row"><span>Previsión a fin de mes</span><b>${money(ing - gas + pIng - pGas)}</b></div>`;
    h += `</div>`;
    if (S.settings.prorrateo){
      const fx = proratedMonthly('gasto');
      const punt = ms.filter(x => isGastoCalc(x) && !x.recurringId).reduce((a, x) => a + x.amount, 0);
      h += `<div class="card"><h3>Vista prorrateada</h3>
        <div class="row"><span>Gastos fijos prorrateados</span><span>${money(fx)}</span></div>
        <div class="row"><span>Gastos puntuales del mes</span><span>${money(punt)}</span></div>
        <div class="row"><span>Coste real mensual</span><b class="neg">${money(fx + punt)}</b></div></div>`;
    }
    const od = overdue();
    if (od.length) h += `<h3 class="sec">Vencidos sin registrar (${od.length})</h3><div class="list">${od.map(occRow).join('')}</div>`;
    if (typeof insightsCard === 'function') h += insightsCard();
    const nx = agenda(t, addDays(t, 7)).filter(o => !o.skipped);
    h += `<h3 class="sec">Próximos 7 días</h3>` + (nx.length ? `<div class="list">${nx.map(occRow).join('')}</div>` : `<p class="empty">Nada previsto.</p>`);
    const byCat = {};
    ms.filter(isGastoCalc).forEach(x => { const k = category(x.categoryId)?.name || 'Sin categoría'; byCat[k] = (byCat[k] || 0) + x.amount; });
    const rows = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    if (rows.length){
      const max = rows[0][1];
      h += `<h3 class="sec">Gasto por categoría</h3><div class="card">` + rows.map(([k, v]) =>
        `<div class="barrow" data-act="catMonth" data-cat="${esc(k)}" style="cursor:pointer"><div class="row"><span>${esc(k)}${k === 'Sin categoría' ? ' <span class="badge ok">asignar ›</span>' : ''}</span><span>${money(v)} ›</span></div><div class="bar" style="width:${Math.max(3, v / max * 100)}%"></div></div>`).join('') + `</div>`;
    }
    if (!S.recurring.length && !S.movements.length)
      h += `<div class="card help"><b>Primeros pasos</b><ol>
        <li>Revisa tus <b>bancos, proveedores y personas</b> en Ajustes → Entidades.</li>
        <li>Crea las <b>cuentas</b> de cada banco con su saldo en la pestaña Cuentas.</li>
        <li>Da de alta tus <b>ingresos y gastos fijos</b> en la pestaña Fijos.</li>
        <li>Apunta los gastos puntuales con el botón <b>+</b>.</li>
        <li>Pon un <b>PIN</b> y haz tu primera <b>copia de seguridad</b> en Ajustes.</li></ol></div>`;
    return h;
  },

  agenda(){
    const t = today(), end = addDays(t, 30);
    const list = agenda(t, end).filter(o => !o.skipped);
    const pend = list.filter(o => !o.paid);
    // Cargos previstos de tarjetas de crédito (lo pendiente de cargar)
    const cardCharges = S.accounts.filter(a => a.active && a.type === 'tarjeta' && a.payFrom && !isImmediateCard(a))
      .map(a => ({a, date:nextCardCharge(a), amount:Math.max(0, -accountBalance(a))})).filter(c => c.date <= end && c.amount >= 0.01);
    const g = occAmount(pend.filter(o => o.r.kind === 'gasto')) + cardCharges.reduce((s, c) => s + c.amount, 0), i = occAmount(pend.filter(o => o.r.kind === 'ingreso'));
    let h = `<div class="cards"><div class="card stat"><span>Pagos previstos</span><b class="neg">${money(g)}</b></div>
             <div class="card stat"><span>Cobros previstos</span><b class="pos">${money(i)}</b></div></div>`;
    h += `<p class="muted" style="margin:0 4px 8px;font-size:14px">Del ${fmtDate(t)} al ${fmtDate(end)} · ${pend.length} pendientes</p>`;
    const od = overdue();
    if (od.length) h += `<h3 class="sec">Vencidos sin registrar (${od.length})</h3><div class="list">${od.map(occRow).join('')}</div>`;
    if (cardCharges.length) h += `<h3 class="sec">💳 Cargos de tarjeta previstos</h3><div class="list">${cardCharges.map(c => `<div class="item" data-act="accDetail" data-id="${c.a.id}">
      <div class="item-main"><div class="item-title">${esc(c.a.name)}</div><div class="item-sub">${fmtDate(c.date)} · en ${esc(account(c.a.payFrom)?.name || '')} · estimado (lo acumulado hasta hoy)</div></div>
      <div class="item-end neg">≈ −${money(c.amount)}</div></div>`).join('')}</div>`;
    if (!list.length) return h + `<p class="empty">No hay pagos ni cobros fijos en los próximos 30 días.<br>Añádelos en la pestaña Fijos.</p>`;
    let cur = '';
    for (const o of list){
      if (o.date !== cur){ if (cur) h += `</div>`; cur = o.date; h += `<div class="daygroup">${o.date === t ? 'Hoy · ' : ''}${fmtDateLong(o.date)}</div><div class="list">`; }
      h += occRow(o);
    }
    return h + `</div>`;
  },

  movimientos(){
    const ms = monthMovs(movMonth);
    const nUnc = uncategorized().length;
    let h = `<button class="btn block" data-act="ticketStart" style="margin:0 0 12px">📷 Leer ticket de compra</button>` +
      (nUnc ? `<button class="btn block" data-act="uncat" style="margin:0 0 12px">🏷️ Asignar categoría · ${nUnc} sin categoría</button>` : '') + monthNav('movimientos', movMonth);
    h += `<div class="cards"><div class="card stat"><span>Ingresos</span><b class="pos">${money(total(ms, 'ingreso'))}</b></div>
          <div class="card stat"><span>Gastos</span><b class="neg">${money(total(ms, 'gasto'))}</b></div></div>`;
    h += `<input class="search" id="movSearch" type="search" placeholder="Buscar concepto, categoría, entidad…" value="${esc(movSearch)}">`;
    return h + `<div id="movList">${movListHtml()}</div>`;
  },

  fijos(){
    const t = today();
    const sec = kind => {
      const rs = S.recurring.filter(r => r.kind === kind).sort((a, b) => (b.active - a.active) || byName(a, b));
      if (!rs.length) return `<p class="empty">Sin ${kind === 'gasto' ? 'gastos' : kind === 'ingreso' ? 'ingresos' : 'traspasos'} fijos. Pulsa + para añadir.</p>`;
      return `<div class="list">` + rs.map(r => {
        const nx = nextOccurrence(r);
        const ent = r.kind === 'traspaso' ? {name:`${account(r.accountId)?.name || '?'} → ${account(r.toAccountId)?.name || '?'}`} : entity(r.entityId);
        return `<div class="item ${r.active ? '' : 'off'}" data-act="editRec" data-id="${r.id}">
          <div class="item-main"><div class="item-title">${esc(r.name)}</div>
          <div class="item-sub">${freqLabel(r.freq)}${ent ? ' · ' + esc(ent.name) : ''}${!r.active ? ' · inactivo' : nx ? ' · próximo ' + fmtDate(nx) : ' · finalizado'}</div></div>
          <div class="item-end"><div class="${clsOf(kind)}">${r.variable ? '≈ ' : ''}${money(r.amount)}</div>
          ${S.settings.prorrateo && r.freq > 1 && kind !== 'traspaso' ? `<div class="small">${money(r.amount / r.freq)}/mes</div>` : ''}</div></div>`;
      }).join('') + `</div>`;
    };
    const yearG = S.recurring.filter(r => r.active && r.kind === 'gasto').reduce((a, r) => a + r.amount * 12 / r.freq, 0);
    let h = `<button class="btn block" data-act="detectFixed" style="margin:0 0 12px">🔍 Detectar fijos en mis movimientos</button><div class="card"><div class="row"><span>Gastos fijos al año</span><b class="neg">${money(yearG)}</b></div>`;
    if (S.settings.prorrateo) h += `<div class="row sub"><span>Prorrateado al mes</span><span>${money(proratedMonthly('gasto'))}</span></div>
      <div class="row sub"><span>Ingresos fijos prorrateados al mes</span><span>${money(proratedMonthly('ingreso'))}</span></div>`;
    h += `</div>`;
    h += `<h3 class="sec">Gastos fijos</h3>${sec('gasto')}<h3 class="sec">Ingresos fijos</h3>${sec('ingreso')}`;
    if (S.recurring.some(r => r.kind === 'traspaso')) h += `<h3 class="sec">Traspasos periódicos (ahorro, aportaciones)</h3>${sec('traspaso')}`;
    return h;
  },

  cuentas(){
    const acts = S.accounts.filter(a => a.active);
    let pos = 0, neg = 0;
    acts.forEach(a => { const b = accountBalance(a); if (b >= 0) pos += b; else neg += b; });
    let h = `<div class="card"><div class="row"><span>Activos</span><span class="pos">${money(pos)}</span></div>
      <div class="row"><span>Deudas</span><span class="neg">${money(neg)}</span></div>
      <div class="row"><span>Patrimonio neto</span><b>${money(pos + neg)}</b></div></div>`;
    if (!banks().length) return h + `<p class="empty">Primero da de alta tus bancos en Ajustes → Entidades.</p>`;
    if (!S.accounts.length) return h + `<p class="empty">Aún no hay cuentas. Pulsa + para añadir la primera.</p>`;
    h += `<div class="sortbar">${sortMode ? '<span class="muted">Usa las flechas para cambiar el orden</span><button class="mini" data-act="sortToggle">Listo</button>'
      : '<span></span><button class="mini ghost" data-act="sortToggle">↕ Ordenar</button>'}</div>`;
    const bl = banks().filter(b => bankAccounts(b.id).length);
    bl.forEach((b, bi) => {
      const list = bankAccounts(b.id);
      const tot = list.filter(a => a.active).reduce((s, a) => s + accountBalance(a), 0);
      const arrows = (act, id, first, last) => `<span class="arrows"><button class="arrow" data-act="${act}" data-id="${id}" data-dir="-1" ${first ? 'disabled' : ''}>▲</button><button class="arrow" data-act="${act}" data-id="${id}" data-dir="1" ${last ? 'disabled' : ''}>▼</button></span>`;
      h += `<div class="sec row" style="text-transform:none"><span>${esc(b.name)}</span>${sortMode ? arrows('moveBank', b.id, bi === 0, bi === bl.length - 1) : `<span>${money(tot)}</span>`}</div><div class="list">`
        + list.map((a, ai) => sortMode
          ? `<div class="item ${a.active ? '' : 'off'}"><div class="item-main"><div class="item-title">${esc(a.name)}</div><div class="item-sub">${ACC_TYPES[a.type]}</div></div>${arrows('moveAcc', a.id, ai === 0, ai === list.length - 1)}</div>`
          : accRow(a)).join('') + `</div>`;
    });
    return h;
  },

  ajustes(){
    const lb = S.settings.lastBackup;
    const item = (act, title, sub = '') => `<div class="item" data-act="${act}"><div class="item-main"><div class="item-title">${title}</div>${sub ? `<div class="item-sub">${sub}</div>` : ''}</div><span class="chev">›</span></div>`;
    return `<h3 class="sec">Datos maestros</h3><div class="list menu">
        ${item('entities', 'Entidades', `${S.entities.length} (bancos, proveedores, personas)`)}
        ${item('categories', 'Categorías', `${S.categories.length}`)}</div>
      <h3 class="sec">Visualización</h3><div class="list">
        <div class="item"><div class="item-main"><div class="item-title">Vista prorrateada</div><div class="item-sub">Reparte los gastos no mensuales entre los meses</div></div>
        <label class="switch"><input type="checkbox" id="swProrrateo" ${S.settings.prorrateo ? 'checked' : ''}><span></span></label></div></div>
      <h3 class="sec">Seguridad</h3><div class="list menu">
        ${item('pin', S.settings.pinHash ? 'Cambiar o quitar PIN' : 'Activar PIN de acceso', S.settings.pinHash ? 'PIN activo' : 'Sin PIN')}</div>
      <h3 class="sec">Copias de seguridad</h3><div class="list menu">
        ${item('backup', 'Hacer copia de seguridad cifrada', lb ? 'Última: ' + fmtDate(lb.slice(0, 10)) : 'Nunca')}
        ${item('restore', 'Restaurar desde copia')}</div>
      <h3 class="sec">Importar</h3><div class="list menu">
        ${item('importStart', 'Importar extracto bancario', 'Excel o CSV descargado de la banca online')}
        ${item('transfers', '⇄ Detectar traspasos entre mis cuentas', 'Transferencias que salen de una cuenta tuya y entran en otra')}
        ${item('settlements', '💳 Liquidaciones de tarjeta', 'Convertir el cargo mensual de la tarjeta en traspaso')}
        ${item('aiSetup', 'Lectura de tickets (IA)', S.settings.aiKey ? 'Clave de Gemini configurada' : 'Configura tu clave gratuita de Gemini')}</div>
      <h3 class="sec">Exportar y recordatorios</h3><div class="list menu">
        ${item('csv', 'Exportar movimientos a Excel (CSV)')}
        ${item('ics', `Añadir fijos al Calendario del ${DEVICE}`, 'Avisos del sistema el día antes de cada pago')}
        ${IS_IOS ? item('shortcut', 'Resumen diario automático', 'Abrir el resumen de 30 días cada mañana con Atajos') : ''}</div>
      ${installPrompt ? `<h3 class="sec">App</h3><div class="list menu">${item('install', '📲 Instalar la app en el móvil', 'Icono en la pantalla de inicio y pantalla completa')}</div>` : ''}
      <h3 class="sec">Espacio</h3><div class="list menu">
        ${item('archive', 'Archivar y borrar un año', `${S.movements.length} movimientos guardados`)}</div>
      <p class="muted" style="text-align:center;font-size:13px;margin-top:24px">Mis Cuentas v${APP_VERSION}${newVersion ? ` · <b class="neg">hay una versión nueva (v${esc(newVersion)})</b>` : ''} · Datos guardados solo en este dispositivo</p>`;
  }
};

function cardModeText(a){
  if (isImmediateCard(a)) return `${a.chargeMode === 'siguiente' ? 'cargo al día siguiente' : 'cargo al momento'} en ${esc(account(a.payFrom)?.name || '?')}`;
  return a.payFrom ? `cargo ${a.chargeDay && a.chargeDay !== 'fin' ? 'el día ' + a.chargeDay : 'a fin de mes'} en ${esc(account(a.payFrom)?.name || '?')}` : 'configura el cargo';
}
function accRow(a){
  if (a.type === 'tarjeta'){
    const ym = today().slice(0, 7), spent = cardSpent(a, ym);
    let sub = `Tarjeta${a.last4 ? ' ••' + esc(a.last4) : ''} · ${cardModeText(a)}`;
    if (!isImmediateCard(a)){ const debt = -accountBalance(a); if (Math.abs(debt) >= 0.01) sub += ` · pendiente de cargar ${money(debt)}`; }
    if (!a.active) sub += ' · inactiva';
    return `<div class="item ${a.active ? '' : 'off'}" data-act="accDetail" data-id="${a.id}"><div class="item-main"><div class="item-title">${esc(a.name)}</div>
      <div class="item-sub">${sub}</div></div><div class="item-end"><b class="neg">${money(spent)}</b><div class="small">gastado en ${MESES[+ym.slice(5) - 1]}</div></div></div>`;
  }
  const bal = accountBalance(a);
  let sub = ACC_TYPES[a.type] + (a.last4 ? ' · ••' + esc(a.last4) : '');
  if (INVEST.includes(a.type)){
    const c = contributed(a);
    if (a.valueDate){ const r = bal - c; sub += ` · aportado ${money(c)} · <span class="${r >= 0 ? 'pos' : 'neg'}">${r >= 0 ? '+' : ''}${money(r)}${c > 0 ? ` (${(r / c * 100).toFixed(1).replace('.', ',')} %)` : ''}</span>`; }
    else sub += ' · actualiza el valor';
  } else if (DEBT.includes(a.type)) sub += a.debtDate ? ' · a ' + fmtDate(a.debtDate) : ' · indica el capital pendiente';
  else if (!a.openingDate) sub += ' · <span class="neg">ajusta el saldo</span>';
  if (!a.active) sub += ' · inactiva';
  return `<div class="item ${a.active ? '' : 'off'}" data-act="accDetail" data-id="${a.id}"><div class="item-main"><div class="item-title">${esc(a.name)}</div>
    <div class="item-sub">${sub}</div></div><div class="item-end ${bal < 0 ? 'neg' : ''}"><b>${money(bal)}</b></div></div>`;
}

function movListHtml(){
  const q = movSearch.trim().toLowerCase();
  let ms = monthMovs(movMonth);
  if (q) ms = ms.filter(m => [m.concept, m.note, m.store, ...(m.items || []).map(i => i.name), category(m.categoryId)?.name, entity(m.entityId)?.name, accName(account(m.accountId)), accName(account(m.toAccountId)), String(m.amount).replace('.', ',')]
    .some(x => (x || '').toLowerCase().includes(q)));
  ms.sort((a, b) => b.date.localeCompare(a.date));
  return ms.length ? `<div class="list">${ms.map(movRow).join('')}</div>` : `<p class="empty">No hay movimientos${q ? ' que coincidan' : ' este mes'}.</p>`;
}

/* ---------- Hoja inferior / avisos ---------- */
// Las ventanas usan el historial para que el botón "atrás" de Android las cierre en lugar de salir de la app
let sheetHist = false, pendingBack = false, reopenOnPop = false;
function hideSheet(){ $('#sheet').classList.add('hidden'); $('#sheetCard').innerHTML = ''; }
function openSheet(html){
  $('#sheetCard').innerHTML = html; $('#sheet').classList.remove('hidden'); $('#sheetCard').scrollTop = 0;
  if (pendingBack) reopenOnPop = true;
  else if (!sheetHist){ history.pushState({sheet:true}, '', location.hash || '#' + route); sheetHist = true; }
}
function closeSheet(){
  hideSheet();
  if (sheetHist){ sheetHist = false; pendingBack = true; history.back(); }
}
window.addEventListener('popstate', () => {
  if (pendingBack){
    pendingBack = false;
    if (reopenOnPop){ reopenOnPop = false; history.pushState({sheet:true}, '', location.hash || '#' + route); sheetHist = true; }
    return;
  }
  if (sheetHist){ sheetHist = false; hideSheet(); }
});
let toastTimer;
function toast(msg){ const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 2200); }
const opts = (list, sel, empty) => (empty !== undefined ? `<option value="">${esc(empty)}</option>` : '') +
  list.map(x => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
const segHtml = (id, kind, kinds = ['gasto', 'ingreso']) => `<div class="seg" id="${id}">${kinds.map(k => `<button type="button" data-k="${k}" class="${kind === k ? 'on' : ''}">${KIND_LABEL[k]}</button>`).join('')}</div>`;
const K3 = ['gasto', 'ingreso', 'traspaso'];
function toggleKindFields(kind, catSel){
  document.querySelectorAll('.only-gi').forEach(x => x.classList.toggle('hidden', kind === 'traspaso'));
  document.querySelectorAll('.only-tr').forEach(x => x.classList.toggle('hidden', kind !== 'traspaso'));
  const lab = document.querySelector('.acc-label'); if (lab) lab.firstChild.textContent = kind === 'traspaso' ? 'Desde la cuenta' : 'Cuenta';
  if (catSel){ const k = kind === 'traspaso' ? 'gasto' : kind; $(catSel).innerHTML = catOpts(k, ''); $(catSel).dataset.kind = k; }
}
function bindSeg(id, onChange){
  $('#' + id).onclick = e => { const b = e.target.closest('button'); if (!b) return; [...$('#' + id).children].forEach(x => x.classList.toggle('on', x === b)); onChange(b.dataset.k); };
}
async function commit(msg){ await save(); closeSheet(); render(); if (msg) toast(msg); }

/* ---------- Formularios ---------- */
function movForm(m){
  const isNew = !m;
  m = m || {kind:'gasto', amount:'', date:today(), concept:'', categoryId:'', entityId:'', accountId:'', toAccountId:'', note:''};
  let kind = m.kind;
  openSheet(`<h2>${isNew ? 'Nuevo movimiento' : 'Editar movimiento'}</h2>
    ${isNew ? '<button class="btn block" data-act="ticketStart" style="margin:0 0 12px">📷 Leer ticket con la cámara</button>' : ''}
    ${m.items ? `<button class="btn block" data-act="ticketView" data-id="${m.id}" style="margin:0 0 12px">🧾 Ver ticket · ${esc(m.store || '')} · ${m.items.length} productos</button>` : ''}
    ${segHtml('fKind', kind, K3)}
    <label>Importe (€)<input id="fAmount" inputmode="decimal" value="${m.amount !== '' ? numES(m.amount) : ''}" placeholder="0,00"></label>
    <label>Fecha<input id="fDate" type="date" value="${m.date}"></label>
    <label>Concepto<input id="fConcept" value="${esc(m.concept)}" placeholder="p. ej. Compra Mercadona"></label>
    <label id="fCatWrap">Categoría<select id="fCat" data-kind="${kind === 'traspaso' ? 'gasto' : kind}">${catOpts(kind === 'traspaso' ? 'gasto' : kind, m.categoryId)}</select></label>
    <label class="only-gi">Proveedor / persona<select id="fEnt">${opts(others(), m.entityId, '— Ninguno —')}</select></label>
    <label class="acc-label">Cuenta<select id="fAcc">${accountOpts(m.accountId, '— Ninguna —')}</select></label>
    <label class="only-tr">Hacia la cuenta<select id="fTo">${accountOpts(m.toAccountId, '— Elige —')}</select></label>
    <label>Nota<input id="fNote" value="${esc(m.note)}"></label>
    <label class="check"><input type="checkbox" id="fCount"><span id="fCountLbl"></span></label>
    <label>Puntual o periódico<select id="fRec"></select></label>
    <div id="fNewRec" class="hidden">
      <label>Periodicidad del nuevo fijo<select id="fFreq">${FREQS.map(f => `<option value="${f[0]}">${f[1]}</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" id="fVar"> El importe varía (luz, agua…)</label>
      <p class="help">Se creará un fijo con este importe y el próximo cargo se calculará a partir de la fecha de este movimiento.</p></div>
    ${m.recurringId ? `<p class="help">Vinculado al fijo con vencimiento ${fmtDate(m.dueDate)}. Si lo eliminas o lo pasas a puntual, ese vencimiento volverá a aparecer como pendiente.</p>` : ''}
    <div class="actions">${!isNew ? '<button class="btn danger" id="fDel">Eliminar</button>' : ''}<button class="btn" id="fCancel">Cancelar</button><button class="btn primary" id="fSave">Guardar</button></div>`);
  const fillRec = sel => {
    const list = S.recurring.filter(r => r.kind === kind).sort(byName);
    $('#fRec').innerHTML = `<option value="">Puntual</option>` +
      (list.length ? `<optgroup label="Periódico: vincular a un fijo">` + list.map(r => `<option value="${r.id}" ${r.id === sel ? 'selected' : ''}>🔁 ${esc(r.name)} (${freqLabel(r.freq).toLowerCase()})${r.active ? '' : ' · inactivo'}</option>`).join('') + `</optgroup>` : '') +
      `<option value="__new">➕ Periódico: crear fijo nuevo</option>`;
    $('#fNewRec').classList.toggle('hidden', $('#fRec').value !== '__new');
  };
  fillRec(m.recurringId);
  const updCount = (reset) => {
    if (reset) $('#fCount').checked = kind !== 'traspaso';
    $('#fCountLbl').innerHTML = kind === 'traspaso'
      ? 'Contar como <b>gasto</b> en los totales (p. ej. dinero que sale para otra persona)'
      : `Contar en los totales de ${kind === 'gasto' ? 'gastos' : 'ingresos'} <span class="muted">(desmárcalo en transferencias entre tus cuentas, reembolsos…)</span>`;
    $('#fCatWrap').classList.toggle('hidden', kind === 'traspaso' && !$('#fCount').checked);
  };
  $('#fCount').checked = counts(m);
  $('#fCount').onchange = () => updCount(false);
  $('#fRec').onchange = () => $('#fNewRec').classList.toggle('hidden', $('#fRec').value !== '__new');
  toggleKindFields(kind);
  updCount(false);
  bindSeg('fKind', k => { kind = k; toggleKindFields(kind, '#fCat'); fillRec(''); updCount(true); });
  $('#fCancel').onclick = closeSheet;
  $('#fSave').onclick = async () => {
    const amount = parseAmount($('#fAmount').value);
    if (!amount || amount <= 0) return toast('Introduce un importe válido');
    const date = $('#fDate').value; if (!date) return toast('Introduce la fecha');
    const recSel = $('#fRec').value;
    const acc = $('#fAcc').value, to = $('#fTo').value;
    if (kind === 'traspaso' && (!acc || !to || acc === to)) return toast('Elige dos cuentas distintas');
    Object.assign(m, {kind, amount, date, concept:$('#fConcept').value.trim(), note:$('#fNote').value.trim(), accountId:acc,
      categoryId:kind === 'traspaso' && !$('#fCount').checked ? '' : $('#fCat').value, entityId:kind === 'traspaso' ? '' : $('#fEnt').value, toAccountId:kind === 'traspaso' ? to : ''});
    if (m.categoryId === '__newcat') m.categoryId = '';
    delete m.excl; delete m.countAsGasto;
    if (kind === 'traspaso'){ if ($('#fCount').checked) m.countAsGasto = true; }
    else if (!$('#fCount').checked) m.excl = true;
    if (isNew){ m.id = uid(); S.movements.push(m); }
    let msg = 'Guardado';
    if (!recSel){
      if (m.recurringId) msg = 'Guardado como puntual';
      delete m.recurringId; delete m.dueDate;
    } else if (recSel === '__new'){
      const freq = Number($('#fFreq').value);
      const r = {id:uid(), kind, name:m.concept || category(m.categoryId)?.name || KIND_LABEL[kind], amount, variable:$('#fVar').checked,
        freq, start:addMonths(date, freq), end:'', categoryId:m.categoryId, entityId:m.entityId, accountId:m.accountId,
        toAccountId:m.toAccountId || '', active:true, skipped:[]};
      S.recurring.push(r);
      m.recurringId = r.id; m.dueDate = date;
      msg = `Fijo “${r.name}” creado (próximo: ${fmtDate(r.start)})`;
    } else if (recSel !== m.recurringId || date !== m.date){
      // Vincula al vencimiento más cercano que no esté ya registrado por otro movimiento
      const r = S.recurring.find(x => x.id === recSel);
      const cand = r ? occurrences({...r, active:true}, addDays(date, -45), addDays(date, 45))
        .filter(d => { const pm = paidMovement(r.id, d); return !pm || pm.id === m.id; })
        .sort((a, b) => Math.abs(daysBetween(a, date)) - Math.abs(daysBetween(b, date))) : [];
      m.recurringId = recSel; m.dueDate = cand[0] || date;
      msg = `Vinculado a “${r?.name || ''}”`;
    }
    await commit(msg);
  };
  if (!isNew) $('#fDel').onclick = async () => {
    if (!confirm('¿Eliminar este movimiento?')) return;
    if (m.hasPhoto) await kvSet('img:' + m.id, null);
    S.movements = S.movements.filter(x => x.id !== m.id); await commit('Eliminado');
  };
}

function recForm(r){
  const isNew = !r;
  r = r || {kind:'gasto', name:'', amount:'', variable:false, freq:1, start:today(), end:'', categoryId:'', entityId:'', accountId:'', toAccountId:'', active:true, skipped:[]};
  let kind = r.kind;
  const std = FREQS.some(f => f[0] === r.freq);
  openSheet(`<h2>${isNew ? 'Nuevo fijo' : 'Editar fijo'}</h2>
    ${segHtml('rKind', kind, K3)}
    <label>Nombre<input id="rName" value="${esc(r.name)}" placeholder="p. ej. Luz, Seguro coche, Nómina, Aportación plan"></label>
    <label>Importe estimado (€)<input id="rAmount" inputmode="decimal" value="${r.amount !== '' ? numES(r.amount) : ''}" placeholder="0,00"></label>
    <label class="check"><input type="checkbox" id="rVar" ${r.variable ? 'checked' : ''}> El importe varía (se confirma al pagar)</label>
    <label>Periodicidad<select id="rFreq">${FREQS.map(f => `<option value="${f[0]}" ${std && f[0] === r.freq ? 'selected' : ''}>${f[1]}</option>`).join('')}
      <option value="0" ${!std ? 'selected' : ''}>Cada N meses…</option></select></label>
    <label id="rNWrap" class="${std ? 'hidden' : ''}">Número de meses<input id="rN" inputmode="numeric" value="${!std ? r.freq : ''}" placeholder="p. ej. 18"></label>
    <label>Fecha del próximo (o primer) cargo<input id="rStart" type="date" value="${r.start}"></label>
    <label>Fecha de fin (opcional)<input id="rEnd" type="date" value="${r.end || ''}"></label>
    <label class="only-gi">Categoría<select id="rCat" data-kind="${kind === 'traspaso' ? 'gasto' : kind}">${catOpts(kind === 'traspaso' ? 'gasto' : kind, r.categoryId)}</select></label>
    <label class="only-gi">Proveedor / persona<select id="rEnt">${opts(others(), r.entityId, '— Ninguno —')}</select></label>
    <label class="acc-label">Cuenta<select id="rAcc">${accountOpts(r.accountId, '— Ninguna —')}</select></label>
    <label class="only-tr">Hacia la cuenta<select id="rTo">${accountOpts(r.toAccountId, '— Elige —')}</select></label>
    <label class="check"><input type="checkbox" id="rActive" ${r.active ? 'checked' : ''}> Activo</label>
    <div class="actions">${!isNew ? '<button class="btn danger" id="rDel">Eliminar</button>' : ''}<button class="btn" id="rCancel">Cancelar</button><button class="btn primary" id="rSave">Guardar</button></div>`);
  toggleKindFields(kind);
  bindSeg('rKind', k => { kind = k; toggleKindFields(kind, '#rCat'); });
  $('#rFreq').onchange = () => $('#rNWrap').classList.toggle('hidden', $('#rFreq').value !== '0');
  $('#rCancel').onclick = closeSheet;
  $('#rSave').onclick = async () => {
    const name = $('#rName').value.trim(); if (!name) return toast('Pon un nombre');
    const amount = parseAmount($('#rAmount').value); if (!amount || amount <= 0) return toast('Introduce un importe válido');
    let freq = Number($('#rFreq').value);
    if (freq === 0){ freq = parseInt($('#rN').value, 10); if (!freq || freq < 1 || freq > 120) return toast('Número de meses no válido'); }
    const start = $('#rStart').value; if (!start) return toast('Indica la fecha del cargo');
    const end = $('#rEnd').value; if (end && end < start) return toast('La fecha de fin es anterior al inicio');
    const acc = $('#rAcc').value, to = $('#rTo').value;
    if (kind === 'traspaso' && (!acc || !to || acc === to)) return toast('Elige dos cuentas distintas');
    Object.assign(r, {kind, name, amount, variable:$('#rVar').checked, freq, start, end, accountId:acc, active:$('#rActive').checked,
      categoryId:kind === 'traspaso' ? '' : $('#rCat').value, entityId:kind === 'traspaso' ? '' : $('#rEnt').value, toAccountId:kind === 'traspaso' ? to : ''});
    if (isNew){ r.id = uid(); S.recurring.push(r); }
    await commit('Guardado');
  };
  if (!isNew) $('#rDel').onclick = async () => {
    if (!confirm('¿Eliminar este fijo? Los registros ya hechos se conservan como movimientos normales.')) return;
    S.recurring = S.recurring.filter(x => x.id !== r.id);
    S.movements.forEach(m => { if (m.recurringId === r.id){ delete m.recurringId; delete m.dueDate; } });
    await commit('Eliminado');
  };
}

function payForm(rid, due){
  const r = S.recurring.find(x => x.id === rid); if (!r) return;
  const t = today(), tr = r.kind === 'traspaso';
  openSheet(`<h2>${r.kind === 'gasto' ? 'Registrar pago' : r.kind === 'ingreso' ? 'Registrar cobro' : 'Registrar traspaso'}</h2>
    <p class="muted">${esc(r.name)} · vencimiento ${fmtDate(due)}</p>
    <label>Importe ${r.variable ? 'real' : ''} (€)<input id="pAmount" inputmode="decimal" value="${numES(r.amount)}"></label>
    <label>Fecha<input id="pDate" type="date" value="${due > t ? t : due}"></label>
    <label>${tr ? 'Desde la cuenta' : 'Cuenta'}<select id="pAcc">${accountOpts(r.accountId, '— Ninguna —')}</select></label>
    ${tr ? `<label>Hacia la cuenta<select id="pTo">${accountOpts(r.toAccountId, '— Elige —')}</select></label>` : ''}
    <div class="actions"><button class="btn" id="pCancel">Cancelar</button><button class="btn primary" id="pSave">Guardar</button></div>`);
  if (r.variable) setTimeout(() => { const i = $('#pAmount'); if (i){ i.focus(); i.select(); } }, 150);
  $('#pCancel').onclick = closeSheet;
  $('#pSave').onclick = async () => {
    const amount = parseAmount($('#pAmount').value); if (!amount || amount <= 0) return toast('Importe no válido');
    const acc = $('#pAcc').value, to = tr ? $('#pTo').value : '';
    if (tr && (!acc || !to || acc === to)) return toast('Elige dos cuentas distintas');
    S.movements.push({id:uid(), kind:r.kind, amount, date:$('#pDate').value || due, concept:r.name, categoryId:r.categoryId || '',
      entityId:r.entityId || '', accountId:acc, toAccountId:to, note:'', recurringId:r.id, dueDate:due});
    await commit('Registrado');
  };
}

/* ---------- Cuentas ---------- */
function accForm(a, presetBank){
  const isNew = !a;
  if (!banks().length) return toast('Primero añade un banco en Ajustes → Entidades');
  a = a || {bankId:presetBank || banks()[0].id, name:'', type:'corriente', last4:'', openingBalance:0, openingDate:today(), active:true};
  const field = t => INVEST.includes(t) ? 'inv' : DEBT.includes(t) ? 'debt' : 'cash';
  openSheet(`<h2>${isNew ? 'Nueva cuenta' : 'Editar cuenta'}</h2>
    <label>Banco<select id="aBank">${opts(banks(), a.bankId)}</select></label>
    <label>Tipo<select id="aType">${Object.keys(ACC_TYPES).map(k => `<option value="${k}" ${a.type === k ? 'selected' : ''}>${ACC_TYPES[k]}</option>`).join('')}</select></label>
    <label>Nombre<input id="aName" value="${esc(a.name)}" placeholder="p. ej. Nómina, Ahorro, Hipoteca casa"></label>
    <label>Últimos 4 dígitos (opcional)<input id="aLast4" inputmode="numeric" maxlength="4" value="${esc(a.last4)}" placeholder="1234"></label>
    <div class="f-cash f-inv"><label><span class="lbl-cash">Saldo</span><span class="lbl-inv">Total aportado</span> a fecha (€)<input id="aOpen" inputmode="decimal" value="${numES(a.openingBalance || 0)}"></label>
      <label>Fecha de ese saldo<input id="aOpenDate" type="date" value="${a.openingDate || ''}"></label>
      <p class="help">Pon el saldo que te muestra ahora el banco. Los movimientos que registres a partir de ahora lo irán actualizando. En una tarjeta de crédito, lo dispuesto va en negativo.</p></div>
    <div class="f-inv"><label>Valor actual de mercado (€, opcional)<input id="aValue" inputmode="decimal" value="${a.value != null ? numES(a.value) : ''}"></label>
      <label>Fecha del valor<input id="aValueDate" type="date" value="${a.valueDate || ''}"></label></div>
    <div class="f-debt"><label>Capital pendiente (€)<input id="aDebt" inputmode="decimal" value="${a.debt != null ? numES(a.debt) : ''}"></label>
      <label>Fecha (p. ej. del recibo anual)<input id="aDebtDate" type="date" value="${a.debtDate || today()}"></label>
      <p class="help">La cuota mensual se da de alta como gasto fijo, cargado en tu cuenta corriente.</p></div>
    <div class="f-card"><h3 class="sec">Cargo de la tarjeta</h3>
      <label>¿Cuándo pasa el banco las compras a la cuenta?<select id="aMode">
        <option value="inmediato" ${a.chargeMode === 'inmediato' ? 'selected' : ''}>Al momento (débito)</option>
        <option value="siguiente" ${a.chargeMode === 'siguiente' ? 'selected' : ''}>Al día siguiente (débito)</option>
        <option value="mensual" ${!a.chargeMode || a.chargeMode === 'mensual' ? 'selected' : ''}>Una vez al mes (crédito)</option></select></label>
      <label>Cuenta donde se carga<select id="aPayFrom">${accountOpts(a.payFrom || '', '— Elige —').replace(new RegExp(`<option value="${a.id}"[^>]*>[^<]*</option>`), '')}</select></label>
      <div class="m-mensual"><label>Día del cargo mensual<select id="aDay"><option value="fin">Fin de mes</option>${Array.from({length:28}, (_, i) => `<option value="${i + 1}" ${String(a.chargeDay) === String(i + 1) ? 'selected' : ''}>Día ${i + 1}</option>`).join('')}</select></label>
        <label>Texto del cargo mensual en el extracto<input id="aSettle" value="${esc(a.settleText || '')}" placeholder="p. ej. Liquidación De las tarjetas · PAGO RECIBO"></label>
        <p class="help">Las compras se apuntan en la tarjeta y se acumulan durante el mes. El cargo mensual en la cuenta se convierte en <b>traspaso</b> para no contar el gasto dos veces.</p></div>
      <div class="m-inm"><label>Texto de las compras con tarjeta en el extracto (opcional)<input id="aCardText" value="${esc(a.cardText || '')}" placeholder="p. ej. COMPRA TARJ · ${esc(a.last4 || '1234')}"></label>
        <p class="help">Cada compra sale de la cuenta de cargo. Las que apuntes en la tarjeta (tickets) restan directamente de esa cuenta y, al importar su extracto, no se duplican. Con el texto, la tarjeta también suma como suyas las compras importadas de la cuenta.</p></div></div>
    <label class="check"><input type="checkbox" id="aActive" ${a.active ? 'checked' : ''}> Activa</label>
    <div class="actions">${!isNew ? '<button class="btn danger" id="aDel">Eliminar</button>' : ''}<button class="btn" id="aCancel">Cancelar</button><button class="btn primary" id="aSave">Guardar</button></div>`);
  const upd = () => { const f = field($('#aType').value);
    document.querySelectorAll('.f-cash,.f-inv,.f-debt').forEach(x => x.classList.toggle('hidden', !x.classList.contains('f-' + f)));
    $('.lbl-cash').classList.toggle('hidden', f !== 'cash'); $('.lbl-inv').classList.toggle('hidden', f !== 'inv');
    $('.f-card').classList.toggle('hidden', $('#aType').value !== 'tarjeta');
    const mens = $('#aMode').value === 'mensual';
    $('.m-mensual').classList.toggle('hidden', !mens); $('.m-inm').classList.toggle('hidden', mens);
    $('.f-cash').classList.toggle('hidden', f === 'debt' || ($('#aType').value === 'tarjeta' && !mens)); };
  $('#aMode').onchange = () => upd();
  upd(); $('#aType').onchange = upd;
  $('#aCancel').onclick = () => isNew ? closeSheet() : accDetail(a.id);
  $('#aSave').onclick = async () => {
    const name = $('#aName').value.trim(); if (!name) return toast('Pon un nombre');
    const last4 = $('#aLast4').value.trim(); if (last4 && !/^\d{4}$/.test(last4)) return toast('Los últimos dígitos deben ser 4 cifras');
    const type = $('#aType').value, f = field(type);
    const upd = {bankId:$('#aBank').value, type, name, last4, active:$('#aActive').checked};
    if (type === 'tarjeta'){
      upd.payFrom = $('#aPayFrom').value; upd.settleText = $('#aSettle').value.trim();
      upd.chargeMode = $('#aMode').value; upd.chargeDay = $('#aDay').value; upd.cardText = $('#aCardText').value.trim();
      if (upd.chargeMode !== 'mensual' && !upd.payFrom) return toast('Indica la cuenta donde se carga la tarjeta');
      if (upd.payFrom && upd.payFrom === a.id) return toast('La cuenta de pago no puede ser la propia tarjeta');
    }
    if (f !== 'debt'){
      const ob = parseAmount($('#aOpen').value); if (ob === null) return toast('Saldo no válido');
      upd.openingBalance = ob; upd.openingDate = $('#aOpenDate').value;
      if (isNew || ob !== a.openingBalance || upd.openingDate !== a.openingDate) upd.openingIds = isNew ? [] : idsOn(a, upd.openingDate);
    }
    if (f === 'inv'){
      const v = parseAmount($('#aValue').value);
      upd.value = v; upd.valueDate = v === null ? '' : ($('#aValueDate').value || today());
      if (v !== null && (v !== a.value || upd.valueDate !== a.valueDate)) upd.valueIds = isNew ? [] : idsOn(a, upd.valueDate);
    }
    if (f === 'debt'){
      const d = parseAmount($('#aDebt').value); if (d === null || d < 0) return toast('Capital pendiente no válido');
      upd.debt = d; upd.debtDate = $('#aDebtDate').value || today();
    }
    if (!isNew && upd.bankId !== a.bankId) upd.order = bankAccounts(upd.bankId).length;
    Object.assign(a, upd);
    if (isNew){ a.id = uid(); a.order = bankAccounts(a.bankId).length; S.accounts.push(a); }
    await commit('Guardado');
  };
  if (!isNew) $('#aDel').onclick = async () => {
    const used = S.movements.some(m => m.accountId === a.id || m.toAccountId === a.id) || S.recurring.some(r => r.accountId === a.id || r.toAccountId === a.id);
    if (!confirm(used ? 'Esta cuenta tiene movimientos o fijos. Si la eliminas quedarán sin cuenta (mejor márcala como inactiva). ¿Eliminar igualmente?' : '¿Eliminar esta cuenta?')) return;
    S.accounts = S.accounts.filter(x => x.id !== a.id);
    S.movements.forEach(m => { if (m.accountId === a.id) m.accountId = ''; if (m.toAccountId === a.id) m.toAccountId = ''; });
    S.recurring.forEach(r => { if (r.accountId === a.id) r.accountId = ''; if (r.toAccountId === a.id) r.toAccountId = ''; });
    await commit('Eliminada');
  };
}
function cardDetail(a){
  const ym = today().slice(0, 7), prevYm = shiftMonth(ym, -1);
  const movs = cardMonthMovs(a, ym).concat(cardMonthMovs(a, prevYm)).sort((x, y) => y.date.localeCompare(x.date));
  const imm = isImmediateCard(a), debt = imm ? 0 : -accountBalance(a);
  let h = `<h2>${esc(accName(a))}</h2><p class="muted" style="margin-top:-6px">Tarjeta · ${cardModeText(a)}</p>
    <div class="card"><div class="row"><span>Gastado en ${monthLabel(ym)}</span><b class="neg">${money(cardSpent(a, ym))}</b></div>
    <div class="row sub"><span>Gastado en ${monthLabel(prevYm)}</span><span>${money(cardSpent(a, prevYm))}</span></div>`;
  if (!imm && a.payFrom) h += `<div class="row sub"><span>Pendiente de cargar</span><span>${money(debt)}</span></div><div class="row sub"><span>Próximo cargo</span><span>${fmtDate(nextCardCharge(a))}</span></div>`;
  h += `</div>`;
  if (!a.payFrom) h += `<p class="help">⚠️ Indica en <b>Editar cuenta</b> cómo y en qué cuenta carga el banco esta tarjeta.</p>`;
  if (!imm) h += `<button class="btn block" data-act="accAdjust" data-id="${a.id}">Ajustar lo pendiente de cargar</button>`;
  h += `<button class="btn block" data-act="importStart" data-id="${imm ? a.payFrom || a.id : a.id}">📥 Importar extracto${imm ? ' de la cuenta de cargo' : ' de la tarjeta'}</button>`;
  h += `<h3 class="sec">Compras de este mes y el anterior</h3>` + (movs.length ? `<div class="list">${movs.map(movRow).join('')}</div>` : `<p class="empty">Sin compras registradas.</p>`);
  h += `<div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button><button class="btn" data-act="accEdit" data-id="${a.id}">Editar cuenta</button></div>`;
  openSheet(h);
}
function accDetail(id){
  const a = account(id); if (!a) return;
  if (a.type === 'tarjeta') return cardDetail(a);
  const bal = accountBalance(a);
  const isInv = INVEST.includes(a.type), isDebt = DEBT.includes(a.type);
  const movs = S.movements.filter(m => m.accountId === id || m.toAccountId === id || cardOf(m.accountId)?.payFrom === id).sort((x, y) => y.date.localeCompare(x.date)).slice(0, 30);
  let h = `<h2>${esc(accName(a))}</h2><p class="muted" style="margin-top:-6px">${ACC_TYPES[a.type]}</p>
    <div class="card"><div class="row"><span>${isDebt ? 'Capital pendiente' : isInv ? 'Valor' : 'Saldo'}</span><b class="${bal < 0 ? 'neg' : ''}">${money(isDebt ? -bal : bal)}</b></div>`;
  if (isInv){ const c = contributed(a); h += `<div class="row sub"><span>Total aportado</span><span>${money(c)}</span></div>`;
    if (a.valueDate) h += `<div class="row sub"><span>Rentabilidad</span><span class="${bal - c >= 0 ? 'pos' : 'neg'}">${money(bal - c)}</span></div><div class="row sub"><span>Valor actualizado</span><span>${fmtDate(a.valueDate)}</span></div>`; }
  if (isDebt && a.debtDate) h += `<div class="row sub"><span>Actualizado</span><span>${fmtDate(a.debtDate)}</span></div>`;
  if (!isInv && !isDebt) h += `<div class="row sub"><span>Saldo de partida</span><span>${money(a.openingBalance)}${a.openingDate ? ' a ' + fmtDate(a.openingDate) : ''}</span></div>`;
  h += `</div><button class="btn primary block" data-act="accAdjust" data-id="${a.id}">${isInv ? 'Actualizar valor' : isDebt ? 'Actualizar capital pendiente' : 'Ajustar saldo con el del banco'}</button>`;
  if (!isDebt) h += `<button class="btn block" data-act="importStart" data-id="${a.id}">📥 Importar extracto (Excel / CSV)</button>`;
  if (!isDebt) h += `<h3 class="sec">Últimos movimientos</h3>` + (movs.length ? `<div class="list">${movs.map(m => {
      const out = m.kind === 'gasto' || (m.kind === 'traspaso' && m.accountId === id);
      const other = m.kind === 'traspaso' ? (out ? '→ ' : '← ') + accName(account(out ? m.toAccountId : m.accountId)) : '';
      return `<div class="item" data-act="editMov" data-id="${m.id}"><div class="item-main"><div class="item-title">${esc(m.concept || KIND_LABEL[m.kind])}</div>
        <div class="item-sub">${fmtDate(m.date)}${other ? ' · ' + esc(other) : ''}${m.accountId !== id && m.toAccountId !== id ? ' · 💳 ' + esc(account(m.accountId)?.name || '') : ''}</div></div><div class="item-end ${out ? 'neg' : 'pos'}">${out ? '−' : '+'}${money(m.amount)}</div></div>`; }).join('')}</div>` : `<p class="empty">Sin movimientos.</p>`);
  h += `<div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button><button class="btn" data-act="accEdit" data-id="${a.id}">Editar cuenta</button></div>`;
  openSheet(h);
}
function accAdjust(id){
  const a = account(id); if (!a) return;
  const isInv = INVEST.includes(a.type), isDebt = DEBT.includes(a.type);
  const cur = isDebt ? (a.debt || 0) : accountBalance(a);
  openSheet(`<h2>${isInv ? 'Actualizar valor' : isDebt ? 'Capital pendiente' : 'Ajustar saldo'}</h2>
    <p class="help">${isInv ? 'Introduce el valor de mercado que aparece en tu último extracto.' : isDebt ? 'Introduce el capital pendiente que indica el banco.' : 'Introduce el saldo que te muestra el banco. Los movimientos de esa fecha que ya tienes registrados se consideran incluidos; los que añadas después se sumarán.'}</p>
    <label>Importe (€)<input id="adjVal" inputmode="decimal" value="${numES(cur)}"></label>
    <label>Fecha<input id="adjDate" type="date" value="${today()}"></label>
    <div class="actions"><button class="btn" data-act="accDetail" data-id="${a.id}">Volver</button><button class="btn primary" id="adjSave">Guardar</button></div>`);
  setTimeout(() => { const i = $('#adjVal'); if (i){ i.focus(); i.select(); } }, 150);
  $('#adjSave').onclick = async () => {
    const v = parseAmount($('#adjVal').value); if (v === null) return toast('Importe no válido');
    const d = $('#adjDate').value || today();
    if (isInv){ a.value = v; a.valueDate = d; a.valueIds = idsOn(a, d); }
    else if (isDebt){ a.debt = Math.abs(v); a.debtDate = d; }
    else {
      // saldo que la app calculaba para el final de ese día
      const before = (a.openingBalance || 0) + accountFlows(a) - flowsFrom(a, d, idsOn(a, d));
      const diff = Math.round((v - before) * 100) / 100;
      a.openingBalance = v; a.openingDate = d; a.openingIds = idsOn(a, d);
      if (Math.abs(diff) >= 0.01) toast(`Diferencia corregida: ${money(diff)}`);
    }
    await save(); render(); accDetail(a.id);
  };
}

/* ---------- Entidades y categorías ---------- */
function entitiesSheet(){
  let h = `<h2>Entidades</h2>`;
  for (const type of Object.keys(ENT_TYPES)){
    const list = S.entities.filter(e => e.type === type).sort(byName);
    h += `<h3 class="sec">${ENT_TYPES[type]}</h3>`;
    h += list.length ? `<div class="list">` + list.map(e => {
      let end = '<span class="chev">›</span>';
      if (type === 'banco'){ const n = S.accounts.filter(a => a.bankId === e.id).length; end = `<span class="muted">${n} cuenta${n === 1 ? '' : 's'} ›</span>`; }
      if (type === 'persona'){ const b = personBalance(e.id);
        end = b > 0.004 ? `<span class="pos">Te debe ${money(b)}</span>` : b < -0.004 ? `<span class="neg">Le debes ${money(-b)}</span>` : '<span class="muted">Saldado</span>'; }
      return `<div class="item" data-act="editEnt" data-id="${e.id}"><div class="item-main"><div class="item-title">${esc(e.name)}</div>${e.note ? `<div class="item-sub">${esc(e.note)}</div>` : ''}</div>${end}</div>`;
    }).join('') + `</div>` : `<p class="empty" style="padding:6px">Ninguna</p>`;
  }
  h += `<p class="help">Las <b>cuentas</b> de cada banco (corriente, ahorro, fondos, pensiones, hipoteca…) se gestionan en la pestaña <b>Cuentas</b>.</p><p class="help">Préstamos a personas: registra el dinero que prestas como <b>gasto</b> y lo que te devuelven como <b>ingreso</b>, eligiendo a la persona. La app calcula el saldo pendiente.</p>`;
  h += `<div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button><button class="btn primary" data-act="newEnt">Añadir entidad</button></div>`;
  openSheet(h);
}
function entForm(e){
  const isNew = !e; e = e || {name:'', type:'banco', note:''};
  openSheet(`<h2>${isNew ? 'Nueva entidad' : 'Editar entidad'}</h2>
    <label>Nombre<input id="eName" value="${esc(e.name)}"></label>
    <label>Tipo<select id="eType">${Object.keys(ENT_TYPE_1).map(k => `<option value="${k}" ${e.type === k ? 'selected' : ''}>${ENT_TYPE_1[k]}</option>`).join('')}</select></label>
    <label>Nota (opcional)<input id="eNote" value="${esc(e.note)}" placeholder="p. ej. cuenta nómina, nº de contrato…"></label>
    <div class="actions">${!isNew ? '<button class="btn danger" id="eDel">Eliminar</button>' : ''}<button class="btn" id="eCancel">Volver</button><button class="btn primary" id="eSave">Guardar</button></div>`);
  $('#eCancel').onclick = entitiesSheet;
  $('#eSave').onclick = async () => {
    const name = $('#eName').value.trim(); if (!name) return toast('Pon un nombre');
    const key = x => x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '');
    const twin = S.entities.find(x => x.id !== e.id && key(x.name) === key(name));
    if (twin && !confirm(`Ya existe una entidad llamada "${twin.name}" (${ENT_TYPE_1[twin.type]}). ¿Crear otra igualmente?`)) return;
    Object.assign(e, {name, type:$('#eType').value, note:$('#eNote').value.trim()});
    if (isNew){ e.id = uid(); S.entities.push(e); }
    await save(); render(); entitiesSheet(); toast('Guardado');
  };
  if (!isNew) $('#eDel').onclick = async () => {
    if (S.accounts.some(a => a.bankId === e.id)) return toast('Este banco tiene cuentas: elimínalas o muévelas antes');
    const used = S.movements.some(m => m.entityId === e.id) || S.recurring.some(r => r.entityId === e.id);
    if (!confirm(used ? 'Esta entidad está en uso. Si la eliminas, esos registros quedarán sin entidad. ¿Continuar?' : '¿Eliminar esta entidad?')) return;
    S.entities = S.entities.filter(x => x.id !== e.id);
    await save(); render(); entitiesSheet();
  };
}
function categoriesSheet(){
  const nU = uncategorized().length;
  let h = `<h2>Categorías</h2>${nU ? `<button class="btn block" data-act="uncat" style="margin-bottom:8px">🏷️ Ver ${nU} movimientos sin categoría</button>` : ''}`;
  for (const k of ['gasto', 'ingreso']){
    h += `<h3 class="sec">${k === 'gasto' ? 'Gastos' : 'Ingresos'}</h3><div class="list">` +
      cats(k).map(c => `<div class="item" data-act="editCat" data-id="${c.id}"><div class="item-main"><div class="item-title">${esc(c.name)}</div></div><span class="chev">›</span></div>`).join('') + `</div>`;
  }
  h += `<div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button><button class="btn primary" data-act="newCat">Añadir categoría</button></div>`;
  openSheet(h);
}
function catForm(c){
  const isNew = !c; c = c || {name:'', kind:'gasto'};
  let kind = c.kind;
  openSheet(`<h2>${isNew ? 'Nueva categoría' : 'Editar categoría'}</h2>${segHtml('cKind', kind)}
    <label>Nombre<input id="cName" value="${esc(c.name)}"></label>
    <div class="actions">${!isNew ? '<button class="btn danger" id="cDel">Eliminar</button>' : ''}<button class="btn" id="cCancel">Volver</button><button class="btn primary" id="cSave">Guardar</button></div>`);
  bindSeg('cKind', k => kind = k);
  $('#cCancel').onclick = categoriesSheet;
  $('#cSave').onclick = async () => {
    const name = $('#cName').value.trim(); if (!name) return toast('Pon un nombre');
    Object.assign(c, {name, kind}); if (isNew){ c.id = uid(); S.categories.push(c); }
    await save(); render(); categoriesSheet(); toast('Guardado');
  };
  if (!isNew) $('#cDel').onclick = async () => {
    const used = S.movements.some(m => m.categoryId === c.id) || S.recurring.some(r => r.categoryId === c.id);
    if (!confirm(used ? 'Esta categoría está en uso. Esos registros quedarán sin categoría. ¿Continuar?' : '¿Eliminar esta categoría?')) return;
    S.categories = S.categories.filter(x => x.id !== c.id); await save(); render(); categoriesSheet();
  };
}

/* ---------- PIN ---------- */
function pinSheet(){
  const has = !!S.settings.pinHash;
  openSheet(`<h2>${has ? 'Cambiar PIN' : 'Activar PIN'}</h2>
    <p class="help">El PIN se pedirá al abrir la app y al volver a ella tras más de 1 minuto. Si lo olvidas, solo podrás recuperar los datos desde una copia de seguridad.</p>
    <label>Nuevo PIN (4 a 8 cifras)<input id="pin1" type="password" inputmode="numeric" autocomplete="off"></label>
    <label>Repite el PIN<input id="pin2" type="password" inputmode="numeric" autocomplete="off"></label>
    <div class="actions">${has ? '<button class="btn danger" id="pinOff">Quitar PIN</button>' : ''}<button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="pinSave">Guardar</button></div>`);
  $('#pinSave').onclick = async () => {
    const a = $('#pin1').value, b = $('#pin2').value;
    if (!/^\d{4,8}$/.test(a)) return toast('El PIN debe tener de 4 a 8 cifras');
    if (a !== b) return toast('Los PIN no coinciden');
    const {hash, salt} = await hashPin(a); S.settings.pinHash = hash; S.settings.pinSalt = salt;
    await commit('PIN activado');
  };
  if (has) $('#pinOff').onclick = async () => {
    if (!confirm('¿Quitar el PIN de acceso?')) return;
    S.settings.pinHash = null; S.settings.pinSalt = null; await commit('PIN desactivado');
  };
}
let hiddenAt = 0, locked = false;
function showLock(){
  locked = true;
  const el = $('#lock');
  el.innerHTML = `<div class="lock-box"><div class="lock-logo">💶</div><h2>Mis Cuentas</h2>
    <input id="pinIn" type="password" inputmode="numeric" autocomplete="off" placeholder="PIN">
    <button class="btn primary block" id="pinBtn">Desbloquear</button><p id="pinErr" class="err"></p></div>`;
  el.classList.remove('hidden');
  const tryIt = async () => {
    const {hash} = await hashPin($('#pinIn').value, S.settings.pinSalt);
    if (hash === S.settings.pinHash){ el.classList.add('hidden'); el.innerHTML = ''; locked = false; render(); setTimeout(maybeNagBackup, 400); }
    else { $('#pinErr').textContent = 'PIN incorrecto'; $('#pinIn').value = ''; }
  };
  $('#pinBtn').onclick = tryIt;
  $('#pinIn').onkeydown = e => { if (e.key === 'Enter') tryIt(); };
  setTimeout(() => $('#pinIn')?.focus(), 200);
}
document.addEventListener('visibilitychange', () => {
  if (!S) return;
  if (document.hidden){ hiddenAt = Date.now(); if (S.settings.pinHash) $('#privacy').classList.remove('hidden'); }
  else {
    $('#privacy').classList.add('hidden');
    if (S.settings.pinHash && !locked && hiddenAt && Date.now() - hiddenAt > 60000){ closeSheet(); showLock(); }
    else if (!locked) render(); // refresca fechas si cambia el día
  }
});

/* ---------- Ficheros: guardar / compartir ---------- */
function offerFile(file, title, text, onDone){
  const canShare = !!(navigator.canShare && navigator.canShare({files:[file]}));
  openSheet(`<h2>${title}</h2><p class="help">${text}</p>
    ${canShare ? `<button class="btn primary block" id="fShare">${IS_IOS ? 'Guardar en Archivos / Compartir' : 'Guardar / Compartir (Drive, correo…)'}</button>` : ''}
    <button class="btn block" id="fDown">Descargar</button>
    <button class="btn block" data-act="closeSheet">Cerrar</button>`);
  if (canShare) $('#fShare').onclick = async () => {
    try { await navigator.share({files:[file], title:file.name}); onDone && onDone(); }
    catch (e){ if (e.name !== 'AbortError') toast('No se pudo compartir: ' + e.message); }
  };
  $('#fDown').onclick = () => {
    const url = URL.createObjectURL(file); const a = document.createElement('a');
    a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000); onDone && onDone();
  };
}

/* ---------- Copias de seguridad ---------- */
function backupSheet(){
  const nPh = S.movements.filter(m => m.hasPhoto).length;
  openSheet(`<h2>Copia de seguridad</h2>
    <p class="help">Se genera un archivo con <b>todos tus datos cifrados</b> con la contraseña que elijas. Guárdalo en ${IS_IOS ? 'iCloud Drive (app Archivos)' : 'Google Drive o en una carpeta del móvil'}. Sin la contraseña no se puede abrir: apúntala en un sitio seguro.</p>
    <label>Contraseña de la copia (mín. 8 caracteres)<input id="bp1" type="password" autocomplete="new-password"></label>
    <label>Repite la contraseña<input id="bp2" type="password" autocomplete="new-password"></label>
    ${nPh ? `<label class="check"><input type="checkbox" id="bPhotos" ${S.settings.backupPhotos !== false ? 'checked' : ''}><span>Incluir las fotos de los tickets (${nPh} fotos, unos ${Math.max(1, Math.round(nPh * 0.08))} MB)</span></label>` : ''}
    <div class="actions"><button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="bGo">Generar copia</button></div>`);
  $('#bGo').onclick = async () => {
    const a = $('#bp1').value, b = $('#bp2').value;
    if (a.length < 8) return toast('Mínimo 8 caracteres'); if (a !== b) return toast('Las contraseñas no coinciden');
    $('#bGo').disabled = true; $('#bGo').textContent = 'Cifrando…';
    const withPh = !!($('#bPhotos') && $('#bPhotos').checked);
    S.settings.backupPhotos = withPh;
    const photos = {};
    if (withPh) for (const m of S.movements) if (m.hasPhoto){ const p = await kvGet('img:' + m.id); if (p) photos[m.id] = p; }
    const payload = await encryptText(JSON.stringify({v:2, state:S, photos}), a);
    const file = new File([JSON.stringify(payload)], `MisCuentas-copia-${today()}.json`, {type:'application/json'});
    offerFile(file, 'Copia lista', IS_IOS ? 'Pulsa el botón y elige <b>Guardar en Archivos</b> → iCloud Drive.' : 'Pulsa el botón y elige <b>Drive</b> (o Descargar para guardarla en el móvil).', async () => {
      S.settings.lastBackup = new Date().toISOString(); await save(); render();
    });
  };
}
function restoreSheet(){
  openSheet(`<h2>Restaurar copia</h2>
    <p class="help">⚠️ Esto <b>sustituye todos los datos actuales</b> por los de la copia. Tu PIN actual se mantiene.</p>
    <label>Archivo de copia<input id="rFile" type="file" accept=".json,application/json"></label>
    <label>Contraseña de la copia<input id="rPass" type="password"></label>
    <p id="rErr" class="err"></p>
    <div class="actions"><button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="rGo">Restaurar</button></div>`);
  $('#rGo').onclick = async () => {
    const f = $('#rFile').files[0]; if (!f) return toast('Elige el archivo');
    try {
      const payload = JSON.parse(await f.text());
      if (payload.app !== 'MisCuentas') throw new Error('El archivo no es una copia de Mis Cuentas');
      let data;
      try { data = JSON.parse(await decryptPayload(payload, $('#rPass').value)); }
      catch { throw new Error('Contraseña incorrecta o archivo dañado'); }
      const st = data.state || data, photos = data.photos || {};
      if (!Array.isArray(st.movements)) throw new Error('Copia no válida');
      const nPh = Object.keys(photos).length;
      if (!confirm(`La copia contiene ${st.movements.length} movimientos y ${st.recurring.length} fijos${nPh ? ` y ${nPh} fotos de tickets` : ''}. ¿Sustituir los datos actuales?`)) return;
      const keep = {pinHash:S.settings.pinHash, pinSalt:S.settings.pinSalt};
      for (const [id, p] of Object.entries(photos)) await kvSet('img:' + id, p);
      S = migrate(st); Object.assign(S.settings, keep);
      await commit('Copia restaurada');
    } catch (e){ $('#rErr').textContent = e.message; }
  };
}

// Aviso al abrir la app si hace más de 14 días de la última copia (una vez al día como máximo)
function maybeNagBackup(){
  if (!S || (!S.movements.length && !S.recurring.length)) return;
  const lb = S.settings.lastBackup, d = lb ? daysBetween(lb.slice(0, 10), today()) : null;
  if (lb && d <= 14) return;
  if (S.settings.backupNag === today()) return;
  S.settings.backupNag = today(); save();
  openSheet(`<h2>💾 Copia de seguridad</h2>
    <p class="help">${lb ? `Han pasado <b>${d} días</b> desde tu última copia.` : 'Aún no has hecho <b>ninguna copia</b>.'} Tus datos solo están en este ${DEVICE}: si se borra la app o cambias de móvil, sin una copia se pierden.</p>
    <div class="actions"><button class="btn" data-act="closeSheet">Más tarde</button><button class="btn primary" data-act="backup">Hacer copia ahora</button></div>`);
}

/* ---------- Exportaciones ---------- */
function csvFor(movs){
  const q = v => { const s = String(v ?? ''); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['Fecha','Tipo','Importe','Concepto','Categoría','Proveedor/Persona','Cuenta','Cuenta destino','Nota','Fijo','Computa'];
  const rows = [...movs].sort((a, b) => a.date.localeCompare(b.date)).map(m => [
    m.date.split('-').reverse().join('/'), KIND_LABEL[m.kind],
    (m.kind === 'gasto' ? '-' : '') + m.amount.toFixed(2).replace('.', ','), m.concept, category(m.categoryId)?.name,
    entity(m.entityId)?.name, accName(account(m.accountId)), accName(account(m.toAccountId)), m.note, m.recurringId ? 'Sí' : '', counts(m) ? 'Sí' : 'No']);
  return '﻿' + [head, ...rows].map(r => r.map(q).join(';')).join('\r\n');
}
function yearsWithData(){ return [...new Set(S.movements.map(m => m.date.slice(0, 4)))].sort(); }
function csvSheet(){
  const ys = yearsWithData();
  if (!ys.length) return toast('Todavía no hay movimientos');
  openSheet(`<h2>Exportar a Excel</h2><label>Periodo<select id="xYear"><option value="">Todos los años</option>${ys.map(y => `<option>${y}</option>`).join('')}</select></label>
    <div class="actions"><button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="xGo">Generar</button></div>`);
  $('#xGo').onclick = () => {
    const y = $('#xYear').value;
    const file = new File([csvFor(y ? S.movements.filter(m => m.date.startsWith(y)) : S.movements)], `MisCuentas-movimientos-${y || 'todos'}.csv`, {type:'text/csv'});
    offerFile(file, 'Archivo listo', 'Se abre directamente con Excel (separador punto y coma, decimales con coma).');
  };
}
function icsExport(){
  const rs = S.recurring.filter(r => r.active && r.kind === 'gasto');
  if (!rs.length) return toast('No hay gastos fijos activos');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const escI = s => String(s).replace(/\\/g, '\\\\').replace(/[,;]/g, m => '\\' + m).replace(/\n/g, '\\n');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MisCuentas//ES', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Pagos fijos'];
  for (const r of rs){
    const start = r.start.replace(/-/g, ''), day = Number(r.start.slice(8));
    // Día 31: "último día del mes" para que no se salte los meses de 30 días
    let rule = `FREQ=MONTHLY;INTERVAL=${r.freq}` + (day === 31 ? ';BYMONTHDAY=-1' : '');
    if (r.end) rule += ';UNTIL=' + r.end.replace(/-/g, '');
    lines.push('BEGIN:VEVENT', `UID:${r.id}@miscuentas`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${start}`,
      `DTEND;VALUE=DATE:${addDays(r.start, 1).replace(/-/g, '')}`, `RRULE:${rule}`,
      `SUMMARY:${escI('💶 ' + r.name + ' – ' + (r.variable ? '≈ ' : '') + money(r.amount))}`,
      `DESCRIPTION:${escI(freqLabel(r.freq) + (entity(r.entityId) ? ' · ' + entity(r.entityId).name : ''))}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escI('Mañana: ' + r.name)}`, 'TRIGGER:-PT15H', 'END:VALARM', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  const file = new File([lines.join('\r\n')], 'MisCuentas-pagos-fijos.ics', {type:'text/calendar'});
  offerFile(file, 'Calendario listo', IS_IOS
    ? `${rs.length} gastos fijos con aviso a las 9:00 del día anterior. Pulsa <b>Descargar</b> y después <b>Añadir todo</b> al calendario. Si cambias los fijos, vuelve a exportarlo (antes borra el calendario anterior para no duplicar).`
    : `${rs.length} gastos fijos con aviso a las 9:00 del día anterior.<br><br><b>Con Google Calendar</b> (la app del móvil no importa archivos): guarda el archivo en Drive o envíatelo por correo y, en un ordenador, entra en <b>calendar.google.com</b> → ⚙️ Configuración → <b>Importar y exportar</b> → elige el archivo → Importar. Los avisos llegarán al móvil.<br><br><b>Con el calendario de Samsung</b>: pulsa Descargar y abre el archivo; te ofrecerá añadir los eventos.<br><br>Si cambias los fijos, vuelve a exportarlo e impórtalo de nuevo.`);
}
function shortcutSheet(){
  const url = location.origin + location.pathname + '#agenda';
  openSheet(`<h2>Resumen diario automático</h2><div class="help">
    <p>Una web no puede enviarse notificaciones programadas a sí misma sin servidor, así que usamos la app <b>Atajos</b> del iPhone (gratis):</p>
    <ol><li>Abre <b>Atajos</b> → pestaña <b>Automatización</b> → <b>+</b> (Nueva automatización).</li>
      <li>Elige <b>Hora del día</b>, pon por ejemplo <b>08:30</b>, <b>Diariamente</b>, y marca <b>Ejecutar inmediatamente</b>.</li>
      <li>Añade la acción <b>Abrir URLs</b> y pega esta dirección:</li></ol>
    <div class="code" id="scUrl">${esc(url)}</div>
    <p>Cada mañana se abrirá Mis Cuentas directamente en el resumen de los próximos 30 días.</p></div>
    <div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button><button class="btn primary" id="scCopy">Copiar dirección</button></div>`);
  $('#scCopy').onclick = async () => { try { await navigator.clipboard.writeText(url); toast('Copiado'); } catch { toast('Mantén pulsado el texto para copiarlo'); } };
}
function archiveSheet(){
  const cy = today().slice(0, 4);
  const ys = yearsWithData().filter(y => y < cy);
  if (!ys.length) return toast('No hay años anteriores que archivar');
  openSheet(`<h2>Archivar y borrar un año</h2>
    <p class="help">Primero se genera un Excel (CSV) con todos los movimientos del año. Después podrás borrarlos de la app para liberar espacio. <b>Haz antes una copia de seguridad completa.</b></p>
    <label>Año<select id="aYear">${ys.map(y => `<option>${y}</option>`).join('')}</select></label>
    <div class="actions"><button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="aGo">Exportar año</button></div>`);
  $('#aGo').onclick = () => {
    const y = $('#aYear').value, list = S.movements.filter(m => m.date.startsWith(y));
    const file = new File([csvFor(list)], `MisCuentas-archivo-${y}.csv`, {type:'text/csv'});
    offerFile(file, `Archivo ${y}`, `${list.length} movimientos. Guárdalo y después pulsa <b>Borrar ${y} de la app</b>.`, () => {
      if ($('#aDel')) return;
      const b = document.createElement('button'); b.className = 'btn danger block'; b.id = 'aDel'; b.textContent = `Borrar ${y} de la app`;
      b.onclick = async () => {
        if (!confirm(`Se borrarán definitivamente ${list.length} movimientos de ${y}. ¿Continuar?`)) return;
        for (const m of S.movements) if (m.hasPhoto && m.date.startsWith(y)) await kvSet('img:' + m.id, null);
        S.movements = S.movements.filter(m => !m.date.startsWith(y));
        S.recurring.forEach(r => r.skipped = r.skipped.filter(d => !d.startsWith(y)));
        await commit(`${y} archivado`);
      };
      $('#sheetCard').appendChild(b);
    });
  };
}

/* ---------- Asignar categorías ---------- */
const ckey = c => (typeof conceptKey === 'function' ? conceptKey(c) : String(c || '').toLowerCase());
function uncatSheet(keepScroll){
  const list = uncategorized().sort((a, b) => b.date.localeCompare(a.date));
  const y = keepScroll ? $('#sheetCard').scrollTop : 0;
  if (!list.length){ openSheet(`<h2>Sin categoría</h2><p class="empty">✅ Todos los movimientos tienen categoría.</p><div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button></div>`); render(); return; }
  const shown = list.slice(0, 200);
  openSheet(`<h2>Sin categoría (${list.length})</h2>
    <p class="help">Elige la categoría de cada movimiento: se guarda al momento y se aplica también a los demás con el mismo concepto. Con <b>⊘</b> lo marcas para que no compute en los totales (transferencias entre tus cuentas, reembolsos…).</p>
    <div class="list">${shown.map(m => `<div class="item" style="display:block">
      <div style="display:flex;gap:8px;align-items:flex-start"><div class="item-main"><div class="item-title" style="white-space:normal">${esc(m.concept || KIND_LABEL[m.kind])}</div>
        <div class="item-sub">${fmtDate(m.date)}${m.accountId ? ' · ' + esc(accName(account(m.accountId))) : ''}${m.excl ? ' · ⊘ no computa' : ''}</div></div>
        <div class="item-end ${clsOf(m.kind)}">${signOf(m.kind)}${money(m.amount)}</div>
        ${m.kind !== 'traspaso' ? `<button class="mini ${m.excl ? '' : 'ghost'} ucEx" data-id="${m.id}" title="No computar">⊘</button>` : ''}</div>
      <select class="imp-cat ucCat" data-id="${m.id}" data-kind="${m.kind === 'ingreso' ? 'ingreso' : 'gasto'}">${catOpts(m.kind === 'ingreso' ? 'ingreso' : 'gasto', '')}</select></div>`).join('')}</div>
    ${list.length > shown.length ? `<p class="help">Se muestran los 200 más recientes. Al asignar categorías irán apareciendo los demás.</p>` : ''}
    <div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button></div>`);
  $('#sheetCard').scrollTop = y;
  document.querySelectorAll('.ucCat').forEach(sel => sel.addEventListener('change', async () => {
    if (!sel.value || sel.value === '__newcat') return;
    const m = S.movements.find(x => x.id === sel.dataset.id); if (!m) return;
    m.categoryId = sel.value;
    const k = ckey(m.concept);
    const same = k ? uncategorized().filter(o => o.kind === m.kind && ckey(o.concept) === k) : [];
    same.forEach(o => o.categoryId = sel.value);
    await save();
    toast(same.length ? `Asignada también a ${same.length} con el mismo concepto` : 'Categoría asignada');
    uncatSheet(true);
  }));
  document.querySelectorAll('.ucEx').forEach(b => b.onclick = async () => {
    const m = S.movements.find(x => x.id === b.dataset.id); if (!m) return;
    if (m.excl) delete m.excl; else m.excl = true;
    await save(); toast(m.excl ? 'No computará en los totales' : 'Vuelve a computar'); uncatSheet(true);
  });
}
function catMonthSheet(catName){
  if (catName === 'Sin categoría') return uncatSheet();
  const list = monthMovs(curMonth).filter(m => isGastoCalc(m) && (category(m.categoryId)?.name || 'Sin categoría') === catName).sort((a, b) => b.date.localeCompare(a.date));
  openSheet(`<h2>${esc(catName)}</h2><p class="muted" style="margin-top:-6px">${monthLabel(curMonth)} · ${money(list.reduce((s, m) => s + m.amount, 0))}</p>
    <div class="list">${list.map(movRow).join('')}</div><div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button></div>`);
}
// Crear una categoría nueva desde cualquier desplegable de categorías
document.addEventListener('change', async e => {
  const sel = e.target;
  if (sel.tagName !== 'SELECT' || sel.value !== '__newcat') return;
  e.stopImmediatePropagation();
  const kind = sel.dataset.kind || 'gasto';
  const name = (prompt(`Nombre de la nueva categoría de ${kind === 'ingreso' ? 'ingresos' : 'gastos'}:`) || '').trim();
  if (!name){ sel.value = ''; return; }
  let c = S.categories.find(x => x.kind === kind && x.name.toLowerCase() === name.toLowerCase());
  if (!c){ c = {id:uid(), name, kind}; S.categories.push(c); await save(); }
  document.querySelectorAll(`select[data-kind="${kind}"]`).forEach(s => {
    if (![...s.options].some(o => o.value === c.id)){ const o = new Option(c.name, c.id); s.insertBefore(o, s.querySelector('option[value="__newcat"]')); }
  });
  sel.value = c.id;
  sel.dispatchEvent(new Event('change', {bubbles:true}));
  toast(`Categoría "${c.name}" creada`);
}, true);

/* ---------- Acciones (delegación de eventos) ---------- */
const ACTIONS = {
  pay:d => payForm(d.id, d.date),
  skip:async d => { const r = S.recurring.find(x => x.id === d.id); if (!r || !confirm(`¿Omitir "${r.name}" del ${fmtDate(d.date)}? No se registrará ningún movimiento.`)) return; r.skipped.push(d.date); await save(); render(); toast('Omitido'); },
  editMov:d => movForm(S.movements.find(m => m.id === d.id)),
  editRec:d => recForm(S.recurring.find(r => r.id === d.id)),
  month:d => { if (d.target === 'inicio') curMonth = shiftMonth(curMonth, +d.delta); else movMonth = shiftMonth(movMonth, +d.delta); render(); },
  monthToday:d => { if (d.target === 'inicio') curMonth = today().slice(0, 7); else movMonth = today().slice(0, 7); render(); },
  entities:entitiesSheet, newEnt:() => entForm(), editEnt:d => entForm(S.entities.find(e => e.id === d.id)),
  categories:categoriesSheet, newCat:() => catForm(), editCat:d => catForm(S.categories.find(c => c.id === d.id)),
  accDetail:d => accDetail(d.id), accEdit:d => accForm(account(d.id)), accAdjust:d => accAdjust(d.id),
  sortToggle:() => { sortMode = !sortMode; render(); },
  moveBank:async d => { if (moveInList(banks().filter(b => bankAccounts(b.id).length), d.id, +d.dir)){ await save(); render(); } },
  moveAcc:async d => { const a = account(d.id); if (a && moveInList(bankAccounts(a.bankId), d.id, +d.dir)){ await save(); render(); } },
  uncat:() => uncatSheet(), catMonth:d => catMonthSheet(d.cat),
  install:doInstall,
  pin:pinSheet, backup:backupSheet, restore:restoreSheet, csv:csvSheet, ics:icsExport, shortcut:shortcutSheet, archive:archiveSheet,
  closeSheet
};
function onAction(e){
  if (e.target.closest('input,select,label.switch')) return;
  const el = e.target.closest('[data-act]'); if (!el) return;
  e.stopPropagation();
  const fn = ACTIONS[el.dataset.act]; if (fn) fn(el.dataset);
}

/* ---------- Instalación (Android) y comprobación de versión ---------- */
let installPrompt = null, newVersion = '';
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; if (route === 'ajustes') render(); });
async function doInstall(){
  if (!installPrompt) return toast('Usa el menú ⋮ de Chrome → Instalar aplicación');
  installPrompt.prompt();
  try { await installPrompt.userChoice; } catch {}
  installPrompt = null; render();
}
async function checkVersion(){
  try {
    const r = await fetch('app.js?v=' + Date.now(), {cache:'no-store'});
    const m = (await r.text()).match(/APP_VERSION = '([\d.]+)'/);
    if (m && m[1] !== APP_VERSION){
      newVersion = m[1];
      toast(`Hay una versión nueva (v${newVersion}): cierra y vuelve a abrir la app`);
      if (route === 'ajustes') render();
    }
  } catch {}
}

/* ---------- Arranque ---------- */
async function init(){
  try {
    S = await kvGet('state');
    if (!S){ S = defaultState(); await save(); }
    migrate(S);
  } catch (e){
    document.body.innerHTML = `<p style="padding:40px">No se pudo abrir el almacenamiento local: ${esc(e.message)}</p>`; return;
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', {updateViaCache:'none'}).then(reg => reg.update()).catch(() => {});
  setTimeout(checkVersion, 3000);

  $('#view').addEventListener('click', onAction);
  $('#sheetCard').addEventListener('click', onAction);
  $('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
  $('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) go(b.dataset.route); });
  $('#addBtn').addEventListener('click', () => route === 'fijos' ? recForm() : route === 'cuentas' ? accForm() : movForm());
  $('#view').addEventListener('input', e => {
    if (e.target.id === 'movSearch'){ movSearch = e.target.value; $('#movList').innerHTML = movListHtml(); }
  });
  $('#view').addEventListener('change', async e => {
    if (e.target.id === 'swProrrateo'){ S.settings.prorrateo = e.target.checked; await save(); toast(e.target.checked ? 'Vista prorrateada activada' : 'Vista prorrateada oculta'); }
  });
  window.addEventListener('hashchange', () => { const r = location.hash.slice(1); if (TITLES[r] && r !== route){ route = r; render(); } });

  const r = location.hash.slice(1); if (TITLES[r]) route = r;
  render();
  if (S.settings.pinHash) showLock(); else setTimeout(maybeNagBackup, 600);
}
init();
