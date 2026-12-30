import { useEffect, useState } from "react";
import { arSupport, CHECKING_HINT, fallbackHintFor, measureWithAr } from "./arMeasure";
import type { ArMeasureOptions, ArSupport } from "./types";

/** Screen hook: whether to show "Measure with AR", and a start() that returns a MeasuredArea or null. */
export function useArMeasure() {
  const [support, setSupport] = useState<ArSupport | null>(null);
  useEffect(() => {
    let live = true;
    arSupport().then((value) => { if (live) setSupport(value); });
    return () => { live = false; };
  }, []);
  return {
    checking: support === null,
    available: Boolean(support?.supported),
    lidar: Boolean(support?.lidar),
    reason: support?.reason ?? null,
    fallbackHint: support ? fallbackHintFor(support.reason) : CHECKING_HINT,
    start: (options: ArMeasureOptions) => measureWithAr(options),
  };
}
