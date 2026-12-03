-- SLP AI Bot: Rinku Mama's questions (2026-12-03).
-- All are read-only, SECURITY DEFINER, for a manager or above of that site.

-- 1. "Sabse zyada / kam costing wala menu", "costing wise accha menu":
--    food cost per plate of each meal = issued value of its requisitions / people.
CREATE OR REPLACE FUNCTION public.poochho_menu_cost(p_canteen_id uuid, p_from date, p_to date)
RETURNS TABLE(menu_date date, meal_period text, dishes text, people int, food_cost numeric, cost_per_plate numeric, plate_rate numeric, cost_pct numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from date := greatest(coalesce(p_from, current_date - 30), current_date - 730);
  v_to date := least(coalesce(p_to, current_date), current_date);
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  WITH cost AS (
    SELECT r.menu_plan_id, sum(coalesce(ri.issued_value, ri.issued_qty * ri.rate, 0)) AS c
    FROM public.requisitions r JOIN public.requisition_items ri ON ri.requisition_id = r.id
    WHERE r.canteen_id = p_canteen_id AND r.status = 'issued' AND r.menu_plan_id IS NOT NULL
      AND r.req_date BETWEEN v_from - 2 AND v_to + 1
    GROUP BY r.menu_plan_id
  ), m AS (
    SELECT mp.menu_date AS d, mp.meal_period::text AS mpd,
           coalesce(mp.actual_headcount, mp.expected_headcount, 0) AS ppl, c.c AS fc,
           (SELECT mr.rate FROM public.meal_rates mr WHERE mr.canteen_id = mp.canteen_id AND mr.meal_period::text = mp.meal_period::text AND mr.rate > 0 LIMIT 1) AS rate,
           (SELECT array_to_string((array_agg(initcap(mi.dish_name)))[1:4], ', ') FROM public.menu_plan_items mi WHERE mi.menu_plan_id = mp.id) AS dish
    FROM public.menu_plans mp JOIN cost c ON c.menu_plan_id = mp.id
    WHERE mp.canteen_id = p_canteen_id AND mp.menu_date BETWEEN v_from AND v_to
  )
  SELECT m.d, m.mpd, m.dish, m.ppl::int, round(m.fc, 0), round(m.fc / m.ppl, 2), m.rate,
         round(m.fc / m.ppl * 100 / nullif(m.rate, 0), 1)
  FROM m WHERE m.ppl > 0 AND m.fc > 0
  ORDER BY 6 DESC;
END $$;

-- 2. "Average weekly consumption": what the store issued per item, per week.
CREATE OR REPLACE FUNCTION public.poochho_consumption(p_canteen_id uuid, p_from date, p_to date, p_item text DEFAULT NULL)
RETURNS TABLE(item_name text, unit text, total_issued numeric, per_week numeric, value_per_week numeric, weeks numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from date := greatest(coalesce(p_from, current_date - 28), current_date - 730);
  v_to date := least(coalesce(p_to, current_date), current_date);
  v_weeks numeric;
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  v_weeks := greatest((v_to - v_from + 1) / 7.0, 1);
  RETURN QUERY
  SELECT i.name, coalesce(max(ri.unit), i.unit), round(sum(ri.issued_qty), 2),
         round(sum(ri.issued_qty) / v_weeks, 2),
         round(sum(coalesce(ri.issued_value, ri.issued_qty * ri.rate, 0)) / v_weeks, 0), round(v_weeks, 1)
  FROM public.requisitions r
  JOIN public.requisition_items ri ON ri.requisition_id = r.id
  JOIN public.ingredients i ON i.id = ri.ingredient_id
  WHERE r.canteen_id = p_canteen_id AND r.status = 'issued' AND coalesce(ri.issued_qty, 0) > 0
    AND r.req_date BETWEEN v_from AND v_to
    AND (coalesce(btrim(p_item), '') = '' OR i.name ILIKE '%' || btrim(p_item) || '%')
  GROUP BY i.id, i.name, i.unit
  ORDER BY 5 DESC NULLS LAST
  LIMIT 30;
END $$;

-- 3. "Toor dal ki is mahine average purchase price": quantity-weighted average
--    rate per vendor over the period, with the lowest and highest bill rate.
CREATE OR REPLACE FUNCTION public.poochho_item_price(p_canteen_id uuid, p_item text, p_from date, p_to date)
RETURNS TABLE(item_name text, vendor text, unit text, bills int, quantity numeric, avg_rate numeric, min_rate numeric, max_rate numeric, last_rate numeric, last_date date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from date := greatest(coalesce(p_from, current_date - 30), current_date - 730);
  v_to date := least(coalesce(p_to, current_date), current_date);
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  WITH r AS (
    SELECT initcap(lower(btrim(pi.item_name))) AS item, coalesce(s.name, 'Vendor not set') AS vend,
           lower(coalesce(pi.unit, '')) AS u, pi.quantity AS q, pi.rate, p.created_at
    FROM public.purchase_items pi
    JOIN public.purchases p ON p.id = pi.purchase_id
    LEFT JOIN public.suppliers s ON s.id = p.supplier_id
    WHERE p.canteen_id = p_canteen_id AND p.status = 'confirmed' AND p.is_opening IS NOT TRUE AND pi.rate > 0
      AND (p.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN v_from AND v_to
      AND (coalesce(btrim(p_item), '') = '' OR pi.item_name ILIKE '%' || btrim(p_item) || '%')
  )
  SELECT r.item, r.vend, nullif(r.u, ''), count(*)::int, round(sum(r.q), 2),
         round(sum(r.q * r.rate) / nullif(sum(r.q), 0), 2), round(min(r.rate), 2), round(max(r.rate), 2),
         round((array_agg(r.rate ORDER BY r.created_at DESC))[1], 2), (max(r.created_at) AT TIME ZONE 'Asia/Kolkata')::date
  FROM r GROUP BY r.item, r.vend, r.u
  ORDER BY sum(r.q * r.rate) DESC LIMIT 30;
END $$;

-- 4. "Approval karne ka average time": requisition raised -> reviewed
--    (approved / rejected) -> issued, and purchase entered -> approved.
--    Average and median in minutes, with how many entries.
CREATE OR REPLACE FUNCTION public.poochho_approval_time(p_canteen_id uuid, p_from date, p_to date)
RETURNS TABLE(step text, entries int, avg_min numeric, median_min numeric, slowest_min numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from date := greatest(coalesce(p_from, current_date - 30), current_date - 730);
  v_to date := least(coalesce(p_to, current_date), current_date);
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  WITH g AS (
    SELECT 1 AS o, 'Requisition banne se approve/reject tak' AS st, extract(epoch FROM r.reviewed_at - r.created_at) / 60 AS m
      FROM public.requisitions r WHERE r.canteen_id = p_canteen_id AND r.reviewed_at > r.created_at AND r.req_date BETWEEN v_from AND v_to
    UNION ALL
    SELECT 2, 'Head chef ki manzoori', extract(epoch FROM r.head_chef_reviewed_at - r.created_at) / 60
      FROM public.requisitions r WHERE r.canteen_id = p_canteen_id AND r.head_chef_reviewed_at > r.created_at AND r.req_date BETWEEN v_from AND v_to
    UNION ALL
    SELECT 3, 'Approve se store issue tak', extract(epoch FROM r.issued_at - r.reviewed_at) / 60
      FROM public.requisitions r WHERE r.canteen_id = p_canteen_id AND r.issued_at > r.reviewed_at AND r.req_date BETWEEN v_from AND v_to
    UNION ALL
    SELECT 4, 'Requisition banne se issue tak (poora)', extract(epoch FROM r.issued_at - r.created_at) / 60
      FROM public.requisitions r WHERE r.canteen_id = p_canteen_id AND r.issued_at > r.created_at AND r.req_date BETWEEN v_from AND v_to
    UNION ALL
    SELECT 5, 'Kharid entry se approve tak', extract(epoch FROM p.approved_at - p.created_at) / 60
      FROM public.purchases p WHERE p.canteen_id = p_canteen_id AND p.approved_at > p.created_at AND p.is_opening IS NOT TRUE
        AND (p.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN v_from AND v_to
  )
  SELECT g.st, count(*)::int, round(avg(g.m), 0), round((percentile_cont(0.5) WITHIN GROUP (ORDER BY g.m))::numeric, 0), round(max(g.m), 0)
  FROM g GROUP BY g.o, g.st ORDER BY g.o;
END $$;

-- 5. "Daily kis time par stock update hota hai": stock movements by hour of
--    the day (India time) and kind, over the period.
CREATE OR REPLACE FUNCTION public.poochho_stock_timing(p_canteen_id uuid, p_from date, p_to date)
RETURNS TABLE(hour_slot text, entries int, days int, purchase_in int, issue_out int, returns int, audit_manual int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from date := greatest(coalesce(p_from, current_date - 30), current_date - 730);
  v_to date := least(coalesce(p_to, current_date), current_date);
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  WITH s AS (
    SELECT (sl.created_at AT TIME ZONE 'Asia/Kolkata') AS t, sl.reference_type AS rt
    FROM public.stock_ledger sl
    WHERE sl.canteen_id = p_canteen_id AND (sl.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN v_from AND v_to
  )
  SELECT lpad(extract(hour FROM s.t)::int::text, 2, '0') || ':00-' || lpad(((extract(hour FROM s.t)::int + 1) % 24)::text, 2, '0') || ':00',
         count(*)::int, count(DISTINCT s.t::date)::int,
         count(*) FILTER (WHERE s.rt = 'purchase')::int, count(*) FILTER (WHERE s.rt = 'issue')::int,
         count(*) FILTER (WHERE s.rt = 'return')::int, count(*) FILTER (WHERE s.rt IN ('audit', 'manual'))::int
  FROM s GROUP BY extract(hour FROM s.t) ORDER BY extract(hour FROM s.t);
END $$;

REVOKE ALL ON FUNCTION public.poochho_menu_cost(uuid, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.poochho_consumption(uuid, date, date, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.poochho_item_price(uuid, text, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.poochho_approval_time(uuid, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.poochho_stock_timing(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_menu_cost(uuid, date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.poochho_consumption(uuid, date, date, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.poochho_item_price(uuid, text, date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.poochho_approval_time(uuid, date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.poochho_stock_timing(uuid, date, date) TO authenticated;

-- 6. "Pichhle mahine ke data se dekho store keeper ne sahi items nikale ya
--    galti hai": issue per 100 people of each item, this period vs the same
--    length before it. Big jumps are what to check first.
CREATE OR REPLACE FUNCTION public.poochho_issue_check(p_canteen_id uuid, p_from date, p_to date)
RETURNS TABLE(item_name text, unit text, now_per_100 numeric, before_per_100 numeric, change_pct numeric, now_issued numeric, extra_value numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from date := greatest(coalesce(p_from, date_trunc('month', current_date)::date), current_date - 730);
  v_to date := least(coalesce(p_to, current_date), current_date);
  v_len int;
  v_pf date; v_pt date;
  v_ppl_now numeric; v_ppl_before numeric;
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  -- The earlier period is the previous calendar month when this one starts
  -- on the 1st, else the same number of days just before.
  IF extract(day FROM v_from) = 1 THEN
    v_pf := (v_from - interval '1 month')::date; v_pt := v_from - 1;
  ELSE
    v_len := v_to - v_from + 1; v_pt := v_from - 1; v_pf := v_from - v_len;
  END IF;
  SELECT sum(coalesce(actual_headcount, expected_headcount, 0)) INTO v_ppl_now FROM public.menu_plans
    WHERE canteen_id = p_canteen_id AND menu_date BETWEEN v_from AND v_to;
  SELECT sum(coalesce(actual_headcount, expected_headcount, 0)) INTO v_ppl_before FROM public.menu_plans
    WHERE canteen_id = p_canteen_id AND menu_date BETWEEN v_pf AND v_pt;
  IF coalesce(v_ppl_now, 0) = 0 OR coalesce(v_ppl_before, 0) = 0 THEN RETURN; END IF;
  RETURN QUERY
  WITH iss AS (
    SELECT ri.ingredient_id, (r.req_date >= v_from) AS is_now, sum(ri.issued_qty) AS q,
           sum(coalesce(ri.issued_value, ri.issued_qty * ri.rate, 0)) AS v
    FROM public.requisitions r JOIN public.requisition_items ri ON ri.requisition_id = r.id
    WHERE r.canteen_id = p_canteen_id AND r.status = 'issued' AND coalesce(ri.issued_qty, 0) > 0
      AND r.req_date BETWEEN v_pf AND v_to
    GROUP BY 1, 2
  ), x AS (
    SELECT i.name, i.unit AS u,
           coalesce(max(iss.q) FILTER (WHERE iss.is_now), 0) AS qn, coalesce(max(iss.q) FILTER (WHERE NOT iss.is_now), 0) AS qb,
           coalesce(max(iss.v) FILTER (WHERE iss.is_now), 0) AS vn
    FROM iss JOIN public.ingredients i ON i.id = iss.ingredient_id
    GROUP BY i.id, i.name, i.unit
  )
  SELECT x.name, x.u, round(x.qn * 100 / v_ppl_now, 3), round(x.qb * 100 / v_ppl_before, 3),
         round(((x.qn / v_ppl_now) - (x.qb / v_ppl_before)) * 100 / nullif(x.qb / v_ppl_before, 0), 0),
         round(x.qn, 2),
         round(CASE WHEN x.qn > 0 THEN (x.vn / x.qn) * (x.qn - x.qb * v_ppl_now / v_ppl_before) END, 0)
  FROM x WHERE x.qb > 0 AND x.qn > 0
  ORDER BY 7 DESC NULLS LAST
  LIMIT 25;
END $$;
REVOKE ALL ON FUNCTION public.poochho_issue_check(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_issue_check(uuid, date, date) TO authenticated;
