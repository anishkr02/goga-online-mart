"use client";
import { useState } from "react";
import { api, read } from "@/lib/nijomart/client";
import { useLoad, useAction, Notice, form, field } from "../shared";

export function VerifyEmail({ done }: { done: () => void }) {
  const task = useAction(),
    [success, set] = useState(false);
  return (
    <details>
      <summary>Verify driver email</summary>
      <form
        className="stack"
        onSubmit={(e) => {
          const el = e.currentTarget,
            d = form(e);
          void task.run(async () => {
            const input = field(d, "token"),
              token = input.includes("?")
                ? new URLSearchParams(input.split("?")[1]).get("token") || ""
                : input;
            if (!/^[\w-]{40,64}$/.test(token))
              throw Error("Paste the full verification link or the 40–64 character token.");
            await read(api.POST("/driver/email/verify", { body: { token } }));
            el.reset();
            set(true);
            done();
          });
        }}
      >
        <label>
          Mock email link or token
          <input name="token" required type="password" maxLength={1024} autoComplete="off" />
        </label>
        <small>Use the verify_email link in the backend terminal. Keep it private.</small>
        <button disabled={task.busy}>Verify email</button>
        {success && <p role="status">Email verified. Sign in with your driver password.</p>}
        <Notice text={task.error} />
      </form>
    </details>
  );
}
export function Register({ done }: { done: () => void }) {
  const task = useAction();
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        const d = form(e);
        void task.run(async () => {
          await read(
            api.POST("/driver/register", {
              body: {
                fullName: field(d, "name"),
                email: field(d, "email"),
                vehicleType: field(d, "vehicle") as "cycle" | "bike" | "scooty" | "tum_tum",
                password: String(d.get("password")),
              },
            }),
          );
          done();
        });
      }}
    >
      <h2>Apply to deliver</h2>
      <p>Use a fictional name and an unused test email address.</p>
      <label>
        Full name
        <input required name="name" maxLength={120} />
      </label>
      <label>
        Email
        <input
          required
          name="email"
          type="email"
          placeholder="rider@example.test"
          maxLength={254}
        />
      </label>
      <label>
        Vehicle
        <select name="vehicle">
          <option value="bike">Bike</option>
          <option value="scooty">Scooter</option>
          <option value="cycle">Cycle</option>
          <option value="tum_tum">Tum-tum</option>
        </select>
      </label>
      <label>
        New driver password
        <input
          name="password"
          required
          autoComplete="new-password"
          type="password"
          minLength={8}
          maxLength={128}
        />
      </label>
      <small>
        8–128 characters with uppercase, lowercase, a number and a symbol. Leave out your phone
        number.
      </small>
      <Notice text={task.error} />
      <button disabled={task.busy}>Submit application</button>
    </form>
  );
}
const names = {
  photo: "Photo",
  id_proof: "Identity proof",
  licence: "Driving licence",
  vehicle_registration: "Vehicle registration",
};
type Doc = keyof typeof names;
async function sample(type: Doc, file?: File) {
  const canvas = document.createElement("canvas");
  canvas.width = 600;
  canvas.height = 400;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#efe9d8";
  ctx.fillRect(0, 0, 600, 400);
  if (file?.size) {
    if (!["image/jpeg", "image/png"].includes(file.type) || file.size > 4000000)
      throw Error("Choose a test JPEG or PNG under 4 MB.");
    const bitmap = await createImageBitmap(file),
      ratio = Math.min(600 / bitmap.width, 340 / bitmap.height);
    ctx.drawImage(bitmap, 0, 0, bitmap.width * ratio, bitmap.height * ratio);
    bitmap.close();
  } else {
    ctx.fillStyle = "#154635";
    ctx.font = "bold 35px sans-serif";
    ctx.fillText(names[type], 38, 144);
    ctx.font = "24px sans-serif";
    ctx.fillText("NijoMart demo rider", 38, 198);
  }
  ctx.fillStyle = "#9b2020";
  ctx.font = "bold 22px sans-serif";
  ctx.fillText("SAMPLE ONLY  /  " + names[type], 30, 380);
  return canvas.toDataURL("image/jpeg", 0.75).split(",")[1];
}
export function Verification({ done }: { done: () => void }) {
  const {
    value: v,
    error,
    refresh,
  } = useLoad("verification", () => read(api.GET("/driver/verification")));
  const task = useAction(),
    [custom, setCustom] = useState(false);
  if (!v) return <Notice text={error} />;
  const d = v.profile,
    p = v.payout,
    types: Doc[] = d.motor
      ? ["photo", "id_proof", "licence", "vehicle_registration"]
      : ["photo", "id_proof"];
  return (
    <section className="stack">
      <div className="line spread">
        <h2>Verification</h2>
        <button
          className="quiet"
          onClick={() => {
            refresh();
            done();
          }}
        >
          Check review
        </button>
      </div>
      <p>
        Application ·{" "}
        {d.state === "changes"
          ? "Changes requested"
          : d.state === "initial"
            ? "No sample documents"
            : d.state}
      </p>
      {d.note && <p>Reviewer · {d.note}</p>}
      {d.documents.map((doc) => (
        <p key={doc.id}>
          {doc.type.replaceAll("_", " ")} · {doc.verified ? "Reviewed" : "Pending"}{" "}
          {doc.expiry && " · " + doc.expiry} {doc.alert && <strong> · {doc.alert}</strong>}
        </p>
      ))}
      <Notice text={task.error} />
      {!d.emailVerified ? (
        <VerifyEmail
          done={() => {
            refresh();
            done();
          }}
        />
      ) : (
        <>
          <details
            key={d.version}
            open={d.state === "changes" || (d.state === "initial" && d.status === "pending")}
          >
            <summary>
              {d.documents.length ? "Replace test documents" : "Submit test documents"}
            </summary>
            <form
              className="stack"
              onSubmit={(e) => {
                const data = form(e);
                void task.run(async () => {
                  const documents = await Promise.all(
                    types.map(async (type) => ({
                      type,
                      image: await sample(type, custom ? (data.get(type) as File) : undefined),
                      expiry: field(data, type + "Date") || null,
                    })),
                  );
                  await read(
                    api.PUT("/driver/verification", {
                      body: { version: d.version, vehicleNumber: field(data, "number"), documents },
                    }),
                  );
                  refresh();
                  done();
                });
              }}
            >
              <p>
                Use fictional samples only. Submission takes you offline and requires a new review
                before you can deliver.
              </p>
              {d.motor && (
                <label>
                  Demo vehicle number (5–16 letters or digits)
                  <input
                    name="number"
                    required
                    minLength={5}
                    maxLength={16}
                    pattern="[A-Za-z0-9]{5,16}"
                    title="Use 5–16 letters or digits, for example TEST01"
                    defaultValue={d.registration || "TEST01"}
                  />
                </label>
              )}
              <label>
                Document source
                <select
                  value={custom ? "file" : "sample"}
                  onChange={(e) => setCustom(e.target.value === "file")}
                >
                  <option value="sample">Generate fictional samples</option>
                  <option value="file">Choose fictional JPEG or PNG files</option>
                </select>
              </label>
              {types.map((type) => (
                <div key={type}>
                  <strong>{names[type]}</strong>
                  {custom && (
                    <label>
                      Sample image up to 4 MB
                      <input name={type} type="file" accept="image/jpeg,image/png" required />
                    </label>
                  )}
                  {type !== "photo" && (
                    <label>
                      Expiry {type === "id_proof" ? "(optional)" : "(required)"}
                      <input type="date" name={type + "Date"} required={type !== "id_proof"} />
                    </label>
                  )}
                </div>
              ))}
              <button disabled={task.busy}>Send for review</button>
            </form>
          </details>
          <h3>Payout verification</h3>
          <p>
            {p
              ? p.kind.toUpperCase() +
                " · " +
                (p.verifiedAt
                  ? "Mock verified"
                  : p.failed
                    ? "Test failed"
                    : "Awaiting finance test")
              : "No demo destination"}
          </p>
          <small>
            Generates fictional details only. Replacing a destination resets its review.
          </small>
          <div className="line">
            {(["upi", "bank"] as const).map((kind) => (
              <button
                className="quiet"
                key={kind}
                disabled={task.busy}
                onClick={() => {
                  if (!p || confirm("Replace this demo destination?"))
                    void task.run(async () => {
                      await read(
                        api.PUT("/driver/demo-destination", {
                          body: { kind, previous: p?.id ?? null },
                        }),
                      );
                      refresh();
                    });
                }}
              >
                Demo {kind.toUpperCase()}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
