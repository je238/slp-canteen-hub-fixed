-- "Poochho": a manager asks in plain Hinglish ("sabse zyada wastage kis dish
-- mein?") and gets the answer. The AI model never sees the database and never
-- invents a number: it only picks ONE of the fixed, read-only questions below
-- and words the rows those return. Every function checks the caller is a
-- manager (rank 20+) with access to that canteen, exactly like the rest of
-- the app, and is called with the manager's own login.

-- 1. Which dish wastes the most (kg), last N days.
--    Unit rows (menu_unit_wastage) when present, else the older per-dish figure,
--    same rule as menu_wastage_context().
CREATE OR REPLACE FUNCTION public.poochho_wastage_by_dish(p_canteen_id uuid, p_days int DEFAULT 30)
RETURNS TABLE(dish_name text, wasted_kg numeric, times_served int, avg_kg numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  WITH w AS (
    SELECT initcap(lower(btrim(mi.dish_name))) AS dish,
      CASE WHEN EXISTS (SELECT 1 FROM public.menu_unit_wastage u WHERE u.menu_plan_item_id = mi.id)
        THEN (SELECT sum(u.quantity) FROM public.menu_unit_wastage u WHERE u.menu_plan_item_id = mi.id)
        ELSE coalesce(mi.wastage_qty, 0) END AS wasted
    FROM public.menu_plan_items mi
    JOIN public.menu_plans m ON m.id = mi.menu_plan_id
    WHERE m.canteen_id = p_canteen_id
      AND m.menu_date >= current_date - greatest(1, least(coalesce(p_days, 30), 365))
      AND m.menu_date <= current_date
  )
  SELECT w.dish, round(sum(w.wasted), 2), count(*)::int, round(avg(w.wasted), 2)
  FROM w GROUP BY w.dish
  HAVING sum(w.wasted) > 0
  ORDER BY 2 DESC LIMIT 15;
END $$;

-- 2. What rate each vendor charged for an item (confirmed bills), last N days.
CREATE OR REPLACE FUNCTION public.poochho_vendor_rates(p_canteen_id uuid, p_item text DEFAULT NULL, p_days int DEFAULT 60)
RETURNS TABLE(item_name text, vendor text, unit text, last_rate numeric, min_rate numeric, max_rate numeric, bills int, last_date date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  WITH r AS (
    SELECT initcap(lower(btrim(pi.item_name))) AS item, coalesce(s.name, 'Vendor not set') AS vendor,
           pi.unit, pi.rate, p.created_at
    FROM public.purchase_items pi
    JOIN public.purchases p ON p.id = pi.purchase_id
    LEFT JOIN public.suppliers s ON s.id = p.supplier_id
    WHERE p.canteen_id = p_canteen_id AND p.status = 'confirmed' AND pi.rate > 0
      AND p.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 60), 365)))
      AND (coalesce(btrim(p_item), '') = '' OR pi.item_name ILIKE '%' || btrim(p_item) || '%')
  )
  SELECT r.item, r.vendor, max(r.unit),
    (array_agg(r.rate ORDER BY r.created_at DESC))[1],
    min(r.rate), max(r.rate), count(*)::int, max(r.created_at)::date
  FROM r GROUP BY r.item, r.vendor
  ORDER BY r.item, 4 LIMIT 30;
END $$;

-- 3. Which vendor is still owed money.
CREATE OR REPLACE FUNCTION public.poochho_payment_due(p_canteen_id uuid)
RETURNS TABLE(vendor text, bills int, amount_due numeric, oldest_bill date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.my_rank() < 20 OR NOT public.can_access_canteen(p_canteen_id) THEN
    RAISE EXCEPTION 'You do not have access to this site';
  END IF;
  RETURN QUERY
  SELECT coalesce(s.name, 'Vendor not set'), count(*)::int,
         round(sum(coalesce(p.total_amount, 0)), 2), min(p.created_at)::date
  FROM public.purchases p
  LEFT JOIN public.suppliers s ON s.id = p.supplier_id
  WHERE p.canteen_id = p_canteen_id AND p.status = 'confirmed' AND p.payment_status <> 'paid'
  GROUP BY 1 ORDER BY 3 DESC LIMIT 20;
END $$;

REVOKE ALL ON FUNCTION public.poochho_wastage_by_dish(uuid, int) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.poochho_vendor_rates(uuid, text, int) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.poochho_payment_due(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.poochho_wastage_by_dish(uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.poochho_vendor_rates(uuid, text, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.poochho_payment_due(uuid) TO authenticated;

-- Where the laptop's Qwen can be reached right now. The laptop sends its
-- address here every few minutes (with a shared secret, via the poochho
-- function); nobody reads this table directly.
CREATE TABLE IF NOT EXISTS public.poochho_engine (
  id int PRIMARY KEY CHECK (id = 1),
  url text NOT NULL,
  model text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.poochho_engine ENABLE ROW LEVEL SECURITY;

-- Every question and answer, kept to later teach our own model ("SLP Sahayak").
CREATE TABLE IF NOT EXISTS public.poochho_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asked_by uuid NOT NULL REFERENCES auth.users(id),
  canteen_id uuid NOT NULL REFERENCES public.canteens(id),
  question text NOT NULL,
  tool text,
  tool_args jsonb,
  answer text,
  engine text,
  ms int,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS poochho_log_canteen_idx ON public.poochho_log (canteen_id, created_at DESC);
ALTER TABLE public.poochho_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admins read poochho log" ON public.poochho_log;
CREATE POLICY "admins read poochho log" ON public.poochho_log FOR SELECT TO authenticated
  USING (public.my_rank() >= 60);

-- The laptop proves itself with its secret (only the SHA-256 is kept here; set
-- secret_sha256 once by hand) and leaves a fresh per-start token, which the
-- function then sends with each question. No secret in Supabase Secrets needed.
ALTER TABLE public.poochho_engine ALTER COLUMN url DROP NOT NULL;
ALTER TABLE public.poochho_engine ALTER COLUMN model SET DEFAULT 'qwen3:4b-instruct-2507-q4_K_M';
ALTER TABLE public.poochho_engine ALTER COLUMN seen_at DROP NOT NULL;
ALTER TABLE public.poochho_engine ALTER COLUMN seen_at DROP DEFAULT;
ALTER TABLE public.poochho_engine ADD COLUMN IF NOT EXISTS token text;
ALTER TABLE public.poochho_engine ADD COLUMN IF NOT EXISTS secret_sha256 text;
REVOKE ALL ON public.poochho_engine FROM anon, authenticated;
