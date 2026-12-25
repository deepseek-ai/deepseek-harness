import { describe, expect, it } from 'vitest'
import { CredentialScanner, type CredentialKind } from '../src/index.ts'

// Samples are assembled at run time so the repository holds no literal in a credential format.
const hex = (length: number): string => '0123456789abcdef'.repeat(8).slice(0, length)
const mixed = (length: number): string => 'a1B2c3D4e5F6g7H8i9J0'.repeat(8).slice(0, length)
const join = (...parts: string[]): string => parts.join('')

interface Found {
  readonly text: string
  readonly kind: CredentialKind
  readonly privateKey: boolean
}

/** Every range a forward scan reports, as one consumer queries: each query starts where the last range ended. */
function scan(text: string): Found[] {
  const scanner = new CredentialScanner()
  const found: Found[] = []
  for (let from = 0; scanner.find(text, from); from = scanner.end) {
    found.push({ text: text.slice(scanner.start, scanner.end), kind: scanner.kind, privateKey: scanner.privateKey })
  }
  return found
}

const texts = (text: string): string[] => scan(text).map(found => found.text)
const begin = (label = ''): string => join('-----BEGIN', ` ${label}PRIVATE KEY-----`)
const end = (label = ''): string => join('-----END', ` ${label}PRIVATE KEY-----`)

describe('CredentialScanner recognition', () => {
  it.each([
    ['a model-service key', join('sk', '-', hex(32))],
    ['a project-scoped model-service key', join('sk', '-proj-', mixed(48))],
    ['a Google API key', join('AI', 'za', mixed(35))],
    ['a GitHub classic token', join('gh', 'p_', mixed(36))],
    ['a GitHub fine-grained token', join('github', '_pat_', mixed(22), '_', mixed(59))],
    ['a GitLab token', join('gl', 'pat-', mixed(20))],
    ['an npm token', join('np', 'm_', mixed(36))],
    ['a Hugging Face token', join('h', 'f_', mixed(34))],
    ['an AWS access key ID', join('AK', 'IA', 'ABCDEFGHIJ234567')],
    ['a temporary AWS access key ID', join('AS', 'IA', 'ABCDEFGHIJ234567')],
    ['an Alibaba Cloud AccessKey ID', join('LT', 'AI', mixed(20))],
    ['a Tencent Cloud SecretId', join('AK', 'ID', mixed(32))],
    ['a Slack token', join('xo', 'xb-', '1234567890-', mixed(24))],
    ['a Stripe secret key', join('sk', '_live_', mixed(24))],
    ['a Stripe restricted key', join('rk', '_test_', mixed(24))],
    ['a Stripe webhook secret', join('wh', 'sec_', mixed(32))],
    ['a JSON Web Token', join('ey', 'J', mixed(17), '.', 'ey', 'J', mixed(30), '.', mixed(43))],
  ])('reports %s inside a sentence as a prefixed key', (_name, sample) => {
    expect(scan(`用 ${sample} 试试`)).toEqual([{ text: sample, kind: 'prefixed-key', privateKey: false }])
  })

  it.each([
    ['ordinary prose', '把密码改一下，token 用量也看看，password=hunter2'],
    ['a hyphenated identifier without digits', 'sk-button-primary-large-rounded'],
    ['a key prefix that is too short', 'sk-12345'],
    ['a key prefix inside a longer word', join('task', '-', hex(32))],
    ['a commit hash', hex(40)],
    ['a UUID', '123e4567-e89b-12d3-a456-426614174000'],
    ['an access key ID that runs on past its length', join('AK', 'IA', 'ABCDEFGHIJ2345678')],
    ['a JSON Web Token without its signature', join('ey', 'J', mixed(17), '.', 'ey', 'J', mixed(30))],
    ['a JSON Web Token whose signature is too short', join('ey', 'J', mixed(17), '.', 'ey', 'J', mixed(30), '.', 'abc')],
    ['addresses without a password', 'https://example.com:8080/a@b https://user@example.com/x git@github.com:o/r.git'],
    ['an address whose query holds the @', 'https://example.com:8443?email=alice@example.org'],
    ['a block header without PRIVATE KEY', join('-----BEGIN', ' CERTIFICATE-----\nMIIB\n', '-----END', ' CERTIFICATE-----')],
  ])('reports nothing for %s', (_name, text) => {
    expect(scan(text)).toEqual([])
  })

  it('reports only the password of an address that carries credentials', () => {
    const text = join('postgres://admin:', 'p4ss-W0rd', '@db.example.com:5432/app')
    expect(scan(text)).toEqual([{ text: 'p4ss-W0rd', kind: 'address-password', privateKey: false }])
    expect(texts('redis://:p4ss-W0rd@cache:6379/0')).toEqual(['p4ss-W0rd'])
  })

  it('reports a token used as an address password as the password, whole', () => {
    const token = join('gh', 'p_', mixed(36))
    expect(scan(`git clone https://x-access-token:${token}@github.com/o/r.git`)).toEqual([
      { text: token, kind: 'address-password', privateKey: false },
    ])
  })

  it('reports a key used as an address user name and the password after it separately', () => {
    const key = join('sk', '-', hex(32))
    expect(scan(`https://${key}:p4ss-W0rd@api.example.com/v1`).map(found => [found.text, found.kind])).toEqual([
      [key, 'prefixed-key'], ['p4ss-W0rd', 'address-password'],
    ])
  })

  it('ends a key in an address user name before the password, which the next query finds', () => {
    const key = join('sk', '-', hex(32))
    const token = join('gh', 'p_', mixed(36))
    expect(texts(`https://${key}:p4ss-W0rd@api.example.com ${token}`)).toEqual([key, 'p4ss-W0rd', token])
  })

  it('reports a private key block through its END line', () => {
    const block = [begin('OPENSSH '), 'b3BlbnNzaC1rZXk', 'AAAAB3NzaC1yc2E=', end('OPENSSH ')].join('\n')
    expect(scan(`私钥在这\n${block}\n帮我配一下`)).toEqual([{ text: block, kind: 'private-key', privateKey: true }])
  })

  it('reports a private key block that is cut off through the end of the text', () => {
    const text = `${begin('RSA ')}\nMIIEowIBAAKCAQEA`
    expect(scan(text)).toEqual([{ text, kind: 'private-key', privateKey: true }])
  })

  it('reports each one-line private key block on its own', () => {
    const block = join(begin(), 'abcd', end())
    expect(texts(`${block} ${block} 完`)).toEqual([block, block])
  })

  it('reports an address and a key inside a private key block as part of the block', () => {
    const block = [begin(), 'https://u:p4ss@host', join('sk', '-', hex(32)), end()].join('\n')
    expect(scan(`${block}\n用这个`)).toEqual([{ text: block, kind: 'private-key', privateKey: true }])
  })

  it('joins an overlapping later candidate to the earliest one, whose format names the range', () => {
    const slack = join('xo', 'xb-', '1234567890-')
    const key = join('sk', '-abc_', mixed(20))
    expect(scan(`${slack}${key} 完`)).toEqual([{ text: slack + key, kind: 'prefixed-key', privateKey: false }])
  })

  it('marks a prefixed range that a private key block joins', () => {
    const block = [begin('RSA '), 'MIIE', end('RSA ')].join('\r\n')
    const text = `${join('sk', '-', hex(20))}${block}`
    expect(scan(text)).toEqual([{ text, kind: 'prefixed-key', privateKey: true }])
  })

  it.each([join('s', 'k-'), join('gl', 'pat-'), join('xo', 'xb-')])('finds a private key block whose first dash ends the key prefix %s', (prefix) => {
    const block = [begin('RSA '), 'MIIEowIBAAKCAQEA', end('RSA ')].join('\n')
    expect(texts(`x${prefix.slice(0, -1)}${block}`)).toEqual([block])
  })
})

