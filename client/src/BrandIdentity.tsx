import { BrainCircuit, Code2 } from "lucide-react";

export default function BrandIdentity() {
  return (
    <>
      <span className="brand-mark" aria-hidden="true">
        <BrainCircuit className="brand-brain" size={18} />
        <Code2 className="brand-code" size={12} />
      </span>
      <span className="brand-wordmark" aria-label="CODE MASTER"><span>CODE</span><strong>MASTER</strong></span>
    </>
  );
}
