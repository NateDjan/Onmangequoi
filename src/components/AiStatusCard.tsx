import { CircleAlert, Clock3, Crown } from "lucide-react";
import { Link } from "react-router-dom";
import { useLanguage } from "@/contexts/LanguageContext";

type AiStatusKind = "quota" | "outage" | "error";

export function classifyAiStatus(message: string): AiStatusKind {
  const text = message.toLowerCase();
  if (
    text.includes("indisponible") ||
    text.includes("unavailable") ||
    text.includes("décompté") ||
    text.includes("not counted") ||
    text.includes("quelques minutes") ||
    text.includes("few minutes")
  ) {
    return "outage";
  }
  if (
    text.includes("limite") ||
    text.includes("limit") ||
    text.includes("passe à pro") ||
    text.includes("upgrade to pro") ||
    text.includes("illimité") ||
    text.includes("unlimited")
  ) {
    return "quota";
  }
  return "error";
}

/** Friendly presentation of the existing AI error copy. Does not rewrite it. */
export function AiStatusCard({ message }: { message: string }) {
  const { lang } = useLanguage();
  const kind = classifyAiStatus(message);

  if (kind === "quota") {
    return (
      <div
        role="status"
        className="rounded-2xl border border-amber-700/20 bg-gradient-to-br from-amber-50 to-orange-50 px-4 py-4 text-left shadow-warm dark:border-amber-300/20 dark:from-amber-950/50 dark:to-orange-950/30"
      >
        <div className="flex gap-3">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-amber-500/15 text-amber-800 dark:text-amber-200">
            <Crown className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 space-y-2.5">
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-amber-800 dark:text-amber-200">
              {lang === "fr" ? "Limite du jour" : "Daily limit"}
            </p>
            <p className="text-sm font-medium leading-relaxed text-foreground">
              {message}
            </p>
            <Link
              to="/pricing"
              className="inline-flex h-11 items-center rounded-full bg-primary px-4 text-sm font-bold text-primary-foreground shadow-cta focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              {lang === "fr" ? "Découvrir Pro" : "See Pro"}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (kind === "outage") {
    return (
      <div
        role="status"
        className="rounded-2xl border border-border bg-secondary/80 px-4 py-4 text-left shadow-warm"
      >
        <div className="flex gap-3">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-card text-primary">
            <Clock3 className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 space-y-1">
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-primary">
              {lang === "fr" ? "On revient très vite" : "Back in a moment"}
            </p>
            <p className="text-sm font-medium leading-relaxed text-foreground">
              {message}
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="flex gap-3 rounded-2xl border border-destructive/25 bg-destructive/10 px-4 py-3.5 text-left"
    >
      <CircleAlert
        className="mt-0.5 size-5 shrink-0 text-destructive"
        aria-hidden="true"
      />
      <p className="text-sm font-medium leading-relaxed text-destructive">
        {message}
      </p>
    </div>
  );
}
