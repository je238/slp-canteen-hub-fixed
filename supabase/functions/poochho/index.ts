// "SLP AI Bot" (code name poochho): a manager's question in Hinglish -> an
// answer from the app's own data.
//
// Who answers: Qwen on our own laptop (Ollama, reached through a Cloudflare
// tunnel the laptop registers here every few minutes). When the laptop is off
// or slow, the free Google key answers instead. The paid key is not used, so
// the bot costs nothing; if the free key's daily limit runs out too, the
// manager is asked to try again later.
//
// Two kinds of answer:
// 1. The everyday questions (wastage, rates, payments) go to fixed reports.
//    The model only picks the report; the list of numbers is built here from
//    the rows, so it is always exact, and the model adds one sentence.
// 2. Anything else: the model writes one read-only SELECT, which runs with the
//    manager's own login (row-level security shows only what the app already
//    shows them) inside a read-only transaction. That answer is marked as
//    "andaza" and its rows are shown under it.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-poochho-secret",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

type Args = { tool?: string; days?: number | null; month?: string | null; date?: string | null; item?: string | null; dish?: string | null };
type Range = { from: string; to: string; label: string };

const TOOLS = {
  wastage: {
    say: "food wastage in kg: which dish wastes most, or how much ONE named dish wasted (set dish), for a month or a number of days",
    rpc: "poochho_wastage",
    args: (a: Args, cid: string, r: Range) => ({ p_canteen_id: cid, p_from: r.from, p_to: r.to, p_dish: a.dish ?? null }),
  },
  rate_changes: {
    say: "which items (no single item named) got costlier or cheaper: latest bill rate vs the earlier rate (kis kis item ka rate badha / kya mehnga hua)",
    rpc: "poochho_rate_changes",
    args: (a: Args, cid: string) => ({ p_canteen_id: cid, p_days: a.days ?? 60 }),
  },
  vendor_rates: {
    say: "anything about the rate of ONE named purchased item: its current and previous rate, how much it rose, which vendor gives it at what price",
    rpc: "poochho_item_rates",
    args: (a: Args, cid: string) => ({ p_canteen_id: cid, p_item: a.item ?? null, p_days: a.days ?? 60 }),
  },
  menu_profit: {
    say: "which menu / meal made the most or least profit (income from plates minus food cost)",
    rpc: "poochho_menu_profit",
    args: (_a: Args, cid: string, r: Range) => ({ p_canteen_id: cid, p_from: r.from, p_to: r.to }),
  },
  store_short: {
    say: "what the store keeper did not give or cut from a requisition, on which day, and why",
    rpc: "poochho_store_short",
    args: (_a: Args, cid: string, r: Range) => ({ p_canteen_id: cid, p_from: r.from, p_to: r.to }),
  },
  punch_diff: {
    say: "gap between our actual headcount and the company's final (punch) count",
    rpc: "poochho_punch_diff",
    args: (_a: Args, cid: string, r: Range) => ({ p_canteen_id: cid, p_from: r.from, p_to: r.to }),
  },
  menu_cost: {
    say: "food costing of each menu / meal: which had the highest or lowest cost per plate, which menu is good cost-wise",
    rpc: "poochho_menu_cost",
    args: (_a: Args, cid: string, r: Range) => ({ p_canteen_id: cid, p_from: r.from, p_to: r.to }),
  },
  consumption: {
    say: "average weekly consumption (khapat) of items issued from the store",
    rpc: "poochho_consumption",
    args: (a: Args, cid: string, r: Range) => ({ p_canteen_id: cid, p_from: r.from, p_to: r.to, p_item: a.item ?? null }),
  },
  item_price: {
    say: "average purchase price of an item over a period",
    rpc: "poochho_item_price",
    args: (a: Args, cid: string, r: Range) => ({ p_canteen_id: cid, p_item: a.item ?? null, p_from: r.from, p_to: r.to }),
  },
  approval_time: {
    say: "how long approvals take: requisition approval, store issue, purchase approval",
    rpc: "poochho_approval_time",
    args: (_a: Args, cid: string, r: Range) => ({ p_canteen_id: cid, p_from: r.from, p_to: r.to }),
  },
  pending_approvals: {
    say: "what is waiting for approval or issue right now, since when, and when the manager last approved",
    rpc: "poochho_pending_approvals",
    args: (_a: Args, cid: string) => ({ p_canteen_id: cid }),
  },
  stock_timing: {
    say: "at what time of day stock gets updated (purchase in, issue out), and how to improve it",
    rpc: "poochho_stock_timing",
    args: (_a: Args, cid: string, r: Range) => ({ p_canteen_id: cid, p_from: r.from, p_to: r.to }),
  },
  issue_check: {
    say: "did the store keeper issue items right: issue per 100 people this month vs last month, big jumps to check",
    rpc: "poochho_issue_check",
    args: (_a: Args, cid: string, r: Range) => ({ p_canteen_id: cid, p_from: r.from, p_to: r.to }),
  },
  purchases: {
    say: "what was bought (kharid / purchase / saman aaya) on a day or in a month: per vendor, amount and the items",
    rpc: "poochho_purchases",
    args: (_a: Args, cid: string, r: Range) => ({ p_canteen_id: cid, p_from: r.from, p_to: r.to }),
  },
  bills_pending: {
    say: "vendor invoices / bills not yet received",
    rpc: "poochho_bills_pending",
    args: (_a: Args, cid: string) => ({ p_canteen_id: cid }),
  },
  payment_due: {
    say: "money still owed to vendors (unpaid bills)",
    rpc: "poochho_payment_due",
    args: (_a: Args, cid: string) => ({ p_canteen_id: cid }),
  },
} as const;
type ToolName = keyof typeof TOOLS | "query";

// The model often passes the Hindi name on; bills here are written in English.
const HINDI_ITEM: Record<string, string> = {
  pyaz: "Onion", pyaj: "Onion", piyaz: "Onion", piyaj: "Onion", kanda: "Onion",
  tamatar: "Tomato", tamater: "Tomato", aloo: "Potato", alu: "Potato", batata: "Potato",
  tel: "Oil", doodh: "Milk", dudh: "Milk", dahi: "Curd", chawal: "Rice", chaval: "Rice",
  atta: "Atta", cheeni: "Sugar", chini: "Sugar", shakkar: "Sugar", namak: "Salt",
  adrak: "Ginger", lahsun: "Garlic", lehsun: "Garlic", mirchi: "Chilli", hari_mirch: "Chilli",
  dhaniya: "Coriander", gobhi: "Cauliflower", gobi: "Cauliflower", patta_gobhi: "Cabbage",
  bhindi: "Bhindi", baingan: "Brinjal", matar: "Peas", nimbu: "Lemon", kheera: "Cucumber",
  gajar: "Carrot", palak: "Palak", methi: "Methi", lauki: "Lauki", kaddu: "Pumpkin",
  anda: "Egg", ande: "Egg", besan: "Besan", maida: "Maida", sooji: "Suji", suji: "Suji",
};

const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10); // India date

