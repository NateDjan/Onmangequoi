import { useAction, useConvexAuth, useQuery } from "convex/react";
import {
  ArrowLeft,
  Check,
  Crown,
  ExternalLink,
  Sparkles,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/contexts/LanguageContext";
import { api } from "../../convex/_generated/api";

export function PricingPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { t, lang } = useLanguage();
  const { isAuthenticated } = useConvexAuth();
  const status = useQuery(api.subscriptions.getStatus);
  const [period, setPeriod] = useState<"monthly" | "yearly">("yearly");
  const [loading, setLoading] = useState(false);
  const [portalLoading, setPortalLoading] = useState(false);

  const createCheckoutSession = useAction(api.stripe.createCheckoutSession);
  const createPortalSession = useAction(api.stripe.createPortalSession);

  // Handle success/cancel redirects from Stripe
  useEffect(() => {
    if (searchParams.get("success") === "1") {
      toast.success(
        lang === "fr"
          ? "🎉 Abonnement Pro activé ! Profite de toutes les fonctionnalités."
          : "🎉 Pro subscription activated! Enjoy all features.",
      );
    }
    if (searchParams.get("cancelled") === "1") {
      toast.info(lang === "fr" ? "Paiement annulé." : "Payment cancelled.");
    }
  }, [searchParams, lang]);

  // Auto-trigger checkout after login redirect (e.g. ?autocheckout=1&period=yearly)
  useEffect(() => {
    if (
      searchParams.get("autocheckout") === "1" &&
      isAuthenticated &&
      status &&
      !status.isPro
    ) {
      const savedPeriod = searchParams.get("period") as
        | "monthly"
        | "yearly"
        | null;
      if (savedPeriod === "monthly" || savedPeriod === "yearly") {
        setPeriod(savedPeriod);
      }
      // Small delay to let Convex auth settle
      const timer = setTimeout(() => {
        void handleUpgradeAction(savedPeriod ?? period);
      }, 500);
      return () => clearTimeout(timer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, status]);

  const handleUpgradeAction = async (billingPeriod: "monthly" | "yearly") => {
    setLoading(true);
    try {
      const { url } = await createCheckoutSession({ billingPeriod });
      window.location.href = url;
    } catch (err) {
      console.error(err);
      toast.error(
        lang === "fr"
          ? "Erreur lors de la création du paiement."
          : "Error creating payment session.",
      );
      setLoading(false);
    }
  };

  const handleUpgrade = async () => {
    // If not authenticated, redirect to login/signup first, then come back to auto-checkout
    if (!isAuthenticated) {
      navigate(`/login?from=pricing&period=${period}`);
      return;
    }
    await handleUpgradeAction(period);
  };

  const handleManage = async () => {
    setPortalLoading(true);
    try {
      const { url } = await createPortalSession({});
      window.location.href = url;
    } catch (err) {
      console.error(err);
      toast.error(
        lang === "fr"
          ? "Erreur lors de l'ouverture du portail."
          : "Error opening billing portal.",
      );
      setPortalLoading(false);
    }
  };

  const freeFeatures = [
    lang === "fr" ? "3 suggestions par jour" : "3 suggestions per day",
    lang === "fr" ? "Recettes de base" : "Basic recipes",
    lang === "fr" ? "Publicités" : "Ads included",
  ];

  const proFeatures = [
    lang === "fr" ? "Suggestions illimitées" : "Unlimited suggestions",
    lang === "fr" ? "Sans publicité" : "Ad-free experience",
    lang === "fr" ? "Scan frigo avancé" : "Advanced fridge scan",
    lang === "fr" ? "Planning semaine" : "Weekly meal planning",
    lang === "fr" ? "Liste de courses" : "Shopping list",
    lang === "fr" ? "Support prioritaire" : "Priority support",
  ];

  return (
    <div className="flex flex-1 flex-col items-center bg-[#100e0c] px-4 py-8 text-[#f6f1e8] md:py-12">
      <div className="w-full max-w-lg space-y-8">
        {/* Back */}
        <button
          type="button"
          onClick={() => navigate("/")}
          className="flex items-center gap-1.5 text-sm font-semibold text-white/80 transition hover:text-white"
        >
          <ArrowLeft className="size-4" />
          {t("back")}
        </button>

        {/* Title */}
        <div className="space-y-3 text-center">
          <div className="mx-auto grid size-16 place-items-center rounded-[1.25rem] bg-gradient-to-br from-amber-400 to-primary shadow-cta">
            <Crown className="size-8 text-white" />
          </div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary">
            {lang === "fr" ? "Cuisine sans compter" : "Cook without counting"}
          </p>
          <h1 className="text-5xl leading-[0.95] text-white">
            {t("pricing_title")}
          </h1>
          <p className="mx-auto max-w-sm text-white/70">
            {t("pricing_subtitle")}
          </p>
        </div>

        {/* Period toggle — only show if not already pro */}
        {!status?.isPro && (
          <div className="flex justify-center">
            <div className="inline-flex gap-1 rounded-full bg-secondary p-1">
              <button
                type="button"
                onClick={() => setPeriod("monthly")}
                className={`h-11 rounded-full px-4 text-sm font-bold transition ${
                  period === "monthly"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t("pricing_monthly")}
              </button>
              <button
                type="button"
                onClick={() => setPeriod("yearly")}
                className={`flex h-11 items-center gap-1.5 rounded-full px-4 text-sm font-bold transition ${
                  period === "yearly"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t("pricing_yearly")}
                <span className="text-[10px] font-bold text-green-500 bg-green-500/10 px-1.5 py-0.5 rounded-full">
                  {t("pricing_yearlyDiscount")}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Plans */}
        <div className="grid gap-4 pt-2 sm:grid-cols-2">
          {/* Free plan */}
          <div className="order-2 space-y-5 rounded-[1.6rem] border border-border/80 bg-card p-6 shadow-warm sm:order-1">
            <div>
              <h3 className="text-lg font-bold text-foreground">
                {t("pricing_free")}
              </h3>
              <div className="mt-2">
                <span className="text-3xl font-bold text-foreground">0€</span>
                <span className="text-muted-foreground text-sm">
                  {t("pricing_perMonth")}
                </span>
              </div>
            </div>

            <ul className="space-y-2.5">
              {freeFeatures.map(f => (
                <li
                  key={f}
                  className="flex items-start gap-2 text-sm text-muted-foreground"
                >
                  <Check className="size-4 text-muted-foreground/60 mt-0.5 shrink-0" />
                  {f}
                </li>
              ))}
            </ul>

            <Button
              variant="outline"
              className="w-full"
              disabled={!status?.isPro}
            >
              {status?.isPro
                ? lang === "fr"
                  ? "Plan actuel"
                  : "Current plan"
                : t("pricing_currentPlan")}
            </Button>
          </div>

          {/* Pro plan */}
          <div className="relative order-1 space-y-5 overflow-visible rounded-[1.6rem] border-2 border-primary bg-gradient-to-b from-amber-50/80 to-card p-6 pt-8 shadow-warm dark:from-amber-950/20 sm:order-2">
            <div className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-primary px-3 py-1 text-[11px] font-bold text-primary-foreground shadow-cta">
              {lang === "fr" ? "Le plus choisi" : "Most loved"}
            </div>
            <div className="absolute top-0 right-0 h-24 w-24 bg-gradient-to-bl from-primary/15 to-transparent" />

            <div className="relative">
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-bold text-foreground">
                  {t("pricing_pro")}
                </h3>
                <span className="text-[10px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-full flex items-center gap-1">
                  <Sparkles className="size-3" /> PRO
                </span>
              </div>
              {status?.isPro ? (
                <div className="mt-2">
                  <span className="text-3xl font-bold text-foreground">
                    {status.billingPeriod === "monthly" ? "3,99€" : "29,99€"}
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {status.billingPeriod === "monthly"
                      ? t("pricing_perMonth")
                      : t("pricing_perYear")}
                  </span>
                  {status.currentPeriodEnd && (
                    <p className="text-xs text-muted-foreground mt-1">
                      {lang === "fr" ? "Renouvellement le" : "Renews on"}{" "}
                      {new Date(status.currentPeriodEnd).toLocaleDateString(
                        lang === "fr" ? "fr-FR" : "en-GB",
                        { day: "numeric", month: "long", year: "numeric" },
                      )}
                    </p>
                  )}
                </div>
              ) : (
                <div className="mt-2">
                  <span className="text-3xl font-bold text-foreground">
                    {period === "monthly" ? "3,99€" : "29,99€"}
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {period === "monthly"
                      ? t("pricing_perMonth")
                      : t("pricing_perYear")}
                  </span>
                  {period === "yearly" && (
                    <p className="text-xs text-green-500 mt-1 font-medium">
                      = 2,50€{t("pricing_perMonth")}
                    </p>
                  )}
                </div>
              )}
            </div>

            <ul className="space-y-2.5">
              {proFeatures.map(f => (
                <li
                  key={f}
                  className="flex items-start gap-2.5 text-sm text-foreground"
                >
                  <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-primary/15 text-primary">
                    <Check className="size-3.5" />
                  </span>
                  {f}
                </li>
              ))}
            </ul>

            {status?.isPro ? (
              <Button
                variant="outline"
                className="w-full gap-2"
                onClick={handleManage}
                disabled={portalLoading}
              >
                <ExternalLink className="size-4" />
                {portalLoading
                  ? lang === "fr"
                    ? "Chargement..."
                    : "Loading..."
                  : lang === "fr"
                    ? "Gérer mon abonnement"
                    : "Manage subscription"}
              </Button>
            ) : (
              <Button
                className="h-12 w-full gap-2 rounded-full text-base shadow-cta"
                onClick={handleUpgrade}
                disabled={loading}
              >
                <Zap className="size-4" />
                {loading
                  ? lang === "fr"
                    ? "Redirection..."
                    : "Redirecting..."
                  : t("pricing_upgrade")}
              </Button>
            )}
          </div>
        </div>

        {/* Usage info for logged in users */}
        {status && !status.isPro && (
          <div className="text-center">
            <p className="text-sm text-muted-foreground">
              {status.usage}/{status.limit} {t("usage_remaining")}
            </p>
          </div>
        )}

        {/* Notice for unauthenticated users */}
        {!isAuthenticated && (
          <div className="rounded-2xl border border-primary/20 bg-primary/5 px-4 py-3 text-center text-sm text-muted-foreground">
            {lang === "fr"
              ? "💡 Un compte est créé automatiquement lors du paiement si tu n'en as pas encore."
              : "💡 An account is automatically created at checkout if you don't have one yet."}
          </div>
        )}

        {/* Security badges */}
        <div className="flex items-center justify-center gap-4 text-xs text-muted-foreground">
          <span>
            🔒{" "}
            {lang === "fr"
              ? "Paiement sécurisé Stripe"
              : "Secure payment via Stripe"}
          </span>
          <span>·</span>
          <span>
            {lang === "fr"
              ? "Annulation possible à tout moment"
              : "Cancel anytime"}
          </span>
        </div>
      </div>
    </div>
  );
}
