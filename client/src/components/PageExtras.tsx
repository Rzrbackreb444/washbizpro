import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { CheckCircle2, Circle, GripVertical, ImagePlus, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import { shrink } from "@/lib/shrink-image";
import { SECTIONS } from "@shared/site";
import { BLOCK_TYPES, newBlock, seoScore, type PageBlock, type SeoSettings, type SignupSettings } from "@shared/storefront-extras";

interface Props {
  config: any;
  laundromatId?: string;
  onChange: (patch: Record<string, unknown>) => void;
  onPublish: () => void;
  publishing: boolean;
  facts: { name: string; city?: string | null; phone?: string | null; pricePerLb: number };
}

function BlockEditor({ block, onChange, onRemove, upload }: { block: PageBlock; onChange: (b: PageBlock) => void; onRemove: () => void; upload: (f: File) => Promise<string | null> }) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: block.id });
  const label = BLOCK_TYPES.find((t) => t.type === block.type)!.label;
  const quotes = block.type === "testimonials";
  const item = (at: number, key: "title" | "body", value: string) => onChange({ ...block, items: block.items.map((x, i) => (i === at ? { ...x, [key]: value } : x)) });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className="space-y-2 rounded-lg border bg-white p-3">
      <div className="flex items-center gap-2">
        <button type="button" className="cursor-grab touch-none p-1" aria-label={`Move ${label} block`} {...attributes} {...listeners}>
          <GripVertical className="h-4 w-4" />
        </button>
        <p className="flex-1 text-sm font-semibold">{label}</p>
        <Button size="icon" variant="ghost" aria-label={`Remove ${label} block`} onClick={onRemove}>
          <Trash2 className="h-4 w-4 text-destructive" />
        </Button>
      </div>
      <Input value={block.title} maxLength={90} placeholder="Heading" onChange={(e) => onChange({ ...block, title: e.target.value })} />
      <Textarea value={block.body} maxLength={1500} rows={3} placeholder="Text" onChange={(e) => onChange({ ...block, body: e.target.value })} />
      <label className="flex flex-wrap items-center gap-2 text-sm">
        Show it
        <select
          className="h-9 rounded-md border bg-background px-2"
          aria-label={`Where the ${label} block shows`}
          value={block.place}
          onChange={(e) => onChange({ ...block, place: e.target.value as PageBlock["place"] })}
        >
          <option value="">with my other blocks</option>
          <option value="top">at the very top</option>
          {SECTIONS.filter((x) => x.id !== "custom").map((x) => (
            <option key={x.id} value={x.id}>
              after {x.label}
            </option>
          ))}
        </select>
        {block.type === "image" && (
          <select
            className="h-9 rounded-md border bg-background px-2"
            aria-label="Picture layout"
            value={block.layout}
            onChange={(e) => onChange({ ...block, layout: e.target.value as PageBlock["layout"] })}
          >
            <option value="wide">full width</option>
            <option value="left">picture on the left</option>
            <option value="right">picture on the right</option>
          </select>
        )}
      </label>
      {(block.type === "features" || quotes) && (
        <div className="space-y-2">
          {quotes && <p className="text-xs text-amber-800">Use only words real customers gave you, with their permission. Made-up reviews break FTC rules.</p>}
          {block.items.map((x, at) => (
            <div key={at} className="grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
              <Input value={x.title} maxLength={80} placeholder={quotes ? "Customer name" : "Card title"} onChange={(e) => item(at, "title", e.target.value)} />
              <Input value={x.body} maxLength={400} placeholder={quotes ? "What they said" : "Card text"} onChange={(e) => item(at, "body", e.target.value)} />
              <Button size="icon" variant="ghost" aria-label="Remove card" onClick={() => onChange({ ...block, items: block.items.filter((_, i) => i !== at) })}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          {block.items.length < 8 && (
            <Button size="sm" variant="outline" onClick={() => onChange({ ...block, items: [...block.items, { title: "", body: "" }] })}>
              <Plus className="mr-1 h-4 w-4" /> Add {quotes ? "quote" : "card"}
            </Button>
          )}
        </div>
      )}
      {(block.type === "gallery" || block.type === "image") && (
        <div className="space-y-2">
          {block.images.map((src, at) => (
            <div key={src} className="flex items-center gap-2">
              <img src={src} alt="" className="h-16 w-16 rounded object-cover" />
              <Input
                value={block.imageAlts?.[at] || ""}
                maxLength={160}
                placeholder="Alt text: say what is in the picture"
                aria-label={`Alt text for picture ${at + 1}`}
                onChange={(e) => onChange({ ...block, imageAlts: block.images.map((_, i) => (i === at ? e.target.value : block.imageAlts?.[i] || "")) })}
              />
              <Button
                size="icon"
                variant="ghost"
                aria-label="Remove picture"
                onClick={() => onChange({ ...block, images: block.images.filter((_, i) => i !== at), imageAlts: (block.imageAlts || []).filter((_, i) => i !== at) })}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          {block.images.length < (block.type === "image" ? 1 : 8) && (
            <label className="flex h-16 w-16 cursor-pointer items-center justify-center rounded border border-dashed">
              <ImagePlus className="h-5 w-5" />
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                aria-label="Add a picture"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  const url = await upload(file);
                  if (url) onChange({ ...block, images: [...block.images, url] });
                }}
              />
            </label>
          )}
        </div>
      )}
      {block.type === "cta" && (
        <div className="grid gap-2 sm:grid-cols-2">
          <Input value={block.buttonText} maxLength={40} placeholder="Button words" onChange={(e) => onChange({ ...block, buttonText: e.target.value })} />
          <Input value={block.buttonUrl} placeholder="https://, tel: or /page" onChange={(e) => onChange({ ...block, buttonUrl: e.target.value })} />
        </div>
      )}
    </div>
  );
}

export default function PageExtras({ config, laundromatId, onChange, onPublish, publishing, facts }: Props) {
  const { toast } = useToast();
  const blocks: PageBlock[] = config.blocks || [];
  const seo: SeoSettings = config.seo || { title: "", description: "", imageUrl: "" };
  const signup: SignupSettings = config.signup || { mode: "off", headline: "", offer: "" };
  const chatOn = !!config.chat?.enabled;
  const [uploading, setUploading] = useState(false);
  const query = laundromatId ? `?laundromatId=${encodeURIComponent(laundromatId)}` : "";
  const inbox = useQuery<any>({ queryKey: [`/api/website/chat-messages${query}`], queryFn: getQueryFn({ on401: "returnNull" }), retry: false });

  const upload = async (file: File) => {
    setUploading(true);
    try {
      const res = await apiRequest("POST", "/api/website/images", { dataUrl: await shrink(file), laundromatId });
      return (await res.json()).url as string;
    } catch (error) {
      toast({ title: "Upload failed", description: (error as Error).message, variant: "destructive" });
      return null;
    } finally {
      setUploading(false);
    }
  };

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const { score, checks } = seoScore({
    seo,
    phone: facts.phone,
    hours: config.hoursDisplay,
    zips: (config.serviceZipCodes || []).length,
    faqs: (config.customFaqs || []).length,
    blocks: blocks.filter((b) => b.title || b.body).length,
  });
  const suggest = () => {
    const where = facts.city ? ` in ${facts.city}` : "";
    onChange({
      seo: {
        ...seo,
        title: `${facts.name}: Laundry and Wash & Fold${where}`.slice(0, 60),
        description: `${facts.name} offers wash and fold${where} at $${facts.pricePerLb.toFixed(2)} per pound. See prices, hours and start your order online.`.slice(0, 160),
      },
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={onPublish} disabled={publishing || uploading}>
          {publishing ? "Publishing…" : uploading ? "Uploading…" : "Save & Publish"}
        </Button>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Page blocks</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">Drag to reorder. Where the whole group sits on the page is set under Layout & Preview.</p>
          <div className="flex flex-wrap gap-2">
            {BLOCK_TYPES.map((t) => (
              <Button key={t.type} size="sm" variant="outline" disabled={blocks.length >= 12} onClick={() => onChange({ blocks: [...blocks, newBlock(t.type, `b${Date.now().toString(36)}`)] })}>
                <Plus className="mr-1 h-4 w-4" /> {t.label}
              </Button>
            ))}
          </div>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={({ active, over }) => {
              if (!over || active.id === over.id) return;
              const ids = blocks.map((b) => b.id);
              onChange({ blocks: arrayMove(blocks, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))) });
            }}
          >
            <SortableContext items={blocks.map((b) => b.id)} strategy={verticalListSortingStrategy}>
              {blocks.map((b) => (
                <BlockEditor
                  key={b.id}
                  block={b}
                  upload={upload}
                  onChange={(next) => onChange({ blocks: blocks.map((x) => (x.id === b.id ? next : x)) })}
                  onRemove={() => onChange({ blocks: blocks.filter((x) => x.id !== b.id) })}
                />
              ))}
            </SortableContext>
          </DndContext>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center justify-between text-base">
            Search and link previews <span className="text-2xl font-bold">{score}/100</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <Input value={seo.title} maxLength={70} placeholder="Page title" aria-label="Page title" onChange={(e) => onChange({ seo: { ...seo, title: e.target.value } })} />
          <Textarea value={seo.description} maxLength={200} rows={2} placeholder="Description" aria-label="Description" onChange={(e) => onChange({ seo: { ...seo, description: e.target.value } })} />
          <div className="flex gap-2">
            <Input value={seo.imageUrl} placeholder="Share picture (upload or https link)" aria-label="Share picture" onChange={(e) => onChange({ seo: { ...seo, imageUrl: e.target.value } })} />
            <label className="flex cursor-pointer items-center rounded-md border px-3">
              <ImagePlus className="h-4 w-4" />
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                aria-label="Upload share picture"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  const url = file ? await upload(file) : null;
                  if (url) onChange({ seo: { ...seo, imageUrl: url } });
                }}
              />
            </label>
          </div>
          <Button size="sm" variant="outline" onClick={suggest}>
            Write them from my store facts
          </Button>
          <div className="rounded-lg border p-3">
            <p className="truncate text-lg text-blue-700">{seo.title || facts.name}</p>
            <p className="text-muted-foreground">{seo.description || "Add a description to control what people read."}</p>
          </div>
          <div className="grid gap-1 sm:grid-cols-2">
            {checks.map((c) => (
              <p key={c.label} className="flex items-center gap-2">
                {c.ok ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <Circle className="h-4 w-4 text-muted-foreground" />} {c.label}
              </p>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">This is a checklist score. It does not predict where you rank.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Email sign-up prompt</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="flex gap-2">
            {(["off", "banner", "popup"] as const).map((mode) => (
              <Button key={mode} size="sm" variant={signup.mode === mode ? "default" : "outline"} onClick={() => onChange({ signup: { ...signup, mode } })}>
                {mode === "off" ? "Off" : mode === "banner" ? "Bottom bar" : "Pop-up"}
              </Button>
            ))}
          </div>
          <Input value={signup.headline} maxLength={80} placeholder="Headline" aria-label="Sign-up headline" onChange={(e) => onChange({ signup: { ...signup, headline: e.target.value } })} />
          <Input value={signup.offer} maxLength={160} placeholder="Offer, only if you will honor it" aria-label="Sign-up offer" onChange={(e) => onChange({ signup: { ...signup, offer: e.target.value } })} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center justify-between text-base">
            Store chat <Switch checked={chatOn} onCheckedChange={(v) => onChange({ chat: { enabled: v } })} aria-label="Turn store chat on" />
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p className="text-muted-foreground">Answers prices, hours, pickup and your FAQs from your settings. Anything else becomes a note for you here.</p>
          {(inbox.data?.messages || []).map((m: any) => (
            <div key={m.id} className="flex items-start gap-2 rounded-md border p-2">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{m.contact}</p>
                <p>{m.message}</p>
                <p className="text-xs text-muted-foreground">{new Date(m.createdAt).toLocaleString()}</p>
              </div>
              <Button
                size="icon"
                variant="ghost"
                aria-label="Delete note"
                onClick={async () => {
                  await apiRequest("DELETE", `/api/website/chat-messages/${m.id}${query}`);
                  queryClient.invalidateQueries({ queryKey: [`/api/website/chat-messages${query}`] });
                }}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
