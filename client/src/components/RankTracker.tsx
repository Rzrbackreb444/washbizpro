import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, PenLine, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import { change, type RankKeyword } from "@shared/ranks";

interface Ranks {
  laundromatId: string;
  configured: boolean;
  town: string;
  limit: number;
  items: RankKeyword[];
}

const IDEAS = ["laundromat near me", "wash and fold", "laundry service", "comforter cleaning", "laundry pickup and delivery"];

function Position({ item, at }: { item: RankKeyword; at: "maps" | "web" }) {
  const last = item.history[item.history.length - 1];
  const moved = change(item.history, at);
  return (
    <div className="w-24 text-center">
      <p className="text-xs text-muted-foreground">{at === "maps" ? "Maps" : "Web page 1"}</p>
      <p className="text-2xl font-bold">{!last ? "?" : last[at] ? `#${last[at]}` : "Not in"}</p>
      {!!moved && (
        <p className={`flex items-center justify-center text-xs ${moved > 0 ? "text-emerald-400" : "text-red-400"}`}>
          {moved > 0 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />} {Math.abs(moved)}
        </p>
      )}
    </div>
  );
}

export default function RankTracker({ onWrite }: { onWrite: (phrase: string) => void }) {
  const { toast } = useToast();
  const { data } = useQuery<Ranks | null>({ queryKey: ["/api/ranks"], queryFn: getQueryFn({ on401: "returnNull" }), retry: false });
  const [phrase, setPhrase] = useState("");
  const [area, setArea] = useState("");
  const [busy, setBusy] = useState("");
  if (!data) return <p className="p-4 text-sm">Loading rankings…</p>;
  const query = `?laundromatId=${encodeURIComponent(data.laundromatId)}`;

  async function run(label: string, work: () => Promise<unknown>) {
    setBusy(label);
    try {
      await work();
    } catch (error) {
      toast({ title: "That did not work", description: (error as Error).message, variant: "destructive" });
    } finally {
      setBusy("");
      queryClient.invalidateQueries({ queryKey: ["/api/ranks"] });
    }
  }
  const check = (id: string) => apiRequest("POST", `/api/ranks/${id}/check`, { laundromatId: data.laundromatId });
  const add = () =>
    run("add", async () => {
      await apiRequest("POST", "/api/ranks", { laundromatId: data.laundromatId, phrase, area: area || data.town });
      setPhrase("");
    });

  return (
    <div className="space-y-3">
      {!data.configured && (
        <p className="rounded-lg border border-amber-500 p-3 text-sm">Add your SerpApi key on the server as SERPAPI_KEY to start checking. You can set up your phrases now.</p>
      )}
      <Card>
        <CardContent className="space-y-2 pt-6">
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <Input className="min-w-48 flex-1" value={phrase} maxLength={80} placeholder="What people search, such as wash and fold" aria-label="Search phrase" onChange={(e) => setPhrase(e.target.value)} />
            <Input className="w-48" value={area} maxLength={80} placeholder={data.town || "Town or ZIP"} aria-label="Town or ZIP" onChange={(e) => setArea(e.target.value)} />
            <Button type="submit" disabled={!!busy || !phrase.trim()}>
              <Plus className="mr-1 h-4 w-4" /> Watch it
            </Button>
          </form>
          <div className="flex flex-wrap gap-1">
            {IDEAS.map((idea) => (
              <Button key={idea} size="sm" variant="outline" onClick={() => setPhrase(idea)}>
                {idea}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {data.items.length} of {data.limit} watched. Each check uses 2 searches from your SerpApi account.
          </p>
        </CardContent>
      </Card>

      {data.items.length > 1 && (
        <Button
          variant="outline"
          disabled={!!busy || !data.configured}
          onClick={() =>
            run("all", async () => {
              for (const item of data.items) await check(item.id);
            })
          }
        >
          <RefreshCw className="mr-1 h-4 w-4" /> {busy === "all" ? "Checking…" : `Check all (${data.items.length * 2} searches)`}
        </Button>
      )}

      {data.items.map((item) => {
        const last = item.history[item.history.length - 1];
        return (
          <div key={item.id} className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3">
            <div className="min-w-48 flex-1">
              <p className="font-semibold">{item.phrase}</p>
              <p className="text-xs text-muted-foreground">
                {item.area}
                {last ? ` · checked ${new Date(last.at).toLocaleString()}` : " · not checked yet"}
              </p>
              {last && last.ahead.length > 0 && (
                <p className="mt-1 text-xs">
                  {last.maps ? "Ahead of you: " : "Listed first: "}
                  {last.ahead.map((a) => `${a.name}${a.rating ? ` (${a.rating}★, ${a.reviews || 0})` : ""}`).join(", ")}
                </p>
              )}
            </div>
            <Position item={item} at="maps" />
            <Position item={item} at="web" />
            <Button size="sm" disabled={!!busy || !data.configured} onClick={() => run(item.id, () => check(item.id))}>
              <RefreshCw className={`mr-1 h-4 w-4 ${busy === item.id ? "animate-spin" : ""}`} /> Check
            </Button>
            <Button size="sm" variant="outline" onClick={() => onWrite(item.phrase)}>
              <PenLine className="mr-1 h-4 w-4" /> Write a post
            </Button>
            <Button size="icon" variant="ghost" aria-label={`Stop watching ${item.phrase}`} disabled={!!busy} onClick={() => run("remove", () => apiRequest("DELETE", `/api/ranks/${item.id}${query}`))}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        );
      })}
    </div>
  );
}
