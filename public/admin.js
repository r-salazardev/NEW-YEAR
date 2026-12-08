'use strict';
/* Panel del organizador. Depende de ui.js. */

const { $, $$, esc, icon, avatar, relTime, plural, money, request, sheet, confirm, toast, busy } = ui;

const app = $('#app');
const navTrailing = $('#nav-trailing');
ui.watchNavbar($('#navbar'));

let key = '';
try {
  key = sessionStorage.getItem('adminKey') || '';
} catch {}
let state = null;
let tab = 'people';
try {
  tab = sessionStorage.getItem('adminTab') || 'people';
} catch {}
let settingsDirty = false;
let listDirty = false;
// Pestaña Sorteo desbloqueada: { pairs: Map(giverId → { receiver, receiver_family }), check }.
// Sólo vive en memoria; se vuelve a bloquear al cambiar de pestaña, recargar o salir.
let drawData = null;
const lockDraw = () => (drawData = null);

const api = (url, opts = {}) => request('/api/admin' + url, { ...opts, headers: { 'x-admin-key': key } });

async function act(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err.status === 401) {
      logout();
      toast('Tu sesión de organizador expiró.', 'err');
      return undefined;
    }
    toast(err.message, 'err', 4200);
    return undefined;
  }
}

function logout() {
  key = '';
  lockDraw();
  stage.close();
  try {
    sessionStorage.removeItem('adminKey');
  } catch {}
  renderLogin();
}

// ===========================================================================
// Acceso
// ===========================================================================
function renderLogin(message = '') {
  navTrailing.innerHTML = '';
  app.innerHTML = `<div class="view">
    <div class="large-title"><h1>Organizador</h1><p>Administra la lista, el sorteo y los resultados.</p></div>
    <form id="login" autocomplete="on">
      <div class="group">
        <label class="cell"><span class="cell-title">Contraseña</span>
          <input class="field-inline" id="pw" type="password" autocomplete="current-password" required placeholder="Requerida" autofocus></label>
      </div>
      <p class="section-footer" id="login-msg" style="color:${message ? '#e5243b' : ''}">${esc(message || 'Es la contraseña definida en ADMIN_PASSWORD del servidor.')}</p>
      <div class="mt-28"><button class="btn block" type="submit">Entrar</button></div>
    </form></div>`;
  $('#login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#login button[type=submit]');
    key = $('#pw').value;
    await busy(btn, async () => {
      try {
        state = await api('/state');
        try {
          sessionStorage.setItem('adminKey', key);
        } catch {}
        render();
      } catch (err) {
        key = '';
        const msg = $('#login-msg');
        msg.textContent = err.status === 401 ? 'Contraseña incorrecta.' : err.message;
        msg.style.color = '#e5243b';
        $('#pw').select();
      }
    });
  });
}

// ===========================================================================
// Panel
// ===========================================================================
const PHASE = {
  setup: { label: 'Preparando', badge: 'orange' },
  open: { label: 'Quinielas abiertas', badge: 'green' },
  drawing: { label: 'Sorteo en curso', badge: 'accent' },
  revealed: { label: 'Resultados revelados', badge: '' },
};

async function refresh({ quiet = false } = {}) {
  const next = await act(() => api('/state'));
  if (!next) return;
  if (next.phase !== state?.phase) lockDraw(); // reinicio/nuevo sorteo: no mostrar datos viejos
  state = next;
  if (quiet) {
    // Actualización silenciosa: sólo repinta lo que no se está editando.
    const s = $('#status');
    if (s) s.innerHTML = statusHTML();
    if (tab === 'people') $('#tab-body').innerHTML = peopleHTML();
    if (tab === 'draw' && !$('#draw-pw')?.value && document.activeElement?.id !== 'draw-pw') $('#tab-body').innerHTML = drawHTML();
    return;
  }
  render();
}

