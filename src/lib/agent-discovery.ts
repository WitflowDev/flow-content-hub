const PRIVATE_PATHS = ['/api/', '/admin', '/home', '/content', '/collections', '/guides', '/content-day', '/share/', '/settings', '/onboarding', '/asset/', '/collection/']

export function robotsBody(origin: string): string {
  const lines = ['User-agent: *', 'Allow: /', ...PRIVATE_PATHS.map((path) => `Disallow: ${path}`), '', `Sitemap: ${origin}/sitemap.xml`, '']
  return lines.join('\n')
}

export function llmsBody(origin: string): string {
  return `# Flow Content Hub

> Flow Content Hub is the private library where Flow Productions delivers each client's monthly Content Day: video, photography, and social posts, organised and ready to download.

## Páginas principais

- [Content Day and Content Hub](${origin}/): A monthly production day with video, photography, and delivery in the hub.
- [Sign in](${origin}/login): Client sign-in for the private content library.
- [Privacy Policy](${origin}/privacy): How Flow Content Hub handles accounts, private media, and scheduling data.
- [Terms of Service](${origin}/terms): Terms for using the Flow Content Hub.

## Serviços / Produtos

- [Content Day plans](${origin}/#planos): Monthly, quarterly, and half-year plans for one production day each month.
- [Book a Content Day](${origin}/#agenda): Request the first production date, from 09:00 to 18:00.
- [The platform](${origin}/#plataforma): Library, collections, and short guides for the files Flow delivers.

## Contacto

- [Email](mailto:info@flowproductions.pt): info@flowproductions.pt
- [Phone](tel:+351910814616): +351 910 814 616
- [Flow Productions](https://www.flowproductions.pt/en): Studio in Lisbon and Faro.
- [Talk to Flow](https://www.flowproductions.pt/en/contactos): Unicorn Factory Lisboa, Av. Infante Dom Henrique 143, 1950-406 Lisboa.
`
}

export function ardManifest(origin: string) {
  return {
    specVersion: '0.9',
    entries: [
      {
        identifier: 'urn:air:flowproductions.pt:content-hub:overview',
        displayName: 'Flow Content Hub',
        type: 'text/markdown',
        url: `${origin}/llms.txt`,
        representativeQueries: [
          'What is Flow Content Hub?',
          'How does a Flow Content Day work?',
          'How do I book a monthly content production day?',
        ],
      },
      {
        identifier: 'urn:air:flowproductions.pt:content-hub:plans',
        displayName: 'Flow Content Day plans',
        type: 'text/html',
        url: `${origin}/#planos`,
        representativeQueries: [
          'What does a Flow Content Day plan include?',
          'How much does a monthly Content Day cost?',
        ],
      },
      {
        identifier: 'urn:air:flowproductions.pt:content-hub:privacy',
        displayName: 'Flow Content Hub privacy policy',
        type: 'text/html',
        url: `${origin}/privacy`,
        representativeQueries: [
          'How does Flow Content Hub store client media?',
          'What account data does Flow Content Hub process?',
        ],
      },
    ],
  }
}
