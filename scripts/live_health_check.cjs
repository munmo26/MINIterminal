const BASE_URL = (
  (process.env.APP_URL || "").trim() ||
  "https://stock-fundamentals-sigma.vercel.app"
).replace(/\/+$/, "");

const MAX_STALE_DAYS = Number(process.env.MAX_STALE_DAYS || 7);
const SKIP_BROWSER = process.env.SKIP_BROWSER === "1";
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function daysSince(isoDate) {
  const then = Date.parse(`${isoDate}T00:00:00Z`);
  assert(!Number.isNaN(then), `Unparseable date: ${isoDate}`);
  return (Date.now() - then) / (1000 * 60 * 60 * 24);
}

async function fetchJson(path) {
  const url = `${BASE_URL}${path}`;
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "stock-fundamentals-healthcheck/1.0" },
  });
  assert(res.ok, `${path} returned HTTP ${res.status}`);
  return res.json();
}

async function checkApis() {
  console.log(`[1/2] Checking HTTP & API contracts on ${BASE_URL} ...`);

  // Home HTML
  const homeRes = await fetch(`${BASE_URL}/`);
  assert(homeRes.ok, `/ returned HTTP ${homeRes.status}`);
  const html = await homeRes.text();
  assert(
    !/This page couldn[’']t load/i.test(html),
    "Home page HTML contains Next.js error boundary"
  );

  // /api/symbol/NVDA
  const nvda = await fetchJson("/api/symbol/NVDA");
  assert(Array.isArray(nvda.dailySeries) && nvda.dailySeries.length >= 500, "NVDA dailySeries too short");
  const badNvdaDates = nvda.dailySeries.filter((p) => typeof p.date !== "string" || !ISO_DATE_RE.test(p.date));
  assert(
    badNvdaDates.length === 0,
    `NVDA dailySeries has ${badNvdaDates.length} invalid dates (sample: ${JSON.stringify(badNvdaDates[0]?.date)})`
  );
  const nvdaLast = nvda.dailySeries[nvda.dailySeries.length - 1].date;
  const nvdaAge = daysSince(nvdaLast);
  assert(nvdaAge <= MAX_STALE_DAYS, `NVDA data is stale: last=${nvdaLast} (${nvdaAge.toFixed(1)}d old)`);
  assert(Array.isArray(nvda.fundamentals) && nvda.fundamentals.length > 0, "NVDA fundamentals empty");
  console.log(`  OK /api/symbol/NVDA -> ${nvda.dailySeries.length} rows, last=${nvdaLast}`);

  // /api/benchmark?symbol=SPY
  const spy = await fetchJson("/api/benchmark?symbol=SPY");
  assert(Array.isArray(spy.points) && spy.points.length >= 500, "SPY points too short");
  const badSpyDates = spy.points.filter((p) => typeof p.date !== "string" || !ISO_DATE_RE.test(p.date));
  assert(
    badSpyDates.length === 0,
    `SPY points has ${badSpyDates.length} invalid dates (sample: ${JSON.stringify(badSpyDates[0]?.date)})`
  );
  const spyLast = spy.points[spy.points.length - 1].date;
  const spyAge = daysSince(spyLast);
  assert(spyAge <= MAX_STALE_DAYS, `SPY data is stale: last=${spyLast} (${spyAge.toFixed(1)}d old)`);
  console.log(`  OK /api/benchmark?symbol=SPY -> ${spy.points.length} rows, last=${spyLast}`);

  // /api/macro
  const macro = await fetchJson("/api/macro");
  const seriesKeys = Object.keys(macro.series || {});
  assert(seriesKeys.length >= 5, `Macro series count too low: ${seriesKeys.length}`);
  for (const k of seriesKeys) {
    const pts = macro.series[k];
    assert(Array.isArray(pts) && pts.length > 0, `Macro series ${k} is empty`);
    assert(ISO_DATE_RE.test(pts[pts.length - 1].date), `Macro series ${k} has invalid date`);
  }
  console.log(`  OK /api/macro -> ${seriesKeys.length} series, asOf=${macro.asOfDate}`);
}

async function checkBrowserRender() {
  if (SKIP_BROWSER) {
    console.log("[2/2] Skipping headless browser check (SKIP_BROWSER=1).");
    return;
  }

  console.log(`[2/2] Running Playwright Chromium render check on ${BASE_URL} ...`);
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ headless: true });

  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    page.on("pageerror", (err) => pageErrors.push(err.message || String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("response", (res) => {
      const url = res.url();
      if (url.startsWith(BASE_URL) && !url.endsWith("/favicon.ico") && res.status() >= 400) {
        failedRequests.push(`${res.status()} ${url}`);
      }
    });

    await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle", timeout: 45000 });
    await page.waitForTimeout(3000);

    const bodyText = await page.evaluate(() => document.body.innerText || "");
    assert(
      !/This page couldn[’']t load|Application error/i.test(bodyText),
      `Client error screen rendered: ${bodyText.slice(0, 200)}`
    );

    const visibleCanvases = await page.evaluate(() => {
      const list = Array.from(document.querySelectorAll("canvas"));
      return list.filter((c) => {
        const r = c.getBoundingClientRect();
        return r.width > 50 && r.height > 50;
      }).length;
    });
    assert(visibleCanvases >= 1, "No rendered chart <canvas> found on initial load");
    assert(pageErrors.length === 0, `Uncaught pageerror(s): ${pageErrors.join(" | ")}`);
    assert(consoleErrors.length === 0, `Console error(s): ${consoleErrors.join(" | ")}`);
    assert(failedRequests.length === 0, `Failed app request(s): ${failedRequests.join(" | ")}`);

    console.log(`  OK Chromium render -> ${visibleCanvases} active chart canvas(es), 0 runtime/console errors.`);
  } finally {
    await browser.close();
  }
}

(async () => {
  await checkApis();
  await checkBrowserRender();
  console.log("\nALL LIVE HEALTH CHECKS PASSED.");
})().catch((err) => {
  console.error("\nHEALTH CHECK FAILED:", err.message || err);
  process.exit(1);
});