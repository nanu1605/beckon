import { render } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { sizeChip } from "../bridge.ts";
import { EyeIcon } from "../icons.tsx";
import { SOFT } from "../light/shine.ts";
import { useApp } from "../state.ts";

const NAME = { sterling: "Sterling", vesper: "Vesper" };

/** It stands at the top of the screen as long as the assistant looks at it (16.3), beside the glow around the edge. */
const Chip = () => {
  const state = useApp();
  const box = useRef<HTMLParagraphElement>(null);
  const looks = state?.looking ?? false;
  useLayoutEffect(() => {
    // The words are measured in their own font, which may still be loading.
    void document.fonts.load("14px Outfit").then(() => {
      const size = box.current?.getBoundingClientRect();
      if (size) void sizeChip(Math.ceil(size.width) + 2 * SOFT, Math.ceil(size.height) + 2 * SOFT);
    });
  }, [looks]);
  return looks ? <p ref={box} class="chip" role="status"><EyeIcon />{NAME[state?.account?.character ?? "sterling"]} is looking at your screen</p> : null;
};

render(<Chip />, document.getElementById("root")!);
