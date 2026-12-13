import { Link } from "react-router-dom";
import { SignUp } from "@/components/SignUp";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/contexts/LanguageContext";

export function SignupPage() {
  const { t, lang } = useLanguage();
  return (
    <div className="relative flex flex-1 items-center justify-center bg-[#100e0c] p-4 text-white">
      <div className="absolute inset-0 -z-10 overflow-hidden">
        <div className="absolute top-0 right-1/4 size-96 rounded-full bg-primary/10 blur-3xl" />
        <div className="absolute bottom-0 left-1/4 size-96 rounded-full bg-primary/5 blur-3xl" />
      </div>

      <div className="w-full max-w-sm space-y-5">
        <div className="space-y-3 text-center">
          <img
            src="/icon-192x192.png"
            alt=""
            className="mx-auto size-14 rounded-2xl shadow-warm"
          />
          <h1 className="text-4xl tracking-tight text-white">
            {t("auth_signupCta")}
          </h1>
          <p className="text-sm text-white/70">
            {lang === "fr"
              ? "Sauvegarde tes menus et retrouve ton historique"
              : "Save your menus and access your history"}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {(lang === "fr"
              ? ["Gratuit", "Sans CB", "Historique"]
              : ["Free", "No card", "History"]
            ).map(label => (
              <span
                key={label}
                className="rounded-full bg-card px-3 py-1 text-xs font-bold text-foreground shadow-warm"
              >
                {label}
              </span>
            ))}
          </div>
        </div>

        <SignUp />

        <p className="text-center text-sm text-muted-foreground">
          {t("auth_hasAccount")}{" "}
          <Button variant="link" className="p-0 h-auto font-medium" asChild>
            <Link to="/login">{t("auth_loginCta")}</Link>
          </Button>
        </p>
      </div>
    </div>
  );
}
