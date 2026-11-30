-- =====================================================================
-- 10 · Tipo de tarjeta, creadores de contenido, mermas y cierre (30 nov 2026)
-- - Artz: al pagar con tarjeta se elige crédito, débito o American Express (obligatorio).
-- - Creadores de contenido: pedido sin cobro con un código de un solo uso que
--   genera el administrador. Descuenta inventario pero no suma a ventas.
-- - Mermas: piezas que se tiran, con nota obligatoria. Descuentan inventario.
-- - Cierre (Artz): conteo al cerrar el día; si no cuadra, nota obligatoria y la
--   app se ajusta a lo contado. Después del cierre se pide un conteo de apertura nuevo.
-- =====================================================================

-- ---------- Configuración por punto ----------
alter table public.puntos_venta add column if not exists pide_tipo_tarjeta boolean not null default false;
alter table public.puntos_venta add column if not exists pide_cierre boolean not null default false;
update public.puntos_venta set pide_tipo_tarjeta = (id = 'artz'), pide_cierre = (id = 'artz');

-- ---------- Códigos de creador ----------
create table public.codigos_creador (
  id            serial primary key,
  codigo        text not null unique check (codigo ~ '^[0-9]{6}$'),
  punto_id      text not null references public.puntos_venta(id),
  creador       text not null check (length(btrim(creador)) between 2 and 120),
  notas         text check (notas is null or length(notas) <= 1000),
  vence         date not null,
  creado_en     timestamptz not null default now(),
  creado_por    uuid references auth.users(id),
  usado_en      timestamptz,
  venta_id      uuid,
  cancelado_en  timestamptz
);
alter table public.codigos_creador enable row level security;
revoke all on public.codigos_creador from anon;
create policy "admin ve codigos" on public.codigos_creador for select to authenticated
  using ((select public.es_admin()));
-- Sin políticas de escritura: solo las funciones escriben.

-- ---------- Ventas ----------
alter table public.ventas add column if not exists tipo text not null default 'venta' check (tipo in ('venta', 'creador'));
alter table public.ventas add column if not exists tipo_tarjeta text check (tipo_tarjeta in ('credito', 'debito', 'amex'));
alter table public.ventas add column if not exists codigo_creador_id int references public.codigos_creador(id);
alter table public.ventas alter column metodo_pago_id drop not null;
alter table public.ventas add constraint ventas_metodo_o_creador check (tipo = 'creador' or metodo_pago_id is not null);
alter table public.codigos_creador add constraint codigos_venta_fk foreign key (venta_id) references public.ventas(id);

-- Precio de lista (valor de referencia). En pedidos de creador precio_unitario = 0.
alter table public.venta_detalle add column if not exists precio_lista numeric(10,2);
update public.venta_detalle set precio_lista = precio_unitario where precio_lista is null;
alter table public.venta_detalle alter column precio_lista set not null;

-- ---------- Movimientos de inventario: merma y nota ----------
alter table public.inventario_movimientos drop constraint if exists inventario_movimientos_tipo_check;
alter table public.inventario_movimientos add constraint inventario_movimientos_tipo_check
  check (tipo in ('inicial', 'resurtido', 'ajuste', 'merma'));
alter table public.inventario_movimientos add column if not exists nota text;

-- ---------- Cierres ----------
create table public.cierres (
  id                uuid primary key,
  punto_id          text not null references public.puntos_venta(id),
  fecha             date not null,
  empleado_id       int references public.empleados(id),
  cuadra            boolean not null,
  piezas_esperadas  int not null,
  piezas_contadas   int not null,
  nota              text,
  creado_en         timestamptz not null default now()
);
create index cierres_punto_fecha_idx on public.cierres (punto_id, fecha);
create table public.cierre_detalle (
  cierre_id    uuid not null references public.cierres(id) on delete cascade,
  producto_id  int  not null references public.productos(id),
  sabor_id     int  not null references public.sabores(id),
  esperado     int  not null,
  contado      int  not null,
  primary key (cierre_id, producto_id, sabor_id)
);
alter table public.cierres enable row level security;
alter table public.cierre_detalle enable row level security;
revoke all on public.cierres, public.cierre_detalle from anon;
create policy "ver cierres" on public.cierres for select to authenticated
  using ((select public.es_admin()) or punto_id = (select public.mi_punto()));
create policy "ver cierre detalle" on public.cierre_detalle for select to authenticated
  using (exists (select 1 from public.cierres c where c.id = cierre_id
                 and ((select public.es_admin()) or c.punto_id = (select public.mi_punto()))));

