-- SLP AI Bot: "manager ne kab se order approve nahi kiya". What is waiting
-- right now, at which step, since when, plus when the last approval happened.
CREATE OR REPLACE FUNCTION public.poochho_pending_approvals(p_canteen_id uuid)
RETURNS TABLE(step text, req_no int, req_date date, meal_period text, created_at_ist text, hours_waiting numeric,
              items int, value numeric, last_approved_at_ist text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_last text;
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  SELECT to_char(max(r.reviewed_at) AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH12:MI AM') INTO v_last
    FROM public.requisitions r WHERE r.canteen_id = p_canteen_id AND r.status IN ('approved', 'issued') AND r.reviewed_at IS NOT NULL;
  RETURN QUERY
  SELECT CASE WHEN r.status = 'approved' THEN 'Store issue baaki'
              WHEN r.head_chef_required AND r.head_chef_status = 'pending' THEN 'Head chef approve baaki'
              ELSE 'Manager approve baaki' END,
         r.req_no::int, r.req_date, r.meal_period::text,
         to_char(r.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH12:MI AM'),
         round((extract(epoch FROM now() - coalesce(CASE WHEN r.status = 'approved' THEN r.reviewed_at END, r.created_at)) / 3600)::numeric, 0),
         (SELECT count(*)::int FROM public.requisition_items ri WHERE ri.requisition_id = r.id),
         (SELECT round(sum(coalesce(ri.approved_qty, ri.requested_qty) * coalesce(ri.rate, 0)), 0) FROM public.requisition_items ri WHERE ri.requisition_id = r.id),
         v_last
  FROM public.requisitions r
  WHERE r.canteen_id = p_canteen_id AND r.status IN ('pending', 'approved')
  ORDER BY r.created_at;
END $$;
REVOKE ALL ON FUNCTION public.poochho_pending_approvals(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_pending_approvals(uuid) TO authenticated;
