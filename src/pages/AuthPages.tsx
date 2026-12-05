import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { rememberBusiness, useSession } from "../session";
import { ErrorNote, Field, useAction, useDocumentTitle } from "../components/ui";
import { BUSINESS_SIZES, TIMEZONES } from "../../shared/platform";
import type { MeResponse } from "../../shared/platformTypes";

export function BrandRow({ height = 30 }: { height?: number }) {
  return <Link to="/" className="brand-row"><img className="brand-logo" src="/amicable-logo.png" alt="Amicable" style={{ height }} /></Link>;
}

// Split layout: a black glass panel with a red glow on the left, the form on the right.
function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-split">
      <aside className="auth-side" aria-hidden="true">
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

const GOOGLE_MESSAGES: Record<string, string> = {
  failed: "Google sign-in didn't work. Please try again, or use your email and password.",
  cancelled: "Google sign-in was cancelled.",
  off: "Google sign-in isn't set up on this server.",
};

/** Paths on this site only: "/app", never "//evil.com" or "/\\evil.com" (browsers read "\\" as "/"). */
const safeNext = (next: string | null) => (next && /^\/(?![/\\])/.test(next) && !next.includes("\\") ? next : "/app");

/** Reads ?google=… once (set by the server after a failed Google sign-in), then drops it from the address bar. */
function useGoogleError(): string | null {
  const [params, setParams] = useSearchParams();
  const [code] = useState(() => params.get("google"));
  useEffect(() => {
    if (!params.has("google")) return;
    const rest = new URLSearchParams(params);
    rest.delete("google");
    setParams(rest, { replace: true });
  }, [params, setParams]);
  return code ? (GOOGLE_MESSAGES[code] ?? GOOGLE_MESSAGES.failed) : null;
}

// A full-page link (not fetch): the server redirects to Google and back.
function GoogleButton({ next, label }: { next: string; label: string }) {
  const { me } = useSession();
  if (!me?.googleSignIn) return null;
  return (
    <>
      <a className="b b-lg b-google" href={`/api/auth/google/start?next=${encodeURIComponent(next)}`}>
        <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
          <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
          <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
          <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
          <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
        </svg>
        {label}
      </a>
      <div className="auth-or" aria-hidden="true"><span>or</span></div>
    </>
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
  const googleError = useGoogleError();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const me = await run(() => api<MeResponse>("/api/auth/login", { body: { email, password } }));
    if (!me) return;
    setMe(me);
    navigate(safeNext(params.get("next")));
  };
  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={submit}>
        <span className="auth-mobile-brand"><BrandRow /></span>
        <div>
          <h1>Welcome back</h1>
          <p className="lead">Sign in to your business workspace.</p>
        </div>
        <ErrorNote error={error ?? googleError} />
        <GoogleButton next={safeNext(params.get("next"))} label="Continue with Google" />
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
        <GoogleButton next="/app" label="Sign up with Google" />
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
