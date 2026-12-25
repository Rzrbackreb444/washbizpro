/** Blog and landing pages as complete HTML, so search engines and answer engines read them without scripts. */
import { escapeHtml as e, renderBody, wordCount, zoneFor, type ContentPage } from "@shared/content";

export interface StoreLook {
  name: string;
  city: string;
  state: string;
  address: string;
  zip: string;
  phone: string;
  accent: string;
  /** Origin such as https://example.com */
  base: string;
  /** Path of the store's site, such as /site/spin-city */
  site: string;
}

const absolute = (look: StoreLook, url: string) => (url.startsWith("/") ? `${look.base}${url}` : url);
const jsonLd = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
const day = (iso: string, timeZone: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone });

const CSS = (accent: string) => `
*{box-sizing:border-box}body{margin:0;font:18px/1.7 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1c2430;background:#fff}
a{color:${accent}}img{max-width:100%;height:auto;border-radius:14px}
.bar{display:flex;gap:16px;justify-content:space-between;align-items:center;flex-wrap:wrap;padding:14px 20px;border-bottom:1px solid #e6e8ec}
.bar a{text-decoration:none;font-weight:600}.wrap{max-width:760px;margin:0 auto;padding:24px 20px 56px}
.hero{position:relative;min-height:360px;display:flex;align-items:flex-end;background:#14171b;color:#fff}
.hero img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:0;opacity:.55}
.hero .wrap{position:relative;padding-bottom:28px;width:100%}
h1{font-size:clamp(2rem,6vw,3.2rem);line-height:1.1;margin:.3em 0}h2{font-size:1.6rem;line-height:1.25;margin:1.8em 0 .5em}h3{font-size:1.2rem;margin:1.4em 0 .4em}
.crumbs{font-size:.85rem}.crumbs a{color:inherit}.meta{font-size:.9rem;opacity:.85}
.toc{background:#f6f7f9;border-radius:14px;padding:14px 20px;font-size:.95rem}.toc ul{margin:.3em 0;padding-left:1.1em}
.btn{display:inline-block;background:${accent};color:#fff;padding:14px 22px;border-radius:12px;font-weight:700;text-decoration:none}
details{border:1px solid #e6e8ec;border-radius:12px;padding:12px 16px;margin:10px 0}summary{font-weight:600;cursor:pointer}
.cards{display:grid;gap:18px;grid-template-columns:repeat(auto-fill,minmax(230px,1fr))}
.card{border:1px solid #e6e8ec;border-radius:16px;overflow:hidden;text-decoration:none;color:inherit;display:block}
.card img{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:0}.card div{padding:14px}
footer{border-top:1px solid #e6e8ec;padding:24px 20px;text-align:center;font-size:.9rem;color:#5b6472}`;

interface Head {
  title: string;
  description: string;
  url: string;
  type: "website" | "article";
  image?: string;
  imageAlt?: string;
  published?: string;
  modified?: string;
}

