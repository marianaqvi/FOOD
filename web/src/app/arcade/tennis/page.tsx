import type { Metadata } from "next";
import GameScreen from "@/components/arcade/GameScreen";

export const metadata: Metadata = { title: "FARM ARCADE / Tennis" };

export default function Page() {
  return <GameScreen key="tennis" kind="tennis" />;
}
