import { Popup } from "@/components/Popup";
import { requireCtx } from "@/lib/session";
import { listUsers, listBranches, listRoles } from "@/lib/services/admin";
import { createUserAction, userAccessAction, userPinAction, disableUserAction, resetPasswordAction } from "@/app/actions";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Flash, Link, PageHead } from "@/components/ui";
import { BulkSet } from "@/components/BulkSet";

type Grant = { branch: string; branch_id: string | null; role: string; role_id: string; role_code: string };
const ROLE_HELP: Record<string, string> = {
  admin: "Everything, every branch. Approves credit notes, big discounts, stock adjustments, purchase orders.",
  branch_user: "Enquiry to invoice at the branches ticked: quotations, job cards, assigning, quality check, invoices, payments.",
  technician: "My jobs, clocking on and off, asking for parts, reporting extra work. Signs in on the bay tablet with a PIN.",
  procurement: "Suppliers, purchase orders, goods received, stock and transfers for every branch.",
};

/** Users and access: name, login, role and branches. Employees added in HR get their login here automatically. */
export default async function Users({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const showOff = sp.off === "1";
  const [users, branches, { roles }] = await Promise.all([listUsers(ctx, showOff), listBranches(ctx), listRoles(ctx)]);
  const active = branches.filter((b) => b.active);
  const branchBoxes = (chosen: (string | null)[] = []) => (
    <div data-bulk-scope="">
    {active.length > 1 && <BulkSet kind="check" name="branch_ids" testId="bulk-user-branches" title="Branches:" buttons={[{ label: "All branches", value: "on" }, { label: "Clear", value: "off" }]} />}
    <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
      {active.map((b) => <label key={b.id} className="check shrink"><input type="checkbox" name="branch_ids" value={b.id} defaultChecked={chosen.includes(b.id)} /> {b.code}</label>)}
    </div>
    </div>
  );
  const roleSelect = (current?: string) => (
    <select name="role_id" required defaultValue={current ?? ""}><option value="" disabled>Choose…</option>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
  );
  return (
    <>
      <PageHead title="Users and access" sub="Four roles: Admin, Branch user, Technician, Procurement (head office). Admin and Procurement cover every branch. Everyone added in HR gets a login here automatically: just set a password or a PIN.">
        <Popup id="new-user" wide title="New user" label="+ New user" className="btn sm">
          <form action={createUserAction}>
          <div className="row">
            <div className="field"><label>Name</label><input name="full_name" required /></div>
            <div className="field"><label>Login</label><input name="username" required autoComplete="off" /></div>
            <div className="field"><label>Password (8+)</label><input name="password" type="password" required autoComplete="new-password" /></div>
            <div className="field"><label>Role</label>{roleSelect()}</div>
          </div>
          <div className="field"><label>Branches (for Branch user and Technician)</label>{branchBoxes()}</div>
          <button className="btn">Create user</button>
        </form>
        <ul className="small muted" style={{ marginTop: 8 }}>{roles.map((r) => <li key={r.id}><b>{r.name}</b>: {ROLE_HELP[r.code] ?? ""}</li>)}</ul>
        </Popup>
      </PageHead>
      <Flash sp={sp} />
      <div className="card">
        <div className="row"><h2>Users</h2><span className="shrink small">{showOff ? <Link href="/admin/users">Hide switched-off users</Link> : <Link href="/admin/users?off=1">Show switched-off users</Link>}</span></div>
        <table>
          <thead><tr><th>User</th><th>Role and branches</th><th>Change</th><th><span className="vh">Actions</span></th></tr></thead>
          <tbody>{users.map((u) => {
            const grants = u.grants as Grant[];
            const roleId = grants[0]?.role_id;
            return (
              <tr key={u.id}>
                <td><b>{u.full_name}</b><div className="small muted">{u.username}{u.emp_no ? ` · HR ${u.emp_no}` : ""}{u.status !== "active" ? " · switched off" : ""}{u.locked_until && new Date(u.locked_until) > new Date() ? " · locked" : ""}</div></td>
                <td className="small">{grants.length ? <><b>{grants[0].role}</b><div>{grants.map((g) => g.branch).join(", ")}</div></> : <span className="muted">No access</span>}</td>
                <td>{u.status === "active" && (
                  <details><summary className="small">Change role or branches</summary>
                    <form action={userAccessAction}><input type="hidden" name="user_id" value={u.id} />
                      <div className="field">{roleSelect(roleId)}</div>
                      {branchBoxes(grants.map((g) => g.branch_id))}
                      <button className="btn ghost sm">Save</button>
                    </form>
                  </details>)}</td>
                <td>{u.status === "active" && <>
                  <form action={resetPasswordAction} className="row"><input type="hidden" name="user_id" value={u.id} /><input name="password" type="password" placeholder="New password" autoComplete="new-password" style={{ minHeight: 32 }} /><button className="btn ghost sm shrink">Set password</button></form>
                  {grants.some((g) => g.role_code === "technician") && (
                    <form action={userPinAction} className="row" style={{ marginTop: 4 }}><input type="hidden" name="user_id" value={u.id} /><input name="pin" inputMode="numeric" maxLength={4} placeholder={u.has_pin ? "New PIN" : "4-digit PIN"} style={{ minHeight: 32, width: 110 }} /><button className="btn ghost sm shrink">{u.has_pin ? "Change PIN" : "Set PIN"}</button></form>)}
                  <form action={disableUserAction} style={{ marginTop: 4 }}><input type="hidden" name="user_id" value={u.id} /><ConfirmButton className="btn ghost red-text sm" message={`Switch off ${u.full_name}? This ends their sessions and removes their access.`}>Switch off</ConfirmButton></form>
                </>}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
    </>
  );
}
