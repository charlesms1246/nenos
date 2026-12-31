"use client";
import { useState } from "react";

export function Copy({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy">
      <span><b>{label}</b><button type="button" className="link" aria-label={`Copy: ${label}`} onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false))}>{copied ? "Copied" : "Copy"}</button></span>
      <code className="key">{text}</code>
    </div>
  );
}
