import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Circle, ExternalLink, FileText, ImagePlus, LayoutTemplate, Plus, Search, Sparkles, Trash2, TrendingUp } from "lucide-react";
import AppHeader from "@/components/AppHeader";
import RankTracker from "@/components/RankTracker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import { shrink } from "@/lib/shrink-image";
import { cleanContent, LIMITS, seoChecks, slugify, wordCount, type ContentFields, type ContentKind, type ContentPage } from "@shared/content";

type Draft = ContentFields & { id?: string };
interface Studio {
  laundromatId: string;
  storeName: string;
  site: string;
  items: ContentPage[];
  team: Array<{ role: string; job: string; provider: string | null }>;
}

const blank = (kind: ContentKind, publishAt = ""): Draft => ({ ...cleanContent({ kind }), publishAt });
const two = (n: number) => String(n).padStart(2, "0");
const dayKey = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
/** ISO time to the value a datetime-local field wants, in the owner's own time zone. */
const localInput = (iso: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  return `${dayKey(d)}T${two(d.getHours())}:${two(d.getMinutes())}`;
};
const whenOf = (p: ContentPage) => p.publishAt || (p.status === "published" ? p.createdAt : "");
const pathOf = (site: string, p: { kind: ContentKind; slug: string }) => `${site}/${p.kind === "post" ? "blog" : "p"}/${p.slug}`;
const statusLabel = (p: ContentPage) =>
  p.status === "published" ? "Live" : p.status === "scheduled" ? (Date.parse(p.publishAt) <= Date.now() ? "Live" : "Scheduled") : "Draft";

export default function ContentStudio() {
  const { toast } = useToast();
  const { data, isLoading, error } = useQuery<Studio | null>({ queryKey: ["/api/content"], queryFn: getQueryFn({ on401: "returnNull" }), retry: false });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tab, setTab] = useState("post");

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/content"] });

  async function save(next: Draft, note: string): Promise<boolean> {
    try {
      const res = await apiRequest(next.id ? "PUT" : "POST", next.id ? `/api/content/${next.id}` : "/api/content", { laundromatId: data!.laundromatId, page: next });
      const { item } = await res.json();
      setDraft((current) => (current ? { ...item } : current));
      toast({ title: note });
      refresh();
      return true;
    } catch (e) {
      toast({ title: "Not saved", description: (e as Error).message, variant: "destructive" });
      return false;
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <AppHeader surface="content" />
      <main className="mx-auto max-w-7xl space-y-4 p-4">
        {isLoading && <p>Loading your pages…</p>}
        {!isLoading && !data && (
          <Card>
            <CardContent className="p-6">{error ? (error as Error).message : "Only the store's owner or a manager can manage its pages."}</CardContent>
          </Card>
        )}
        {data && draft && <Editor studio={data} draft={draft} setDraft={setDraft} save={save} />}
        {data && !draft && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-2xl font-bold">Content Studio</h1>
                <p className="text-sm text-muted-foreground">Blog posts, landing pages and the publishing calendar for {data.storeName}.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setDraft(blank("post"))}>
                  <Plus className="mr-1 h-4 w-4" /> New post
                </Button>
                <Button variant="outline" onClick={() => setDraft(blank("page"))}>
                  <Plus className="mr-1 h-4 w-4" /> New landing page
                </Button>
                <Button variant="ghost" asChild>
                  <a href={`${data.site}/blog`} target="_blank" rel="noreferrer">
                    <ExternalLink className="mr-1 h-4 w-4" /> View blog
                  </a>
                </Button>
              </div>
            </div>
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList>
                <TabsTrigger value="post">
                  <FileText className="mr-1 h-4 w-4" /> Posts
                </TabsTrigger>
                <TabsTrigger value="page">
                  <LayoutTemplate className="mr-1 h-4 w-4" /> Landing pages
                </TabsTrigger>
                <TabsTrigger value="ranks">
                  <TrendingUp className="mr-1 h-4 w-4" /> Rankings
                </TabsTrigger>
                <TabsTrigger value="calendar">
                  <CalendarDays className="mr-1 h-4 w-4" /> Calendar
                </TabsTrigger>
              </TabsList>
              {(["post", "page"] as const).map((kind) => (
                <TabsContent key={kind} value={kind}>
                  <List items={data.items.filter((p) => p.kind === kind)} site={data.site} open={setDraft} />
                </TabsContent>
              ))}
              <TabsContent value="ranks">
                <RankTracker onWrite={(phrase) => setDraft({ ...blank("post"), keyword: phrase })} />
              </TabsContent>
              <TabsContent value="calendar">
                <Calendar items={data.items} open={setDraft} move={(p, at) => save({ ...p, status: p.status === "draft" ? "draft" : "scheduled", publishAt: at }, "Moved")} />
              </TabsContent>
            </Tabs>
          </>
        )}
      </main>
    </div>
  );
}

