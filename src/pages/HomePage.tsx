// Public landing page: what Amicable is, in plain words. Red & black glass theme (styles in styles/glass.css).
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useSession } from "../session";
import { Icon, useDocumentTitle } from "../components/ui";
import { BrandRow } from "./AuthPages";

// What it does for you: one line each, no jargon.
const HELPS = [
  { icon: "MessageCircle", title: "Answers your customers", text: "It replies on your website and by phone, takes bookings and orders, and passes on messages when it can't help." },
  { icon: "FileText", title: "Keeps your paperwork in order", text: "Upload a contract or permit and get a short summary, plus a reminder before anything runs out." },
  { icon: "Sun", title: "Tells you what needs doing", text: "Each morning you get a short list of what's happening today, so nothing slips." },
  { icon: "Pencil", title: "Helps you write", text: "Quotes, invoices, follow-ups and posts drafted from your own details. You check them before they go out." },
];

// The people Amicable is for, and the moment it helps them.
const PEOPLE = [
  { icon: "Scissors", label: "Salons", line: "Bookings and reminders while you're with a client." },
  { icon: "ChefHat", label: "Kitchens", line: "Honest ready times, even in the dinner rush." },
  { icon: "Store", label: "Shops", line: "Questions answered while you restock." },
  { icon: "HardHat", label: "Contractors", line: "Quotes and invoices sorted from the truck." },
];

const STEPS = [
  { title: "Tell us about your business", text: "Your name, where you are and when you're open. About two minutes." },
  { title: "Pick what you want help with", text: "We suggest a few tools for your kind of business. Turn on only the ones you want." },
  { title: "Let it help", text: "Customers get answers, and you get your time back. Change anything whenever you like." },
];

// Honest answers only: everything here matches what the app does today.
const QUESTIONS = [
  { q: "Do I need to be good with computers?", a: "No. Setup is a few plain questions, and you can skip anything and come back to it later." },
  { q: "Will it make things up?", a: "It works from what you give it: your hours, menu, prices and notes. Anything it writes is marked as a draft for you to check." },
  { q: "Can I turn things off?", a: "Yes. You choose which tools are on, and you can switch them off at any time." },
  { q: "Does it handle payments or real phone numbers?", a: "Not yet. Those need paid outside services, so they're clearly marked until they're connected. It also isn't legal, tax or accounting advice." },
];

