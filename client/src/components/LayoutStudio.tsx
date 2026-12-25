import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ArrowDown, ArrowUp, Monitor, Smartphone, Tablet } from "lucide-react";
import { SECTIONS, cleanCopy, moveSection, resolveSectionOrder, suggestCopy } from "@shared/site";

/**
 * Layout and preview: reorder the page's blocks, write the headline, then see
 * the real published page at phone, tablet and desktop widths.
 */

const WIDTHS = { phone: 390, tablet: 768, desktop: 1100 } as const;

export default function LayoutStudio({
  config,
  onChange,
  onPublish,
  publishing,
  facts,
  publicPath,
  previewKey,
}: {
  config: any;
  onChange: (patch: Record<string, unknown>) => void;
  onPublish: () => void;
  publishing: boolean;
  facts: { name: string; city?: string | null; pricePerLb: number; minimumPounds: number; hasPickup: boolean };
  publicPath: string;
  previewKey: string;
}) {
  const [device, setDevice] = useState<keyof typeof WIDTHS>("phone");
  const [ideas, setIdeas] = useState(false);
  const order = resolveSectionOrder(config.sectionOrder);
  const copy = config.copy || cleanCopy({});

  return (
    <div className="grid lg:grid-cols-[360px_1fr] gap-4">
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Your headline</CardTitle>
            <CardDescription>Leave blank to use the design's own wording. Shown to English-language visitors.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Input maxLength={90} placeholder="Headline" value={copy.headline} onChange={(e) => onChange({ copy: { ...copy, headline: e.target.value } })} />
            <Textarea
              maxLength={220}
              placeholder="One or two sentences under it"
              value={copy.subheadline}
              onChange={(e) => onChange({ copy: { ...copy, subheadline: e.target.value } })}
            />
            <Button type="button" variant="outline" size="sm" onClick={() => setIdeas(!ideas)}>
              Suggest from my store's details
            </Button>
            {ideas &&
              suggestCopy(facts).map((idea) => (
                <button
                  key={idea.headline}
                  type="button"
                  className="block w-full text-left border rounded-lg p-2 text-sm"
                  onClick={() => {
                    onChange({ copy: idea });
                    setIdeas(false);
                  }}
                >
                  <span className="font-semibold">{idea.headline}</span>
                  <span className="block text-muted-foreground">{idea.subheadline}</span>
                </button>
              ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Block order</CardTitle>
            <CardDescription>Turn blocks on and off under Design. A block that is off takes no space.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1">
            {order.map((id, i) => (
              <div key={id} className="flex items-center justify-between border rounded-lg px-3 py-1 text-sm">
                <span>{SECTIONS.find((s) => s.id === id)?.label}</span>
                <span className="flex">
                  <Button type="button" size="icon" variant="ghost" disabled={i === 0} aria-label="Move up" onClick={() => onChange({ sectionOrder: moveSection(order, id, -1) })}>
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" disabled={i === order.length - 1} aria-label="Move down" onClick={() => onChange({ sectionOrder: moveSection(order, id, 1) })}>
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
        <Button type="button" className="w-full" onClick={onPublish} disabled={publishing}>
          {publishing ? "Publishing…" : "Save & Publish"}
        </Button>
      </div>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base">Your published page</CardTitle>
          <div className="flex gap-1">
            {([["phone", Smartphone], ["tablet", Tablet], ["desktop", Monitor]] as const).map(([key, Icon]) => (
              <Button key={key} type="button" size="icon" variant={device === key ? "default" : "outline"} aria-label={key} onClick={() => setDevice(key)}>
                <Icon className="h-4 w-4" />
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <iframe
            key={previewKey}
            title="Storefront preview"
            src={publicPath}
            className="border rounded-xl mx-auto block bg-white"
            style={{ width: WIDTHS[device], maxWidth: device === "desktop" ? "100%" : undefined, height: 720 }}
          />
        </CardContent>
      </Card>
    </div>
  );
}
