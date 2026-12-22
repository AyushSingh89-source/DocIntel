import { register, api } from "./stack";
import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
test.use({ channel: process.platform === "win32" ? "msedge" : undefined });
test("register, verify email, sign in, reload and sign out", async ({
  page,
  request,
}) => {
  test.setTimeout(240000);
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
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByText(/My workspace/)).toBeVisible();
  const files = page.getByLabel("Upload documents");
  await expect(page.getByRole("button", { name: /Drop files/ })).toBeVisible();
  await files.setInputFiles([
    "examples/Service agreement - January.txt",
    "examples/Service agreement - April.txt",
    "examples/April invoice.txt",
  ]);
  for (const name of ["January", "April.txt", "April invoice"]) {
    await expect(
      page.getByRole("checkbox", { name: new RegExp(name) }),
    ).toBeEnabled({ timeout: 120000 });
  }
  await page.reload();
  await expect(
    page.getByText("April invoice.txt", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  const row = page.locator(".doc-row").first();
  const checkbox = await row.getByRole("checkbox").boundingBox();
  const detail = await row.getByRole("button").boundingBox();
  expect(checkbox!.y).toBeGreaterThanOrEqual(detail!.y);
  expect(checkbox!.y + checkbox!.height).toBeLessThanOrEqual(
    detail!.y + detail!.height,
  );
  await click("Toggle theme");
  await page.screenshot({
    path: "test-results/library-mobile.png",
    fullPage: true,
  });
  await click("Toggle theme");
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.screenshot({ path: "test-results/library.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const file = {
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("DocIntel evidence"),
  };
  await files.setInputFiles([
    file,
    { ...file, name: "other.txt", buffer: Buffer.from("second file") },
  ]);
  await expect(page.getByRole("status")).toContainText("other.txt · Uploaded", {
    timeout: 15000,
  });
  await files.setInputFiles(file);
  await expect(page.getByRole("status")).toContainText("Duplicate");
  await page.getByRole("button", { name: /notes.txt/ }).click();
  await click("Preview text");
  await expect(page.getByText("DocIntel evidence")).toBeVisible();
  await page.getByLabel("Upload new version").setInputFiles({
    ...file,
    buffer: Buffer.from("Revised evidence"),
  });
  await expect(page.getByRole("button", { name: /notes.txt/ })).toContainText(
    "v2",
  );
  await page.getByRole("button", { name: /notes.txt/ }).click();
  await expect(page.getByRole("button", { name: "Download" })).toHaveCount(2);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).first().click();
  expect((await download).suggestedFilename()).toBe("notes.txt");
  page.once("dialog", (d) => d.accept());
  await click("Delete document");
  await expect(page.getByRole("button", { name: /notes.txt/ })).toHaveCount(0);
  await files.setInputFiles(
    [
      "contract.docx",
      "notice.jpg",
      "notice.jpeg",
      "notice.png",
      "notice.pdf",
    ].map((name) => "tests/fixtures/" + name),
  );
  await expect(page.getByRole("status")).toContainText(
    "notice.pdf · Uploaded",
    { timeout: 15000 },
  );
  await expect(page.getByRole("status")).toHaveText(
    /^(?:[^•]*Uploaded[^•]*•){4}[^•]*Uploaded$/,
  );
  const pdf = page.getByRole("checkbox", { name: "Select notice.pdf" });
  await expect(pdf).toBeEnabled({ timeout: 150000 });
  await pdf.check();
  await page.getByLabel("Question").fill("What is the notice period?");
  await click("Semantic search");
  await page.getByText("[1] notice.pdf · Page 1").click({ timeout: 30000 });
  await expect(page.getByText(/Notice period is 60 days/i)).toBeVisible();
  await click("Sign out");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});