const ROUTER = `Pick the ONE report that answers an Indian canteen manager's question (Hinglish, Hindi or English, often misspelt).
Reports:
- wastage: food wasted (wastage, fenka, bacha khana), overall or for one dish
- rate_changes: which items got costlier/cheaper, with NO single item named
- vendor_rates: the rate/price of ONE named purchased item, its old and new rate, which vendor
- payment_due: money owed to vendors, unpaid bills, udhaar
- menu_profit: profit / munafa / margin / ghata (loss) of a menu or meal, which menu earned most or least
- store_short: what the store / store keeper did NOT give, gave less, cut or cancelled from a requisition, and on which day
- punch_diff: difference (antar) between our actual headcount and the company's final / punch count (Eicher final, client count)
- bills_pending: vendor invoice / bill not received yet (bill nahi aaya, invoice pending)
- purchases: everything bought / which saman came / total purchase, on a day or in a month (no single item named; one named item is vendor_rates)
- menu_cost: costing / lagat of a menu: highest or lowest costing menu, cost per plate, which menu is good cost-wise
- consumption: average weekly / daily consumption (khapat, kitna lagta hai) of items from the store; item = one item if named
- item_price: only when AVERAGE / ausat price of an item is asked; any other rate question about one item is vendor_rates
- approval_time: how long approval USUALLY takes, the average time (a general speed question)
- pending_approvals: what is still waiting RIGHT NOW: which requisition / order is not approved or not issued yet, since when, when the manager last approved (kab se approve nahi kiya, kitne pending hain)
- stock_timing: what time of day stock is updated / entered, and how to improve (optimize) it
- issue_check: did the store keeper issue items correctly / any mistake, comparing with the previous month (zyada saman nikala, galti)
- query: any other question about this canteen's data in the app: stock, store, requisitions, issue, purchases total, headcount, plates, meals, staff, attendance, late, budget, menu
- none: greetings, "what can you do / kya kya aata hai / kya poochh sakta hoon", recipes, general knowledge

Reply with JSON only: {"tool": "...", "dish": "...", "item": "...", "days": ...}
dish = the dish named for wastage, else null. item = the item named for vendor_rates, item_price or consumption, in English as on a bill, else null. days = number of days if said ("aaj" 1, "7 din" 7), else null.

Examples:
"rajma mein kitna wastage hua" -> {"tool":"wastage","dish":"rajma","item":null,"days":null}
"sabse zyada khana kis dish ka fenka" -> {"tool":"wastage","dish":null,"item":null,"days":null}
"kitna nikla wastage chole ka" -> {"tool":"wastage","dish":"chole","item":null,"days":null}
"is hafte sabse jyada wastage kis dish mein" -> {"tool":"wastage","dish":null,"item":null,"days":7}
"kya kya mehnga hua" -> {"tool":"rate_changes","dish":null,"item":null,"days":null}
"kis kis item ke rate bade" -> {"tool":"rate_changes","dish":null,"item":null,"days":null}
"paneer ka purana aur naya rate" -> {"tool":"vendor_rates","dish":null,"item":"Paneer","days":null}
"lahsun kis vendor se sasta" -> {"tool":"vendor_rates","dish":null,"item":"Garlic","days":null}
"tamatar kis vendor se kitne ka aaya" -> {"tool":"vendor_rates","dish":null,"item":"Tomato","days":null}
"sabse profitable menu konsa hai" -> {"tool":"menu_profit","dish":null,"item":null,"days":null}
"kis meal mein ghata hua" -> {"tool":"menu_profit","dish":null,"item":null,"days":null}
"store wale ne kya kam diya" -> {"tool":"store_short","dish":null,"item":null,"days":null}
"actual aur company final count mein kitna fark" -> {"tool":"punch_diff","dish":null,"item":null,"days":null}
"company ne kitne plate kam maane" -> {"tool":"punch_diff","dish":null,"item":null,"days":null}
"kis vendor ka bill abhi tak nahi aaya" -> {"tool":"bills_pending","dish":null,"item":null,"days":null}
"2 dec ki sari purchase batao" -> {"tool":"purchases","dish":null,"item":null,"days":null}
"kal kya kya saman aaya" -> {"tool":"purchases","dish":null,"item":null,"days":null}
"is mahine kitne ka saman kharida" -> {"tool":"purchases","dish":null,"item":null,"days":null}
"total purchase kitni hui" -> {"tool":"purchases","dish":null,"item":null,"days":null}
"share menu jisme sabse jyada costing aayi" -> {"tool":"menu_cost","dish":null,"item":null,"days":null}
"sabse kam lagat wala menu" -> {"tool":"menu_cost","dish":null,"item":null,"days":null}
"costing wise accha menu kaunsa hai" -> {"tool":"menu_cost","dish":null,"item":null,"days":null}
"average weekly consumption kya aa raha hai" -> {"tool":"consumption","dish":null,"item":null,"days":null}
"hafte mein kitna tel lagta hai" -> {"tool":"consumption","dish":null,"item":"Oil","days":null}
"toor daal ki is month average purchase price" -> {"tool":"item_price","dish":null,"item":"Toor","days":null}
"paneer ka ausat rate kya pada" -> {"tool":"item_price","dish":null,"item":"Paneer","days":null}
"approval karne ka average time kya hai" -> {"tool":"approval_time","dish":null,"item":null,"days":null}
"requisition approve hone mein kitna time lagta hai" -> {"tool":"approval_time","dish":null,"item":null,"days":null}
"manager ne kab se order approve nahi kiya" -> {"tool":"pending_approvals","dish":null,"item":null,"days":null}
"kitni requisition pending hai" -> {"tool":"pending_approvals","dish":null,"item":null,"days":null}
"kaun sa order abhi tak issue nahi hua" -> {"tool":"pending_approvals","dish":null,"item":null,"days":null}
"daily kis time par stock update hota hai" -> {"tool":"stock_timing","dish":null,"item":null,"days":null}
"stock entry ka time kaise sudhaare" -> {"tool":"stock_timing","dish":null,"item":null,"days":null}
"kaunse menu avoid karna chahiye" -> {"tool":"menu_cost","dish":null,"item":null,"days":null}
"costing wise good menu suggest karo" -> {"tool":"menu_cost","dish":null,"item":null,"days":null}
"previous month ka data dekh kar batao store keeper ne sahi items nikale ya mistake hai" -> {"tool":"issue_check","dish":null,"item":null,"days":null}
"kis item ka issue zyada ho raha hai pichhle mahine se" -> {"tool":"issue_check","dish":null,"item":null,"days":null}
"kal kitne requisition issue hue" -> {"tool":"query","dish":null,"item":null,"days":null}
"kisko paisa dena baaki hai" -> {"tool":"payment_due","dish":null,"item":null,"days":null}
"store mein besan kitna hai" -> {"tool":"query","dish":null,"item":null,"days":null}
"parso dinner mein kitne log aaye" -> {"tool":"query","dish":null,"item":null,"days":null}
"good morning" -> {"tool":"none","dish":null,"item":null,"days":null}
"tum kya kya bata sakte ho" -> {"tool":"none","dish":null,"item":null,"days":null}

EARLIER questions are only context. Use them ONLY when NOW is an incomplete follow-up that just adds a time, dish or item ("aur december mein?", "aur aloo ka?", "october month me"): then keep the earlier report and its dish/item.
If NOW is a full question on its own, pick the report for NOW alone and ignore EARLIER.
EARLIER: sabse profitable menu konsa
NOW: kin dino mein company final count actual se kam tha -> {"tool":"punch_diff","dish":null,"item":null,"days":null}
EARLIER: sabse profitable menu konsa | kis vendor ka bill nahi aaya
NOW: tum kya kya kar sakte ho -> {"tool":"none","dish":null,"item":null,"days":null}
EARLIER: toor dal ka wastage
NOW: aur november me -> {"tool":"wastage","dish":"toor dal","item":null,"days":null}
EARLIER: 2 dec ki purchase batao
NOW: kya kharida -> {"tool":"purchases","dish":null,"item":null,"days":null}`;

