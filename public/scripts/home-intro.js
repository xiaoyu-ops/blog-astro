(() => {
  const curtain = document.querySelector("[data-home-intro-curtain]");
  const html = document.documentElement;
  if (!(curtain instanceof HTMLElement)) return;

  if (html.dataset.homeIntro !== "pending") {
    curtain.remove();
    return;
  }

  let finished = false;
  let fallbackTimer;

  const cleanup = () => {
    if (finished) return;
    finished = true;
    if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
    html.dataset.homeIntro = "done";
    curtain.remove();
    window.removeEventListener("keydown", handleKeySkip);
    window.removeEventListener("wheel", skipIntro);
  };

  const skipIntro = () => {
    if (finished || html.dataset.homeIntro === "skipping") return;
    html.dataset.homeIntro = "skipping";
    if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
    fallbackTimer = window.setTimeout(cleanup, 300);
  };

  const handleKeySkip = (event) => {
    if (event.key === "Escape" || event.key === "Enter" || event.key === " ") {
      skipIntro();
    }
  };

  curtain.addEventListener("click", skipIntro, { once: true });
  curtain.addEventListener("animationend", (event) => {
    if (event.target === curtain) cleanup();
  });
  window.addEventListener("keydown", handleKeySkip);
  window.addEventListener("wheel", skipIntro, { once: true, passive: true });

  // Safety net in case animationend does not fire (e.g., background tab).
  fallbackTimer = window.setTimeout(cleanup, 1250);
})();
