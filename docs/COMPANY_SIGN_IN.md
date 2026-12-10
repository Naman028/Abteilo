# Company sign-in with Microsoft Entra ID

People sign in to Abteilo with their Microsoft work account. Microsoft applies the company's own rules (multi-factor
authentication, Conditional Access, disabled accounts); Abteilo verifies the result and keeps its own permissions.

## What you set up once (about 10 minutes, in the Microsoft Entra admin center)

You need an account that may register applications in the company's tenant.

1. **Entra admin center → Identity → Applications → App registrations → New registration.**
   - Name: `Abteilo`.
   - Supported account types: **Accounts in this organizational directory only (single tenant)**.
   - Redirect URI: platform **Web**, value `<where people open Abteilo>/api/auth/oidc/callback`,
     for example `https://abteilo.example.com/api/auth/oidc/callback`.
     For local testing: `http://localhost:5173/api/auth/oidc/callback`.
2. On the app's **Overview** page, copy the **Application (client) ID** and the **Directory (tenant) ID**.
3. **Certificates & secrets → New client secret.** Copy the secret's **Value** at once (it is shown only once).
   Note when it expires and renew it before then.
4. **Token configuration → Add optional claim → ID → `email` and `xms_edov`** (optional). The first sign-in links
   a member by `email` only when `xms_edov` says Entra verified the domain owner, because `email` can be set by
   tenant administrators without proof. Otherwise the sign-in name (`preferred_username`, whose domain the tenant
   has verified) must match the member's Abteilo e-mail.
5. To require multi-factor sign-in, use **Conditional Access** in Entra (for example "Require MFA for all users"
   on this app). Microsoft enforces it before Abteilo ever sees the sign-in.

## What Abteilo needs

In `.env` (local) or the server's secret manager (hosted):

```
ABTEILO_OIDC_ISSUER=https://login.microsoftonline.com/<Directory (tenant) ID>/v2.0
ABTEILO_OIDC_CLIENT_ID=<Application (client) ID>
ABTEILO_OIDC_CLIENT_SECRET=<client secret value>
ABTEILO_PUBLIC_URL=<where people open Abteilo, without a trailing slash>
```

Restart Abteilo. The sign-in page then shows **Sign in with Microsoft**. Password sign-in stays available, for
example for the owner when Microsoft is unreachable.

## How people are matched

- Signing in never creates people. The owner invites members as before (People & roles), with their work e-mail.
- The first Microsoft sign-in links the Microsoft account to the active member with the same e-mail. From then on the
  link uses Microsoft's stable account id, so changing an e-mail address later cannot hand the account to someone else.
- A disabled member, or a member of no active company, is refused even when Microsoft signs them in.

## What Abteilo checks on every sign-in

The state value against a cookie in the same browser (no forged sign-ins), the one-time nonce, PKCE, the token's
signature with the tenant's published keys, its issuer (exactly your tenant: a "common" endpoint is refused), its
audience (this app), and its expiry. Failures return to the sign-in page with a reason, never Microsoft's message.

## Not covered

- Accounts from other organisations (multi-tenant) and personal Microsoft accounts: refused by design.
- Automatic creation or deactivation of members from Entra (SCIM): disable people in Abteilo too.
- Google or Okta: the same standard (OpenID Connect) works with their issuer URL; tested here against Entra's shape.
