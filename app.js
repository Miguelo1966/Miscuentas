'use strict';
/* =========================================================
   Mis Cuentas — Fase 1
   App personal de ingresos y gastos. Todos los datos se
   guardan SOLO en este dispositivo (IndexedDB).
   ========================================================= */
const APP_VERSION = '1.0.0';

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
    schema:1,
    settings:{prorrateo:true, pinHash:null, pinSalt:null, lastBackup:null},
    entities:[ent('Kutxabank','banco'), ent('Santander','banco'), ent('CaixaBank','banco'), ent('Caja Laboral','banco'),
              ent('Iberdrola','proveedor'), ent('Naturgas','proveedor'), ent('Movistar','proveedor')],
    categories:[
      ...['Vivienda','Suministros (luz, gas, agua)','Comunicaciones','Seguros','Comida','Droguería','Ropa','Electrodomésticos',
          'Transporte','Salud','Ocio','Impuestos y tasas','Préstamos','Otros gastos'].map(n => cat(n, 'gasto')),
      ...['Nómina','Devolución de préstamos','Otros ingresos'].map(n => cat(n, 'ingreso'))
    ],
    recurring:[],
    movements:[]
  };
}
function migrate(st){
  st.settings = Object.assign({prorrateo:true, pinHash:null, pinSalt:null, lastBackup:null}, st.settings || {});
  ['entities','categories','recurring','movements'].forEach(k => { if (!Array.isArray(st[k])) st[k] = []; });
  st.recurring.forEach(r => { if (!Array.isArray(r.skipped)) r.skipped = []; });
  return st;
}
async function save(){ await kvSet('state', S); }
const entity = id => S.entities.find(e => e.id === id);
const category = id => S.categories.find(c => c.id === id);
const banks = () => S.entities.filter(e => e.type === 'banco').sort(byName);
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
const total = (arr, kind) => arr.filter(m => m.kind === kind).reduce((a, m) => a + m.amount, 0);
const occAmount = list => list.reduce((a, o) => a + o.r.amount, 0);
function personBalance(eid){
  // >0: te debe dinero; <0: le debes tú
  return S.movements.filter(m => m.entityId === eid).reduce((a, m) => a + (m.kind === 'gasto' ? m.amount : -m.amount), 0);
}

