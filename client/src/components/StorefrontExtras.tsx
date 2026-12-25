import { useEffect, useState } from "react";
import { MessageSquare, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { PageBlock, SignupSettings } from "@shared/storefront-extras";

/** The owner's own blocks. Everything renders as plain text, never as HTML. */
export function CustomBlocks({ blocks, accent }: { blocks: PageBlock[]; accent: string }) {
  return (
    <div className="space-y-6">
      {blocks.map((b) => {
        const items = b.items.filter((i) => i.title || i.body);
        if (!b.title && !b.body && !items.length && !b.images.length && !b.buttonText) return null;
        const alt = (at: number) => b.imageAlts?.[at] || b.title || "Store photo";
        if (b.type === "image") {
          if (!b.images.length) return null;
          const beside = b.layout === "left" || b.layout === "right";
          return (
            <section key={b.id} className={`overflow-hidden rounded-2xl border bg-white shadow-sm ${beside ? "grid items-center md:grid-cols-2" : ""}`}>
              <img src={b.images[0]} alt={alt(0)} loading="lazy" className={`w-full object-cover ${beside ? "h-full max-h-[28rem]" : "max-h-[32rem]"} ${b.layout === "right" ? "md:order-2" : ""}`} />
              {(b.title || b.body || (b.buttonText && b.buttonUrl)) && (
                <div className="p-6">
                  {b.title && <h2 className="text-2xl font-bold text-slate-900">{b.title}</h2>}
                  {b.body && <p className="mt-2 whitespace-pre-line text-slate-700">{b.body}</p>}
                  {b.buttonText && b.buttonUrl && (
                    <a href={b.buttonUrl} className="mt-4 inline-block rounded-lg px-5 py-3 font-semibold text-white" style={{ backgroundColor: accent }}>
                      {b.buttonText}
                    </a>
                  )}
                </div>
              )}
            </section>
          );
        }
        return (
          <section key={b.id} className="rounded-2xl border bg-white p-6 shadow-sm">
            {b.title && <h2 className="text-2xl font-bold text-slate-900">{b.title}</h2>}
            {b.body && <p className="mt-2 whitespace-pre-line text-slate-700">{b.body}</p>}
            {items.length > 0 && (
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {items.map((i, at) =>
                  b.type === "testimonials" ? (
                    <figure key={at} className="rounded-xl border p-4">
                      <blockquote className="text-slate-700">{i.body}</blockquote>
                      {i.title && <figcaption className="mt-2 text-sm font-semibold text-slate-900">{i.title}</figcaption>}
                    </figure>
                  ) : (
                    <div key={at} className="rounded-xl border p-4">
                      <p className="font-semibold text-slate-900">{i.title}</p>
                      <p className="mt-1 text-sm text-slate-600">{i.body}</p>
                    </div>
                  )
                )}
              </div>
            )}
            {b.images.length > 0 && (
              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {b.images.map((src, at) => (
                  <img key={src} src={src} alt={alt(at)} loading="lazy" className="aspect-square w-full rounded-lg object-cover" />
                ))}
              </div>
            )}
            {b.buttonText && b.buttonUrl && (
              <a href={b.buttonUrl} className="mt-4 inline-block rounded-lg px-5 py-3 font-semibold text-white" style={{ backgroundColor: accent }}>
                {b.buttonText}
              </a>
            )}
          </section>
        );
      })}
    </div>
  );
}

const post = async (url: string, body: unknown) => {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Please try again.");
  return data;
};

/** Email sign-up as a bar or a pop-up, using the store's own double opt-in. */
export function SignupPrompt({ slug, settings, accent }: { slug: string; settings: SignupSettings; accent: string }) {
  const key = `wbp-signup-${slug}`;
  const [show, setShow] = useState(false);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (settings.mode === "off") return;
    try {
      if (localStorage.getItem(key)) return;
    } catch {
      // Storage blocked: show it, and it can still be closed.
    }
    const timer = setTimeout(() => setShow(true), settings.mode === "popup" ? 8000 : 1500);
    return () => clearTimeout(timer);
  }, [key, settings.mode]);

  const close = () => {
    setShow(false);
    try {
      localStorage.setItem(key, "1");
    } catch {
      // Nothing to remember.
    }
  };

  if (!show) return null;
  const popup = settings.mode === "popup";
  const card = (
    <div className={`relative bg-white p-4 shadow-2xl ${popup ? "w-full max-w-sm rounded-2xl" : "w-full border-t"}`} role="dialog" aria-label="Email sign-up">
      <button type="button" className="absolute right-2 top-2 p-2" aria-label="Close" onClick={close}>
        <X className="h-4 w-4" />
      </button>
      <div className="mx-auto max-w-xl pr-6">
        <p className="font-bold text-slate-900">{settings.headline || "Get store news by email"}</p>
        {settings.offer && <p className="text-sm text-slate-600">{settings.offer}</p>}
        {done ? (
          <p className="mt-2 text-sm text-slate-700">{note}</p>
        ) : (
          <form
            className="mt-2 flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const data = await post(`/api/public/site/${slug}/subscribe`, { email });
                setNote(data.message || "Check your email to confirm.");
                setDone(true);
                try {
                  localStorage.setItem(key, "1");
                } catch {
                  // Nothing to remember.
                }
              } catch (error) {
                setNote((error as Error).message);
              }
            }}
          >
            <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email address" aria-label="Email address" />
            <Button type="submit" style={{ backgroundColor: accent }} className="text-white">
              Sign up
            </Button>
          </form>
        )}
        {!done && note && <p className="mt-1 text-sm text-red-700">{note}</p>}
      </div>
    </div>
  );
  return popup ? (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 p-4 sm:items-center">{card}</div>
  ) : (
    <div className="fixed inset-x-0 bottom-0 z-40">{card}</div>
  );
}