-- ---------- Existencias: solo desde el último conteo de apertura ----------
-- Si un día se cierra y se vuelve a abrir, cuenta desde la nueva apertura.
drop function if exists public.existencias(text, date);
create function public.existencias(p_punto text, p_fecha date)
returns table (producto_id int, sabor_id int, inicial int, resurtido int, ajustes int, mermas int,
               vendido int, creadores int, quedan int)
language sql stable security definer set search_path = '' as $$
  with t0 as (
    select max(m.creado_en) as desde from public.inventario_movimientos m
    where m.punto_id = p_punto and m.fecha = p_fecha and m.tipo = 'inicial'
  ), mov as (
    select m.producto_id, m.sabor_id,
           coalesce(sum(m.cantidad) filter (where m.tipo = 'inicial'), 0)::int   as inicial,
           coalesce(sum(m.cantidad) filter (where m.tipo = 'resurtido'), 0)::int as resurtido,
           coalesce(sum(m.cantidad) filter (where m.tipo = 'ajuste'), 0)::int    as ajustes,
           coalesce(sum(m.cantidad) filter (where m.tipo = 'merma'), 0)::int     as mermas
    from public.inventario_movimientos m
    where m.punto_id = p_punto and m.fecha = p_fecha
      and m.creado_en >= coalesce((select desde from t0), '-infinity'::timestamptz)
    group by m.producto_id, m.sabor_id
  ), ven as (
    select d.producto_id, d.sabor_id,
           coalesce(sum(d.cantidad) filter (where v.tipo = 'venta'), 0)::int   as vendido,
           coalesce(sum(d.cantidad) filter (where v.tipo = 'creador'), 0)::int as creadores
    from public.venta_detalle d join public.ventas v on v.id = d.venta_id
    where v.punto_id = p_punto and v.estado = 'activa'
      and (v.fecha_venta at time zone 'America/Mexico_City')::date = p_fecha
      and v.recibida_en >= coalesce((select desde from t0), '-infinity'::timestamptz)
    group by d.producto_id, d.sabor_id
  )
  select coalesce(m.producto_id, v.producto_id), coalesce(m.sabor_id, v.sabor_id),
         coalesce(m.inicial, 0), coalesce(m.resurtido, 0), coalesce(m.ajustes, 0), coalesce(m.mermas, 0),
         coalesce(v.vendido, 0), coalesce(v.creadores, 0),
         coalesce(m.inicial, 0) + coalesce(m.resurtido, 0) + coalesce(m.ajustes, 0) - coalesce(m.mermas, 0)
           - coalesce(v.vendido, 0) - coalesce(v.creadores, 0)
  from mov m full join ven v on v.producto_id = m.producto_id and v.sabor_id = m.sabor_id;
$$;
revoke all on function public.existencias(text, date) from public, anon, authenticated;

-- ¿El inventario del día está abierto? (hay apertura y no se ha cerrado después)
create or replace function public.dia_abierto(p_punto text, p_fecha date)
returns boolean language sql stable security definer set search_path = '' as $$
  with t0 as (
    select max(creado_en) as desde from public.inventario_movimientos
    where punto_id = p_punto and fecha = p_fecha and tipo = 'inicial'
  )
  select (select desde from t0) is not null
     and not exists (select 1 from public.cierres c
                     where c.punto_id = p_punto and c.fecha = p_fecha and c.creado_en > (select desde from t0));
$$;
revoke all on function public.dia_abierto(text, date) from public, anon, authenticated;

-- ---------- Catálogo del punto ----------
create or replace function public.catalogo_punto()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_punto text := public.mi_punto();
  v_hoy   date := public.hoy_cdmx();
  v_pv    public.puntos_venta%rowtype;
  v_reg   boolean;
  v_res   jsonb;
