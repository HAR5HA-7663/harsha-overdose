import type { Metadata, Viewport } from "next";
import UnlockForm from "./UnlockForm";
import "@/components/trip/trip.css";

export const metadata: Metadata = {
  title: "Trip · locked",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0e0c0a", // ui-check-ignore: meta tag needs a literal, matches --canvas
};

export default function TripUnlockPage() {
  return <UnlockForm />;
}
