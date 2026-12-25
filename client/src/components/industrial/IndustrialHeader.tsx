import { ReactNode } from "react";

export const COPPER = "#B87333";
export const BRONZE = "#C8A661";
export const STEEL = "#2A2F35";
export const RUST = "#B45A3C";
export const INK = "#08090A";

interface IndustrialHeaderProps {
  eyebrow?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  badges?: Array<{ label: string; tone?: "copper" | "rust" | "steel" }>;
  rightSlot?: ReactNode;
  testId?: string;
}

export function IndustrialHeader({
  eyebrow = "Classified Intelligence",
  title,
  subtitle,
  badges = [],
  rightSlot,
  testId = "industrial-header",
}: IndustrialHeaderProps) {
  const toneMap = {
    copper: COPPER,
    rust: RUST,
    steel: "#8B95A1",
  } as const;

  return (
    <div
      className="relative rounded-sm border-2 overflow-hidden shadow-2xl"
      style={{
        borderColor: COPPER,
        backgroundColor: INK,
        backgroundImage: "linear-gradient(135deg, rgba(184,115,51,0.10) 0%, #08090A 55%, #0B0D10 100%)",
      }}
      data-testid={testId}
    >
      <div className="absolute top-0 left-0 w-3 h-3 border-t-2 border-l-2" style={{ borderColor: COPPER }} />
      <div className="absolute top-0 right-0 w-3 h-3 border-t-2 border-r-2" style={{ borderColor: COPPER }} />
      <div className="absolute bottom-0 left-0 w-3 h-3 border-b-2 border-l-2" style={{ borderColor: COPPER }} />
      <div className="absolute bottom-0 right-0 w-3 h-3 border-b-2 border-r-2" style={{ borderColor: COPPER }} />
      <div
        className="h-1 w-full"
        style={{ background: "repeating-linear-gradient(45deg, #B87333 0 12px, #08090A 12px 22px)" }}
      />
      <div className="p-6 sm:p-8 text-white">
        <div className="flex items-center gap-2 mb-4">
          <div className="h-px w-10" style={{ background: COPPER }} />
          <span className="text-[10px] font-mono uppercase tracking-[0.3em] text-white/55">{eyebrow}</span>
        </div>
        <div className="flex items-start justify-between gap-6 flex-wrap">
          <div className="flex-1 min-w-[260px]">
            <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black mb-3 leading-tight tracking-tight uppercase italic">
              {title}
            </h1>
            {subtitle && (
              <p className="text-white/65 text-base sm:text-lg max-w-2xl font-mono">{subtitle}</p>
            )}
            {badges.length > 0 && (
              <div className="flex items-center gap-2 mt-4 flex-wrap">
                {badges.map((b, i) => {
                  const c = toneMap[b.tone || "steel"];
                  return (
                    <span
                      key={i}
                      className="font-mono text-[10px] uppercase tracking-widest px-2 py-1 rounded-sm border"
                      style={{ borderColor: c, color: c, background: "rgba(0,0,0,0.3)" }}
                    >
                      {b.label}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
          {rightSlot && <div className="flex-shrink-0">{rightSlot}</div>}
        </div>
      </div>
    </div>
  );
}
