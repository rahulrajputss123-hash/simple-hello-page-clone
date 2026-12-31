/**
 * Turn an offer's plain "requirements" text into numbered steps for the detail page (pure).
 *  - one step per line; a single line with "1. .. 2. .." or "a → b" is split too
 *  - leading bullets / numbers are removed (the page numbers the steps itself)
 *  - a line starting with "Proof:" is not a step: it says what the screenshot must show
 */
export type ManualSteps = { steps: string[]; proofHint: string | null };

const PROOF_LINE = /^\s*(?:[-•*]\s*)?proof\s*[:\-–]\s*(.+)$/i;
const LEADING_MARK = /^\s*(?:[-•*▪◦]+|\(?\d{1,2}[.)]|step\s*\d{1,2}\s*[:.)\-])\s*/i;

export function parseManualSteps(text: string | null | undefined): ManualSteps {
  let lines = (text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let proofHint: string | null = null;
  lines = lines.filter((line) => {
    const m = PROOF_LINE.exec(line);
    if (!m) return true;
    proofHint = m[1]!.trim();
    return false;
  });
  if (lines.length === 1) {
    // "1. Open 2. Join" or "Open → Join". A number must follow a space or start the line, so "v2. 0" or "$1.50" stay whole.
    const parts = lines[0]!.split(/(?:^|\s)(?=\d{1,2}[.)]\s)|→/).map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) lines = parts;
  }
  const steps = lines.map((l) => l.replace(LEADING_MARK, "").trim()).filter(Boolean);
  return { steps, proofHint };
}
