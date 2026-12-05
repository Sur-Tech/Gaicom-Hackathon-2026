// Public landing page for the platform. Red & black glass theme (styles in styles/glass.css).
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useSession } from "../session";
import { Icon, useDocumentTitle } from "../components/ui";
import { BUSINESS_CATEGORIES, TOOL_CATEGORIES, TOOLS } from "../../shared/platform";
import { BrandRow } from "./AuthPages";

const BENEFITS = [
  { icon: "FileText", title: "Paperwork, handled", text: "Upload contracts, permits and forms. The AI summarizes them, finds what's missing and reminds you before things expire." },
  { icon: "Phone", title: "Never miss a customer", text: "An AI receptionist and website chat answer questions, book appointments, take orders and pass messages to your team." },
  { icon: "CheckSquare", title: "Run the day", text: "Tasks, reminders, appointments and a morning briefing built from what's actually happening in your business." },
  { icon: "TrendingUp", title: "Grow with your own data", text: "Marketing drafts, upsell ideas and insights based on your real orders, bookings and invoices — never invented numbers." },
];

const GLANCE = [
  { icon: "Phone", text: "AI receptionist booked a showing for Sat 11:00 AM", tag: "Booked" },
  { icon: "FileText", text: "Food permit expires in 20 days — renewal task added", tag: "Reminder" },
  { icon: "Receipt", text: "Quote Q-1004 accepted → invoice INV-1012 drafted", tag: "Finance" },
  { icon: "ChefHat", text: "6 orders in the kitchen · next pickup ready 6:42 PM", tag: "Kitchen" },
  { icon: "Bot", text: "“Draft a follow-up to everyone who toured this week”", tag: "Assistant" },
];

const STEPS = [
  { title: "Create your account", text: "Tell us your business name, location and hours." },
  { title: "Pick your industry", text: "We recommend the tools that fit — you choose what to turn on." },
  { title: "Set up in minutes", text: "Add your FAQ, services or menu. Skip anything and come back later." },
  { title: "Work with your AI", text: "Ask the assistant, upload documents, answer customers, track tasks." },
];

