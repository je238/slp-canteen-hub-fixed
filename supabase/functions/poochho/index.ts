// "SLP AI Bot" (code name poochho): a manager's question in Hinglish -> one fixed, read-only
// database question -> a short answer.
//
// Who answers: Qwen on our own laptop (Ollama, reached through a Cloudflare
// tunnel the laptop registers here every few minutes). When the laptop is off
// or slow, the free Google key answers instead, and the paid key only if that
// is used up too.
//
// The model never touches the database and never makes up numbers: it only
// chooses which of the TOOLS below fits the question, and then words the rows
// that tool returned. The tool runs with the manager's own login, so the
// usual site access checks apply.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-poochho-secret",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const TOOLS = {
  wastage_by_dish: {
    say: "dish-wise wastage in kg (which dish wastes most food)",
    rpc: "poochho_wastage_by_dish",
    args: (a: Args, cid: string) => ({ p_canteen_id: cid, p_days: a.days ?? 30 }),
  },
  rate_changes: {
    say: "which items (no single item named) got costlier or cheaper: latest bill rate vs the earlier rate (kis kis item ka rate badha / kya mehnga hua)",
    rpc: "poochho_rate_changes",
    args: (a: Args, cid: string) => ({ p_canteen_id: cid, p_days: a.days ?? 60 }),
  },
  vendor_rates: {
    say: "anything about the rate of ONE named item: its current and previous rate, how much it rose, which vendor gives it at what price (e.g. 'paneer ka rate', 'onion ka pichla aur naya rate', 'tomato ka rate kitna badha')",
    rpc: "poochho_vendor_rates",
    args: (a: Args, cid: string) => ({ p_canteen_id: cid, p_item: a.item ?? null, p_days: a.days ?? 60 }),
  },
  payment_due: {
    say: "money still owed to vendors (unpaid bills)",
    rpc: "poochho_payment_due",
    args: (_a: Args, cid: string) => ({ p_canteen_id: cid }),
  },
} as const;
type ToolName = keyof typeof TOOLS;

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
type Args = { tool?: string; days?: number; item?: string | null };

const ROUTER = `You route questions from an Indian canteen manager (Hinglish, Hindi or English) to ONE database report.
Reports:
${Object.entries(TOOLS).map(([k, t]) => `- ${k}: ${t.say}`).join("\n")}
- none: anything else (greetings, recipes, questions no report answers)
Spelling is often wrong ("tate" = rate, "wastej" = wastage). "kis kis item ke rate bade" = rate_changes. If ONE item is named, it is always vendor_rates.

Reply with JSON only: {"tool": "<name>", "days": <number or null>, "item": "<item name in English or null>"}
item: only when the question itself names one item, written the way an English bill would (pyaz -> Onion, aloo -> Potato, tel -> Oil). If no single item is named, item is null.
days: "aaj"=1, "is hafte"/"7 din"=7, "is mahine"/"mahina"=30, "3 mahine"=90; null if not said.`;

const WRITER = `You are "SLP AI Bot", the helper inside SLP Canteen Hub. The manager already sees the LIST.
Reply with ONE plain Hinglish sentence (Roman script) telling the manager what to notice. It is a sentence, not a list line: never start with a number.
Examples: "Sabse zyada wastage Toor Dal mein hua, 168.5 kg." / "Onion Maa Annapurna se ₹18 se badh kar ₹32 ho gaya." / "Sambhar M. ka rate ₹65 se ₹600 hua, bill ek baar check karein."
Copy numbers exactly from the LIST; never add new numbers.`;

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
            options: { temperature: 0, num_ctx: 4096 },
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

