import type { ActionResult } from "@/lib/actions";
import { FeatureSwitch } from "@/components/feature-switch";

/**
 * The shop's own switch for packs and unit conversion (Settings → Units).
 * Off, a product is counted and sold in its one unit and the pack tools stay
 * out of sight; a phone shop never needs them.
 */
export function UnitPacksSwitch({ on, action }: { on: boolean; action: (prev: ActionResult | null, fd: FormData) => Promise<ActionResult | null> }) {
  return (
    <FeatureSwitch on={on} action={action} title="Packs and unit conversion">
      Boxes and cartons on a product (1 CTN = 3 BOX = 30 PCS), and measures such as 1 FT = 0.3048 M.
      Off: every product is bought and sold in its one unit, as a phone shop does.
    </FeatureSwitch>
  );
}
