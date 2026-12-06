import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { SessionProvider } from "./session";
// Self-hosted fonts (the production CSP only allows same-origin fonts).
import "@fontsource-variable/outfit";
// Josefin Sans as static weights, not the variable font: the variable file's "x" (and "k", "X")
// is drawn as overlapping outlines without the overlap flag, which some renderers fill with a
// gap where the strokes cross ("Expense Tracker" showed a broken x). Static fonts don't have that problem.
import "@fontsource/josefin-sans/400.css";
import "@fontsource/josefin-sans/500.css";
import "@fontsource/josefin-sans/600.css";
import "@fontsource/josefin-sans/700.css";
import "./styles/restaurant.css";
import "./styles/app.css";
import "./styles/glass.css";
// Red, black and glass theme: all colours live in theme.css; dark.css applies them app-wide.
import "./styles/theme.css";
import "./styles/dark.css";

document.body.classList.add("platform");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <App />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
