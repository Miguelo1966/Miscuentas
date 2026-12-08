'use strict';
/* =========================================================
   Mis Cuentas — Fase 3: lectura de tickets con IA (Gemini)
   La foto se envía a Google Gemini con TU clave gratuita.
   El resultado (comercio, fecha, productos) se guarda solo
   en el dispositivo.
   ========================================================= */
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';
const MODEL_CHAIN = ['gemini-2.5-flash', 'gemini-3.5-flash', 'gemini-2.5-flash-lite'];
const TICKET_CATS = {comida:'Comida', drogueria:'Droguería', otros:'Otros'};

/* ---------- Configuración de la clave ---------- */
function aiSheet(){
  const k = S.settings.aiKey || '';
  openSheet(`<h2>Lectura de tickets (IA)</h2>
    <div class="help"><p>La app usa <b>Google Gemini</b> en su nivel gratuito. Necesitas una clave propia (gratis, 2 minutos):</p>
    <ol><li>Entra en <b>aistudio.google.com</b> con tu cuenta de Google.</li>
      <li>Pulsa <b>Get API key</b> → <b>Create API key</b>. No hace falta tarjeta.</li>
      <li>Copia la clave (empieza por <b>AIza…</b>) y pégala aquí.</li></ol>
    <p>⚠️ En el nivel gratuito Google puede usar las imágenes de los tickets para mejorar sus productos. Solo se envía la foto del ticket; tus cuentas y saldos nunca salen del móvil.</p></div>
    <label>Clave de Gemini<input id="aiKey" value="${esc(k)}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="AIza…"></label>
    <label class="check"><input type="checkbox" id="aiPhotos" ${S.settings.keepTicketPhotos !== false ? 'checked' : ''}> Guardar una copia reducida de la foto del ticket</label>
    <p id="aiMsg" class="help"></p>
    <div class="actions"><button class="btn" data-act="closeSheet">Cerrar</button><button class="btn" id="aiTest">Probar</button><button class="btn primary" id="aiSave">Guardar</button></div>`);
  const store = () => { S.settings.aiKey = $('#aiKey').value.trim(); S.settings.keepTicketPhotos = $('#aiPhotos').checked; };
  $('#aiSave').onclick = async () => { store(); await commit('Configuración guardada'); };
  $('#aiTest').onclick = async () => {
    store(); $('#aiMsg').textContent = 'Probando…';
    try {
      const r = await fetch(`${GEMINI_URL.replace(/models\/$/, 'models')}?key=${encodeURIComponent(S.settings.aiKey)}&pageSize=200`);
      if (!r.ok) throw new Error(r.status === 400 || r.status === 403 ? 'La clave no es válida' : 'Error ' + r.status);
      const j = await r.json();
      const names = (j.models || []).map(m => m.name.replace('models/', ''));
      const usable = MODEL_CHAIN.filter(m => names.includes(m));
      $('#aiMsg').innerHTML = usable.length ? `✅ Clave correcta. Se usará <b>${esc(usable[0])}</b>.` : '⚠️ Clave correcta, pero no encuentro los modelos previstos. Avísame.';
      await save();
    } catch (e){ $('#aiMsg').textContent = '❌ ' + (e.message === 'Failed to fetch' ? 'Sin conexión' : e.message); }
  };
}

/* ---------- Imágenes ---------- */
function loadImage(file){
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('No se pudo abrir la imagen ' + file.name)); };
    img.src = url;
  });
}
function resizeToJpeg(img, maxSide, quality){
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', quality);
}

