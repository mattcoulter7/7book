type MotionTarget = "detail" | "board";
type Frame = { x: number; y: number; width: number; height: number };
type Motion = { memory: string; target: MotionTarget; frame: Frame; when: number };

const transitionKey = (project: string) => "7book-memory-motion:" + project;
const scrollKey = (project: string) => "7book-memory-scroll:" + project;

export function rememberMemoryNavigation(project: string, memory: string, target: MotionTarget, image: HTMLImageElement | null) {
  if (target === "detail") sessionStorage.setItem(scrollKey(project), String(window.scrollY));
  const rect = image?.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return;
  const { x, y, width, height } = rect;
  sessionStorage.setItem(transitionKey(project), JSON.stringify({ memory, target, frame: { x, y, width, height }, when: Date.now() } satisfies Motion));
}

export function playMemoryNavigation(project: string, target: MotionTarget, getImage: (memory: string) => HTMLImageElement | null) {
  const saved = sessionStorage.getItem(transitionKey(project));
  if (!saved) return;
  let motion: Motion;
  try { motion = JSON.parse(saved); } catch { return; }
  if (motion.target !== target) return;
  sessionStorage.removeItem(transitionKey(project));
  if (Date.now() - motion.when > 6_000) return;
  let active: Animation | undefined;
  let restore: (() => void) | undefined;
  const tick = requestAnimationFrame(() => {
    if (target === "board") window.scrollTo({ top: Number(sessionStorage.getItem(scrollKey(project)) ?? window.scrollY), behavior: "instant" });
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const image = getImage(motion.memory);
    if (!image?.complete || !image.naturalWidth) return;
    const destination = image.getBoundingClientRect();
    const initial = motion.frame;
    if (!destination.width || !destination.height || ![initial.x, initial.y, initial.width, initial.height].every(Number.isFinite)) return;
    if (destination.bottom <= 0 || destination.top >= window.innerHeight) return;
    const overlay = new Image();
    overlay.src = image.currentSrc;
    overlay.alt = "";
    overlay.setAttribute("aria-hidden", "true");
    Object.assign(overlay.style, { position: "fixed", pointerEvents: "none", objectFit: "cover", zIndex: "20", borderRadius: "12px" });
    document.body.append(overlay);
    const previous = image.style.opacity;
    image.style.opacity = "0";
    restore = () => { overlay.remove(); image.style.opacity = previous; };
    const frame = ({ x, y, width, height }: Frame) => ({ left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
    active = overlay.animate([frame(initial), frame(destination)], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)", fill: "both" });
    void active.finished.then(restore, restore);
  });
  return () => { cancelAnimationFrame(tick); active?.cancel(); restore?.(); };
}