function shell(look: StoreLook, head: Head, body: string, data: unknown[]): string {
  const meta = [
    `<title>${e(head.title)}</title>`,
    `<meta name="description" content="${e(head.description)}">`,
    `<link rel="canonical" href="${e(head.url)}">`,
    `<meta property="og:type" content="${head.type}">`,
    `<meta property="og:site_name" content="${e(look.name)}">`,
    `<meta property="og:title" content="${e(head.title)}">`,
    `<meta property="og:description" content="${e(head.description)}">`,
    `<meta property="og:url" content="${e(head.url)}">`,
    head.image ? `<meta property="og:image" content="${e(head.image)}">` : "",
    head.image && head.imageAlt ? `<meta property="og:image:alt" content="${e(head.imageAlt)}">` : "",
    head.published ? `<meta property="article:published_time" content="${e(head.published)}">` : "",
    head.modified ? `<meta property="article:modified_time" content="${e(head.modified)}">` : "",
    `<meta name="twitter:card" content="${head.image ? "summary_large_image" : "summary"}">`,
  ].filter(Boolean);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${meta.join("\n")}
<style>${CSS(look.accent)}</style>
${data.map(jsonLd).join("\n")}
</head>
<body>
<header class="bar"><a href="${e(look.site)}">${e(look.name)}</a><nav><a href="${e(look.site)}/blog">Blog</a> &nbsp; <a href="${e(look.site)}#order">Order online</a></nav></header>
${body}
<footer><strong>${e(look.name)}</strong><br>${e([look.address, look.city, look.state, look.zip].filter(Boolean).join(", "))}${look.phone ? `<br><a href="tel:${e(look.phone.replace(/[^\d+]/g, ""))}">${e(look.phone)}</a>` : ""}</footer>
</body>
</html>`;
}

const crumbs = (look: StoreLook, trail: Array<{ name: string; path: string }>) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: [{ name: look.name, path: look.site }, ...trail].map((t, i) => ({ "@type": "ListItem", position: i + 1, name: t.name, item: `${look.base}${t.path}` })),
});

const business = (look: StoreLook) => ({
  "@type": "LocalBusiness",
  name: look.name,
  telephone: look.phone || undefined,
  url: `${look.base}${look.site}`,
  address: { "@type": "PostalAddress", streetAddress: look.address, addressLocality: look.city, addressRegion: look.state, postalCode: look.zip },
});

export function contentHtml(look: StoreLook, p: ContentPage, related: ContentPage[]): string {
  const isPost = p.kind === "post";
  const path = `${look.site}/${isPost ? "blog" : "p"}/${p.slug}`;
  const url = `${look.base}${path}`;
  const image = p.imageUrl ? absolute(look, p.imageUrl) : undefined;
  const published = p.status === "scheduled" ? p.publishAt : p.publishAt || p.createdAt;
  const { html, headings } = renderBody(p.body);
  const short = p.breadcrumbTitle || p.title;
  const trail = isPost ? [{ name: "Blog", path: `${look.site}/blog` }, { name: short, path }] : [{ name: short, path }];
  const faqs = p.faqs.filter((f) => f.question && f.answer);
  const description = p.metaDescription || p.excerpt;

  const data: unknown[] = [crumbs(look, trail)];
  data.push(
    isPost
      ? {
          "@context": "https://schema.org",
          "@type": "BlogPosting",
          headline: p.title,
          description,
          image,
          datePublished: published,
          dateModified: p.updatedAt,
          mainEntityOfPage: url,
          author: business(look),
          publisher: business(look),
        }
      : { "@context": "https://schema.org", "@type": "WebPage", name: p.title, description, url, about: business(look) }
  );
  if (faqs.length)
    data.push({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.question, acceptedAnswer: { "@type": "Answer", text: f.answer } })),
    });

  const links = [`<a href="${e(look.site)}">${e(look.name)}</a>`, ...(isPost ? [`<a href="${e(look.site)}/blog">Blog</a>`] : []), e(short)];
  const body = `<div class="hero">${p.imageUrl ? `<img src="${e(p.imageUrl)}" alt="${e(p.imageAlt)}" fetchpriority="high">` : ""}
<div class="wrap"><nav class="crumbs" aria-label="Breadcrumb">${links.join(" / ")}</nav><h1>${e(p.title)}</h1>
${isPost ? `<p class="meta">${e(day(published, zoneFor(look.state)))} &middot; ${Math.max(1, Math.round(wordCount(p.body) / 220))} min read</p>` : ""}</div></div>
<main class="wrap"><article>
${isPost && headings.length > 2 ? `<nav class="toc"><strong>On this page</strong><ul>${headings.map((h) => `<li><a href="#${h.id}">${e(h.text)}</a></li>`).join("")}</ul></nav>` : ""}
${html}
${faqs.length ? `<h2>Common questions</h2>${faqs.map((f) => `<details><summary>${e(f.question)}</summary><p>${e(f.answer)}</p></details>`).join("")}` : ""}
<p style="margin-top:2em"><a class="btn" href="${e(p.buttonUrl || `${look.site}#order`)}">${e(p.buttonText || "Start an order")}</a></p>
</article>
${related.length ? `<h2>More from ${e(look.name)}</h2>${cards(look, related)}` : ""}
</main>`;
  return shell(
    look,
    { title: p.metaTitle || `${p.title} | ${look.name}`.slice(0, 70), description, url: p.canonicalUrl || url, type: isPost ? "article" : "website", image, imageAlt: p.imageAlt, published: isPost ? published : undefined, modified: isPost ? p.updatedAt : undefined },
    body,
    data
  );
}

const cards = (look: StoreLook, posts: ContentPage[]) =>
  `<div class="cards">${posts
    .map(
      (p) =>
        `<a class="card" href="${e(look.site)}/blog/${e(p.slug)}">${p.imageUrl ? `<img src="${e(p.imageUrl)}" alt="${e(p.imageAlt)}" loading="lazy">` : ""}<div><strong>${e(p.title)}</strong><br><span>${e(p.excerpt)}</span></div></a>`
    )
    .join("")}</div>`;

export function blogIndexHtml(look: StoreLook, posts: ContentPage[]): string {
  const sorted = [...posts].sort((a, b) => (b.publishAt || b.createdAt).localeCompare(a.publishAt || a.createdAt));
  const title = `${look.name} Blog${look.city ? ` | Laundry in ${look.city}` : ""}`.slice(0, 70);
  return shell(
    look,
    { title, description: `Laundry tips and news from ${look.name}${look.city ? ` in ${look.city}, ${look.state}` : ""}.`, url: `${look.base}${look.site}/blog`, type: "website" },
    `<main class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="${e(look.site)}">${e(look.name)}</a> / Blog</nav><h1>${e(look.name)} Blog</h1>${sorted.length ? cards(look, sorted) : "<p>Posts are on the way.</p>"}</main>`,
    [crumbs(look, [{ name: "Blog", path: `${look.site}/blog` }])]
  );
}
