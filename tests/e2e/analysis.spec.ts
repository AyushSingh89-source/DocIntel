import { register, api } from "./stack";
import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
test.use({ channel: process.platform === "win32" ? "msedge" : undefined });
import { readFile } from "node:fs/promises";
test("local analysis, comparison, evidence and both export formats", async ({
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
  const text = [
    "PAYMENT TERMS",
    "Invoice number: INV-2028-17",
    "Name: Asha Singh",
    "Organization: Example Technologies",
    "Payment is due in 30 days.",
    "The supplier must send the report by April 17, 2028.",
    "Amount: USD 1,450.00",
    "Employees may work remotely.",
    "Item | Quantity | Cost",
    "Books | 2 | USD 100",
  ].join("\n");
  const file = (name: string, body: string) => ({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(body),
  });
  await page
    .getByLabel("Upload documents")
    .setInputFiles([
      file("order.txt", text),
      file(
        "terms.txt",
        text.replace("30 days", "60 days").replace("may work", "may not work"),
      ),
    ]);
  const order = page.getByRole("button", { name: /order.txt/ });
  await expect(order).toContainText("completed", { timeout: 120000 });
  await expect(page.getByRole("button", { name: /terms.txt/ })).toContainText(
    "completed",
    { timeout: 120000 },
  );
  await order.click();
  await page
    .getByLabel("Upload new version")
    .setInputFiles(file("order.txt", text.replace("30 days", "45 days")));
  await expect(order).toContainText("v2");
  await expect(order).toContainText("completed", { timeout: 120000 });
  await page.getByText("Analyze documents").click();
  await page.getByLabel("order.txt · v2").check();
  const run = async () => {
    const pending = page.waitForResponse(
      (r) => r.url().endsWith("/analysis") && r.request().method() === "POST",
      { timeout: 180000 },
    );
    await click("Run analysis");
    const res = await pending;
    expect(res.status(), await res.text()).toBe(201);
    await expect(page.getByRole("article")).toBeVisible();
    return res.json();
  };
  for (const mode of [
    "executive",
    "detailed",
    "takeaways",
    "chapters",
    "actions",
    "entities",
  ]) {
    await page.getByLabel("Summary type").selectOption(mode);
    const result = await run();
    expect(result.mode).toBe(mode);
    expect(result.rows.length).toBeGreaterThan(0);
    if (mode === "actions") expect(result.rows[0].value).toContain("must send");
  }
  await click("Extract");
  const extracted = await run();
  expect(extracted.rows.map((r: any) => r.value)).toEqual(
    expect.arrayContaining([
      "USD 1,450.00",
      "Asha Singh",
      "INV-2028-17",
      "Example Technologies",
      "April 17, 2028",
      "Books | 2 | USD 100",
    ]),
  );
  await page.locator(".an-ref").first().click();
  await expect(page.getByRole("dialog").locator("mark")).toBeVisible();
  await click("Close");
  for (const fmt of ["JSON", "CSV"]) {
    const pending = page.waitForEvent("download");
    await click(fmt);
    const data = await readFile(await (await pending).path(), "utf8");
    if (fmt === "JSON") expect(JSON.parse(data).rows).toEqual(extracted.rows);
    else {
      expect(data).toContain('"USD 1,450.00"');
      expect(data).toContain('"order.txt","2"');
    }
  }
  await click("Compare");
  await page.getByText("Earlier versions").click();
  await page.getByLabel("order.txt · v1").check();
  await page.getByLabel("terms.txt · v1").check();
  const comparison = await run();
  expect(comparison.documents.length).toBe(3);
  expect(comparison.rows.map((r: any) => r.label)).toEqual(
    expect.arrayContaining([
      "Changed values",
      "Possible contradiction",
      "Identical",
    ]),
  );
  await page.getByLabel("Filter findings").selectOption("Changed values");
  await expect(page.locator("article")).toContainText("45 days");
  await expect(page.locator("article")).toContainText("60 days");
  await page
    .locator("article")
    .screenshot({ path: "test-results/analysis.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.reload();
  await page
    .getByRole("button", { name: /Extract fields/ })
    .first()
    .click();
  await expect(page.locator("article")).toContainText("INV-2028-17");
  await click("Toggle theme");
  await expect(page.locator("main")).toHaveClass(/an-dark/);
});
