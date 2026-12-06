import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { rememberBusiness, useSession } from "../session";
import { ErrorNote, Field, useAction, useDocumentTitle } from "../components/ui";
import { BUSINESS_SIZES, TIMEZONES } from "../../shared/platform";
import type { MeResponse } from "../../shared/platformTypes";
import { BrandLogo } from "../components/BrandLogo";

export function BrandRow({ height = 30 }: { height?: number }) {
  return <Link to="/" className="brand-row"><BrandLogo size={height} /></Link>;
}

// Split layout: a black glass panel with a red glow on the left, the form on the right.
function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-split">
      <aside className="auth-side" aria-hidden="true">
        <Link to="/" className="logo-pill" tabIndex={-1}><BrandLogo alt="" /></Link>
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

/**
 * Paths on this site only: "/app", never "//evil.com" or "/\\evil.com" (browsers read "\\" as "/").
 * Never the sign-in or sign-up page itself: a signed-in visitor is sent to `next`, which would loop.
 */
const safeNext = (next: string | null) =>
  next && /^\/(?![/\\])/.test(next) && !next.includes("\\") && !/^\/(login|signup)(?:[/?#]|$)/.test(next) ? next : "/app";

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

/** The email of the last sign-in made with "Remember me" ticked, filled in next time. */
const EMAIL_KEY = "amicable.email";
const rememberedEmail = () => {
  try { return localStorage.getItem(EMAIL_KEY) ?? ""; } catch { return ""; }
};
function rememberEmail(email: string, remember: boolean) {
  try {
    if (remember) localStorage.setItem(EMAIL_KEY, email.trim());
    else localStorage.removeItem(EMAIL_KEY);
  } catch { /* storage blocked (private mode): nothing to remember */ }
}

// A full-page link (not fetch): the server redirects to Google and back.
function GoogleButton({ next, label, remember = true }: { next: string; label: string; remember?: boolean }) {
  const { me } = useSession();
  if (!me?.googleSignIn) return null;
  return (
    <>
      <a className="b b-lg b-google" href={`/api/auth/google/start?next=${encodeURIComponent(next)}${remember ? "" : "&remember=0"}`}>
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
  const { me: session, loading, setMe } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState(rememberedEmail);
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const { busy, error, run } = useAction();
  const googleError = useGoogleError();
  const next = safeNext(params.get("next"));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const me = await run(() => api<MeResponse>("/api/auth/login", { body: { email, password, remember } }));
    if (!me) return;
    rememberEmail(email, remember);
    setMe(me);
    navigate(next, { replace: true });
  };
  // Still signed in (Remember me): straight to the workspace, not the form again.
  if (!loading && session?.user) return <Navigate to={next} replace />;
  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={submit}>
        <span className="auth-mobile-brand"><BrandRow /></span>
        <div>
          <h1>Welcome back</h1>
          <p className="lead">Sign in to your business workspace.</p>
        </div>
        <ErrorNote error={error ?? googleError} />
        <GoogleButton next={next} label="Continue with Google" remember={remember} />
        <Field label="Email"><input className="in" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password"><input className="in" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <div className="auth-row">
          <label className="check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember me</label>
          <Link to="/forgot-password" state={{ email }}>Forgot password?</Link>
        </div>
        <button className="b b-primary b-lg" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <p className="switch">New here? <Link to="/signup">Create an account</Link></p>
      </form>
    </AuthLayout>
  );
}

export function SignupPage() {
  useDocumentTitle("Create your account · Amicable");
  const { me: session, loading, setMe } = useSession();
  const navigate = useNavigate();
  const signedUp = useRef(false);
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
    signedUp.current = true; // the new account goes to onboarding, not the redirect below
    await rememberBusiness(res.createdBusinessId);
    setMe(res);
    navigate(`/onboarding/${res.createdBusinessId}`);
  };
  if (!loading && session?.user && !signedUp.current) return <Navigate to="/app" replace />;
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

export function ForgotPasswordPage() {
  useDocumentTitle("Reset your password · Amicable");
  const loc = useLocation();
  const [email, setEmail] = useState(() => (loc.state as { email?: string } | null)?.email ?? "");
  const [sent, setSent] = useState<{ delivery: "email" | "console" } | null>(null);
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const res = await run(() => api<{ ok: true; delivery: "email" | "console" }>("/api/auth/forgot", { body: { email } }));
    if (res) setSent(res);
  };
  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={submit}>
        <span className="auth-mobile-brand"><BrandRow /></span>
        <div>
          <h1>Forgot your password?</h1>
          <p className="lead">Enter the email you sign in with and we'll send you a link to choose a new one.</p>
        </div>
        <ErrorNote error={error} />
        {sent ? (
          <>
            {/* The same message whether or not the email has an account. */}
            <div className="note note-ok" role="status">
              <span>If <b>{email}</b> has an Amicable account, a reset link is on its way. It works once, for 20 minutes.</span>
            </div>
            {sent.delivery === "console" && (
              <div className="note note-warn" role="note">
                <span><b>Local/demo mode:</b> email isn't set up on this server (SMTP settings in <code>.env</code>), so the link is printed in the terminal running the server instead.</span>
              </div>
            )}
            <button type="button" className="b b-lg" onClick={() => setSent(null)}>Send another link</button>
          </>
        ) : (
          <>
            <Field label="Email"><input className="in" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
            <button className="b b-primary b-lg" disabled={busy}>{busy ? "Sending…" : "Send reset link"}</button>
          </>
        )}
        <p className="switch">Remembered it? <Link to="/login">Sign in</Link></p>
      </form>
    </AuthLayout>
  );
}

/** Reads the token from #token=… once, then removes it from the address bar and history. */
function useResetToken(): string {
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "");
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  }, []);
  return token;
}

export function ResetPasswordPage() {
  useDocumentTitle("Choose a new password · Amicable");
  const { setMe } = useSession();
  const navigate = useNavigate();
  const token = useResetToken();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMismatch(password !== confirm);
    if (password !== confirm) return;
    const me = await run(() => api<MeResponse>("/api/auth/reset", { body: { token, password } }));
    if (!me) return;
    setMe(me);
    navigate("/app", { replace: true });
  };
  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={submit}>
        <span className="auth-mobile-brand"><BrandRow /></span>
        <div>
          <h1>Choose a new password</h1>
          <p className="lead">You'll be signed out everywhere else, then signed in here.</p>
        </div>
        {!token ? (
          <>
            <ErrorNote error="This reset link is incomplete. Open the link from the email again, or ask for a new one." />
            <Link className="b b-primary b-lg" to="/forgot-password">Ask for a new link</Link>
          </>
        ) : (
          <>
            <ErrorNote error={mismatch ? "The two passwords don't match." : error} />
            <Field label="New password" required help="At least 8 characters, with a letter and a number.">
              <input className="in" type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Field label="New password again" required>
              <input className="in" type="password" required minLength={8} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </Field>
            <button className="b b-primary b-lg" disabled={busy}>{busy ? "Saving…" : "Save and sign in"}</button>
            {error && <p className="switch"><Link to="/forgot-password">Ask for a new link</Link></p>}
          </>
        )}
      </form>
    </AuthLayout>
  );
}
