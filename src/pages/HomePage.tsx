// Public landing page for the platform.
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
  return (
    <div className="landing">
      <header className="lp-nav">
        <BrandRow />
        <nav aria-label="Account">
          {signedIn ? (
            <Link className="b b-primary" to="/app">Open my workspace</Link>
          ) : (
            <>
              <Link className="b b-ghost" to="/login">Sign in</Link>
              <Link className="b b-primary" to="/signup">Get started</Link>
            </>
          )}
        </nav>
      </header>

      <section className="lp-hero">
        <div className="lp-hero-inner">
          <div>
            <span className="badge badge-violet">One AI assistant · any small business</span>
            <h1 style={{ marginTop: 14 }}>The AI front office for small businesses.</h1>
            <p className="lead">
              Amicable gives restaurants, contractors, salons, agents and shops an AI assistant that handles paperwork, answers customers and keeps
              the day organized — with only the tools your business actually needs.
            </p>
            <div className="lp-cta">
              <Link className="b b-primary b-lg" to={signedIn ? "/app" : "/signup"}>{signedIn ? "Open my workspace" : "Create your workspace"}</Link>
              <a className="b b-lg" href={demos.length ? "#demo" : "#how"}>{demos.length ? "Try the live demo" : "See how it works"}</a>
            </div>
            <p className="small faint" style={{ marginTop: 14 }}>{built} working tools today · Pick your industry and we recommend the right ones.</p>
          </div>
          <div className="lp-preview" aria-hidden="true">
            <div className="pv-row"><Icon name="Phone" /> AI receptionist booked a showing for Sat 11:00 AM</div>
            <div className="pv-row"><Icon name="FileText" /> Food permit expires in 20 days — renewal task added</div>
            <div className="pv-row"><Icon name="Receipt" /> Quote Q-1004 accepted → invoice INV-1012 drafted</div>
            <div className="pv-row"><Icon name="ChefHat" /> 6 orders in the kitchen · next pickup ready 6:42 PM</div>
            <div className="pv-row"><Icon name="Bot" /> “Draft a follow-up to everyone who toured this week”</div>
          </div>
        </div>
      </section>

      <section className="lp-section">
        <div className="lp-section-inner">
          <h2>What it does for you</h2>
          <div className="lp-grid">
            {BENEFITS.map((b) => (
              <div className="lp-tile" key={b.title}>
                <span className="ic"><Icon name={b.icon} /></span>
                <b>{b.title}</b>
                <p className="muted small">{b.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {demos.length > 0 && (
        <section className="lp-section alt" id="demo">
          <div className="lp-section-inner">
            <div>
              <h2>See it live</h2>
              <p className="muted" style={{ marginTop: 6 }}>Two demo businesses with fictional data. Order, chat or call the AI receptionist right in your browser.</p>
            </div>
            <div className="lp-demos">
              {demos.map((d) => (
                <article className="lp-demo" key={d.slug}>
                  <div>
                    <b>{d.name}</b>
                    {d.description && <p className="muted small">{d.description}</p>}
                  </div>
                  <div className="lp-demo-actions">
                    <Link className="b b-primary" to={`/b/${d.slug}`}><Icon name="Store" size={16} /> Visit the page</Link>
                    {d.features.ordering && <Link className="b" to={`/b/${d.slug}/order`}><Icon name="ShoppingBag" size={16} /> Order</Link>}
                    {d.features.phone && <Link className="b" to={`/b/${d.slug}/call`}><Icon name="PhoneCall" size={16} /> Call</Link>}
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="lp-section">
        <div className="lp-section-inner">
          <h2>Built for your kind of business</h2>
          <div className="lp-grid lp-grid-3">
            {BUSINESS_CATEGORIES.map((c) => (
              <div className="lp-tile" key={c.id}>
                <span className="ic"><Icon name={c.icon} /></span>
                <b>{c.label}</b>
                <p className="muted small">{c.description}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-section alt" id="how">
        <div className="lp-section-inner">
          <h2>How it works</h2>
          <ol className="lp-steps">
            <li><b>Create your account</b><p className="muted small">Tell us your business name, location and hours.</p></li>
            <li><b>Pick your industry</b><p className="muted small">We recommend the tools that fit — you choose what to turn on.</p></li>
            <li><b>Set up in minutes</b><p className="muted small">Add your FAQ, services or menu. Skip anything and come back later.</p></li>
            <li><b>Work with your AI</b><p className="muted small">Ask the assistant, upload documents, answer customers, track tasks.</p></li>
          </ol>
        </div>
      </section>

      <section className="lp-section">
        <div className="lp-section-inner">
          <h2>The tool library</h2>
          <div className="lp-grid lp-grid-3">
            {TOOL_CATEGORIES.map((c) => (
              <div className="lp-tile" key={c.id}>
                <span className="ic"><Icon name={c.icon} /></span>
                <b>{c.label}</b>
                <p className="muted small">{TOOLS.filter((t) => t.category === c.id && t.availability === "built").map((t) => t.name).join(" · ") || "Coming soon"}</p>
              </div>
            ))}
          </div>
          <p className="small muted">
            Honest by design: tools that need paid third-party services (real phone numbers, payments, email sending) are clearly marked and
            not shown as working until they are connected. AI drafts are labeled as drafts and are not legal, tax or accounting advice.
          </p>
        </div>
      </section>

      <footer className="lp-foot">Amicable · Gaicom Hackathon 2026 · Team Red Stormz</footer>
    </div>
  );
}
