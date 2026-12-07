/**
 * Client, 7 Dec: on the chart of accounts, picking a Group fills in the Type and Sub-type. The nature of each
 * Tally-style group is fixed here; a group added later takes the type most used by the accounts already in it.
 * Sub-type is the account's role in the system (cash and bank on payment screens, receivable and payable as the
 * party control accounts, VAT for the VAT return); every other account is Normal.
 */
export type Nature = { type: string; sub: string };
const A = "asset", L = "liability", E = "equity", I = "income", X = "expense";
export const GROUP_NATURE: Record<string, Nature> = {
  "Bank accounts": { type: A, sub: "bank" }, "Bank OD accounts": { type: L, sub: "bank" }, "Cash-in-hand": { type: A, sub: "cash" },
  "Sundry debtors": { type: A, sub: "receivable" }, "Sundry creditors": { type: L, sub: "payable" }, "Stock-in-hand": { type: A, sub: "stock" },
  "Current assets": { type: A, sub: "normal" }, "Deposits (asset)": { type: A, sub: "normal" }, "Fixed assets": { type: A, sub: "normal" },
  "Investments": { type: A, sub: "normal" }, "Loans and advances (asset)": { type: A, sub: "normal" }, "Misc. expenses (asset)": { type: A, sub: "normal" },
  "Current liabilities": { type: L, sub: "normal" }, "Duties and taxes": { type: L, sub: "normal" }, "Loans (liability)": { type: L, sub: "normal" },
  "Provisions": { type: L, sub: "normal" }, "Secured loans": { type: L, sub: "normal" }, "Unsecured loans": { type: L, sub: "normal" },
  "Suspense account": { type: L, sub: "normal" }, "Capital account": { type: E, sub: "normal" }, "Reserves and surplus": { type: E, sub: "normal" },
  "Direct incomes": { type: I, sub: "normal" }, "Indirect incomes": { type: I, sub: "normal" }, "Sales accounts": { type: I, sub: "normal" },
  "Direct expenses": { type: X, sub: "normal" }, "Indirect expenses": { type: X, sub: "normal" }, "Purchase accounts": { type: X, sub: "normal" },
};
