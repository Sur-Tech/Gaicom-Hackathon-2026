// Public home page: what Amicable is, said plainly, like a note from a person rather than a product launch.
// Warm dark glass, a soft serif and a few handwritten notes. Styles live in styles/home.css (scoped to .home).
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import "@fontsource-variable/fraunces";
import "@fontsource-variable/fraunces/wght-italic.css";
import "@fontsource-variable/caveat";
import "../styles/home.css";
import { api } from "../api";
import { useSession } from "../session";
import { useDocumentTitle } from "../components/ui";
import { BrandRow } from "./AuthPages";

// An illustrative evening chat (example only, not a real customer). `at` = seconds before it appears.
const CHAT = [
  { from: "them", text: "hey, you open Sunday? and do you do gluten-free?", at: 0.5 },
  { from: "us", text: "We're open Sunday 12 to 9, and yep, any pizza can come on a gluten-free base. Want me to put an order in?", at: 2.3, typing: 1.1 },
  { from: "them", text: "ooh perfect, maybe tomorrow. thanks!!", at: 3.5 },
];

// An illustrative morning list (example only). `at` = seconds before it gets ticked off.
const TODAY: { text: string; at: number | null }[] = [
  { text: "3 new bookings came in overnight", at: 2.2 },
  { text: "Ring Maria back about Saturday", at: 4.0 },
  { text: "Food permit runs out in 20 days", at: null },
];

// A normal day with Amicable, told as moments rather than features.
const DAY = [
  { time: "7:40", part: "am", text: "Coffee in one hand, phone in the other. There's a short list of what's on today, and that's it." },
  { time: "12:15", part: "pm", text: "Lunch rush. Someone asks on your website if you're open Sunday. They get an answer; you keep serving." },
  { time: "3:00", part: "pm", text: "A quote needs writing. You jot down the details, it drafts it, you read it over and send it when you're happy." },
  { time: "9:30", part: "pm", text: "You've closed up. A customer messages anyway. They're looked after, and there's a note waiting for you tomorrow." },
];

const DOES = [
  "Answers customers on your website and over the phone",
  "Takes bookings and orders, and passes on messages",
  "Reads your contracts and permits, and reminds you before they run out",
  "Drafts quotes, invoices, follow-ups and posts from your own details",
];
const WONT = [
  "Make up prices or opening times. It only uses what you've told it",
  "Send a quote, post or email you haven't read first",
  "Take payments or use a real phone number, not yet anyway",
  "Give legal, tax or accounting advice",
];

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

/**
 * Fade things in as they scroll into view. Anything marked data-reveal starts hidden only once this has run,
 * so the page is never blank if scripts are slow; with reduced motion the CSS shows everything at once.
 */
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
      { rootMargin: "0px 0px -8% 0px", threshold: 0.12 },
    );
    items.forEach((i) => io.observe(i));
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return root;
}

const delay = (s: number) => ({ "--d": `${s}s` }) as CSSProperties;
const step = (i: number) => ({ "--i": i }) as CSSProperties;

/** A hand-drawn underline, so the headline looks marked up by a person. */
function Scribble() {
  return (
    <svg className="hp-scribble" viewBox="0 0 300 18" preserveAspectRatio="none" aria-hidden="true">
      <path d="M3 12 C 60 4, 120 3, 170 8 S 260 15, 297 6" />
    </svg>
  );
}

/** A loose hand-drawn arrow, curling back towards the button. */
function Squiggle() {
  return (
    <svg className="hp-arrow" viewBox="0 0 70 46" aria-hidden="true">
      <path d="M66 6 C 50 2, 30 6, 24 20 C 20 30, 28 36, 34 30 C 40 24, 30 16, 18 24 C 12 28, 8 34, 6 40" />
      <path d="M2 31 L 6 41 L 15 36" />
    </svg>
  );
}

