-- SLP AI Bot: "kis item ka rate badha?" Latest bill rate of each item against
-- its average on bills more than a week older, biggest rise first.
CREATE OR REPLACE FUNCTION public.poochho_rate_changes(p_canteen_id uuid, p_days int DEFAULT 60)
RETURNS TABLE(item_name text, unit text, vendor text, old_avg_rate numeric, latest_rate numeric, change_pct numeric, latest_date date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  WITH r AS (
    SELECT initcap(lower(btrim(pi.item_name))) AS item, lower(coalesce(pi.unit, '')) AS u, pi.rate, p.created_at,
           coalesce(s.name, 'Vendor not set') AS vend
    FROM public.purchase_items pi
    JOIN public.purchases p ON p.id = pi.purchase_id
    LEFT JOIN public.suppliers s ON s.id = p.supplier_id
    WHERE p.canteen_id = p_canteen_id AND p.status = 'confirmed' AND pi.rate > 0
      AND p.created_at >= now() - make_interval(days => greatest(14, least(coalesce(p_days, 60), 365)))
  ), latest AS (
    SELECT DISTINCT ON (r.item, r.u) r.item, r.u, r.rate, r.created_at, r.vend FROM r ORDER BY r.item, r.u, r.created_at DESC
  ), earlier AS (
    -- Bills more than a week before the latest one: the "old" price.
    SELECT r.item, r.u, avg(r.rate) AS old_avg FROM r JOIN latest l ON l.item = r.item AND l.u = r.u
    WHERE r.created_at < l.created_at - interval '7 days' GROUP BY r.item, r.u
  )
  SELECT l.item, nullif(l.u, ''), l.vend, round(e.old_avg, 2), round(l.rate, 2),
         round((l.rate - e.old_avg) * 100 / e.old_avg, 1), l.created_at::date
  FROM latest l JOIN earlier e ON e.item = l.item AND e.u = l.u
  WHERE e.old_avg > 0 AND l.rate <> e.old_avg
  ORDER BY 6 DESC LIMIT 20;
END $$;
REVOKE ALL ON FUNCTION public.poochho_rate_changes(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_rate_changes(uuid, int) TO authenticated;
