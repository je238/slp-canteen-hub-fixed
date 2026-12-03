-- SLP AI Bot: three more fixed reports.

-- "Store keeper ne konsa saman nahi diya / kam diya?" Requisition lines where
-- the store cut or cancelled some of what the kitchen asked for.
CREATE OR REPLACE FUNCTION public.poochho_store_short(p_canteen_id uuid, p_from date, p_to date)
RETURNS TABLE(req_date date, req_no int, meal_period text, item_name text, unit text,
              asked numeric, given numeric, not_given numeric, reason text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from date := greatest(coalesce(p_from, current_date - 30), current_date - 730);
  v_to date := least(coalesce(p_to, current_date), current_date);
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  SELECT r.req_date, r.req_no::int, r.meal_period::text, coalesce(i.name, '?'), ri.unit,
         round(ri.requested_qty, 2), round(coalesce(ri.issued_qty, 0), 2),
         round(greatest(coalesce(ri.cancelled_qty, 0), ri.requested_qty - coalesce(ri.issued_qty, 0)), 2),
         coalesce(nullif(btrim(ri.cancellation_reason), ''), CASE WHEN r.status IN ('rejected', 'cancelled') THEN 'Requisition ' || r.status END)
  FROM public.requisitions r
  JOIN public.requisition_items ri ON ri.requisition_id = r.id
  LEFT JOIN public.ingredients i ON i.id = ri.ingredient_id
  WHERE r.canteen_id = p_canteen_id AND r.req_date BETWEEN v_from AND v_to
    AND r.status IN ('issued', 'rejected', 'cancelled')
    AND (coalesce(ri.cancelled_qty, 0) > 0 OR coalesce(ri.issued_qty, 0) < ri.requested_qty)
  ORDER BY r.req_date DESC, r.req_no DESC
  LIMIT 200;
END $$;
REVOKE ALL ON FUNCTION public.poochho_store_short(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_store_short(uuid, date, date) TO authenticated;

-- "Actual aur company (Eicher) final count mein kitna antar?" Each meal where
-- both are entered, the gap, and what the gap is worth at the plate rate.
CREATE OR REPLACE FUNCTION public.poochho_punch_diff(p_canteen_id uuid, p_from date, p_to date)
RETURNS TABLE(menu_date date, meal_period text, actual int, company_final int, diff int, plate_rate numeric, diff_value numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from date := greatest(coalesce(p_from, current_date - 30), current_date - 730);
  v_to date := least(coalesce(p_to, current_date), current_date);
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  SELECT mp.menu_date, mp.meal_period::text, mp.actual_headcount, mp.company_punch_count,
         mp.company_punch_count - mp.actual_headcount, mr.rate,
         round((mp.company_punch_count - mp.actual_headcount) * coalesce(mr.rate, 0), 0)
  FROM public.menu_plans mp
  LEFT JOIN public.meal_rates mr ON mr.canteen_id = mp.canteen_id AND mr.meal_period::text = mp.meal_period::text
  WHERE mp.canteen_id = p_canteen_id AND mp.menu_date BETWEEN v_from AND v_to
    AND mp.actual_headcount IS NOT NULL AND mp.company_punch_count IS NOT NULL
  ORDER BY abs(mp.company_punch_count - mp.actual_headcount) DESC, mp.menu_date DESC;
END $$;
REVOKE ALL ON FUNCTION public.poochho_punch_diff(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_punch_diff(uuid, date, date) TO authenticated;

-- "Kis vendor ka invoice / bill nahi aaya?" Confirmed purchases whose bill is
-- still marked pending.
CREATE OR REPLACE FUNCTION public.poochho_bills_pending(p_canteen_id uuid)
RETURNS TABLE(bill_date date, vendor text, amount numeric, days_waiting int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  SELECT p.created_at::date, coalesce(s.name, 'Vendor not set'), round(p.total_amount, 0), (current_date - p.created_at::date)::int
  FROM public.purchases p LEFT JOIN public.suppliers s ON s.id = p.supplier_id
  WHERE p.canteen_id = p_canteen_id AND p.status = 'confirmed' AND p.is_opening IS NOT TRUE AND p.bill_status = 'pending'
  ORDER BY p.created_at ASC
  LIMIT 50;
END $$;
REVOKE ALL ON FUNCTION public.poochho_bills_pending(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_bills_pending(uuid) TO authenticated;
