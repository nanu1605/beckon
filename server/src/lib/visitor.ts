import { BlockList, isIP, isIPv6 } from "node:net";
import { normalizeIP } from "@fastify/rate-limit";
import type { FastifyRequest } from "fastify";

/** Cloudflare's own addresses, from www.cloudflare.com/ips. The test server stands behind Cloudflare (decision 0008). */
const CLOUDFLARE = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
  "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
  "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
];
const cloudflare = new BlockList();
for (const range of CLOUDFLARE) {
  const [address, length] = range.split("/") as [string, string];
  cloudflare.addSubnet(address, Number(length), isIPv6(address) ? "ipv6" : "ipv4");
}

/**
 * The internet address that asks, for counting its tries. A home has a whole block of IPv6 addresses, so they count as one.
 * Behind Cloudflare, a request comes from one of Cloudflare's addresses and names the real one. Anybody else who names an
 * address could make it up, so that one is not believed.
 */
export const visitor = (request: FastifyRequest): string => {
  const named = request.headers["cf-connecting-ip"];
  return typeof named === "string" && isIP(named) && isThroughCloudflare(request) ? normalizeIP(named) : normalizeIP(request.ip);
};

const isThroughCloudflare = ({ ip }: FastifyRequest): boolean => {
  const near = normalizeIP(ip);
  return cloudflare.check(near, isIPv6(near) ? "ipv6" : "ipv4");
};

/** The place where Cloudflare has taken over a request, as the three letters of the nearest airport. Null if it came another way. */
export const placeOfCloudflare = (request: FastifyRequest): string | null => {
  const ray = request.headers["cf-ray"];
  return (typeof ray === "string" && isThroughCloudflare(request) && /^[0-9a-f]{16}-([A-Z]{3})$/.exec(ray)?.[1]) || null;
};
