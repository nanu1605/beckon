import { render } from "preact";
import { useRef, useState } from "preact/hooks";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import { dragOrb, dropOrb, openMain, openQuickBar } from "../bridge.ts";
import { OrbView } from "../orb/orb.tsx";
import { isAtWork, level, modeOf, useApp } from "../state.ts";

/** Moving the mouse this far with the button down means dragging, and not a click. */
const DRAG_PX = 4;
const DOUBLE_CLICK_MS = 400;
const DOES = { idle: "", listening: " is listening", working: " is working", speaking: " is speaking" };

/** The floating orb (13.1). A click opens the quick bar, which listens, a double click the main window, and it can be dragged. */
const FloatingOrb = () => {
  const [pulses, setPulses] = useState(false);
  const state = useApp((event) => { if (event.kind === "pulse") setPulses(true); });
  const pressed = useRef<{ x: number; y: number } | undefined>(undefined);
  const dragging = useRef(false);
  const lastClick = useRef(-Infinity);
  if (!state) return null;
  const { muted, microphone } = state.talking;
  const mode = modeOf(state);

  return (
    <button
      type="button"
      class={`floating${state.online ? "" : " offline"}${isAtWork(state) || state.task?.state === "waiting_for_answer" ? " at-work" : ""}${pulses ? " pulses" : ""}`}
      onAnimationEnd={() => setPulses(false)}
      aria-label={!state.online ? `${SHORT_NAME} is offline` : muted && mode === "idle" ? `${SHORT_NAME}, microphone muted` : `${SHORT_NAME}${DOES[mode]}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // From now on every move and the release come here, also from outside the orb.
        event.currentTarget.setPointerCapture(event.pointerId);
        pressed.current = { x: event.screenX, y: event.screenY };
      }}
      onPointerMove={(event) => {
        // Windows may keep a release to itself that happens outside of the orb.
        if (!(event.buttons & 1)) {
          pressed.current = undefined;
          if (dragging.current) void dropOrb();
          dragging.current = false;
        }
        const start = pressed.current;
        if (!start || Math.hypot(event.screenX - start.x, event.screenY - start.y) < DRAG_PX) return;
        pressed.current = undefined;
        dragging.current = true;
        void dragOrb();
      }}
      onLostPointerCapture={() => {
        if (dragging.current) void dropOrb();
        dragging.current = false;
      }}
      onPointerUp={(event) => {
        if (event.button !== 0 || !pressed.current) return;
        pressed.current = undefined;
        const now = performance.now();
        const double = now - lastClick.current < DOUBLE_CLICK_MS;
        lastClick.current = double ? -Infinity : now;
        void (double ? openMain() : openQuickBar());
      }}
    >
      <OrbView character={state.account?.character ?? "sterling"} mode={mode} muted={muted} microphone={microphone} level={level} size={58} mini beside={state.talking.mode === "idle"} />
    </button>
  );
};

render(<FloatingOrb />, document.getElementById("root")!);