interface Line {
  you: boolean;
  text: string;
  missed?: boolean;
}

/** Automated answers from the store's own settings, with a note to a person when it has none. */
export function StoreChat({ slug, storeName, accent }: { slug: string; storeName: string; accent: string }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [contact, setContact] = useState("");
  const [left, setLeft] = useState(false);
  const last = lines[lines.length - 1];

  const ask = async (question: string) => {
    if (!question.trim()) return;
    setInput("");
    setLeft(false);
    setLines((l) => [...l, { you: true, text: question }]);
    try {
      const data = await post(`/api/public/site/${slug}/chat`, { message: question });
      setLines((l) => [...l, { you: false, text: data.answer, missed: !data.matched }]);
    } catch (error) {
      setLines((l) => [...l, { you: false, text: (error as Error).message }]);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed bottom-24 right-4 z-30 flex items-center gap-2 rounded-full px-4 py-3 font-semibold text-white shadow-xl"
        style={{ backgroundColor: accent }}
        data-testid="button-store-chat"
      >
        <MessageSquare className="h-5 w-5" /> Ask us
      </button>
    );
  }

  return (
    <div className="fixed inset-x-2 bottom-2 z-50 flex max-h-[80vh] flex-col rounded-2xl border bg-white shadow-2xl sm:inset-x-auto sm:right-4 sm:w-96">
      <div className="flex items-center justify-between rounded-t-2xl px-4 py-3 text-white" style={{ backgroundColor: accent }}>
        <div>
          <p className="font-bold">{storeName}</p>
          <p className="text-xs opacity-90">Automated answers from store information</p>
        </div>
        <button type="button" aria-label="Close chat" onClick={() => setOpen(false)}>
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-3 text-sm">
        {lines.length === 0 && (
          <div className="flex flex-wrap gap-2">
            {["What are your prices?", "What are your hours?", "Do you pick up?", "Where are you?"].map((q) => (
              <Button key={q} size="sm" variant="outline" onClick={() => ask(q)}>
                {q}
              </Button>
            ))}
          </div>
        )}
        {lines.map((line, i) => (
          <p key={i} className={`max-w-[90%] rounded-xl px-3 py-2 ${line.you ? "ml-auto bg-slate-900 text-white" : "bg-slate-100 text-slate-900"}`}>
            {line.text}
          </p>
        ))}
        {last?.missed && !left && (
          <form
            className="space-y-2 rounded-xl border p-3"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await post(`/api/public/site/${slug}/chat/message`, { contact, message: lines[lines.length - 2]?.text || "" });
                setLeft(true);
                setLines((l) => [...l, { you: false, text: "Sent. The store has your note." }]);
              } catch (error) {
                setLines((l) => [...l, { you: false, text: (error as Error).message }]);
              }
            }}
          >
            <Input required value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Your phone or email" aria-label="Your phone or email" />
            <Button type="submit" size="sm">
              Send my question to the store
            </Button>
          </form>
        )}
      </div>
      <form
        className="flex gap-2 border-t p-2"
        onSubmit={(e) => {
          e.preventDefault();
          ask(input);
        }}
      >
        <Textarea rows={1} className="min-h-10 resize-none" value={input} maxLength={300} onChange={(e) => setInput(e.target.value)} placeholder="Type a question" aria-label="Question" />
        <Button type="submit" size="icon" aria-label="Send">
          <Send className="h-4 w-4" />
        </Button>
      </form>
    </div>
  );
}

/** Three newest blog posts. The links are plain so the server renders the article. */
export function LatestPosts({ slug, es }: { slug: string; es: boolean }) {
  const [posts, setPosts] = useState<Array<{ slug: string; title: string; excerpt: string; imageUrl: string; imageAlt: string }>>([]);

  useEffect(() => {
    let current = true;
    fetch(`/api/public/content/${encodeURIComponent(slug)}`)
      .then((r) => (r.ok ? r.json() : { posts: [] }))
      .then((d) => current && setPosts(Array.isArray(d.posts) ? d.posts : []))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [slug]);

  if (!posts.length) return null;
  return (
    <section style={{ order: 900 }} className="space-y-3" data-testid="latest-posts">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-2xl font-bold text-slate-900">{es ? "De nuestro blog" : "From our blog"}</h2>
        <a className="text-sm font-semibold underline" href={`/site/${slug}/blog`}>
          {es ? "Ver todo" : "See all"}
        </a>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {posts.map((p) => (
          <a key={p.slug} href={`/site/${slug}/blog/${p.slug}`} className="overflow-hidden rounded-2xl border bg-white shadow-sm">
            {p.imageUrl && <img src={p.imageUrl} alt={p.imageAlt} loading="lazy" className="aspect-video w-full object-cover" />}
            <div className="p-4">
              <p className="font-semibold text-slate-900">{p.title}</p>
              <p className="mt-1 text-sm text-slate-600">{p.excerpt}</p>
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}
