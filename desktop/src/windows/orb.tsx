import { render } from "preact";
import { useRef } from "preact/hooks";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import { dragOrb, dropOrb, openMain, openQuickBar } from "../bridge.ts";
import { OrbView } from "../orb/orb.tsx";
import { useApp } from "../state.ts";

/** Moving the mouse this far with the button down means dragging, and not a click. */
const DRAG_PX = 4;
const DOUBLE_CLICK_MS = 400;

/** The floating orb (13.1). A click opens the quick bar, a double click the main window, and it can be dragged anywhere. */
const FloatingOrb = () => {
  const state = useApp();
  const pressed = useRef<{ x: number; y: number } | undefined>(undefined);
  const dragging = useRef(false);
  const lastClick = useRef(-Infinity);
  if (!state) return null;

  return (
    <button
      type="button"
      class={`floating${state.online ? "" : " offline"}`}
      aria-label={state.online ? SHORT_NAME : `${SHORT_NAME} is offline`}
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
      <OrbView character={state.account?.character ?? "sterling"} size={58} mini />
    </button>
  );
};

render(<FloatingOrb />, document.getElementById("root")!);
