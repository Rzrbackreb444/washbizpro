import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import {
  ArrowDown, ArrowUp, Download, Image as ImageIcon, Layers, Lock, Maximize, Palette, QrCode, Settings, Square, Trash2, Type, Unlock,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { BANNER_SIZES, layoutText, nextZ, type BannerDesign, type BannerElement, type BannerSize } from "@shared/banner";

/**
 * Ad Studio: drag text, shapes, your logo and a QR code onto a banner, sign or
 * social post, then download it as a full-size PNG. The screen preview and the
 * download are drawn from the same layout, so they match.
 */

export interface StoreFacts {
  name?: string;
  phone?: string | null;
  pricePerLb?: number;
  siteUrl?: string;
}

const FONTS = ["Inter", "Bebas Neue", "Georgia", "Arial", "Courier New"];
const storageKey = (size: BannerSize) => `wbp-banner-${size}`;

function blank(size: BannerSize): BannerDesign {
  const s = BANNER_SIZES[size];
  return { id: `banner-${size}`, width: s.width, height: s.height, bgColor: "#1a365d", elements: [], template: size };
}

function load(size: BannerSize): BannerDesign {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(size)) || "null");
    return saved && Array.isArray(saved.elements) ? saved : blank(size);
  } catch {
    return blank(size);
  }
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("An image could not be read"));
    img.src = src;
  });

/** Draw the design at its real size. */
export async function renderBanner(design: BannerDesign): Promise<HTMLCanvasElement> {
  await document.fonts?.ready;
  const canvas = document.createElement("canvas");
  canvas.width = design.width;
  canvas.height = design.height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = design.bgColor;
  ctx.fillRect(0, 0, design.width, design.height);
  for (const el of [...design.elements].sort((a, b) => a.zIndex - b.zIndex)) {
    if (el.type === "shape") {
      ctx.fillStyle = el.color || "#17b3a6";
      ctx.fillRect(el.x, el.y, el.width, el.height);
    } else if (el.type === "text") {
      const size = el.fontSize || 32;
      ctx.font = `${el.bold ? 700 : 400} ${size}px "${el.fontFamily || "Inter"}", sans-serif`;
      ctx.fillStyle = el.color || "#ffffff";
      ctx.textBaseline = "middle";
      ctx.textAlign = el.align || "left";
      const x = el.align === "center" ? el.x + el.width / 2 : el.align === "right" ? el.x + el.width : el.x;
      layoutText(el.content, el.width, (t) => ctx.measureText(t).width).forEach((line, i) => ctx.fillText(line, x, el.y + size * 1.2 * (i + 0.5)));
    } else {
      const src = el.type === "qr" ? await QRCode.toDataURL(el.content, { margin: 2, width: Math.round(el.width * 2) }) : el.content;
      const img = await loadImage(src);
      ctx.drawImage(img, el.x, el.y, el.width, el.width * (img.height / img.width));
    }
  }
  return canvas;
}

