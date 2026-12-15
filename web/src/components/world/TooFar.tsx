"use client";
import MallowSprite from "./MallowSprite";
import "@/app/farm.css"; // also shown on pages that do not otherwise load the farm styles

export default function TooFar() {
  return (
    <div className="farm">
      <div className="fm-far">
        <MallowSprite colour="#F1F2EB" cell={12} anim="sleep" label="A sleeping Mallow" />
        <h1>You&rsquo;re a bit too far from the Mallow World</h1>
        <p>The Mallows live on the office wall. Join the office Wi-Fi and they&rsquo;ll let you in.</p>
        <button type="button" className="fm-action" onClick={() => location.reload()}>Try again</button>
      </div>
    </div>
  );
}
