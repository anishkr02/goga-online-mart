import { notFound } from "next/navigation";
import { Connected } from "./shared";
import "./market.css";
export const metadata = { title: "NijoMart · Gogamukh", robots: { index: false, follow: false } };
export default function Layout({ children }: { children: React.ReactNode }) {
  if (process.env.NODE_ENV !== "development") notFound();
  return <Connected>{children}</Connected>;
}
