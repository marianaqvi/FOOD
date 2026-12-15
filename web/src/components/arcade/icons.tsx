/** Little pixel pictures for the three games, on the same 32 x 32 grid. */
export function GameIcon({ game }: { game: "tennis" | "bounce" | "vote" }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className="fm-arcade-icon" shapeRendering="crispEdges">
      {game === "tennis" && (
        <>
          <path d="M3 5h26v1H3zM3 26h26v1H3zM16 7h1v3h-1zM16 13h1v3h-1zM16 19h1v3h-1z" fill="#5d7a41" />
          <path d="M7 11h2v9H7z" fill="#C5F66B" />
          <path d="M23 9h2v9h-2z" fill="#B59AE8" />
          <path d="M13 15h2v2h-2z" fill="#F1F2EB" />
        </>
      )}
      {game === "bounce" && (
        <>
          <path d="M15 5h3v3h-3z" fill="#F1F2EB" />
          <path d="M15 11h1v1h-1zM14 14h1v1h-1z" fill="#5d7a41" />
          <path d="M9 18h2v1H9zM21 18h2v1h-2zM9 19h3v1h2v-1h1v1h2v-1h1v1h2v-1h3v6H9zM12 25h2v2h-2zM18 25h2v2h-2z" fill="#C5F66B" />
          <path d="M12 21h2v3h-2zM18 21h2v3h-2z" fill="#0d100c" />
        </>
      )}
      {game === "vote" && (
        <>
          <path d="M15 4h2v24h-2z" fill="#5d7a41" />
          <path d="M5 12h2v2H5zM10 12h2v2h-2zM5 14h7v6H5z" fill="#C5F66B" />
          <path d="M20 12h2v2h-2zM25 12h2v2h-2zM20 14h7v6h-7z" fill="#B59AE8" />
        </>
      )}
    </svg>
  );
}
