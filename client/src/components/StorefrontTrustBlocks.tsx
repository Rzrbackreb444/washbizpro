import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * Public storefront blocks: how it works, protection guide, what is not
 * accepted, the service area map, the out-of-area waitlist and the gift card
 * balance check. Each shows only when the owner has it turned on, and every
 * number comes from the owner's own settings.
 */

const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n || 0);

async function post(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || "That did not go through");
  return data;
}

export default function StorefrontTrustBlocks({
  site,
  lang,
  accent,
  orderOf,
}: {
  site: any;
  lang: "en" | "es";
  accent: string;
  orderOf: (id: string) => { order: number };
}) {
  const { website, store } = site;
  const trust = website.trust;
  const modules = website.modules || {};
  const es = lang === "es";
  const [email, setEmail] = useState("");
  const [zip, setZip] = useState("");
  const [waitMsg, setWaitMsg] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [giftMsg, setGiftMsg] = useState<string | null>(null);
  if (!trust) return null;

  const location = store.location as { lat: number; lon: number } | null;
  // Roughly 69 miles per degree of latitude; pad so the whole area is visible.
  const span = location ? Math.max(3, trust.delivery.maxRadiusMiles || trust.delivery.freeRadiusMiles || 5) / 55 : 0;

  return (
    <>
      {modules.howItWorks && trust.howItWorks.length > 0 && (
        <section style={orderOf("howItWorks")} className="bg-white border rounded-2xl p-6">
          <h2 className="text-xl font-bold text-slate-900 mb-4">{es ? "Cómo funciona" : "How it works"}</h2>
          <ol className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {trust.howItWorks.map((step: any, i: number) => (
              <li key={i} className="space-y-1">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-full text-white font-bold" style={{ backgroundColor: accent }}>
                  {i + 1}
                </span>
                <p className="font-semibold text-sm text-slate-900">{step.title}</p>
                <p className="text-xs text-muted-foreground">{step.body}</p>
              </li>
            ))}
          </ol>
          <Button asChild className="mt-4 text-white" style={{ backgroundColor: accent }}>
            <a href={`/laundry-order?store=${encodeURIComponent(store.id)}`}>{es ? "Hacer un pedido" : "Start an order"}</a>
          </Button>
        </section>
      )}

      {modules.protectionGuide && trust.protection.enabled && (
        <section style={orderOf("protection")} className="bg-white border rounded-2xl p-6 space-y-3">
          <h2 className="text-xl font-bold text-slate-900">{es ? "Protección de su pedido" : "Order protection"}</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-2 pr-3">Plan</th>
                  <th className="py-2 pr-3">{es ? "Precio" : "Price"}</th>
                  <th className="py-2 pr-3">{es ? "Por artículo" : "Per item"}</th>
                  <th className="py-2">{es ? "Por pedido" : "Per order"}</th>
                </tr>
              </thead>
              <tbody>
                {trust.protection.plans.map((p: any) => (
                  <tr key={p.id} className="border-t">
                    <td className="py-2 pr-3 font-semibold">{p.name}</td>
                    <td className="py-2 pr-3">
                      {p.kind === "included"
                        ? es ? "Incluido" : "Included"
                        : p.kind === "flat"
                          ? money(p.price)
                          : es
                            ? `${p.declaredRatePercent}% del valor sobre ${money(p.declaredFloor)} (mín. ${money(p.declaredMinimumFee)})`
                            : `${p.declaredRatePercent}% of value over ${money(p.declaredFloor)} (min ${money(p.declaredMinimumFee)})`}
                    </td>
                    <td className="py-2 pr-3">{money(p.perItemLimit)}</td>
                    <td className="py-2">{money(p.perOrderLimit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            {es
              ? `Presente un reclamo desde la página de su pedido dentro de ${trust.protection.claimWindowDays} días.`
              : `File a claim from your order page within ${trust.protection.claimWindowDays} days of delivery or pickup. Each bag's scans and times are used to review it.`}
          </p>
        </section>
      )}

      {modules.notAccepted && trust.notAcceptedItems.length > 0 && (
        <section style={orderOf("notAccepted")} className="bg-white border rounded-2xl p-6">
          <h2 className="text-xl font-bold text-slate-900 mb-2">{es ? "No aceptamos" : "What we can't take"}</h2>
          <ul className="list-disc pl-5 text-sm text-slate-700 space-y-1">
            {trust.notAcceptedItems.map((item: string) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      )}

      {((modules.serviceAreaMap && location) || modules.waitlist) && (
        <section style={orderOf("area")} className="bg-white border rounded-2xl p-6 space-y-4">
          <h2 className="text-xl font-bold text-slate-900">{es ? "Zona de servicio" : "Where we pick up"}</h2>
          {modules.serviceAreaMap && location && (
            <iframe
              title="Service area map"
              loading="lazy"
              className="w-full h-64 rounded-lg border"
              src={`https://www.openstreetmap.org/export/embed.html?bbox=${location.lon - span}%2C${location.lat - span}%2C${location.lon + span}%2C${location.lat + span}&layer=mapnik&marker=${location.lat}%2C${location.lon}`}
            />
          )}
          {website.serviceZipCodes?.length > 0 && <p className="text-sm text-slate-700">ZIP: {website.serviceZipCodes.join(", ")}</p>}
          {modules.waitlist && (
            <div className="space-y-2">
              <p className="text-sm font-semibold">{es ? "¿No llegamos a su zona? Avíseme." : "Outside our area? Get told when we reach you."}</p>
              <form
                className="flex flex-wrap gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    const data = await post(`/api/public/site/${encodeURIComponent(website.slug)}/waitlist`, { email, zip });
                    setWaitMsg(data.message);
                  } catch (err: any) {
                    setWaitMsg(err.message);
                  }
                }}
              >
                <Input type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} className="flex-1 min-w-[200px]" />
                <Input required inputMode="numeric" maxLength={5} placeholder="ZIP" value={zip} onChange={(e) => setZip(e.target.value)} className="w-28" />
                <Button type="submit" variant="outline">
                  {es ? "Avísenme" : "Notify me"}
                </Button>
              </form>
              {waitMsg && <p className="text-sm" role="status">{waitMsg}</p>}
            </div>
          )}
        </section>
      )}

      {modules.giftCards && (
      <Card style={orderOf("giftCards")}>
        <CardHeader>
          <CardTitle className="text-lg">{es ? "Saldo de tarjeta de regalo" : "Gift card balance"}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <form
            className="flex gap-2 max-w-md"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const data = await post("/api/public/gift-cards/balance", { code });
                setGiftMsg(`${money(data.balance)} ${es ? "disponible" : "left on the card"}`);
              } catch (err: any) {
                setGiftMsg(err.message);
              }
            }}
          >
            <Input required placeholder="XXXX-XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value)} className="font-mono" />
            <Button type="submit" variant="outline">
              {es ? "Consultar" : "Check"}
            </Button>
          </form>
          {giftMsg && <p className="text-sm" role="status">{giftMsg}</p>}
          <p className="text-xs text-muted-foreground">
            {es ? "Las tarjetas se venden en el mostrador y no vencen." : "Cards are sold at the counter and do not expire."}
          </p>
        </CardContent>
      </Card>
      )}
    </>
  );
}
