// "SLP AI Bot": a manager asks in plain words ("sabse zyada wastage kis dish
// mein?") and gets the answer from the app's own entries. The answer is
// worded by Qwen on our laptop (or Google's model when the laptop is off);
// the numbers always come straight from the database and are shown below it.
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAppContext } from "@/contexts/AppContext";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Loader2, MessageCircleQuestion, Send } from "lucide-react";

type Turn = { q: string; a?: string; rows?: any[]; engine?: string; error?: string; guess?: boolean };

const EXAMPLES = [
  "Is mahine sabse zyada wastage kis dish mein hua?",
  "Kis kis item ka rate badha?",
  "Tamatar kis vendor se kitne ka aaya?",
  "Toor dal ka wastage har mahine kitna hua?",
  "Kal kitne requisition issue hue?",
  "Pichhle mahine sabse profitable menu konsa tha?",
  "Is mahine store ne kya saman kam diya?",
  "Pichhle mahine actual aur company final count mein kitna antar?",
  "Kis vendor ka bill abhi tak nahi aaya?",
  "Costing wise accha menu kaunsa hai?",
  "Average weekly consumption kya aa raha hai?",
  "Approval karne ka average time kya hai?",
  "Pichhle mahine se milaake batao, store keeper ne sahi saman nikala?",
];

const COLS: Record<string, string> = {
  dish_name: "Dish", wasted_kg: "Wastage kg", times_served: "Kitni baar", avg_kg: "Avg kg",
  item_name: "Item", vendor: "Vendor", unit: "Unit", old_avg_rate: "Pehle", latest_rate: "Ab", change_pct: "Badlav %", latest_date: "Last bill", previous_rate: "Pichhla rate", previous_date: "Kab tak", last_rate: "Last rate", min_rate: "Kam", max_rate: "Zyada",
  bills: "Bill", amount_due: "Baaki ₹", oldest_bill: "Purana bill", last_date: "Last date", period: "Mahina", is_transfer: "Transfer?", items: "Saman", item_count: "Kitne item",
  menu_date: "Din", meal_period: "Meal", dishes: "Menu", people: "Log", plate_rate: "Plate ₹", income: "Kamai ₹", food_cost: "Kharch ₹", profit: "Munafa ₹", margin_pct: "Margin %",
  req_date: "Din", req_no: "Req #", asked: "Maanga", given: "Diya", not_given: "Nahi diya", reason: "Wajah",
  cost_per_plate: "Costing/plate ₹", cost_pct: "Plate rate ka %", total_issued: "Kul issue", per_week: "Har hafte", value_per_week: "₹/hafta", weeks: "Hafte",
  quantity: "Matra", avg_rate: "Avg rate ₹", step: "Kaam", entries: "Entry", avg_min: "Avg min", median_min: "Aam taur min", slowest_min: "Sabse lamba min",
  hour_slot: "Samay", days: "Din", purchase_in: "Kharid", issue_out: "Issue", returns: "Wapsi", audit_manual: "Audit",
  created_at_ist: "Kab bani", hours_waiting: "Kitne ghante se", value: "~₹", last_approved_at_ist: "Aakhri approval",
  now_per_100: "Ab /100 log", before_per_100: "Pehle /100 log", now_issued: "Ab kul issue", extra_value: "Zyada ₹",
  actual: "Actual", company_final: "Company final", diff: "Antar", diff_value: "Antar ₹", bill_date: "Kharid", amount: "₹", days_waiting: "Din se",
};

