import type { PointerEvent } from "react";

// A touch on a hybrid device can activate CSS :hover before its click.
// Only a real mouse pointer should reveal an otherwise hidden selection check.
function updateMouseHover(event: PointerEvent<HTMLElement>) {
  event.currentTarget.toggleAttribute("data-mouse-hover", event.pointerType === "mouse");
}

function clearMouseHover(event: PointerEvent<HTMLElement>) {
  event.currentTarget.removeAttribute("data-mouse-hover");
}

export const mouseHover = {
  onPointerEnter: updateMouseHover,
  onPointerMove: updateMouseHover,
  onPointerDownCapture: updateMouseHover,
  onPointerLeave: clearMouseHover,
  onPointerCancel: clearMouseHover,
};