function render() {
  navTrailing.innerHTML = `<button class="text-btn" type="button" id="logout">Salir</button>`;
  const y = window.scrollY;
  app.innerHTML = `<div class="view">
    <div class="large-title"><h1>${esc(state.eventName)}</h1><p>Panel del organizador</p></div>
    <div id="status">${statusHTML()}</div>
    <div class="segmented mt-28" role="tablist" id="tabs">
      ${[
        ['people', 'Participantes'],
        ['draw', 'Sorteo'],
        ['list', 'Lista'],
        ['settings', 'Ajustes'],
      ]
        .map(([id, label]) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${tab === id}">${label}</button>`)
        .join('')}
    </div>
    <div id="tab-body"></div>
  </div>`;
  renderTab();
  window.scrollTo(0, y);
}

function statusHTML() {
  const { phase, guests, minQuinielas } = state;
  const drawn = guests.filter((g) => g.drawn_at).length;
  const joined = guests.filter((g) => g.claimed_at).length;
  const totalQ = guests.reduce((s, g) => s + g.quinielas, 0);
  const potCents = guests.reduce((s, g) => s + (g.owed_cents || 0), 0);
  const withQ = guests.filter((g) => g.quinielas > 0).length;
  const minReq = Math.max(1, minQuinielas);
  const ready = guests.filter((g) => g.quinielas >= minReq).length;
  const p = PHASE[phase] || PHASE.setup;

  let body = '';
  let actions = '';
  let progress = null; // [valor, texto]
  if (phase === 'setup') {
    body = guests.length
      ? `Hay ${plural(guests.length, 'invitado', 'invitados')}. Cuando la lista esté completa, abre las quinielas. Los papelitos todavía no se generan.`
      : 'Empieza cargando la lista de invitados en la pestaña Lista.';
    actions = `<button class="btn block" type="button" data-act="open" ${guests.length >= 3 ? '' : 'disabled'}>Abrir quinielas</button>`;
  } else if (phase === 'open') {
    progress = [ready, minReq === 1 ? 'ya llenaron su quiniela' : `llenaron ${minReq} quinielas`];
    body =
      ready === guests.length
        ? 'Todos llenaron su quiniela. Cuando estén listos, inicia el sorteo: se cerrarán las quinielas y se generarán los papelitos al azar en ese momento.'
        : 'Comparte el enlace para que todos llenen su quiniela. Los papelitos no existen todavía: se generan al azar cuando inicies el sorteo, así nadie (ni tú) puede hacer trampa.';
    actions = `<button class="btn block" type="button" data-act="start-draw">Iniciar sorteo</button>`;
  } else if (phase === 'drawing') {
    progress = [drawn, 'ya vieron su papelito'];
    body =
      drawn === guests.length
        ? 'Todos sacaron su papelito. Cuando hagan el intercambio, revela los resultados.'
        : 'Las quinielas están cerradas y cada quien ya puede sacar su papelito.';
    actions = `<button class="btn block" type="button" data-act="reveal">Revelar resultados</button>`;
  } else {
    body = 'Todos pueden ver quién le regaló a quién y el ranking de quinielas.';
    actions = `<button class="btn block gray" type="button" data-act="unreveal">Ocultar resultados</button>`;
  }
  if (phase === 'drawing' || phase === 'revealed') {
    actions += `<button class="btn block tinted" type="button" data-act="stage" style="margin-top:10px">${icon('sparkles')} Pantalla de revelación</button>`;
  }
  const pct = progress && guests.length ? Math.round((progress[0] / guests.length) * 100) : 0;

  return `<div class="progress-card">
      <div class="progress-top" style="align-items:center"><span class="badge ${p.badge}">${p.label}</span>
        <button class="text-btn" type="button" data-act="copy" style="height:32px;padding:0 4px;font-size:15px">${icon('copy')} Copiar enlace</button></div>
      ${
        progress
          ? `<div class="progress-top" style="margin-top:14px"><span class="progress-num">${progress[0]} <small>de ${guests.length}</small></span><span class="muted" style="font-size:15px">${progress[1]}</span></div>
             <div class="bar"><i style="width:${pct}%"></i></div>`
          : ''
      }
      ${
        phase === 'setup'
          ? ''
          : `<div class="kpis">
              <div class="kpi"><span class="kpi-num">${totalQ}</span><span class="kpi-label">${totalQ === 1 ? 'Quiniela llenada' : 'Quinielas llenadas'}</span></div>
              <div class="kpi"><span class="kpi-num">${withQ}<small>/${guests.length}</small></span><span class="kpi-label">Personas jugando</span></div>
              <div class="kpi gold"><span class="kpi-num">${money(potCents)}</span><span class="kpi-label">Acumulado${
                state.quinielaCostCents ? ` · ${money(state.quinielaCostCents)} c/u` : ''
              }</span></div>
            </div>`
      }
      <div class="meta-row" style="flex-wrap:wrap"><span><b>${joined}</b> entraron</span><span><b>${guests.length}</b> invitados</span>${
        !state.quinielaCostCents && phase !== 'revealed' && phase !== 'drawing' ? '<span>Sin costo por quiniela (ponlo en Ajustes)</span>' : ''
      }</div>
      <p style="font-size:15px;color:var(--label-2);margin:14px 0 16px">${esc(body)}</p>
      ${actions}
    </div>`;
}

function renderTab() {
  $$('#tabs [data-tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === tab));
  const body = $('#tab-body');
  if (tab === 'people') body.innerHTML = peopleHTML();
  if (tab === 'draw') body.innerHTML = drawHTML();
  if (tab === 'list') renderList(body);
  if (tab === 'settings') renderSettings(body);
}

// ---------------------------------------------------------------- Participantes
function peopleHTML() {
  const { guests, phase } = state;
  if (!guests.length) {
    return `<div class="empty">${icon('people')}<h2>Sin invitados</h2><p>Carga la lista en la pestaña Lista.</p></div>`;
  }
  const fams = new Map();
  for (const g of guests) {
    if (!fams.has(g.family)) fams.set(g.family, []);
    fams.get(g.family).push(g);
  }
  const drawPhase = phase === 'drawing' || phase === 'revealed';
  return (drawPhase ? papelitosSummaryHTML() : '') + [...fams]
    .map(
      ([fam, gs]) => `<section class="section"><div class="section-header"><h2>${esc(fam)}</h2><span>${gs.length}</span></div><div class="group">${gs
        .map((g) => {
          const sub = [
            drawPhase
              ? g.drawn_at
                ? `Vio su papelito ${relTime(g.drawn_at)}`
                : g.claimed_at
                ? 'Aún no ve su papelito'
                : 'No ha entrado a la página'
              : g.claimed_at
              ? 'Entró'
              : 'No ha entrado',
            g.quinielas ? plural(g.quinielas, 'quiniela', 'quinielas') : null,
            g.owed_cents ? `debe ${money(g.owed_cents)}` : null,
            g.wishes?.length ? plural(g.wishes.length, 'idea de regalo', 'ideas de regalo') : null,
            g.note ? `“${g.note}”${g.note_families?.length ? ` (la ${g.note_families.length === 1 ? 've 1 familia' : `ven ${g.note_families.length} familias`})` : ''}` : null,
          ]
            .filter(Boolean)
            .join(' · ');
          const badge =
            phase === 'setup'
              ? ''
              : phase === 'open'
              ? g.quinielas >= Math.max(1, state.minQuinielas)
                ? '<span class="badge green">Quiniela lista</span>'
                : '<span class="badge orange">Sin quiniela</span>'
              : g.drawn_at
              ? '<span class="badge green">Ya lo vio</span>'
              : '<span class="badge orange">No lo ha visto</span>';
          return `<button class="cell has-avatar" type="button" data-guest="${g.id}">${avatar(g.name)}
            <span class="cell-body"><span class="cell-title">${esc(g.name)}</span><span class="cell-sub">${esc(sub)}</span></span>
            <span class="cell-trailing">${badge}${icon('chevronRight', 'chevron')}</span></button>`;
        })
        .join('')}</div></section>`
    )
    .join('');
}

/** Quién ya vio su papelito (al menos una vez) y quién falta. No dice a quién le tocó. */
function papelitosSummaryHTML() {
  const { guests } = state;
  const pending = guests.filter((g) => !g.drawn_at);
  const seen = guests.length - pending.length;
  const names = (list) => list.map((g) => esc(g.name)).join(', ');
  const noLogin = pending.filter((g) => !g.claimed_at);
  const cell = pending.length
    ? `<div class="cell has-icon"><span class="icon-tile orange">${icon('hourglass')}</span>
        <span class="cell-body"><span class="cell-title">${pending.length === 1 ? 'Falta 1 persona' : `Faltan ${pending.length} personas`} por ver su papelito</span>
        <span class="cell-sub">${names(pending)}</span></span></div>${
          noLogin.length
            ? `<div class="cell has-icon"><span class="icon-tile gray">${icon('person')}</span>
                <span class="cell-body"><span class="cell-title">${noLogin.length === 1 ? '1 no ha entrado' : `${noLogin.length} no han entrado`} a la página</span>
                <span class="cell-sub">${names(noLogin)}. Mándales el enlace.</span></span></div>`
            : ''
        }`
    : `<div class="cell has-icon"><span class="icon-tile green">${icon('check')}</span>
        <span class="cell-body"><span class="cell-title">Todos ya vieron su papelito</span>
        <span class="cell-sub">Las ${guests.length} personas ya saben a quién le regalan.</span></span></div>`;
  return `<section class="section"><div class="section-header"><h2>Papelitos</h2><span>${seen} de ${guests.length} ya lo vieron</span></div>
      <div class="group">${cell}</div>
      <p class="section-footer">Sólo muestra quién ya vio su papelito, no a quién le tocó.</p></section>`;
}

function openGuestSheet(g) {
  sheet(
    (panel, close) => {
      const rows = [
        ...(state.phase === 'drawing' || state.phase === 'revealed'
          ? [
              [
                'Le regala a',
                drawData
                  ? drawData.pairs.get(g.id)
                    ? `<b style="color:var(--accent);font-weight:600">${esc(drawData.pairs.get(g.id).receiver)}</b>`
                    : 'Sin asignar'
                  : `<span class="muted">${icon('lock', '').replace('class="i "', 'class="i" style="display:inline-block;vertical-align:-2px;margin-right:4px"')}Bloqueado (pestaña Sorteo)</span>`,
              ],
            ]
          : []),
        ['Familia', esc(g.family)],
        ['Entró', g.claimed_at ? esc(relTime(g.claimed_at)) : 'No'],
        ['Dispositivos con sesión', String(g.sessions)],
        ['Quinielas', String(g.quinielas)],
        ...(g.owed_cents || state.quinielaCostCents ? [['A pagar', `<b style="color:var(--label)">${money(g.owed_cents || 0)}</b>`]] : []),
        ['Papelito', g.drawn_at ? `Lo vio ${esc(relTime(g.drawn_at))}` : state.phase === 'drawing' || state.phase === 'revealed' ? 'No lo ha visto' : 'Aún no hay sorteo'],
      ];
      panel.innerHTML = `
        ${ui.sheetBar()}
        <div class="pin-head">${avatar(g.name, 'lg')}<h2>${esc(g.name)}</h2></div>
        <div class="section" style="margin-top:20px"><div class="group">${rows
          .map(([k, v]) => `<div class="cell"><span class="cell-body cell-title">${k}</span><span class="cell-trailing">${v}</span></div>`)
          .join('')}</div></div>
        <form class="section" id="note-form" autocomplete="off">
          <div class="section-header"><h2>¿Quién es?</h2></div>
          <div class="group"><label class="cell"><input class="field-inline" id="g-note" style="text-align:left" maxlength="120" placeholder="Ej. es la mamá de Anette" aria-label="Nota de quién es ${esc(g.name)}" value="${esc(g.note || '')}"></label></div>
          <p class="section-footer">Para quien no lo conoce. Aparece en el papelito de quien le toque regalarle y junto a su nombre en las quinielas. Déjalo vacío si todos lo conocen.</p>
          <div class="section-header" style="margin-top:18px"><h2>¿Qué familias la ven?</h2></div>
          <div class="group">${(state.familyNames || [])
            .map(
              (f) => `<label class="cell"><span class="cell-body"><span class="cell-title">${esc(f)}</span>${
                f === g.family ? '<span class="cell-sub">Su familia</span>' : ''
              }</span><span class="switch"><input type="checkbox" data-note-fam="${esc(f)}" aria-label="${esc(f)} ve la nota"${(g.note_families || []).includes(f) ? 'checked' : ''}><span></span></span></label>`
            )
            .join('')}</div>
          <p class="section-footer" id="g-note-who"></p>
          <button class="btn block tinted" type="submit" id="g-note-save" disabled style="margin-top:12px">Guardar nota</button>
        </form>
        <div class="section"><div class="section-header"><h2>Ideas de regalo</h2><span>${g.wishes?.length || 0} de 8</span></div>${
          g.wishes?.length
            ? `<div class="group">${g.wishes
                .map((w) => {
                  let host = '';
                  try {
                    host = w.url ? new URL(w.url).hostname.replace(/^www\./, '') : '';
                  } catch {}
                  return `<div class="cell"><span class="cell-body"><span class="cell-title wish-text">${esc(w.text || `Enlace de ${host}`)}</span>${
                    w.url ? `<span class="cell-sub">${esc(host)}</span>` : ''
                  }</span><button class="icon-btn wish-del" type="button" data-del-wish="${w.id}" aria-label="Borrar idea">${icon('trash')}</button></div>`;
                })
                .join('')}</div>`
            : '<div class="group"><div class="cell"><span class="cell-body muted">Todavía no deja ideas.</span></div></div>'
        }<p class="section-footer">Las escribe cada quien desde su página. Sólo las ve quien le regala, debajo de su papelito. Borra alguna sólo si no es apropiada.</p></div>
        ${
          g.claimed_at
            ? `<div class="section"><div class="group"><button class="cell destructive" type="button" id="reset-pin">Restablecer PIN</button></div>
               <p class="section-footer">Úsalo si olvidó su PIN o si alguien más entró con su nombre. Se cerrarán sus sesiones y deberá crear un PIN nuevo. Sus quinielas y su papelito se conservan.</p></div>`
            : ''
        }`;
      $('[data-close]', panel).addEventListener('click', () => close());
      const noteInput = $('#g-note', panel);
      const noteBtn = $('#g-note-save', panel);
      const norm = (s) => s.replace(/\s+/g, ' ').trim();
      const picked = () => $$('[data-note-fam]', panel).filter((c) => c.checked).map((c) => c.dataset.noteFam);
      const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
      const syncNote = () => {
        const fams = picked();
        noteBtn.disabled = norm(noteInput.value) === (g.note || '') && sameSet(fams, g.note_families || []);
        $('#g-note-who', panel).textContent = fams.length
          ? `Sólo la ${fams.length === 1 ? 've esa familia' : `ven esas ${fams.length} familias`}; el resto no la ve en su papelito ni en las quinielas. Nunca sale en la pantalla de revelación.`
          : 'Si no marcas ninguna, la ven todos. Nunca sale en la pantalla de revelación.';
      };
      syncNote();
      noteInput.addEventListener('input', syncNote);
      panel.addEventListener('change', (e) => e.target.matches('[data-note-fam]') && syncNote());
      $('#note-form', panel).addEventListener('submit', (e) => {
        e.preventDefault();
        busy(noteBtn, async () => {
          const r = await act(() => api(`/guests/${g.id}/note`, { method: 'POST', body: { note: noteInput.value, families: picked() } }));
          if (!r) return;
          g.note = r.note;
          g.note_families = r.families;
          noteInput.value = r.note;
          toast(r.note ? 'Nota guardada' : 'Nota borrada');
          await refresh({ quiet: true });
        }).then(syncNote);
      });
      panel.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-del-wish]');
        if (!b) return;
        const ok = await confirm('¿Borrar esta idea?', `${g.name} ya no la tendrá en su lista y quien le regala dejará de verla.`, { confirmLabel: 'Borrar', destructive: true });
        if (!ok) return;
        const r = await act(() => api(`/wishes/${b.dataset.delWish}`, { method: 'DELETE' }));
        if (!r) return;
        g.wishes = g.wishes.filter((w) => w.id !== Number(b.dataset.delWish));
        b.closest('.cell').remove();
        toast('Idea borrada');
        await refresh({ quiet: true });
      });
      $('#reset-pin', panel)?.addEventListener('click', async () => {
        const ok = await confirm(`¿Restablecer el PIN de ${g.name}?`, 'Tendrá que crear uno nuevo la próxima vez que entre.', { confirmLabel: 'Restablecer', destructive: true });
        if (!ok) return;
        const r = await act(() => api(`/guests/${g.id}/reset-pin`, { method: 'POST' }));
        if (r) {
          close();
          toast('PIN restablecido');
          await refresh();
        }
      });
    },
    { label: g.name }
  );
}

// ---------------------------------------------------------------- Sorteo (quién le regala a quién)
const inlineIcon = (name) => icon(name, '').replace('class="i "', 'class="i" style="display:inline-block;vertical-align:-2px;margin-right:4px"');

function drawHTML() {
  const { guests, phase } = state;
  if (phase === 'setup' || phase === 'open') {
    return `<div class="empty">${icon('lock')}<h2>Aún no hay sorteo</h2><p>Los papelitos se generan al azar cuando presionas “Iniciar sorteo”. Hasta entonces nadie, ni tú, puede saber quién le regala a quién.</p></div>`;
  }
  const drawn = guests.filter((g) => g.drawn_at).length;
  if (!drawData) {
    return `<div class="empty" style="padding-bottom:8px">${icon('lock')}<h2>Sorteo bloqueado</h2><p>Para ver quién le regala a quién, escribe otra vez la contraseña del organizador. ${drawn} de ${guests.length} ya sacaron su papelito.</p></div>
      <form id="draw-unlock" autocomplete="off">
        <div class="group"><label class="cell"><span class="cell-title">Contraseña</span>
          <input class="field-inline" id="draw-pw" type="password" autocomplete="current-password" required placeholder="Requerida"></label></div>
        <p class="section-footer" id="draw-msg">Se vuelve a bloquear al cambiar de pestaña o recargar la página.</p>
        <div class="mt-28"><button class="btn block" type="submit">${icon('eye')} Ver sorteo</button></div>
      </form>`;
  }
  const { check } = drawData;
  const ok = check.valid && check.givers === check.guests && check.receivers === check.guests;
  const verify = `<div class="group"><div class="cell has-icon"><span class="icon-tile ${ok ? 'green' : 'red'}">${icon(ok ? 'check' : 'exclamation')}</span>
      <span class="cell-body"><span class="cell-title">${ok ? 'Sorteo verificado' : 'El sorteo tiene un problema'}</span>
      <span class="cell-sub">${check.givers} de ${check.guests} dan · ${check.receivers} de ${check.guests} reciben · ${
        ok ? `sin repetidos${state.avoidSameFamily ? ' ni regalos en la misma familia' : ''}` : 'reinicia el sorteo'
      }</span></span></div></div>`;
  const fams = new Map();
  for (const g of guests) {
    if (!fams.has(g.family)) fams.set(g.family, []);
    fams.get(g.family).push(g);
  }
  return `<p class="section-footer" style="padding-top:0;margin-bottom:4px">${inlineIcon('eye')}Sólo tú ves esto. ${drawn} de ${guests.length} ya sacaron su papelito.</p>
    ${verify}
    ${[...fams]
      .map(
        ([fam, gs]) => `<section class="section"><div class="section-header ed-cols"><h2>${esc(fam)} · da</h2><span>recibe ${icon('gift')}</span></div><div class="group">${gs
          .map((g) => {
            const p = drawData.pairs.get(g.id);
            return `<div class="cell has-avatar">${avatar(g.name)}
              <span class="cell-body"><span class="cell-title">${esc(g.name)}</span><span class="cell-sub">${g.drawn_at ? `Lo sacó ${esc(relTime(g.drawn_at))}` : 'Aún no lo saca'}</span></span>
              <span class="cell-trailing"><span class="pairs-arrow" style="color:var(--gold)">${icon('arrowRight')}</span>
                <span style="text-align:right"><span style="display:block;color:var(--label);font-weight:600">${esc(p?.receiver || '—')}</span><span style="display:block;font-size:13px">${esc(p?.receiver_family || '')}</span></span></span>
            </div>`;
          })
          .join('')}</div></section>`
      )
      .join('')}
    <div class="mt-28"><button class="btn block gray" type="button" id="draw-lock">${icon('lock')} Bloquear</button></div>`;
}

async function unlockDraw(form) {
  const input = $('#draw-pw', form);
  const btn = $('button[type=submit]', form);
  await busy(btn, async () => {
    try {
      const r = await api('/draw', { method: 'POST', body: { password: input.value } });
      drawData = { pairs: new Map(r.pairs.map((p) => [p.giver_id, p])), check: r.check };
      $('#tab-body').innerHTML = drawHTML();
    } catch (err) {
      if (err.status === 401) {
        logout();
        toast('Tu sesión de organizador expiró.', 'err');
        return;
      }
      const msg = $('#draw-msg');
      if (msg) {
        msg.textContent = err.message;
        msg.style.color = '#e5243b';
      }
      input.value = '';
      input.focus();
    }
  });
}

// ---------------------------------------------------------------- Lista
function renderList(body) {
  const locked = state.phase !== 'setup';
  body.innerHTML = `
    <section class="section">
      <div class="section-header"><h2>Invitados por familia</h2></div>
      <textarea class="field" id="list" spellcheck="false" autocapitalize="words" ${locked ? 'disabled' : ''}
        placeholder="Familia García: Juan, María, Pedro&#10;Familia López: Ana, Luis&#10;Familia Pérez: Rosa, Toño, Carmen">${esc(state.listText)}</textarea>
      <p class="section-footer">${
        locked
          ? 'La lista quedó fija al abrir el sorteo. Para cambiarla, reinicia el sorteo desde Ajustes.'
          : 'Una familia por línea: <code>Familia: nombre, nombre</code>. También puedes escribir <code># Familia</code> y debajo un nombre por línea. Los nombres deben ser únicos; quien ya creó PIN lo conserva si su nombre no cambia.'
      }</p>
      <p class="section-footer" id="list-preview"></p>
    </section>
    ${locked ? '' : `<div class="mt-28"><button class="btn block" type="button" id="save-list">Guardar lista</button></div>`}`;
  const ta = $('#list');
  const preview = () => {
    const fams = ta.value.split(/\r?\n/).filter((l) => l.trim());
    const people = parsePreview(ta.value);
    $('#list-preview').textContent = fams.length ? `Vista previa: ${plural(people.families, 'familia', 'familias')}, ${plural(people.guests, 'invitado', 'invitados')}.` : '';
  };
  ta.addEventListener('input', () => {
    listDirty = ta.value !== state.listText;
    preview();
  });
  preview();
  $('#save-list')?.addEventListener('click', (e) =>
    busy(e.currentTarget, async () => {
      const r = await act(() => api('/guests', { method: 'POST', body: { text: ta.value } }));
      if (!r) return;
      listDirty = false;
      toast(`Lista guardada: ${plural(r.guests, 'invitado', 'invitados')}`);
      await refresh();
    })
  );
}

// Mismo criterio que el servidor, sólo para mostrar conteos.
function parsePreview(text) {
  let families = 0;
  let guests = 0;
  let current = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (line.startsWith('#')) {
      families++;
      current = true;
    } else if (colon > -1) {
      families++;
      current = true;
      guests += line.slice(colon + 1).split(',').filter((m) => m.trim()).length;
    } else {
      if (!current) {
        families++;
        current = true;
      }
      guests += line.split(',').filter((m) => m.trim()).length;
    }
  }
  return { families, guests };
}

// ---------------------------------------------------------------- Ajustes
function renderSettings(body) {
  const locked = state.phase !== 'setup';
  const costLocked = state.phase === 'drawing' || state.phase === 'revealed';
  let minQ = state.minQuinielas;
  const costText = (c) => (c % 100 ? (c / 100).toFixed(2) : String(c / 100));
  body.innerHTML = `
    <section class="section">
      <div class="group">
        <label class="cell"><span class="cell-title">Nombre</span><input class="field-inline" id="s-name" maxlength="80" value="${esc(state.eventName)}" autocomplete="off"></label>
        <div class="cell"><span class="cell-body"><span class="cell-title">Quinielas mínimas</span><span class="cell-sub">Recomendado por persona</span></span>
          <span class="stepper-value" id="s-min-val">${minQ}</span>
          <span class="stepper"><button type="button" id="s-min-dec" aria-label="Menos">−</button><button type="button" id="s-min-inc" aria-label="Más">+</button></span></div>
        <label class="cell"><span class="cell-body"><span class="cell-title">Costo por quiniela</span><span class="cell-sub">Se paga antes de iniciar el sorteo</span></span>
          <span class="money-input"><span aria-hidden="true">$</span><input class="field-inline" id="s-cost" inputmode="decimal" autocomplete="off" placeholder="0" value="${
            state.quinielaCostCents ? costText(state.quinielaCostCents) : ''
          }" aria-label="Costo por quiniela en pesos" ${costLocked ? 'disabled' : ''}></span></label>
        <label class="cell"><span class="cell-body"><span class="cell-title">Para pagar antes</span><span class="cell-sub">A quién contactar</span></span>
          <input class="field-inline" id="s-contact" maxlength="40" placeholder="Nombre" value="${esc(state.paymentContact || '')}" autocomplete="off"></label>
        <label class="cell"><span class="cell-body"><span class="cell-title">Evitar misma familia</span><span class="cell-sub">Nadie le regala a alguien de su familia</span></span>
          <span class="switch"><input type="checkbox" id="s-fam" ${state.avoidSameFamily ? 'checked' : ''} ${locked ? 'disabled' : ''}><span></span></span></label>
      </div>
      <p class="section-footer">El costo se muestra a los invitados al llenar cada quiniela, con el aviso de que se paga antes de iniciar el sorteo: el día de la cena o antes, con la persona de “Para pagar antes”. Déjalo en 0 si son gratis${
        costLocked ? '; ya no se puede cambiar porque las quinielas están cerradas' : '. Si lo cambias, las quinielas ya creadas conservan su costo original'
      }. Las quinielas mínimas sirven de referencia: verás quién no las ha llenado y se te avisará antes de iniciar el sorteo.${
        locked ? ' La regla de familias sólo puede cambiarse antes de abrir las quinielas.' : ''
      }</p>
    </section>
    <div class="mt-28"><button class="btn block" type="button" id="s-save" disabled>Guardar cambios</button></div>
    ${
      state.phase === 'setup'
        ? ''
        : `<section class="section" style="margin-top:40px"><div class="group"><button class="cell destructive" type="button" id="s-reset">Reiniciar sorteo</button></div>
           <p class="section-footer">Borra los papelitos y todas las quinielas y regresa a “Preparando”. La lista y los PIN se conservan.</p></section>`
    }`;
  const saveBtn = $('#s-save');
  // "50", "50.5", "1,000" → centavos; null si no es válido.
  const parseCost = (v) => {
    const t = String(v).replace(/[\s,$]/g, '');
    if (t === '') return 0;
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
    const c = Math.round(parseFloat(t) * 100);
    return c <= 10_000_000 ? c : null;
  };
  const fitCost = () => {
    const i = $('#s-cost');
    i.style.setProperty('--chars', Math.max(1, (i.value || i.placeholder).length));
  };
  const mark = () => {
    fitCost();
    const cost = parseCost($('#s-cost').value);
    $('#s-cost').style.color = cost === null ? '#e5243b' : '';
    settingsDirty =
      $('#s-name').value.trim() !== state.eventName ||
      $('#s-contact').value.trim() !== (state.paymentContact || '') ||
      minQ !== state.minQuinielas ||
      $('#s-fam').checked !== state.avoidSameFamily ||
      (cost !== null && cost !== state.quinielaCostCents);
    saveBtn.disabled = !settingsDirty || !$('#s-name').value.trim() || cost === null;
  };
  const setMin = (v) => {
    minQ = Math.max(0, Math.min(20, v));
    $('#s-min-val').textContent = minQ;
    $('#s-min-dec').disabled = minQ <= 0;
    $('#s-min-inc').disabled = minQ >= 20;
    mark();
  };
  setMin(minQ);
  $('#s-min-dec').addEventListener('click', () => setMin(minQ - 1));
  $('#s-min-inc').addEventListener('click', () => setMin(minQ + 1));
  $('#s-name').addEventListener('input', mark);
  $('#s-contact').addEventListener('input', mark);
  $('#s-cost').addEventListener('input', mark);
  $('#s-fam').addEventListener('change', mark);
  saveBtn.addEventListener('click', () =>
    busy(saveBtn, async () => {
      const payload = { eventName: $('#s-name').value.trim(), minQuinielas: minQ, paymentContact: $('#s-contact').value.trim() };
      if (!locked) payload.avoidSameFamily = $('#s-fam').checked;
      const cost = parseCost($('#s-cost').value);
      if (!costLocked && cost !== null && cost !== state.quinielaCostCents) {
        const existing = state.guests.reduce((n, g) => n + g.quinielas, 0);
        if (existing > 0) {
          const ok = await confirm(
            `Cambiar costo a ${money(cost)}`,
            `Ya hay ${plural(existing, 'quiniela', 'quinielas')} que conservan su costo original. El nuevo costo aplica sólo a las quinielas que se creen a partir de ahora.`,
            { confirmLabel: 'Cambiar' }
          );
          if (!ok) return;
        }
        payload.quinielaCostCents = cost;
      }
      const r = await act(() => api('/settings', { method: 'POST', body: payload }));
      if (!r) return;
      settingsDirty = false;
      toast('Ajustes guardados');
      await refresh();
    })
  );
  $('#s-reset')?.addEventListener('click', async () => {
    const ok = await confirm('¿Reiniciar el sorteo?', 'Se borrarán todos los papelitos y quinielas. Escribe REINICIAR para confirmar.', {
      confirmLabel: 'Reiniciar',
      destructive: true,
      requireText: 'REINICIAR',
    });
    if (!ok) return;
    const r = await act(() => api('/reset', { method: 'POST', body: { confirm: 'REINICIAR' } }));
    if (r) {
      toast('Sorteo reiniciado');
      await refresh();
    }
  });
}

// ---------------------------------------------------------------- Pantalla de revelación
function openStageSheet() {
  const needsPw = state.phase !== 'revealed';
  sheet(
    (panel, close) => {
      panel.innerHTML = `
        ${ui.sheetBar('Pantalla de revelación')}
        <div class="section" style="margin-top:8px"><div class="group">
          <div class="cell has-icon"><span class="icon-tile navy">${icon('gift')}</span>
            <span class="cell-body"><span class="cell-title">Revela uno por uno</span><span class="cell-sub">Toca a cada invitado para mostrar, con animación, a quién le regala.</span></span></div>
          <div class="cell has-icon"><span class="icon-tile red">${icon('trophy')}</span>
            <span class="cell-body"><span class="cell-title">Quiniela en vivo</span><span class="cell-sub">El ranking se recalcula con cada papelito revelado y al final se anuncia la quiniela ganadora.</span></span></div>
          <div class="cell has-icon"><span class="icon-tile gray">${icon('key')}</span>
            <span class="cell-body"><span class="cell-title">Atajos</span><span class="cell-sub">Espacio: revelar al azar o continuar · F: pantalla completa</span></span></div>
        </div>
        <p class="section-footer">El avance se guarda en este dispositivo: si cierras la pantalla, retomas donde te quedaste. Conéctalo a la tele o al proyector antes de abrirla.</p></div>
        <form id="stage-form" autocomplete="off">
          ${
            needsPw
              ? `<div class="group"><label class="cell"><span class="cell-title">Contraseña</span>
                  <input class="field-inline" id="stage-pw" type="password" autocomplete="current-password" required placeholder="Requerida" data-autofocus></label></div>`
              : ''
          }
          <p class="section-footer" id="stage-msg">${
            needsPw ? 'Muestra quién le regala a quién: escribe otra vez la contraseña y ábrela sólo frente a todos.' : 'Los resultados ya están revelados.'
          }</p>
          <div style="margin-top:20px"><button class="btn block gold" type="submit">${icon('sparkles')} Abrir pantalla completa</button></div>
        </form>`;
      $('[data-close]', panel).addEventListener('click', () => close());
      const form = $('#stage-form', panel);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        // Pedir pantalla completa aquí mismo, mientras el navegador lo cuenta como acción del usuario.
        stage.enterFullscreen();
        const input = $('#stage-pw', panel);
        busy($('button[type=submit]', form), async () => {
          try {
            const data = await api('/presentation', { method: 'POST', body: { password: input?.value || '' } });
            close();
            stage.open(data);
          } catch (err) {
            stage.exitFullscreen();
            if (err.status === 401) {
              close();
              logout();
              toast('Tu sesión de organizador expiró.', 'err');
              return;
            }
            const msg = $('#stage-msg', panel);
            msg.textContent = err.message;
            msg.style.color = '#e5243b';
            if (input) {
              input.value = '';
              input.focus();
            }
          }
        });
      });
    },
    { label: 'Pantalla de revelación' }
  );
}

// ---------------------------------------------------------------- Acciones de fase
async function phaseAction(name, btn) {
  const { guests } = state;
  if (name === 'stage') return openStageSheet();
  if (name === 'copy') {
    const link = location.origin + '/';
    try {
      await navigator.clipboard.writeText(link);
      toast('Enlace copiado');
    } catch {
      await ui.alert({ title: 'Enlace para compartir', message: link });
    }
    return;
  }
  if (name === 'open') {
    if (listDirty) return toast('Guarda la lista antes de abrir las quinielas.', 'err');
    const ok = await confirm(
      'Abrir quinielas',
      `Los ${plural(guests.length, 'invitado', 'invitados')} podrán entrar y llenar sus quinielas. La lista y la regla de familias ya no se podrán editar. Los papelitos se generan después, al iniciar el sorteo.`,
      { confirmLabel: 'Abrir' }
    );
    if (!ok) return;
    const r = await busy(btn, () => act(() => api('/open', { method: 'POST' })));
    if (r) toast('Quinielas abiertas');
  } else if (name === 'start-draw') {
    const minReq = Math.max(1, state.minQuinielas);
    const missing = guests.filter((g) => g.quinielas < minReq);
    const who = missing.slice(0, 4).map((g) => g.name).join(', ') + (missing.length > 4 ? ` y ${missing.length - 4} más` : '');
    const ok = await confirm(
      'Iniciar sorteo',
      (missing.length
        ? `${missing.length === 1 ? 'Falta 1 persona' : `Faltan ${missing.length} personas`} por llenar su quiniela (${who}). `
        : '') +
        `Se cerrarán las quinielas y se generarán los papelitos al azar${state.avoidSameFamily ? ', sin regalos dentro de la misma familia' : ''}. Esto no se puede deshacer.`,
      { confirmLabel: 'Iniciar', destructive: missing.length > 0 }
    );
    if (!ok) return;
    const r = await busy(btn, () => act(() => api('/start-draw', { method: 'POST' })));
    if (r) toast('Sorteo iniciado');
  } else if (name === 'reveal') {
    const pending = guests.filter((g) => !g.drawn_at).length;
    const ok = await confirm(
      'Revelar resultados',
      pending ? `Aún ${pending === 1 ? 'falta 1 persona' : `faltan ${pending} personas`} por sacar papelito. Si revelas, ya no podrán sacarlo desde la página.` : 'Todos verán quién le regaló a quién y el ranking de quinielas.',
      { confirmLabel: 'Revelar', destructive: pending > 0 }
    );
    if (!ok) return;
    const r = await busy(btn, () => act(() => api('/reveal', { method: 'POST' })));
    if (r) toast('Resultados revelados');
  } else if (name === 'unreveal') {
    const r = await busy(btn, () => act(() => api('/unreveal', { method: 'POST' })));
    if (r) toast('Resultados ocultos');
  }
  await refresh();
}

// ---------------------------------------------------------------- Eventos
app.addEventListener('click', async (e) => {
  if (!state || !key) return;
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) {
    if (tab === tabBtn.dataset.tab) return;
    if ((tab === 'list' && listDirty) || (tab === 'settings' && settingsDirty)) {
      const ok = await confirm('¿Descartar cambios?', 'Tienes cambios sin guardar en esta pestaña.', { confirmLabel: 'Descartar', destructive: true });
      if (!ok) return;
    }
    listDirty = settingsDirty = false;
    lockDraw();
    tab = tabBtn.dataset.tab;
    try {
      sessionStorage.setItem('adminTab', tab);
    } catch {}
    renderTab();
    return;
  }
  if (e.target.closest('#draw-lock')) {
    lockDraw();
    $('#tab-body').innerHTML = drawHTML();
    return;
  }
  const a = e.target.closest('[data-act]');
  if (a) return phaseAction(a.dataset.act, a);
  const g = e.target.closest('[data-guest]');
  if (g) {
    const guest = state.guests.find((x) => x.id === Number(g.dataset.guest));
    if (guest) openGuestSheet(guest);
  }
});
app.addEventListener('submit', (e) => {
  const form = e.target.closest('#draw-unlock');
  if (!form) return;
  e.preventDefault();
  unlockDraw(form);
});
navTrailing.addEventListener('click', (e) => {
  if (e.target.closest('#logout')) logout();
});
window.addEventListener('beforeunload', (e) => {
  if (listDirty || settingsDirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// Refresco automático de participantes.
setInterval(() => {
  if (!key || !state || document.hidden || document.querySelector('dialog[open]') || stage.isOpen()) return;
  if (tab !== 'people' && tab !== 'draw') {
    // No tocar formularios en edición; sólo el encabezado.
    act(() => api('/state')).then((n) => {
      if (n && !document.querySelector('dialog[open]')) {
        const keepList = state.listText;
        state = { ...n, listText: listDirty ? keepList : n.listText };
        const s = $('#status');
        if (s) s.innerHTML = statusHTML();
      }
    });
    return;
  }
  refresh({ quiet: true });
}, 15000);

// Arranque
if (key) {
  api('/state')
    .then((s) => {
      state = s;
      render();
    })
    .catch((err) => (err.status === 401 ? logout() : renderLogin(err.message)));
} else {
  renderLogin();
}
