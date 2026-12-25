import { Link } from "wouter";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { NAVY, NAVY_DEEP, TEAL } from "./PageHeader";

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
    <div className="border-t" style={{ borderColor: TEAL, background: NAVY }} data-testid={testId}>
      <div
        className="h-1 w-full"
        style={{ background: `repeating-linear-gradient(45deg, ${TEAL} 0 12px, ${NAVY_DEEP} 12px 22px)` }}
      />
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 sm:py-16 text-center">
        <div className="flex items-center justify-center gap-2 mb-4">
          <div className="h-px w-10" style={{ background: TEAL }} />
          <span className="text-[10px] font-semibold uppercase tracking-[0.3em]" style={{ color: TEAL }}>
            WashBizPro · Pro Tier
          </span>
          <div className="h-px w-10" style={{ background: TEAL }} />
        </div>
        <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-white mb-3">
          {headline}
        </h2>
        <p className="text-white/65 max-w-xl mx-auto mb-7 leading-relaxed">{subtext}</p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Link
            href={ctaHref}
              className="h-12 px-7 font-bold text-sm rounded-md border-0 inline-flex items-center text-white"
              style={{
                background: TEAL,
                boxShadow: `0 0 0 1px ${TEAL}66, 0 18px 40px -10px ${TEAL}88`,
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
                className="h-12 inline-flex items-center px-6 font-bold text-sm rounded-md border text-white"
                style={{ borderColor: "rgba(255,255,255,0.4)", background: "rgba(255,255,255,0.06)" }}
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
