// "Is this phone in the office?" A web page cannot see which Wi-Fi a phone is on, so the answer is: does the phone
// reach us from the same network the display does. Hosted: the same public IPv4 address (or IPv6 /64). On the LAN:
// the same /24. MicroPython speaks IPv4 only, so an office with IPv6 internet must list its IPv6 prefix in
// OFFICE_NETWORKS (comma-separated prefixes) or phones on IPv6 would be told they are too far.
export function clientIp(req: Request): string | null {
  const raw = req.headers.get("x-forwarded-for")?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "";
  const ip = raw.trim().replace(/^::ffff:/i, "").toLowerCase();
  return ip || null;
}
export function isPrivate(ip: string): boolean {
  return /^(10\.|192\.168\.|127\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || ip === "::1" || /^(f[cd]|fe80)/.test(ip);
}
const loopback = (ip: string) => ip.startsWith("127.") || ip === "::1";
function v6Prefix(ip: string): string {
  const [head, tail = ""] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const all = ip.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":");
}
export function sameNetwork(a: string, b: string): boolean {
  if (loopback(a) && loopback(b)) return true;
  if (a.includes(":") !== b.includes(":")) return false;
  if (a.includes(":")) return v6Prefix(a) === v6Prefix(b);
  if (isPrivate(a) && isPrivate(b)) return a.split(".").slice(0, 3).join(".") === b.split(".").slice(0, 3).join(".");
  return a === b;
}
/** Unknown board address (never heard from): only private/LAN callers count as "in the office". */
export function atOffice(phone: string | null, board: string | null, officeNetworks: readonly string[] = []): boolean {
  if (!phone) return false;
  if (officeNetworks.some((p) => phone.startsWith(p.toLowerCase()))) return true;
  if (!board || loopback(board)) return isPrivate(phone);
  return sameNetwork(phone, board);
}
