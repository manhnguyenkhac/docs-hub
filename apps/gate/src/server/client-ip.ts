import { hmacSha256, toHex } from '@docs-hub/shared/gate'

/**
 * The network to count attempts for: an IPv4 address, or the /64 of an IPv6 address, because one connection gets a
 * whole /64 and could take a new address for every attempt.
 */
export function clientNetwork(ip: string): string {
  if (!ip.includes(':')) return ip
  const [head = '', tail] = ip.toLowerCase().split('::')
  const groups = head === '' ? [] : head.split(':')
  if (tail !== undefined) {
    const tailLength = tail === '' ? 0 : tail.split(':').length
    while (groups.length + tailLength < 8) groups.push('0')
    groups.push(...tail.split(':'))
  }
  const prefix = groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, ''))
  return `${prefix.join(':')}::/64`
}

/**
 * What D1 keeps of the client's address. Keyed, because a bare hash of an IPv4 address is found by trying them all.
 * Requests without CF-Connecting-IP (never on Cloudflare) share one network, so they share one attempt limit.
 */
export async function clientIpHash(cookieSecret: string, request: Request): Promise<string> {
  const network = clientNetwork(request.headers.get('CF-Connecting-IP') ?? 'unknown')
  return toHex(await hmacSha256(cookieSecret, `docs-hub:ip:v1:${network}`))
}
