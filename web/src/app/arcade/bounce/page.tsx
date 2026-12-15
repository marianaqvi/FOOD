import type { Metadata } from "next";
import GameScreen from "@/components/arcade/GameScreen";

export const metadata: Metadata = { title: "FARM ARCADE / Bounce" };

export default function Page() {
  return <GameScreen key="bounce" kind="bounce" />;
}
