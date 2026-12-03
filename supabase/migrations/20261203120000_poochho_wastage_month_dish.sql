-- SLP AI Bot: wastage for a date range (a month, "pichhle 7 din") and,
-- optionally, one dish. Dish names are matched loosely, so "toor daal" finds
-- "Toor dal" and "Toor dal tadka".
--   no dish  -> one row per dish in the range, most wasted first (period is null)
--   one dish -> one row per month and matching dish, oldest month first

CREATE OR REPLACE FUNCTION public.poochho_norm(t text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT replace(replace(replace(regexp_replace(lower(coalesce(t, '')), '[^a-z]', '', 'g'), 'aa', 'a'), 'ee', 'i'), 'oo', 'u')
$$;

CREATE OR REPLACE FUNCTION public.poochho_wastage(p_canteen_id uuid, p_from date, p_to date, p_dish text DEFAULT NULL)
RETURNS TABLE(period text, dish_name text, wasted_kg numeric, times_served int, avg_kg numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from date := greatest(coalesce(p_from, current_date - 30), current_date - 730);
  v_to date := least(coalesce(p_to, current_date), current_date);
  v_dish text := nullif(public.poochho_norm(p_dish), '');
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  WITH w AS (
    SELECT initcap(lower(btrim(mi.dish_name))) AS dish, m.menu_date,
      CASE WHEN EXISTS (SELECT 1 FROM public.menu_unit_wastage u WHERE u.menu_plan_item_id = mi.id)
        THEN (SELECT sum(u.quantity) FROM public.menu_unit_wastage u WHERE u.menu_plan_item_id = mi.id)
        ELSE coalesce(mi.wastage_qty, 0) END AS wasted
    FROM public.menu_plan_items mi
    JOIN public.menu_plans m ON m.id = mi.menu_plan_id
    WHERE m.canteen_id = p_canteen_id
      AND m.menu_date BETWEEN v_from AND v_to
      AND (v_dish IS NULL OR public.poochho_norm(mi.dish_name) LIKE '%' || v_dish || '%')
  )
  SELECT CASE WHEN v_dish IS NULL THEN NULL ELSE to_char(date_trunc('month', w.menu_date), 'Mon YYYY') END,
         w.dish, round(sum(w.wasted), 2), count(*)::int, round(avg(w.wasted), 2)
  FROM w
  GROUP BY 1, w.dish, CASE WHEN v_dish IS NULL THEN NULL ELSE date_trunc('month', w.menu_date) END
  HAVING v_dish IS NOT NULL OR sum(w.wasted) > 0
  ORDER BY CASE WHEN v_dish IS NULL THEN NULL ELSE date_trunc('month', w.menu_date) END, 3 DESC
  LIMIT 30;
END $$;
REVOKE ALL ON FUNCTION public.poochho_wastage(uuid, date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_wastage(uuid, date, date, text) TO authenticated;

-- SLP AI Bot, any other question: the model writes ONE read-only SELECT and it
-- runs here with the manager's own login (SECURITY INVOKER), so row-level
-- security shows them exactly what the app already shows them, nothing more.
-- The function is STABLE and is called over GET, which PostgREST runs in a
-- read-only transaction; the text checks below are a second guard.
CREATE OR REPLACE FUNCTION public.poochho_sql(p_sql text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_sql text := btrim(regexp_replace(coalesce(p_sql, ''), ';\s*$', ''));
  v_out jsonb;
BEGIN
  IF public.my_rank() < 20 THEN RAISE EXCEPTION 'Only managers and above can ask this'; END IF;
  IF v_sql !~* '^(select|with)\s' THEN RAISE EXCEPTION 'Only a SELECT can be asked'; END IF;
  IF position(';' IN v_sql) > 0 THEN RAISE EXCEPTION 'One statement only'; END IF;
  IF v_sql ~* '\m(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|copy|call|do|execute|set|reset|vacuum|analyze|lock|listen|notify|prepare|comment|refresh|into|security)\M'
     OR v_sql ~* '(pg_|auth\.|storage\.|vault|dblink|lo_|\$\$)' THEN
    RAISE EXCEPTION 'That query is not allowed';
  END IF;
  EXECUTE format('SELECT coalesce(jsonb_agg(t), ''[]''::jsonb) FROM (SELECT * FROM (%s) q LIMIT 100) t', v_sql) INTO v_out;
  RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION public.poochho_sql(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_sql(text) TO authenticated;
