import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";

/**
 * Counter kiosk (/kiosk?store=<id>): a walk-up drop-off screen for a tablet.
 * Prices come from the store's settings and the order lands in the register as
 * unpaid. It wipes itself after each order and after two idle minutes so one
 * customer never sees the last one's details.
 */

const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
const TIERS: Array<[string, string]> = [["standard", "standard"], ["express", "express"], ["sameDay", "same_day"]];

async function api(path: string, body?: unknown) {
  const res = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || "Please ask the attendant for help.");
  return data;
}

export default function KioskPage() {
  const storeId = useMemo(() => new URLSearchParams(window.location.search).get("store") || "", []);
  const [store, setStore] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [weight, setWeight] = useState(15);
  const [tier, setTier] = useState("standard");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [quote, setQuote] = useState<any>(null);
  const [done, setDone] = useState<any>(null);
  const [qr, setQr] = useState("");
  const [busy, setBusy] = useState(false);
  const idle = useRef<ReturnType<typeof setTimeout>>();

  const reset = () => {
    setWeight(15);
    setTier("standard");
    setName("");
    setPhone("");
    setDone(null);
    setQr("");
    setError(null);
  };

  useEffect(() => {
    api(`/api/portal/store/${encodeURIComponent(storeId)}`)
      .then(setStore)
      .catch((e) => setError(e.message));
  }, [storeId]);

  useEffect(() => {
    const bump = () => {
      clearTimeout(idle.current);
      idle.current = setTimeout(reset, done ? 45_000 : 120_000);
    };
    bump();
    window.addEventListener("pointerdown", bump);
    window.addEventListener("keydown", bump);
    return () => {
      clearTimeout(idle.current);
      window.removeEventListener("pointerdown", bump);
      window.removeEventListener("keydown", bump);
    };
  }, [done]);

  const engineTier = TIERS.find(([key]) => key === tier)?.[1] || "standard";

  useEffect(() => {
    if (!store) return;
    let stale = false;
    api("/api/portal/quote", { laundromatId: store.id, weight, serviceTier: engineTier })
      .then((q) => !stale && setQuote(q))
      .catch(() => !stale && setQuote(null));
    return () => {
      stale = true;
    };
  }, [store, weight, engineTier]);

  const place = async () => {
    setBusy(true);
    setError(null);
    try {
      const data = await api("/api/portal/orders", { laundromatId: store.id, customerName: name, customerPhone: phone, weight, serviceTier: engineTier });
      setDone(data.order);
      // The QR carries only the order link; the page still asks for the phone number.
      setQr(await QRCode.toDataURL(`${window.location.origin}/my-order/${data.order.id}`, { width: 280, margin: 1 }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (!store) {
    return <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-6 text-xl">{error || "Loading…"}</div>;
  }

  if (done) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center gap-4 p-6 text-center">
        <h1 className="text-3xl font-bold">You're checked in</h1>
        <p className="text-xl">Order {done.transactionNumber}</p>
        <p className="text-lg">Take your bag to the counter. Estimated total {money(done.total)}, final price at weigh-in.</p>
        {qr && <img src={qr} alt="Scan to follow your order" className="rounded-lg" />}
        <p>Scan to follow your order on your phone.</p>
        <button className="rounded-xl bg-cyan-500 text-slate-950 font-bold text-2xl px-10 py-5" onClick={reset}>
          Done
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white p-5">
      <div className="max-w-2xl mx-auto space-y-6">
        <h1 className="text-3xl font-bold text-center">{store.name}: drop off</h1>
        <div className="grid grid-cols-3 gap-3">
          {TIERS.map(([key]) => {
            const t = store.pricing.serviceTiers[key];
            if (!t) return null;
            return (
              <button
                key={key}
                onClick={() => setTier(key)}
                aria-pressed={tier === key}
                className={`rounded-xl border-2 p-4 ${tier === key ? "border-cyan-400 bg-cyan-500/20" : "border-slate-700"}`}
              >
                <span className="block text-lg font-semibold">{t.name}</span>
                <span className="block text-sm text-slate-300">{money(store.pricing.standardPricePerPound * t.priceMultiplier)}/lb</span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center justify-center gap-5">
          <button className="h-16 w-16 rounded-full border-2 border-slate-600 text-3xl" onClick={() => setWeight((w) => Math.max(1, w - 5))} aria-label="Less">
            -
          </button>
          <div className="text-center">
            <div className="text-4xl font-bold">{weight} lb</div>
            <div className="text-sm text-slate-400">about {Math.max(1, Math.round(weight / 15))} bag{weight > 22 ? "s" : ""}</div>
          </div>
          <button className="h-16 w-16 rounded-full border-2 border-slate-600 text-3xl" onClick={() => setWeight((w) => Math.min(200, w + 5))} aria-label="More">
            +
          </button>
        </div>
        <p className="text-center text-3xl font-bold text-emerald-400">{quote ? money(quote.total) : "…"}</p>
        <input
          className="w-full rounded-xl bg-slate-900 border border-slate-700 p-4 text-xl"
          placeholder="Your name"
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="w-full rounded-xl bg-slate-900 border border-slate-700 p-4 text-xl"
          placeholder="Phone number"
          inputMode="tel"
          autoComplete="off"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        {error && <p className="text-red-400 text-center">{error}</p>}
        <button
          className="w-full rounded-xl bg-cyan-500 text-slate-950 font-bold text-2xl py-5 disabled:opacity-40"
          disabled={busy || name.trim().length < 2 || phone.replace(/\D/g, "").length < 7}
          onClick={place}
        >
          Check in
        </button>
      </div>
    </div>
  );
}
