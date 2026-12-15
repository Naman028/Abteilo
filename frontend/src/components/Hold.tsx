// Hold-to-show for password fields (design-mockups signin.js and setup.js).
import { KeyboardEvent, PointerEvent, useEffect, useState } from "react";

const EYE = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
       strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" />
    <path className="slash" d="M4 4l16 16" />
  </svg>
);

/** Hold-to-show: the password is readable only while the eye is held down (mouse, touch, Space or Enter). */
export function useHold() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const hide = () => setShown(false);
    window.addEventListener("blur", hide);
    return () => window.removeEventListener("blur", hide);
  }, []);
  const off = () => setShown(false);
  return {
    shown,
    props: {
      type: "button" as const, "aria-pressed": shown, "aria-label": "Hold to show password", title: "Hold to show password",
      onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
        if (e.button) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setShown(true);
      },
      onPointerUp: off, onPointerCancel: off, onLostPointerCapture: off, onBlur: off, onKeyUp: off,
      onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); setShown(true); } },
      onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault(),
      onClick: (e: { preventDefault: () => void }) => e.preventDefault(),
    },
    eye: EYE,
  };
}

