const { expect } = require("@playwright/test");
const assert = require("node:assert/strict");
const { base, launch, open: openSite } = require("./site.cjs");
let browser;
async function main() {
  browser = await launch();
  const p = await openSite(browser);
  const phone = "9876543210",
    token = "A".repeat(43);
  p.setDefaultTimeout(15000);
  let signed = false,
    loginStatus = 401,
    posts = [];
  await p.route("**/api/nijomart/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname.split("/api/nijomart")[1];
    let status = 200,
      json = {};
    if (req.method() === "POST") posts.push([path, req.postDataJSON()]);
    if (path === "/auth/me") {
      status = signed ? 200 : 401;
      json = signed ? { userId: "fixture" } : { error: "unauthorized" };
    }
    if (path === "/auth/customer/status") json = { phoneVerified: true, phone };
    if (path === "/auth/customer/pin/login") {
      status = loginStatus;
      signed = status === 200;
    }
    if (path === "/auth/customer/pin/register") {
      status = 201;
      signed = true;
    }
    if (path === "/auth/recovery/request")
      json = {
        code: "ABCD-EFGH-JKLM-PQRS",
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
      };
    if (status >= 400) json = { error: "invalid" };
    await route.fulfill({ status, json });
  });
  const btn = (name) => p.getByRole("button", { name, exact: true }).click(),
    field = (name, value) => p.getByLabel(name).first().fill(value);
  const visible = async (text) =>
    expect(p.getByText(text, { exact: false }).first()).toBeVisible({
      timeout: 15000,
    });
  const open = async (mode) => {
    signed = false;
    await p.goto(base + "/join?mode=" + mode + "&next=/basket");
    await p.waitForLoadState("networkidle");
  };
  await open("login");
  for (const width of [320, 375, 430, 768]) {
    await p.setViewportSize({ width, height: 810 });
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "Horizontal overflow " + width,
    );
  }
  console.log("PASS 320–768px login layouts");
  if (process.argv[2] === "password") {
    await visible("Forgot password?");
    await btn("Forgot password?");
    await btn("I have a reset token");
    await visible("Save new password");
    console.log("PASS default password flow");
    return;
  }
  await field("Mobile number", "+91 98765 43210");
  await field("Your 4-digit PIN", "4286");
  await btn("Show PIN");
  await p.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect(p.getByLabel("Your 4-digit PIN")).toHaveValue("");
  await expect(p.getByLabel("Your 4-digit PIN")).toHaveAttribute(
    "type",
    "password",
  );
  await field("Your 4-digit PIN", "4286");
  await btn("Log in");
  await visible("Check your mobile");
  assert.equal(posts.at(-1)[1].phone, phone);
  assert.equal(await p.getByLabel("Your 4-digit PIN").inputValue(), "");
  loginStatus = 429;
  await field("Your 4-digit PIN", "4286");
  await btn("Log in");
  await visible("Too many attempts");
  console.log("PASS PIN sign-in validation and throttling");
  await btn("Forgot PIN?");
  await btn("Get recovery code");
  await visible("ABCD-EFGH");
  assert.deepEqual(posts.at(-1)[1], { phone, scope: "customer" });
  assert(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  await btn("I have a reset token");
  await field("Reset token", "short");
  await btn("Save new PIN");
  await visible("Paste the complete");
  await field("Reset token", token);
  await field("New 4-digit PIN", "1212");
  await btn("Save new PIN");
  await visible("Choose a PIN");
  await field("New 4-digit PIN", "4286");
  await field("Confirm your PIN", "4287");
  await btn("Save new PIN");
  await visible("PINs do not match");
  assert.equal(posts.length, 3);
  await field("Confirm your PIN", "4286");
  await btn("Save new PIN");
  await visible("PIN updated");
  assert.deepEqual(posts.at(-1), [
    "/auth/recovery/reset",
    { resetToken: token, newPassword: "4286" },
  ]);
  console.log("PASS WhatsApp recovery, reset token and PIN validation");
  loginStatus = 200;
  await field("Your 4-digit PIN", "4286");
  await btn("Log in");
  await p.waitForURL("**/verify?device=new*");
  assert.equal(new URL(p.url()).searchParams.get("next"), "/basket");
  await open("login");
  await field("Mobile number", phone);
  await field("Your 4-digit PIN", "4286");
  await btn("Log in");
  await p.waitForURL("**/basket");
  console.log("PASS new browser verification and return to basket");
  await open("reset");
  await field("Reset token", token);
  await btn("Use a password instead");
  await field("New password", "ExampleTest!72");
  await btn("Save new password");
  await visible("Password updated");
  assert.deepEqual(posts.at(-1)[1], {
    resetToken: token,
    newPassword: "ExampleTest!72",
  });
  await visible("Forgot password?");
  console.log("PASS active operator password reset");
  await p.setViewportSize({ width: 1280, height: 800 });
  await open("signup");
  await field("Mobile number", phone);
  await field("Your name", "Test customer");
  await btn("Continue");
  await field("Same mobile number", phone);
  await field("Pick a 4-digit PIN", "4286");
  await field("Confirm your PIN", "4286");
  await btn("Create my account");
  await p.waitForURL("**/verify?next=*");
  assert.equal(posts.at(-1)[0], "/auth/customer/pin/register");
  console.log("PASS desktop PIN registration");

  await p.evaluate(() => {
    sessionStorage.setItem("nm.market.order.fixture", JSON.stringify({
      key: "synthetic-retry",
      body: {},
    }));
  });
  const before = posts.length;
  await p.goto(base + "/basket");
  await visible("Finish my order");
  signed = false;
  await p.reload({ waitUntil: "networkidle" });
  await visible("Your basket is empty");
  await expect(p.getByText("Finish my order")).toHaveCount(0);
  assert.equal(posts.slice(before).some(([path]) => path === "/orders"), false);
  console.log("PASS restored checkout attempt stays private after sign-out");
}
main()
  .catch((e) => {
    console.error(e.message.slice(0, 900));
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
  });