function List({ items, site, open }: { items: ContentPage[]; site: string; open: (d: Draft) => void }) {
  if (!items.length) return <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">Nothing here yet. Start one above.</p>;
  return (
    <div className="space-y-2">
      {items.map((p) => {
        const { score } = seoChecks(p);
        const label = statusLabel(p);
        return (
          <div key={p.id} className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3">
            {p.imageUrl ? <img src={p.imageUrl} alt="" className="h-14 w-20 rounded object-cover" /> : <div className="h-14 w-20 rounded border border-dashed" />}
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => open({ ...p })}>
              <p className="truncate font-semibold">{p.title}</p>
              <p className="truncate text-xs text-muted-foreground">
                {pathOf(site, p)}
                {whenOf(p) ? ` · ${new Date(whenOf(p)).toLocaleString()}` : ""}
              </p>
            </button>
            <Badge variant="outline">{score}/100</Badge>
            <Badge variant={label === "Live" ? "default" : "secondary"}>{label}</Badge>
            {label === "Live" && (
              <a href={pathOf(site, p)} target="_blank" rel="noreferrer" aria-label={`View ${p.title}`}>
                <ExternalLink className="h-4 w-4" />
              </a>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Calendar({ items, open, move }: { items: ContentPage[]; open: (d: Draft) => void; move: (p: ContentPage, iso: string) => void }) {
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const first = new Date(month.getFullYear(), month.getMonth(), 1 - month.getDay());
  const weeks = Math.ceil((month.getDay() + new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
  const step = (by: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + by, 1));
  const unplanned = items.filter((p) => !whenOf(p));
  /** 9 in the morning unless the piece already has a time of day. */
  const at = (day: Date, p?: ContentPage) => {
    const old = p?.publishAt ? new Date(p.publishAt) : null;
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), old ? old.getHours() : 9, old ? old.getMinutes() : 0).toISOString();
  };
  const chip = (p: ContentPage) => (
    <button
      key={p.id}
      type="button"
      draggable={statusLabel(p) !== "Live"}
      onDragStart={(e) => e.dataTransfer.setData("text/plain", p.id)}
      onClick={(e) => {
        e.stopPropagation();
        open({ ...p });
      }}
      className={`block w-full truncate rounded border px-1 py-0.5 text-left text-xs ${statusLabel(p) === "Live" ? "border-primary bg-primary/15" : "bg-muted"}`}
      title={`${p.title} (${statusLabel(p)})`}
    >
      {p.title}
    </button>
  );

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</CardTitle>
        <div className="flex gap-1">
          <Button size="icon" variant="outline" aria-label="Previous month" onClick={() => step(-1)}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button size="icon" variant="outline" aria-label="Next month" onClick={() => step(1)}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">Click a day to plan something. Drag a piece to move it.</p>
        <div className="overflow-x-auto">
          <div className="grid min-w-[44rem] grid-cols-7 gap-1">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
              <p key={d} className="text-center text-xs font-semibold text-muted-foreground">
                {d}
              </p>
            ))}
            {days.map((day) => (
              <div
                key={dayKey(day)}
                data-testid={`day-${dayKey(day)}`}
                onClick={() => open(blank("post", at(day)))}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const p = items.find((x) => x.id === e.dataTransfer.getData("text/plain"));
                  if (p) move(p, at(day, p));
                }}
                className={`min-h-24 cursor-pointer space-y-1 rounded border p-1 ${day.getMonth() === month.getMonth() ? "" : "opacity-40"} ${dayKey(day) === dayKey(new Date()) ? "border-primary" : ""}`}
              >
                <p className="text-xs">{day.getDate()}</p>
                {items.filter((p) => whenOf(p) && dayKey(new Date(whenOf(p))) === dayKey(day)).map(chip)}
              </div>
            ))}
          </div>
        </div>
        {unplanned.length > 0 && (
          <div>
            <p className="mb-1 text-sm font-semibold">Not on the calendar yet</p>
            <div className="grid gap-1 sm:grid-cols-3">{unplanned.map(chip)}</div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Field({ label, count, limit, children }: { label: string; count?: number; limit?: number; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="flex justify-between text-xs font-semibold text-muted-foreground">
        {label}
        {limit !== undefined && (
          <span className={count! > limit ? "text-destructive" : ""}>
            {count}/{limit}
          </span>
        )}
      </span>
      {children}
    </label>
  );
}

function Editor({ studio, draft, setDraft, save }: { studio: Studio; draft: Draft; setDraft: (d: Draft | null) => void; save: (d: Draft, note: string) => Promise<boolean> }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState("");
  const [notes, setNotes] = useState("");
  const [research, setResearch] = useState<{ text: string; sources: Array<{ title: string; url: string }>; by: string } | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [imageIdea, setImageIdea] = useState("");

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const path = pathOf(studio.site, { kind: draft.kind, slug: draft.slug || slugify(draft.title) || "your-page" });
  const url = `${window.location.origin}${path}`;
  const { score, checks } = seoChecks(draft);
  const topic = draft.keyword || draft.title;

  async function upload(file: File): Promise<string | null> {
    setBusy("upload");
    try {
      const res = await apiRequest("POST", "/api/website/images", { dataUrl: await shrink(file), laundromatId: studio.laundromatId });
      return (await res.json()).url as string;
    } catch (e) {
      toast({ title: "Upload failed", description: (e as Error).message, variant: "destructive" });
      return null;
    } finally {
      setBusy("");
    }
  }

  async function ai(job: "research" | "draft") {
    if (!topic) return toast({ title: "Type a target phrase or title first" });
    if (job === "draft" && draft.body && !window.confirm("Replace what is written here with a new AI draft?")) return;
    setBusy(job);
    try {
      const res = await apiRequest("POST", `/api/content/ai/${job}`, { laundromatId: studio.laundromatId, topic, notes, kind: draft.kind, research: research?.text });
      const out = await res.json();
      if (job === "research") setResearch({ text: out.research, sources: out.sources || [], by: out.by });
      else {
        const d = out.draft as ContentFields;
        setDraft({ ...d, id: draft.id, keyword: d.keyword || draft.keyword, imageUrl: draft.imageUrl, imageAlt: draft.imageAlt || d.imageAlt, publishAt: draft.publishAt, status: draft.status, slug: draft.id ? draft.slug : d.slug });
        setWarnings(out.warnings || []);
        setImageIdea(out.imageIdea || "");
        toast({ title: `Draft written by ${out.by.join(" then ")}`, description: "Read every line before you publish." });
      }
    } catch (e) {
      toast({ title: "The AI team could not do that", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy("");
    }
  }

  async function writeListing() {
    if (!topic) return toast({ title: "Type a target phrase or title first" });
    setBusy("seo");
    try {
      const res = await apiRequest("POST", "/api/content/ai/seo", { laundromatId: studio.laundromatId, topic, body: draft.body });
      const { listing, by } = await res.json();
      // A page that is already saved keeps its address, so old links keep working.
      set({ metaTitle: listing.metaTitle, metaDescription: listing.metaDescription, breadcrumbTitle: listing.breadcrumbTitle, slug: draft.id ? draft.slug : listing.slug });
      toast({ title: `Listing written by ${by}` });
    } catch (e) {
      toast({ title: "The AI team could not do that", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy("");
    }
  }

  const picker = (label: string, onUrl: (u: string) => void) => (
    <label className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-md border px-3 text-sm">
      <ImagePlus className="h-4 w-4" /> {label}
      <input
        type="file"
        accept="image/*"
        className="sr-only"
        aria-label={label}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          const u = file ? await upload(file) : null;
          if (u) onUrl(u);
        }}
      />
    </label>
  );

  const publish = () => {
    if (draft.imageUrl && !draft.imageAlt) return toast({ title: "Describe the featured picture first", description: "Alt text is read aloud to people who cannot see it." });
    save({ ...draft, status: "published", publishAt: draft.status === "published" && draft.publishAt ? draft.publishAt : new Date().toISOString() }, "Published");
  };
  const schedule = () => {
    if (!draft.publishAt || Date.parse(draft.publishAt) <= Date.now()) return toast({ title: "Pick a time in the future" });
    save({ ...draft, status: "scheduled" }, "Scheduled");
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={() => setDraft(null)}>
          <ChevronLeft className="mr-1 h-4 w-4" /> Back
        </Button>
        <h1 className="flex-1 text-xl font-bold">{draft.kind === "post" ? "Blog post" : "Landing page"}</h1>
        {draft.id && draft.status !== "draft" && (
          <Button variant="ghost" onClick={() => save({ ...draft, status: "draft", publishAt: "" }, "Taken offline")}>
            Unpublish
          </Button>
        )}
        {draft.id && draft.status !== "draft" && (
          <Button variant="ghost" asChild>
            <a href={pathOf(studio.site, draft)} target="_blank" rel="noreferrer">
              <ExternalLink className="mr-1 h-4 w-4" /> View
            </a>
          </Button>
        )}
        <Button variant="outline" disabled={!!busy || !draft.title} onClick={() => save(draft, "Saved")}>
          Save
        </Button>
        <Button disabled={!!busy || !draft.title || !draft.body} onClick={publish}>
          {draft.status === "published" ? "Update live page" : "Publish now"}
        </Button>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <Sparkles className="h-4 w-4" /> Your AI coworkers
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Field label="Phrase you want to be found for">
                <Input value={draft.keyword} maxLength={80} placeholder="wash and fold fayetteville" onChange={(e) => set({ keyword: e.target.value })} />
              </Field>
              <Textarea value={notes} rows={2} maxLength={4000} placeholder="Anything they should know: an offer, a story, what to leave out" aria-label="Notes for the AI team" onChange={(e) => setNotes(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={!!busy} onClick={() => ai("research")}>
                  <Search className="mr-1 h-4 w-4" /> {busy === "research" ? "Researching…" : "Research it"}
                </Button>
                <Button size="sm" disabled={!!busy} onClick={() => ai("draft")}>
                  <Sparkles className="mr-1 h-4 w-4" /> {busy === "draft" ? "Writing and editing…" : "Draft it"}
                </Button>
              </div>
              <Team team={studio.team} />
              {research && (
                <div className="rounded-md border p-2 text-sm">
                  <p className="whitespace-pre-line">{research.text}</p>
                  {research.sources.length > 0 && (
                    <p className="mt-2 flex flex-wrap gap-2 text-xs">
                      {research.sources.slice(0, 8).map((s) => (
                        <a key={s.url} href={s.url} target="_blank" rel="noreferrer" className="underline">
                          {s.title || s.url}
                        </a>
                      ))}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">Researched by {research.by}.</p>
                </div>
              )}
              {warnings.length > 0 && (
                <ul className="list-disc rounded-md border border-amber-500 p-2 pl-6 text-sm">
                  {warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-3 pt-6">
              <Field label="Headline (H1)" count={draft.title.length} limit={LIMITS.title}>
                <Input value={draft.title} maxLength={LIMITS.title} onChange={(e) => set({ title: e.target.value, slug: draft.id ? draft.slug : slugify(e.target.value) })} />
              </Field>
              <Field label="Short summary (shows on the blog list)">
                <Textarea value={draft.excerpt} rows={2} maxLength={300} onChange={(e) => set({ excerpt: e.target.value })} />
              </Field>

              <div className="space-y-2 rounded-lg border p-3">
                <p className="text-xs font-semibold text-muted-foreground">Featured picture</p>
                {draft.imageUrl && <img src={draft.imageUrl} alt={draft.imageAlt} className="max-h-56 w-full rounded-lg object-cover" />}
                {imageIdea && !draft.imageUrl && <p className="text-sm">Photo to take: {imageIdea}</p>}
                <div className="flex flex-wrap gap-2">
                  {picker(draft.imageUrl ? "Change picture" : "Upload picture", (u) => set({ imageUrl: u }))}
                  {draft.imageUrl && (
                    <Button size="sm" variant="ghost" onClick={() => set({ imageUrl: "" })}>
                      <Trash2 className="mr-1 h-4 w-4" /> Remove
                    </Button>
                  )}
                </div>
                <Input value={draft.imageAlt} maxLength={160} placeholder="Alt text: say what is in the picture" aria-label="Featured picture alt text" onChange={(e) => set({ imageAlt: e.target.value })} />
              </div>

              <Field label={`Page text · ${wordCount(draft.body)} words`}>
                <Textarea value={draft.body} rows={18} maxLength={LIMITS.body} className="font-mono text-sm" onChange={(e) => set({ body: e.target.value })} />
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => set({ body: `${draft.body}\n\n## New section` })}>
                  H2
                </Button>
                <Button size="sm" variant="outline" onClick={() => set({ body: `${draft.body}\n\n### New point` })}>
                  H3
                </Button>
                {picker("Add a picture to the text", (u) => {
                  const alt = window.prompt("Alt text: what is in this picture?")?.replace(/[[\]]/g, "") || "";
                  set({ body: `${draft.body}\n\n![${alt}](${u})` });
                })}
                <span className="text-xs text-muted-foreground">## heading, ### subheading, - list, **bold**, [words](https://link)</span>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-semibold text-muted-foreground">Questions and answers</p>
                {draft.faqs.map((f, at) => (
                  <div key={at} className="grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
                    <Input value={f.question} maxLength={160} placeholder="Question" aria-label={`Question ${at + 1}`} onChange={(e) => set({ faqs: draft.faqs.map((x, i) => (i === at ? { ...x, question: e.target.value } : x)) })} />
                    <Input value={f.answer} maxLength={600} placeholder="Answer" aria-label={`Answer ${at + 1}`} onChange={(e) => set({ faqs: draft.faqs.map((x, i) => (i === at ? { ...x, answer: e.target.value } : x)) })} />
                    <Button size="icon" variant="ghost" aria-label="Remove question" onClick={() => set({ faqs: draft.faqs.filter((_, i) => i !== at) })}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                {draft.faqs.length < 10 && (
                  <Button size="sm" variant="outline" onClick={() => set({ faqs: [...draft.faqs, { question: "", answer: "" }] })}>
                    <Plus className="mr-1 h-4 w-4" /> Add question
                  </Button>
                )}
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <Field label="Button words">
                  <Input value={draft.buttonText} maxLength={40} placeholder="Start an order" onChange={(e) => set({ buttonText: e.target.value })} />
                </Field>
                <Field label="Button goes to">
                  <Input value={draft.buttonUrl} placeholder="Your order form" onChange={(e) => set({ buttonUrl: e.target.value })} />
                </Field>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Search listing</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Button size="sm" variant="outline" disabled={!!busy} onClick={writeListing}>
                <Sparkles className="mr-1 h-4 w-4" /> {busy === "seo" ? "Writing…" : "Write these for me"}
              </Button>
              <Field label="Meta title" count={draft.metaTitle.length} limit={LIMITS.metaTitle}>
                <Input value={draft.metaTitle} maxLength={LIMITS.metaTitle} onChange={(e) => set({ metaTitle: e.target.value })} />
              </Field>
              <Field label="Meta description" count={draft.metaDescription.length} limit={LIMITS.metaDescription}>
                <Textarea value={draft.metaDescription} rows={3} maxLength={LIMITS.metaDescription} onChange={(e) => set({ metaDescription: e.target.value })} />
              </Field>
              <Field label="Address (URL)">
                <Input value={draft.slug} maxLength={70} onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })} />
              </Field>
              <Field label="Breadcrumb title">
                <Input value={draft.breadcrumbTitle} maxLength={60} placeholder={draft.title} onChange={(e) => set({ breadcrumbTitle: e.target.value })} />
              </Field>
              <Field label="Canonical URL (leave empty unless first published elsewhere)">
                <Input value={draft.canonicalUrl} placeholder={url} onChange={(e) => set({ canonicalUrl: e.target.value })} />
              </Field>
              <div className="rounded-lg border p-3" data-testid="search-preview">
                <p className="truncate text-xs text-muted-foreground">{url}</p>
                <p className="truncate text-lg text-blue-400">{draft.metaTitle || draft.title || "Your headline"}</p>
                <p className="text-sm text-muted-foreground">{draft.metaDescription || draft.excerpt || "Your description shows here."}</p>
              </div>
              <div className="overflow-hidden rounded-lg border">
                {draft.imageUrl ? <img src={draft.imageUrl} alt="" className="aspect-video w-full object-cover" /> : <div className="flex aspect-video items-center justify-center text-xs text-muted-foreground">Shared links use the featured picture</div>}
                <div className="p-2">
                  <p className="truncate text-sm font-semibold">{draft.metaTitle || draft.title || "Your headline"}</p>
                  <p className="truncate text-xs text-muted-foreground">{draft.metaDescription || draft.excerpt}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center justify-between text-base">
                Checklist <span className="text-2xl font-bold">{score}/100</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {(["Search", "Answer engines", "Reading"] as const).map((group) => (
                <div key={group}>
                  <p className="font-semibold">{group}</p>
                  {checks
                    .filter((c) => c.group === group)
                    .map((c) => (
                      <p key={c.label} className="flex items-start gap-2">
                        {c.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />} {c.label}
                      </p>
                    ))}
                </div>
              ))}
              <p className="text-xs text-muted-foreground">A writing checklist. It does not predict where you rank.</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Schedule</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Input type="datetime-local" aria-label="Publish time" value={localInput(draft.publishAt)} onChange={(e) => set({ publishAt: e.target.value ? new Date(e.target.value).toISOString() : "" })} />
              <Button variant="outline" className="w-full" disabled={!!busy || !draft.title || !draft.body} onClick={schedule}>
                Schedule it
              </Button>
              <p className="text-xs text-muted-foreground">It goes live by itself at that time.</p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Team({ team }: { team: Studio["team"] }) {
  if (!team.some((t) => t.provider)) return <p className="text-xs text-muted-foreground">No AI key is set on the server yet. Add GEMINI_API_KEY to start.</p>;
  return (
    <ul className="text-xs text-muted-foreground">
      {team.map((t) => (
        <li key={t.role}>
          <span className="font-semibold capitalize">{t.role}</span> ({t.provider || "nobody"}): {t.job}
        </li>
      ))}
    </ul>
  );
}
