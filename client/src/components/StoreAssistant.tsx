import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2, MessageSquareText, Mic, MicOff, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { apiRequest } from "@/lib/queryClient";
import { useVoiceInput } from "@/hooks/use-voice-input";
import { ASSISTANT_PROMPTS, type AssistantAnswer } from "@shared/insights";

type Message = { from: "you"; text: string } | { from: "store"; text: string; rows: AssistantAnswer["rows"] };

/** Ask the store a question. Answers come from its own records; nothing is generated. */
export default function StoreAssistant({ storeId, canSeeMoney }: { storeId: string; canSeeMoney: boolean }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const endRef = useRef<HTMLDivElement>(null);
  const voice = useVoiceInput({ onFinalTranscript: (text: string) => setInput(text) });

  // Braces matter: newer browsers return a Promise from scrollIntoView, and React
  // would try to call it as a cleanup function.
  useEffect(() => {
    setMessages([]);
  }, [storeId]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, open]);

  const ask = useMutation({
    mutationFn: async (message: string): Promise<AssistantAnswer> =>
      (await apiRequest("POST", "/api/ops/assistant", { storeId, message, tzOffset: new Date().getTimezoneOffset() })).json(),
    onSuccess: (a) => setMessages((m) => [...m, { from: "store", text: a.text, rows: a.rows }]),
    onError: () => setMessages((m) => [...m, { from: "store", text: "That did not load. Try again.", rows: [] }]),
  });

  const send = (text: string) => {
    const message = text.trim();
    if (!message || ask.isPending || !storeId) return;
    setMessages((m) => [...m, { from: "you", text: message }]);
    setInput("");
    ask.mutate(message);
  };

  if (!open) {
    // The wrapper does the positioning: the button's own hover styles force position: relative.
    return (
      <div className="industrial fixed bottom-5 right-5 z-40">
        <Button onClick={() => setOpen(true)} className="h-12 gap-2 rounded-full px-5 shadow-2xl" data-testid="button-open-store-assistant">
          <MessageSquareText className="h-5 w-5" /> Ask my store
        </Button>
      </div>
    );
  }

  return (
    <div
      className="industrial fixed inset-x-2 bottom-2 z-50 flex h-[min(34rem,85vh)] flex-col overflow-hidden rounded-lg border border-border bg-card shadow-2xl sm:inset-x-auto sm:right-5 sm:bottom-5 sm:w-[24rem]"
      data-testid="panel-store-assistant"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <p className="text-sm font-bold uppercase tracking-widest text-accent">Ask my store</p>
        <Button size="icon" variant="ghost" aria-label="Close" onClick={() => setOpen(false)}>
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3 text-sm">
        <div className="flex flex-wrap gap-2">
          {ASSISTANT_PROMPTS.filter((p) => canSeeMoney || !p.money).map((p) => (
            <Button key={p.intent} size="sm" variant="outline" className="h-7 text-xs" onClick={() => send(p.prompt)}>
              {p.label}
            </Button>
          ))}
        </div>
        {messages.map((m, i) => (
          <div key={i} className={m.from === "you" ? "text-right" : ""}>
            <div
              className={`inline-block max-w-[92%] rounded-lg px-3 py-2 text-left ${
                m.from === "you" ? "bg-accent text-accent-foreground" : "bg-muted"
              }`}
            >
              {m.text}
            </div>
            {m.from === "store" &&
              m.rows.map((row, j) => (
                <div key={j} className="mt-1 flex items-start justify-between gap-2 rounded-md border border-border px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{row.title}</p>
                    {row.detail && <p className="text-xs text-muted-foreground">{row.detail}</p>}
                  </div>
                  {row.badge && <Badge variant="secondary">{row.badge}</Badge>}
                </div>
              ))}
          </div>
        ))}
        {ask.isPending && <Loader2 className="h-4 w-4 animate-spin text-accent" />}
        <div ref={endRef} />
      </div>

      <form
        className="flex gap-2 border-t border-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Orders, pickups, machines..." aria-label="Question" />
        {voice.isSupported && (
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label={voice.isListening ? "Stop listening" : "Speak your question"}
            onClick={voice.toggleListening}
          >
            {voice.isListening ? <MicOff className="h-4 w-4 text-destructive" /> : <Mic className="h-4 w-4" />}
          </Button>
        )}
        <Button type="submit" size="icon" aria-label="Send" disabled={!input.trim() || ask.isPending}>
          <Send className="h-4 w-4" />
        </Button>
      </form>
    </div>
  );
}
