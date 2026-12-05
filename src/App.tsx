import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useSession, chooseBusinessId } from "./session";
import { Spinner } from "./components/ui";
import LandingPage from "./pages/HomePage";
import { ForgotPasswordPage, LoginPage, ResetPasswordPage, SignupPage } from "./pages/AuthPages";

const OnboardingPage = lazy(() => import("./pages/OnboardingPage"));
const AppShell = lazy(() => import("./components/AppShell"));
const StorefrontPage = lazy(() => import("./pages/public/StorefrontPage"));
const OrderPage = lazy(() => import("./pages/OrderPage"));
const OrderStatusPage = lazy(() => import("./pages/OrderStatusPage"));
const PhonePage = lazy(() => import("./pages/PhonePage"));

function RequireUser({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  const loc = useLocation();
  if (loading) return <Spinner />;
  if (!me?.user) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <>{children}</>;
}

/** /app without a business yet → create one; otherwise the workspace. */
function AppEntry() {
  const { me } = useSession();
  const bid = me ? chooseBusinessId(me) : null;
  if (!bid) return <Navigate to="/onboarding/new" replace />;
  const biz = me!.businesses.find((b) => b.id === bid)!;
  if (biz.onboarding !== "done") return <Navigate to={`/onboarding/${bid}`} replace />;
  return <AppShell bid={bid} />;
}

export default function App() {
  return (
    <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/onboarding/:bid" element={<RequireUser><OnboardingPage /></RequireUser>} />
        <Route path="/app/*" element={<RequireUser><AppEntry /></RequireUser>} />
        <Route path="/b/:slug" element={<StorefrontPage />} />
        <Route path="/b/:slug/order" element={<OrderPage />} />
        <Route path="/b/:slug/order/:id" element={<OrderStatusPage />} />
        <Route path="/b/:slug/call" element={<PhonePage />} />
        <Route path="*" element={<div className="center-screen"><div className="stack" style={{ textAlign: "center" }}><h1>Page not found</h1><a href="/">Go to the home page</a></div></div>} />
      </Routes>
    </Suspense>
  );
}
