import { requireCtx } from "@/lib/session";
import { setPinAction } from "@/app/actions";
import { Flash, PageHead } from "@/components/ui";

/** Tablet PIN, from the profile menu (UAT, 3 Dec: kept off the My jobs screen). */
export default async function MyPin({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await requireCtx();
  const sp = await searchParams;
  return (
    <>
      <PageHead title="Tablet PIN" sub="Your 4-digit PIN for signing in on the shared bay tablet." />
      <Flash sp={sp} />
      <div className="card" style={{ maxWidth: 520 }}>
        <form action={setPinAction}>
          <div className="field"><label htmlFor="pin">New PIN (4 digits)</label><input id="pin" name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required autoComplete="new-password" /></div>
          <div className="field"><label htmlFor="pin2">Type it again</label><input id="pin2" name="pin2" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required autoComplete="new-password" /></div>
          <button className="btn">Save PIN</button>
        </form>
        <p className="small muted">Do not use an easy PIN like 1234 or 0000, and do not tell anyone. Five wrong tries lock the account for 15 minutes.</p>
      </div>
    </>
  );
}
