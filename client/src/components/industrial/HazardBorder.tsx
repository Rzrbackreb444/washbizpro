import { ReactNode } from "react";
import { COPPER, STEEL } from "./IndustrialHeader";

interface HazardBorderProps {
  children: ReactNode;
  label?: string;
  testId?: string;
}

export function HazardBorder({ children, label, testId = "hazard-border" }: HazardBorderProps) {
  return (
    <div
      className="relative rounded-sm border overflow-hidden"
      style={{ borderColor: STEEL, background: "#0B0D10" }}
      data-testid={testId}
    >
      <div
        className="h-1 w-full"
        style={{ background: "repeating-linear-gradient(45deg, #B87333 0 12px, #08090A 12px 22px)" }}
      />
      {label && (
        <div
          className="px-4 py-2 border-b text-[10px] font-mono uppercase tracking-[0.25em]"
          style={{ borderColor: STEEL, color: COPPER, background: "rgba(184,115,51,0.06)" }}
        >
          {label}
        </div>
      )}
      <div className="relative">{children}</div>
      <div
        className="h-1 w-full"
        style={{ background: "repeating-linear-gradient(45deg, #B87333 0 12px, #08090A 12px 22px)" }}
      />
    </div>
  );
}
