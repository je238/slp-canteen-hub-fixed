-- SLP AI Bot: "2 dec ki sari purchase / kya kharida". Per vendor: bills, amount
-- and the items with quantities. Transfers from another site (entered as a
-- purchase with "transfer #" in the notes) are flagged. The date is the day
-- the bill was entered in the app, India time.
CREATE OR REPLACE FUNCTION public.poochho_purchases(p_canteen_id uuid, p_from date, p_to date)
RETURNS TABLE(vendor text, is_transfer boolean, bills int, amount numeric, items text, item_count int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from date := greatest(coalesce(p_from, current_date - 30), current_date - 730);
  v_to date := least(coalesce(p_to, current_date), current_date);
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  WITH p AS (
    SELECT p.id, coalesce(s.name, 'Vendor not set') AS vend, coalesce(p.notes ILIKE '%transfer #%', false) AS tr, p.total_amount
    FROM public.purchases p LEFT JOIN public.suppliers s ON s.id = p.supplier_id
    WHERE p.canteen_id = p_canteen_id AND p.status = 'confirmed' AND p.is_opening IS NOT TRUE
      AND (p.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN v_from AND v_to
  ), it AS (
    SELECT p.vend, p.tr, initcap(lower(btrim(pi.item_name))) AS item, lower(coalesce(pi.unit, '')) AS u,
           sum(pi.quantity) AS q, sum(coalesce(pi.total, pi.quantity * pi.rate, 0)) AS amt
    FROM p JOIN public.purchase_items pi ON pi.purchase_id = p.id
    GROUP BY 1, 2, 3, 4
  ), b AS (
    SELECT p.vend, p.tr, count(*)::int AS n, sum(p.total_amount) AS total FROM p GROUP BY 1, 2
  )
  SELECT b.vend, b.tr, b.n, round(b.total, 0),
    (SELECT string_agg(x.item || ' ' || trim(to_char(x.q, 'FM999999990.##')) || coalesce(nullif(' ' || x.u, ' '), ''), ', ' ORDER BY x.amt DESC)
       FROM (SELECT * FROM it WHERE it.vend = b.vend AND it.tr = b.tr ORDER BY it.amt DESC LIMIT 12) x),
    (SELECT count(*)::int FROM it WHERE it.vend = b.vend AND it.tr = b.tr)
  FROM b ORDER BY b.total DESC NULLS LAST
  LIMIT 30;
END $$;
REVOKE ALL ON FUNCTION public.poochho_purchases(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_purchases(uuid, date, date) TO authenticated;
