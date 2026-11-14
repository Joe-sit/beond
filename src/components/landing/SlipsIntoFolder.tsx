import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import Folder3D from "../home2/Folder3D";
import PaperFly from "../home2/PaperFly";
import type { SlipPaperData } from "../home2/BondScanStack";

/**
 * A year's 50-ทวิ pirouetting into the folder — the app's own "slip collected"
 * animation, on a loop.
 *
 * Not a new drawing of it: the same layered Folder3D (sheet behind, cover in
 * front) and the same PaperFly the dashboard plays when a slip is confirmed
 * over LINE, so the landing promises exactly the moment the product delivers.
 * What is dropped is everything that belongs to a modal — the backdrop, the
 * caption, the acknowledge button and the coin it mints — because here it is
 * scenery, not a step to complete.
 */

const SLIPS: SlipPaperData[] = [
  { id: "l1", symbol: "SIRI267A", issuer: "แสนสิริ", installment: "1/2", wht: 1560, net: 8840 },
  { id: "l2", symbol: "ORI288B", issuer: "ออริจิ้น", installment: "2/2", wht: 2310, net: 13090 },
  { id: "l3", symbol: "BTSG28OA", issuer: "บีทีเอส", installment: "1/4", wht: 990, net: 5610 },
];

// The dashboard's own beats: slips fly for ~2.4s + stagger, the cover shuts
// after, and the run restarts a beat later.
const FLY_AT = 400;
const SHUT_AT = FLY_AT + 3000;
const LOOP_AT = SHUT_AT + 1900;

export default function SlipsIntoFolder({
  scale = 0.72,
  playing = true,
}: {
  scale?: number;
  /** Run the loop. Off, the folder sits shut with its slips parked off-stage
   *  and nothing animating — so the page can build it ahead of time without
   *  paying for it on screen. */
  playing?: boolean;
}) {
  // The slips are built once and replayed, never rebuilt. The dashboard's
  // overlay plays PaperFly a single time, so it mounts it to start the flight;
  // looping that here meant tearing down and rebuilding five 3D sheets every
  // five seconds, each rebuild a stall while the reader watched. Now PaperFly
  // mounts with the folder and each run restarts its CSS animations in place
  // through the Web Animations API.
  const flight = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const animations = () => flight.current?.getAnimations({ subtree: true }) ?? [];

  useLayoutEffect(() => {
    // Mounted ahead of time: hold every sheet at its first keyframe (off-stage)
    // until the loop is asked to run.
    if (!playing) {
      animations().forEach((a) => a.pause());
      setOpen(false);
      return;
    }
    const timers: number[] = [];
    const run = () => {
      animations().forEach((a) => {
        a.cancel();
        a.play();
      });
      setOpen(true);
      timers.push(window.setTimeout(() => setOpen(false), SHUT_AT - FLY_AT));
      timers.push(window.setTimeout(run, LOOP_AT - FLY_AT + FLY_AT));
    };
    timers.push(window.setTimeout(run, FLY_AT));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [playing]);

  // The folder halves only change when their own props do, so switching the
  // loop on or off never rebuilds the two Folder3D trees.
  const sheet = useMemo(() => <Folder3D scale={scale} rx={8} ry={-28} part="sheet" blank />, [scale]);
  const cover = useMemo(() => <Folder3D scale={scale} rx={8} ry={-28} part="cover" open={open} />, [scale, open]);
  const slips = useMemo(() => <PaperFly play slips={SLIPS} left="50%" top="18%" />, []);

  return (
    // Clipped: the slips start ~800px out, and in the dashboard's full-screen
    // overlay that reads as "from off camera". Here it would be one sheet
    // sailing across the middle of the page, so the panel is the frame they
    // fly into.
    <div className="pointer-events-none relative h-full w-full overflow-hidden">
      {/* Same three layers as the dashboard's overlay: sheet (back), the flying
          slips (in front while the cover is open, behind it once it shuts),
          cover (front). */}
      <div className="absolute inset-0">
        <motion.div
          className="absolute z-0"
          style={{ left: "50%", top: "18%", transform: "translateX(-50%)", transformOrigin: "bottom center" }}
          animate={{ opacity: 1 }}
          initial={{ opacity: 0 }}
          transition={{ duration: 0.5, delay: 0.2 }}
        >
          {sheet}
        </motion.div>

        <div ref={flight} className="absolute inset-0" style={{ zIndex: open ? 3 : 1 }}>
          {slips}
        </div>

        <motion.div
          className="absolute z-2"
          style={{ left: "50%", top: "18%", transform: "translateX(-50%)", transformOrigin: "bottom center" }}
          animate={{ opacity: 1 }}
          initial={{ opacity: 0 }}
          transition={{ duration: 0.5, delay: 0.2 }}
        >
          {cover}
        </motion.div>
      </div>
    </div>
  );
}