/* ---------- Navegación ---------- */
const TITLES = {inicio:'Inicio', agenda:'Próximos 30 días', movimientos:'Movimientos', fijos:'Fijos', ajustes:'Ajustes'};
let route = 'inicio';
let curMonth = today().slice(0, 7);
let movMonth = curMonth;
let movSearch = '';
function go(r){ route = r; if (location.hash !== '#' + r) history.replaceState(null, '', '#' + r); render(); window.scrollTo(0, 0); }
function render(){
  $('#title').textContent = TITLES[route];
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.route === route));
  $('#addBtn').style.visibility = route === 'ajustes' ? 'hidden' : 'visible';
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
function occRow(o){
  const r = o.r, ent = entity(r.entityId);
  const est = r.variable && !o.paid;
  const amt = o.paid ? o.paid.amount : r.amount;
  return `<div class="item" data-act="editRec" data-id="${r.id}">
    <div class="item-main"><div class="item-title">${esc(r.name)}</div>
      <div class="item-sub">${fmtDate(o.date)}${ent ? ' · ' + esc(ent.name) : ''}${est ? ' · estimado' : ''}</div></div>
    <div class="item-end"><div class="${r.kind === 'gasto' ? 'neg' : 'pos'}">${est ? '≈ ' : ''}${r.kind === 'gasto' ? '−' : '+'}${money(amt)}</div>
      ${o.paid ? '<span class="badge ok">Registrado</span>' :
        `<div class="mini-actions"><button class="mini" data-act="pay" data-id="${r.id}" data-date="${o.date}">${r.kind === 'gasto' ? 'Pagado' : 'Cobrado'}</button>
         <button class="mini ghost" data-act="skip" data-id="${r.id}" data-date="${o.date}">Omitir</button></div>`}
    </div></div>`;
}
function movRow(m){
  const c = category(m.categoryId), e = entity(m.entityId), a = entity(m.accountId);
  const title = m.concept || (c ? c.name : (m.kind === 'gasto' ? 'Gasto' : 'Ingreso'));
  const sub = [fmtDate(m.date), c && m.concept ? c.name : '', e ? e.name : '', a ? a.name : '', m.recurringId ? '🔁' : ''].filter(Boolean).map(esc).join(' · ');
  return `<div class="item" data-act="editMov" data-id="${m.id}">
    <div class="item-main"><div class="item-title">${esc(title)}</div><div class="item-sub">${sub}</div></div>
    <div class="item-end ${m.kind === 'gasto' ? 'neg' : 'pos'}">${m.kind === 'gasto' ? '−' : '+'}${money(m.amount)}</div></div>`;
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
      const punt = ms.filter(x => x.kind === 'gasto' && !x.recurringId).reduce((a, x) => a + x.amount, 0);
      h += `<div class="card"><h3>Vista prorrateada</h3>
        <div class="row"><span>Gastos fijos prorrateados</span><span>${money(fx)}</span></div>
        <div class="row"><span>Gastos puntuales del mes</span><span>${money(punt)}</span></div>
        <div class="row"><span>Coste real mensual</span><b class="neg">${money(fx + punt)}</b></div></div>`;
    }
    const od = overdue();
    if (od.length) h += `<h3 class="sec">Vencidos sin registrar (${od.length})</h3><div class="list">${od.map(occRow).join('')}</div>`;
    const nx = agenda(t, addDays(t, 7)).filter(o => !o.skipped);
    h += `<h3 class="sec">Próximos 7 días</h3>` + (nx.length ? `<div class="list">${nx.map(occRow).join('')}</div>` : `<p class="empty">Nada previsto.</p>`);
    const byCat = {};
    ms.filter(x => x.kind === 'gasto').forEach(x => { const k = category(x.categoryId)?.name || 'Sin categoría'; byCat[k] = (byCat[k] || 0) + x.amount; });
    const rows = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    if (rows.length){
      const max = rows[0][1];
      h += `<h3 class="sec">Gasto por categoría</h3><div class="card">` + rows.map(([k, v]) =>
        `<div class="barrow"><div class="row"><span>${esc(k)}</span><span>${money(v)}</span></div><div class="bar" style="width:${Math.max(3, v / max * 100)}%"></div></div>`).join('') + `</div>`;
    }
    if (!S.recurring.length && !S.movements.length)
      h += `<div class="card help"><b>Primeros pasos</b><ol>
        <li>Revisa tus <b>bancos, proveedores y personas</b> en Ajustes → Entidades.</li>
        <li>Da de alta tus <b>ingresos y gastos fijos</b> en la pestaña Fijos.</li>
        <li>Apunta los gastos puntuales con el botón <b>+</b>.</li>
        <li>Pon un <b>PIN</b> y haz tu primera <b>copia de seguridad</b> en Ajustes.</li></ol></div>`;
    return h;
  },

  agenda(){
    const t = today(), end = addDays(t, 30);
    const list = agenda(t, end).filter(o => !o.skipped);
    const pend = list.filter(o => !o.paid);
    const g = occAmount(pend.filter(o => o.r.kind === 'gasto')), i = occAmount(pend.filter(o => o.r.kind === 'ingreso'));
    let h = `<div class="cards"><div class="card stat"><span>Pagos previstos</span><b class="neg">${money(g)}</b></div>
             <div class="card stat"><span>Cobros previstos</span><b class="pos">${money(i)}</b></div></div>`;
    h += `<p class="muted" style="margin:0 4px 8px;font-size:14px">Del ${fmtDate(t)} al ${fmtDate(end)} · ${pend.length} pendientes</p>`;
    const od = overdue();
    if (od.length) h += `<h3 class="sec">Vencidos sin registrar (${od.length})</h3><div class="list">${od.map(occRow).join('')}</div>`;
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
    let h = monthNav('movimientos', movMonth);
    h += `<div class="cards"><div class="card stat"><span>Ingresos</span><b class="pos">${money(total(ms, 'ingreso'))}</b></div>
          <div class="card stat"><span>Gastos</span><b class="neg">${money(total(ms, 'gasto'))}</b></div></div>`;
    h += `<input class="search" id="movSearch" type="search" placeholder="Buscar concepto, categoría, entidad…" value="${esc(movSearch)}">`;
    return h + `<div id="movList">${movListHtml()}</div>`;
  },

  fijos(){
    const t = today();
    const sec = kind => {
      const rs = S.recurring.filter(r => r.kind === kind).sort((a, b) => (b.active - a.active) || byName(a, b));
      if (!rs.length) return `<p class="empty">Sin ${kind === 'gasto' ? 'gastos' : 'ingresos'} fijos. Pulsa + para añadir.</p>`;
      return `<div class="list">` + rs.map(r => {
        const nx = nextOccurrence(r), ent = entity(r.entityId);
        return `<div class="item ${r.active ? '' : 'off'}" data-act="editRec" data-id="${r.id}">
          <div class="item-main"><div class="item-title">${esc(r.name)}</div>
          <div class="item-sub">${freqLabel(r.freq)}${ent ? ' · ' + esc(ent.name) : ''}${!r.active ? ' · inactivo' : nx ? ' · próximo ' + fmtDate(nx) : ' · finalizado'}</div></div>
          <div class="item-end"><div class="${kind === 'gasto' ? 'neg' : 'pos'}">${r.variable ? '≈ ' : ''}${money(r.amount)}</div>
          ${S.settings.prorrateo && r.freq > 1 ? `<div class="small">${money(r.amount / r.freq)}/mes</div>` : ''}</div></div>`;
      }).join('') + `</div>`;
    };
    const yearG = S.recurring.filter(r => r.active && r.kind === 'gasto').reduce((a, r) => a + r.amount * 12 / r.freq, 0);
    let h = `<div class="card"><div class="row"><span>Gastos fijos al año</span><b class="neg">${money(yearG)}</b></div>`;
    if (S.settings.prorrateo) h += `<div class="row sub"><span>Prorrateado al mes</span><span>${money(proratedMonthly('gasto'))}</span></div>
      <div class="row sub"><span>Ingresos fijos prorrateados al mes</span><span>${money(proratedMonthly('ingreso'))}</span></div>`;
    h += `</div>`;
    return h + `<h3 class="sec">Gastos fijos</h3>${sec('gasto')}<h3 class="sec">Ingresos fijos</h3>${sec('ingreso')}`;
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
      <h3 class="sec">Exportar y recordatorios</h3><div class="list menu">
        ${item('csv', 'Exportar movimientos a Excel (CSV)')}
        ${item('ics', 'Añadir fijos al Calendario del iPhone', 'Avisos del sistema el día antes de cada pago')}
        ${item('shortcut', 'Resumen diario automático', 'Abrir el resumen de 30 días cada mañana con Atajos')}</div>
      <h3 class="sec">Espacio</h3><div class="list menu">
        ${item('archive', 'Archivar y borrar un año', `${S.movements.length} movimientos guardados`)}</div>
      <p class="muted" style="text-align:center;font-size:13px;margin-top:24px">Mis Cuentas v${APP_VERSION} · Datos guardados solo en este dispositivo</p>`;
  }
};

function movListHtml(){
  const q = movSearch.trim().toLowerCase();
  let ms = monthMovs(movMonth);
  if (q) ms = ms.filter(m => [m.concept, m.note, category(m.categoryId)?.name, entity(m.entityId)?.name, entity(m.accountId)?.name, String(m.amount).replace('.', ',')]
    .some(x => (x || '').toLowerCase().includes(q)));
  ms.sort((a, b) => b.date.localeCompare(a.date));
  return ms.length ? `<div class="list">${ms.map(movRow).join('')}</div>` : `<p class="empty">No hay movimientos${q ? ' que coincidan' : ' este mes'}.</p>`;
}

/* ---------- Hoja inferior / avisos ---------- */
function openSheet(html){ $('#sheetCard').innerHTML = html; $('#sheet').classList.remove('hidden'); $('#sheetCard').scrollTop = 0; }
function closeSheet(){ $('#sheet').classList.add('hidden'); $('#sheetCard').innerHTML = ''; }
let toastTimer;
function toast(msg){ const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 2200); }
const opts = (list, sel, empty) => (empty !== undefined ? `<option value="">${esc(empty)}</option>` : '') +
  list.map(x => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
const segHtml = (id, kind) => `<div class="seg" id="${id}">${['gasto', 'ingreso'].map(k => `<button type="button" data-k="${k}" class="${kind === k ? 'on' : ''}">${k === 'gasto' ? 'Gasto' : 'Ingreso'}</button>`).join('')}</div>`;
function bindSeg(id, onChange){
  $('#' + id).onclick = e => { const b = e.target.closest('button'); if (!b) return; [...$('#' + id).children].forEach(x => x.classList.toggle('on', x === b)); onChange(b.dataset.k); };
}
async function commit(msg){ await save(); closeSheet(); render(); if (msg) toast(msg); }

/* ---------- Formularios ---------- */
function movForm(m){
  const isNew = !m;
  m = m || {kind:'gasto', amount:'', date:today(), concept:'', categoryId:'', entityId:'', accountId:'', note:''};
  let kind = m.kind;
  openSheet(`<h2>${isNew ? 'Nuevo movimiento' : 'Editar movimiento'}</h2>
    ${segHtml('fKind', kind)}
    <label>Importe (€)<input id="fAmount" inputmode="decimal" value="${m.amount !== '' ? numES(m.amount) : ''}" placeholder="0,00"></label>
    <label>Fecha<input id="fDate" type="date" value="${m.date}"></label>
    <label>Concepto<input id="fConcept" value="${esc(m.concept)}" placeholder="p. ej. Compra Mercadona"></label>
    <label>Categoría<select id="fCat">${opts(cats(kind), m.categoryId, '— Sin categoría —')}</select></label>
    <label>Proveedor / persona<select id="fEnt">${opts(others(), m.entityId, '— Ninguno —')}</select></label>
    <label>Cuenta / banco<select id="fAcc">${opts(banks(), m.accountId, '— Ninguna —')}</select></label>
    <label>Nota<input id="fNote" value="${esc(m.note)}"></label>
    ${m.recurringId ? `<p class="help">Registro de un fijo (vencimiento ${fmtDate(m.dueDate)}). Si lo eliminas, volverá a aparecer como pendiente.</p>` : ''}
    <div class="actions">${!isNew ? '<button class="btn danger" id="fDel">Eliminar</button>' : ''}<button class="btn" id="fCancel">Cancelar</button><button class="btn primary" id="fSave">Guardar</button></div>`);
  bindSeg('fKind', k => { kind = k; $('#fCat').innerHTML = opts(cats(kind), '', '— Sin categoría —'); });
  $('#fCancel').onclick = closeSheet;
  $('#fSave').onclick = async () => {
    const amount = parseAmount($('#fAmount').value);
    if (!amount || amount <= 0) return toast('Introduce un importe válido');
    const date = $('#fDate').value; if (!date) return toast('Introduce la fecha');
    Object.assign(m, {kind, amount, date, concept:$('#fConcept').value.trim(), categoryId:$('#fCat').value,
      entityId:$('#fEnt').value, accountId:$('#fAcc').value, note:$('#fNote').value.trim()});
    if (isNew){ m.id = uid(); S.movements.push(m); }
    await commit('Guardado');
  };
  if (!isNew) $('#fDel').onclick = async () => {
    if (!confirm('¿Eliminar este movimiento?')) return;
    S.movements = S.movements.filter(x => x.id !== m.id); await commit('Eliminado');
  };
}

function recForm(r){
  const isNew = !r;
  r = r || {kind:'gasto', name:'', amount:'', variable:false, freq:1, start:today(), end:'', categoryId:'', entityId:'', accountId:'', active:true, skipped:[]};
  let kind = r.kind;
  const std = FREQS.some(f => f[0] === r.freq);
  openSheet(`<h2>${isNew ? 'Nuevo fijo' : 'Editar fijo'}</h2>
    ${segHtml('rKind', kind)}
    <label>Nombre<input id="rName" value="${esc(r.name)}" placeholder="p. ej. Luz, Seguro coche, Nómina"></label>
    <label>Importe ${'estimado'} (€)<input id="rAmount" inputmode="decimal" value="${r.amount !== '' ? numES(r.amount) : ''}" placeholder="0,00"></label>
    <label class="check"><input type="checkbox" id="rVar" ${r.variable ? 'checked' : ''}> El importe varía (se confirma al pagar)</label>
    <label>Periodicidad<select id="rFreq">${FREQS.map(f => `<option value="${f[0]}" ${std && f[0] === r.freq ? 'selected' : ''}>${f[1]}</option>`).join('')}
      <option value="0" ${!std ? 'selected' : ''}>Cada N meses…</option></select></label>
    <label id="rNWrap" class="${std ? 'hidden' : ''}">Número de meses<input id="rN" inputmode="numeric" value="${!std ? r.freq : ''}" placeholder="p. ej. 18"></label>
    <label>Fecha del próximo (o primer) cargo<input id="rStart" type="date" value="${r.start}"></label>
    <label>Fecha de fin (opcional)<input id="rEnd" type="date" value="${r.end || ''}"></label>
    <label>Categoría<select id="rCat">${opts(cats(kind), r.categoryId, '— Sin categoría —')}</select></label>
    <label>Proveedor / persona<select id="rEnt">${opts(others(), r.entityId, '— Ninguno —')}</select></label>
    <label>Cuenta de cargo / abono<select id="rAcc">${opts(banks(), r.accountId, '— Ninguna —')}</select></label>
    <label class="check"><input type="checkbox" id="rActive" ${r.active ? 'checked' : ''}> Activo</label>
    <div class="actions">${!isNew ? '<button class="btn danger" id="rDel">Eliminar</button>' : ''}<button class="btn" id="rCancel">Cancelar</button><button class="btn primary" id="rSave">Guardar</button></div>`);
  bindSeg('rKind', k => { kind = k; $('#rCat').innerHTML = opts(cats(kind), '', '— Sin categoría —'); });
  $('#rFreq').onchange = () => $('#rNWrap').classList.toggle('hidden', $('#rFreq').value !== '0');
  $('#rCancel').onclick = closeSheet;
  $('#rSave').onclick = async () => {
    const name = $('#rName').value.trim(); if (!name) return toast('Pon un nombre');
    const amount = parseAmount($('#rAmount').value); if (!amount || amount <= 0) return toast('Introduce un importe válido');
    let freq = Number($('#rFreq').value);
    if (freq === 0){ freq = parseInt($('#rN').value, 10); if (!freq || freq < 1 || freq > 120) return toast('Número de meses no válido'); }
    const start = $('#rStart').value; if (!start) return toast('Indica la fecha del cargo');
    const end = $('#rEnd').value; if (end && end < start) return toast('La fecha de fin es anterior al inicio');
    Object.assign(r, {kind, name, amount, variable:$('#rVar').checked, freq, start, end, categoryId:$('#rCat').value,
      entityId:$('#rEnt').value, accountId:$('#rAcc').value, active:$('#rActive').checked});
    if (isNew){ r.id = uid(); S.recurring.push(r); }
    await commit('Guardado');
  };
  if (!isNew) $('#rDel').onclick = async () => {
    if (!confirm('¿Eliminar este fijo? Los pagos ya registrados se conservan como movimientos normales.')) return;
    S.recurring = S.recurring.filter(x => x.id !== r.id);
    S.movements.forEach(m => { if (m.recurringId === r.id){ delete m.recurringId; delete m.dueDate; } });
    await commit('Eliminado');
  };
}

function payForm(rid, due){
  const r = S.recurring.find(x => x.id === rid); if (!r) return;
  const t = today();
  openSheet(`<h2>${r.kind === 'gasto' ? 'Registrar pago' : 'Registrar cobro'}</h2>
    <p class="muted">${esc(r.name)} · vencimiento ${fmtDate(due)}</p>
    <label>Importe ${r.variable ? 'real' : ''} (€)<input id="pAmount" inputmode="decimal" value="${numES(r.amount)}"></label>
    <label>Fecha<input id="pDate" type="date" value="${due > t ? t : due}"></label>
    <label>Cuenta<select id="pAcc">${opts(banks(), r.accountId, '— Ninguna —')}</select></label>
    <div class="actions"><button class="btn" id="pCancel">Cancelar</button><button class="btn primary" id="pSave">Guardar</button></div>`);
  if (r.variable) setTimeout(() => { const i = $('#pAmount'); i.focus(); i.select(); }, 150);
  $('#pCancel').onclick = closeSheet;
  $('#pSave').onclick = async () => {
    const amount = parseAmount($('#pAmount').value); if (!amount || amount <= 0) return toast('Importe no válido');
    S.movements.push({id:uid(), kind:r.kind, amount, date:$('#pDate').value || due, concept:r.name, categoryId:r.categoryId,
      entityId:r.entityId, accountId:$('#pAcc').value, note:'', recurringId:r.id, dueDate:due});
    await commit('Registrado');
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
      if (type === 'persona'){ const b = personBalance(e.id);
        end = b > 0.004 ? `<span class="pos">Te debe ${money(b)}</span>` : b < -0.004 ? `<span class="neg">Le debes ${money(-b)}</span>` : '<span class="muted">Saldado</span>'; }
      return `<div class="item" data-act="editEnt" data-id="${e.id}"><div class="item-main"><div class="item-title">${esc(e.name)}</div>${e.note ? `<div class="item-sub">${esc(e.note)}</div>` : ''}</div>${end}</div>`;
    }).join('') + `</div>` : `<p class="empty" style="padding:6px">Ninguna</p>`;
  }
  h += `<p class="help">Préstamos a personas: registra el dinero que prestas como <b>gasto</b> y lo que te devuelven como <b>ingreso</b>, eligiendo a la persona. La app calcula el saldo pendiente.</p>`;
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
    Object.assign(e, {name, type:$('#eType').value, note:$('#eNote').value.trim()});
    if (isNew){ e.id = uid(); S.entities.push(e); }
    await save(); render(); entitiesSheet(); toast('Guardado');
  };
  if (!isNew) $('#eDel').onclick = async () => {
    const used = S.movements.some(m => m.entityId === e.id || m.accountId === e.id) || S.recurring.some(r => r.entityId === e.id || r.accountId === e.id);
    if (!confirm(used ? 'Esta entidad está en uso. Si la eliminas, esos registros quedarán sin entidad. ¿Continuar?' : '¿Eliminar esta entidad?')) return;
    S.entities = S.entities.filter(x => x.id !== e.id);
    await save(); render(); entitiesSheet();
  };
}
function categoriesSheet(){
  let h = `<h2>Categorías</h2>`;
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
    if (hash === S.settings.pinHash){ el.classList.add('hidden'); el.innerHTML = ''; locked = false; render(); }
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
    ${canShare ? '<button class="btn primary block" id="fShare">Guardar en Archivos / Compartir</button>' : ''}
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
  openSheet(`<h2>Copia de seguridad</h2>
    <p class="help">Se genera un archivo con <b>todos tus datos cifrados</b> con la contraseña que elijas. Guárdalo en iCloud Drive (app Archivos). Sin la contraseña no se puede abrir: apúntala en un sitio seguro.</p>
    <label>Contraseña de la copia (mín. 8 caracteres)<input id="bp1" type="password" autocomplete="new-password"></label>
    <label>Repite la contraseña<input id="bp2" type="password" autocomplete="new-password"></label>
    <div class="actions"><button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="bGo">Generar copia</button></div>`);
  $('#bGo').onclick = async () => {
    const a = $('#bp1').value, b = $('#bp2').value;
    if (a.length < 8) return toast('Mínimo 8 caracteres'); if (a !== b) return toast('Las contraseñas no coinciden');
    $('#bGo').disabled = true; $('#bGo').textContent = 'Cifrando…';
    const payload = await encryptText(JSON.stringify(S), a);
    const file = new File([JSON.stringify(payload)], `MisCuentas-copia-${today()}.json`, {type:'application/json'});
    offerFile(file, 'Copia lista', 'Pulsa el botón y elige <b>Guardar en Archivos</b> → iCloud Drive.', async () => {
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
      if (!Array.isArray(data.movements)) throw new Error('Copia no válida');
      if (!confirm(`La copia contiene ${data.movements.length} movimientos y ${data.recurring.length} fijos. ¿Sustituir los datos actuales?`)) return;
      const keep = {pinHash:S.settings.pinHash, pinSalt:S.settings.pinSalt};
      S = migrate(data); Object.assign(S.settings, keep);
      await commit('Copia restaurada');
    } catch (e){ $('#rErr').textContent = e.message; }
  };
}

/* ---------- Exportaciones ---------- */
function csvFor(movs){
  const q = v => { const s = String(v ?? ''); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['Fecha','Tipo','Importe','Concepto','Categoría','Proveedor/Persona','Cuenta','Nota','Fijo'];
  const rows = [...movs].sort((a, b) => a.date.localeCompare(b.date)).map(m => [
    m.date.split('-').reverse().join('/'), m.kind === 'gasto' ? 'Gasto' : 'Ingreso',
    (m.kind === 'gasto' ? '-' : '') + m.amount.toFixed(2).replace('.', ','), m.concept, category(m.categoryId)?.name,
    entity(m.entityId)?.name, entity(m.accountId)?.name, m.note, m.recurringId ? 'Sí' : '']);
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
  offerFile(file, 'Calendario listo', `${rs.length} gastos fijos con aviso a las 9:00 del día anterior. Pulsa <b>Descargar</b> y después <b>Añadir todo</b> al calendario. Si cambias los fijos, vuelve a exportarlo (antes borra el calendario anterior para no duplicar).`);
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
        S.movements = S.movements.filter(m => !m.date.startsWith(y));
        S.recurring.forEach(r => r.skipped = r.skipped.filter(d => !d.startsWith(y)));
        await commit(`${y} archivado`);
      };
      $('#sheetCard').appendChild(b);
    });
  };
}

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
  pin:pinSheet, backup:backupSheet, restore:restoreSheet, csv:csvSheet, ics:icsExport, shortcut:shortcutSheet, archive:archiveSheet,
  closeSheet
};
function onAction(e){
  if (e.target.closest('input,select,label.switch')) return;
  const el = e.target.closest('[data-act]'); if (!el) return;
  e.stopPropagation();
  const fn = ACTIONS[el.dataset.act]; if (fn) fn(el.dataset);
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
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  $('#view').addEventListener('click', onAction);
  $('#sheetCard').addEventListener('click', onAction);
  $('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
  $('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) go(b.dataset.route); });
  $('#addBtn').addEventListener('click', () => route === 'fijos' ? recForm() : movForm());
  $('#view').addEventListener('input', e => {
    if (e.target.id === 'movSearch'){ movSearch = e.target.value; $('#movList').innerHTML = movListHtml(); }
  });
  $('#view').addEventListener('change', async e => {
    if (e.target.id === 'swProrrateo'){ S.settings.prorrateo = e.target.checked; await save(); toast(e.target.checked ? 'Vista prorrateada activada' : 'Vista prorrateada oculta'); }
  });
  window.addEventListener('hashchange', () => { const r = location.hash.slice(1); if (TITLES[r] && r !== route){ route = r; render(); } });

  const r = location.hash.slice(1); if (TITLES[r]) route = r;
  render();
  if (S.settings.pinHash) showLock();
}
init();
