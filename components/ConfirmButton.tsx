"use client";
/** A submit button that asks first, for actions that cannot be undone. */
export function ConfirmButton({ message, className, children, disabled, name, value, form }: { message: string; className?: string; children: React.ReactNode; disabled?: boolean; name?: string; value?: string; form?: string }) {
  return <button type="submit" form={form} className={className} disabled={disabled} name={name} value={value} onClick={(e) => { if (!window.confirm(message)) e.preventDefault(); }}>{children}</button>;
}
