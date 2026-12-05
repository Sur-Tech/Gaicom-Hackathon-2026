// Settings → Amicable: how Amicable talks to the owner (name, tone, length, priorities, email sign-off).
import { useEffect, useState } from "react";
import { api } from "../api";
import { useBiz } from "../session";
import { ErrorNote, Field, Spinner, useAction, useLoad } from "./ui";

interface Prefs { poweredBy?: string; callMe: string; tone: "friendly" | "professional" | "playful"; chattiness: "brief" | "normal" | "detailed"; priorities: string; signOff: string }

export function AmicablePrefsForm() {
  const { b, can } = useBiz();
  const { data } = useLoad<Prefs>(b("/amicable/prefs"));
  const poweredBy = data?.poweredBy;
  const [f, setF] = useState<Prefs | null>(null);
  const [saved, setSaved] = useState(false);
  const save = useAction();
  useEffect(() => { if (data) setF(data); }, [data]);
  if (!f) return <Spinner />;
  const set = <K extends keyof Prefs>(k: K) => (e: { target: { value: string } }) => { setSaved(false); setF({ ...f, [k]: e.target.value as Prefs[K] }); };
  const off = !can("manager");
  return (
    <form className="stack-sm" onSubmit={async (e) => { e.preventDefault(); const r = await save.run(() => api<Prefs>(b("/amicable/prefs"), { method: "PUT", body: f })); if (r) { setF(r); setSaved(true); } }}>
      {poweredBy && poweredBy !== "none" && <p className="small muted" style={{ margin: 0 }}>Powered by {poweredBy.replace(/ \(backup: (.*)\)/, ", with $1 as backup")}</p>}
      <Field label="What should Amicable call you?" help="Leave empty to use your first name."><input className="in" maxLength={40} value={f.callMe} onChange={set("callMe")} disabled={off} placeholder="e.g. Sam, Chef, boss" /></Field>
      <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
        <Field label="Tone">
          <select className="in" value={f.tone} onChange={set("tone")} disabled={off}>
            <option value="friendly">Friendly</option><option value="professional">Professional</option><option value="playful">Playful</option>
          </select>
        </Field>
        <Field label="How chatty">
          <select className="in" value={f.chattiness} onChange={set("chattiness")} disabled={off}>
            <option value="brief">Brief</option><option value="normal">Normal</option><option value="detailed">Detailed</option>
          </select>
        </Field>
      </div>
      <Field label="Business priorities" help="Amicable weighs its tips toward these."><textarea className="in" rows={2} maxLength={500} value={f.priorities} onChange={set("priorities")} disabled={off} placeholder="e.g. keep food cost under 30%, faster pickup times" /></Field>
      <Field label="Email sign-off" help="Used at the end of every email Amicable writes."><textarea className="in" rows={2} maxLength={200} value={f.signOff} onChange={set("signOff")} disabled={off} placeholder={"e.g. Thanks,\nSam, Millburn Slice House"} /></Field>
      <ErrorNote error={save.error} />
      {!off && <div className="row"><button className="b b-primary b-sm" disabled={save.busy}>{save.busy ? "Saving…" : "Save"}</button>{saved && <span className="small muted">Saved. Amicable uses this from the next message.</span>}</div>}
    </form>
  );
}
