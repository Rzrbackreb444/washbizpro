import { useQuery } from "@tanstack/react-query";
import AppHeader from "@/components/AppHeader";
import { IndustrialHeader } from "@/components/industrial/IndustrialHeader";
import { CanvasBannerEditor } from "@/components/CanvasBannerEditor";
import { getQueryFn } from "@/lib/queryClient";

/** The banner editor, pre-filled with the store's own name, price, phone and link. */
export default function AdStudioPage() {
  const { data } = useQuery<any>({ queryKey: ["/api/website/config"], queryFn: getQueryFn({ on401: "returnNull" }), retry: false });
  return (
    <div className="min-h-screen bg-background">
      <AppHeader surface="website-builder" />
      <main className="max-w-[1400px] mx-auto px-4 py-5">
        <div className="mb-4">
          <IndustrialHeader eyebrow="Posters, posts and flyers" title="Ad Studio" />
        </div>
        <CanvasBannerEditor
          templateType="post"
          facts={{
            name: data?.storeName,
            phone: data?.phone,
            pricePerLb: Number(data?.pricing?.standardPricePerPound) || undefined,
            siteUrl: data?.config?.slug ? `${window.location.origin}/site/${data.config.slug}` : undefined,
          }}
        />
      </main>
    </div>
  );
}
