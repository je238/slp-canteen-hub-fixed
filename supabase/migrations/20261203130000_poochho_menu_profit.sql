-- SLP AI Bot: "sabse profitable menu konsa?" For each served meal (date + meal
-- period): income = people who ate x the site's plate rate for that meal
-- (meal_rates), food cost = value of stock issued against that menu's
-- requisitions. Labour and overheads are not in it.
CREATE OR REPLACE FUNCTION public.poochho_menu_profit(p_canteen_id uuid, p_from date, p_to date)
RETURNS TABLE(menu_date date, meal_period text, dishes text, people int, plate_rate numeric,
              income numeric, food_cost numeric, profit numeric, margin_pct numeric)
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
    SELECT mp.id, mp.menu_date AS d, mp.meal_period::text AS mpd,
           coalesce(mp.actual_headcount, mp.expected_headcount, 0) AS ppl, mr.rate, coalesce(c.c, 0) AS fc,
           (SELECT array_to_string((array_agg(initcap(mi.dish_name)))[1:3], ', ') FROM public.menu_plan_items mi WHERE mi.menu_plan_id = mp.id) AS dish
    FROM public.menu_plans mp
    JOIN public.meal_rates mr ON mr.canteen_id = mp.canteen_id AND mr.meal_period::text = mp.meal_period::text AND mr.rate > 0
    LEFT JOIN cost c ON c.menu_plan_id = mp.id
    WHERE mp.canteen_id = p_canteen_id AND mp.menu_date BETWEEN v_from AND v_to
  )
  SELECT m.d, m.mpd, m.dish, m.ppl::int, m.rate, round(m.ppl * m.rate, 0), round(m.fc, 0),
         round(m.ppl * m.rate - m.fc, 0), round((m.ppl * m.rate - m.fc) * 100 / nullif(m.ppl * m.rate, 0), 1)
  FROM m WHERE m.ppl > 0 AND m.fc > 0
  ORDER BY 9 DESC NULLS LAST;
END $$;
REVOKE ALL ON FUNCTION public.poochho_menu_profit(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_menu_profit(uuid, date, date) TO authenticated;
