import type { Metadata } from "next";
import VoteScreen from "@/components/arcade/VoteScreen";

export const metadata: Metadata = { title: "FARM ARCADE / This or That" };

export default function Page() {
  return <VoteScreen />;
}
