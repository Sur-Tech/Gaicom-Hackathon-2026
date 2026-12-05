// Public home page: what Amicable is, said plainly, like a note from a person rather than a product launch.
// Warm dark glass, a soft serif and a few handwritten notes. Styles live in styles/home.css (scoped to .home).
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import "@fontsource-variable/fraunces";
import "@fontsource-variable/fraunces/wght-italic.css";
import "@fontsource-variable/caveat";
import "../styles/home.css";
import { api } from "../api";
import { useSession } from "../session";
import { useDocumentTitle } from "../components/ui";
import { BrandRow } from "./AuthPages";

// An illustrative evening chat (example only, not a real customer).
const CHAT = [
  { from: "them", text: "Hi, are you open Sunday? And do you do gluten-free?" },
  { from: "us", text: "We're open Sunday 12 to 9, and yes, every pizza comes in a gluten-free base. Want me to put an order in for you?" },
  { from: "them", text: "Oh perfect, maybe tomorrow. Thanks!" },
];

// An illustrative morning list (example only).
const TODAY = [
  { done: true, text: "3 bookings came in overnight" },
  { done: false, text: "Ring Maria back about Saturday" },
  { done: false, text: "Food permit runs out in 20 days" },
];

// A normal day with Amicable, told as moments rather than features.
const DAY = [
  { time: "7:40", part: "am", text: "You check your phone over breakfast. There's a short list of what's on today, and nothing else." },
  { time: "12:15", part: "pm", text: "Lunch rush. Someone asks on your website if you're open Sunday. They get an answer; you keep serving." },
  { time: "3:00", part: "pm", text: "A quote needs writing. You jot the details, it drafts it, you read it over and send it when you're happy." },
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

/** A hand-drawn underline, so the headline looks marked up by a person. */
function Scribble() {
  return (
    <svg className="hp-scribble" viewBox="0 0 300 18" preserveAspectRatio="none" aria-hidden="true">
      <path d="M3 12 C 60 4, 120 3, 170 8 S 260 15, 297 6" />
    </svg>
  );
}

export default function LandingPage() {
  const { me } = useSession();
  const signedIn = !!me?.user;
  const demos = useDemoBusinesses();
  useDocumentTitle("Amicable — a helping hand for small businesses");
  const start = signedIn ? { to: "/app", label: "Open my workspace" } : { to: "/signup", label: "Set up your business" };

  return (
    <div className="home">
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
          <p className="hp-hand hp-hello">hello there,</p>
          <h1>
            Running a small business is a lot.{" "}
            <span className="hp-soft">Let us take a little of it <span className="hp-mark">off your hands.<Scribble /></span></span>
          </h1>
          <p className="hp-lead">
            Amicable answers your customers when you're busy, keeps an eye on your paperwork, and leaves you a short list each morning of what needs doing.
            That's it. No dashboards to learn.
          </p>
          <div className="hp-actions">
            <Link className="hp-btn" to={start.to}>{start.label}</Link>
            {demos.length > 0 && <a className="hp-link" href="#try">or look around a pretend shop first</a>}
          </div>

          <div className="hp-notes" aria-hidden="true">
            <figure className="hp-glass hp-chat">
              <figcaption className="hp-hand">a customer, 9:40 pm</figcaption>
              {CHAT.map((m, i) => <p key={i} className={`hp-bubble ${m.from}`} style={{ animationDelay: `${0.4 + i * 0.5}s` }}>{m.text}</p>)}
              <span className="hp-tag">example</span>
            </figure>
            <figure className="hp-glass hp-today">
              <figcaption className="hp-hand">your morning list</figcaption>
              <ul>
                {TODAY.map((t) => <li key={t.text} className={t.done ? "done" : ""}><span className="box" />{t.text}</li>)}
              </ul>
              <span className="hp-tag">example</span>
            </figure>
          </div>
        </section>

        <section className="hp-section hp-wrap" aria-labelledby="day">
          <h2 id="day">A normal day, <span className="hp-soft">a bit lighter.</span></h2>
          <ol className="hp-glass hp-day">
            {DAY.map((d) => (
              <li key={d.time + d.part}>
                <span className="hp-time">{d.time}<small>{d.part}</small></span>
                <p>{d.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="hp-section hp-wrap hp-who">
          <p>
            Made for the salon, the kitchen, the corner shop, the contractor's van and the estate agent's desk.
            <span className="hp-soft"> Anyone who spends more time behind the counter than behind a computer.</span>
          </p>
        </section>

        <section className="hp-section hp-wrap" aria-labelledby="straight">
          <h2 id="straight">Straight answers.</h2>
          <div className="hp-two">
            <div className="hp-glass hp-list">
              <h3>What it does</h3>
              <ul>{DOES.map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
            <div className="hp-glass hp-list hp-list-wont">
              <h3>What it won't do</h3>
              <ul>{WONT.map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
          </div>
          <p className="hp-small">Setting up takes about two minutes. You pick which parts to switch on, and you can switch them off again whenever you like.</p>
        </section>

        {demos.length > 0 && (
          <section className="hp-section hp-wrap" id="try" aria-labelledby="try-h">
            <h2 id="try-h">Have a look around.</h2>
            <p className="hp-hand hp-aside">pretend shops, made-up details. poke at anything!</p>
            <div className="hp-demos">
              {demos.map((d) => (
                <article className="hp-glass hp-demo" key={d.slug}>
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
          <div className="hp-glass hp-letter">
            <p>
              We built Amicable at the Gaicom Hackathon 2026 for people who run small places and never have enough hours in the day.
              We wanted something you could set up over a cup of coffee, with no manual and no jargon. If it isn't saving you time, it isn't doing its job.
            </p>
            <p className="hp-hand hp-sign">Team Red Stormz</p>
            <Link className="hp-btn" to={start.to}>{start.label}</Link>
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
