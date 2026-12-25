import { FlaskConical } from "lucide-react";

/**
 * Shown at the top of the screens that still run on built-in sample data
 * (AI Receptionist, Fleet & AI, Pricing AI, HQ & Cloud). An operator must
 * never mistake example numbers for their own store's.
 */
export default function PreviewNotice({ extra }: { extra?: string }) {
  return (
    <div
      role="note"
      data-testid="preview-notice"
      className="border-b border-amber-300 bg-amber-50 text-amber-900"
    >
      <div className="max-w-[1600px] mx-auto px-4 py-2.5 flex items-start gap-2.5 text-sm">
        <FlaskConical className="h-4 w-4 mt-0.5 shrink-0" />
        <p>
          <strong>Preview with sample data.</strong> These numbers are examples, not your store's. Nothing on this
          screen is saved, and it is not connected to your register, phones or machines yet.
          {extra ? ` ${extra}` : ""}
        </p>
      </div>
    </div>
  );
}
