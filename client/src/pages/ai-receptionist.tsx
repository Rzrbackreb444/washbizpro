import { useState, useEffect } from "react";
import AppHeader from "@/components/AppHeader";
import PreviewNotice from "@/components/PreviewNotice";
import { authFetch } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { PhoneCall, MessageSquare, Send, DollarSign, ShieldCheck, Zap, Clock } from "lucide-react";

interface CallEntry {
  id: string;
  channel: "sms" | "voice" | "web";
  callerPhone: string;
  callerName: string;
  intent: string;
  inboundMessage: string;
  aiReply: string;
  quotedAmount: number | null;
  bookedOrderRef: string | null;
  handoffRequired: boolean;
  createdAt: string;
}

interface LogsResponse {
  kpis: {
    totalConversations: number;
    pickupsBooked: number;
    revenueRecovered: number;
    handoffRatePct: number;
    monthlySavingsVsCentsAssist: number;
  };
  logs: CallEntry[];
}

export default function AiReceptionistPage() {
  const [data, setData] = useState<LogsResponse | null>(null);
  const [message, setMessage] = useState("");
  const [channel, setChannel] = useState<"sms" | "voice" | "web">("sms");
  const [sending, setSending] = useState(false);

  const loadLogs = async () => {
    const res = await authFetch("/api/ai-receptionist/logs");
    if (res.ok) setData(await res.json());
  };

  useEffect(() => {
    loadLogs();
  }, []);

  const sendTest = async (text?: string) => {
    const bodyText = (text ?? message).trim();
    if (!bodyText) return;
    setSending(true);
    try {
      const res = await authFetch("/api/ai-receptionist/handle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: bodyText,
          channel,
          callerName: "Live Simulator",
          callerPhone: "(479) 555-0100",
        }),
      });
      if (res.ok) {
        setMessage("");
        await loadLogs();
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <AppHeader />
      <PreviewNotice extra="The phone and text line is switched off: callers hear a short not-available message." />
      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <Badge className="mb-2 bg-emerald-600/15 text-emerald-700 border-emerald-600/30">
              Included Free — Replaces $99/mo Cents Assist
            </Badge>
            <h1 className="text-3xl font-bold tracking-tight">24/7 AI Receptionist</h1>
            <p className="text-muted-foreground">
              Answers missed calls, SMS, and web chat with live WDF quotes, comforter pricing, and instant pickup booking.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted px-3 py-2 rounded-lg">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            Twilio Webhooks: <code>/api/ai-receptionist/twilio-voice</code> &amp; <code>/twilio-sms</code>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Card>
            <CardContent className="pt-6">
              <div className="text-xs text-muted-foreground uppercase font-medium flex items-center gap-1">
                <MessageSquare className="w-3.5 h-3.5" /> Conversations
              </div>
              <div className="text-2xl font-bold mt-1">{data?.kpis.totalConversations ?? "—"}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="text-xs text-muted-foreground uppercase font-medium flex items-center gap-1">
                <PhoneCall className="w-3.5 h-3.5" /> Pickups Booked
              </div>
              <div className="text-2xl font-bold mt-1">{data?.kpis.pickupsBooked ?? "—"}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="text-xs text-muted-foreground uppercase font-medium flex items-center gap-1">
                <DollarSign className="w-3.5 h-3.5" /> Revenue Recovered
              </div>
              <div className="text-2xl font-bold mt-1 text-emerald-600">
                ${data?.kpis.revenueRecovered?.toFixed(2) ?? "0.00"}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="text-xs text-muted-foreground uppercase font-medium flex items-center gap-1">
                <Zap className="w-3.5 h-3.5" /> Saved vs Add-On
              </div>
              <div className="text-2xl font-bold mt-1">$99/mo</div>
            </CardContent>
          </Card>
        </div>

        <div className="grid lg:grid-cols-5 gap-6">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>Live Call &amp; SMS Simulator</CardTitle>
              <CardDescription>Test real pricing &amp; booking responses directly against your server engine.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-2">
                {(["sms", "voice", "web"] as const).map((c) => (
                  <Button
                    key={c}
                    size="sm"
                    variant={channel === c ? "default" : "outline"}
                    onClick={() => setChannel(c)}
                    className="uppercase"
                  >
                    {c}
                  </Button>
                ))}
              </div>
              <div className="flex gap-2">
                <Input
                  placeholder="Try: Schedule a pickup for 30 lbs tomorrow"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && sendTest()}
                />
                <Button onClick={() => sendTest()} disabled={sending}>
                  <Send className="w-4 h-4" />
                </Button>
              </div>
              <div className="space-y-2 pt-2">
                <p className="text-xs font-medium text-muted-foreground">Quick test prompts:</p>
                {[
                  "Schedule a pickup for 35 lbs of laundry tomorrow",
                  "How much for 2 king comforters same day?",
                  "Where is my order? Ready yet?",
                  "I need to speak to a manager about a damaged shirt",
                ].map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => sendTest(prompt)}
                    className="w-full text-left text-xs px-3 py-2 rounded-md border hover:bg-muted transition"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card className="lg:col-span-3">
            <CardHeader>
              <CardTitle>Transcript &amp; Recovery Feed</CardTitle>
              <CardDescription>Every SMS, voice call, and chat auto-logs with intent and quoted dollar value.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 max-h-[520px] overflow-y-auto">
              {(data?.logs ?? []).map((entry) => (
                <div key={entry.id} className="border rounded-lg p-3.5 space-y-2 bg-card">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className="uppercase text-[10px]">
                        {entry.channel}
                      </Badge>
                      <span className="font-semibold text-sm">{entry.callerName}</span>
                      <span className="text-xs text-muted-foreground">{entry.callerPhone}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {entry.bookedOrderRef && (
                        <Badge className="bg-emerald-600 text-white text-[10px]">{entry.bookedOrderRef}</Badge>
                      )}
                      {entry.handoffRequired && (
                        <Badge variant="destructive" className="text-[10px]">Manager Alert</Badge>
                      )}
                      <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {new Date(entry.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                  </div>
                  <p className="text-xs bg-muted px-2.5 py-1.5 rounded">
                    <strong>Caller:</strong> {entry.inboundMessage}
                  </p>
                  <p className="text-xs text-foreground">
                    <strong>AI Agent ({entry.intent}):</strong> {entry.aiReply}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </main>
    </div>
  );
}
