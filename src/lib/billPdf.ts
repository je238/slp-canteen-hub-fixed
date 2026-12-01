// Free, on-phone reading of computer-made PDF bills (Abhishek, Punjab Food,
// Maa Annapurna's Tax Invoices). A PDF made by billing software already
// carries its text, so nothing has to be "read" off a picture: we pull the
// text out, rebuild the table rows, and keep only rows whose own arithmetic
// holds (qty x rate = amount). The result is used only when those rows add
// up to a total printed on the same bill; anything less goes to the paid
// scanner as before. Tested on the 7 PDF bills in the app: 7 of 7 read
// exactly, no wrong bill accepted.

export interface LocalBill {
  items: { item_name: string; quantity: number; rate: number; total: number; unit: string | null }[];
  invoice: {
    vendor_name: null; invoice_number: string | null; invoice_date: string | null; gstin: string | null;
    subtotal: number | null; tax_amount: null; other_charges: null; grand_total: number;
  };
}

const NUM = /(?:₹\s*)?\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
const UNIT = /^(kg|kgs|kilo|g|gm|gms|ltr|ltrs|litre|liter|l|ml|box|boxes|pkt|pkts|packet|packets|pcs|pc|nos|no|bag|bags|tin|tins|jar|bottle|btl|dozen|doz|bundle|tray|crate|karate|unit|units|pouch)\.?$/i;
const TOTAL_WORD = /total|net\s*amount|grand|payable|amount\s*chargeable|sub\s*total|taxable|balance/i;
const toNum = (s: string) => Number(s.replace(/[₹,\s]/g, ""));
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.005);
const canonUnit = (raw: string) => {
  const u = raw.toLowerCase().replace(/\.$/, "");
  if (/^(kg|kgs|kilo)$/.test(u)) return "kg";
  if (/^(ltr|ltrs|litre|liter|l)$/.test(u)) return "litre";
  if (/^(pkt|pkts|packet|packets|pouch)$/.test(u)) return "packet";
  if (/^(pcs|pc|nos|no|unit|units)$/.test(u)) return "pcs";
  if (/^(box|boxes|karate|crate|tray)$/.test(u)) return "box";
  return u;
};

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** What the last parse found, for the temporary test-mode message. */
export let lastParseNote = "";

