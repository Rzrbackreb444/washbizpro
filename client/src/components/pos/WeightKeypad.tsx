import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Delete } from "lucide-react";

/**
 * Numeric keypad for register weight entry. Counter staff tap digits on a
 * big pad instead of typing into a small per-card text input — every key is
 * at least 56px tall. Confirming adds the service to the cart in the same
 * tap, keeping a drop-off at: tap weight → tap digits → Add (3 actions).
 */
export default function WeightKeypad({
  open,
  serviceName,
  initialValue,
  onConfirm,
  onClose,
}: {
  open: boolean;
  serviceName: string;
  initialValue: string;
  onConfirm: (weight: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initialValue);

  useEffect(() => {
    if (open) setValue(initialValue);
  }, [open, initialValue]);

  const press = (key: string) => {
    setValue((prev) => {
      if (key === "back") return prev.slice(0, -1);
      if (key === "clear") return "";
      if (key === ".") {
        if (prev.includes(".")) return prev;
        return prev === "" ? "0." : prev + ".";
      }
      // max 3 integer digits + 1 decimal place (e.g. 999.9 lb)
      const [intPart, decPart] = prev.split(".");
      if (decPart !== undefined && decPart.length >= 1) return prev;
      if (decPart === undefined && intPart.replace("-", "").length >= 3 && prev !== "") return prev;
      return (prev === "0" ? key : prev + key).slice(0, 5);
    });
  };

  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "back"];
  const numeric = parseFloat(value);
  const valid = Number.isFinite(numeric) && numeric > 0;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-xs">
        <DialogHeader>
          <DialogTitle>{serviceName} — weight</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div
            className="border rounded-lg py-3 px-4 text-center text-3xl font-bold tabular-nums min-h-[64px] flex items-center justify-center"
            aria-live="polite"
          >
            {value || "0"}
            <span className="text-base font-normal text-muted-foreground ml-2">lb</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {keys.map((key) => (
              <Button
                key={key}
                type="button"
                variant="outline"
                className="min-h-[56px] text-xl"
                onClick={() => press(key)}
                aria-label={key === "back" ? "Backspace" : key}
              >
                {key === "back" ? <Delete className="h-6 w-6" /> : key}
              </Button>
            ))}
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              className="min-h-[52px]"
              onClick={() => press("clear")}
            >
              Clear
            </Button>
            <Button
              type="button"
              className="flex-1 min-h-[52px] bg-accent hover:bg-accent/90 text-accent-foreground text-base"
              disabled={!valid}
              onClick={() => onConfirm(value)}
            >
              Add to Cart
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