begin
  if v_punto is null then raise exception 'Cuenta sin punto de venta'; end if;
  select * into v_pv from public.puntos_venta where id = v_punto;
  v_reg := coalesce(v_pv.usa_inventario, false) and public.dia_abierto(v_punto, v_hoy);
  with ex as (select * from public.existencias(v_punto, v_hoy)),
  sab as (
    select ps.producto_id, s.orden,
           jsonb_build_object(
             'id', s.id, 'clave', s.clave, 'nombre', s.nombre,
             'quedan', case when v_reg then coalesce(ex.quedan, 0) end,
             'agotado', exists (select 1 from public.agotados a
                                where a.punto_id = v_punto and a.producto_id = ps.producto_id
                                  and a.sabor_id = s.id and a.fecha = v_hoy)
                        or (v_reg and coalesce(ex.quedan, 0) <= 0)) as j
    from public.producto_sabores ps
    join public.sabores s on s.id = ps.sabor_id
    left join ex on ex.producto_id = ps.producto_id and ex.sabor_id = s.id
    where s.activo and public.disponible_en_punto(v_punto, ps.producto_id, s.id)
  ),
  prod as (
    select p.orden, jsonb_build_object('id', p.id, 'nombre', p.nombre, 'precio', p.precio,
             'sabores', (select jsonb_agg(sab.j order by sab.orden) from sab where sab.producto_id = p.id)) as j
    from public.productos p
    where p.activo and exists (select 1 from sab where sab.producto_id = p.id)
  )
  select jsonb_build_object(
    'inventario', jsonb_build_object('usa', coalesce(v_pv.usa_inventario, false), 'registrado', v_reg),
    'config', jsonb_build_object('tipo_tarjeta', v_pv.pide_tipo_tarjeta, 'cierre', v_pv.pide_cierre),
    'productos', coalesce((select jsonb_agg(prod.j order by prod.orden) from prod), '[]'::jsonb),
    'metodos', coalesce((
      select jsonb_agg(jsonb_build_object('id', m.id, 'nombre', m.nombre) order by m.orden)
      from public.metodos_punto mp join public.metodos_pago m on m.id = mp.metodo_id
      where mp.punto_id = v_punto and m.activo), '[]'::jsonb)
  ) into v_res;
  return v_res;
end $$;

-- ---------- Registrar venta (ahora con tipo de tarjeta y código de creador) ----------
-- p_tipo_tarjeta: '-' = versión anterior de la app (no lo manda); null = no eligió.
drop function if exists public.registrar_venta(uuid, int, text, timestamptz, jsonb);
create function public.registrar_venta(p_id uuid, p_empleado_id int, p_metodo text, p_fecha timestamptz,
                                       p_items jsonb, p_tipo_tarjeta text default '-', p_codigo text default null)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_punto  text := public.mi_punto();
  v_folio  bigint;
  v_item   jsonb;
  v_prod   public.productos%rowtype;
  v_sabor  public.sabores%rowtype;
  v_cod    public.codigos_creador%rowtype;
  v_cant   int;
  v_fecha  timestamptz;
  v_tipo   text := 'venta';
  v_metodo text := p_metodo;
  v_tt     text := null;
begin
  if v_punto is null then raise exception 'Cuenta sin punto de venta'; end if;

  select folio into v_folio from public.ventas where id = p_id;
  if found then return v_folio; end if;

  if not exists (select 1 from public.empleados
                 where id = p_empleado_id and punto_id = v_punto and activo) then
    raise exception 'Empleado no válido para este punto';
  end if;

  if p_codigo is not null then
    -- Pedido de creador de contenido: sin cobro, con código de un solo uso
    select * into v_cod from public.codigos_creador where codigo = btrim(p_codigo) for update;
    if not found or v_cod.punto_id <> v_punto then raise exception 'Código no válido'; end if;
    if v_cod.cancelado_en is not null then raise exception 'Este código fue cancelado'; end if;
    if v_cod.usado_en is not null then raise exception 'Este código ya se usó'; end if;
    if v_cod.vence < public.hoy_cdmx() then raise exception 'Este código ya venció'; end if;
    v_tipo := 'creador'; v_metodo := null;
  else
    if not exists (select 1 from public.metodos_punto mp join public.metodos_pago m on m.id = mp.metodo_id
                   where mp.punto_id = v_punto and mp.metodo_id = p_metodo and m.activo) then
      raise exception 'Método de pago no válido';
    end if;
    if p_metodo = 'tarjeta' and (select pide_tipo_tarjeta from public.puntos_venta where id = v_punto) then
      if p_tipo_tarjeta is distinct from '-' then
        if p_tipo_tarjeta is null or p_tipo_tarjeta not in ('credito', 'debito', 'amex') then
          raise exception 'Elige si la tarjeta es crédito, débito o American Express';
        end if;
        v_tt := p_tipo_tarjeta;
      end if;
    end if;
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 50 then
    raise exception 'La venta no tiene productos';
  end if;

  v_fecha := least(coalesce(p_fecha, now()), now());

  insert into public.ventas (id, punto_id, empleado_id, metodo_pago_id, fecha_venta, registrada_por,
                             tipo, tipo_tarjeta, codigo_creador_id)
  values (p_id, v_punto, p_empleado_id, v_metodo, v_fecha, auth.uid(), v_tipo, v_tt, v_cod.id)
  on conflict (id) do nothing
  returning folio into v_folio;

  if v_folio is null then
    select folio into v_folio from public.ventas where id = p_id;
    return v_folio;
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_cant := (v_item->>'cantidad')::int;
    if v_cant is null or v_cant < 1 or v_cant > 99 then
      raise exception 'Cantidad no válida';
    end if;

    select * into v_prod from public.productos
    where id = (v_item->>'producto_id')::int and activo;
    if not found then raise exception 'Producto no válido'; end if;

    select s.* into v_sabor
    from public.sabores s join public.producto_sabores ps on ps.sabor_id = s.id
    where s.id = (v_item->>'sabor_id')::int and ps.producto_id = v_prod.id and s.activo;
    if not found then raise exception 'Sabor no válido para %', v_prod.nombre; end if;

    if not public.disponible_en_punto(v_punto, v_prod.id, v_sabor.id) then
      raise exception '% % no se vende en este punto', v_prod.nombre, v_sabor.nombre;
    end if;

    insert into public.venta_detalle
      (venta_id, producto_id, producto_nombre, sabor_id, sabor_nombre, cantidad, precio_unitario, precio_lista)
    values (p_id, v_prod.id, v_prod.nombre, v_sabor.id, v_sabor.nombre, v_cant,
            case when v_tipo = 'creador' then 0 else v_prod.precio end, v_prod.precio);
  end loop;

  if v_tipo = 'creador' then
    update public.codigos_creador set usado_en = now(), venta_id = p_id where id = v_cod.id;
  end if;

  return v_folio;
