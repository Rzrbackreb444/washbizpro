import { ReactNode } from "react";
import { NAVY, TEAL } from "./PageHeader";

interface AccentBorderProps {
  children: ReactNode;
  label?: string;
  testId?: string;
}

export function AccentBorder({ children, label, testId = "accent-border" }: AccentBorderProps) {
  const stripe = `repeating-linear-gradient(45deg, ${TEAL} 0 12px, ${NAVY} 12px 22px)`;
  return (
    <div
      className="relative rounded-lg border overflow-hidden bg-card"
      style={{ borderColor: "#d7dee6" }}
      data-testid={testId}
    >
      <div className="h-1 w-full" style={{ background: stripe }} />
      {label && (
        <div
          className="px-4 py-2 border-b text-[10px] font-semibold uppercase tracking-[0.25em]"
          style={{ borderColor: "#d7dee6", color: NAVY, background: "rgba(23,179,166,0.08)" }}
        >
          {label}
        </div>
      )}
      <div className="relative">{children}</div>
      <div className="h-1 w-full" style={{ background: stripe }} />
    </div>
  );
}
