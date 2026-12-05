// Public home page. Sleek black and red: a grid with light running along it, a glowing horizon, few words.
// Styles live in styles/home.css (scoped to .home). Everything animated is pure CSS and stops under reduced motion.
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import "../styles/home.css";
import { api } from "../api";
import { useSession } from "../session";
import { Icon, useDocumentTitle } from "../components/ui";
import { BrandRow } from "./AuthPages";

const HEADLINE = ["Less", "admin.", "More", "business."];

// Light pulses that run along the hero grid lines (row/column = which line, d = delay, s = duration).
const BEAMS_X = [{ row: 2, d: 0, s: 6 }, { row: 5, d: 2.4, s: 7.5 }, { row: 8, d: 4.2, s: 6.5 }];
const BEAMS_Y = [{ col: 3, d: 1.2, s: 5.5 }, { col: 14, d: 3.4, s: 6 }, { col: 9, d: 5.6, s: 7 }];

// Seeded demo businesses, shown only when they exist on this server.
const DEMO_SLUGS = ["amicable", "harbor-point-realty"];
interface DemoBiz { name: string; slug: string; description: string | null; isDemo: boolean; features: { ordering: boolean; phone: boolean; chat: boolean } }

function useDemoBusinesses(): DemoBiz[] {
  const [demos, setDemos] = useState<DemoBiz[]>([]);
  useEffect(() => {
    let live = true;
    Promise.all(DEMO_SLUGS.map((slug) => api<DemoBiz>(`/api/public/${slug}`).catch(() => null))).then((list) => {
      if (live) setDemos(list.filter((b): b is DemoBiz => !!b && b.isDemo));
    });
    return () => { live = false; };
  }, []);
  return demos;
}

/** Fade sections in as they scroll into view (only once the script has run, so nothing is ever stuck hidden). */
function useReveal(deps: unknown[]) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    el.classList.add("hp-js");
    const items = el.querySelectorAll<HTMLElement>("[data-reveal]:not(.is-in)");
    if (!("IntersectionObserver" in window)) {
      items.forEach((i) => i.classList.add("is-in"));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add("is-in");
          io.unobserve(e.target);
        }
      }),
      { rootMargin: "0px 0px -8% 0px", threshold: 0.15 },
    );
    items.forEach((i) => io.observe(i));
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return root;
}

/** A soft red light that follows the pointer across the feature cells. */
function spotlight(e: MouseEvent<HTMLElement>) {
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty("--mx", `${e.clientX - r.left}px`);
  e.currentTarget.style.setProperty("--my", `${e.clientY - r.top}px`);
}

const v = (vars: Record<string, string | number>) => vars as CSSProperties;

export default function LandingPage() {
  const { me } = useSession();
  const signedIn = !!me?.user;
  const demos = useDemoBusinesses();
  const root = useReveal([demos.length]);
  useDocumentTitle("Amicable — less admin, more business");
  const start = signedIn ? { to: "/app", label: "Open workspace" } : { to: "/signup", label: "Get started" };

  return (
    <div className="home" ref={root}>
      <header className="hp-top">
        <div className="hp-wrap hp-top-row">
          <BrandRow height={24} />
          <nav aria-label="Account" className="hp-top-links">
            {!signedIn && <Link className="hp-link" to="/login">Sign in</Link>}
            <Link className="hp-btn hp-btn-sm" to={start.to}>{start.label}</Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="hp-hero">
          <div className="hp-stage" aria-hidden="true">
            <div className="hp-grid" />
            {BEAMS_X.map((b, i) => <span key={`x${i}`} className="hp-beam hp-beam-x" style={v({ "--row": b.row, "--d": `${b.d}s`, "--s": `${b.s}s` })} />)}
            {BEAMS_Y.map((b, i) => <span key={`y${i}`} className="hp-beam hp-beam-y" style={v({ "--col": b.col, "--d": `${b.d}s`, "--s": `${b.s}s` })} />)}
            <div className="hp-horizon"><span className="hp-ring" /></div>
          </div>

          <div className="hp-wrap hp-hero-copy">
            {demos.length > 0 && (
              <a className="hp-pill hp-in" style={v({ "--d": "0s" })} href="#try">
                <span className="hp-pill-dot" /> Now with voice chat <Icon name="ArrowRight" size={14} />
              </a>
            )}
            <h1 aria-label={HEADLINE.join(" ")}>
              {HEADLINE.map((w, i) => (
                <span key={w} aria-hidden="true" className={`hp-word${i >= 2 ? " hp-red" : ""}`} style={v({ "--d": `${0.15 + i * 0.12}s` })}>{w}</span>
              ))}
            </h1>
            <p className="hp-lead hp-in" style={v({ "--d": "0.7s" })}>Amicable answers your customers, tracks your paperwork and plans your day.</p>
            <div className="hp-actions hp-in" style={v({ "--d": "0.85s" })}>
              <Link className="hp-btn" to={start.to}>{start.label} <Icon name="ArrowRight" size={16} /></Link>
              {demos.length > 0 && <a className="hp-btn hp-btn-ghost" href="#try">Try a demo</a>}
            </div>
          </div>
        </section>

        <section className="hp-wrap hp-cells" onMouseMove={spotlight} aria-label="What Amicable does">
          <article className="hp-cell" data-reveal style={v({ "--i": 0 })}>
            <div className="hp-mini hp-mini-chat" aria-hidden="true">
              <span className="hp-bb them" /><span className="hp-bb us" /><span className="hp-bb them short" />
            </div>
            <h2>Answers customers</h2>
            <p>Website chat and phone, day and night.</p>
          </article>
          <article className="hp-cell" data-reveal style={v({ "--i": 1 })}>
            <div className="hp-mini hp-mini-doc" aria-hidden="true">
              <span /><span /><span /><span className="short" /><i className="scan" />
            </div>
            <h2>Handles paperwork</h2>
            <p>Summaries, and reminders before things expire.</p>
          </article>
          <article className="hp-cell" data-reveal style={v({ "--i": 2 })}>
            <div className="hp-mini hp-mini-list" aria-hidden="true">
              <span style={v({ "--t": "0s" })} /><span style={v({ "--t": "0.8s" })} /><span style={v({ "--t": "1.6s" })} />
            </div>
            <h2>Plans your day</h2>
            <p>A short list every morning.</p>
          </article>
        </section>

        {demos.length > 0 && (
          <section className="hp-wrap hp-try" id="try" aria-labelledby="try-h">
            <div data-reveal>
              <h2 id="try-h">Try it live.</h2>
              <p className="hp-muted">Demo shops, made-up details.</p>
            </div>
            <div className="hp-demos">
              {demos.map((d, i) => (
                <Link key={d.slug} className="hp-demo" to={`/b/${d.slug}`} data-reveal style={v({ "--i": i })}>
                  <span>
                    <b>{d.name}</b>
                    <small>{[d.features.chat && "Chat", d.features.ordering && "Order", d.features.phone && "Call"].filter(Boolean).join(" · ")}</small>
                  </span>
                  <Icon name="ArrowRight" size={18} />
                </Link>
              ))}
            </div>
          </section>
        )}

        <section className="hp-wrap hp-end" data-reveal>
          <h2>Ready when you are.</h2>
          <Link className="hp-btn" to={start.to}>{start.label} <Icon name="ArrowRight" size={16} /></Link>
        </section>
      </main>

      <footer className="hp-wrap hp-foot">
        <BrandRow height={18} />
        <span>© 2026 Amicable</span>
      </footer>
    </div>
  );
}
