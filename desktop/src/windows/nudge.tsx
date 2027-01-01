import { render } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { openMain, sizeNudge } from "../bridge.ts";
import { SOFT } from "../light/shine.ts";
import { useApp } from "../state.ts";

/** A few words beside the floating orb (13.1). A click opens the main window. */
const Nudge = () => {
  const text = useApp()?.nudge;
  const box = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    // The words are measured in their own font, which may still be loading.
    void document.fonts.load("14px Outfit").then(() => {
      const size = box.current?.getBoundingClientRect();
      if (size) void sizeNudge(Math.ceil(size.width) + 2 * SOFT, Math.ceil(size.height) + 2 * SOFT);
    });
  }, [text]);
  return text ? <button ref={box} type="button" class="nudge" onClick={() => void openMain()}><span role="status">{text}</span></button> : null;
};

render(<Nudge />, document.getElementById("root")!);