/** Wording for when no model answers: the rows themselves, readable. */
function plain(tool: ToolName, rows: any[]): string {
  if (!rows.length) return "Is cheez ki abhi app mein koi entry nahi hai.";
  const kg = (v: unknown) => `${Number(v)}`;
  const rs = (v: unknown) => `₹${Number(v).toLocaleString("en-IN")}`;
  if (tool === "wastage_by_dish")
    return "Sabse zyada wastage:\n" + rows.slice(0, 5).map((r, i) => `${i + 1}. ${r.dish_name}: ${kg(r.wasted_kg)} kg (${r.times_served} baar bana)`).join("\n");
  if (tool === "rate_changes")
    return "Rate mein badlav (purana average → latest bill):\n" + rows.slice(0, 8).map((r, i) =>
      `${i + 1}. ${r.item_name} (${r.vendor}): ${rs(r.old_avg_rate)} → ${rs(r.latest_rate)}${r.unit ? `/${r.unit}` : ""} (${Number(r.change_pct) > 0 ? "+" : ""}${r.change_pct}%)`).join("\n");
  if (tool === "payment_due")
    return "Baaki payment:\n" + rows.slice(0, 8).map((r, i) => `${i + 1}. ${r.vendor}: ${rs(r.amount_due)} (${r.bills} bill, sabse purana ${r.oldest_bill})`).join("\n");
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
  if (body?.register) {
    const { data: row } = await service.from("poochho_engine").select("secret_sha256").eq("id", 1).maybeSingle();
    const given = req.headers.get("x-poochho-secret") ?? "";
    if (!row?.secret_sha256 || !given || (await sha256(given)) !== row.secret_sha256) return json({ ok: false }, 401);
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
  if (!question || !/^[0-9a-f-]{36}$/i.test(canteenId)) return json({ ok: false, error: "Sawal aur site chahiye" }, 400);
  const started = Date.now();

  // Engines in order: laptop (if it checked in within 10 min), free key, paid key.
  const engines: Engine[] = [];
  const { data: eng } = await service.from("poochho_engine").select("url, model, token, seen_at").eq("id", 1).maybeSingle();
  if (eng?.url && eng.token && eng.seen_at && Date.now() - new Date(eng.seen_at).getTime() < 10 * 60_000)
    engines.push(ollama(eng.url, eng.model, eng.token));
  const freeKey = Deno.env.get("GEMINI_FREE_KEY")?.trim();
  const paidKey = Deno.env.get("GEMINI_API_KEY")?.trim();
  if (freeKey) engines.push(gemini(freeKey, "gemini-free"));
  if (paidKey) engines.push(gemini(paidKey, "gemini-paid"));

  // 1. Which report?
  let choice: Args = {};
  let routedBy = "";
  try {
    const r = await ask(engines, ROUTER, question, true);
    routedBy = r.engine;
    choice = JSON.parse(r.text.match(/\{[\s\S]*\}/)?.[0] ?? "{}");
  } catch (e) {
    return json({ ok: false, error: "Abhi AI jawab nahi de pa raha, thodi der baad poochhein.", detail: String(e) }, 503);
  }
  const tool = (choice.tool && choice.tool in TOOLS ? choice.tool : null) as ToolName | null;
  if (choice.days != null) choice.days = Math.max(1, Math.min(365, Math.round(Number(choice.days)) || 30));

  // Small models sometimes put a placeholder in "item" ("none", "vendor"); only a real item narrows rates.
  const item = String(choice.item ?? "").trim();
  choice.item = tool === "vendor_rates" && item.length >= 2 && !/^(none|null|item|items|vendor|dish|rate|sabji|sabzi)$/i.test(item)
    ? (HINDI_ITEM[item.toLowerCase().replace(/\s+/g, "_")] ?? item) : null;

  let answer: string, rows: any[] = [], engine = routedBy;
  if (!tool) {
    answer = "Abhi main ye bata sakta hoon: kis dish mein sabse zyada wastage, kis item ka rate badha, kisi item ka vendor-wise rate, aur kis vendor ka payment baaki hai. Inme se kuch poochhiye.";
  } else {
    const t = TOOLS[tool];
    const { data, error } = await user.rpc(t.rpc, t.args(choice, canteenId) as any);
    if (error) return json({ ok: false, error: error.message }, 400);
    rows = (data as any[]) ?? [];
    if (!rows.length && choice.item) {
      // Say so plainly; a list of every other item only confuses.
      answer = `"${choice.item}" naam se pichhle ${choice.days ?? 60} din mein koi confirmed bill nahi mila. Bill par jo naam likha hota hai, wo likh kar poochhein.`;
      const ms = Date.now() - started;
      await service.from("poochho_log").insert({ asked_by: who.user.id, canteen_id: canteenId, question, tool, tool_args: choice, answer, engine, ms });
      return json({ ok: true, answer, tool, days: choice.days ?? null, rows, engine, ms });
    }
    // The list is built here from the rows, so its numbers are always exact;
    // the model only adds one line on what stands out.
    answer = plain(tool, rows);
    if (rows.length) {
      try {
        const r = await ask(engines, WRITER, `QUESTION: ${question}\nLIST:\n${answer}`, false);
        const line = r.text.split("\n").map(l => l.trim()).filter(l => l && !/^\d+[.)]/.test(l))[0] ?? "";
        if (line) answer += `\n\n${line}`;
        engine = r.engine;
      } catch { /* the list alone is the answer */ }
    }
  }

  const ms = Date.now() - started;
  await service.from("poochho_log").insert({
    asked_by: who.user.id, canteen_id: canteenId, question, tool, tool_args: choice, answer, engine, ms,
  });
  return json({ ok: true, answer, tool, days: choice.days ?? null, rows, engine, ms });
});
