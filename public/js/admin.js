// =====================================================================
// Pedazo de Cielo · Panel de administración
// =====================================================================
(() => {
  'use strict';

  const C = window.PDC_CONFIG;
  const sb = window.supabase.createClient(C.supabaseUrl, C.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'pdc-admin-auth' }
  });

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dinero = (n) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(n || 0);
  const entero = (n) => new Intl.NumberFormat('es-MX').format(n || 0);
  const hoyCDMX = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

  let avisoTimer;
  function aviso(texto, tipo = '') {
    const a = $('#aviso'); a.textContent = texto; a.className = 'aviso ' + tipo; a.hidden = false;
    clearTimeout(avisoTimer); avisoTimer = setTimeout(() => { a.hidden = true; }, tipo === 'error' ? 6000 : 2500);
  }
  function preguntar(texto, si = 'Sí', no = 'No') {
    return new Promise((resolve) => {
      const f = document.createElement('div'); f.className = 'fondo-modal';
      f.innerHTML = `<div class="hoja" role="alertdialog" aria-modal="true"><div class="hoja-cabecera"><h2 class="titulo">${esc(texto)}</h2></div>
        <div class="botones-hoja"><button class="btn btn-peligro btn-bloque" data-r="1">${esc(si)}</button>
        <button class="btn btn-secundario btn-bloque" data-r="0">${esc(no)}</button></div></div>`;
      f.addEventListener('click', (ev) => { const b = ev.target.closest('[data-r]'); if (!b && ev.target !== f) return; f.remove(); resolve(b ? b.dataset.r === '1' : false); });
      document.body.appendChild(f);
    });
  }

  // Pide el motivo de una cancelación (obligatorio); devuelve el texto o null
  function pedirMotivo(titulo) {
    return new Promise((resolve) => {
      const f = document.createElement('div'); f.className = 'fondo-modal';
      f.innerHTML = `<div class="hoja" role="dialog" aria-modal="true"><div class="hoja-cabecera"><h2 class="titulo">${esc(titulo)}</h2>
        <div class="ayuda">Escribe por qué se cancela. Es obligatorio.</div></div>
        <textarea class="motivo" maxlength="300" rows="3" placeholder="Ej. Error de captura"></textarea>
        <div class="botones-hoja"><button class="btn btn-peligro btn-bloque" data-r="1" disabled>Cancelar venta</button>
        <button class="btn btn-secundario btn-bloque" data-r="0">No cancelar</button></div></div>`;
      const ta = f.querySelector('textarea'); const ok = f.querySelector('[data-r="1"]');
      ta.addEventListener('input', () => { ok.disabled = ta.value.trim().length < 3; });
      f.addEventListener('click', (ev) => {
        const b = ev.target.closest('[data-r]'); if (!b && ev.target !== f) return; if (b && b.disabled) return;
        f.remove(); resolve(b && b.dataset.r === '1' ? ta.value.trim() : null);
      });
      document.body.appendChild(f); setTimeout(() => ta.focus(), 60);
    });
  }

  const D = { puntos: [], metodos: [], productos: [], sabores: [], prodSabores: [], metodosPunto: [], noDisponible: [], empleados: [], filas: [] };

  // =====================================================================
  // Sesión
  // =====================================================================
  async function iniciar() {
    $$('.ver').forEach((e) => { e.textContent = C.version; });
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return mostrarLogin();
    await entrarPanel();
  }
  function mostrarLogin(msg = '') { $('#v-panel').hidden = true; $('#v-login').hidden = false; $('#l-error').textContent = msg; }

  $('#f-login').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const b = $('#l-entrar'); b.disabled = true; b.textContent = 'Entrando…';
    const { error } = await sb.auth.signInWithPassword({ email: $('#l-email').value.trim(), password: $('#l-clave').value });
    b.disabled = false; b.textContent = 'Entrar';
    if (error) { $('#l-error').textContent = /invalid|credentials/i.test(error.message) ? 'Correo o contraseña incorrectos.' : error.message; return; }
    $('#l-clave').value = '';
    await entrarPanel();
  });
  $('#salir').addEventListener('click', async () => { await sb.auth.signOut({ scope: 'local' }); mostrarLogin(); });

  async function entrarPanel() {
    const { data, error } = await sb.rpc('mi_contexto');
    const ctx = data && data[0];
    if (error || !ctx || !['admin', 'creadores'].includes(ctx.rol)) {
      await sb.auth.signOut({ scope: 'local' });
      return mostrarLogin(error ? 'No hay conexión.' : 'Esta cuenta no tiene acceso al panel.');
    }
    $('#v-login').hidden = true; $('#v-panel').hidden = false;
    if (ctx.rol === 'creadores') return entrarSoloCreadores();
    $$('#pestanas button').forEach((b) => { b.hidden = false; });
    await cargarCatalogo();
    $('#f-desde').value = hoyCDMX(); $('#f-hasta').value = hoyCDMX();
    $('#i-desde').value = hoyCDMX(); $('#i-hasta').value = hoyCDMX();
    consultar();
  }

  // Coordinación de creadores: solo ve la pestaña Creadores
  async function entrarSoloCreadores() {
    $$('#pestanas button').forEach((b) => { b.hidden = b.dataset.tab !== 'creadores'; });
    $$('#pestanas button').forEach((x) => x.classList.toggle('activa', x.dataset.tab === 'creadores'));
    $$('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== 'creadores'; });
    const { data, error } = await sb.from('puntos_venta').select('id,nombre,activo').order('orden');
    if (error) return aviso('No se pudo cargar: ' + error.message, 'error');
    D.puntos = data;
    $('#g-punto').innerHTML = data.filter((p) => p.activo).map((p) => `<option value="${esc(p.id)}">${esc(p.nombre)}</option>`).join('');
    $('#g-punto').value = 'artz';
    cargarCodigos();
  }

  // ---------- Pestañas ----------
  $('#pestanas').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-tab]'); if (!b) return;
    $$('#pestanas button').forEach((x) => x.classList.toggle('activa', x === b));
    $$('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== b.dataset.tab; });
    if (b.dataset.tab === 'empleados') cargarEmpleados();
    if (b.dataset.tab === 'inventario') consultarInventario();
    if (b.dataset.tab === 'creadores') cargarCodigos();
  });

  // =====================================================================
  // Catálogo (se usa en filtros y pestañas de configuración)
  // =====================================================================
  async function cargarCatalogo() {
    const [pv, mp, pr, sa, ps, mpp, nd] = await Promise.all([
      sb.from('puntos_venta').select('*').order('orden'),
      sb.from('metodos_pago').select('*').order('orden'),
      sb.from('productos').select('*').order('orden'),
      sb.from('sabores').select('*').order('orden'),
      sb.from('producto_sabores').select('*'),
      sb.from('metodos_punto').select('*'),
      sb.from('no_disponible_punto').select('*')
    ]);
    const err = [pv, mp, pr, sa, ps, mpp, nd].find((r) => r.error);
    if (err) return aviso('No se pudo cargar el catálogo: ' + err.error.message, 'error');
    D.puntos = pv.data; D.metodos = mp.data; D.productos = pr.data; D.sabores = sa.data; D.prodSabores = ps.data; D.metodosPunto = mpp.data; D.noDisponible = nd.data;

    const opts = (arr, val, txt) => arr.map((x) => `<option value="${esc(x[val])}">${esc(x[txt])}</option>`).join('');
    $('#f-punto').innerHTML = '<option value="">Todos</option>' + opts(D.puntos, 'id', 'nombre');
    const mSel = $('#f-metodo').value;
    $('#f-metodo').innerHTML = '<option value="">Todos</option>' + opts(D.metodos, 'id', 'nombre') + '<option value="__creador">Creador de contenido</option>';
    $('#f-metodo').value = mSel;
    const gSel = $('#g-punto').value;
    $('#g-punto').innerHTML = opts(D.puntos.filter((p) => p.activo), 'id', 'nombre');
    $('#g-punto').value = gSel || 'artz';
    $('#e-punto').innerHTML = opts(D.puntos, 'id', 'nombre');
    const iSel = $('#i-punto').value;
    $('#i-punto').innerHTML = '<option value="">Todos</option>' + opts(D.puntos.filter((p) => p.usa_inventario), 'id', 'nombre');
    $('#i-punto').value = iSel;
    const dSel = $('#d-punto').value;
    $('#d-punto').innerHTML = opts(D.puntos, 'id', 'nombre');
    if (dSel) $('#d-punto').value = dSel;
    pintarCatalogo(); pintarMetodosPunto(); pintarDisponibilidad();
  }

  // =====================================================================
  // Ventas
  // =====================================================================
  async function traerFilas(filtros) {
    const paso = 1000; let desde = 0; let todas = [];
    for (;;) {
      let q = sb.from('v_ventas_detalle').select('*');
      if (filtros.desde) q = q.gte('fecha', filtros.desde);
      if (filtros.hasta) q = q.lte('fecha', filtros.hasta);
      if (filtros.punto) q = q.eq('punto_id', filtros.punto);
      if (filtros.metodo === '__creador') q = q.eq('tipo', 'creador');
      else if (filtros.metodo) q = q.eq('metodo_pago_id', filtros.metodo);
      if (filtros.estado) q = q.eq('estado', filtros.estado);
      const { data, error } = await q.order('fecha_venta', { ascending: false }).order('detalle_id', { ascending: true }).range(desde, desde + paso - 1);
      if (error) throw error;
      todas = todas.concat(data);
      if (data.length < paso) break;
      desde += paso;
    }
    return todas;
  }

  function filtrosActuales() {
    return { desde: $('#f-desde').value, hasta: $('#f-hasta').value, punto: $('#f-punto').value, metodo: $('#f-metodo').value, estado: $('#f-estado').value };
  }

  async function consultar() {
    const b = $('#b-consultar'); b.disabled = true; b.textContent = 'Consultando…';
    try {
      D.filas = await traerFilas(filtrosActuales());
    } catch (e) { aviso('Error al consultar: ' + e.message, 'error'); D.filas = []; }
    b.disabled = false; b.textContent = 'Consultar';
    // Opciones de producto y sabor según lo que hay en el periodo (incluye sabores de temporada pasados)
    const prodSel = $('#f-producto').value, sabSel = $('#f-sabor').value;
    const unicos = (k) => [...new Set(D.filas.map((f) => f[k]))].sort((a, b) => a.localeCompare(b, 'es'));
    $('#f-producto').innerHTML = '<option value="">Todos</option>' + unicos('producto').map((x) => `<option ${x === prodSel ? 'selected' : ''}>${esc(x)}</option>`).join('');
    $('#f-sabor').innerHTML = '<option value="">Todos</option>' + unicos('sabor').map((x) => `<option ${x === sabSel ? 'selected' : ''}>${esc(x)}</option>`).join('');
    pintarVentas();
  }

  function filasFiltradas() {
    const p = $('#f-producto').value, s = $('#f-sabor').value;
    return D.filas.filter((f) => (!p || f.producto === p) && (!s || f.sabor === s));
  }

  function agrupar(filas, claves) {
    const m = new Map();
    for (const f of filas) {
      const k = claves.map((c) => f[c]).join('||');
      const g = m.get(k) || Object.assign(Object.fromEntries(claves.map((c) => [c, f[c]])), { piezas: 0, ingresos: 0, ventas: new Set() });
      g.piezas += f.cantidad; g.ingresos += Number(f.importe); g.ventas.add(f.venta_id);
      m.set(k, g);
    }
    return [...m.values()].map((g) => ({ ...g, ventas: g.ventas.size })).sort((a, b) => b.piezas - a.piezas);
  }

  function tabla(cols, filas, pie) {
    return `<table class="tabla"><thead><tr>${cols.map((c) => `<th class="${c.num ? 'num' : ''}">${esc(c.t)}</th>`).join('')}</tr></thead>
      <tbody>${filas.map((f) => `<tr class="${f._clase || ''}">${cols.map((c) => `<td class="${c.num ? 'num' : ''}">${c.html ? c.html(f) : esc(c.f ? c.f(f) : f[c.k])}</td>`).join('')}</tr>`).join('') ||
      `<tr><td colspan="${cols.length}" class="vacio">Sin ventas en este periodo</td></tr>`}</tbody>
      ${pie ? `<tfoot><tr>${pie.map((p, i) => `<td class="${cols[i].num ? 'num' : ''}">${esc(p)}</td>`).join('')}</tr></tfoot>` : ''}</table>`;
  }

  const esCreador = (f) => f.tipo === 'creador';
  const pagoTexto = (f) => esCreador(f) ? `Creador de contenido${f.creador ? ' (' + f.creador + ')' : ''}`
    : f.metodo_pago + (f.tipo_tarjeta ? ' ' + ({ credito: 'crédito', debito: 'débito', amex: 'American Express' }[f.tipo_tarjeta] || '') : '');

  function pintarVentas() {
    const todas = filasFiltradas();
    const filas = todas.filter((f) => !esCreador(f));          // ventas cobradas
    const filasCreador = todas.filter(esCreador);               // pedidos sin cobro
    const activas = filas.filter((f) => f.estado === 'activa');
    const ventas = new Set(activas.map((f) => f.venta_id)).size;
    const piezas = activas.reduce((a, f) => a + f.cantidad, 0);
    const ingresos = activas.reduce((a, f) => a + Number(f.importe), 0);
    const filasCanc = filas.filter((f) => f.estado === 'cancelada');
    const canceladas = new Set(filasCanc.map((f) => f.venta_id)).size;
    const montoCanc = filasCanc.reduce((a, f) => a + Number(f.importe), 0);
    const creadorAct = filasCreador.filter((f) => f.estado === 'activa');
    const piezasCreador = creadorAct.reduce((a, f) => a + f.cantidad, 0);
    const valorCreador = creadorAct.reduce((a, f) => a + Number(f.valor_referencia || 0), 0);
    $('#kpis').innerHTML = `
      <div class="kpi azul"><span>Ventas</span><b>${entero(ventas)}</b></div>
      <div class="kpi menta"><span>Piezas vendidas</span><b>${entero(piezas)}</b></div>
      <div class="kpi crema"><span>Ingresos (precio de lista)</span><b>${dinero(ingresos)}</b></div>
      <div class="kpi frambuesa"><span>Canceladas (${dinero(montoCanc)})</span><b>${entero(canceladas)}</b></div>
      ${creadorAct.length ? `<div class="kpi crema-borde"><span>Piezas a creadores (valor ${dinero(valorCreador)})</span><b>${entero(piezasCreador)}</b></div>` : ''}`;

    const base = $('#f-estado').value === 'cancelada' ? filas : activas;
    const colsPS = [{ t: 'Producto', k: 'producto' }, { t: 'Sabor', k: 'sabor' }, { t: 'Piezas', k: 'piezas', num: true, f: (g) => entero(g.piezas) }, { t: 'Ingresos', num: true, f: (g) => dinero(g.ingresos) }];
    const ps = agrupar(base, ['producto', 'sabor']);
    $('#t-prodsabor').innerHTML = tabla(colsPS, ps, ['Total', '', entero(ps.reduce((a, g) => a + g.piezas, 0)), dinero(ps.reduce((a, g) => a + g.ingresos, 0))]);

    const colsP = [{ t: 'Punto', k: 'punto' }, { t: 'Ventas', num: true, f: (g) => entero(g.ventas) }, { t: 'Piezas', num: true, f: (g) => entero(g.piezas) }, { t: 'Ingresos', num: true, f: (g) => dinero(g.ingresos) }];
    $('#t-punto').innerHTML = tabla(colsP, agrupar(base, ['punto']));
    const colsM = [{ t: 'Método', k: 'metodo_pago' }, { t: 'Ventas', num: true, f: (g) => entero(g.ventas) }, { t: 'Piezas', num: true, f: (g) => entero(g.piezas) }, { t: 'Ingresos', num: true, f: (g) => dinero(g.ingresos) }];
    const conTipo = base.filter((f) => f.metodo_pago_id === 'tarjeta' && f.tipo_tarjeta_nombre);
    const colsT = [{ t: 'Tarjeta', k: 'tipo_tarjeta_nombre' }, { t: 'Ventas', num: true, f: (g) => entero(g.ventas) }, { t: 'Piezas', num: true, f: (g) => entero(g.piezas) }, { t: 'Ingresos', num: true, f: (g) => dinero(g.ingresos) }];
    $('#t-metodo').innerHTML = tabla(colsM, agrupar(base, ['metodo_pago'])) +
      (conTipo.length ? `<h3 class="subtitulo-tabla">Tarjeta por tipo (Artz)</h3>${tabla(colsT, agrupar(conTipo, ['tipo_tarjeta_nombre']))}` : '');

    // Pedidos de creadores, uno por renglón
    const porPedido = new Map();
    for (const f of filasCreador) {
      const g = porPedido.get(f.venta_id) || { ...f, productos: [], piezas: 0, valor: 0, _clase: f.estado === 'cancelada' ? 'cancelada' : '' };
      g.productos.push(`${f.cantidad} ${f.producto} ${f.sabor}`); g.piezas += f.cantidad; g.valor += Number(f.valor_referencia || 0);
      porPedido.set(f.venta_id, g);
    }
    const pedidos = [...porPedido.values()];
    const colsC = [{ t: 'Folio', k: 'folio' }, { t: 'Fecha', k: 'fecha' }, { t: 'Hora', k: 'hora' }, { t: 'Punto', k: 'punto' },
      { t: 'Creador', k: 'creador' }, { t: 'Código', k: 'codigo_creador' }, { t: 'Atendió', k: 'empleado' },
      { t: 'Productos', f: (g) => g.productos.join(', ') }, { t: 'Piezas', num: true, f: (g) => entero(g.piezas) },
      { t: 'Valor de lista', num: true, f: (g) => dinero(g.valor) }, { t: 'Estado', k: 'estado' }];
    const pAct = pedidos.filter((g) => g.estado === 'activa');
    $('#t-creadores').innerHTML = pedidos.length
      ? tabla(colsC, pedidos, ['Total', '', '', '', '', '', '', '', entero(pAct.reduce((a, g) => a + g.piezas, 0)), dinero(pAct.reduce((a, g) => a + g.valor, 0)), ''])
      : '<p class="vacio">Sin pedidos de creadores en este periodo.</p>';

    const LIM = 500;
    const det = todas.slice(0, LIM).map((f) => ({ ...f, _clase: f.estado === 'cancelada' ? 'cancelada' : '' }));
    const colsD = [
      { t: 'Folio', k: 'folio' }, { t: 'Fecha', k: 'fecha' }, { t: 'Hora', k: 'hora' }, { t: 'Punto', k: 'punto' },
      { t: 'Empleado', k: 'empleado' }, { t: 'Producto', k: 'producto' }, { t: 'Sabor', k: 'sabor' },
      { t: 'Cant.', k: 'cantidad', num: true }, { t: 'Precio', num: true, f: (f) => dinero(f.precio_unitario) },
      { t: 'Importe', num: true, f: (f) => dinero(f.importe) }, { t: 'Pago', f: pagoTexto }, { t: 'Estado', k: 'estado' },
      { t: 'Motivo de cancelación', f: (f) => f.estado === 'cancelada' ? [f.motivo_cancelacion || '(sin motivo)', f.cancelada_por, f.cancelada_en].filter(Boolean).join(' - ') : '' },
      { t: '', html: (f) => f.estado === 'activa' ? `<button class="btn btn-secundario" data-cancelar="${esc(f.venta_id)}" data-folio="${f.folio}">Cancelar</button>` : '' }
    ];
    $('#t-detalle').innerHTML = tabla(colsD, det) + (todas.length > LIM ? `<p class="nota">Se muestran ${LIM} de ${entero(todas.length)} renglones. La descarga de Excel incluye todos.</p>` : '');
  }

  $('#b-consultar').addEventListener('click', consultar);
  $('#b-hoy').addEventListener('click', () => { $('#f-desde').value = hoyCDMX(); $('#f-hasta').value = hoyCDMX(); consultar(); });
  ['#f-producto', '#f-sabor'].forEach((s) => $(s).addEventListener('change', pintarVentas));

  $('#t-detalle').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-cancelar]'); if (!b) return;
    const motivo = await pedirMotivo(`¿Cancelar la venta #${b.dataset.folio} completa? Quedará registrada como cancelada y sus piezas regresan al inventario.`);
    if (!motivo) return;
    const { error } = await sb.rpc('cancelar_venta', { p_id: b.dataset.cancelar, p_motivo: motivo });
    if (error) return aviso(error.message, 'error');
    aviso('Venta cancelada'); consultar();
  });

  // ---------- Excel ----------
  function filasExcel(filas) {
    return filas.map((f) => ({
      Folio: f.folio, Fecha: f.fecha, Hora: f.hora, Punto: f.punto, Empleado: f.empleado,
      Producto: f.producto, Sabor: f.sabor, Cantidad: f.cantidad,
      'Precio unitario': Number(f.precio_unitario), Importe: Number(f.importe),
      'Método de pago': f.metodo_pago, 'Tipo de tarjeta': f.tipo_tarjeta_nombre || '',
      Tipo: esCreador(f) ? 'Creador de contenido (sin cobro)' : 'Venta', Creador: f.creador || '',
      'Valor de lista': Number(f.valor_referencia || 0), Estado: f.estado,
      'Motivo de cancelación': f.motivo_cancelacion || '', 'Cancelada por': f.cancelada_por || '', 'Cancelada el': f.cancelada_en || ''
    }));
  }
  function libro(filas) {
    const wb = XLSX.utils.book_new();
    const activas = filas.filter((f) => f.estado === 'activa' && !esCreador(f));
    const creadores = filas.filter((f) => f.estado === 'activa' && esCreador(f));
    const hoja = (datos) => XLSX.utils.json_to_sheet(datos.length ? datos : [{ 'Sin datos': '' }]);
    XLSX.utils.book_append_sheet(wb, hoja(filasExcel(filas)), 'Detalle');
    XLSX.utils.book_append_sheet(wb, hoja(agrupar(activas, ['producto', 'sabor']).map((g) => ({ Producto: g.producto, Sabor: g.sabor, Piezas: g.piezas, Ingresos: g.ingresos }))), 'Producto y sabor');
    XLSX.utils.book_append_sheet(wb, hoja(agrupar(activas, ['fecha', 'punto']).map((g) => ({ Fecha: g.fecha, Punto: g.punto, Ventas: g.ventas, Piezas: g.piezas, Ingresos: g.ingresos }))
      .sort((a, b) => a.Fecha.localeCompare(b.Fecha) || a.Punto.localeCompare(b.Punto))), 'Día y punto');
    XLSX.utils.book_append_sheet(wb, hoja(agrupar(activas, ['metodo_pago']).map((g) => ({ 'Método de pago': g.metodo_pago, Ventas: g.ventas, Piezas: g.piezas, Ingresos: g.ingresos }))), 'Método de pago');
    XLSX.utils.book_append_sheet(wb, hoja(agrupar(activas.filter((f) => f.metodo_pago_id === 'tarjeta' && f.tipo_tarjeta_nombre), ['punto', 'tipo_tarjeta_nombre'])
      .map((g) => ({ Punto: g.punto, 'Tipo de tarjeta': g.tipo_tarjeta_nombre, Ventas: g.ventas, Piezas: g.piezas, Ingresos: g.ingresos }))), 'Tipo de tarjeta');
    XLSX.utils.book_append_sheet(wb, hoja(creadores.map((f) => ({ Folio: f.folio, Fecha: f.fecha, Hora: f.hora, Punto: f.punto, Creador: f.creador || '',
      'Código': f.codigo_creador || '', 'Atendió': f.empleado, Producto: f.producto, Sabor: f.sabor, Piezas: f.cantidad, 'Valor de lista': Number(f.valor_referencia || 0) }))), 'Creadores');
    return wb;
  }
  $('#b-excel').addEventListener('click', () => {
    const f = filtrosActuales();
    XLSX.writeFile(libro(filasFiltradas()), `ventas_pdc_${f.desde || 'inicio'}_a_${f.hasta || 'hoy'}.xlsx`);
  });
  $('#b-respaldo').addEventListener('click', async () => {
    const b = $('#b-respaldo'); b.disabled = true; b.textContent = 'Preparando…';
    try {
      const todas = await traerFilas({});
      XLSX.writeFile(libro(todas), `respaldo_ventas_pdc_${hoyCDMX()}.xlsx`);
    } catch (e) { aviso('Error: ' + e.message, 'error'); }
    b.disabled = false; b.textContent = 'Respaldo completo';
  });

  // =====================================================================
  // Productos, precios y sabores
  // =====================================================================
  function pintarCatalogo() {
    const temp = D.sabores.find((s) => s.es_temporada);
    $('#c-temporada').value = temp ? temp.nombre : '';

    $('#c-productos').innerHTML = `<table class="tabla"><thead><tr><th>Producto</th><th class="num">Precio (MXN)</th><th>Activo</th><th></th></tr></thead><tbody>
      ${D.productos.map((p) => `<tr data-id="${p.id}">
        <td><input type="text" value="${esc(p.nombre)}" data-k="nombre" maxlength="50"></td>
        <td><input type="number" value="${Number(p.precio)}" data-k="precio" min="0" step="1"></td>
        <td><input type="checkbox" class="check" data-k="activo" ${p.activo ? 'checked' : ''}></td>
        <td><button class="btn btn-primario" data-guardar-producto>Guardar</button></td></tr>`).join('')}</tbody></table>`;

    $('#c-sabores').innerHTML = `<table class="tabla"><thead><tr><th>Sabor</th><th>Activo</th><th></th></tr></thead><tbody>
      ${D.sabores.map((s) => `<tr data-id="${s.id}">
        <td><input type="text" value="${esc(s.nombre)}" data-k="nombre" maxlength="40">${s.es_temporada ? ' <span class="chip">Temporada</span>' : ''}</td>
        <td><input type="checkbox" class="check" data-k="activo" ${s.activo ? 'checked' : ''}></td>
        <td><button class="btn btn-primario" data-guardar-sabor>Guardar</button></td></tr>`).join('')}</tbody></table>`;

    const tiene = (p, s) => D.prodSabores.some((x) => x.producto_id === p && x.sabor_id === s);
    $('#c-matriz').innerHTML = `<table class="tabla"><thead><tr><th>Producto</th>${D.sabores.map((s) => `<th>${esc(s.nombre)}</th>`).join('')}</tr></thead><tbody>
      ${D.productos.map((p) => `<tr><td>${esc(p.nombre)}</td>${D.sabores.map((s) =>
        `<td><input type="checkbox" class="check" data-ps="${p.id}:${s.id}" ${tiene(p.id, s.id) ? 'checked' : ''}></td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }

  const filaValores = (tr) => Object.fromEntries($$('[data-k]', tr).map((i) => [i.dataset.k, i.type === 'checkbox' ? i.checked : i.value]));

  async function actualizar(tabla, id, cambios) {
    const { data, error } = await sb.from(tabla).update(cambios).eq('id', id).select();
    if (error) { aviso('No se guardó: ' + error.message, 'error'); return false; }
    if (!data || !data.length) { aviso('No se guardó (sin permiso).', 'error'); return false; }
    aviso('Guardado'); return true;
  }

  $('#c-productos').addEventListener('click', async (ev) => {
    if (!ev.target.closest('[data-guardar-producto]')) return;
    const tr = ev.target.closest('tr'); const v = filaValores(tr);
    const precio = Number(v.precio);
    if (!v.nombre.trim() || !(precio >= 0)) return aviso('Revisa el nombre y el precio', 'error');
    const p = D.productos.find((x) => x.id === Number(tr.dataset.id));
    if (Number(p.precio) !== precio && !await preguntar(`¿Cambiar el precio de ${p.nombre} de ${dinero(p.precio)} a ${dinero(precio)}? Aplica a partir de ahora.`, 'Sí, cambiar', 'No')) return;
    if (await actualizar('productos', tr.dataset.id, { nombre: v.nombre.trim(), precio, activo: v.activo, actualizado_en: new Date().toISOString() })) cargarCatalogo();
  });
  $('#c-sabores').addEventListener('click', async (ev) => {
    if (!ev.target.closest('[data-guardar-sabor]')) return;
    const tr = ev.target.closest('tr'); const v = filaValores(tr);
    if (!v.nombre.trim()) return aviso('Falta el nombre', 'error');
    if (await actualizar('sabores', tr.dataset.id, { nombre: v.nombre.trim(), activo: v.activo })) cargarCatalogo();
  });
  $('#b-temporada').addEventListener('click', async () => {
    const temp = D.sabores.find((s) => s.es_temporada); const nombre = $('#c-temporada').value.trim();
    if (!temp || !nombre) return aviso('Escribe el nombre del sabor', 'error');
    if (await actualizar('sabores', temp.id, { nombre })) cargarCatalogo();
  });
  $('#c-matriz').addEventListener('change', async (ev) => {
    const c = ev.target.closest('[data-ps]'); if (!c) return;
    const [producto_id, sabor_id] = c.dataset.ps.split(':').map(Number);
    const { error } = c.checked
      ? await sb.from('producto_sabores').insert({ producto_id, sabor_id })
      : await sb.from('producto_sabores').delete().match({ producto_id, sabor_id });
    if (error) { c.checked = !c.checked; return aviso('No se guardó: ' + error.message, 'error'); }
    aviso('Guardado'); cargarCatalogo();
  });

  // =====================================================================
  // Qué se vende en cada punto (combinaciones producto-sabor)
  // =====================================================================
  function pintarDisponibilidad() {
    const punto = $('#d-punto').value; if (!punto) return;
    const valida = (p, s) => D.prodSabores.some((x) => x.producto_id === p && x.sabor_id === s);
    const vende = (p, s) => !D.noDisponible.some((x) => x.punto_id === punto && x.producto_id === p && x.sabor_id === s);
    const sabores = D.sabores.filter((s) => s.activo);
    $('#d-matriz').innerHTML = `<table class="tabla"><thead><tr><th>Producto</th>${sabores.map((s) => `<th>${esc(s.nombre)}</th>`).join('')}</tr></thead><tbody>
      ${D.productos.filter((p) => p.activo).map((p) => `<tr><td>${esc(p.nombre)}</td>${sabores.map((s) => valida(p.id, s.id)
        ? `<td><input type="checkbox" class="check" data-disp="${p.id}:${s.id}" ${vende(p.id, s.id) ? 'checked' : ''} aria-label="${esc(p.nombre)} ${esc(s.nombre)}"></td>`
        : '<td style="color:#c9bdb0">—</td>').join('')}</tr>`).join('')}</tbody></table>`;
  }
  $('#d-punto').addEventListener('change', pintarDisponibilidad);
  $('#d-matriz').addEventListener('change', async (ev) => {
    const c = ev.target.closest('[data-disp]'); if (!c) return;
    const punto_id = $('#d-punto').value;
    const [producto_id, sabor_id] = c.dataset.disp.split(':').map(Number);
    const { error } = c.checked
      ? await sb.from('no_disponible_punto').delete().match({ punto_id, producto_id, sabor_id })
      : await sb.from('no_disponible_punto').insert({ punto_id, producto_id, sabor_id });
    if (error) { c.checked = !c.checked; return aviso('No se guardó: ' + error.message, 'error'); }
    aviso('Guardado'); cargarCatalogo();
  });

  // =====================================================================
  // Métodos de pago por punto
  // =====================================================================
  function pintarMetodosPunto() {
    const tiene = (p, m) => D.metodosPunto.some((x) => x.punto_id === p && x.metodo_id === m);
    $('#p-matriz').innerHTML = `<table class="tabla"><thead><tr><th>Punto</th>${D.metodos.map((m) => `<th>${esc(m.nombre)}</th>`).join('')}</tr></thead><tbody>
      ${D.puntos.map((p) => `<tr><td>${esc(p.nombre)}</td>${D.metodos.map((m) =>
        `<td><input type="checkbox" class="check" data-mp="${esc(p.id)}|${esc(m.id)}" ${tiene(p.id, m.id) ? 'checked' : ''}></td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }
  $('#p-matriz').addEventListener('change', async (ev) => {
    const c = ev.target.closest('[data-mp]'); if (!c) return;
    const [punto_id, metodo_id] = c.dataset.mp.split('|');
    const { error } = c.checked
      ? await sb.from('metodos_punto').insert({ punto_id, metodo_id })
      : await sb.from('metodos_punto').delete().match({ punto_id, metodo_id });
    if (error) { c.checked = !c.checked; return aviso('No se guardó: ' + error.message, 'error'); }
    aviso('Guardado'); cargarCatalogo();
  });

  // =====================================================================
  // Empleados
  // =====================================================================
  async function cargarEmpleados() {
    const { data, error } = await sb.from('empleados').select('id, nombre, punto_id, activo, creado_en').order('punto_id').order('nombre');
    if (error) return aviso('No se pudieron cargar: ' + error.message, 'error');
    D.empleados = data;
    $('#e-tabla').innerHTML = `<table class="tabla"><thead><tr><th>Nombre</th><th>Punto</th><th>Activo</th><th>Nuevo PIN</th><th></th></tr></thead><tbody>
      ${data.map((e) => `<tr data-id="${e.id}">
        <td><input type="text" value="${esc(e.nombre)}" data-k="nombre" maxlength="40"></td>
        <td><select data-k="punto_id" class="campo-sel">${D.puntos.map((p) => `<option value="${esc(p.id)}" ${p.id === e.punto_id ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}</select></td>
        <td><input type="checkbox" class="check" data-k="activo" ${e.activo ? 'checked' : ''}></td>
        <td><input type="text" inputmode="numeric" maxlength="4" placeholder="(sin cambio)" data-k="pin" autocomplete="off"></td>
        <td><button class="btn btn-primario" data-guardar-empleado>Guardar</button></td></tr>`).join('') ||
        '<tr><td colspan="5" class="vacio">Aún no hay empleados</td></tr>'}</tbody></table>`;
  }

  async function guardarEmpleado(id, nombre, punto, pin, activo) {
    const { error } = await sb.rpc('guardar_empleado', { p_id: id, p_nombre: nombre, p_punto_id: punto, p_pin: pin || null, p_activo: activo });
    if (error) { aviso(error.message, 'error'); return false; }
    aviso('Empleado guardado'); return true;
  }
  $('#e-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const pin = $('#e-pin').value.trim();
    if (!/^\d{4}$/.test(pin)) return aviso('El PIN debe tener 4 números', 'error');
    if (await guardarEmpleado(null, $('#e-nombre').value.trim(), $('#e-punto').value, pin, true)) {
      $('#e-nombre').value = ''; $('#e-pin').value = ''; cargarEmpleados();
    }
  });
  $('#e-tabla').addEventListener('click', async (ev) => {
    if (!ev.target.closest('[data-guardar-empleado]')) return;
    const tr = ev.target.closest('tr'); const v = filaValores(tr);
    if (v.pin && !/^\d{4}$/.test(v.pin)) return aviso('El PIN debe tener 4 números', 'error');
    if (await guardarEmpleado(Number(tr.dataset.id), v.nombre.trim(), v.punto_id, v.pin, v.activo)) cargarEmpleados();
  });

  // =====================================================================
  // Inventario
  // =====================================================================
  D.inventario = []; D.cierres = []; D.mermas = [];
  async function consultarInventario() {
    const b = $('#i-consultar'); b.disabled = true; b.textContent = 'Consultando…';
    const desde = $('#i-desde').value || hoyCDMX(), hasta = $('#i-hasta').value || hoyCDMX(), punto = $('#i-punto').value || null;
    const filtrar = (q) => { q = q.gte('fecha', desde).lte('fecha', hasta); return punto ? q.eq('punto_id', punto) : q; };
    const [inv, cie, mer] = await Promise.all([
      sb.rpc('reporte_inventario', { p_desde: desde, p_hasta: hasta, p_punto: punto }),
      filtrar(sb.from('v_cierres').select('*')).order('fecha', { ascending: false }).order('hora', { ascending: false }),
      filtrar(sb.from('v_mermas').select('*')).order('fecha', { ascending: false }).order('hora', { ascending: false })
    ]);
    b.disabled = false; b.textContent = 'Consultar';
    const err = [inv, cie, mer].find((r) => r.error);
    if (err) { aviso('Error: ' + err.error.message, 'error'); return; }
    D.inventario = inv.data || []; D.cierres = cie.data || []; D.mermas = mer.data || [];
    const cols = [
      { t: 'Fecha', k: 'fecha' }, { t: 'Carrito', k: 'punto' }, { t: 'Producto', k: 'producto' }, { t: 'Sabor', k: 'sabor' },
      { t: 'Inicial', k: 'inicial', num: true }, { t: 'Llegó', k: 'resurtido', num: true }, { t: 'Ajustes', k: 'ajustes', num: true },
      { t: 'Merma', k: 'mermas', num: true }, { t: 'Vendido', k: 'vendido', num: true }, { t: 'Creadores', k: 'creadores', num: true },
      { t: 'Quedan', num: true, html: (f) => f.quedan < 0 ? `<b style="color:var(--frambuesa)">${f.quedan} (revisar)</b>` : String(f.quedan) }
    ];
    const suma = (k) => entero(D.inventario.reduce((a, f) => a + f[k], 0));
    $('#i-tabla').innerHTML = D.inventario.length
      ? tabla(cols, D.inventario, ['Total', '', '', '', suma('inicial'), suma('resurtido'), suma('ajustes'), suma('mermas'), suma('vendido'), suma('creadores'), suma('quedan')])
      : '<p class="vacio">No hay inventario registrado en esas fechas.</p>';

    const colsC = [{ t: 'Fecha', k: 'fecha' }, { t: 'Hora', k: 'hora' }, { t: 'Carrito', k: 'punto' }, { t: 'Cerró', k: 'empleado' },
      { t: 'Según la app', k: 'piezas_esperadas', num: true }, { t: 'Contaron', k: 'piezas_contadas', num: true },
      { t: '¿Cuadró?', html: (f) => f.cuadra ? 'Sí' : '<b style="color:var(--frambuesa)">No</b>' },
      { t: 'Diferencias', f: (f) => f.diferencias || '' }, { t: 'Nota', f: (f) => f.nota || '' }];
    $('#i-cierres').innerHTML = D.cierres.length ? tabla(colsC, D.cierres) : '<p class="vacio">Sin cierres en esas fechas.</p>';

    const colsM = [{ t: 'Fecha', k: 'fecha' }, { t: 'Hora', k: 'hora' }, { t: 'Carrito', k: 'punto' }, { t: 'Producto', k: 'producto' },
      { t: 'Sabor', k: 'sabor' }, { t: 'Piezas', k: 'cantidad', num: true }, { t: 'Valor de lista', num: true, f: (f) => dinero(f.valor_referencia) },
      { t: 'Motivo', k: 'nota' }, { t: 'Registró', k: 'empleado' }];
    $('#i-mermas').innerHTML = D.mermas.length
      ? tabla(colsM, D.mermas, ['Total', '', '', '', '', entero(D.mermas.reduce((a, f) => a + f.cantidad, 0)), dinero(D.mermas.reduce((a, f) => a + Number(f.valor_referencia), 0)), '', ''])
      : '<p class="vacio">Sin mermas en esas fechas.</p>';
  }
  $('#i-consultar').addEventListener('click', consultarInventario);
  $('#i-excel').addEventListener('click', () => {
    const wb = XLSX.utils.book_new();
    const hoja = (datos) => XLSX.utils.json_to_sheet(datos.length ? datos : [{ 'Sin datos': '' }]);
    XLSX.utils.book_append_sheet(wb, hoja(D.inventario.map((f) => ({ Fecha: f.fecha, Carrito: f.punto, Producto: f.producto, Sabor: f.sabor,
      Inicial: f.inicial, 'Llegó': f.resurtido, Ajustes: f.ajustes, Merma: f.mermas, Vendido: f.vendido, Creadores: f.creadores, Quedan: f.quedan }))), 'Inventario');
    XLSX.utils.book_append_sheet(wb, hoja(D.cierres.map((f) => ({ Fecha: f.fecha, Hora: f.hora, Carrito: f.punto, 'Cerró': f.empleado,
      'Según la app': f.piezas_esperadas, Contaron: f.piezas_contadas, 'Cuadró': f.cuadra ? 'Sí' : 'No', Diferencias: f.diferencias || '', Nota: f.nota || '' }))), 'Cierres');
    XLSX.utils.book_append_sheet(wb, hoja(D.mermas.map((f) => ({ Fecha: f.fecha, Hora: f.hora, Carrito: f.punto, Producto: f.producto, Sabor: f.sabor,
      Piezas: f.cantidad, 'Valor de lista': Number(f.valor_referencia), Motivo: f.nota, 'Registró': f.empleado }))), 'Mermas');
    XLSX.writeFile(wb, `inventario_pdc_${$('#i-desde').value}_a_${$('#i-hasta').value}.xlsx`);
  });

  // =====================================================================
  // Creadores de contenido: códigos de un solo uso
  // =====================================================================
  const masDias = (n) => { const d = new Date(hoyCDMX() + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  async function cargarCodigos() {
    if (!$('#g-vence').value) $('#g-vence').value = masDias(7);
    $('#g-vence').min = hoyCDMX();
    const { data, error } = await sb.from('v_codigos_creador').select('*').order('creado_en', { ascending: false }).limit(500);
    if (error) return aviso('Error: ' + error.message, 'error');
    const cols = [
      { t: 'Código', html: (f) => `<b class="codigo-tabla">${esc(f.codigo)}</b>` }, { t: 'Creador', k: 'creador' }, { t: 'Punto', k: 'punto' },
      { t: 'Sirve hasta', k: 'vence' }, { t: 'Estado', html: (f) => `<span class="estado-codigo ${esc(f.estado.toLowerCase())}">${esc(f.estado)}</span>` },
      { t: 'Usado', f: (f) => f.usado ? `${f.usado}${f.folio ? ' (folio ' + f.folio + (f.estado_venta === 'cancelada' ? ', cancelado' : '') + ')' : ''}` : '' },
      { t: 'Productos', f: (f) => f.productos || '' }, { t: 'Valor de lista', num: true, f: (f) => f.piezas ? dinero(f.valor_referencia) : '' },
      { t: 'Notas', f: (f) => f.notas || '' }, { t: 'Creado', k: 'creado' },
      { t: '', html: (f) => f.estado === 'Disponible' ? `<button class="btn btn-secundario" data-cancelar-codigo="${f.id}" data-codigo="${esc(f.codigo)}">Cancelar</button>` : '' }
    ];
    $('#g-tabla').innerHTML = (data || []).length ? tabla(cols, data) : '<p class="vacio">Todavía no hay códigos.</p>';
  }
  $('#g-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const b = $('#g-generar'); b.disabled = true;
    const { data, error } = await sb.rpc('generar_codigo_creador', {
      p_punto: $('#g-punto').value, p_creador: $('#g-creador').value.trim(), p_notas: $('#g-notas').value.trim() || null, p_vence: $('#g-vence').value
    });
    b.disabled = false;
    if (error) return aviso(error.message, 'error');
    const punto = (D.puntos.find((p) => p.id === $('#g-punto').value) || {}).nombre || '';
    $('#g-resultado').innerHTML = `<div><span>Código para ${esc($('#g-creador').value.trim())}</span>
        <b class="titulo">${esc(data)}</b><span>Solo en ${esc(punto)}, una vez, hasta el ${esc($('#g-vence').value)}</span></div>
      <button class="btn btn-secundario" id="g-copiar" data-c="${esc(data)}">Copiar código</button>`;
    $('#g-resultado').hidden = false;
    $('#g-creador').value = ''; $('#g-notas').value = '';
    aviso('Código generado'); cargarCodigos();
  });
  $('#g-resultado').addEventListener('click', async (ev) => {
    const b = ev.target.closest('#g-copiar'); if (!b) return;
    try { await navigator.clipboard.writeText(b.dataset.c); aviso('Código copiado'); } catch { aviso('No se pudo copiar; escríbelo a mano.', 'error'); }
  });
  $('#g-tabla').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-cancelar-codigo]'); if (!b) return;
    if (!await preguntar(`¿Cancelar el código ${b.dataset.codigo}? Ya no servirá en el punto.`, 'Cancelar código', 'No')) return;
    const { error } = await sb.rpc('cancelar_codigo_creador', { p_id: Number(b.dataset.cancelarCodigo) });
    if (error) return aviso(error.message, 'error');
    aviso('Código cancelado'); cargarCodigos();
  });

  iniciar();
})();