// An illustrative conversation for the hero (example only, not a real customer).
const CONVO = [
  { from: "them", text: "Hi! Anything free Saturday morning for a cut and colour?" },
  { from: "ai", text: "We do: 10:30 with Dana. Want me to book it for you?" },
  { from: "them", text: "Yes please, thank you!" },
  { from: "ai", text: "You're booked. I'll send a reminder on Friday. See you then!" },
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

export default function LandingPage() {
  const { me } = useSession();
  const signedIn = !!me?.user;
  const demos = useDemoBusinesses();
  useDocumentTitle("Amicable — a helping hand for small businesses");
  const cta = signedIn ? { to: "/app", label: "Open my workspace" } : { to: "/signup", label: "Get started" };
  return (
    <div className="landing glass">
      <div className="gl-bg" aria-hidden="true"><span className="orb orb-a" /><span className="orb orb-b" /><span className="orb orb-c" /></div>

      <header className="lp-nav">
        <div className="lp-wrap">
          <BrandRow height={28} />
          <nav className="lp-links" aria-label="Sections">
            <a href="#what">What it does</a>
            <a href="#how">How it works</a>
            {demos.length > 0 && <a href="#demo">Try it</a>}
            <a href="#questions">Questions</a>
          </nav>
          <nav className="lp-account" aria-label="Account">
            {signedIn ? (
              <Link className="b b-primary" to="/app">Open my workspace <Icon name="ArrowRight" size={16} /></Link>
            ) : (
              <>
                <Link className="b b-ghost" to="/login">Sign in</Link>
                <Link className="b b-primary" to="/signup">Get started <Icon name="ArrowRight" size={16} /></Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <section className="lp-hero">
        <div className="lp-wrap lp-hero-inner">
          <div className="gl-rise">
            <span className="lp-pill">For small businesses</span>
            <h1>A helping hand <em>behind the counter.</em></h1>
            <p className="lead">
              Amicable answers your customers, keeps your paperwork in order and tells you what needs doing today, so you can get back to the work you love.
            </p>
            <div className="lp-cta">
              <Link className="b b-primary b-lg" to={cta.to}>{cta.label} <Icon name="ArrowRight" size={17} /></Link>
              <a className="b b-lg b-glass" href={demos.length ? "#demo" : "#how"}>{demos.length ? "Try it first" : "See how it works"}</a>
            </div>
            <div className="gl-proof">
              <span className="gl-faces" aria-hidden="true">{PEOPLE.map((p) => <span key={p.label}><Icon name={p.icon} size={16} /></span>)}</span>
              <p className="lp-count">Made for salons, kitchens, shops, contractors and more.</p>
            </div>
          </div>
          <div className="gl-hero-art gl-rise-2" aria-hidden="true">
            <div className="gl-convo">
              <div className="gl-convo-head">
                <span className="gl-av"><Icon name="Bot" size={18} /></span>
                <div><b>Your assistant</b><span>Website chat · example</span></div>
                <span className="lp-live">Online</span>
              </div>
              {CONVO.map((m, i) => (
                <p className={`gl-msg ${m.from}`} key={i} style={{ animationDelay: `${0.5 + i * 0.45}s` }}>{m.text}</p>
              ))}
              <span className="gl-typing" style={{ animationDelay: `${0.5 + CONVO.length * 0.45}s` }}><i /><i /><i /></span>
            </div>
          </div>
        </div>
      </section>

      <section className="gl-people" aria-label="Who Amicable is for">
        <div className="lp-wrap gl-people-row">
          {PEOPLE.map((p) => (
            <div className="gl-person" key={p.label}>
              <span className="ic"><Icon name={p.icon} size={20} /></span>
              <b>{p.label}</b>
              <span>{p.line}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="lp-section" id="what">
        <div className="lp-wrap lp-section-inner">
          <div>
            <span className="eyebrow">What it does</span>
            <h2>Less admin. <em>More time with customers.</em></h2>
          </div>
          <div className="lp-grid">
            {HELPS.map((h) => (
              <div className="lp-card" key={h.title}>
                <span className="ic"><Icon name={h.icon} size={19} /></span>
                <h3>{h.title}</h3>
                <p>{h.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-section" id="how">
        <div className="lp-wrap lp-section-inner">
          <div><span className="eyebrow">How it works</span><h2>Three steps, <em>no fuss</em></h2></div>
          <ol className="lp-steps lp-steps-3">
            {STEPS.map((st, i) => (
              <li key={st.title}>
                <span className="num">{i + 1}</span>
                <h3>{st.title}</h3>
                <p>{st.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {demos.length > 0 && (
        <section className="lp-section" id="demo">
          <div className="lp-wrap lp-section-inner">
            <div>
              <span className="eyebrow">Try it</span>
              <h2>Have a go <em>yourself</em></h2>
              <p className="sub">These are pretend businesses with made-up details. Chat, order or call, right in your browser.</p>
            </div>
            <div className="lp-demos">
              {demos.map((d) => (
                <article className="lp-demo" key={d.slug}>
                  <div>
                    <h3>{d.name}</h3>
                    {d.description && <p>{d.description}</p>}
                  </div>
                  <div className="lp-demo-actions">
                    <Link className="b b-primary" to={`/b/${d.slug}`}><Icon name="Store" size={16} /> Visit</Link>
                    {d.features.ordering && <Link className="b b-glass" to={`/b/${d.slug}/order`}><Icon name="ShoppingBag" size={16} /> Order</Link>}
                    {d.features.phone && <Link className="b b-glass" to={`/b/${d.slug}/call`}><Icon name="PhoneCall" size={16} /> Call</Link>}
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="lp-section" id="questions">
        <div className="lp-wrap lp-section-inner">
          <div><span className="eyebrow">Questions</span><h2>Good <em>to know</em></h2></div>
          <div className="lp-faq">
            {QUESTIONS.map((x) => (
              <details key={x.q}>
                <summary>{x.q}<Icon name="Plus" size={18} /></summary>
                <p>{x.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-section">
        <div className="lp-wrap">
          <div className="lp-band">
            <div className="lp-band-glass">
              <div>
                <h2>Ready when <em>you are.</em></h2>
                <p>Set up takes about two minutes. Skip anything you're not sure about.</p>
              </div>
              <Link className="b b-primary b-lg" to={cta.to}>{cta.label} <Icon name="ArrowRight" size={17} /></Link>
            </div>
          </div>
        </div>
      </section>

      <footer className="lp-foot">
        <div className="lp-wrap">
          <BrandRow height={24} />
          <span>Gaicom Hackathon 2026 · Team Red Stormz · Made for the people behind the counter</span>
        </div>
      </footer>
    </div>
  );
}