const WRITER = `You are "SLP AI Bot", the helper inside SLP Canteen Hub. The manager already sees the LIST.
Reply with ONE plain Hinglish sentence (Roman script) telling the manager what to notice. It is a sentence, not a list line: never start with a number.
Examples: "Sabse zyada wastage Toor Dal mein hua, 168.5 kg." / "Onion Maa Annapurna se ₹18 se badh kar ₹32 ho gaya." / "October mein Toor Dal ka wastage sabse zyada tha, 401 kg."
Copy numbers exactly from the LIST; never add new numbers.`;

const SCHEMA = `PostgreSQL tables (schema public). Money is ₹, wastage is kg.
- canteens(id, name)
- menu_plans(id, canteen_id, menu_date date, meal_period: breakfast|lunch|dinner|evening_snacks|night_snacks, expected_headcount int, actual_headcount int, company_punch_count int)
- menu_plan_items(id, menu_plan_id -> menu_plans.id, dish_name, planned_qty, produced_qty, unit, wastage_qty)
- menu_unit_wastage(menu_plan_item_id -> menu_plan_items.id, canteen_id, unit_no, quantity) -- newer per-unit wastage; a dish's wastage = sum of these rows when it has any, else menu_plan_items.wastage_qty
- suppliers(id, name) -- vendors
- purchases(id, canteen_id, supplier_id -> suppliers.id, created_at timestamptz (bill date), status ('confirmed' = real bill), total_amount, payment_status ('unpaid'|'paid'), bill_status ('pending'|'received'), is_opening bool (opening stock entry, not a purchase))
- purchase_items(purchase_id -> purchases.id, item_name, quantity, unit, rate, total, ingredient_id -> ingredients.id)
- ingredients(id, canteen_id, name, category, unit, current_stock, minimum_stock, reorder_level, cost_per_unit, archived_at (null = in use))
- stock_ledger(ingredient_id -> ingredients.id, canteen_id, change_qty (+ in, - out), balance_after, reference_type ('purchase'|'issue'|'return'|'audit'|'manual'|...), value, service_date date, created_at)
- requisitions(id, canteen_id, req_no, req_date date, meal_period, status ('pending'|'approved'|'issued'|'rejected'|'cancelled'), is_extra bool, expected_headcount)
- requisition_items(requisition_id -> requisitions.id, ingredient_id -> ingredients.id, requested_qty, approved_qty, issued_qty, unit, rate, issued_value)
- kitchen_returns(canteen_id, ingredient_id -> ingredients.id, qty, unit, reason, created_at)
- staff(id, canteen_id, name, role, active bool)
- attendance(staff_id -> staff.id, canteen_id, date, status, check_in timestamptz, check_out timestamptz, late_min int, early_leave_min int)
- site_budgets(canteen_id, budget_month date, food_budget, purchase_budget)`;

const SQL_WRITER = (cid: string, day: string, period = "") => {
  const yday = new Date(Date.parse(day) - 86400_000).toISOString().slice(0, 10);
  const dow = (new Date(Date.parse(day)).getUTCDay() + 6) % 7; // 0 = Monday
  const week = new Date(Date.parse(day) - dow * 86400_000).toISOString().slice(0, 10);
  return `Write ONE PostgreSQL SELECT that answers the manager's question from these tables.
Today is ${day}. "kal" (yesterday) is ${yday}. "aaj" is ${day}. "is hafte" (this week) is ${week} to ${day}.${period ? `
This question is about ${period}: use exactly these dates.` : ""}
${SCHEMA}
Rules:
- Only this canteen: every table with canteen_id gets canteen_id = '${cid}'.
- Stock in the store NOW is ingredients.current_stock (not stock_ledger).
- Money spent on purchases is purchases.total_amount, only status = 'confirmed' and is_opening is not true; the bill date is (purchases.created_at AT TIME ZONE 'Asia/Kolkata')::date.
- People who ate = menu_plans.actual_headcount (expected_headcount if that is null), per menu_date and meal_period.
- "kitne requisition" = count of requisitions rows; quantities are in requisition_items.
- Item names (atta, oil, paneer...) are ingredients.name: join requisition_items / stock_ledger / kitchen_returns to ingredients on ingredient_id. Issued amount is requisition_items.issued_qty.
- Names: ILIKE '%word%'. Use only the columns listed. Readable column names, round to 2 decimals, at most 20 rows.
- Plain SELECT/WITH only: no semicolon, no INSERT/UPDATE/DELETE.
Examples:
Q: store mein chawal kitna hai
{"sql": "SELECT name, current_stock, unit FROM ingredients WHERE canteen_id = '${cid}' AND name ILIKE '%rice%' AND archived_at IS NULL"}
Q: kal kitne requisition issue hue
{"sql": "SELECT count(*) AS requisitions FROM requisitions WHERE canteen_id = '${cid}' AND req_date = '${yday}' AND status = 'issued'"}
Q: october mein kis vendor se kitne ka saman aaya
{"sql": "SELECT s.name AS vendor, round(sum(p.total_amount), 2) AS amount FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.canteen_id = '${cid}' AND p.status = 'confirmed' AND p.is_opening IS NOT TRUE AND (p.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN '2026-10-01' AND '2026-10-31' GROUP BY s.name ORDER BY amount DESC LIMIT 20"}
Q: aaj breakfast mein kitne log aaye
{"sql": "SELECT meal_period, coalesce(actual_headcount, expected_headcount) AS people FROM menu_plans WHERE canteen_id = '${cid}' AND menu_date = '${day}' AND meal_period = 'breakfast'"}
Reply with JSON only: {"sql": "<the query>"}`;
};

const QUERY_WRITER = `You are "SLP AI Bot". Answer the manager's QUESTION (the NOW part; EARLIER is only context) in 1-4 short lines of simple Hinglish (Roman script), using ONLY the DATA rows (they came from the app's database).
Say plainly what the DATA shows, using its column names (e.g. "issued_value" = issue hue saman ki keemat). Never call it profit, loss or anything the columns do not say.
Name every row you mention (vendor, item, dish, date) and write money with ₹; never list bare numbers.
Copy numbers exactly. If DATA is empty, say the app has no entries for this. If DATA does not answer the QUESTION, say so.`;

