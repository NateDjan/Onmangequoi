import { useQuery } from "convex/react";
import { ArrowLeft, ChefHat, Clock, Sparkles, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useLanguage } from "@/contexts/LanguageContext";
import { api } from "../../convex/_generated/api";

function usePageMeta(
  title: string,
  description: string,
  image?: string,
  url?: string,
) {
  useEffect(() => {
    document.title = title;
    const setMeta = (name: string, content: string, prop?: string) => {
      const selector = prop
        ? `meta[property="${prop}"]`
        : `meta[name="${name}"]`;
      let el = document.querySelector(selector) as HTMLMetaElement | null;
      if (!el) {
        el = document.createElement("meta");
        if (prop) el.setAttribute("property", prop);
        else el.setAttribute("name", name);
        document.head.appendChild(el);
      }
      el.setAttribute("content", content);
    };
    setMeta("description", description);
    setMeta("", title, "og:title");
    setMeta("", description, "og:description");
    if (image) setMeta("", image, "og:image");
    if (url) setMeta("", url, "og:url");
    setMeta("", "article", "og:type");

    return () => {
      document.title = "On Mange Quoi ?";
    };
  }, [title, description, image, url]);
}

export function RecipePage() {
  const { slug } = useParams<{ slug: string }>();
  const { t, lang } = useLanguage();
  const recipe = useQuery(
    api.publicRecipes.getBySlug,
    slug ? { slug } : "skip",
  );
  const [stepMode, setStepMode] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [checked, setChecked] = useState<Record<number, boolean>>({});

  usePageMeta(
    recipe
      ? `${recipe.name} — ${lang === "fr" ? "Recette IA" : "AI Recipe"} | ${t("appName")}`
      : `${lang === "fr" ? "Recette" : "Recipe"} — ${t("appName")}`,
    recipe
      ? `${recipe.description} | ${recipe.cookingTime}, ${recipe.difficulty}, ${recipe.servings} ${lang === "fr" ? "pers." : "serv."}`
      : "",
    recipe?.imageUrl || "https://onmangequoi.net/og-image.png",
    slug ? `https://onmangequoi.net/recette/${slug}` : undefined,
  );

  useEffect(() => {
    if (!recipe) return;
    const jsonLd = {
      "@context": "https://schema.org",
      "@type": "Recipe",
      name: recipe.name,
      description: recipe.description,
      image: recipe.imageUrl || "https://onmangequoi.net/og-image.png",
      author: {
        "@type": "Organization",
        name: "On Mange Quoi ?",
        url: "https://onmangequoi.net",
      },
      datePublished: new Date(recipe.createdAt).toISOString().split("T")[0],
      prepTime: `PT${parseInt(recipe.cookingTime) || 30}M`,
      totalTime: `PT${parseInt(recipe.cookingTime) || 30}M`,
      recipeYield: `${recipe.servings} ${lang === "fr" ? "personnes" : "servings"}`,
      recipeCategory:
        recipe.recipeType || (lang === "fr" ? "Plat principal" : "Main course"),
      recipeCuisine: lang === "fr" ? "Française" : "French",
      recipeIngredient: recipe.ingredients,
      recipeInstructions: recipe.steps.map((step: string, i: number) => ({
        "@type": "HowToStep",
        position: i + 1,
        text: step,
      })),
    };
    const script = document.createElement("script");
    script.type = "application/ld+json";
    script.id = "recipe-jsonld";
    script.textContent = JSON.stringify(jsonLd);
    document.head.appendChild(script);
    return () => {
      document.getElementById("recipe-jsonld")?.remove();
    };
  }, [recipe, lang]);

  if (recipe === undefined) {
    return (
      <div
        className="min-h-screen bg-background"
        role="status"
        aria-busy="true"
        aria-label={t("loading")}
      >
        <div className="mx-auto max-w-2xl space-y-4 px-4 py-6">
          <div className="omq-skeleton h-8 w-40 rounded-full" />
          <div className="omq-skeleton aspect-[16/10] w-full rounded-[1.6rem]" />
          <div className="omq-skeleton h-8 w-3/4" />
          <div className="omq-skeleton h-4 w-full" />
          <div className="omq-skeleton h-4 w-5/6" />
        </div>
      </div>
    );
  }

  if (!recipe) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background px-4 text-center">
        <div className="grid size-16 place-items-center rounded-2xl bg-card text-3xl shadow-warm">
          🍽️
        </div>
        <h1 className="text-2xl text-foreground">
          {lang === "fr" ? "Recette introuvable" : "Recipe not found"}
        </h1>
        <p className="max-w-sm text-muted-foreground">
          {lang === "fr"
            ? "Cette recette n'existe pas ou a été supprimée."
            : "This recipe doesn't exist or has been deleted."}
        </p>
        <Link
          to="/"
          className="inline-flex h-11 items-center gap-1.5 rounded-full bg-primary px-5 font-bold text-primary-foreground shadow-cta"
        >
          <ArrowLeft className="size-4" />{" "}
          {lang === "fr" ? "Retour à l'accueil" : "Back to home"}
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="omq-topbar sticky top-0 z-50 border-b backdrop-blur-xl">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center gap-3">
          <Link
            to="/recettes"
            className="text-muted-foreground hover:text-foreground transition"
          >
            <ArrowLeft className="size-5" />
          </Link>
          <Link to="/" className="flex items-center gap-2">
            <img
              src="/icon-192x192.png"
              alt={t("appName")}
              className="size-7 rounded-lg"
            />
            <span className="font-bold text-foreground text-sm">
              {t("appName")}
            </span>
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-6 px-4 py-6">
        <div className="relative -mx-4 aspect-[4/5] overflow-hidden bg-[#100e0c] sm:mx-0 sm:rounded-[1.6rem]">
          {recipe.imageUrl ? (
            <img
              src={recipe.imageUrl}
              alt={recipe.name}
              className="h-full w-full object-cover"
              loading="eager"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-primary/20 to-primary/5">
              <span className="text-6xl">🍽️</span>
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black via-black/20 to-transparent" />
          <h1 className="absolute inset-x-0 bottom-0 px-5 pb-6 text-4xl leading-[0.95] text-white sm:text-5xl">
            {recipe.name}
          </h1>
        </div>

        <div className="space-y-3">
          <h2 className="sr-only">{recipe.name}</h2>
          <p className="text-muted-foreground text-base leading-relaxed">
            {recipe.description}
          </p>
          <div className="flex flex-wrap gap-3 text-sm text-muted-foreground">
            <span className="flex items-center gap-1.5 bg-secondary rounded-full px-3 py-1">
              <Clock className="size-3.5" /> {recipe.cookingTime}
            </span>
            <span className="flex items-center gap-1.5 bg-secondary rounded-full px-3 py-1">
              <ChefHat className="size-3.5" /> {recipe.difficulty}
            </span>
            <span className="flex items-center gap-1.5 bg-secondary rounded-full px-3 py-1">
              <Users className="size-3.5" /> {recipe.servings}{" "}
              {lang === "fr" ? "pers." : "serv."}
            </span>
          </div>
        </div>

        <section className="space-y-3 rounded-[1.4rem] bg-card p-5 shadow-warm">
          <h2 className="text-lg text-foreground">
            🥕 {lang === "fr" ? "Ingrédients" : "Ingredients"}
          </h2>
          <ul className="space-y-2">
            {recipe.ingredients.map((ing: string, i: number) => (
              <li key={i}>
                <label className="flex items-start gap-2.5 text-foreground/90">
                  <input
                    type="checkbox"
                    className="mt-1 size-4 accent-[var(--primary)]"
                    checked={!!checked[i]}
                    onChange={() =>
                      setChecked(current => ({ ...current, [i]: !current[i] }))
                    }
                  />
                  <span
                    className={
                      checked[i] ? "text-muted-foreground line-through" : ""
                    }
                  >
                    {ing}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </section>

        <section className="space-y-3 rounded-[1.4rem] bg-warm p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg text-foreground">
              📝 {lang === "fr" ? "Préparation" : "Instructions"}
            </h2>
            <button
              type="button"
              onClick={() => setStepMode(value => !value)}
              className="h-9 rounded-full bg-primary/10 px-3 text-xs font-bold text-primary"
            >
              {stepMode
                ? lang === "fr"
                  ? "Tout voir"
                  : "See all"
                : lang === "fr"
                  ? "Pas à pas"
                  : "Step by step"}
            </button>
          </div>
          {stepMode ? (
            <div className="space-y-3">
              <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">
                {lang === "fr" ? "Étape" : "Step"} {stepIndex + 1} /{" "}
                {recipe.steps.length}
              </p>
              <p className="text-base leading-relaxed">
                {recipe.steps[stepIndex]}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={stepIndex === 0}
                  onClick={() => setStepIndex(index => index - 1)}
                  className="h-11 flex-1 rounded-full border border-border text-sm font-bold disabled:opacity-40"
                >
                  {lang === "fr" ? "Précédent" : "Previous"}
                </button>
                <button
                  type="button"
                  disabled={stepIndex >= recipe.steps.length - 1}
                  onClick={() => setStepIndex(index => index + 1)}
                  className="h-11 flex-1 rounded-full bg-primary text-sm font-bold text-primary-foreground disabled:opacity-40"
                >
                  {lang === "fr" ? "Suivant" : "Next"}
                </button>
              </div>
            </div>
          ) : (
            <ol className="space-y-4">
              {recipe.steps.map((step: string, i: number) => (
                <li key={i} className="flex gap-3">
                  <span className="shrink-0 flex items-center justify-center size-7 rounded-full bg-primary/10 text-primary font-bold text-sm">
                    {i + 1}
                  </span>
                  <p className="text-foreground/90 leading-relaxed pt-0.5">
                    {step}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="rounded-2xl bg-gradient-to-br from-primary/10 to-primary/5 border border-primary/20 p-6 text-center space-y-3">
          <Sparkles className="size-8 text-primary mx-auto" />
          <h3 className="text-lg font-bold text-foreground">
            {lang === "fr"
              ? "Cette recette a été générée par IA 🤖"
              : "This recipe was generated by AI 🤖"}
          </h3>
          <p className="text-muted-foreground text-sm">
            {lang === "fr"
              ? "Prends en photo ton frigo et reçois des recettes personnalisées en quelques secondes."
              : "Take a photo of your fridge and get personalized recipes in seconds."}
          </p>
          <Link
            to="/"
            className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-6 font-bold text-primary-foreground shadow-cta transition hover:bg-primary/90"
          >
            {lang === "fr"
              ? `Essayer ${t("appName")} →`
              : `Try ${t("appName")} →`}
          </Link>
        </section>
      </main>

      <footer className="max-w-2xl mx-auto px-4 py-8 border-t border-surface-border text-center">
        <p className="text-xs text-muted-foreground">
          © {new Date().getFullYear()} {t("appName")} —{" "}
          {lang === "fr"
            ? "Recettes générées par intelligence artificielle."
            : "Recipes generated by artificial intelligence."}
        </p>
      </footer>
    </div>
  );
}
