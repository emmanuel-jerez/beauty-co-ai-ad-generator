export function loader(): Response {
  const robotsTxt = `User-agent: *
Disallow: /

User-agent: AdsBot-Google
Disallow: /

User-agent: GPTBot
Disallow: /

User-agent: ChatGPT-User
Disallow: /

User-agent: CCBot
Disallow: /

User-agent: anthropic-ai
Disallow: /

User-agent: Google-Extended
Disallow: /

User-agent: FacebookBot
Disallow: /

User-agent: Bytespider
Disallow: /
`;

  return new Response(robotsTxt, {
    headers: {
      "Content-Type": "text/plain",
      "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
    },
  });
}
