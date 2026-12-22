import { register, api } from "./stack";
import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
test.use({ channel: process.platform === "win32" ? "msedge" : undefined });
test("analytics reflects real scoped searches and range changes", async ({
  page,
  request,
}) => {
  test.setTimeout(420000);
  const email = randomUUID() + "@example.test";
  const password = randomUUID();
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const fill = async () => {
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel(/Password/).fill(password);
  };
  await page.goto(register);
  await page.getByLabel("Full name").fill("Browser test");
  await fill();
  await click("Create account");
  await expect(page.getByLabel("Email code")).toBeVisible();
  const box = await (await request.get(api + "messages")).json();
  const message = box.messages.find((m: any) =>
    m.To.some((t: any) => t.Address === email),
  );
  const code = (
    await (await request.get(api + "message/" + message.ID)).json()
  ).Text.match(/[0-9a-f]{64}/)[0];
  await page.getByLabel("Email code").fill(code);
  await click("Verify your email");
  await fill();
  await click("Sign in");
  await expect(page.getByText(/My workspace/)).toBeVisible();
  const dashboard = page.getByText("View analytics");
  await dashboard.click();
  await expect(page.getByText("0 hits · 0 misses")).toBeVisible();
  await expect(
    page.getByText("Upload a document to see its status."),
  ).toBeVisible();
  await page.getByRole("link", { name: "DocIntel" }).click();
  await page
    .getByLabel("Upload documents")
    .setInputFiles({
      name: "sample.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("A standard order ships within five business days."),
    });
  const file = page.getByLabel("Select sample.txt");
  await expect(file).toBeEnabled({ timeout: 120000 });
  await file.check();
  await page.getByLabel("Question").fill("When does an order ship?");
  for (const expected of ["MISS", "HIT"]) {
    const finished = page.waitForResponse((r) => r.url().endsWith("/search"));
    await click("Semantic search");
    expect((await finished).headers()["x-docintel-cache"]).toBe(expected);
  }
  await expect(page.getByText("Ranked passages")).toBeVisible();
  await dashboard.click();
  await expect(page.getByText("1 hits · 1 misses")).toBeVisible();
  await expect(page.getByText("50.0%")).toBeVisible();
  await expect(
    page.getByRole("row", { name: /Retrieval only 2/ }),
  ).toBeVisible();
  await page.getByLabel("Date range").selectOption("30");
  await expect(page.getByText("1 hits · 1 misses")).toBeVisible();
  await page.getByLabel("Activity metric").selectOption("hits");
  await expect(page.locator(".metrics-chart svg").first()).toBeVisible();
  await page.screenshot({ path: "test-results/analytics.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await click("Toggle theme");
  await click("Refresh metrics");
  await expect(page.getByText("1 hits · 1 misses")).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});