describe('CredentialScanner queries', () => {
  it('finds the nearest credential at or after the query offset', () => {
    const first = join('gh', 'p_', mixed(36))
    const second = join('sk', '-', hex(32))
    const text = `${first} 和 ${second}`
    const scanner = new CredentialScanner()
    expect(scanner.find(text, 0)).toBe(true)
    expect([scanner.start, scanner.end]).toEqual([0, first.length])
    expect(scanner.find(text, 1)).toBe(true)
    expect(text.slice(scanner.start, scanner.end)).toBe(second)
    expect(scanner.find(text, scanner.end)).toBe(false)
  })

  it('keeps the last reported range when a query finds nothing', () => {
    const key = join('sk', '-', hex(32))
    const scanner = new CredentialScanner()
    expect(scanner.find(key, 0)).toBe(true)
    expect(scanner.find('no credential here', 0)).toBe(false)
    expect([scanner.start, scanner.end, scanner.kind, scanner.privateKey]).toEqual([0, key.length, 'prefixed-key', false])
  })

  it.each(['postgres://admin:p4ss@db', 'redis://:p4ss@cache'])('finds the same address password in %s from any offset before it', (text) => {
    const start = text.indexOf('p4ss')
    for (let from = 0; from <= start; from++) {
      // A fresh instance per offset: no query earlier in the text warms its memo.
      const scanner = new CredentialScanner()
      expect(scanner.find(text, from), `from ${String(from)}`).toBe(true)
      expect([scanner.start, scanner.end, scanner.kind]).toEqual([start, start + 4, 'address-password'])
    }
    expect(new CredentialScanner().find(text, start + 1)).toBe(false)
  })

  it('measures each text on its own when one instance scans several', () => {
    const scanner = new CredentialScanner()
    const key = join('sk', '-', hex(32))
    const longer = `${key}${hex(8)}`
    expect(scanner.find(key, 0)).toBe(true)
    expect(scanner.end).toBe(key.length)
    expect(scanner.find(longer, 0)).toBe(true)
    expect(scanner.end).toBe(longer.length)
  })
})
