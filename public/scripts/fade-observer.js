const fadeElements = document.querySelectorAll(".fade-up");
const revealElements = () => fadeElements.forEach((el) => el.classList.add("fade-visible"));
if (!("IntersectionObserver" in window)) revealElements(); else {
  // Anything already in the first viewport is shown immediately; only content below the fold animates in.
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  const observer = new IntersectionObserver((entries) => entries.forEach((entry) => { if (entry.isIntersecting) { entry.target.classList.add("fade-visible"); observer.unobserve(entry.target); } }), { threshold: 0.1, rootMargin: "-20px 0px -20px 0px" });
  fadeElements.forEach((el) => {
    if (el.getBoundingClientRect().top < viewportHeight) el.classList.add("fade-instant", "fade-visible");
    else observer.observe(el);
  });
}
