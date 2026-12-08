'use strict';
/* =========================================================
   Mis Cuentas — Fase 4: análisis, consejos y precios
   Todo se calcula en el dispositivo. La IA solo se usa para
   agrupar nombres de productos (texto, sin importes).
   ========================================================= */
const itemKey = name => nrm(name).replace(/[^a-z0-9ñ ]/g, ' ').replace(/\s+/g, ' ').trim();
const groupOf = name => (S.productMap && S.productMap[itemKey(name)]) || itemKey(name);
const pctTxt = (a, b) => `${b >= a ? '+' : '−'}${Math.abs((b - a) / a * 100).toFixed(0)} %`;
const capFirst = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

function purchases(){
  const out = [];
  for (const m of S.movements){
    if (!m.items) continue;
    const store = m.store || entity(m.entityId)?.name || 'Otro';
    for (const it of m.items){
      const qty = it.qty || 1, net = Math.round((it.total + (it.discount || 0)) * 100) / 100;
      out.push({date:m.ticketDate || m.date, store, storeKey:nrm(store), name:it.name, group:groupOf(it.name),
        qty, unit:Math.round(net / qty * 100) / 100, net, cat:it.cat, movId:m.id});
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/* ---------- Agrupación de productos con IA ---------- */
let groupingBusy = false, groupingAuto = false, groupingMsg = '';
const ungroupedNames = () => { const pm = S.productMap || {}; return [...new Set(S.movements.flatMap(m => (m.items || []).map(i => i.name)))].filter(n => !pm[itemKey(n)]); };
async function groupProducts(){
  if (groupingBusy) return;
  if (!S.settings.aiKey){ groupingMsg = 'Configura la clave de Gemini para agrupar productos.'; return; }
  const names = ungroupedNames();
  if (!names.length) return;
  groupingBusy = true; groupingMsg = `Agrupando ${names.length} productos con IA…`; if (route === 'analisis') render();
  S.productMap = S.productMap || {};
  try {
    for (let i = 0; i < names.length; i += 150){
      const batch = names.slice(i, i + 150);
      const existing = [...new Set(Object.values(S.productMap))].slice(0, 400);
      const prompt = `Agrupa productos de tickets de supermercados españoles por PRODUCTO GENÉRICO, para comparar precios entre tiendas y a lo largo del tiempo.
Para cada nombre devuelve "name" (idéntico al recibido) y "group": nombre genérico corto en español, en minúsculas, sin marca ni tamaño salvo que cambie el producto.
Ejemplos: "ACEITUNAS NEGRAS SI" → "aceitunas negras"; "XXL LANGOSTINO COCI." → "langostino cocido"; "SIN LACTOSA ENTERA" → "leche sin lactosa entera"; "BEBIDA ALMENDRA SIN" → "bebida de almendra sin azúcar"; "CUÑA CABRA SEMICURA." → "queso de cabra semicurado".
${existing.length ? 'Si encaja, usa EXACTAMENTE uno de estos grupos ya existentes: ' + existing.join('; ') + '.' : ''}
Productos:
${batch.map(n => '- ' + n).join('\n')}`;
      const res = await geminiJSON([{text:prompt}], {type:'OBJECT', properties:{items:{type:'ARRAY', items:{type:'OBJECT',
        properties:{name:{type:'STRING'}, group:{type:'STRING'}}, required:['name', 'group']}}}, required:['items']});
      for (const r of res.items || []) if (r.name && r.group) S.productMap[itemKey(r.name)] = r.group.toLowerCase().trim();
    }
    await save();
    groupingMsg = '';
  } catch (e){ groupingMsg = '⚠️ ' + e.message; }
  groupingBusy = false;
  if (route === 'analisis') render();
}

/* ---------- Consejos ---------- */
function insights(){
  const t = today(), out = [];
  const gas = S.movements.filter(m => m.kind === 'gasto');
  // 1. Categorías: últimos 30 días frente a la media de los 90 anteriores
  if (gas.some(m => m.date <= addDays(t, -100))){
    const sumBy = (from, to) => { const o = {}; gas.forEach(m => { if (m.date > from && m.date <= to){ const k = category(m.categoryId)?.name || 'Sin categoría'; o[k] = (o[k] || 0) + m.amount; } }); return o; };
    const now = sumBy(addDays(t, -30), t), prev = sumBy(addDays(t, -120), addDays(t, -30));
    for (const k of new Set([...Object.keys(now), ...Object.keys(prev)])){
      if (k === 'Sin categoría') continue;
      const avg = (prev[k] || 0) / 3, cur = now[k] || 0, d = cur - avg;
      if (avg >= 20 && d > Math.max(30, avg * 0.25))
        out.push({icon:'📈', score:d, text:`En <b>${esc(k)}</b> llevas ${money(cur)} en los últimos 30 días, ${pctTxt(avg, cur)} sobre tu media (${money(avg)}/mes).`});
      else if (avg >= 50 && -d > Math.max(30, avg * 0.25))
        out.push({icon:'👏', score:-d / 3, text:`En <b>${esc(k)}</b> has gastado ${money(cur)} en 30 días, ${pctTxt(avg, cur)} respecto a tu media.`});
    }
  }
  // 2. Fijos que han subido
  for (const r of S.recurring.filter(r => r.active && r.kind === 'gasto' && !r.variable)){
    const paid = S.movements.filter(m => m.recurringId === r.id).sort((a, b) => a.date.localeCompare(b.date));
    if (paid.length < 2) continue;
    const a = paid[paid.length - 2].amount, b = paid[paid.length - 1].amount;
    if (b > a * 1.03 && b - a >= 0.5)
      out.push({icon:'⚠️', score:(b - a) * 12 / r.freq + 20, text:`<b>${esc(r.name)}</b> ha subido de ${money(a)} a ${money(b)} (${pctTxt(a, b)}): ${money((b - a) * 12 / r.freq)} más al año. Puede ser buen momento para revisar la tarifa.`});
  }
  // 3. Pequeños cargos mensuales (suscripciones)
  const small = S.recurring.filter(r => r.active && r.kind === 'gasto' && r.freq === 1 && r.amount <= 30);
  if (small.length >= 3){
    const y = small.reduce((s, r) => s + r.amount * 12, 0);
    out.push({icon:'🔁', score:y / 10, text:`Tienes ${small.length} cargos mensuales pequeños (${small.slice(0, 4).map(r => esc(r.name)).join(', ')}${small.length > 4 ? '…' : ''}) que suman <b>${money(y)} al año</b>. ¿Los usas todos?`});
  }
  // 4. Peso de los fijos sobre los ingresos
  const fi = proratedMonthly('ingreso'), fg = proratedMonthly('gasto');
  if (fi > 0 && fg / fi > 0.6)
    out.push({icon:'🏠', score:40, text:`Tus gastos fijos (${money(fg)}/mes prorrateado) suponen el <b>${Math.round(fg / fi * 100)} %</b> de tus ingresos fijos. Por encima del 60 % queda poco margen para imprevistos.`});
  // 5. Precios que suben (mismo producto, misma tienda)
  const P = purchases();
  const rises = [];
  const byGS = {};
  P.forEach(p => (byGS[p.group + '|' + p.storeKey] = byGS[p.group + '|' + p.storeKey] || []).push(p));
  for (const list of Object.values(byGS)){
    if (list.length < 2) continue;
    const last = list[list.length - 1], prev = [...list].reverse().find(p => p.date < last.date);
    if (prev && last.unit > prev.unit * 1.05 && last.unit - prev.unit >= 0.05 && last.date >= addDays(t, -60))
      rises.push({g:last.group, s:last.store, a:prev.unit, b:last.unit, d:last.unit - prev.unit});
  }
  rises.sort((x, y) => (y.b - y.a) / y.a - (x.b - x.a) / x.a);
  if (rises.length)
    out.push({icon:'🏷️', score:30 + rises.length * 5, text:`Han subido de precio: ${rises.slice(0, 3).map(r => `<b>${esc(capFirst(r.g))}</b> en ${esc(r.s)} (${money(r.a)} → ${money(r.b)}, ${pctTxt(r.a, r.b)})`).join('; ')}${rises.length > 3 ? ` y ${rises.length - 3} más` : ''}.`});
  // 6. Más barato en otra tienda
  const cheaper = cheaperElsewhere(P);
  if (cheaper.length)
    out.push({icon:'💡', score:40 + cheaper.reduce((s, c) => s + c.saving, 0), text:`Podrías ahorrar comprando en otra tienda: ${cheaper.slice(0, 3).map(c => `<b>${esc(capFirst(c.g))}</b> ${money(c.best.unit)} en ${esc(c.best.store)} frente a ${money(c.mine.unit)} en ${esc(c.mine.store)}`).join('; ')}. (Comprueba que el formato sea el mismo.)`});
  return out.sort((a, b) => b.score - a.score);
}
function cheaperElsewhere(P){
  const t = today(), from = addDays(t, -180), res = [];
  const byG = {};
  P.filter(p => p.date >= from).forEach(p => (byG[p.group] = byG[p.group] || []).push(p));
  for (const [g, list] of Object.entries(byG)){
    const latest = {};
    list.forEach(p => { latest[p.storeKey] = p; });
    const stores = Object.values(latest);
    if (stores.length < 2) continue;
    const best = stores.reduce((a, b) => b.unit < a.unit ? b : a);
    const counts = {}; list.forEach(p => counts[p.storeKey] = (counts[p.storeKey] || 0) + p.qty);
    const mineKey = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    const mine = latest[mineKey];
    if (mine.storeKey === best.storeKey || mine.unit < best.unit * 1.1) continue;
    const qty90 = list.filter(p => p.storeKey === mineKey && p.date >= addDays(t, -90)).reduce((s, p) => s + p.qty, 0);
    res.push({g, best, mine, saving:(mine.unit - best.unit) * Math.max(qty90, 1)});
  }
  return res.sort((a, b) => b.saving - a.saving);
}

const CHAINS = [[/mercadona/, 'Mercadona'], [/lidl/, 'Lidl'], [/\bdia\b|dia %|supermercados dia/, 'DIA'], [/\bbm\b|uvesco/, 'BM'],
  [/amara/, 'Super Amara'], [/eroski/, 'Eroski'], [/carrefour/, 'Carrefour'], [/alcampo/, 'Alcampo'], [/aldi/, 'Aldi'], [/caprabo/, 'Caprabo']];
function storeFromConcept(c){ const n = nrm(c); const f = CHAINS.find(([re]) => re.test(n)); return f ? f[1] : ''; }

/* ---------- Tarjeta en Inicio ---------- */
function insightsCard(){
  const ins = insights();
  const tickets = S.movements.some(m => m.items);
  if (!ins.length && !tickets) return '';
  return `<h3 class="sec">💡 Consejos</h3><div class="card">` +
    (ins.length ? ins.slice(0, 3).map(i => `<div class="tip"><span>${i.icon}</span><div>${i.text}</div></div>`).join('') : `<p class="muted" style="margin:4px 0">Aún no hay consejos: necesito algo más de historial.</p>`) +
    `<button class="btn block" data-act="goAnalisis">Ver análisis completo ›</button></div>`;
}

/* ---------- Vista Análisis ---------- */
let prodSearch = '';
VIEWS.analisis = function(){
  const t = today();
  if (!groupingAuto && S.settings.aiKey && ungroupedNames().length){ groupingAuto = true; setTimeout(groupProducts, 50); }
  let h = `<button class="mini ghost" data-act="goInicio" style="margin-bottom:12px">‹ Inicio</button>`;
  // Consejos
  const ins = insights();
  h += `<h3 class="sec">💡 Consejos</h3><div class="card">` + (ins.length ? ins.map(i => `<div class="tip"><span>${i.icon}</span><div>${i.text}</div></div>`).join('')
    : `<p class="muted" style="margin:4px 0">Todavía no hay consejos. Aparecerán cuando haya más historial (unos 3–4 meses de movimientos) y varios tickets de compra.</p>`) + `</div>`;
  // Evolución mensual
  const months = []; for (let i = 5; i >= 0; i--) months.push(shiftMonth(t.slice(0, 7), -i));
  const mv = months.map(ym => { const ms = monthMovs(ym); return {ym, g:total(ms, 'gasto'), i:total(ms, 'ingreso')}; });
  const max = Math.max(1, ...mv.map(x => Math.max(x.g, x.i)));
  h += `<h3 class="sec">📊 Últimos 6 meses</h3><div class="card">` + mv.map(x => `<div class="barrow"><div class="row"><span>${monthLabel(x.ym)}</span><span><span class="pos">${money(x.i)}</span> · <span class="neg">${money(x.g)}</span></span></div>
    <div class="bar" style="width:${Math.max(1, x.i / max * 100)}%;background:var(--pos)"></div><div class="bar" style="width:${Math.max(1, x.g / max * 100)}%;background:var(--neg);margin-top:3px"></div></div>`).join('') + `</div>`;
  // Supermercados
  const from = addDays(t, -90), shops = {};
  const comidaIds = S.categories.filter(c => ['Comida', 'Droguería'].includes(c.name)).map(c => c.id);
  S.movements.filter(m => m.kind === 'gasto' && m.date > from && (m.store || comidaIds.includes(m.categoryId))).forEach(m => {
    const k = m.store || entity(m.entityId)?.name || storeFromConcept(m.concept) || 'Otros (sin identificar)';
    shops[k] = shops[k] || {n:0, s:0}; shops[k].n++; shops[k].s += m.amount;
  });
  const sl = Object.entries(shops).sort((a, b) => b[1].s - a[1].s);
  h += `<h3 class="sec">🛒 Compras (últimos 90 días)</h3>` + (sl.length ? `<div class="list">` + sl.map(([k, v]) => `<div class="item"><div class="item-main"><div class="item-title">${esc(k)}</div>
    <div class="item-sub">${v.n} compra${v.n > 1 ? 's' : ''} · ticket medio ${money(v.s / v.n)}</div></div><div class="item-end"><b>${money(v.s)}</b></div></div>`).join('') + `</div>` : `<p class="empty">Sin compras de comida o droguería en los últimos 90 días.</p>`);
  // Productos
  const P = purchases();
  h += `<h3 class="sec">🏷️ Precios de tus productos</h3>`;
  if (!P.length) return h + `<p class="empty">Lee algunos tickets de compra para ver aquí la evolución de precios y la comparativa entre tiendas.</p>`;
  const ung = ungroupedNames().length;
  if (groupingMsg) h += `<p class="help">${esc(groupingMsg)}</p>`;
  else if (ung && !groupingBusy) h += `<button class="btn block" data-act="groupAI" style="margin-bottom:10px">✨ Agrupar ${ung} productos nuevos con IA</button>`;
  h += `<input class="search" id="prodSearch" type="search" placeholder="Buscar producto…" value="${esc(prodSearch)}"><div id="prodList">${productListHtml(P)}</div>`;
  return h;
};
function productListHtml(P){
  P = P || purchases();
  const q = itemKey(prodSearch);
  const g = {};
  P.forEach(p => { (g[p.group] = g[p.group] || []).push(p); });
  let rows = Object.entries(g).map(([k, list]) => {
    const last = list[list.length - 1], prev = [...list].reverse().find(p => p.storeKey === last.storeKey && p.date < last.date);
    const stores = new Set(list.map(p => p.storeKey)).size;
    return {k, list, last, prev, stores, spent:list.reduce((s, p) => s + p.net, 0)};
  });
  if (q) rows = rows.filter(r => r.k.includes(q) || r.list.some(p => itemKey(p.name).includes(q)));
  rows.sort((a, b) => b.list.length - a.list.length || b.spent - a.spent);
  if (!rows.length) return `<p class="empty">Sin resultados.</p>`;
  return `<div class="list">` + rows.slice(0, 60).map(r => {
    const trend = r.prev ? (r.last.unit > r.prev.unit * 1.02 ? `<span class="neg">▲ ${pctTxt(r.prev.unit, r.last.unit)}</span>` : r.last.unit < r.prev.unit * 0.98 ? `<span class="pos">▼ ${pctTxt(r.prev.unit, r.last.unit)}</span>` : '<span class="muted">=</span>') : '';
    return `<div class="item" data-act="productDetail" data-g="${esc(r.k)}"><div class="item-main"><div class="item-title">${esc(capFirst(r.k))}</div>
      <div class="item-sub">${r.list.length} compra${r.list.length > 1 ? 's' : ''} · ${r.stores} tienda${r.stores > 1 ? 's' : ''} · última en ${esc(r.last.store)} ${fmtDate(r.last.date)}</div></div>
      <div class="item-end"><div>${money(r.last.unit)}</div><div class="small">${trend}</div></div></div>`;
  }).join('') + `</div>`;
}
function productDetail(g){
  const list = purchases().filter(p => p.group === g);
  if (!list.length) return;
  const per = {};
  list.forEach(p => { const s = per[p.storeKey] = per[p.storeKey] || {store:p.store, min:Infinity, last:null, sum:0, n:0}; s.min = Math.min(s.min, p.unit); s.last = p; s.sum += p.unit; s.n++; });
  const stores = Object.values(per).sort((a, b) => a.last.unit - b.last.unit);
  const names = [...new Set(list.map(p => p.name))];
  openSheet(`<h2>${esc(capFirst(g))}</h2>
    <h3 class="sec">Por tienda (precio por unidad)</h3><div class="list">${stores.map((s, i) => `<div class="item"><div class="item-main"><div class="item-title">${i === 0 && stores.length > 1 ? '🏆 ' : ''}${esc(s.store)}</div>
      <div class="item-sub">último ${fmtDate(s.last.date)} · mínimo ${money(s.min)} · medio ${money(s.sum / s.n)}</div></div><div class="item-end"><b>${money(s.last.unit)}</b></div></div>`).join('')}</div>
    <h3 class="sec">Historial</h3><div class="list">${[...list].reverse().map(p => `<div class="item"><div class="item-main"><div class="item-title" style="white-space:normal">${esc(p.name)}</div>
      <div class="item-sub">${fmtDate(p.date)} · ${esc(p.store)}${p.qty !== 1 ? ` · ${numES(p.qty)} ud.` : ''}</div></div><div class="item-end">${money(p.unit)}</div></div>`).join('')}</div>
    <label>Nombre del grupo (cámbialo para unir o separar productos)<input id="pgName" value="${esc(g)}"></label>
    <p class="help">Nombres en el ticket: ${names.map(esc).join(' · ')}</p>
    <div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button><button class="btn primary" id="pgSave">Guardar nombre</button></div>`);
  $('#pgSave').onclick = async () => {
    const ng = $('#pgName').value.trim().toLowerCase(); if (!ng) return toast('Pon un nombre');
    S.productMap = S.productMap || {};
    names.forEach(n => S.productMap[itemKey(n)] = ng);
    await commit('Grupo actualizado');
  };
}

/* ---------- Integración ---------- */
TITLES.analisis = 'Análisis';
ACTIONS.goAnalisis = () => go('analisis');
ACTIONS.goInicio = () => go('inicio');
ACTIONS.groupAI = () => { groupProducts(); };
ACTIONS.productDetail = d => productDetail(d.g);
document.getElementById('view').addEventListener('input', e => {
  if (e.target.id === 'prodSearch'){ prodSearch = e.target.value; $('#prodList').innerHTML = productListHtml(); }
});