end $$;
revoke all on function public.registrar_venta(uuid, int, text, timestamptz, jsonb, text, text) from public, anon;
grant execute on function public.registrar_venta(uuid, int, text, timestamptz, jsonb, text, text) to authenticated;

-- ---------- Registrar inventario: la apertura se permite de nuevo después de un cierre ----------
create or replace function public.registrar_inventario(p_lote uuid, p_tipo text, p_items jsonb, p_empleado_id integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_punto text := public.mi_punto();
  v_hoy   date := public.hoy_cdmx();
  v_item  jsonb;
  v_prod  int;
  v_sabor int;
  v_cant  int;
  v_act   int;
  v_n     int := 0;
begin
  if v_punto is null then raise exception 'Cuenta sin punto de venta'; end if;
  if not (select usa_inventario from public.puntos_venta where id = v_punto) then
    raise exception 'Este punto no usa inventario';
  end if;
  if p_tipo not in ('inicial', 'resurtido', 'ajuste') then raise exception 'Tipo no válido'; end if;
  if not exists (select 1 from public.empleados where id = p_empleado_id and punto_id = v_punto and activo) then
    raise exception 'Empleado no válido para este punto';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0
     or jsonb_array_length(p_items) > 200 then
    raise exception 'No hay productos que registrar';
  end if;
  if exists (select 1 from public.inventario_movimientos where lote = p_lote) then
    return 0;
  end if;
  if p_tipo = 'inicial' and public.dia_abierto(v_punto, v_hoy) then
    raise exception 'El inventario de hoy ya está registrado. Para cambiarlo usa "Corregir".';
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_prod := (v_item->>'producto_id')::int;
    v_sabor := (v_item->>'sabor_id')::int;
    if not exists (select 1 from public.producto_sabores ps join public.sabores s on s.id = ps.sabor_id
                   where ps.producto_id = v_prod and ps.sabor_id = v_sabor and s.activo)
       or not public.disponible_en_punto(v_punto, v_prod, v_sabor) then
      raise exception 'Producto o sabor no válido para este punto';
    end if;

    if p_tipo = 'ajuste' then
      v_cant := (v_item->>'real')::int;
      if v_cant is null or v_cant < 0 or v_cant > 999 then raise exception 'Cantidad no válida'; end if;
      select coalesce(max(e.quedan), 0) into v_act from public.existencias(v_punto, v_hoy) e
       where e.producto_id = v_prod and e.sabor_id = v_sabor;
      v_cant := v_cant - v_act;
      if v_cant = 0 then
        if v_act > 0 then
          delete from public.agotados where punto_id = v_punto and producto_id = v_prod and sabor_id = v_sabor and fecha = v_hoy;
        end if;
        continue;
      end if;
    else
      v_cant := (v_item->>'cantidad')::int;
      if v_cant is null or v_cant < 0 or v_cant > 999 then raise exception 'Cantidad no válida'; end if;
      if p_tipo = 'resurtido' and v_cant = 0 then continue; end if;
    end if;

    insert into public.inventario_movimientos (lote, punto_id, fecha, producto_id, sabor_id, tipo, cantidad, empleado_id)
    values (p_lote, v_punto, v_hoy, v_prod, v_sabor, p_tipo, v_cant, p_empleado_id);
    v_n := v_n + 1;

    if p_tipo in ('resurtido', 'ajuste') and exists (
         select 1 from public.existencias(v_punto, v_hoy) e
         where e.producto_id = v_prod and e.sabor_id = v_sabor and e.quedan > 0) then
      delete from public.agotados where punto_id = v_punto and producto_id = v_prod and sabor_id = v_sabor and fecha = v_hoy;
    end if;
  end loop;

  if p_tipo = 'inicial' and v_n = 0 then
    raise exception 'No hay productos que registrar';
  end if;
  return v_n;
end $$;

-- ---------- Mermas ----------
create or replace function public.registrar_merma(p_lote uuid, p_items jsonb, p_nota text, p_empleado_id int)
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_punto text := public.mi_punto();
  v_hoy   date := public.hoy_cdmx();
  v_nota  text := left(btrim(coalesce(p_nota, '')), 300);
  v_item  jsonb;
  v_prod  int;
  v_sabor int;
  v_cant  int;
  v_act   int;
  v_n     int := 0;
begin
  if v_punto is null then raise exception 'Cuenta sin punto de venta'; end if;
  if not (select usa_inventario from public.puntos_venta where id = v_punto) then
    raise exception 'Este punto no usa inventario';
  end if;
  if not exists (select 1 from public.empleados where id = p_empleado_id and punto_id = v_punto and activo) then
    raise exception 'Empleado no válido para este punto';
  end if;
  if length(v_nota) < 3 then raise exception 'Escribe por qué se tira'; end if;
  if exists (select 1 from public.inventario_movimientos where lote = p_lote) then return 0; end if;
  if not public.dia_abierto(v_punto, v_hoy) then raise exception 'Primero registra el inventario de hoy'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0
     or jsonb_array_length(p_items) > 200 then
    raise exception 'No hay piezas que registrar';
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_prod := (v_item->>'producto_id')::int;
    v_sabor := (v_item->>'sabor_id')::int;
    v_cant := (v_item->>'cantidad')::int;
    if v_cant is null or v_cant < 0 or v_cant > 999 then raise exception 'Cantidad no válida'; end if;
    if v_cant = 0 then continue; end if;
    if not exists (select 1 from public.producto_sabores where producto_id = v_prod and sabor_id = v_sabor) then
      raise exception 'Producto o sabor no válido';
    end if;
    select coalesce(max(e.quedan), 0) into v_act from public.existencias(v_punto, v_hoy) e
     where e.producto_id = v_prod and e.sabor_id = v_sabor;
    if v_cant > v_act then
      raise exception 'Solo quedan % de %', v_act,
        (select p.nombre || ' ' || s.nombre from public.productos p, public.sabores s where p.id = v_prod and s.id = v_sabor);
    end if;
    insert into public.inventario_movimientos (lote, punto_id, fecha, producto_id, sabor_id, tipo, cantidad, empleado_id, nota)
    values (p_lote, v_punto, v_hoy, v_prod, v_sabor, 'merma', v_cant, p_empleado_id, v_nota);
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then raise exception 'No hay piezas que registrar'; end if;
  return v_n;
end $$;
revoke all on function public.registrar_merma(uuid, jsonb, text, int) from public, anon;
grant execute on function public.registrar_merma(uuid, jsonb, text, int) to authenticated;

-- ---------- Cierre del día ----------
create or replace function public.cerrar_dia(p_id uuid, p_items jsonb, p_nota text, p_empleado_id int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_punto  text := public.mi_punto();
  v_hoy    date := public.hoy_cdmx();
  v_nota   text := nullif(left(btrim(coalesce(p_nota, '')), 500), '');
  v_c      public.cierres%rowtype;
  r        record;
  v_cont   int;
  v_det    jsonb := '[]'::jsonb;
  v_esp_t  int := 0;
  v_con_t  int := 0;
  v_cuadra boolean := true;
begin
  if v_punto is null then raise exception 'Cuenta sin punto de venta'; end if;
  if not coalesce((select pide_cierre from public.puntos_venta where id = v_punto), false) then
    raise exception 'Este punto no hace inventario de cierre';
  end if;
  if not exists (select 1 from public.empleados where id = p_empleado_id and punto_id = v_punto and activo) then
    raise exception 'Empleado no válido para este punto';
  end if;
  select * into v_c from public.cierres where id = p_id;
  if found then
    return jsonb_build_object('cuadra', v_c.cuadra, 'esperadas', v_c.piezas_esperadas, 'contadas', v_c.piezas_contadas);
  end if;
  if not public.dia_abierto(v_punto, v_hoy) then raise exception 'No hay inventario abierto hoy'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 200 then
    raise exception 'Conteo no válido';
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) i
             where (i->>'contado') is null or (i->>'contado') !~ '^[0-9]{1,3}$') then
    raise exception 'Cantidad no válida';
  end if;

  for r in
    with disp as (
      select ps.producto_id, ps.sabor_id from public.producto_sabores ps
      join public.sabores s on s.id = ps.sabor_id
      join public.productos p on p.id = ps.producto_id
      where s.activo and p.activo and public.disponible_en_punto(v_punto, ps.producto_id, ps.sabor_id)
    ), ex as (select * from public.existencias(v_punto, v_hoy))
    select coalesce(d.producto_id, ex.producto_id) as pid, coalesce(d.sabor_id, ex.sabor_id) as sid,
           coalesce(ex.quedan, 0) as q
    from disp d full join ex on ex.producto_id = d.producto_id and ex.sabor_id = d.sabor_id
  loop
    select coalesce(sum((i->>'contado')::int), 0) into v_cont from jsonb_array_elements(p_items) i
     where (i->>'producto_id')::int = r.pid and (i->>'sabor_id')::int = r.sid;
    if r.q = 0 and v_cont = 0 then continue; end if;
    v_det := v_det || jsonb_build_object('p', r.pid, 's', r.sid, 'q', r.q, 'e', greatest(r.q, 0), 'c', v_cont);
    v_esp_t := v_esp_t + greatest(r.q, 0);
    v_con_t := v_con_t + v_cont;
    if v_cont <> greatest(r.q, 0) then v_cuadra := false; end if;
  end loop;

  if not v_cuadra and (v_nota is null or length(v_nota) < 3) then
    raise exception 'El conteo no cuadra. Escribe una nota de por qué.';
  end if;

  insert into public.cierres (id, punto_id, fecha, empleado_id, cuadra, piezas_esperadas, piezas_contadas, nota)
  values (p_id, v_punto, v_hoy, p_empleado_id, v_cuadra, v_esp_t, v_con_t, v_nota);
  insert into public.cierre_detalle (cierre_id, producto_id, sabor_id, esperado, contado)
  select p_id, (x->>'p')::int, (x->>'s')::int, (x->>'e')::int, (x->>'c')::int from jsonb_array_elements(v_det) x;
  -- La app se ajusta a lo contado
  insert into public.inventario_movimientos (lote, punto_id, fecha, producto_id, sabor_id, tipo, cantidad, empleado_id, nota)
  select p_id, v_punto, v_hoy, (x->>'p')::int, (x->>'s')::int, 'ajuste', (x->>'c')::int - (x->>'q')::int, p_empleado_id, 'Cierre'
  from jsonb_array_elements(v_det) x where (x->>'c')::int <> (x->>'q')::int;

  return jsonb_build_object('cuadra', v_cuadra, 'esperadas', v_esp_t, 'contadas', v_con_t);