async function askPoochho(question: string, canteenId: string, history: string[]) {
  const { data: sess } = await supabase.auth.getSession();
  const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/poochho`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string,
      Authorization: `Bearer ${sess.session?.access_token ?? ""}`,
    },
    body: JSON.stringify({ question, canteen_id: canteenId, history }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) throw new Error(j.error || `Error ${res.status}`);
  return j as { answer: string; rows: any[]; engine: string; guess?: boolean };
}

export default function Poochho() {
  const { selectedCanteen } = useAppContext();
  const { isManagerOrAbove } = useAuth() as any;
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  if (!isManagerOrAbove) return null;

  const oneSite = selectedCanteen && selectedCanteen !== "all";
  const send = async (q: string) => {
    q = q.trim();
    if (!q || busy || !oneSite) return;
    setText("");
    setBusy(true);
    setTurns(t => [...t, { q }]);
    try {
      // The last two questions go along, so "october month me" follows on.
      const history = turns.filter(t => t.a).slice(-2).map(t => t.q);
      const r = await askPoochho(q, selectedCanteen, history);
      setTurns(t => t.map((x, i) => (i === t.length - 1 ? { ...x, a: r.answer, rows: r.rows, engine: r.engine, guess: r.guess } : x)));
    } catch (e: any) {
      setTurns(t => t.map((x, i) => (i === t.length - 1 ? { ...x, error: e?.message || "Jawab nahi mila" } : x)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-9 gap-1.5 px-2 sm:px-3" aria-label="SLP AI Bot">
          <MessageCircleQuestion className="h-4 w-4" />
          <span className="hidden sm:inline">SLP AI Bot</span>
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="flex w-full flex-col gap-3 sm:max-w-md">
        <SheetHeader>
          <SheetTitle>SLP AI Bot</SheetTitle>
          <p className="text-xs text-muted-foreground">App ke hisaab se seedha jawab. Number app ki entry se aate hain.</p>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {!oneSite && <p className="rounded-md bg-muted p-3 text-sm">Upar se ek site chunein, phir poochhein.</p>}
          {oneSite && turns.length === 0 && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">Aise poochh sakte hain:</p>
              {EXAMPLES.map(e => (
                <button key={e} type="button" onClick={() => send(e)}
                  className="block w-full rounded-md border px-3 py-2 text-left text-sm hover:bg-muted">{e}</button>
              ))}
            </div>
          )}
          {turns.map((t, i) => (
            <div key={i} className="space-y-1.5">
              <div className="ml-8 rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground">{t.q}</div>
              {!t.a && !t.error && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Soch raha hoon…</div>}
              {t.error && <div className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{t.error}</div>}
              {t.a && (
                <div className="mr-4 space-y-2 rounded-lg bg-muted px-3 py-2 text-sm">
                  {t.guess && <p className="text-[11px] font-medium text-amber-700">Andaza: bot ne khud query likhi hai, neeche data check karein.</p>}
                  <p className="whitespace-pre-wrap">{t.a}</p>
                  {!!t.rows?.length && (
                    <details className="text-xs">
                      <summary className="cursor-pointer text-muted-foreground">App ka data dekhein ({t.rows.length})</summary>
                      <div className="mt-1 overflow-x-auto">
                        <table className="w-full text-left">
                          <thead><tr>{Object.keys(t.rows[0]).map(k => <th key={k} className="pr-2 font-medium">{COLS[k] ?? k}</th>)}</tr></thead>
                          <tbody>{t.rows.map((r, j) => <tr key={j}>{Object.values(r).map((v: any, k) => <td key={k} className="pr-2">{String(v ?? "")}</td>)}</tr>)}</tbody>
                        </table>
                      </div>
                    </details>
                  )}
                  <p className="text-[10px] text-muted-foreground">{t.engine?.startsWith("laptop") ? "Jawab: apna Qwen (laptop)" : "Jawab: Google (laptop band hai)"}</p>
                </div>
              )}
            </div>
          ))}
        </div>

        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); send(text); }}>
          <Input value={text} onChange={e => setText(e.target.value)} placeholder="Apna sawal likhein…" disabled={!oneSite || busy} maxLength={400} />
          <Button type="submit" size="icon" disabled={!oneSite || busy || !text.trim()} aria-label="Bhejein">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </Button>
        </form>
      </SheetContent>
    </Sheet>
  );
}
