"use client";
export function AutoSubmitSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} onChange={(e) => e.currentTarget.form?.requestSubmit()} />;
}

/** A file box that uploads as soon as files are chosen (UAT, 2 Dec: no separate "Add photo" button). */
export function AutoUploadFile(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input type="file" {...props} onChange={(e) => { if (e.currentTarget.files?.length) e.currentTarget.form?.requestSubmit(); }} />;
}
