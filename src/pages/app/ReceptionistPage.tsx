import { Link } from "react-router-dom";
import { useBiz } from "../../session";
import { Card, Icon, Note, PageHeader } from "../../components/ui";
import { TOOL_BY_ID } from "../../../shared/platform";

export default function ReceptionistPage() {
  const { business, tools, on, aiAvailable } = useBiz();
  const phone = tools.find((t) => t.id === "ai_receptionist");
  const chat = tools.find((t) => t.id === "web_chat");
  const issues = [...(phone?.enabled ? phone.issues : []), ...(chat?.enabled ? chat.issues : [])];
  return (
    <>
      <PageHeader title="AI Receptionist" icon="Phone" subtitle="Answers customers by phone and website chat using only your business profile, FAQ, hours, services and menu." />
      {!aiAvailable && <Note tone="warn">AI isn't connected on this server, so the receptionist will tell customers it's unavailable and offer to take a message.</Note>}
      {issues.length > 0 && <Note tone="warn">{issues.join(" ")} <Link to="/app/tools">Fix in AI Tools</Link></Note>}
      <div className="grid-2">
        {on("ai_receptionist") && (
          <Card title={<><Icon name="Phone" /> Phone receptionist</>}>
            <div className="stack">
              <Note tone="info">Real phone numbers need a telephony provider (e.g. Twilio), which isn't connected. You can try the exact same AI receptionist in a browser call simulator — use your microphone or type.</Note>
              <p className="small muted">It can answer questions{on("appointments") && phone?.config.allowBooking !== false ? ", book appointments" : ""}{on("online_ordering") && phone?.config.takeOrders !== false ? ", take pickup orders" : ""} and take messages. Calls appear in your Inbox with a summary.</p>
              <div className="row"><a className="b b-primary" href={`/b/${business.slug}/call`} target="_blank" rel="noreferrer"><Icon name="PhoneCall" size={16} /> Open call simulator ↗</a></div>
            </div>
          </Card>
        )}
        {on("web_chat") && (
          <Card title={<><Icon name="MessageCircle" /> Website chat</>}>
            <div className="stack">
              <p className="small muted">A chat bubble on your public page. It answers from your FAQ, can book appointments and takes messages when it can't help.</p>
              <div className="row"><a className="b b-primary" href={`/b/${business.slug}`} target="_blank" rel="noreferrer"><Icon name="Store" size={16} /> Open my public page ↗</a></div>
            </div>
          </Card>
        )}
      </div>
      <Card title="What it will and won't do">
        <ul className="req-list">
          <li><Icon name="Check" size={14} /> Answers only from your profile, {TOOL_BY_ID.get("ai_receptionist")!.setup.some((f) => f.key === "faq") ? "FAQ, " : ""}hours and services — if it doesn't know, it says so and takes a message.</li>
          <li><Icon name="Check" size={14} /> Books only real open times, and only after the customer clearly confirms.</li>
          <li><Icon name="Check" size={14} /> Never takes payments or card numbers, and never promises things you haven't set up.</li>
          <li><Icon name="Check" size={14} /> Every conversation is saved to your Inbox with a summary.</li>
        </ul>
      </Card>
    </>
  );
}
