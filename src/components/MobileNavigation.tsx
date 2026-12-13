import { useQuery } from "convex/react";
import { BookOpen, Camera, ChefHat, History, Home, LogIn } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { api } from "../../convex/_generated/api";

const baseItems = [
  { to: "/", label: "Accueil", icon: Home, exact: true },
  { to: "/recettes", label: "Recettes", icon: BookOpen, exact: false },
] as const;

export function MobileNavigation() {
  const { pathname } = useLocation();
  const user = useQuery(api.auth.currentUser);
  const accountItem = user
    ? { to: "/history", label: "Historique", icon: History }
    : { to: "/login", label: "Connexion", icon: LogIn };

  const isActive = (to: string, exact = false) =>
    exact ? pathname === to : pathname === to || pathname.startsWith(`${to}/`);

  return (
    <nav
      className="omq-mobile-nav md:hidden"
      aria-label="Navigation principale"
      data-noads="true"
    >
      <div className="omq-mobile-nav__inner">
        {baseItems.map(({ to, label, icon: Icon, exact }) => (
          <Link
            key={to}
            to={to}
            className={`omq-mobile-nav__item ${isActive(to, exact) ? "is-active" : ""}`}
            aria-current={isActive(to, exact) ? "page" : undefined}
          >
            <Icon aria-hidden="true" />
            <span>{label}</span>
          </Link>
        ))}

        <Link
          to="/#composer"
          className="omq-mobile-nav__create"
          aria-label="Générer un repas"
        >
          <span className="omq-mobile-nav__create-icon">
            <ChefHat aria-hidden="true" />
          </span>
          <span>Générer</span>
        </Link>

        <Link
          to="/plazam"
          className={`omq-mobile-nav__item ${isActive("/plazam") ? "is-active" : ""}`}
          aria-current={isActive("/plazam") ? "page" : undefined}
        >
          <Camera aria-hidden="true" />
          <span>Photo plat</span>
        </Link>

        <Link
          to={accountItem.to}
          className={`omq-mobile-nav__item ${isActive(accountItem.to) ? "is-active" : ""}`}
          aria-current={isActive(accountItem.to) ? "page" : undefined}
        >
          <accountItem.icon aria-hidden="true" />
          <span>{accountItem.label}</span>
        </Link>
      </div>
    </nav>
  );
}
