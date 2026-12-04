import { NavLink, Route, Routes, useLocation, Link } from "react-router-dom";
import HomePage from "./pages/HomePage";
import OrderPage from "./pages/OrderPage";
import OrderStatusPage from "./pages/OrderStatusPage";
import KitchenPage from "./pages/KitchenPage";
import PhonePage from "./pages/PhonePage";

function TopBar() {
  return (
    <header className="topbar">
      <Link to="/" className="brand">
        <img src="/favicon.svg" alt="" />
        <span>
          Turano's Pizza Kitchen
          <small>StormDesk front desk</small>
        </span>
      </Link>
      <nav className="nav" aria-label="Main">
        <NavLink to="/order">Order online</NavLink>
        <NavLink to="/phone">Call (simulator)</NavLink>
        <NavLink to="/kitchen">Kitchen</NavLink>
      </nav>
    </header>
  );
}

export default function App() {
  const { pathname } = useLocation();
  const kitchen = pathname.startsWith("/kitchen");
  return (
    <>
      <div className="demo-banner">
        <b>Hackathon demo</b> · Sample menu and prices, not Turano's real menu · Pickup only, pay at the counter
      </div>
      {!kitchen && <TopBar />}
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/order" element={<OrderPage />} />
        <Route path="/order/:id" element={<OrderStatusPage />} />
        <Route path="/phone" element={<PhonePage />} />
        <Route path="/kitchen" element={<KitchenPage />} />
        <Route path="*" element={<div className="page"><h1>Page not found</h1><p className="muted" style={{ marginTop: 10 }}><Link to="/">Back to home</Link></p></div>} />
      </Routes>
    </>
  );
}
