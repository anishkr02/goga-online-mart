const { expect } = require("@playwright/test");
const assert = require("node:assert/strict");
const { base, launch, open: openSite } = require("./site.cjs");
let browser;
async function main() {
  browser = await launch();
  const p = await openSite(browser);
  p.setDefaultTimeout(15000);
  const logs = [],
    errors = [],
    decisions = [];
  let transfer = "ready";
  p.on("dialog", (dialog) => dialog.accept());
  p.on("pageerror", (e) => errors.push(e.message));
  const driverId = (i) =>
    String(i + 1).padStart(8, "0") + "-1111-4111-8111-111111111111";
  const iso = new Date().toISOString();
  await p.route("**/api/nijomart/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname.split("/api/nijomart")[1];
    const q = Object.fromEntries(url.searchParams);
    logs.push({ path, ...q });
    const slice = (size, fn, offset = Number(q.offset || 0)) =>
      Array.from({ length: size }, (_, i) => fn(i)).slice(
        offset,
        offset + Number(q.limit),
      );
    let json = {};
    switch (path) {
      case "/admin/auth/me":
        json = { roles: ["super"] };
        break;
      case "/admin/driver-reviews":
        json = [
          {
            id: "fixture",
            name: "Test driver",
            version: "fixture1",
            vehicle: "cycle",
            state: "submitted",
            documents: [],
          },
        ];
        break;
      case "/admin/driver-reviews/fixture/decision":
      case "/admin/driver-payouts/b30/decision":
        const b = req.postDataJSON();
        decisions.push(b.action);
        if (b.action === "begin") transfer = "transfer_pending";
        if (b.action === "pay") transfer = "paid";
        json = { status: transfer };
        break;
      case "/admin/dashboard":
        json = { orders: { placedToday: 2, active: 1 } };
        break;
      case "/admin/shops":
        json = { shops: [] };
        break;
      case "/admin/driver-payouts":
        json = {
          enabled: true,
          pending: slice(
            33,
            (i) => ({
              driverId: driverId(100 + i),
              net: "900",
              eligible: true,
            }),
            Number(q.pendingOffset),
          ),
          batches: slice(31, (i) => ({
            driverId: driverId(i),
            id: "b" + i,
            net: "5000",
            status: i === 30 ? transfer : "ready",
            due: iso,
            destinationId: "old",
          })),
        };
        break;
      case "/admin/driver-offboarding":
        json = slice(31, (i) => ({
          driverId: driverId(i),
          id: "r" + i,
          status: "approved",
          balance: { unbatchedNet: "999" },
          requestedAt: iso,
        }));
        break;
      case "/admin/driver-payout-destinations":
        json = (
          q.driverIds ? q.driverIds.split(",") : slice(31, (i) => driverId(i))
        ).map((id) => ({
          id: "dest" + id,
          driverId: id,
          verifiedAt: iso,
          kind: "bank",
          last4: id.slice(4, 8),
        }));
        break;
      case "/admin/orders":
        json = {
          orders: slice(q.status ? 1 : 52, (i) => ({
            id: String(i),
            order_no: i + 1,
            status: q.status || "placed",
            mode: "on_demand",
            created_at: iso,
            payment_status: "paid",
          })),
        };
        break;
      case "/admin/recovery/cases":
        json = slice(51, (i) => ({
          id: String(i),
          fullName: "Customer " + (i + 1),
          scope: "customer",
          status: "verified",
          expiresAt: iso,
          attempts: 0,
          phone: "fixture",
        }));
        break;
      default:
        return route.fulfill({
          status: 401,
          json: { error: "Test fixture only" },
        });
    }
    await route.fulfill({ json });
  });
  const button = (name) => p.getByRole("button", { name, exact: true }).click();
  const pager = (label) =>
    p.getByRole("navigation", { name: label, exact: true });
  const move = (label, name = "Next") =>
    pager(label).getByRole("button", { name, exact: true }).click();
  const see = async (txt) =>
    expect(p.getByText(txt).first()).toBeVisible({ timeout: 12000 });
  const last = (route) => logs.filter((l) => l.path.endsWith(route)).at(-1);
  await p.goto(base + "/connected/admin");
  await button("Drivers");
  await p.getByText(/Test driver · cycle/).click();
  await p.locator("select[name=action]").selectOption("approve");
  await p.locator("textarea[name=reason]").fill("Synthetic approval");
  await button("Record decision");
  await see("Decision saved for Test driver");
  assert.deepEqual(decisions, ["approve"]);
  console.log("PASS simulated approval");
  await button("Driver payouts");
  await move("Driver statements");
  await expect(
    p.getByPlaceholder("Reason to use new account ending 0031"),
  ).toBeVisible({ timeout: 12000 });
  assert.equal(last("driver-payouts").offset, "30");
  assert.equal(last("driver-payout-destinations").driverIds, driverId(30));
  await expect(pager("Driver statements").getByText("31–31")).toBeVisible();
  await button("Start transfer");
  await p.locator("input[name=reference]").fill("TESTREF1234");
  await p
    .locator("form")
    .filter({ hasText: "Mark paid" })
    .getByRole("checkbox")
    .check();
  await button("Mark paid");
  await see("paid");
  assert.deepEqual(decisions, ["approve", "begin", "pay"]);
  console.log("PASS simulated payout confirmation");
  await move("Pending earnings");
  await expect(pager("Pending earnings").getByText("31–33")).toBeVisible();
  assert.equal(last("driver-payouts").offset, "30");
  assert.equal(last("driver-payouts").pendingOffset, "30");
  await move("Payout details");
  await expect(pager("Payout details").getByText("31–31")).toBeVisible();
  await move("Driver statements", "Previous");
  await expect(pager("Driver statements").getByText("1–30")).toBeVisible();
  assert.equal(last("driver-payouts").pendingOffset, "30");
  assert(
    logs.every((l) => !l.driverIds || l.driverIds.split(",").length <= 30),
  );
  console.log(
    "PASS independent statement, earnings and destination pages and verified driver lookup",
  );
  await button("Leaving");
  await move("Drivers leaving");
  await expect(p.getByPlaceholder(/pay to account ending 0031/)).toBeVisible({
    timeout: 10000,
  });
  assert.equal(last("driver-payout-destinations").driverIds, driverId(30));
  console.log("PASS offboarding destination past 30");
  await button("Orders");
  await move("Orders");
  await see("Order #52");
  await p.getByLabel("Filter orders by status").selectOption("completed");
  await see("Order #1");
  assert.equal(last("/orders").offset, "0");
  assert.equal(last("/orders").status, "completed");
  console.log("PASS order filter resets page");
  await p.setViewportSize({ width: 375, height: 810 });
  await button("Recovery & codes");
  await move("Recovery cases");
  await see("Customer 51");
  await expect(
    pager("Recovery cases").getByRole("button", { name: "Next" }),
  ).toBeDisabled();
  await move("Recovery cases", "Previous");
  await see("Customer 1");
  assert.deepEqual(errors, []);
  console.log("PASS mobile recovery case navigation");
}
main()
  .catch((e) => {
    console.error(e.message.slice(0, 1000));
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
  });
