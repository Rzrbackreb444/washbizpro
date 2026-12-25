import { Link } from "wouter";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { COPPER, BRONZE, STEEL } from "./IndustrialHeader";

interface ProCTAProps {
  headline: string;
  subtext: string;
  ctaLabel?: string;
  ctaHref?: string;
  secondaryLabel?: string;
  secondaryHref?: string;
  testId?: string;
}

export function ProCTA({
  headline,
  subtext,
  ctaLabel = "See plans",
  ctaHref = "/upgrade",
  secondaryLabel,
  secondaryHref,
  testId = "pro-cta",
}: ProCTAProps) {
  return (
    <div className="border-t" style={{ borderColor: STEEL, background: "#08090A" }} data-testid={testId}>
      <div
        className="h-1 w-full"
        style={{ background: "repeating-linear-gradient(45deg, #B87333 0 12px, #08090A 12px 22px)" }}
      />
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 sm:py-16 text-center">
        <div className="flex items-center justify-center gap-2 mb-4">
          <div className="h-px w-10" style={{ background: COPPER }} />
          <span className="text-[10px] font-mono uppercase tracking-[0.3em]" style={{ color: BRONZE }}>
            Restricted · Pro Tier
          </span>
          <div className="h-px w-10" style={{ background: COPPER }} />
        </div>
        <h2 className="text-2xl sm:text-4xl font-black uppercase italic tracking-tight text-white mb-3">
          {headline}
        </h2>
        <p className="text-white/55 max-w-xl mx-auto mb-7 leading-relaxed">{subtext}</p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Link
            href={ctaHref}
              className="h-12 px-7 font-bold text-sm rounded-sm border-0 uppercase tracking-widest inline-flex items-center"
              style={{
                background: COPPER,
                color: "#08090A",
                boxShadow: `0 0 0 1px ${COPPER}66, 0 18px 40px -10px ${COPPER}88`,
              }}
              data-testid="button-pro-cta-primary"
          >
              <ShieldCheck className="w-4 h-4 mr-2" />
              {ctaLabel}
              <ArrowRight className="w-4 h-4 ml-2" />
          </Link>
          {secondaryLabel && secondaryHref && (
            <Link
              href={secondaryHref}
                className="h-12 inline-flex items-center px-6 font-bold text-sm rounded-sm border uppercase tracking-widest"
                style={{ borderColor: STEEL, color: BRONZE, background: "rgba(184,115,51,0.06)" }}
                data-testid="button-pro-cta-secondary"
            >
                {secondaryLabel}
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
