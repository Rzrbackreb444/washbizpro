import { useEffect, useState } from "react";
import { Copy, FolderOpen, MapPin, Save, Share2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { cleanLayout, encodeLayout, valueRanges, type Layout, type ValueInput } from "@shared/planner-studio";
import type { PlacedItem } from "@shared/store-planner";

function useStored<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage blocked: the work lasts until the page closes.
    }
  }, [key, value]);
  return [value, setValue] as const;
}

const usd = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;

export function SavedLayouts({
  room,
  items,
  onLoad,
}: {
  room: { width: number; depth: number };
  items: PlacedItem[];
  onLoad: (layout: Layout) => void;
}) {
  const { toast } = useToast();
  const [saved, setSaved] = useStored<Layout[]>("wbp-saved-layouts", []);
  const [name, setName] = useState("");
  const [link, setLink] = useState("");

  const save = () => {
    const layout = cleanLayout({ name: name.trim() || `Layout ${saved.length + 1}`, room, items })!;
    setSaved([layout, ...saved.filter((l) => l.name !== layout.name)].slice(0, 30));
    setName("");
    toast({ title: "Layout saved", description: `${layout.name} is saved on this device.` });
  };

  const share = async (layout: Layout) => {
    const url = `${window.location.origin}/store-planner?layout=${encodeLayout(layout)}`;
    setLink(url);
    try {
      await navigator.clipboard.writeText(url);
      toast({ title: "Link copied" });
    } catch {
      toast({ title: "Copy the link below" });
    }
  };

  return (
    <Card className="print:hidden">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <FolderOpen className="h-4 w-4" /> Saved layouts
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex gap-2">
          <Input className="max-w-xs" value={name} maxLength={60} placeholder="Name this layout" onChange={(e) => setName(e.target.value)} />
          <Button onClick={save} disabled={items.length === 0} data-testid="button-save-layout">
            <Save className="mr-1 h-4 w-4" /> Save
          </Button>
        </div>
        {saved.length === 0 && <p className="text-muted-foreground">Nothing saved yet.</p>}
        {saved.map((l) => (
          <div key={l.name} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{l.name}</p>
              <p className="text-xs text-muted-foreground">
                {l.room.width} x {l.room.depth} ft, {l.items.length} pieces
              </p>
            </div>
            <Button size="sm" onClick={() => onLoad(cleanLayout(l)!)}>
              Load
            </Button>
            <Button size="icon" variant="outline" aria-label={`Duplicate ${l.name}`} onClick={() => setSaved([{ ...l, name: `${l.name.slice(0, 52)} copy` }, ...saved])}>
              <Copy className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="outline" aria-label={`Share ${l.name}`} onClick={() => share(l)}>
              <Share2 className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="outline" aria-label={`Delete ${l.name}`} onClick={() => setSaved(saved.filter((x) => x.name !== l.name))}>
              <Trash2 className="h-4 w-4 text-destructive" />
            </Button>
          </div>
        ))}
        {link && <Input readOnly value={link} aria-label="Share link" onFocus={(e) => e.target.select()} />}
      </CardContent>
    </Card>
  );
}

const VALUE_FIELDS: Array<[keyof ValueInput, string]> = [
  ["sde", "Yearly SDE ($)"],
  ["yearlySales", "Yearly sales ($)"],
  ["equipmentValue", "Used equipment value ($)"],
  ["sdeLow", "Earnings multiple, low"],
  ["sdeHigh", "Earnings multiple, high"],
  ["salesLow", "Sales multiple, low"],
  ["salesHigh", "Sales multiple, high"],
];

export function StoreValue() {
  const [input, setInput] = useStored<ValueInput>("wbp-store-value", {
    sde: 0,
    yearlySales: 0,
    equipmentValue: 0,
    sdeLow: 3,
    sdeHigh: 5,
    salesLow: 0.8,
    salesHigh: 1.2,
  });
  const ranges = valueRanges(input);
  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="grid grid-cols-2 gap-3 pt-4 md:grid-cols-4">
          {VALUE_FIELDS.map(([key, label]) => (
            <label key={key} className="block space-y-1 text-xs">
              <span>{label}</span>
              <Input type="number" min={0} step="any" value={input[key]} onChange={(e) => setInput({ ...input, [key]: Math.max(0, Number(e.target.value) || 0) })} />
            </label>
          ))}
        </CardContent>
      </Card>
      {ranges.length === 0 && <p className="text-sm text-muted-foreground">Enter earnings, sales or equipment value to see a range.</p>}
      <div className="grid gap-3 md:grid-cols-3">
        {ranges.map((r) => (
          <Card key={r.method}>
            <CardContent className="pt-4">
              <p className="text-sm font-medium">{r.method}</p>
              <p className="text-2xl font-bold">
                {usd(r.low)} - {usd(r.high)}
              </p>
              <p className="text-xs text-muted-foreground">{r.detail}</p>
            </CardContent>
          </Card>
        ))}
      </div>
      <p className="text-xs text-amber-800">
        The multiples are your assumptions, so change them to match real sales in your market. Lease length, equipment age and verified water bills move price more than any
        formula. This is not an appraisal.
      </p>
    </div>
  );
}

