import type { AccessSetupTarget } from "../lib/types";
import "./AccessIcon.css";

// Always pair the symbol with a visible source label, including in forced colors.
export function AccessIcon({ type, tile = false }: { type: AccessSetupTarget; tile?: boolean }) {
  return <span aria-hidden="true" className={`access-icon access-icon-${type}${tile ? " access-icon-tile" : ""}`} />;
}
