"use strict";
const fs = require("node:fs");
const path = require("node:path");

function diff({before, after, output}) {
  const {PNG} = require("pngjs");
  const a = PNG.sync.read(fs.readFileSync(before));
  const b = PNG.sync.read(fs.readFileSync(after));
  if (a.width !== b.width || a.height !== b.height) throw Error("Images differ in size");
  const image = new PNG({width: a.width, height: a.height});
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const changed = a.data.readUInt32BE(i) !== b.data.readUInt32BE(i);
    if (changed) count++;
    image.data[i] = changed ? 255 : a.data[i] >> 2;
    image.data[i + 1] = changed ? 50 : a.data[i + 1] >> 2;
    image.data[i + 2] = changed ? 80 : a.data[i + 2] >> 2;
    image.data[i + 3] = 255;
  }
  fs.writeFileSync(output, PNG.sync.write(image));
  return {percent: 100 * count / (a.width * a.height)};
}

function address(raw) {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol)) throw Error("Use an HTTP or HTTPS URL");
  return url.href;
}

async function flow({chrome, url, width, height, steps, dir, single}) {
  const {chromium} = require("playwright-core");
  const browser = await chromium.launch({executablePath: chrome, chromiumSandbox: true, headless: true});
  const results = [];
  try {
    const page = await browser.newPage({viewport: {width, height}, acceptDownloads: false});
    page.setDefaultTimeout(7000);
    const navigate = target => page.goto(address(target), {waitUntil: "domcontentloaded", timeout: 15000});
    await navigate(url);
    for (const [i, step] of steps.entries()) {
      const action = step?.action ?? "screenshot";
      try {
        switch (action) {
          case "navigate": await navigate(step.url || url); break;
          case "click": await page.locator(step.selector).click(); break;
          case "type": await page.locator(step.selector).fill(String(step.text ?? step.value ?? "")); break;
          case "wait":
            if (step.selector) await page.locator(step.selector).waitFor();
            else await page.waitForTimeout(1000 * Math.max(0, Math.min(15, Number(step.seconds ?? 1))));
            break;
          case "press": await page.keyboard.press(String(step.key)); break;
          case "evaluate": {
            const ok = await page.evaluate(step.script);
            if (!ok) throw Error("evaluate returned falsy");
            break;
          }
          case "delay_route": {
            const pattern = step.pattern;
            const ms = Math.max(0, Math.min(10000, Number(step.ms ?? 2000)));
            await page.route(pattern, async route => {
              const response = await route.fetch();
              await new Promise(r => setTimeout(r, ms));
              await route.fulfill({response});
            });
            break;
          }
          case "unroute": await page.unroute(step.pattern); break;
          case "screenshot": break;
          default: throw Error("Unsupported action");
        }
        if (step.wait) await page.waitForTimeout(1000 * Math.max(0, Math.min(10, Number(step.wait))));
        const file = single || path.join(dir, "step-" + i + "-" + action + ".png");
        await page.screenshot({path: file, animations: "disabled", fullPage: !!step.full_page});
        results.push({step:i, action, ok:true, url:page.url(), screenshot:file});
      } catch (error) {
        results.push({step:i, action, ok:false, error:error.message.slice(0, 400)});
        break;
      }
    }
    return {results};
  } finally {
    await browser.close();
  }
}

async function main() {
  const request = JSON.parse(fs.readFileSync(0, "utf8"));
  return request.output ? diff(request) : flow(request);
}
main().then(value => console.log(JSON.stringify(value))).catch(error => {
  console.log(JSON.stringify({error:error.message.slice(0, 600)}));
});