end $$;
revoke all on function public.cerrar_dia(uuid, jsonb, text, int) from public, anon;
grant execute on function public.cerrar_dia(uuid, jsonb, text, int) to authenticated;

-- ---------- Códigos (administrador) ----------
create or replace function public.generar_codigo_creador(p_punto text, p_creador text, p_notas text, p_vence date)
returns text language plpgsql security definer set search_path = '' as $$
declare v_cod text; v_i int := 0;
begin
  if not public.es_admin() then raise exception 'Solo el administrador'; end if;
  if not exists (select 1 from public.puntos_venta where id = p_punto) then raise exception 'Punto no válido'; end if;
  if length(btrim(coalesce(p_creador, ''))) < 2 then raise exception 'Escribe el nombre del creador'; end if;
  if p_vence is null or p_vence < public.hoy_cdmx() then raise exception 'La fecha límite no puede ser antes de hoy'; end if;
  loop
    v_i := v_i + 1;
    v_cod := lpad((abs(('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::int % 1000000))::text, 6, '0');
    begin
      insert into public.codigos_creador (codigo, punto_id, creador, notas, vence, creado_por)
      values (v_cod, p_punto, left(btrim(p_creador), 120), nullif(left(btrim(coalesce(p_notas, '')), 1000), ''), p_vence, auth.uid());
      return v_cod;
    exception when unique_violation then
      if v_i > 20 then raise; end if;
    end;
  end loop;
end $$;
revoke all on function public.generar_codigo_creador(text, text, text, date) from public, anon;
grant execute on function public.generar_codigo_creador(text, text, text, date) to authenticated;

create or replace function public.cancelar_codigo_creador(p_id int)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.es_admin() then raise exception 'Solo el administrador'; end if;
  update public.codigos_creador set cancelado_en = now()
   where id = p_id and usado_en is null and cancelado_en is null;
  if not found then raise exception 'Ese código ya se usó o ya estaba cancelado'; end if;
end $$;
revoke all on function public.cancelar_codigo_creador(int) from public, anon;
grant execute on function public.cancelar_codigo_creador(int) to authenticated;

-- ---------- Ventas de hoy (app del punto) ----------
create or replace function public.ventas_hoy()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', v.id, 'folio', v.folio, 'estado', v.estado, 'tipo', v.tipo,
    'hora', to_char(v.fecha_venta at time zone 'America/Mexico_City', 'HH24:MI'),
    'recibida_en', v.recibida_en,
    'empleado_id', v.empleado_id, 'empleado', e.nombre,
    'metodo', case when v.tipo = 'creador' then 'Creador de contenido'
                   else m.nombre || coalesce(' ' || case v.tipo_tarjeta when 'credito' then 'crédito'
                                                       when 'debito' then 'débito' when 'amex' then 'American Express' end, '') end,
    'motivo', v.motivo_cancelacion,
    'cancelada_hora', to_char(v.cancelada_en at time zone 'America/Mexico_City', 'HH24:MI'),
    'items', (select jsonb_agg(jsonb_build_object(
                'producto', d.producto_nombre, 'sabor', d.sabor_nombre, 'cantidad', d.cantidad,
                'precio', d.precio_unitario, 'importe', d.importe)
              order by d.id)
              from public.venta_detalle d where d.venta_id = v.id)
  ) order by v.fecha_venta desc), '[]'::jsonb)
  from public.ventas v
  join public.empleados e on e.id = v.empleado_id
  left join public.metodos_pago m on m.id = v.metodo_pago_id
  where v.punto_id = public.mi_punto()
    and (v.fecha_venta at time zone 'America/Mexico_City')::date = public.hoy_cdmx();
$$;

-- ---------- Reporte de inventario (administrador) ----------
drop function if exists public.reporte_inventario(date, date, text);
create function public.reporte_inventario(p_desde date, p_hasta date, p_punto text default null)
returns table (fecha date, punto text, producto text, sabor text, inicial int, resurtido int, ajustes int,
               mermas int, vendido int, creadores int, quedan int)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.es_admin() then raise exception 'Solo el administrador'; end if;
  return query
    select d::date, pv.nombre, p.nombre, s.nombre, e.inicial, e.resurtido, e.ajustes, e.mermas,
           e.vendido, e.creadores, e.quedan
    from generate_series(p_desde, p_hasta, interval '1 day') d
    cross join public.puntos_venta pv
    cross join lateral public.existencias(pv.id, d::date) e
    join public.productos p on p.id = e.producto_id
    join public.sabores s on s.id = e.sabor_id
    where pv.usa_inventario and (p_punto is null or pv.id = p_punto)
    order by d, pv.orden, p.orden, s.orden;
end $$;
revoke all on function public.reporte_inventario(date, date, text) from public, anon;
grant execute on function public.reporte_inventario(date, date, text) to authenticated;

-- ---------- Vistas para el panel ----------
drop view if exists public.v_ventas_detalle;
create view public.v_ventas_detalle with (security_invoker = true) as
select
  v.folio,
  v.id                                                          as venta_id,
  (v.fecha_venta at time zone 'America/Mexico_City')::date      as fecha,
  to_char(v.fecha_venta at time zone 'America/Mexico_City', 'HH24:MI') as hora,
  v.punto_id,
  p.nombre                                                      as punto,
  e.nombre                                                      as empleado,
  v.metodo_pago_id,
  coalesce(m.nombre, case when v.tipo = 'creador' then 'Creador de contenido' end) as metodo_pago,
  d.producto_nombre                                             as producto,
  d.sabor_nombre                                                as sabor,
  d.cantidad,
  d.precio_unitario,
  d.importe,
  v.estado,
  v.fecha_venta,
  v.recibida_en,
  d.id                                                          as detalle_id,
  v.motivo_cancelacion,
  to_char(v.cancelada_en at time zone 'America/Mexico_City', 'YYYY-MM-DD HH24:MI') as cancelada_en,
  coalesce(ec.nombre, case when v.estado = 'cancelada' then 'Administrador' end) as cancelada_por,
  v.tipo,
  v.tipo_tarjeta,
  case v.tipo_tarjeta when 'credito' then 'Crédito' when 'debito' then 'Débito' when 'amex' then 'American Express' end as tipo_tarjeta_nombre,
  d.precio_lista,
  (d.cantidad * d.precio_lista)::numeric(12,2)                  as valor_referencia,
  cc.creador,
  cc.codigo                                                     as codigo_creador
from public.ventas v
join public.venta_detalle d on d.venta_id = v.id
join public.puntos_venta  p on p.id = v.punto_id
join public.empleados     e on e.id = v.empleado_id
left join public.metodos_pago  m on m.id = v.metodo_pago_id
left join public.empleados ec on ec.id = v.cancelada_por_empleado
left join public.codigos_creador cc on cc.id = v.codigo_creador_id;
revoke all on public.v_ventas_detalle from anon;
grant select on public.v_ventas_detalle to authenticated;

create view public.v_codigos_creador with (security_invoker = true) as
select c.id, c.codigo, c.punto_id, pv.nombre as punto, c.creador, c.notas, c.vence,
       to_char(c.creado_en at time zone 'America/Mexico_City', 'YYYY-MM-DD HH24:MI') as creado,
       to_char(c.usado_en at time zone 'America/Mexico_City', 'YYYY-MM-DD HH24:MI') as usado,
       v.folio, v.estado as estado_venta,
       case when c.cancelado_en is not null then 'Cancelado'
            when c.usado_en is not null then 'Usado'
            when c.vence < public.hoy_cdmx() then 'Vencido'
            else 'Disponible' end as estado,
       (select coalesce(sum(d.cantidad), 0) from public.venta_detalle d where d.venta_id = c.venta_id)::int as piezas,
       (select coalesce(sum(d.cantidad * d.precio_lista), 0) from public.venta_detalle d where d.venta_id = c.venta_id)::numeric(12,2) as valor_referencia,
       (select string_agg(d.cantidad || ' ' || d.producto_nombre || ' ' || d.sabor_nombre, ', ' order by d.id)
          from public.venta_detalle d where d.venta_id = c.venta_id) as productos,
       c.creado_en
from public.codigos_creador c
join public.puntos_venta pv on pv.id = c.punto_id
left join public.ventas v on v.id = c.venta_id;
revoke all on public.v_codigos_creador from anon;
grant select on public.v_codigos_creador to authenticated;

create view public.v_mermas with (security_invoker = true) as
select m.id, m.fecha, to_char(m.creado_en at time zone 'America/Mexico_City', 'HH24:MI') as hora,
       m.punto_id, pv.nombre as punto, p.nombre as producto, s.nombre as sabor, m.cantidad,
       m.nota, e.nombre as empleado, (m.cantidad * p.precio)::numeric(12,2) as valor_referencia
from public.inventario_movimientos m
join public.puntos_venta pv on pv.id = m.punto_id
join public.productos p on p.id = m.producto_id
join public.sabores s on s.id = m.sabor_id
left join public.empleados e on e.id = m.empleado_id
where m.tipo = 'merma';
revoke all on public.v_mermas from anon;
grant select on public.v_mermas to authenticated;

create view public.v_cierres with (security_invoker = true) as
select c.id, c.fecha, to_char(c.creado_en at time zone 'America/Mexico_City', 'HH24:MI') as hora,
       c.punto_id, pv.nombre as punto, e.nombre as empleado, c.cuadra,
       c.piezas_esperadas, c.piezas_contadas, c.nota,
       (select string_agg(p.nombre || ' ' || s.nombre || ': app ' || d.esperado || ', contaron ' || d.contado, '; '
                          order by p.orden, s.orden)
          from public.cierre_detalle d
          join public.productos p on p.id = d.producto_id
          join public.sabores s on s.id = d.sabor_id
         where d.cierre_id = c.id and d.esperado <> d.contado) as diferencias
from public.cierres c
join public.puntos_venta pv on pv.id = c.punto_id
left join public.empleados e on e.id = c.empleado_id;
revoke all on public.v_cierres from anon;
grant select on public.v_cierres to authenticated;