/** Item rows and a matching total from a bill's text, or null if it does not add up. */
export function parseBillText(text: string): LocalBill | null {
  const lines = text.split(/\r?\n/).map(l => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const items: LocalBill["items"] = [];
  const totals: number[] = [];
  for (const line of lines) {
    const nums = [...line.matchAll(NUM)].map(m => ({ v: toNum(m[0]), i: m.index ?? 0, len: m[0].length }));
    if (TOTAL_WORD.test(line)) {
      nums.forEach(n => {
        if (!(n.v > 0)) return;
        totals.push(n.v);
        // OCR reads the ₹ sign as a leading 2 or 7 ("21,56,520.00").
        const raw = line.slice(n.i, n.i + n.len).replace(/[₹\s]/g, "");
        if (/^\d\d{0,2}(,\d{2,3})+(\.\d+)?$/.test(raw) && raw.split(",")[0].length >= 2) totals.push(toNum(raw.slice(1)));
      });
      continue;
    }
    if (nums.length < 3) continue;
    // qty, rate, amount in that order, amount as far right as possible.
    // A rate of exactly 1 is how OCR noise passes (amount x 1 = amount): never accepted.
    let best: { a: number; b: number; c: number } | null = null;
    for (let c = nums.length - 1; c >= 2 && !best; c--)
      for (let b = c - 1; b >= 1 && !best; b--)
        for (let a = b - 1; a >= 0; a--) {
          const q = nums[a].v, r = nums[b].v, amt = nums[c].v;
          if (q > 0 && r > 0 && r !== 1 && amt > 0 && near(q * r, amt)) { best = { a, b, c }; break; }
        }
    // A screenshot read by OCR often garbles the rate by one character
    // ("9200" for 92.00, "5.00" for 52.00) while qty and amount are fine.
    // Then the rate is amount / qty, accepted only when it is a clean price
    // and its digits differ from what was read by at most one character.
    let fixedRate: number | null = null;
    if (!best) {
      const c = nums.length - 1, amt = nums[c].v;
      for (let a = 0; a < c - 1 && !best; a++) {
        const q = nums[a].v, b = a + 1;
        if (!(q > 0) || !(amt > 0) || b >= c) continue;
        const r = Math.round((amt / q) * 100) / 100;
        if (!(r > 0) || r === 1 || !near(q * r, amt)) continue;
        const read = line.slice(nums[b].i, nums[b].i + nums[b].len).replace(/\D/g, "");
        if (editDistance(read, r.toFixed(2).replace(/\D/g, "")) <= 1) { best = { a, b, c }; fixedRate = r; }
      }
    }
    if (!best) continue;
    const qn = nums[best.a], rn = { ...nums[best.b], v: fixedRate ?? nums[best.b].v }, an = nums[best.c];
    const name = line.slice(0, qn.i)
      .replace(/^\W*\d{1,3}\s*[.)|/]?\s*/, "")   // serial number
      .replace(/\b\d{4,8}\b/g, " ")              // HSN code
      .replace(/\b\d+(\.\d+)?\s*%/g, " ")        // GST %
      .replace(/[|[\]{}_~“”"']/g, " ").replace(/\s+/g, " ").trim();
    if (!/[a-zऀ-ॿ]{2,}/i.test(name)) continue;
    const after = line.slice(qn.i + qn.len).trim().split(/\s+/)[0] || "";
    const between = line.slice(rn.i + rn.len, an.i).trim().split(/\s+/)[0] || "";
    const unit = UNIT.test(after) ? canonUnit(after) : UNIT.test(between) ? canonUnit(between) : null;
    items.push({ item_name: name, quantity: qn.v, rate: rn.v, total: an.v, unit });
  }
  lastParseNote = `${items.length} line mili, total ${totals.length} number`;
  if (!items.length) return null;
  const sum = Math.round(items.reduce((s, i) => s + i.total, 0) * 100) / 100;
  const matched = totals.find(t => near(sum, t));
  lastParseNote = `${items.length} line, jod ₹${sum}, bill ke total: ${totals.slice(0, 6).join(", ") || "nahi mila"}`;
  if (matched == null) return null;

  const all = lines.join("\n");
  const invNo = all.match(/invoice\s*no\.?\s*[:\-]?\s*([A-Z0-9/\-]*\d[A-Z0-9/\-]*)\b/i)?.[1] ?? null;
  const date = all.match(/\b(\d{1,2}[-/.](?:\d{1,2}|[A-Za-z]{3})[-/.]\d{2,4})\b/)?.[1] ?? null;
  const gstin = all.match(/\b(\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d])\b/)?.[1] ?? null;
  return {
    items,
    invoice: {
      vendor_name: null, invoice_number: invNo, invoice_date: date, gstin,
      subtotal: sum, tax_amount: null, other_charges: null, grand_total: sum,
    },
  };
}

/** Text of a PDF, one line per table row. Null if it has no text (a scanned picture saved as PDF). */
export async function pdfText(base64: string): Promise<string | null> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const workerUrl = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  let out = "";
  for (let p = 1; p <= Math.min(doc.numPages, 5); p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    const rows: { y: number; cells: { x: number; s: string }[] }[] = [];
    for (const it of tc.items as any[]) {
      const s = String(it.str || "").trim();
      if (!s) continue;
      const x = it.transform[4], y = it.transform[5], h = Math.abs(it.transform[3]) || 8;
      let row = rows.find(r => Math.abs(r.y - y) < h * 0.5);
      if (!row) rows.push(row = { y, cells: [] });
      row.cells.push({ x, s });
    }
    out += rows.sort((a, b) => b.y - a.y).map(r => r.cells.sort((a, b) => a.x - b.x).map(c => c.s).join("  ")).join("\n") + "\n";
  }
  return out.trim() ? out : null;
}

/** Read a computer-made PDF bill for free. Null means: send it to the scanner. */
export async function readPdfBill(base64: string): Promise<LocalBill | null> {
  try {
    const text = await pdfText(base64);
    return text ? parseBillText(text) : null;
  } catch {
    return null;
  }
}
