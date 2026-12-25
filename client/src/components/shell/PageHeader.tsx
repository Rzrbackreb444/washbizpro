import { ReactNode } from "react";

/** WashBizPro design tokens for the page-shell components. */
export const NAVY = "#1d3f63";
export const NAVY_DEEP = "#12293f";
export const TEAL = "#17b3a6";
export const TEAL_DARK = "#0e8f84";
export const SLATE = "#8b95a1";

interface PageHeaderProps {
  eyebrow?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  badges?: Array<{ label: string; tone?: "teal" | "navy" | "slate" }>;
  rightSlot?: ReactNode;
  testId?: string;
}

export function PageHeader({
  eyebrow = "WashBizPro",
  title,
  subtitle,
  badges = [],
  rightSlot,
  testId = "page-header",
}: PageHeaderProps) {
  const toneMap = {
    teal: TEAL,
    navy: "#9fc3e8",
    slate: "#b6c2cf",
  } as const;

  return (
    <div
      className="relative rounded-lg border overflow-hidden shadow-md"
      style={{
        borderColor: TEAL,
        backgroundColor: NAVY,
        backgroundImage: `linear-gradient(135deg, ${NAVY} 0%, ${NAVY_DEEP} 100%)`,
      }}
      data-testid={testId}
    >
      <div className="absolute top-0 left-0 w-3 h-3 border-t-2 border-l-2" style={{ borderColor: TEAL }} />
      <div className="absolute top-0 right-0 w-3 h-3 border-t-2 border-r-2" style={{ borderColor: TEAL }} />
      <div className="absolute bottom-0 left-0 w-3 h-3 border-b-2 border-l-2" style={{ borderColor: TEAL }} />
      <div className="absolute bottom-0 right-0 w-3 h-3 border-b-2 border-r-2" style={{ borderColor: TEAL }} />
      <div
        className="h-1 w-full"
        style={{ background: `repeating-linear-gradient(45deg, ${TEAL} 0 12px, ${NAVY_DEEP} 12px 22px)` }}
      />
      <div className="p-6 sm:p-8 text-white">
        <div className="flex items-center gap-2 mb-4">
          <div className="h-px w-10" style={{ background: TEAL }} />
          <span className="text-[10px] font-semibold uppercase tracking-[0.3em]" style={{ color: TEAL }}>{eyebrow}</span>
        </div>
        <div className="flex items-start justify-between gap-6 flex-wrap">
          <div className="flex-1 min-w-[260px]">
            <h1 className="text-3xl sm:text-4xl lg:text-5xl font-extrabold mb-3 leading-tight tracking-tight">
              {title}
            </h1>
            {subtitle && (
              <p className="text-white/70 text-base sm:text-lg max-w-2xl">{subtitle}</p>
            )}
            {badges.length > 0 && (
              <div className="flex items-center gap-2 mt-4 flex-wrap">
                {badges.map((b, i) => {
                  const c = toneMap[b.tone || "slate"];
                  return (
                    <span
                      key={i}
                      className="text-[10px] font-semibold uppercase tracking-widest px-2 py-1 rounded-md border"
                      style={{ borderColor: c, color: c, background: "rgba(255,255,255,0.06)" }}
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
