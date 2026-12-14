import ControlRoom from "@/components/ControlRoom";
import Link from "next/link";

export default function Classic() {
  return (
    <main>
      <header>
        <span className="eyebrow">FOOD · Arts &amp; Technology</span>
        <h1>Sheep Habitat</h1>
        <p><Link href="/">← Back to Mallow World</Link></p>
      </header>
      <ControlRoom />
    </main>
  );
}