// The people Amicable is for. Photos: Unsplash License, see public/img/CREDITS.md.
const PEOPLE = [
  { img: "/img/cape.jpg", label: "Salons", line: "Bookings and reminders while you're with a client." },
  { img: "/img/oven.jpg", label: "Kitchens", line: "Honest ready times, even in the dinner rush." },
  { img: "/img/shopkeeper.jpg", label: "Shops", line: "Questions answered while you restock." },
  { img: "/img/barber.jpg", label: "Barbers", line: "Calls picked up when your hands are busy." },
];
const INDUSTRY_PHOTO: Record<string, string> = { restaurant: "/img/oven.jpg", beauty: "/img/cape.jpg", retail: "/img/shopkeeper.jpg" };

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
  const built = TOOLS.filter((t) => t.availability === "built").length;
  const demos = useDemoBusinesses();
  useDocumentTitle("Amicable — AI assistant for small businesses");
  const cta = signedIn ? { to: "/app", label: "Open my workspace" } : { to: "/signup", label: "Create your workspace" };
  const pictured = BUSINESS_CATEGORIES.filter((c) => INDUSTRY_PHOTO[c.id]);
  const others = BUSINESS_CATEGORIES.filter((c) => !INDUSTRY_PHOTO[c.id]);
  return (
    <div className="landing glass">
      <div className="gl-bg" aria-hidden="true"><span className="orb orb-a" /><span className="orb orb-b" /><span className="orb orb-c" /></div>

      <header className="lp-nav">
        <div className="lp-wrap">
          <BrandRow height={28} />
          <nav className="lp-links" aria-label="Sections">
            <a href="#features">Features</a>
            <a href="#industries">Industries</a>
            <a href="#how">How it works</a>
            <a href="#tools">Tools</a>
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
            <span className="lp-pill">One AI assistant · any small business</span>
            <h1>The AI front office for <em>small businesses.</em></h1>
            <p className="lead">
              Amicable gives restaurants, contractors, salons, agents and shops an AI assistant that handles paperwork, answers customers and keeps
              the day organized — with only the tools your business actually needs.
            </p>
            <div className="lp-cta">
              <Link className="b b-primary b-lg" to={cta.to}>{cta.label} <Icon name="ArrowRight" size={17} /></Link>
              <a className="b b-lg b-glass" href={demos.length ? "#demo" : "#how"}>{demos.length ? "Try the live demo" : "See how it works"}</a>
            </div>
            <div className="gl-proof">
              <span className="gl-faces" aria-hidden="true">{PEOPLE.map((p) => <img key={p.img} src={p.img} alt="" />)}</span>
              <p className="lp-count"><b>{built} working tools</b> today · made for the people behind the counter.</p>
            </div>
          </div>
          <div className="gl-hero-art gl-rise-2">
            <img className="gl-hero-photo" src="/img/barista.jpg" alt="A café owner smiling as she serves a customer at the counter" />
            <div className="lp-glance" aria-hidden="true">
              <div className="lp-glance-head"><b>Today at a glance</b><span className="lp-live">Live</span></div>
              {GLANCE.slice(0, 3).map((g) => (
                <div className="lp-glance-row" key={g.text}>
                  <span className="ic"><Icon name={g.icon} size={17} /></span>
                  <span className="txt">{g.text}</span>
                  <span className="lp-tag">{g.tag}</span>
                </div>
              ))}
            </div>
            <div className="gl-chip" aria-hidden="true"><Icon name={GLANCE[4].icon} size={15} /> {GLANCE[4].text}</div>
          </div>
        </div>
      </section>

      <section className="gl-people" aria-label="Who Amicable is for">
        <div className="lp-wrap gl-people-row">
          {PEOPLE.map((p) => (
            <figure className="gl-person" key={p.label}>
              <img src={p.img} alt="" loading="lazy" />
              <figcaption><b>{p.label}</b><span>{p.line}</span></figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section className="lp-section" id="features">
        <div className="lp-wrap lp-section-inner">
          <div><span className="eyebrow">Features</span><h2>Less admin. <em>More time with customers.</em></h2></div>
          <div className="lp-grid">
            {BENEFITS.map((b) => (
              <div className="lp-card" key={b.title}>
                <span className="ic"><Icon name={b.icon} size={19} /></span>
                <h3>{b.title}</h3>
                <p>{b.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {demos.length > 0 && (
        <section className="lp-section" id="demo" style={{ paddingTop: 0 }}>
          <div className="lp-wrap lp-section-inner">
            <div>
              <span className="eyebrow">Live demo</span>
              <h2>See it <em>live</em></h2>
              <p className="sub">Two demo businesses with fictional data. Order, chat or call the AI receptionist right in your browser.</p>
            </div>
            <div className="lp-demos">
              {demos.map((d) => (
                <article className="lp-demo" key={d.slug}>
                  <div>
                    <h3>{d.name}</h3>
                    {d.description && <p>{d.description}</p>}
                  </div>
                  <div className="lp-demo-actions">
                    <Link className="b b-primary" to={`/b/${d.slug}`}><Icon name="Store" size={16} /> Visit the page</Link>
                    {d.features.ordering && <Link className="b b-glass" to={`/b/${d.slug}/order`}><Icon name="ShoppingBag" size={16} /> Order</Link>}
                    {d.features.phone && <Link className="b b-glass" to={`/b/${d.slug}/call`}><Icon name="PhoneCall" size={16} /> Call</Link>}
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="lp-section" id="industries">
        <div className="lp-wrap lp-section-inner">
          <div><span className="eyebrow">Industries</span><h2>Built for <em>your kind</em> of business</h2></div>
          <div className="gl-ind-photos">
            {pictured.map((c) => (
              <article className="gl-ind" key={c.id}>
                <img src={INDUSTRY_PHOTO[c.id]} alt="" loading="lazy" />
                <div className="gl-ind-cap">
                  <span className="ic"><Icon name={c.icon} size={18} /></span>
                  <div><h3>{c.label}</h3><p>{c.description}</p></div>
                </div>
              </article>
            ))}
          </div>
          <div className="lp-grid lp-grid-3">
            {others.map((c) => (
              <div className="lp-ind" key={c.id}>
                <span className="ic"><Icon name={c.icon} size={19} /></span>
                <div><h3>{c.label}</h3><p>{c.description}</p></div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-section" id="how">
        <div className="lp-wrap lp-section-inner">
          <div><span className="eyebrow">How it works</span><h2>Up and running in <em>four steps</em></h2></div>
          <ol className="lp-steps">
            {STEPS.map((st, i) => (
              <li key={st.title}>
                <span className="num">{String(i + 1).padStart(2, "0")}</span>
                <h3>{st.title}</h3>
                <p>{st.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="lp-section" id="tools">
        <div className="lp-wrap lp-section-inner">
          <div><span className="eyebrow">Tool library</span><h2>Turn on only <em>what you need</em></h2></div>
          <div className="lp-grid lp-grid-3">
            {TOOL_CATEGORIES.map((c) => {
              const names = TOOLS.filter((t) => t.category === c.id && t.availability === "built").map((t) => t.name);
              return (
                <div className="lp-tools" key={c.id}>
                  <div className="lp-tools-head"><span className="ic"><Icon name={c.icon} size={17} /></span><h3>{c.label}</h3></div>
                  <ul>
                    {names.length ? names.map((n) => <li key={n}><Icon name="Check" size={14} /> {n}</li>) : <li>Coming soon</li>}
                  </ul>
                </div>
              );
            })}
          </div>
          <p className="lp-honest">
            Honest by design: tools that need paid third-party services (real phone numbers, payments, email sending) are clearly marked and
            not shown as working until they are connected. AI drafts are labeled as drafts and are not legal, tax or accounting advice.
          </p>
        </div>
      </section>

      <section className="lp-section">
        <div className="lp-wrap">
          <div className="lp-band">
            <img src="/img/baristas.jpg" alt="" loading="lazy" />
            <div className="lp-band-glass">
              <div>
                <h2>Ready to meet your <em>AI front office?</em></h2>
                <p>Create a workspace in minutes — pick your industry and go.</p>
              </div>
              <Link className="b b-primary b-lg" to={signedIn ? "/app" : "/signup"}>{signedIn ? "Open my workspace" : "Get started free"} <Icon name="ArrowRight" size={17} /></Link>
            </div>
          </div>
        </div>
      </section>

      <footer className="lp-foot">
        <div className="lp-wrap">
          <BrandRow height={24} />
          <span>Gaicom Hackathon 2026 · Team Red Stormz · Photos from Unsplash</span>
        </div>
      </footer>
    </div>
  );
}
