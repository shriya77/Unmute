import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Clarity log · Unmute",
  description: "How clearly the speech recognizer understood you over time. A log to share with your speech therapist, not a diagnosis.",
};

export default function LogLayout({ children }: { children: React.ReactNode }) {
  return children;
}
