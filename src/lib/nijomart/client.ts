"use client";
import createClient from "openapi-fetch";
import type { paths } from "./schema";

export const api = createClient<paths>({
  baseUrl:
    typeof window === "undefined"
      ? "http://localhost/api/nijomart"
      : window.location.origin + "/api/nijomart",
  credentials: "same-origin",
  cache: "no-store",
});
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function read<T>(
  call: Promise<{
    response: Response;
    data?: T;
    error?: { error: string; issues?: { path: string; message: string }[] };
  }>,
): Promise<T> {
  const { data, error, response } = await call;
  if (error || data === undefined) {
    const message = error?.issues?.map((i) => i.path + " " + i.message).join(", ") || error?.error;
    throw new ApiError(
      response.status,
      response.status === 429 ? "Please wait before trying again." : message || "Request failed",
    );
  }
  return data;
}
export function message(error: unknown) {
  return error instanceof Error ? error.message : "Request failed. Please retry.";
}
export function rupees(value: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
  }).format(value / 100);
}