interface Facts {
  address: string;
  lat?: number;
  lng?: number;
  buildingSqFt: string;
  width: string;
  depth: string;
  zoning: string;
  yearBuilt: string;
  assessed: string;
  electric: string;
  water: string;
  gas: string;
  sewer: string;
  notes: string;
}

const BLANK: Facts = { address: "", buildingSqFt: "", width: "", depth: "", zoning: "", yearBuilt: "", assessed: "", electric: "", water: "", gas: "", sewer: "", notes: "" };

const FACT_FIELDS: Array<[keyof Facts, string, string]> = [
  ["buildingSqFt", "Space (sq ft)", "Lease or county assessor"],
  ["width", "Width (ft)", "Measure it"],
  ["depth", "Depth (ft)", "Measure it"],
  ["zoning", "Zone code, and is a laundry allowed?", "City planning office"],
  ["yearBuilt", "Year built", "County assessor"],
  ["assessed", "Assessed value ($)", "County assessor"],
  ["electric", "Electric service (amps, phase)", "Utility or electrician"],
  ["water", "Water line size", "Water utility or plumber"],
  ["gas", "Gas meter capacity", "Gas utility"],
  ["sewer", "Sewer line and capacity fees", "City utilities"],
];

export function PropertyFacts() {
  const { toast } = useToast();
  const [facts, setFacts] = useStored<Facts>("wbp-property-facts", BLANK);
  const [busy, setBusy] = useState(false);
  const known = FACT_FIELDS.filter(([key]) => String(facts[key] || "").trim()).length;

  const locate = async () => {
    setBusy(true);
    try {
      const res = await apiRequest("GET", `/api/planner/geocode?address=${encodeURIComponent(facts.address)}`);
      const { found } = await res.json();
      if (found) setFacts({ ...facts, lat: found.lat, lng: found.lng });
      else toast({ title: "Address not found", description: "Include the city and state." });
    } catch {
      toast({ title: "Lookup did not work", description: "Try again in a little while.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const useForPlan = () => {
    const width = Number(facts.width);
    const depth = Number(facts.depth);
    if (!(width > 0 && depth > 0)) return toast({ title: "Enter width and depth first" });
    localStorage.setItem("wbp-plan-room", JSON.stringify({ width: Math.min(300, width), depth: Math.min(300, depth) }));
    toast({ title: "Floor plan size updated", description: "Open the Floor plan tab." });
  };

  return (
    <Card>
      <CardContent className="space-y-3 pt-4 text-sm">
        <div className="flex gap-2">
          <Input
            value={facts.address}
            maxLength={200}
            placeholder="Street, city, state"
            aria-label="Property address"
            onChange={(e) => setFacts({ ...facts, address: e.target.value, lat: undefined, lng: undefined })}
          />
          <Button onClick={locate} disabled={busy || facts.address.trim().length < 5}>
            <MapPin className="mr-1 h-4 w-4" /> Find
          </Button>
        </div>
        {facts.lat !== undefined && facts.lng !== undefined && (
          <p>
            Located at {facts.lat.toFixed(5)}, {facts.lng.toFixed(5)}.{" "}
            <a className="underline" target="_blank" rel="noopener noreferrer" href={`https://www.openstreetmap.org/?mlat=${facts.lat}&mlon=${facts.lng}#map=18/${facts.lat}/${facts.lng}`}>
              Open the map
            </a>{" "}
            or{" "}
            <a className="underline" target="_blank" rel="noopener noreferrer" href={`https://www.google.com/maps/search/laundromat/@${facts.lat},${facts.lng},14z`}>
              see laundromats nearby
            </a>
            .
          </p>
        )}
        <p className="text-muted-foreground">
          {known} of {FACT_FIELDS.length} facts confirmed. Record what you have verified and where to check the rest.
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          {FACT_FIELDS.map(([key, label, source]) => (
            <label key={key} className="block space-y-1 text-xs">
              <span className="font-medium">{label}</span>
              <Input value={String(facts[key] ?? "")} maxLength={80} placeholder={`Ask: ${source}`} onChange={(e) => setFacts({ ...facts, [key]: e.target.value })} />
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={useForPlan}>
            Use width and depth on the floor plan
          </Button>
          <Button variant="ghost" onClick={() => setFacts(BLANK)}>
            Clear
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