export function CanvasBannerEditor({
  templateType = "horizontal",
  facts = {},
  onSave,
}: {
  templateType?: BannerSize;
  facts?: StoreFacts;
  onSave?: (design: BannerDesign) => void;
}) {
  const { toast } = useToast();
  const [size, setSize] = useState<BannerSize>(templateType);
  const [design, setDesign] = useState<BannerDesign>(() => load(templateType));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preview, setPreview] = useState("");
  const [scale, setScale] = useState(0.5);
  const holder = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const selected = design.elements.find((e) => e.id === selectedId) || null;

  // Fit the canvas to whatever room there is, on a phone or a desk.
  useEffect(() => {
    const fit = () => {
      const room = holder.current?.clientWidth || 600;
      setScale(Math.min(1, room / design.width, (window.innerHeight * 0.7) / design.height));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [design.width, design.height]);

  useEffect(() => {
    let stale = false;
    renderBanner(design)
      .then((c) => !stale && setPreview(c.toDataURL("image/png")))
      .catch((e) => toast({ title: "Preview problem", description: e.message, variant: "destructive" }));
    try {
      localStorage.setItem(storageKey(design.template), JSON.stringify(design));
    } catch {
      /* a very large logo may not fit in browser storage; the design still works until closed */
    }
    return () => {
      stale = true;
    };
  }, [design, toast]);

  const switchSize = (next: BannerSize) => {
    setSize(next);
    setDesign(load(next));
    setSelectedId(null);
  };

  const add = (partial: Partial<BannerElement> & Pick<BannerElement, "type" | "content">) => {
    const unit = design.width / 20;
    const el: BannerElement = {
      id: `${partial.type}-${Date.now()}`,
      x: unit,
      y: design.height * 0.1 + (design.elements.length % 5) * unit,
      width: partial.type === "text" ? design.width * 0.75 : Math.min(design.width, design.height) * 0.35,
      height: partial.type === "shape" ? design.height * 0.15 : 0,
      fontSize: Math.round(Math.max(24, design.width / 22)),
      color: partial.type === "shape" ? "#17b3a6" : "#ffffff",
      fontFamily: "Inter",
      bold: true,
      align: "left",
      zIndex: nextZ(design.elements),
      isLocked: false,
      ...partial,
    };
    setDesign((d) => ({ ...d, elements: [...d.elements, el] }));
    setSelectedId(el.id);
  };

  const update = (id: string, patch: Partial<BannerElement>) =>
    setDesign((d) => ({ ...d, elements: d.elements.map((el) => (el.id === id ? { ...el, ...patch } : el)) }));

  const restack = (id: string, by: -1 | 1) => {
    const sorted = [...design.elements].sort((a, b) => a.zIndex - b.zIndex);
    const i = sorted.findIndex((e) => e.id === id);
    const j = i + by;
    if (j < 0 || j >= sorted.length) return;
    [sorted[i], sorted[j]] = [sorted[j], sorted[i]];
    setDesign((d) => ({ ...d, elements: sorted.map((e, z) => ({ ...e, zIndex: z })) }));
  };

  const upload = (f: File | undefined) => {
    if (!f) return;
    if (f.size > 4_000_000) return toast({ title: "Use an image under 4 MB", variant: "destructive" });
    const reader = new FileReader();
    reader.onload = () => add({ type: "logo", content: String(reader.result) });
    reader.readAsDataURL(f);
  };

  const download = async () => {
    try {
      const canvas = await renderBanner(design);
      canvas.toBlob((blob) => {
        if (!blob) return toast({ title: "Could not create the image", variant: "destructive" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `${(facts.name || "banner").replace(/[^a-z0-9]+/gi, "-")}-${design.width}x${design.height}.png`;
        a.click();
        URL.revokeObjectURL(a.href);
        onSave?.(design);
      }, "image/png");
    } catch (e: any) {
      toast({ title: "Export failed", description: e.message, variant: "destructive" });
    }
  };

  const point = (e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).closest("[data-stage]")!.getBoundingClientRect();
    return { x: (e.clientX - rect.left) / scale, y: (e.clientY - rect.top) / scale };
  };

  const boxHeight = (el: BannerElement) =>
    el.type === "shape" ? el.height : el.type === "text" ? (el.fontSize || 32) * 1.2 * Math.max(1, el.content.split("\n").length) : el.width;

  return (
    <div className="flex flex-col lg:flex-row gap-4">
      <Card className="w-full lg:w-80 shrink-0 border-t-4 border-t-blue-600">
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Settings className="w-5 h-5 text-blue-400" />
            Ad Studio
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <select className="w-full border rounded-md px-3 h-10 text-sm bg-card" value={size} onChange={(e) => switchSize(e.target.value as BannerSize)} aria-label="Size">
            {Object.entries(BANNER_SIZES).map(([key, s]) => (
              <option key={key} value={key}>
                {s.name}
              </option>
            ))}
          </select>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" size="sm" onClick={() => add({ type: "text", content: "New message" })}>
              <Type className="mr-2 h-4 w-4" /> Text
            </Button>
            <Button variant="outline" size="sm" onClick={() => file.current?.click()}>
              <ImageIcon className="mr-2 h-4 w-4" /> Logo
            </Button>
            <Button variant="outline" size="sm" onClick={() => add({ type: "shape", content: "", x: 0, width: design.width })}>
              <Square className="mr-2 h-4 w-4" /> Band
            </Button>
            <Button variant="outline" size="sm" disabled={!facts.siteUrl} onClick={() => add({ type: "qr", content: facts.siteUrl! })}>
              <QrCode className="mr-2 h-4 w-4" /> QR code
            </Button>
          </div>
          <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => upload(e.target.files?.[0])} />
          <div className="flex flex-wrap gap-1">
            {facts.name && (
              <Button size="sm" variant="secondary" onClick={() => add({ type: "text", content: facts.name! })}>
                + Store name
              </Button>
            )}
            {facts.pricePerLb ? (
              <Button size="sm" variant="secondary" onClick={() => add({ type: "text", content: `Wash & Fold $${facts.pricePerLb!.toFixed(2)}/lb` })}>
                + Price
              </Button>
            ) : null}
            {facts.phone && (
              <Button size="sm" variant="secondary" onClick={() => add({ type: "text", content: facts.phone! })}>
                + Phone
              </Button>
            )}
          </div>

          <Tabs defaultValue="styles">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="styles">
                <Palette className="w-4 h-4 mr-2" /> Style
              </TabsTrigger>
              <TabsTrigger value="layers">
                <Layers className="w-4 h-4 mr-2" /> Layers
              </TabsTrigger>
            </TabsList>
            <TabsContent value="styles" className="space-y-3 pt-3">
              <div className="space-y-1">
                <Label>Background</Label>
                <Input type="color" value={design.bgColor} onChange={(e) => setDesign({ ...design, bgColor: e.target.value })} className="w-16 p-1" />
              </div>
              {selected && (
                <div className="space-y-3 border-t pt-3">
                  {selected.type === "text" && (
                    <>
                      <textarea
                        className="w-full border rounded-md p-2 text-sm"
                        rows={2}
                        value={selected.content}
                        onChange={(e) => update(selected.id, { content: e.target.value })}
                        aria-label="Text"
                      />
                      <label className="block text-xs">
                        Font size {selected.fontSize}px
                        <input type="range" className="w-full" min={12} max={240} value={selected.fontSize || 32} onChange={(e) => update(selected.id, { fontSize: Number(e.target.value) })} />
                      </label>
                      <div className="flex gap-2">
                        <select className="flex-1 border rounded-md px-2 h-9 text-sm bg-card" value={selected.fontFamily} onChange={(e) => update(selected.id, { fontFamily: e.target.value })} aria-label="Font">
                          {FONTS.map((f) => (
                            <option key={f}>{f}</option>
                          ))}
                        </select>
                        <Button size="sm" variant={selected.bold ? "default" : "outline"} onClick={() => update(selected.id, { bold: !selected.bold })}>
                          B
                        </Button>
                        <select className="border rounded-md px-2 h-9 text-sm bg-card" value={selected.align} onChange={(e) => update(selected.id, { align: e.target.value as BannerElement["align"] })} aria-label="Alignment">
                          <option value="left">Left</option>
                          <option value="center">Center</option>
                          <option value="right">Right</option>
                        </select>
                      </div>
                    </>
                  )}
                  {(selected.type === "text" || selected.type === "shape") && (
                    <label className="flex items-center gap-2 text-xs">
                      Color
                      <Input type="color" value={selected.color} onChange={(e) => update(selected.id, { color: e.target.value })} className="w-16 p-1" />
                    </label>
                  )}
                  <label className="block text-xs">
                    Width {Math.round(selected.width)}px
                    <input type="range" className="w-full" min={40} max={design.width} value={selected.width} onChange={(e) => update(selected.id, { width: Number(e.target.value) })} />
                  </label>
                  {selected.type === "shape" && (
                    <label className="block text-xs">
                      Height {Math.round(selected.height)}px
                      <input type="range" className="w-full" min={10} max={design.height} value={selected.height} onChange={(e) => update(selected.id, { height: Number(e.target.value) })} />
                    </label>
                  )}
                </div>
              )}
            </TabsContent>
            <TabsContent value="layers" className="space-y-2 pt-3">
              {[...design.elements]
                .sort((a, b) => b.zIndex - a.zIndex)
                .map((el) => (
                  <div key={el.id} className={`flex items-center gap-1 p-2 rounded border ${selectedId === el.id ? "bg-blue-500/10 border-blue-500/30" : "bg-card"}`}>
                    <button className="flex-1 text-left text-xs truncate font-medium" onClick={() => setSelectedId(el.id)}>
                      {el.type === "text" ? el.content : el.type === "qr" ? "QR code" : el.type === "logo" ? "Image" : "Band"}
                    </button>
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => restack(el.id, 1)} aria-label="Bring forward">
                      <ArrowUp className="h-3 w-3" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => restack(el.id, -1)} aria-label="Send back">
                      <ArrowDown className="h-3 w-3" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => update(el.id, { isLocked: !el.isLocked })} aria-label={el.isLocked ? "Unlock element" : "Lock element"}>
                      {el.isLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3 text-slate-400" />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-red-500"
                      onClick={() => {
                        setDesign((d) => ({ ...d, elements: d.elements.filter((x) => x.id !== el.id) }));
                        setSelectedId(null);
                      }}
                      aria-label="Delete element"
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                ))}
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      <div ref={holder} className="flex-1 min-w-0 flex flex-col items-center gap-3 p-3 bg-muted rounded-xl">
        <Badge variant="secondary" className="self-start bg-card/80">
          <Maximize className="w-3 h-3 mr-1" /> {design.width}x{design.height}
        </Badge>
        <div
          data-stage
          className="relative shadow-2xl touch-none select-none"
          style={{ width: design.width * scale, height: design.height * scale }}
          onPointerDown={() => setSelectedId(null)}
          onPointerUp={() => (drag.current = null)}
          onPointerLeave={() => (drag.current = null)}
        >
          {preview && <img src={preview} alt="Banner preview" className="w-full h-full" draggable={false} />}
          {[...design.elements]
            .sort((a, b) => a.zIndex - b.zIndex)
            .map((el) => (
              <div
                key={el.id}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelectedId(el.id);
                  if (el.isLocked) return;
                  const p = point(e);
                  drag.current = { id: el.id, dx: p.x - el.x, dy: p.y - el.y };
                }}
                onPointerMove={(e) => {
                  if (drag.current?.id !== el.id) return;
                  const p = point(e);
                  update(el.id, { x: Math.round(p.x - drag.current.dx), y: Math.round(p.y - drag.current.dy) });
                }}
                onPointerUp={() => (drag.current = null)}
                className={`absolute border-2 ${el.isLocked ? "cursor-default" : "cursor-move"} ${selectedId === el.id ? "border-blue-400" : "border-transparent hover:border-blue-500/30"}`}
                style={{ left: el.x * scale, top: el.y * scale, width: el.width * scale, height: boxHeight(el) * scale, zIndex: el.zIndex + 1 }}
              />
            ))}
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button className="bg-blue-600 hover:bg-blue-700" onClick={download}>
            <Download className="mr-2 h-4 w-4" /> Download PNG
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setDesign(blank(size));
              setSelectedId(null);
            }}
          >
            Clear canvas
          </Button>
        </div>
      </div>
    </div>
  );
}