// Functions and keywords a generated query may call with "(".
const OK_CALLS = new Set(("sum count avg min max round coalesce nullif greatest least date_trunc to_char extract date_part lower upper " +
  "initcap btrim trim length replace concat abs ceil floor string_agg array_agg jsonb_agg bool_or bool_and now current_date age " +
  "make_interval in exists over filter any all cast case when then else partition row_number rank dense_rank lag lead " +
  "first_value last_value interval numeric int integer date text substring split_part position left right not and or as on from " +
  "select where values distinct by is like ilike between join union lateral with generate_series to_date mod").split(" "));
const BLOCKED_TABLES = /\b(api_keys|user_roles|action_logs|user_sites|notifications|poochho_engine|poochho_log)\b/i;

function checkSql(sql: string): string | null {
  const s = sql.trim().replace(/;\s*$/, "");
  if (!/^(select|with)\s/i.test(s)) return "Only a SELECT";
  if (s.includes(";")) return "One statement only";
  if (BLOCKED_TABLES.test(s)) return "That table is not for the bot";
  for (const m of s.matchAll(/([a-z_][a-z0-9_.]*)\s*\(/gi)) {
    const name = m[1].toLowerCase();
    if (!OK_CALLS.has(name)) return `Function ${name}() is not allowed`;
  }
  return null;
}

type Engine = { name: string; chat: (system: string, user: string, asJson: boolean) => Promise<string> };

function withTimeout(ms: number) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, done: () => clearTimeout(t) };
}

function ollama(url: string, model: string, token: string): Engine {
  return {
    name: `laptop:${model}`,
    async chat(system, user, asJson) {
      const t = withTimeout(45_000);
      try {
        const r = await fetch(`${url.replace(/\/$/, "")}/api/chat`, {
          method: "POST",
          signal: t.signal,
          headers: { "Content-Type": "application/json", "x-poochho-secret": token },
          body: JSON.stringify({
            model, stream: false, think: false,
            ...(asJson ? { format: "json" } : {}),
            options: { temperature: 0, num_ctx: 8192 },
            messages: [{ role: "system", content: system }, { role: "user", content: user }],
          }),
        });
        if (!r.ok) throw new Error(`laptop ${r.status}`);
        const j = await r.json();
        return String(j?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      } finally { t.done(); }
    },
  };
}

let geminiModel: string | null = null;
async function pickGemini(key: string) {
  if (geminiModel) return geminiModel;
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": key } });
    const names: string[] = ((await r.json())?.models ?? []).map((m: any) => String(m.name).replace(/^models\//, ""))
      .filter((n: string) => /^gemini-\d+(\.\d+)?-flash-lite$/.test(n));
    names.sort((a, b) => parseFloat(b.slice(7)) - parseFloat(a.slice(7)));
    geminiModel = names[0] ?? "gemini-2.5-flash-lite";
  } catch { geminiModel = "gemini-2.5-flash-lite"; }
  return geminiModel;
}

function gemini(key: string, label: string): Engine {
  return {
    name: label,
    async chat(system, user, asJson) {
      const model = await pickGemini(key);
      const t = withTimeout(30_000);
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST", signal: t.signal,
          headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: "user", parts: [{ text: user }] }],
            generationConfig: { temperature: 0, ...(asJson ? { responseMimeType: "application/json" } : {}) },
          }),
        });
        if (!r.ok) throw new Error(`${label} ${r.status}`);
        const j = await r.json();
        return String(j?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "").trim();
      } finally { t.done(); }
    },
  };
}

async function sha256(text: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

/** Ask each engine in turn until one answers. */
async function ask(engines: Engine[], system: string, user: string, asJson: boolean) {
  let last = "no engine";
  for (const e of engines) {
    try {
      const text = await e.chat(system, user, asJson);
      if (text) return { text, engine: e.name };
    } catch (err) { last = String((err as Error)?.message ?? err); console.warn("poochho engine failed:", e.name, last); }
  }
  throw new Error(last);
}

const parseJson = (text: string) => { try { return JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? "{}"); } catch { return {}; } };

const MONTH_WORDS: [RegExp, number][] = [
  // "mai" is left out on purpose: in Hinglish it means "in" ("october mai").
  [/\bjan(uary|vari)?\b/i, 1], [/\bfeb(ruary|ruari)?\b/i, 2], [/\bmarch\b/i, 3], [/\bapr(il)?\b/i, 4],
  [/\bmay\b/i, 5], [/\bjune?\b/i, 6], [/\bjul(y|ai)?\b/i, 7], [/\baug(ust)?\b/i, 8],
  [/\bsep(t|tember)?\b/i, 9], [/\boct(ober)?\b|\baktubar\b/i, 10], [/\bnov(ember)?\b/i, 11], [/\bdec(ember)?\b|\bdisambar\b/i, 12],
];
/** A month named in the question, as YYYY-MM: the latest one not after today. */
function monthIn(q: string, day: string): string | null {
  const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7));
  const fmt = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, "0")}`;
  if (/(is|iss|this)\s*(mahine|month)/i.test(q)) return fmt(y, m);
  if (/(pichh?le|pichh?la|last|previous)\s*(mahine|mahina|month)/i.test(q)) return m === 1 ? fmt(y - 1, 12) : fmt(y, m - 1);
  for (const [re, mm] of MONTH_WORDS) if (re.test(q)) return mm <= m ? fmt(y, mm) : fmt(y - 1, mm);
  return null;
}

const MONTH_STEM = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
const STEM_NO: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** One day named in the question ("2 dec", "2/12", "aaj", "kal", "parso"), as YYYY-MM-DD, never after today. */
function dayIn(q: string, day: string): string | null {
  const t = Date.parse(day);
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const pick = (dd: number, mm: number) => {
    if (dd < 1 || dd > 31 || mm < 1 || mm > 12) return null;
    let y = Number(day.slice(0, 4));
    let d = `${y}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
    if (d > day) { y -= 1; d = `${y}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`; }
    return Number.isNaN(Date.parse(d)) ? null : d;
  };
  let m = q.match(new RegExp(`\\b(\\d{1,2})\\s*(?:st|nd|rd|th)?\\s*${MONTH_STEM}\\b`, "i"));
  if (m) return pick(Number(m[1]), STEM_NO[m[2].toLowerCase()]);
  m = q.match(new RegExp(`\\b${MONTH_STEM}\\s+(\\d{1,2})\\b`, "i"));
  if (m) return pick(Number(m[2]), STEM_NO[m[1].toLowerCase()]);
  m = q.match(/\b(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.]\d{2,4})?\b/);
  if (m) return pick(Number(m[1]), Number(m[2]));
  if (/\b(aaj|aj|today)\b/i.test(q)) return day;
  if (/\b(kal|yesterday)\b/i.test(q)) return iso(t - 86400_000);
  if (/\b(parso|parson)\b/i.test(q)) return iso(t - 2 * 86400_000);
  return null;
}