export default function LandingPage() {
  const { me } = useSession();
  const signedIn = !!me?.user;
  const demos = useDemoBusinesses();
  const root = useReveal([demos.length]);
  useDocumentTitle("Amicable — a helping hand for small businesses");
  const start = signedIn ? { to: "/app", label: "Open my workspace" } : { to: "/signup", label: "Let's get you set up" };

  return (
    <div className="home" ref={root}>
      <div className="hp-light" aria-hidden="true" />

      <header className="hp-top">
        <div className="hp-wrap hp-top-row">
          <BrandRow height={26} />
          <nav aria-label="Account" className="hp-top-links">
            {signedIn ? (
              <Link className="hp-btn" to="/app">Open my workspace</Link>
            ) : (
              <>
                <Link className="hp-link" to="/login">Sign in</Link>
                <Link className="hp-btn hp-btn-quiet" to="/signup">Get started</Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main>
        <section className="hp-hero hp-wrap">
          <p className="hp-hand hp-hello hp-rise" style={delay(0.05)}>hey there!</p>
          <h1>
            <span className="hp-rise" style={delay(0.15)}>Running a business is a lot.</span>{" "}
            <span className="hp-soft hp-rise" style={delay(0.35)}>We'll take some of it <span className="hp-mark">off your plate.<Scribble /></span></span>
          </h1>
          <p className="hp-lead hp-rise" style={delay(0.55)}>
            Amicable chats with your customers when you're slammed, keeps an eye on the boring paperwork, and leaves you a little to-do list every morning.
            No training. No fancy dashboards. Just fewer things to remember.
          </p>
          <div className="hp-actions hp-rise" style={delay(0.7)}>
            <Link className="hp-btn hp-btn-go" to={start.to}>{start.label}<span className="hp-btn-arrow" aria-hidden="true">→</span></Link>
            {demos.length > 0 && <a className="hp-link" href="#try">or just poke around a demo shop</a>}
            {!signedIn && <span className="hp-hand hp-nudge" aria-hidden="true"><Squiggle />takes about 2 minutes</span>}
          </div>

          <div className="hp-notes" aria-hidden="true">
            <figure className="hp-glass hp-chat hp-pop" style={delay(0.3)}>
              <span className="hp-tape" />
              <figcaption className="hp-hand">a customer, 9:40 pm</figcaption>
              {CHAT.map((m, i) => (
                <div key={i} className="hp-msg-wrap">
                  {m.typing != null && <span className="hp-typing" style={{ ...delay(m.typing), "--until": `${m.at}s` } as CSSProperties}><i /><i /><i /></span>}
                  <p className={`hp-bubble ${m.from}`} style={delay(m.at)}>{m.text}</p>
                </div>
              ))}
              <span className="hp-tag">example</span>
            </figure>
            <figure className="hp-glass hp-today hp-pop" style={delay(0.6)}>
              <span className="hp-tape" />
              <figcaption className="hp-hand">your morning list</figcaption>
              <ul>
                {TODAY.map((t) => (
                  <li key={t.text} className={t.at != null ? "ticks" : ""} style={t.at != null ? delay(t.at) : undefined}>
                    <span className="box" /><span className="txt">{t.text}</span>
                  </li>
                ))}
              </ul>
              <span className="hp-tag">example</span>
            </figure>
          </div>
        </section>

        <section className="hp-section hp-wrap" aria-labelledby="day">
          <h2 id="day" data-reveal>A normal day, <span className="hp-soft">a bit lighter.</span></h2>
          <ol className="hp-glass hp-day" data-reveal>
            {DAY.map((d, i) => (
              <li key={d.time + d.part} data-reveal style={step(i)}>
                <span className="hp-time">{d.time}<small>{d.part}</small></span>
                <p>{d.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="hp-section hp-wrap hp-who" data-reveal>
          <p>
            Made for the salon, the kitchen, the corner shop, the contractor's van and the estate agent's desk.
            <span className="hp-soft"> Anyone who spends more time behind the counter than behind a computer.</span>
          </p>
        </section>

        <section className="hp-section hp-wrap" aria-labelledby="straight">
          <h2 id="straight" data-reveal>Straight answers.</h2>
          <div className="hp-two">
            <div className="hp-glass hp-list" data-reveal style={step(0)}>
              <h3>What it does</h3>
              <ul>{DOES.map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
            <div className="hp-glass hp-list hp-list-wont" data-reveal style={step(1)}>
              <h3>What it won't do</h3>
              <ul>{WONT.map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
          </div>
          <p className="hp-small" data-reveal>Setting up takes about two minutes. You pick which parts to switch on, and you can switch them off again whenever you like.</p>
        </section>

        {demos.length > 0 && (
          <section className="hp-section hp-wrap" id="try" aria-labelledby="try-h">
            <h2 id="try-h" data-reveal>Have a look around.</h2>
            <p className="hp-hand hp-aside" data-reveal>pretend shops, made-up details. poke at anything!</p>
            <div className="hp-demos">
              {demos.map((d, i) => (
                <article className="hp-glass hp-demo" key={d.slug} data-reveal style={step(i)}>
                  <h3>{d.name}</h3>
                  {d.description && <p>{d.description}</p>}
                  <div className="hp-demo-links">
                    <Link to={`/b/${d.slug}`}>Visit and chat</Link>
                    {d.features.ordering && <Link to={`/b/${d.slug}/order`}>Place an order</Link>}
                    {d.features.phone && <Link to={`/b/${d.slug}/call`}>Give them a call</Link>}
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        <section className="hp-section hp-wrap">
          <div className="hp-glass hp-letter" data-reveal>
            <span className="hp-tape" />
            <p>
              We built Amicable at the Gaicom Hackathon 2026 for people who run small places and never have enough hours in the day.
              We wanted something you could set up over a cup of coffee, with no manual and no jargon. If it isn't saving you time, it isn't doing its job.
            </p>
            <p className="hp-hand hp-sign">Team Red Stormz</p>
            <Link className="hp-btn hp-btn-go" to={start.to}>{start.label}<span className="hp-btn-arrow" aria-hidden="true">→</span></Link>
          </div>
        </section>
      </main>

      <footer className="hp-foot hp-wrap">
        <BrandRow height={20} />
        <span>Gaicom Hackathon 2026 · Team Red Stormz</span>
      </footer>
    </div>
  );
}
