import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { rememberBusiness, useSession } from "../session";
import { ErrorNote, Field, Icon, useAction, useDocumentTitle } from "../components/ui";
import { BUSINESS_SIZES, TIMEZONES } from "../../shared/platform";
import type { MeResponse } from "../../shared/platformTypes";

export function BrandRow() {
  return <Link to="/" className="brand-row"><span className="sb-logo"><Icon name="Sparkles" size={16} /></span> Amicable</Link>;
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
    <div className="auth-wrap">
      <form className="auth-card" onSubmit={submit}>
        <BrandRow />
        <div>
          <h1>Welcome back</h1>
          <p className="muted small">Sign in to your business workspace.</p>
        </div>
        <ErrorNote error={error} />
        <Field label="Email"><input className="in" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password"><input className="in" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <button className="b b-primary b-lg" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <p className="small muted">New here? <Link to="/signup">Create an account</Link></p>
      </form>
    </div>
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
    <div className="auth-wrap">
      <form className="auth-card wide" onSubmit={submit}>
        <BrandRow />
        <div>
          <h1>Create your account</h1>
          <p className="muted small">Set up your business in about two minutes. You can add more businesses later.</p>
        </div>
        <ErrorNote error={error} />
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="ui-label" style={{ marginBottom: 8 }}>About you</legend>
          <div className="form-grid">
            <Field label="Your name" required><input className="in" required autoComplete="name" value={f.name} onChange={set("name")} /></Field>
            <Field label="Email" required><input className="in" type="email" required autoComplete="email" value={f.email} onChange={set("email")} /></Field>
            <Field label="Password" required help="At least 8 characters, with a letter and a number."><input className="in" type="password" required minLength={8} autoComplete="new-password" value={f.password} onChange={set("password")} /></Field>
          </div>
        </fieldset>
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="ui-label" style={{ marginBottom: 8 }}>Your business</legend>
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
        <p className="small muted">Already have an account? <Link to="/login">Sign in</Link></p>
      </form>
    </div>
  );
}
