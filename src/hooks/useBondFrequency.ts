import { useEffect, useState } from "react";
import { resolveFrequency } from "../lib/bondFrequency";

// Coupon frequency for the bond being added. `ask` turns true when no source
// knows it and the user has to choose; `freq` stays null until there's an answer.
export function useBondFrequency(symbol: string | null, known: number | null = null) {
  const [state, setState] = useState<{ symbol: string | null; freq: number | null; ask: boolean }>({
    symbol: null, freq: null, ask: false,
  });
  useEffect(() => {
    if (!symbol) return;
    let live = true;
    resolveFrequency(symbol, known).then((f) => {
      if (live) setState({ symbol, freq: f, ask: f === null });
    });
    return () => { live = false; };
  }, [symbol, known]);

  // Ignore an answer that belongs to the previously picked bond.
  const current = state.symbol === symbol ? state : { freq: null, ask: false };
  return {
    freq: current.freq,
    ask: current.ask,
    setFreq: (freq: number) => setState({ symbol, freq, ask: true }),
  };
}
