import { register, api } from "./stack";
import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
test.use({ channel: process.platform === "win32" ? "msedge" : undefined });
test("grounded chat, page two, pinned history and mobile preview", async ({
  page,
  request,
  context,
}) => {
  test.setTimeout(420000);
  page.on("pageerror", (e) => console.log(e.stack));
  page.on("console", (m) => {
    if (["warning", "error"].includes(m.type()))
      console.log(m.text().slice(0, 450));
  });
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
  const fixture = await context.newPage();
  await fixture.setContent(
    '<p style="break-after:page">Product inventory</p><p>Notice period is 60 days.</p>',
  );
  const buffer = await fixture.pdf({ format: "A4" });
  await fixture.close();
  await page
    .getByLabel("Upload documents")
    .setInputFiles({ name: "terms.pdf", mimeType: "application/pdf", buffer });
  await expect(page.getByRole("button", { name: /terms.pdf/ })).toContainText(
    "completed",
    { timeout: 120000 },
  );
  await page.getByText("Open AI workspace").click();
  await page.getByLabel("Include terms.pdf").check();
  await expect(page.locator(".di-paper canvas")).toBeVisible({
    timeout: 30000,
  });
  await expect(page.getByText("Page 1 of 2")).toBeVisible();
  await page
    .getByLabel("Message", { exact: true })
    .fill("What is the notice period?");
  await click("Send question");
  const cite = page.getByRole("button", { name: "terms.pdf · Page 2" });
  await expect(cite).toBeVisible({ timeout: 300000 });
  await expect(page.locator("article.assistant p")).toContainText("60 days");
  await click("Previous page");
  await expect(page.getByText("Page 1 of 2")).toBeVisible();
  await cite.click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await expect(page.locator("mark")).toContainText("60 days");
  await expect(page.locator(".hit").first()).toBeVisible();
  await page.screenshot({ path: "test-results/workspace.png" });
  await page.reload();
  await expect(cite).toBeVisible();
  await click("New chat");
  await page
    .getByRole("button", { name: "What is the notice period?" })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  await cite.click();
  await expect(page.locator(".di-paper canvas")).toBeVisible();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
});
