import { Link } from "react-router-dom";

export default function HomePage() {
  return (
    <main className="page">
      <section className="hero">
        <h1>
          Every order, one kitchen, <span>honest wait times.</span>
        </h1>
        <p>
          StormDesk answers the phone with an AI receptionist, takes website orders, and runs both through one scheduling
          engine that plans the line around your cooks and your oven — so every customer gets a ready time the kitchen can
          actually hit.
        </p>
      </section>

      <section className="tiles" aria-label="Open a station">
        <Link to="/order" className="card tile">
          <div className="icon" aria-hidden>
            ⌘
          </div>
          <h3>Order online</h3>
          <p className="muted">Build a pizza, see the live ready time, check out. Track the order as the kitchen works on it.</p>
        </Link>
        <Link to="/phone" className="card tile">
          <div className="icon" aria-hidden>
            ☏
          </div>
          <h3>Call the restaurant</h3>
          <p className="muted">Talk to the AI receptionist in your browser. It takes the order, reads it back and quotes a real time.</p>
        </Link>
        <Link to="/kitchen" className="card tile">
          <div className="icon" aria-hidden>
            ▦
          </div>
          <h3>Kitchen display</h3>
          <p className="muted">Staff view: what to start next, oven plan, promised times, one-tap status updates. PIN protected.</p>
        </Link>
      </section>

      <section className="flow">
        <h2>How it fits together</h2>
        <ol>
          <li>Website and phone orders go into the same order service and database, with prices computed on the server.</li>
          <li>The scheduling engine plans every active order across prep stations and oven slots, oldest promises first.</li>
          <li>A new order only cuts in line if it won't make anyone else late; otherwise it queues behind them.</li>
          <li>Kitchen taps (started, in the oven, ready) re-plan the line instantly; customers see a new time only when it moves meaningfully.</li>
        </ol>
      </section>
    </main>
  );
}