/* ---------- Llamada a Gemini ---------- */
const TICKET_PROMPT = `Eres un lector experto de tickets de supermercado españoles. Las imágenes son partes del MISMO ticket, en orden (pueden ser capturas de la app del supermercado o fotos del ticket en papel).
Extrae los datos y responde SOLO con JSON según el esquema. Reglas:
- Importes en euros como números con punto decimal (3,72 → 3.72).
- items: una entrada por producto. qty = unidades o kilos (1 si no aparece). unit_price = precio unitario si aparece, si no total/qty. total = importe de la línea ANTES de descuentos.
- Si debajo de un producto aparece un descuento o promoción con importe negativo (p. ej. "PROMO LIDL PLUS -0,56"), ponlo como número negativo en "discount" de ESE producto, no como producto aparte.
- Ignora líneas de IVA, bases imponibles, total, entrega, cambio, datos de tarjeta, y líneas con importe 0 que no sean productos (p. ej. PARKING 0,00).
- name: el texto del producto tal como aparece, sin la cantidad.
- category de cada producto: "comida" (alimentación y bebidas), "drogueria" (limpieza, higiene, cuidado personal, papel, menaje) u "otros".
- store: nombre comercial del supermercado (Mercadona, Lidl, DIA, BM, Super Amara, Eroski, Carrefour…). Si solo aparece la razón social o la dirección, dedúcelo.
- date: fecha de compra en formato AAAA-MM-DD (puede estar en la cabecera de la captura, p. ej. "3 dic 2026"). time: HH:MM si aparece.
- total: importe total pagado. payment: "tarjeta", "efectivo" u "otro". card_last4: últimos 4 dígitos de la tarjeta si aparecen.
- Si una parte no se lee, no la inventes: omítela.`;
const TICKET_SCHEMA = {
  type:'OBJECT',
  properties:{
    store:{type:'STRING'}, date:{type:'STRING'}, time:{type:'STRING'}, total:{type:'NUMBER'},
    payment:{type:'STRING'}, card_last4:{type:'STRING'},
    items:{type:'ARRAY', items:{type:'OBJECT', properties:{
      name:{type:'STRING'}, qty:{type:'NUMBER'}, unit_price:{type:'NUMBER'}, total:{type:'NUMBER'},
      discount:{type:'NUMBER'}, category:{type:'STRING', enum:['comida','drogueria','otros']}}, required:['name','total']}}
  },
  required:['items']
};
function geminiReadTicket(dataUrls){
  return geminiJSON([{text:TICKET_PROMPT}, ...dataUrls.map(d => ({inline_data:{mime_type:'image/jpeg', data:d.split(',')[1]}}))], TICKET_SCHEMA);
}
// Llamada genérica a Gemini que devuelve JSON según un esquema
async function geminiJSON(parts, schema){
  const key = S.settings.aiKey;
  if (!key) throw new Error('Configura la clave de Gemini en Ajustes → Lectura de tickets');
  const body = {contents:[{role:'user', parts}], generationConfig:{temperature:0, responseMimeType:'application/json', responseSchema:schema}};
  const chain = S.settings.aiModel ? [S.settings.aiModel, ...MODEL_CHAIN.filter(m => m !== S.settings.aiModel)] : MODEL_CHAIN;
  let lastErr;
  for (const model of chain){
    let r;
    try {
      r = await fetch(`${GEMINI_URL}${model}:generateContent?key=${encodeURIComponent(key)}`, {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
    } catch { throw new Error('Sin conexión a internet'); }
    if (r.status === 404){ lastErr = new Error('Modelo no disponible'); continue; }
    if (r.status === 429) throw new Error('Has alcanzado el límite gratuito de Gemini. Espera un minuto (o hasta mañana) y vuelve a intentarlo.');
    if (r.status === 400 || r.status === 403){
      const t = await r.text();
      if (/API key|API_KEY|permission/i.test(t)) throw new Error('La clave de Gemini no es válida. Revísala en Ajustes → Lectura de tickets.');
      lastErr = new Error('Gemini no pudo procesar la petición (' + r.status + ')'); continue;
    }
    if (!r.ok){ lastErr = new Error('Error de Gemini ' + r.status); continue; }
    const j = await r.json();
    const txt = j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    if (!txt) throw new Error('Gemini no devolvió datos. Inténtalo de nuevo (con una foto más nítida si es un ticket).');
    S.settings.aiModel = model;
    return JSON.parse(txt);
  }
  throw lastErr || new Error('No se pudo completar la consulta a Gemini');
}

/* ---------- Normalización del resultado ---------- */
function cleanTicket(t){
  const num = v => { const n = typeof v === 'number' ? v : parseAmount(v); return n == null || isNaN(n) ? 0 : Math.round(n * 100) / 100; };
  const items = (t.items || []).map(i => {
    const total = num(i.total), qty = num(i.qty) || 1;
    return {name:String(i.name || '').trim(), qty, unitPrice:num(i.unit_price) || Math.round(total / qty * 100) / 100,
      total, discount:-Math.abs(num(i.discount)), cat:TICKET_CATS[i.category] ? i.category : 'comida'};
  }).filter(i => i.name && Math.abs(i.total) >= 0.005);
  let date = String(t.date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = today();
  const sumItems = Math.round(items.reduce((a, i) => a + i.total + i.discount, 0) * 100) / 100;
  return {store:String(t.store || '').trim(), date, time:String(t.time || '').slice(0, 5), total:num(t.total) || sumItems,
    payment:t.payment || '', last4:String(t.card_last4 || '').replace(/\D/g, '').slice(-4), items, sumItems};
}

/* ---------- Flujo ---------- */
function ticketStart(){
  if (!S.settings.aiKey){ toast('Primero configura la clave de Gemini'); return aiSheet(); }
  openSheet(`<h2>📷 Leer ticket</h2>
    <p class="help">Haz una foto al ticket o elige capturas (p. ej. de la app de Lidl Plus). Si el ticket es largo, puedes elegir <b>varias imágenes</b> en orden.</p>
    <label>Imágenes<input id="tFiles" type="file" accept="image/*" multiple></label>
    <p class="help" style="font-size:13px">Consejo: ticket estirado, buena luz y sin sombras. Las capturas de pantalla dan el mejor resultado.</p>
    <p id="tErr" class="err"></p>
    <div class="actions"><button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="tGo">Leer ticket</button></div>`);
  $('#tGo').onclick = async () => {
    const files = [...$('#tFiles').files].slice(0, 5);
    if (!files.length) return toast('Elige al menos una imagen');
    const btn = $('#tGo'); btn.disabled = true; btn.textContent = 'Leyendo… (10-20 s)';
    try {
      const imgs = await Promise.all(files.map(loadImage));
      const forAI = imgs.map(i => resizeToJpeg(i, 2200, 0.85));
      const keep = S.settings.keepTicketPhotos !== false ? imgs.map(i => resizeToJpeg(i, 1200, 0.6)) : [];
      const t = cleanTicket(await geminiReadTicket(forAI));
      if (!t.items.length) throw new Error('No he encontrado productos en la imagen. Prueba con una foto más nítida.');
      ticketReview(t, keep);
    } catch (e){
      $('#tErr').textContent = e.message; btn.disabled = false; btn.textContent = 'Leer ticket';
    }
  };
}

function findStoreEntity(name){
  const n = nrm(name); if (!n) return null;
  return S.entities.find(e => e.type !== 'banco' && (nrm(e.name) === n || n.includes(nrm(e.name)) || nrm(e.name).includes(n)));
}
function matchingMovements(t){
  return S.movements.filter(m => m.kind === 'gasto' && !m.items && Math.abs(m.amount - t.total) < 0.015 && Math.abs(daysBetween(m.date, t.date)) <= 4)
    .sort((a, b) => Math.abs(daysBetween(a.date, t.date)) - Math.abs(daysBetween(b.date, t.date)));
}

function ticketReview(t, photos){
  const matches = matchingMovements(t);
  const diff = Math.round((t.total - t.sumItems) * 100) / 100;
  const catSum = () => { const s = {}; t.items.forEach(i => s[i.cat] = (s[i.cat] || 0) + i.total + i.discount); return s; };
  const render2 = () => {
    const cs = catSum();
    let h = `<h2>🧾 Revisar ticket</h2>
      <label>Comercio<input id="tvStore" value="${esc(t.store)}"></label>
      <div class="cards" style="margin-top:0"><label>Fecha<input id="tvDate" type="date" value="${t.date}"></label>
      <label>Total (€)<input id="tvTotal" inputmode="decimal" value="${numES(t.total)}"></label></div>
      <div class="card" style="margin-top:12px">${Object.entries(cs).map(([k, v]) => `<div class="row sub"><span>${TICKET_CATS[k]}</span><span>${money(v)}</span></div>`).join('')}
        <div class="row"><span>Suma de productos</span><b>${money(t.items.reduce((a, i) => a + i.total + i.discount, 0))}</b></div>
        ${Math.abs(diff) >= 0.02 ? `<div class="row sub"><span class="neg">⚠️ No cuadra con el total del ticket (diferencia ${money(diff)}). Revisa que no falte ninguna parte.</span></div>` : '<div class="row sub"><span class="pos">✓ Cuadra con el total</span></div>'}
      </div>
      <h3 class="sec">¿Dónde se guarda?</h3><div class="list">
        ${matches.map((m, i) => `<label class="item" style="cursor:pointer"><input type="radio" name="tvDest" value="${m.id}" ${i === 0 ? 'checked' : ''} style="width:22px;height:22px;flex:none">
          <div class="item-main"><div class="item-title">Añadir al movimiento ya registrado</div><div class="item-sub">${esc(m.concept || '')} · ${fmtDate(m.date)} · ${esc(accName(account(m.accountId)))}</div></div><div class="item-end neg">−${money(m.amount)}</div></label>`).join('')}
        <label class="item" style="cursor:pointer"><input type="radio" name="tvDest" value="__new" ${matches.length ? '' : 'checked'} style="width:22px;height:22px;flex:none">
          <div class="item-main"><div class="item-title">Crear un gasto nuevo</div><div class="item-sub">Si aún no está en tus movimientos</div></div></label></div>
      <label id="tvAccWrap">Cuenta del gasto nuevo<select id="tvAcc">${accountOpts('', '— Ninguna —')}</select></label>
      <h3 class="sec">Productos (${t.items.length})</h3><div class="list">` + t.items.map((it, i) => `
        <div class="item" style="display:block">
          <div style="display:flex;gap:8px;align-items:flex-start">
            <div class="item-main"><div class="item-title" style="white-space:normal">${esc(it.name)}</div>
              <div class="item-sub">${it.qty !== 1 ? `${numES(it.qty)} × ${money(it.unitPrice)}` : ''}${it.discount ? ` · descuento ${money(it.discount)}` : ''}</div></div>
            <div class="item-end">${money(it.total + it.discount)}</div>
            <button class="mini ghost tvDel" data-i="${i}" aria-label="Quitar">✕</button>
          </div>
          <select class="imp-cat tvCat" data-i="${i}">${Object.entries(TICKET_CATS).map(([k, v]) => `<option value="${k}" ${it.cat === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        </div>`).join('') + `</div>
      <div class="actions"><button class="btn" data-act="closeSheet">Cancelar</button><button class="btn primary" id="tvSave">Guardar</button></div>`;
    openSheet(h);
    const accToggle = () => $('#tvAccWrap').classList.toggle('hidden', document.querySelector('input[name=tvDest]:checked')?.value !== '__new');
    document.querySelectorAll('input[name=tvDest]').forEach(r => r.onchange = accToggle); accToggle();
    const keepHeader = () => { t.store = $('#tvStore').value.trim(); t.date = $('#tvDate').value || t.date; t.total = parseAmount($('#tvTotal').value) || t.total; };
    document.querySelectorAll('.tvCat').forEach(s => s.onchange = () => { t.items[+s.dataset.i].cat = s.value; keepHeader(); const y = $('#sheetCard').scrollTop; render2(); $('#sheetCard').scrollTop = y; });
    document.querySelectorAll('.tvDel').forEach(b => b.onclick = () => { keepHeader(); t.items.splice(+b.dataset.i, 1); t.sumItems = Math.round(t.items.reduce((a, i) => a + i.total + i.discount, 0) * 100) / 100; const y = $('#sheetCard').scrollTop; render2(); $('#sheetCard').scrollTop = y; });
    $('#tvSave').onclick = async () => {
      keepHeader();
      const dest = document.querySelector('input[name=tvDest]:checked')?.value;
      // Comercio como proveedor (se crea si no existe)
      let ent = t.store ? findStoreEntity(t.store) : null;
      if (t.store && !ent){ ent = {id:uid(), name:t.store, type:'proveedor', note:'Supermercado'}; S.entities.push(ent); }
      // Categoría principal del gasto = la de mayor importe en el ticket
      const cs = catSum(), main = Object.entries(cs).sort((a, b) => b[1] - a[1])[0]?.[0] || 'comida';
      const catId = S.categories.find(c => c.kind === 'gasto' && c.name === TICKET_CATS[main])?.id || '';
      let m;
      if (dest && dest !== '__new'){
        m = S.movements.find(x => x.id === dest);
        if (!m.categoryId) m.categoryId = catId;
        if (!m.entityId && ent) m.entityId = ent.id;
      } else {
        m = {id:uid(), kind:'gasto', amount:t.total, date:t.date, concept:`Compra ${t.store || 'supermercado'}`, categoryId:catId,
          entityId:ent ? ent.id : '', accountId:$('#tvAcc').value, toAccountId:'', note:''};
        S.movements.push(m);
      }
      m.store = t.store; m.ticketDate = t.date; m.ticketTime = t.time;
      m.items = t.items.map(i => ({name:i.name, qty:i.qty, unitPrice:i.unitPrice, total:i.total, discount:i.discount, cat:i.cat}));
      if (photos.length){ await kvSet('img:' + m.id, photos); m.hasPhoto = true; }
      await commit(`Ticket guardado · ${m.items.length} productos`);
    };
  };
  render2();
}

/* ---------- Ver un ticket guardado ---------- */
async function ticketView(id){
  const m = S.movements.find(x => x.id === id); if (!m || !m.items) return;
  const photos = m.hasPhoto ? (await kvGet('img:' + m.id) || []) : [];
  const cs = {}; m.items.forEach(i => cs[i.cat] = (cs[i.cat] || 0) + i.total + (i.discount || 0));
  openSheet(`<h2>🧾 ${esc(m.store || 'Ticket')}</h2><p class="muted" style="margin-top:-6px">${fmtDate(m.ticketDate || m.date)}${m.ticketTime ? ' · ' + esc(m.ticketTime) : ''} · ${money(m.amount)}</p>
    <div class="card">${Object.entries(cs).map(([k, v]) => `<div class="row sub"><span>${TICKET_CATS[k] || k}</span><span>${money(v)}</span></div>`).join('')}</div>
    <div class="list">${m.items.map(i => `<div class="item"><div class="item-main"><div class="item-title" style="white-space:normal">${esc(i.name)}</div>
      <div class="item-sub">${TICKET_CATS[i.cat] || ''}${i.qty !== 1 ? ` · ${numES(i.qty)} × ${money(i.unitPrice)}` : ''}${i.discount ? ` · dto. ${money(i.discount)}` : ''}</div></div>
      <div class="item-end">${money(i.total + (i.discount || 0))}</div></div>`).join('')}</div>
    ${photos.map(p => `<img src="${p}" alt="Foto del ticket" style="width:100%;border-radius:12px;margin-top:10px">`).join('')}
    <div class="actions"><button class="btn danger" id="tkDel">Quitar ticket</button><button class="btn" data-act="editMov" data-id="${m.id}">Volver</button></div>`);
  $('#tkDel').onclick = async () => {
    if (!confirm('¿Quitar el detalle del ticket? El movimiento se conserva.')) return;
    delete m.items; delete m.store; delete m.ticketDate; delete m.ticketTime;
    if (m.hasPhoto){ await kvSet('img:' + m.id, null); delete m.hasPhoto; }
    await commit('Detalle del ticket quitado');
  };
}

ACTIONS.ticketStart = ticketStart;
ACTIONS.aiSetup = aiSheet;
ACTIONS.ticketView = d => ticketView(d.id);