/** The period a question is about: one day, a named month, the last N days, or a default. */
function rangeFor(a: Args, defDays: number): Range {
  const day = today();
  if (a.date && /^\d{4}-\d{2}-\d{2}$/.test(a.date)) {
    const label = new Date(Date.parse(a.date)).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    return { from: a.date, to: a.date, label };
  }
  const m = String(a.month ?? "").match(/^(\d{4})-(\d{2})$/);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]);
    const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    const label = new Date(Date.UTC(y, mo - 1, 1)).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
    return { from: `${m[1]}-${m[2]}-01`, to: last < day ? last : day, label };
  }
  const days = a.days ?? defDays;
  const from = new Date(Date.parse(day) - days * 86400_000).toISOString().slice(0, 10);
  return { from, to: day, label: days === 1 ? "aaj" : `pichhle ${days} din` };
}

const rs = (v: unknown) => `₹${Number(v).toLocaleString("en-IN")}`;

/** The answer's list, built from the rows so its numbers are exact. */
function plain(tool: keyof typeof TOOLS, rows: any[], range: Range): string {
  if (!rows.length && tool === "pending_approvals") return "Abhi koi requisition approve ya issue ke liye ruki nahi hai. Sab clear hai.";
  if (!rows.length) return `${range.label} mein is cheez ki abhi app mein koi entry nahi hai. Pichhla mahina ya koi aur din poochh kar dekhein.`;
  if (tool === "wastage") {
    if (rows[0].period) {
      const dishes = new Set(rows.map(r => r.dish_name));
      const total = Math.round(rows.reduce((s, r) => s + Number(r.wasted_kg), 0) * 100) / 100;
      return `${[...dishes].join(" + ")} ka wastage (${range.label}):\n` +
        rows.map(r => `• ${r.period}${dishes.size > 1 ? ` — ${r.dish_name}` : ""}: ${Number(r.wasted_kg)} kg (${r.times_served} baar bana)`).join("\n") +
        (rows.length > 1 ? `\nKul: ${total} kg` : "");
    }
    return `Sabse zyada wastage (${range.label}):\n` +
      rows.slice(0, 5).map((r, i) => `${i + 1}. ${r.dish_name}: ${Number(r.wasted_kg)} kg (${r.times_served} baar bana)`).join("\n");
  }
  if (tool === "rate_changes")
    return "Rate mein badlav (purana average → latest bill):\n" + rows.slice(0, 8).map((r, i) =>
      `${i + 1}. ${r.item_name} (${r.vendor}): ${rs(r.old_avg_rate)} → ${rs(r.latest_rate)}${r.unit ? `/${r.unit}` : ""} (${Number(r.change_pct) > 0 ? "+" : ""}${r.change_pct}%)`).join("\n");
  if (tool === "menu_profit") {
    const line = (r: any, i: number) => `${i + 1}. ${r.menu_date} ${String(r.meal_period).replace("_", " ")} (${r.dishes ?? "-"}): ` +
      `kamai ${rs(r.income)}, kharch ${rs(r.food_cost)}, munafa ${rs(r.profit)} (${r.margin_pct}%)`;
    const inc = rows.reduce((s, r) => s + Number(r.income), 0), cost = rows.reduce((s, r) => s + Number(r.food_cost), 0);
    const worst = rows.slice(-3).reverse().filter((r: any) => Number(r.profit) < 0);
    return `Sabse zyada munafa wale menu (${range.label}, margin % ke hisaab se):\n` + rows.slice(0, 5).map(line).join("\n") +
      (worst.length ? `\n\nGhate wale:\n` + worst.map(line).join("\n") : "") +
      `\n\nKul ${rows.length} meal: kamai ${rs(inc)}, khana kharch ${rs(cost)}, munafa ${rs(inc - cost)} (${inc ? Math.round((inc - cost) * 1000 / inc) / 10 : 0}%)` +
      `\n(Kamai = log × plate rate. Kharch = us menu ki requisition se issue hua saman. Labour shamil nahi.)`;
  }
  if (tool === "store_short") {
    const meal = (m: string) => String(m ?? "").replace("_", " ");
    return `Store ne jo saman kam diya / nahi diya (${range.label}), kul ${rows.length} entry:\n` +
      rows.slice(0, 10).map((r, i) => `${i + 1}. ${r.req_date} ${meal(r.meal_period)} (Req #${r.req_no}): ${r.item_name} maanga ${Number(r.asked)}, diya ${Number(r.given)} ${r.unit ?? ""}` +
        ` (${Number(r.not_given)} nahi diya)${r.reason ? ` — wajah: "${r.reason}"` : " — wajah nahi likhi"}`).join("\n") +
      (rows.length > 10 ? `\n…aur ${rows.length - 10} entry neeche data mein.` : "");
  }
  if (tool === "punch_diff") {
    const sum = (k: string) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
    const d = sum("diff"), v = sum("diff_value");
    const less = rows.filter(r => Number(r.diff) < 0), more = rows.filter(r => Number(r.diff) > 0);
    return `Actual vs company final count (${range.label}), ${rows.length} meal jinme dono count bhare hain:\n` +
      `Actual ${sum("actual").toLocaleString("en-IN")}, company final ${sum("company_final").toLocaleString("en-IN")}, ` +
      `antar ${d > 0 ? "+" : ""}${d.toLocaleString("en-IN")} log (plate rate se ${v < 0 ? "-" : ""}${rs(Math.abs(v))})\n` +
      `Final count actual se kam: ${less.length} meal, zyada: ${more.length} meal, barabar: ${rows.length - less.length - more.length}.\n\nSabse bada antar:\n` +
      rows.filter(r => Number(r.diff) !== 0).slice(0, 6).map((r, i) => `${i + 1}. ${r.menu_date} ${String(r.meal_period).replace("_", " ")}: actual ${r.actual}, final ${r.company_final} (${Number(r.diff) > 0 ? "+" : ""}${r.diff}, ${rs(r.diff_value)})`).join("\n");
  }
  if (tool === "menu_cost") {
    // Sorted by cost as % of the plate rate, so breakfast and dinner compare fairly.
    const pct = (r: any) => r.cost_pct == null ? Infinity : Number(r.cost_pct);
    const odd = (r: any) => r.plate_rate != null && Number(r.cost_per_plate) > 3 * Number(r.plate_rate);
    const ok = rows.filter(r => !odd(r)).sort((a, b) => pct(b) - pct(a));
    const bad = rows.filter(odd);
    const line = (r: any, i: number) => {
      const head = `${i + 1}. ${r.menu_date} ${String(r.meal_period).replace("_", " ")} (${r.dishes ?? "-"}), ${r.people} log: ` +
        `banane mein ${rs(r.food_cost)} (${rs(r.cost_per_plate)}/plate)`;
      if (r.plate_rate == null) return head;
      const inc = Math.round(Number(r.people) * Number(r.plate_rate)), p = inc - Number(r.food_cost);
      return `${head}, kamai ${rs(inc)} (${rs(r.plate_rate)}/plate), ${p >= 0 ? `munafa ${rs(p)}` : `ghata ${rs(-p)}`}`;
    };
    const byMeal = new Map<string, number[]>();
    for (const r of ok) byMeal.set(r.meal_period, [...(byMeal.get(r.meal_period) ?? []), Number(r.cost_per_plate)]);
    return `Sabse zyada costing wale menu (${range.label}, plate rate ke % se):\n` + ok.slice(0, 5).map(line).join("\n") +
      `\n\nSabse kam costing (costing wise sabse acche):\n` + ok.slice(Math.max(5, ok.length - 5)).reverse().map(line).join("\n") +
      `\n\nMeal-wise average costing/plate: ` + [...byMeal].map(([m, v]) => `${m.replace("_", " ")} ${rs(Math.round(v.reduce((s, x) => s + x, 0) * 100 / v.length) / 100)}`).join(", ") +
      (bad.length ? `\n\n⚠ In ${bad.length} meal ki costing plate rate se 3 guna se zyada hai, entry check karein: ` +
        bad.slice(0, 3).map(r => `${r.menu_date} ${String(r.meal_period).replace("_", " ")} ${rs(r.cost_per_plate)}/plate (kul ${rs(r.food_cost)})`).join("; ") : "") +
      `\n(Banane mein = us meal ki requisition se issue hua saman. Kamai = log × plate rate. Labour, gas shamil nahi.)`;
  }
  if (tool === "consumption") {
    const weeks = rows[0]?.weeks;
    const total = rows.reduce((s, r) => s + Number(r.value_per_week ?? 0), 0);
    return `Average weekly consumption (store se issue, ${range.label}, ${weeks} hafte):\n` +
      rows.slice(0, 12).map((r, i) => `${i + 1}. ${r.item_name}: ${Number(r.per_week)} ${r.unit ?? ""}/hafta (${rs(r.value_per_week)}/hafta)`).join("\n") +
      (rows.length > 1 ? `\nIn ${rows.length} item ka kul: ~${rs(total)} har hafte` : "");
  }
  if (tool === "item_price") {
    const byItem = new Map<string, { q: number; v: number; u: string }>();
    for (const r of rows) {
      const k = `${r.item_name}|${r.unit ?? ""}`;
      const x = byItem.get(k) ?? { q: 0, v: 0, u: r.unit ?? "" };
      x.q += Number(r.quantity); x.v += Number(r.quantity) * Number(r.avg_rate);
      byItem.set(k, x);
    }
    return `Average kharid rate (${range.label}):\n` +
      [...byItem].slice(0, 5).map(([k, x]) => `• ${k.split("|")[0]}: ${rs(Math.round(x.v * 100 / x.q) / 100)}/${x.u} (kul ${Math.round(x.q * 100) / 100} ${x.u})`).join("\n") +
      `\n\nVendor-wise:\n` + rows.slice(0, 8).map((r, i) => `${i + 1}. ${r.item_name} — ${r.vendor}: avg ${rs(r.avg_rate)}/${r.unit ?? ""}` +
        (Number(r.min_rate) !== Number(r.max_rate) ? ` (${rs(r.min_rate)} se ${rs(r.max_rate)})` : "") + `, ${Number(r.quantity)} ${r.unit ?? ""}, ${r.bills} bill`).join("\n");
  }
  if (tool === "approval_time") {
    const t = (m: unknown) => { const n = Number(m); return n < 60 ? `${n} min` : `${Math.floor(n / 60)} ghante${n % 60 ? ` ${n % 60} min` : ""}`; };
    return `Approval mein lagne wala time (${range.label}):\n` +
      rows.map((r, i) => `${i + 1}. ${r.step}: aam taur par ${t(r.median_min)}, average ${t(r.avg_min)} (${r.entries} entry, sabse lamba ${t(r.slowest_min)})`).join("\n") +
      `\n(\"Aam taur par\" = beech wala samay (median); kuch bahut late entries average ko badha deti hain. Requisition aksar ek din pehle banti hai, isliye ye samay raat bhi gin leta hai.)`;
  }
  if (tool === "pending_approvals") {
    const hrs = (h: unknown) => { const n = Number(h); return n < 24 ? `${n} ghante` : `${Math.floor(n / 24)} din ${n % 24} ghante`; };
    const meal = (m: string) => String(m ?? "").replace("_", " ");
    const steps = [...new Set(rows.map(r => r.step))];
    const total = rows.reduce((s, r) => s + Number(r.value ?? 0), 0);
    return (rows[0].last_approved_at_ist ? `Manager ne aakhri requisition ${rows[0].last_approved_at_ist} ko approve ki thi.\n` : "") +
      `Abhi ${rows.length} requisition ruki hain (kul ~${rs(total)} ka saman):\n` +
      steps.map(s => {
        const g = rows.filter(r => r.step === s);
        return `\n${s} (${g.length}):\n` + g.slice(0, 8).map((r, i) => `${i + 1}. Req #${r.req_no}, ${r.req_date} ${meal(r.meal_period)}: ${r.items} item, ~${rs(r.value ?? 0)}, ` +
          `${r.created_at_ist} ko bani, ${hrs(r.hours_waiting)} se ruki`).join("\n") + (g.length > 8 ? `\n…aur ${g.length - 8} neeche data mein.` : "");
      }).join("\n") +
      `\n\n(Jin din ka khana ho chuka hai unki requisition ab bhi pending hai to approve ya cancel kar dein, warna stock aur costing ka hisaab adhoora rahega.)`;
  }
  if (tool === "stock_timing") {
    const total = rows.reduce((s, r) => s + Number(r.entries), 0);
    const hour = (r: any) => Number(String(r.hour_slot).slice(0, 2));
    const top = [...rows].sort((a, b) => b.entries - a.entries).slice(0, 4);
    const sumIf = (f: (r: any) => boolean, k: string) => rows.filter(f).reduce((s, r) => s + Number(r[k]), 0);
    const late = sumIf(r => hour(r) >= 21 || hour(r) < 6, "entries");
    const buyAfterNoon = sumIf(r => hour(r) >= 12, "purchase_in"), buy = sumIf(() => true, "purchase_in");
    const tips = [
      late ? `Raat 9 baje ke baad ${late} entry hui (${Math.round(late * 100 / total)}%). Din ka stock usi din shaam tak band karein, warna agle din ka hisaab galat dikhta hai.` : "",
      buy && buyAfterNoon * 2 > buy ? `Kharid ki ${Math.round(buyAfterNoon * 100 / buy)}% entry dopahar 12 ke baad hui. Saman aate hi (subah) bill chadhayein, taaki lunch ki requisition ke waqt stock sahi ho.` : "",
      `Ek fixed time rakhein: subah kharid entry, har meal se pehle issue, aur shaam ko ek baar stock check.`,
    ].filter(Boolean);
    return `Stock update ka samay (${range.label}, kul ${total} entry):\nSabse zyada entry:\n` +
      top.map((r, i) => `${i + 1}. ${r.hour_slot}: ${r.entries} entry (kharid ${r.purchase_in}, issue ${r.issue_out}, wapsi ${r.returns}, audit ${r.audit_manual})`).join("\n") +
      `\n\nSudhaar ke liye:\n` + tips.map(t => `• ${t}`).join("\n");
  }
  if (tool === "issue_check") {
    const n = (v: unknown) => Number(v);
    const up = rows.filter(r => n(r.change_pct) >= 25 && n(r.extra_value) > 0);
    return `Store issue: 100 logon par kitna nikla, ${range.label} vs usse pehle ka utna hi samay:\n` +
      (up.length ? `Zyada nikla (pehle check karein):\n` + up.slice(0, 8).map((r, i) => `${i + 1}. ${r.item_name}: ${n(r.now_per_100)} ${r.unit ?? ""} vs pehle ${n(r.before_per_100)} (+${r.change_pct}%), ` +
          `pehle ke hisaab se ~${rs(r.extra_value)} ka zyada`).join("\n")
        : "Koi item pehle se 25% se zyada nahi nikla.") +
      `\n\nYe galti ho sakti hai (galat quantity / unit) ya menu badalne se bhi ho sakta hai. Upar wale items ki requisition kholkar dekhein.` +
      `\n(Log = menu ka actual headcount; sirf wo item jo dono samay mein nikle.)`;
  }
  if (tool === "purchases") {
    const total = rows.reduce((s, r) => s + Number(r.amount ?? 0), 0);
    const nBills = rows.reduce((s, r) => s + Number(r.bills ?? 0), 0);
    return `Kharid (${range.label}, app mein entry ki date se): ${nBills} bill, kul ${rs(total)}\n` +
      rows.slice(0, 10).map((r, i) => `${i + 1}. ${r.is_transfer ? `${r.vendor} se transfer` : r.vendor}: ${rs(r.amount)} (${r.bills} ${r.is_transfer ? "transfer" : "bill"})` +
        (r.items ? `\n   ${r.items}${Number(r.item_count) > 12 ? ` …aur ${Number(r.item_count) - 12} item` : ""}` : "")).join("\n") +
      (rows.length > 10 ? `\n…aur ${rows.length - 10} vendor neeche data mein.` : "");
  }
  if (tool === "bills_pending") {
    const total = rows.reduce((s, r) => s + Number(r.amount ?? 0), 0);
    return `Jin kharid ka bill/invoice abhi nahi aaya (app mein 'pending'): ${rows.length} bill, kul ${rs(total)}\n` +
      rows.slice(0, 10).map((r, i) => `${i + 1}. ${r.vendor}: ${rs(r.amount)} (${r.bill_date}, ${r.days_waiting} din se)`).join("\n") +
      (rows.length > 10 ? `\n…aur ${rows.length - 10} bill neeche data mein.` : "");
  }
  if (tool === "payment_due")
    return "Baaki payment (app mein jo bill 'unpaid' hain):\n" + rows.slice(0, 8).map((r, i) => `${i + 1}. ${r.vendor}: ${rs(r.amount_due)} (${r.bills} bill, sabse purana ${r.oldest_bill})`).join("\n");
  return rows.slice(0, 8).map((r, i) => `${i + 1}. ${r.item_name} — ${r.vendor}: ` +
    (r.previous_rate != null
      ? `pehle ${rs(r.previous_rate)} (${r.previous_date} tak), ab ${rs(r.last_rate)}/${r.unit ?? ""} (${r.last_date})`
      : `${rs(r.last_rate)}/${r.unit ?? ""}, rate nahi badla (last bill ${r.last_date})`)).join("\n");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const url = Deno.env.get("SUPABASE_URL")!;
  const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const service = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }

  // The laptop telling us where its Qwen is reachable right now, and the
  // token it will accept this session. It proves itself with the laptop's
  // secret, of which only the SHA-256 is stored here.
  const fromLaptop = async () => {
    const { data: row } = await service.from("poochho_engine").select("secret_sha256").eq("id", 1).maybeSingle();
    const given = req.headers.get("x-poochho-secret") ?? "";
    return !!row?.secret_sha256 && !!given && (await sha256(given)) === row.secret_sha256;
  };

  // Self-test from the laptop: does the free Google key answer? (Never the
  // paid key, never the key itself in the reply.)
  if (body?.selftest) {
    if (!(await fromLaptop())) return json({ ok: false }, 401);
    const key = Deno.env.get("GEMINI_FREE_KEY")?.trim();
    if (!key) return json({ ok: true, free_key_set: false });
    const t0 = Date.now();
    try {
      const text = await gemini(key, "gemini-free").chat(ROUTER, String(body.selftest).slice(0, 200), true);
      return json({ ok: true, free_key_set: true, answered: true, model: geminiModel, ms: Date.now() - t0, reply: text.slice(0, 300) });
    } catch (e) {
      return json({ ok: true, free_key_set: true, answered: false, model: geminiModel, error: String((e as Error)?.message ?? e).slice(0, 200) });
    }
  }

  if (body?.register) {
    if (!(await fromLaptop())) return json({ ok: false }, 401);
    const { url: engineUrl, model, token } = body.register;
    if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(String(engineUrl))) return json({ ok: false, error: "bad url" }, 400);
    if (!/^[a-f0-9]{48,128}$/.test(String(token))) return json({ ok: false, error: "bad token" }, 400);
    await service.from("poochho_engine").update({
      url: engineUrl, token, model: String(model || "qwen3:4b-instruct-2507-q4_K_M"), seen_at: new Date().toISOString(),
    }).eq("id", 1);
    return json({ ok: true });
  }

  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const user = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${jwt}` } } });
  const { data: who } = await user.auth.getUser(jwt);
  if (!who?.user) return json({ ok: false, error: "Login karein" }, 401);

  const question = String(body?.question ?? "").trim().slice(0, 400);
  const canteenId = String(body?.canteen_id ?? "");
  const history: string[] = (Array.isArray(body?.history) ? body.history : []).map((h: unknown) => String(h).slice(0, 300)).slice(-2);
  if (!question || !/^[0-9a-f-]{36}$/i.test(canteenId)) return json({ ok: false, error: "Sawal aur site chahiye" }, 400);
  const started = Date.now();
  const day = today();

  // Engines in order: laptop (if it checked in within 10 min), then the free
  // Google key. The paid key (GEMINI_API_KEY, the invoice scanner's) is never
  // used here: the owner wants the bot to cost nothing.
  const engines: Engine[] = [];
  const { data: eng } = await service.from("poochho_engine").select("url, model, token, seen_at").eq("id", 1).maybeSingle();
  if (eng?.url && eng.token && eng.seen_at && Date.now() - new Date(eng.seen_at).getTime() < 10 * 60_000)
    engines.push(ollama(eng.url, eng.model, eng.token));
  const freeKey = Deno.env.get("GEMINI_FREE_KEY")?.trim();
  if (freeKey) engines.push(gemini(freeKey, "gemini-free"));

  const asked = history.length ? `EARLIER: ${history.join(" | ")}\nNOW: ${question}` : question;

  // 1. Which report?
  let choice: Args = {};
  let engine = "";
  try {
    const r = await ask(engines, ROUTER, asked, true);
    engine = r.engine;
    choice = parseJson(r.text);
  } catch (e) {
    return json({ ok: false, error: "Abhi AI jawab nahi de pa raha, thodi der baad poochhein.", detail: String(e) }, 503);
  }
  // The average-price report only when "average" is actually said.
  if (choice.tool === "item_price" && !/\b(avg|average|averge|avrage|ausat|aust|ausatan)\b/i.test(`${history.join(" ")} ${question}`)) choice.tool = "vendor_rates";
  // A report name the model made up ("stock", "requisitions") means: some other app question.
  const tool = (!choice.tool || choice.tool === "none" ? null : choice.tool in TOOLS ? choice.tool : "query") as ToolName | null;
  choice.days = choice.days != null && Number(choice.days) > 0 ? Math.min(365, Math.round(Number(choice.days))) : null;
  // The day or month is read from the words, not left to the model. A short
  // follow-up with no time of its own ("kya kharida") keeps the last question's.
  const timeOf = (q: string) => {
    const d = dayIn(q, day);
    return d ? { date: d, month: null } : { date: null, month: monthIn(q, day) };
  };
  let when = timeOf(question);
  if (!when.date && !when.month && history.length && question.split(/\s+/).length <= 4) when = timeOf(history[history.length - 1]);
  choice.date = when.date;
  choice.month = when.month;
  if (choice.date || choice.month) choice.days = null;
  // "Is month store keeper ne sahi nikala?" with no time said: this month.
  if (tool === "issue_check" && !choice.date && !choice.month && !choice.days) choice.month = day.slice(0, 7);

  // Small models sometimes put a placeholder in "item"/"dish"; only real names narrow a report.
  const clean = (v: unknown) => {
    const s = String(v ?? "").trim();
    return s.length >= 2 && !/^(none|null|item|items|vendor|dish|dishes|rate|sabji|sabzi|food|khana|sabse.*|kitna|kikla|nikla|zyada|jyada|wastage|kis|konsa|kaunsa)$/i.test(s) ? s : null;
  };
  const item = clean(choice.item);
  choice.item = (tool === "vendor_rates" || tool === "item_price" || tool === "consumption") && item ? (HINDI_ITEM[item.toLowerCase().replace(/\s+/g, "_")] ?? item) : null;
  choice.dish = tool === "wastage" ? clean(choice.dish) : null;

  let answer = "", rows: any[] = [], sql: string | null = null, guess = false;
  const finish = async () => {
    const ms = Date.now() - started;
    await service.from("poochho_log").insert({
      asked_by: who.user.id, canteen_id: canteenId, question, tool, tool_args: { ...choice, ...(sql ? { sql } : {}), ...(history.length ? { history } : {}) },
      answer, engine, ms,
    });
    return json({ ok: true, answer, tool, rows, engine, ms, guess, sql });
  };

  if (!tool) {
    answer = "Main app ke data se jawab deta hoon. Aise poochh sakte hain:\n" +
      "• Wastage: \"is mahine sabse zyada wastage kis dish mein?\", \"toor dal ka wastage october mein?\"\n" +
      "• Rate: \"kis kis item ka rate badha?\", \"onion ka purana aur naya rate, kaunsa vendor?\"\n" +
      "• Munafa: \"november mein sabse profitable menu?\", \"kis meal mein ghata hua?\"\n" +
      "• Costing: \"sabse zyada / kam costing wala menu?\", \"costing wise accha menu?\"\n" +
      "• Khapat aur bhav: \"average weekly consumption?\", \"toor dal ki is month average purchase price?\", \"total purchase kitni hui?\"\n" +
      "• Samay: \"approval ka average time?\", \"stock kis time update hota hai?\", \"manager ne kab se approve nahi kiya?\"\n" +
      "• Store check: \"pichhle mahine se milaake batao store keeper ne sahi nikala?\"\n" +
      "• Store: \"store keeper ne kya saman kam diya, kis din?\"\n" +
      "• Headcount: \"actual aur company final count mein kitna antar?\"\n" +
      "• Bill/payment: \"kis vendor ka bill nahi aaya?\", \"kisko paisa dena baaki hai?\"\n" +
      "• Baaki koi bhi app ka sawal: stock, requisition, kharid, attendance, headcount (ye jawab 'Andaza' ke saath aata hai).";
    return finish();
  }

  if (tool === "query") {
    // 2. Anything else: one read-only SELECT, written by the model, run as the manager.
    guess = true;
    let lastError = "";
    for (let attempt = 0; attempt < 2 && sql === null; attempt++) {
      let candidate = "";
      try {
        const prompt = lastError ? `${asked}\n\nYour previous query failed: ${lastError}\nWrite a corrected query.` : asked;
        const r = await ask(engines, SQL_WRITER(canteenId, day, choice.date ? `${choice.date} (that one day)` : choice.month ? (({ from, to }) => `${from} to ${to}`)(rangeFor(choice, 30)) : ""), prompt, true);
        candidate = String(parseJson(r.text).sql ?? "").trim();
        engine = r.engine;
      } catch (e) { lastError = String(e); break; }
      const bad = checkSql(candidate);
      if (bad) { lastError = bad; continue; }
      const { data, error } = await user.rpc("poochho_sql", { p_sql: candidate }, { get: true });
      if (error) { lastError = error.message; continue; }
      sql = candidate;
      rows = (data as any[]) ?? [];
    }
    if (sql === null) {
      answer = "Ye sawal main abhi app ke data se nahi nikaal paya. Thoda alag shabdon mein poochhiye.";
      console.warn("poochho query failed:", lastError);
      return finish();
    }
    try {
      const r = await ask(engines, QUERY_WRITER, `QUESTION: ${asked}\nDATA: ${JSON.stringify(rows.slice(0, 20))}`, false);
      answer = r.text;
    } catch {
      answer = rows.length ? "Neeche app ka data dekhein." : "Is cheez ki app mein koi entry nahi mili.";
    }
    return finish();
  }

  // 1. A fixed report.
  const t = TOOLS[tool];
  const range = rangeFor(choice, choice.dish ? 180 : tool === "consumption" ? 28 : 30);
  const { data, error } = await user.rpc(t.rpc, t.args(choice, canteenId, range) as any);
  if (error) return json({ ok: false, error: error.message }, 400);
  rows = (data as any[]) ?? [];
  if (!rows.length && (choice.item || choice.dish)) {
    answer = `"${choice.item ?? choice.dish}" naam se ${tool === "vendor_rates" ? `pichhle ${choice.days ?? 60} din` : range.label} mein koi entry nahi mili. App mein jo naam likha hota hai, wo likh kar poochhein.`;
    return finish();
  }
  answer = plain(tool, rows, range);
  if (tool === "menu_profit") rows = [...rows.slice(0, 5), ...rows.slice(-3).filter(r => Number(r.profit) < 0)];
  else if (tool === "menu_cost") rows = [...rows.slice(0, 5), ...rows.slice(-5)];
  else rows = rows.slice(0, 40); // the table under the answer stays short
  // The purchases list speaks for itself; a one-line summary of it was once
  // wrong (it gave Cucumber's 2483 kg as Tomato's).
  if (rows.length && !["purchases", "menu_cost", "stock_timing", "approval_time", "issue_check", "pending_approvals"].includes(tool)) {
    try {
      const r = await ask(engines, WRITER, `QUESTION: ${asked}\nLIST:\n${answer}`, false);
      const line = r.text.split("\n").map(l => l.trim()).filter(l => l && !/^\d+[.)]/.test(l) && !l.startsWith("•"))[0] ?? "";
      if (line) answer += `\n\n${line}`;
      engine = r.engine;
    } catch { /* the list alone is the answer */ }
  }
  return finish();
});
