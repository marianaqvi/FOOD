/** @type {import('next').NextConfig} */
// agentRules:false stops `next dev` writing an AGENTS.md rules file into the repo.
// NEXT_DIST_DIR lets a second, separate dev server run beside the main one (tests/e2e_device_vs_server.py).
const nextConfig = { reactStrictMode: true, agentRules: false, distDir: process.env.NEXT_DIST_DIR || ".next" };
export default nextConfig;
