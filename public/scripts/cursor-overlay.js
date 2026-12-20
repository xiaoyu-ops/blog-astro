(() => {
  const supportsFinePointer =
    window.matchMedia("(hover: hover) and (pointer: fine)").matches &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const spotlight = document.querySelector("[data-cursor-spotlight]");
  const dot = document.querySelector("[data-cursor-dot]");
  const crosshair = document.querySelector("[data-cursor-crosshair]");
  const coordsEl = document.querySelector("[data-cursor-coords]");

  if (
    !supportsFinePointer ||
    !(spotlight instanceof SVGElement) ||
    !(dot instanceof HTMLElement) ||
    !(crosshair instanceof HTMLElement) ||
    !(coordsEl instanceof HTMLElement)
  ) {
    return;
  }

  const html = document.documentElement;
  let targetX = -300;
  let targetY = -300;
  let currentX = -300;
  let currentY = -300;
  let active = false;
  let rafId = null;
  let currentState = "default";

  const resolveZone = (target) => {
    if (!(target instanceof Element)) return "default";

    const explicit = target.closest("[data-cursor-zone]")?.getAttribute("data-cursor-zone");
    if (explicit) return explicit;

    // Yield to native cursors in reading prose, selectable text, inputs, and the peelable sticker.
    if (
      target.closest(
        "[data-hero-sticker], .prose, .project-content, pre, code, input, textarea, .select-text",
      )
    ) {
      return "native";
    }

    if (target.closest("a, button, summary, [role='tab'], [role='button']")) {
      return "interactive";
    }

    return "default";
  };

  const setState = (nextState) => {
    if (nextState === currentState) return;
    currentState = nextState;
    dot.dataset.state = nextState;
    crosshair.dataset.state = nextState;
  };

  const render = () => {
    rafId = null;
    if (!active) return;

    const dx = targetX - currentX;
    const dy = targetY - currentY;

    if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25) {
      currentX = targetX;
      currentY = targetY;
    } else {
      currentX += dx * 0.24;
      currentY += dy * 0.24;
      rafId = window.requestAnimationFrame(render);
    }

    crosshair.style.transform = `translate3d(${currentX.toFixed(1)}px, ${currentY.toFixed(1)}px, 0)`;
  };

  const scheduleRender = () => {
    if (rafId === null) {
      rafId = window.requestAnimationFrame(render);
    }
  };

  const hidePointer = () => {
    active = false;
    html.classList.remove("has-pointer-active", "has-custom-cursor");
    dot.classList.remove("is-pressed");
    crosshair.classList.remove("is-pressed");
    setState("default");
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const handleMove = (event) => {
    if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") {
      hidePointer();
      return;
    }

    targetX = event.clientX;
    targetY = event.clientY;

    if (!active) {
      currentX = targetX;
      currentY = targetY;
      active = true;
      html.classList.add("has-pointer-active", "has-custom-cursor");
    }

    // Center dot tracks the real pointer at 0 latency so clicking never feels floaty.
    dot.style.transform = `translate3d(${targetX}px, ${targetY}px, 0)`;

    spotlight.style.setProperty("--cursor-x", `${targetX}px`);
    spotlight.style.setProperty("--cursor-y", `${targetY}px`);

    const xi = String(Math.max(0, Math.round(targetX))).padStart(3, "0");
    const yi = String(Math.max(0, Math.round(targetY))).padStart(3, "0");
    coordsEl.textContent = `x:${xi} y:${yi}`;

    const nearRight = targetX > window.innerWidth - 110;
    const nearBottom = targetY > window.innerHeight - 44;
    coordsEl.style.left = nearRight ? "auto" : "calc(100% + 6px)";
    coordsEl.style.right = nearRight ? "calc(100% + 6px)" : "auto";
    coordsEl.style.top = nearBottom ? "auto" : "calc(100% + 4px)";
    coordsEl.style.bottom = nearBottom ? "calc(100% + 4px)" : "auto";

    setState(resolveZone(event.target));
    scheduleRender();
  };

  window.addEventListener("pointermove", handleMove, { passive: true });
  window.addEventListener(
    "pointerdown",
    () => {
      if (!active) return;
      dot.classList.add("is-pressed");
      crosshair.classList.add("is-pressed");
    },
    { passive: true },
  );
  window.addEventListener(
    "pointerup",
    () => {
      dot.classList.remove("is-pressed");
      crosshair.classList.remove("is-pressed");
    },
    { passive: true },
  );
  window.addEventListener(
    "pointercancel",
    () => {
      dot.classList.remove("is-pressed");
      crosshair.classList.remove("is-pressed");
    },
    { passive: true },
  );
  document.addEventListener("mouseleave", hidePointer);
  window.addEventListener("blur", hidePointer);
})();
