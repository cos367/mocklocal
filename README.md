# MockLocal

Capture HTTP(S) traffic for URLs you choose and replace the response with your own status, headers and body.

## Build the app (on your Mac, needs Node 22.12 or newer)

    npm install
    npm run build      # creates dist/MockLocal-darwin-<arch>/MockLocal.app

Drag the .app into Applications. To run without building: `npm start`.

## First use

1. **Trust certificate** (once). Needed to read and replace HTTPS. macOS asks for your password.
2. **New rule**: enter the URL, status and body. Changes save and apply immediately.
3. **Capture Mac traffic**. This points the macOS HTTP/HTTPS proxy at the app.
   Your previous proxy settings are restored when you stop or quit.

## Matching on the request body (GraphQL)

When several operations share one URL, fill in **Request body** on the rule. For example,
URL `https://api.example.com/graphql`, method `POST`, body contains
`query Company`, status `401`, body `{}`. Other operations reach the real server.
Use regex `query Company\b` if names such as `CompanyList` must not match.

## What is decrypted

Only hosts named in enabled rules. Other HTTPS traffic is tunnelled untouched.
A regex rule, or a URL without a recognisable host, decrypts all hosts.

## Limits

- Browsers skip the system proxy for localhost and 127.0.0.1.
- Apps that pin certificates reject the connection for hosts you have rules on.
- Firefox may need the certificate imported in its own settings (use **Show certificate**).
- Command-line tools ignore the system proxy. Point them at it:
  `curl -x http://127.0.0.1:8899 --cacert "$HOME/Library/Application Support/mocklocal/ca.pem" https://…`
- Node: set `HTTPS_PROXY` (where the client supports it) and `NODE_EXTRA_CA_CERTS`.
- WebSockets pass through and cannot be mocked.
- If the Mac loses network after a crash, reopen the app (it restores the proxy), or turn the
  proxies off in System Settings > Network > Details > Proxies.

## Security

The CA private key stays in the app's data folder on your Mac. Do not share it.
Use **Remove certificate trust** when you no longer need the app.
The traffic list shows headers, including tokens and cookies; it is kept in memory only.

## Tests

    npm test
