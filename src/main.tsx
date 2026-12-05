import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { SessionProvider } from "./session";
// Self-hosted fonts (the production CSP only allows same-origin fonts).
import "@fontsource-variable/outfit";
import "@fontsource-variable/josefin-sans";
import "./styles/restaurant.css";
import "./styles/app.css";
import "./styles/glass.css";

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
