(() => {
  if (location.origin !== "https://blog.xiaoyu666.cyou") return;
  if (document.visibilityState === "prerender" || navigator.webdriver) return;
  const ua = navigator.userAgent || "";
  if (!ua || /bot|crawl|spider|slurp|headless|playwright|puppeteer|selenium|lighthouse|pagespeed|gptbot|oai-searchbot|chatgpt|claudebot|anthropic|perplexity|ccbot|bytespider|meta-external|facebookexternalhit|twitterbot|linkedinbot|slackbot|discordbot|telegrambot|whatsapp|bingpreview|googleother/i.test(ua)) return;

  const totalEl = document.getElementById("view-total");
  const todayEl = document.getElementById("view-today");
  fetch("https://lab2-public-status.wuzhuoyang252.workers.dev/api/views/track", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    body: JSON.stringify({ path: location.pathname }),
  })
    .then((res) => (res.status === 200 ? res.json() : null))
    .then((data) => {
      if (!data) return;
      if (totalEl) totalEl.textContent = Number(data.total || 0).toLocaleString();
      if (todayEl) todayEl.textContent = Number(data.today || 0).toLocaleString() + (data.saturated ? "+" : "");
    })
    .catch(() => {});
})();
