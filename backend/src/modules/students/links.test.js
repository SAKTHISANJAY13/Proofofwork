import { describe, expect, it } from 'vitest';
import { normalizeLink } from './links.js';

describe('normalizeLink', () => {
  it.each([
    ['github', 'https://github.com/ada-lovelace', 'https://github.com/ada-lovelace'],
    ['github', 'https://www.github.com/ada/', 'https://github.com/ada'],
    [
      'linkedin',
      'https://www.linkedin.com/in/ada-lovelace/',
      'https://www.linkedin.com/in/ada-lovelace',
    ],
    ['linkedin', 'https://linkedin.com/in/ada_l', 'https://www.linkedin.com/in/ada_l'],
    ['github', 'https://GITHUB.com/Ada', 'https://github.com/Ada'], // hostnames are case-insensitive
    ['portfolio', 'https://ada.dev:8443/work', 'https://ada.dev:8443/work'], // ports are fine for portfolios
    ['portfolio', 'https://ada.dev', 'https://ada.dev/'],
    ['portfolio', 'https://ada.dev/projects?x=1', 'https://ada.dev/projects?x=1'],
  ])('%s accepts %s', (kind, input, expected) => {
    expect(normalizeLink(kind, input)).toBe(expected);
  });

  it.each([
    ['github', 'http://github.com/ada'], // not https
    ['github', 'https://gitlab.com/ada'], // wrong host
    ['github', 'https://github.com.evil.com/ada'], // look-alike host
    ['github', 'https://github.com/ada/repo'], // not a profile
    ['github', 'https://github.com/-bad-'], // invalid username
    ['github', 'https://github.com/ada?tab=repositories'],
    ['linkedin', 'https://linkedin.com/company/acme'],
    ['linkedin', 'https://evil-linkedin.com/in/ada'],
    // Exact hostnames only (item 5):
    ['linkedin', 'https://in.linkedin.com/in/ada'], // country subdomains are not on the allow-list
    ['linkedin', 'https://linkedin.com.evil.com/in/ada'],
    ['github', 'https://gist.github.com/ada'], // a GitHub subdomain, but not a profile host
    ['github', 'https://github.com./ada'], // trailing-dot hostname
    ['github', 'https://xn--gthub-n4a.com/ada'], // look-alike (punycode for "gıthub.com")
    ['github', 'https://github.com:8443/ada'], // custom port
    ['linkedin', 'https://www.linkedin.com:444/in/ada'],
    ['github', 'https://evil.com/github.com/ada'],
    ['portfolio', 'javascript:alert(1)'],
    ['portfolio', 'data:text/html,<script>alert(1)</script>'],
    ['portfolio', 'https://user:pass@ada.dev'], // embedded credentials
    ['portfolio', 'https://127.0.0.1/'], // IP address
    ['portfolio', 'https://[::1]/'],
    ['portfolio', 'https://localhost:3000'],
    ['portfolio', 'https://intranet/'], // no domain
    ['portfolio', 'https://ada.dev/ space'],
    ['portfolio', `https://ada.dev/${'a'.repeat(200)}`], // too long
    ['portfolio', 'not a url'],
  ])('%s rejects %s', (kind, input) => {
    expect(normalizeLink(kind, input)).toBeNull();
  });
});
