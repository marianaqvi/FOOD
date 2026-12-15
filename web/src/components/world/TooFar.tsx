"use client";
import MallowSprite from "./MallowSprite";

export default function TooFar() {
  return (
    <div className="w-far">
      <MallowSprite colour="#F0F5F1" cell={12} anim="sleep" label="A sleeping Mallow" />
      <h1>You&rsquo;re a bit too far from the Mallow World</h1>
      <p>The Mallows live on the office wall. Join the office Wi-Fi and they&rsquo;ll let you in.</p>
      <button type="button" className="btn solid" onClick={() => location.reload()}>Try again</button>
    </div>
  );
}
