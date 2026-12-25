/**
 * Draws the routes. With a Google Maps browser key it is a real map; without one (or if Google refuses
 * the key) it is a to-scale sketch of the same stops, so dispatch still works.
 */
import { useEffect, useRef, useState } from "react";
import type { MapStop, Point } from "@shared/route-map";

export interface DrawnRoute {
  id: string;
  name: string;
  color: string;
  polyline?: string;
  stops: Array<MapStop & { number: number; eta: string }>;
}

interface Props {
  depot: Point;
  storeName: string;
  routes: DrawnRoute[];
  mapsKey: string;
  /** The route the pointer is over, drawn on top. */
  focus: string | null;
}

let loading: Promise<any> | null = null;
function loadGoogle(key: string): Promise<any> {
  const w = window as any;
  if (w.google?.maps?.Map) return Promise.resolve(w.google.maps);
  loading ||= new Promise((resolve, reject) => {
    w.__wbpMapsReady = () => resolve(w.google.maps);
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&libraries=geometry&loading=async&callback=__wbpMapsReady`;
    script.async = true;
    script.onerror = () => {
      loading = null;
      reject(new Error("Google Maps did not load"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

const DARK = [
  { elementType: "geometry", stylers: [{ color: "#1b1f24" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#9aa4b1" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#1b1f24" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#333a43" }] },
  { featureType: "road.highway", elementType: "geometry", stylers: [{ color: "#4a5563" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#0e1726" }] },
  { featureType: "poi", stylers: [{ visibility: "off" }] },
];

export default function RouteCanvas(props: Props) {
  const [failed, setFailed] = useState(false);
  if (!props.mapsKey || failed) return <Sketch {...props} failed={failed} />;
  return <GoogleRoutes {...props} onFail={() => setFailed(true)} />;
}

function GoogleRoutes({ depot, storeName, routes, mapsKey, focus, onFail }: Props & { onFail: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<any>(null);
  const drawn = useRef<any[]>([]);
  const fitted = useRef("");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let live = true;
    // Google calls this when the key is wrong or not allowed on this address.
    (window as any).gm_authFailure = onFail;
    loadGoogle(mapsKey)
      .then((maps) => {
        if (!live || !box.current) return;
        map.current = new maps.Map(box.current, { center: depot, zoom: 12, styles: DARK, streetViewControl: false, mapTypeControl: false, fullscreenControl: true });
        setReady(true);
      })
      .catch(() => live && onFail());
    return () => {
      live = false;
    };
  }, [mapsKey]);

  useEffect(() => {
    if (!ready) return;
    const maps = (window as any).google.maps;
    drawn.current.forEach((thing) => thing.setMap(null));
    drawn.current = [];
    const bounds = new maps.LatLngBounds(depot);
    const info = new maps.InfoWindow();
    const pin = (position: Point, color: string, label: string, title: string, scale: number, z: number) => {
      const marker = new maps.Marker({
        map: map.current,
        position,
        title,
        zIndex: z,
        label: { text: label, color: "#000", fontWeight: "700", fontSize: "12px" },
        icon: { path: maps.SymbolPath.CIRCLE, scale, fillColor: color, fillOpacity: 1, strokeColor: "#fff", strokeWeight: 2 },
      });
      drawn.current.push(marker);
      return marker;
    };
    pin(depot, "#ffffff", "★", storeName, 14, 1000);
    for (const route of routes) {
      const top = !focus || focus === route.id;
      const path = route.polyline ? maps.geometry.encoding.decodePath(route.polyline) : [depot, ...route.stops, depot];
      if (route.stops.length) drawn.current.push(new maps.Polyline({ map: map.current, path, strokeColor: route.color, strokeWeight: top ? 5 : 3, strokeOpacity: top ? 0.95 : 0.35, zIndex: top ? 2 : 1 }));
      for (const stop of route.stops) {
        bounds.extend(stop);
        const marker = pin(stop, route.color, String(stop.number), `${stop.number}. ${stop.customerName}`, 13, top ? 500 : 100);
        marker.addListener("click", () => {
          // Built as text, so nothing a customer typed can run.
          const node = document.createElement("div");
          node.style.color = "#111";
          for (const line of [`${route.name} · stop ${stop.number} · ${stop.eta}`, stop.customerName, stop.address, stop.note]) {
            if (!line) continue;
            const p = document.createElement("div");
            p.textContent = line;
            node.appendChild(p);
          }
          info.setContent(node);
          info.open(map.current, marker);
        });
      }
    }
    // Zoom to fit only when the set of places changes, so a dispatcher's own zoom is left alone.
    const places = routes.flatMap((r) => r.stops.map((s) => s.id)).sort().join();
    if (places !== fitted.current && places) {
      fitted.current = places;
      map.current.fitBounds(bounds, 48);
    }
  }, [ready, routes, depot, focus, storeName]);

  return <div ref={box} className="h-[70vh] min-h-96 w-full overflow-hidden rounded-lg border" data-testid="route-google-map" />;
}

function Sketch({ depot, storeName, routes, focus, failed }: Props & { failed: boolean }) {
  const all = [depot, ...routes.flatMap((r) => r.stops)];
  const shrink = Math.cos((depot.lat * Math.PI) / 180);
  const xs = all.map((p) => p.lng * shrink);
  const ys = all.map((p) => -p.lat);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 0.01);
  const midX = (Math.max(...xs) + Math.min(...xs)) / 2;
  const midY = (Math.max(...ys) + Math.min(...ys)) / 2;
  const at = (p: Point): [number, number] => [500 + ((p.lng * shrink - midX) / span) * 840, 340 + ((-p.lat - midY) / span) * 560];
  const [hx, hy] = at(depot);

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <svg viewBox="0 0 1000 680" className="max-h-[70vh] w-full" role="img" aria-label="Sketch of today's routes" data-testid="route-sketch">
        {routes.map((r) => (
          <g key={r.id} opacity={!focus || focus === r.id ? 1 : 0.3}>
            {r.stops.length > 0 && <polyline points={[depot, ...r.stops, depot].map((p) => at(p).join(",")).join(" ")} fill="none" stroke={r.color} strokeWidth={4} strokeLinejoin="round" />}
            {r.stops.map((s) => {
              const [x, y] = at(s);
              return (
                <g key={s.id}>
                  <title>{`${s.number}. ${s.customerName}, ${s.eta}`}</title>
                  <circle cx={x} cy={y} r={17} fill={r.color} stroke="#fff" strokeWidth={3} />
                  <text x={x} y={y + 6} textAnchor="middle" fontSize={17} fontWeight={700} fill="#000">
                    {s.number}
                  </text>
                </g>
              );
            })}
          </g>
        ))}
        <circle cx={hx} cy={hy} r={20} fill="#fff" />
        <text x={hx} y={hy + 8} textAnchor="middle" fontSize={24} fill="#000">
          ★
        </text>
        <text x={hx} y={hy + 42} textAnchor="middle" fontSize={18} fill="currentColor">
          {storeName}
        </text>
      </svg>
      <p className="border-t p-2 text-xs text-muted-foreground">
        {failed ? "Google Maps did not load, so this is a sketch to scale. Check the key and its allowed websites." : "A sketch to scale. Set GOOGLE_MAPS_API_KEY on the server for the street map."}
      </p>
    </div>
  );
}
