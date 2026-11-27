import { useEffect, useState } from "react";
import Icon from "./Icon";
import { initialTheme, type Theme } from "../shared";

/** The light/dark switch: it keeps the theme (`data-theme` of the page) and the human's pick (`theme-pick`). */
export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    localStorage.setItem("theme-pick", next);
    setTheme(next);
  };
  return (
    <button
      type="button"
      title={theme === "dark" ? "Switch to light" : "Switch to dark"}
      onClick={flip}
    >
      <Icon name={theme === "dark" ? "sun" : "moon"} />
    </button>
  );
}
