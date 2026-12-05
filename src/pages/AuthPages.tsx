import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { rememberBusiness, useSession } from "../session";
import { ErrorNote, Field, useAction, useDocumentTitle } from "../components/ui";
import { BUSINESS_SIZES, TIMEZONES } from "../../shared/platform";
import type { MeResponse } from "../../shared/platformTypes";

export function BrandRow({ height = 30 }: { height?: number }) {
  return <Link to="/" className="brand-row"><img className="brand-logo" src="/amicable-logo.png" alt="Amicable" style={{ height }} /></Link>;
}

// Split layout: a photo panel under black glass on the left, the form on the right.
function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-split">
      <aside className="auth-side" aria-hidden="true">
        <img className="auth-photo" src="/img/baristas.jpg" alt="" />
        <Link to="/" className="logo-pill" tabIndex={-1}><img className="brand-logo" src="/amicable-logo.png" alt="" /></Link>
        <div className="auth-quote">
          <blockquote>“Paperwork, customers and the day's schedule — finally in one place.”</blockquote>
          <p>Your AI front office, built for small businesses.</p>
        </div>
      </aside>
      <main className="auth-main">{children}</main>
    </div>
  );
}

export function LoginPage() {
  useDocumentTitle("Sign in · Amicable");
  const { setMe } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const me = await run(() => api<MeResponse>("/api/auth/login", { body: { email, password } }));
    if (!me) return;
    setMe(me);
    const next = params.get("next");
    navigate(next && next.startsWith("/") && !next.startsWith("//") ? next : "/app");
  };
  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={submit}>
        <span className="auth-mobile-brand"><BrandRow /></span>
        <div>
          <h1>Welcome back</h1>
          <p className="lead">Sign in to your business workspace.</p>
        </div>
        <ErrorNote error={error} />
        <Field label="Email"><input className="in" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password"><input className="in" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <button className="b b-primary b-lg" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <p className="switch">New here? <Link to="/signup">Create an account</Link></p>
      </form>
    </AuthLayout>
  );
}

export function SignupPage() {
  useDocumentTitle("Create your account · Amicable");
  const { setMe } = useSession();
  const navigate = useNavigate();
  const [f, setF] = useState({
    name: "", email: "", password: "", businessName: "", size: "", city: "", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, phone: "", bizEmail: "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const res = await run(() =>
      api<MeResponse & { createdBusinessId: string }>("/api/auth/register", {
        body: {
          name: f.name, email: f.email, password: f.password,
          business: {
            name: f.businessName, size: f.size || null, city: f.city || null,
            timezone: TIMEZONES.includes(f.timezone) ? f.timezone : "America/New_York", phone: f.phone || null, email: f.bizEmail || null,
          },
        },
      }),
    );
    if (!res) return;
    setMe(res);
    rememberBusiness(res.createdBusinessId);
    navigate(`/onboarding/${res.createdBusinessId}`);
  };
  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={submit}>
        <span className="auth-mobile-brand"><BrandRow /></span>
        <div>
          <h1>Create your account</h1>
          <p className="lead">Set up your business in about two minutes. You can add more businesses later.</p>
        </div>
        <ErrorNote error={error} />
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="eyebrow">About you</legend>
          <div className="form-grid">
            <Field label="Your name" required><input className="in" required autoComplete="name" value={f.name} onChange={set("name")} /></Field>
            <Field label="Email" required><input className="in" type="email" required autoComplete="email" value={f.email} onChange={set("email")} /></Field>
            <Field label="Password" required help="At least 8 characters, with a letter and a number."><input className="in" type="password" required minLength={8} autoComplete="new-password" value={f.password} onChange={set("password")} /></Field>
          </div>
        </fieldset>
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="eyebrow">Your business</legend>
          <div className="form-grid">
            <Field label="Business name" required><input className="in" required value={f.businessName} onChange={set("businessName")} /></Field>
            <Field label="Size (optional)">
              <select className="in" value={f.size} onChange={set("size")}>
                <option value="">Choose…</option>
                {BUSINESS_SIZES.map((s) => <option key={s}>{s}</option>)}
              </select>
            </Field>
            <Field label="City / area"><input className="in" value={f.city} onChange={set("city")} placeholder="e.g. Riverton, NJ" /></Field>
            <Field label="Time zone">
              <select className="in" value={TIMEZONES.includes(f.timezone) ? f.timezone : "America/New_York"} onChange={set("timezone")}>
                {TIMEZONES.map((t) => <option key={t}>{t}</option>)}
              </select>
            </Field>
            <Field label="Business phone"><input className="in" type="tel" value={f.phone} onChange={set("phone")} /></Field>
            <Field label="Business email"><input className="in" type="email" value={f.bizEmail} onChange={set("bizEmail")} /></Field>
          </div>
        </fieldset>
        <button className="b b-primary b-lg" disabled={busy}>{busy ? "Creating…" : "Create account and continue"}</button>
        <p className="switch">Already have an account? <Link to="/login">Sign in</Link></p>
      </form>
    </AuthLayout>
  );
}
